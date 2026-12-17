#define _GNU_SOURCE
#include "jobs.h"
#include "journal.h"

#include <errno.h>
#include <limits.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>

#define MAX_PEERS 256

typedef struct {
    Channel io;
    int slots, busy;          /* slots == 0 until WORKER registers */
    bool draining, requested;
    Job *waiting;             /* cancel waits for the process group to die */
} Peer;

static Peer peers[MAX_PEERS];
static volatile sig_atomic_t stopping;

static void stop(int sig)
{
    (void)sig;
    stopping = 1;
}

static int listen_on(int port)
{
    int fd = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    if (fd < 0)
        fatal("socket");
    int reuse = 1;
    struct sockaddr_in addr = {
        .sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_ANY),
        .sin_port = htons(port)
    };
    if (setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof reuse) ||
        bind(fd, (struct sockaddr *)&addr, sizeof addr) || listen(fd, 128))
        fatal("listen");
    return fd;
}

static void accept_peer(int listener)
{
    int fd = accept4(listener, NULL, NULL, SOCK_NONBLOCK | SOCK_CLOEXEC);
    if (fd < 0)
        return;
    for (int i = 0; i < MAX_PEERS; i++) {
        if (peers[i].io.fd < 0) {
            peers[i] = (Peer){.io.fd = fd};
            printf("server: client connected fd=%d\n", fd);
            return;
        }
    }
    close(fd);
}

static void dispatch(void)
{
    for (int i = 0; i < MAX_PEERS && !stopping; i++) {
        Peer *p = &peers[i];
        while (!p->draining && p->busy < p->slots) {
            int score;
            Job *j = choose(now_ms(), &score);
            if (!j)
                return;
            change(j, "RUNNING");
            j->worker = i;
            p->busy++;
            message(&p->io, "RUN %s %d %s\n", j->id, j->timeout, j->command);
            printf("server: sent %s worker=%d base=%d effective=%d\n",
                   j->id, i, j->priority, score);
        }
    }
}

static void acknowledge_cancel(Job *job)
{
    for (int i = 0; i < MAX_PEERS; i++) {
        Peer *p = &peers[i];
        if (p->waiting == job) {
            message(&p->io, "REPLY 0 %s CANCELLED\n", job->id);
            p->waiting = NULL;
        }
    }
}

static void drop_peer(int index)
{
    Peer *p = &peers[index];
    if (p->slots) {
        printf("server: worker %d disconnected\n", index);
        for (Job *j = jobs; j; j = j->next) {
            if (j->worker != index)
                continue;
            if (j->cancelling) {
                finish(j, "CANCELLED", NULL, 0);
                acknowledge_cancel(j);
            } else {
                change(j, "QUEUED");
                printf("server: requeued %s\n", j->id);
            }
        }
    }
    disconnect(&p->io);
    *p = (Peer){.io.fd = -1};
}

static int decode(const char *hex, unsigned char *out)
{
    if (!strcmp(hex, "-"))
        return 0;
    const char *digits = "0123456789abcdef";
    size_t n = strlen(hex);
    if (!n || n % 2 || n > OUTPUT_LIMIT * 2)
        return -1;
    for (size_t i = 0; i < n; i += 2) {
        const char *hi = strchr(digits, hex[i]);
        const char *lo = strchr(digits, hex[i + 1]);
        if (!hi || !lo)
            return -1;
        out[i / 2] = (unsigned char)((hi - digits) * 16 + (lo - digits));
    }
    return (int)n / 2;
}

static int worker_line(Peer *p, char *verb, char *args)
{
    if (!strcmp(verb, "DRAIN") && !args) {
        p->draining = true;
        return 0;
    }
    if (strcmp(verb, "RESULT"))
        return -1;
    char *id = field(&args);
    char *hex = field(&args);
    if (!id || !hex || !args || strlen(args) >= STATE_SIZE || !terminal(args))
        return -1;
    Job *j = lookup(id);
    if (!j || j->worker != p - peers)
        return -1;
    unsigned char data[OUTPUT_LIMIT];
    int len = decode(hex, data);
    if (len < 0)
        return -1;
    finish(j, j->cancelling ? "CANCELLED" : args, data, len);
    p->busy--;
    acknowledge_cancel(j);
    return 0;
}

static void cancel(Peer *p, Job *j)
{
    if (terminal(j->state)) {
        message(&p->io, "REPLY 1 %s ALREADY FINISHED\n", j->id);
    } else if (!strcmp(j->state, "QUEUED")) {
        finish(j, "CANCELLED", NULL, 0);
        message(&p->io, "REPLY 0 %s CANCELLED\n", j->id);
    } else {
        p->waiting = j;
        if (!j->cancelling) {
            j->cancelling = true;
            message(&peers[j->worker].io, "STOP %s\n", j->id);
        }
    }
}

static int handle(char *line, void *arg)
{
    Peer *p = arg;
    char *verb = field(&line);
    if (p->slots)
        return worker_line(p, verb, line);
    if (!strcmp(verb, "WORKER")) {
        int k = number(line, 1, SLOT_LIMIT);
        if (k < 0)
            return -1;
        p->slots = k;
        printf("server: worker %td registered K=%d\n", p - peers, k);
        return 0;
    }

    p->requested = true;
    if (!strcmp(verb, "SUBMIT")) {
        int timeout = number(field(&line), 1, INT_MAX);
        int priority = number(field(&line), 0, 9);
        if (timeout < 0 || priority < 0 || !line || !*line || strlen(line) > CMD_LIMIT)
            goto invalid;
        Job *j = submit(timeout, priority, line);
        if (!j)
            goto invalid;
        printf("server: accepted %s priority=%d\n", j->id, priority);
        message(&p->io, "REPLY 0 %s\n", j->id);
        return 1;
    }
    if (!line || !*line || strlen(line) > 128 || strchr(line, ' ') ||
        (strcmp(verb, "STATUS") && strcmp(verb, "CANCEL") && strcmp(verb, "FETCH")))
        goto invalid;
    Job *j = lookup(line);
    if (!j)
        message(&p->io, "REPLY 2 %s UNKNOWN\n", line);
    else if (!strcmp(verb, "STATUS"))
        message(&p->io, "REPLY 0 %s %s\n", j->id, j->state);
    else if (!strcmp(verb, "CANCEL"))
        cancel(p, j);
    else if (!terminal(j->state))
        message(&p->io, "ERROR 1 %s NOT FINISHED\n", j->id);
    else
        fetch(j, &p->io);
    return 1;                       /* one request per client socket */

invalid:
    message(&p->io, "ERROR 1 INVALID REQUEST\n");
    return 1;
}

int main(int argc, char **argv)
{
    int port = argc == 2 ? number(argv[1], 1, 65535) : -1;
    if (port < 0) {
        fputs("usage: ./server PORT\n", stderr);
        return 1;
    }
    struct sigaction sa = {.sa_handler = stop};
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);
    setvbuf(stdout, NULL, _IOLBF, 0);
    recover();
    int listener = listen_on(port);
    printf("server: listening on port %d\n", port);
    for (int i = 0; i < MAX_PEERS; i++)
        peers[i].io.fd = -1;

    /* Only this loop touches the table, so log order is also state order. */
    struct pollfd fds[MAX_PEERS + 1];
    fds[MAX_PEERS] = (struct pollfd){.fd = listener, .events = POLLIN};
    while (!stopping) {
        for (int i = 0; i < MAX_PEERS; i++) {
            Peer *p = &peers[i];
            short events = p->requested ? 0 : POLLIN;
            if (p->io.len)
                events |= POLLOUT;
            fds[i] = (struct pollfd){.fd = p->io.fd, .events = events};
        }
        if (poll(fds, MAX_PEERS + 1, 200) < 0) {
            if (errno == EINTR)
                continue;
            fatal("poll");
        }
        for (int i = 0; i < MAX_PEERS && !stopping; i++) {
            short events = fds[i].revents;
            if (!events)
                continue;
            Peer *p = &peers[i];
            /* On EOF, consume any buffered RESULT lines before disconnecting. */
            if ((events & POLLIN) && receive_lines(&p->io, handle, p) < 0) {
                drop_peer(i);
                continue;
            }
            if ((events & (POLLERR | POLLHUP | POLLNVAL)) && !(events & POLLIN)) {
                drop_peer(i);
                continue;
            }
            if (flush(&p->io) < 0 || (p->requested && !p->waiting && !p->io.len))
                drop_peer(i);
        }
        if (fds[MAX_PEERS].revents & POLLIN)
            accept_peer(listener);
        dispatch();
    }
    close(listener);
    puts("server: shutting down");
    for (int i = 0; i < MAX_PEERS; i++)
        if (peers[i].io.fd >= 0)
            disconnect(&peers[i].io);
    close_jobs();
    return 0;
}
