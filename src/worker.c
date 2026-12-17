#define _GNU_SOURCE
#include "protocol.h"

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <unistd.h>

typedef struct {
    pid_t pid;                  /* group leader, zero for a free slot */
    int pipe;
    int64_t deadline;
    char id[ID_SIZE];
    const char *reason;         /* waitpid cannot distinguish our SIGKILLs */
    unsigned char output[OUTPUT_LIMIT];
    size_t length;
} Slot;

static volatile sig_atomic_t stopping;
static Channel server;
static Slot *slots;
static int count;

static void stop(int sig)
{
    (void)sig;
    stopping = 1;
}

static void report(Slot *s, const char *state)
{
    if (server.fd < 0)
        return;
    const char *digits = "0123456789abcdef";
    char hex[OUTPUT_LIMIT * 2 + 1];
    for (size_t i = 0; i < s->length; i++) {
        hex[2*i] = digits[s->output[i] >> 4];
        hex[2*i + 1] = digits[s->output[i] & 15];
    }
    hex[2*s->length] = '\0';
    message(&server, "RESULT %s %s %s\n", s->id, s->length ? hex : "-", state);
    printf("worker: finished %s %s bytes=%zu\n", s->id, state, s->length);
}

static void terminate(Slot *s, const char *reason)
{
    if (s->pid && !s->reason) {
        s->reason = reason;
        kill(-s->pid, SIGKILL);
    }
}

/* All job launches go through this function. Only the read end is nonblocking. */
static void run_job(Slot *s, const char *id, int timeout, const char *command)
{
    int fds[2];
    strcpy(s->id, id);
    s->length = 0;
    s->reason = NULL;
    if (pipe2(fds, O_CLOEXEC) < 0) {
        perror("pipe2");
        report(s, "DONE 125");
        return;
    }
    if (nonblocking(fds[0]) < 0)
        fatal("pipe flags");
    s->deadline = now_ms() + 1000LL * timeout;
    pid_t pid = fork();
    if (pid == 0) {
        if (setpgid(0, 0) < 0)
            _exit(125);
        close(fds[0]);
        int input = open("/dev/null", O_RDONLY);
        if (input < 0 || dup2(input, STDIN_FILENO) < 0 ||
            dup2(fds[1], STDOUT_FILENO) < 0 || dup2(fds[1], STDERR_FILENO) < 0)
            _exit(125);
        if (input > STDERR_FILENO)
            close(input);
        close(fds[1]);
        execl("/bin/sh", "sh", "-c", command, (char *)NULL);
        _exit(127);
    }
    close(fds[1]);
    if (pid < 0) {
        perror("fork");
        close(fds[0]);
        report(s, "DONE 125");
        return;
    }
    /* Also set the group here so an immediate STOP cannot race child setup. */
    if (setpgid(pid, pid) < 0 && errno != EACCES && errno != ESRCH)
        perror("setpgid");
    s->pid = pid;
    s->pipe = fds[0];
    printf("worker: started %s pid=%d\n", id, pid);
}

static int instruction(char *line, void *arg)
{
    (void)arg;
    char *verb = field(&line);
    char *id = field(&line);
    if (!id || !*id || strlen(id) >= ID_SIZE)
        return -1;
    if (!strcmp(verb, "STOP") && !line) {
        for (int i = 0; i < count; i++)
            if (slots[i].pid && !strcmp(slots[i].id, id))
                terminate(&slots[i], "CANCELLED");
        return 0;
    }
    int timeout = number(field(&line), 1, INT_MAX);
    if (strcmp(verb, "RUN") || timeout < 0 || !line || !*line || strlen(line) > CMD_LIMIT)
        return -1;
    for (int i = 0; i < count; i++) {
        if (!slots[i].pid) {
            run_job(&slots[i], id, timeout, line);
            return 0;
        }
    }
    return -1;
}

/* Drain even beyond the capture limit so the child cannot block on a full pipe.
   Bound work per turn so a continuous writer cannot starve other deadlines. */
static void collect(Slot *s)
{
    char buf[8192];
    for (int pass = 0; s->pipe >= 0 && pass < 16; pass++) {
        ssize_t n = read(s->pipe, buf, sizeof buf);
        if (n < 0 && (errno == EAGAIN || errno == EINTR))
            return;
        if (n <= 0) {
            close(s->pipe);
            s->pipe = -1;
            return;
        }
        size_t keep = OUTPUT_LIMIT - s->length;
        if (keep > (size_t)n)
            keep = n;
        memcpy(s->output + s->length, buf, keep);
        s->length += keep;
    }
}

static void complete(Slot *s, int status)
{
    /* Drop any background children left behind by the shell. */
    kill(-s->pid, SIGKILL);
    collect(s);
    if (s->pipe >= 0)
        close(s->pipe);
    char state[STATE_SIZE];
    if (s->reason)
        snprintf(state, sizeof state, "%s", s->reason);
    else if (WIFSIGNALED(status))
        snprintf(state, sizeof state, "KILLED SIGNAL %d", WTERMSIG(status));
    else
        snprintf(state, sizeof state, "DONE %d", WEXITSTATUS(status));
    report(s, state);
    s->pid = 0;
}

/* As a Linux subreaper, also reap grandchildren orphaned by a group kill. */
static bool reap(void)
{
    for (;;) {
        int status;
        pid_t pid = waitpid(-1, &status, WNOHANG);
        if (pid == 0)
            return true;
        if (pid < 0) {
            if (errno == EINTR)
                continue;
            return false;
        }
        for (int i = 0; i < count; i++)
            if (slots[i].pid == pid)
                complete(&slots[i], status);
    }
}

static void shutdown_worker(void)
{
    int64_t limit = now_ms() + 1500;
    if (server.fd >= 0)
        message(&server, "DRAIN\n");
    for (int i = 0; i < count; i++)
        terminate(&slots[i], "KILLED SIGNAL 9");

    for (;;) {
        bool children = reap();
        if (server.fd >= 0 && flush(&server) < 0)
            disconnect(&server);
        if (!children && (!server.len || now_ms() >= limit))
            break;
        poll(NULL, 0, 5);
    }
    if (server.fd >= 0)
        disconnect(&server);
    free(slots);
    puts("worker: shutting down");
}

int main(int argc, char **argv)
{
    int port = argc >= 3 ? number(argv[2], 1, 65535) : -1;
    count = argc == 4 ? number(argv[3], 1, SLOT_LIMIT) : 1;
    if (port < 0 || count < 0 || argc > 4) {
        fputs("usage: ./worker HOST PORT [K]\n", stderr);
        return 1;
    }
    struct sigaction sa = {.sa_handler = stop};
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);
    if (prctl(PR_SET_CHILD_SUBREAPER, 1) < 0)
        fatal("subreaper");
    setvbuf(stdout, NULL, _IOLBF, 0);
    slots = calloc(count, sizeof *slots);
    if (!slots)
        fatal("calloc");
    server.fd = connect_to(argv[1], port);
    if (server.fd < 0 || nonblocking(server.fd) < 0)
        fatal("worker: connect");
    printf("worker: connected to %s:%d, K=%d\n", argv[1], port, count);
    message(&server, "WORKER %d\n", count);

    struct pollfd fds[SLOT_LIMIT + 1];
    while (!stopping) {
        fds[0] = (struct pollfd){.fd = server.fd, .events = POLLIN};
        if (server.len)
            fds[0].events |= POLLOUT;
        for (int i = 0; i < count; i++)
            fds[i+1] = (struct pollfd){
                .fd = slots[i].pid ? slots[i].pipe : -1, .events = POLLIN
            };
        if (poll(fds, count + 1, 15) < 0) {
            if (errno == EINTR)
                continue;
            perror("poll");
            break;
        }
        if (stopping)
            break;
        for (int i = 0; i < count; i++)
            if (fds[i+1].revents)
                collect(&slots[i]);
        reap();
        int64_t now = now_ms();
        for (int i = 0; i < count; i++)
            if (slots[i].pid && now >= slots[i].deadline)
                terminate(&slots[i], "KILLED TIMEOUT");

        if ((fds[0].revents & (POLLERR | POLLHUP | POLLNVAL)) ||
            ((fds[0].revents & POLLIN) && receive_lines(&server, instruction, NULL) < 0) ||
            flush(&server) < 0) {
            puts("worker: lost server connection");
            disconnect(&server);
            break;
        }
    }
    shutdown_worker();
    return 0;
}
