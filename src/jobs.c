#include "jobs.h"
#include "journal.h"

#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/file.h>
#include <sys/stat.h>

#define PREFIX "T02-"
#define AGE_MS 5000

Job *jobs;
static Job **tail = &jobs;
static int next_id = 1;
static int journal, lock_fd, output_dir;

Job *lookup(const char *id)
{
    for (Job *j = jobs; j; j = j->next)
        if (!strcmp(j->id, id))
            return j;
    return NULL;
}

bool terminal(const char *s)
{
    return !strcmp(s, "CANCELLED") || !strcmp(s, "KILLED TIMEOUT") ||
        (!strncmp(s, "DONE ", 5) && number(s + 5, 0, 255) >= 0) ||
        (!strncmp(s, "KILLED SIGNAL ", 14) && number(s + 14, 1, 64) > 0);
}

/* The sole writer of job states. Replay calls this without appending. */
static Job *apply(char *line)
{
    char *kind = field(&line);
    char *id = field(&line);
    if (!id || !line || strncmp(id, PREFIX, strlen(PREFIX)))
        return NULL;
    int seq = number(id + strlen(PREFIX), 1, INT_MAX - 1);
    if (seq < 0 || strlen(id) >= ID_SIZE)
        return NULL;

    Job *j;
    const char *state;
    if (!strcmp(kind, "SUBMIT")) {
        int timeout = number(field(&line), 1, INT_MAX);
        int priority = number(field(&line), 0, 9);
        if (seq < next_id || timeout < 0 || priority < 0 ||
            !line || !*line || strlen(line) > CMD_LIMIT)
            return NULL;
        j = calloc(1, sizeof *j);
        if (!j || !(j->command = strdup(line)))
            fatal("allocate job");
        strcpy(j->id, id);
        j->timeout = timeout;
        j->priority = priority;
        *tail = j;
        tail = &j->next;
        next_id = seq + 1;
        state = "QUEUED";
    } else if (!strcmp(kind, "STATE")) {
        j = lookup(id);
        state = line;
        if (!j || terminal(j->state) || strlen(state) >= STATE_SIZE ||
            (strcmp(state, "RUNNING") && strcmp(state, "QUEUED") && !terminal(state)))
            return NULL;
    } else {
        return NULL;
    }

    strcpy(j->state, state);
    if (!strcmp(state, "QUEUED"))
        j->queued_at = now_ms();
    j->worker = -1;
    j->cancelling = false;
    return j;
}

/* Fail closed if disk writes fail. Never acknowledge an uncertain update. */
static Job *record(char *line)
{
    if (journal_append(journal, line) < 0)
        fatal("journal_append");
    Job *j = apply(line);
    if (!j) {
        fputs("server: internal journal format error\n", stderr);
        exit(1);
    }
    return j;
}

Job *submit(int timeout, int priority, const char *command)
{
    if (next_id == INT_MAX)
        return NULL;
    char line[JOURNAL_LINE];
    snprintf(line, sizeof line, "SUBMIT " PREFIX "%d %d %d %s",
             next_id, timeout, priority, command);
    return record(line);
}

void change(Job *job, const char *state)
{
    char line[JOURNAL_LINE];
    snprintf(line, sizeof line, "STATE %s %s", job->id, state);
    record(line);
}

void recover(void)
{
    if (mkdir("out", 0700) < 0 && errno != EEXIST)
        fatal("out");
    /* EEXIST also means a plain file. Check before accepting any work. */
    output_dir = open("out", O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    if (output_dir < 0 || faccessat(output_dir, ".", W_OK | X_OK, 0) < 0)
        fatal("open output directory");
    lock_fd = open("jobs.log", O_CREAT | O_RDWR, 0600);
    if (lock_fd < 0 || flock(lock_fd, LOCK_EX | LOCK_NB) < 0)
        fatal("lock jobs.log");
    journal = journal_open("jobs.log");        /* trim a torn last line */
    if (journal < 0)
        fatal("journal_open");
    int reader = journal_read_open("jobs.log");
    if (reader < 0)
        fatal("journal_read_open");
    char line[JOURNAL_LINE];
    while (journal_next(reader, line, sizeof line) == 1)
        if (!apply(line))
            fprintf(stderr, "server: skipped unknown journal entry\n");
    journal_read_close(reader);

    for (Job *j = jobs; j; j = j->next) {
        if (!strcmp(j->state, "RUNNING")) {
            snprintf(line, sizeof line, "STATE %s QUEUED", j->id);
            apply(line);                      /* recovery only, no new record */
        }
    }
}

void close_jobs(void)
{
    close(journal);
    close(lock_fd);
    close(output_dir);
    while (jobs) {
        Job *j = jobs;
        jobs = j->next;
        free(j->command);
        free(j);
    }
}

/* Oldest submission wins ties because the table is in submission order. */
Job *choose(int64_t now, int *score)
{
    Job *best = NULL;
    *score = -1;
    for (Job *j = jobs; j; j = j->next) {
        if (strcmp(j->state, "QUEUED"))
            continue;
        int64_t priority = j->priority + (now - j->queued_at) / AGE_MS;
        if (priority > 9)
            priority = 9;
        if (priority > *score) {
            *score = (int)priority;
            best = j;
        }
    }
    return best;
}

void finish(Job *job, const char *state, const void *data, size_t len)
{
    int fd = openat(output_dir, job->id, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0600);
    if (fd < 0)
        fatal("open output");
    const char *p = data;
    while (len > 0) {
        ssize_t n = write(fd, p, len);
        if (n < 0 && errno == EINTR)
            continue;
        if (n <= 0)
            fatal("write output");
        p += n;
        len -= n;
    }
    if (fsync(fd) || close(fd))
        fatal("sync output");
    change(job, state);
    printf("server: finished %s %s\n", job->id, state);
}

void fetch(Job *job, Channel *client)
{
    char data[OUTPUT_LIMIT];
    int fd = openat(output_dir, job->id, O_RDONLY | O_NOFOLLOW);
    FILE *file = fd < 0 ? NULL : fdopen(fd, "rb");
    if (!file) {
        if (fd >= 0)
            close(fd);
        message(client, "ERROR 1 %s OUTPUT UNAVAILABLE\n", job->id);
        return;
    }
    size_t n = fread(data, 1, sizeof data, file);
    int failed = ferror(file);
    fclose(file);
    if (failed) {
        message(client, "ERROR 1 %s OUTPUT UNAVAILABLE\n", job->id);
        return;
    }
    message(client, "DATA %zu\n", n);
    enqueue(client, data, n);
}
