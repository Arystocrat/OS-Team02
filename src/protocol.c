#define _GNU_SOURCE
#include "protocol.h"

#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

void fatal(const char *message)
{
    perror(message);
    exit(1);
}

int64_t now_ms(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

int number(const char *s, int low, int high)
{
    if (!s || !*s || strspn(s, "0123456789") != strlen(s))
        return -1;
    errno = 0;
    long n = strtol(s, NULL, 10);
    return errno || n < low || n > high ? -1 : (int)n;
}

/* Split just one field. Everything after the last header field is shell text. */
char *field(char **line)
{
    return strsep(line, " ");
}

int connect_to(const char *host, int port)
{
    struct addrinfo hints = {.ai_family = AF_INET, .ai_socktype = SOCK_STREAM};
    struct addrinfo *list;
    char service[16];
    snprintf(service, sizeof service, "%d", port);
    if (getaddrinfo(host, service, &hints, &list))
        return -1;

    int fd = -1;
    for (struct addrinfo *a = list; a; a = a->ai_next) {
        fd = socket(a->ai_family, SOCK_STREAM | SOCK_CLOEXEC, 0);
        if (fd < 0)
            continue;
        if (connect(fd, a->ai_addr, a->ai_addrlen) == 0)
            break;
        close(fd);
        fd = -1;
    }
    freeaddrinfo(list);
    return fd;
}

int nonblocking(int fd)
{
    int flags = fcntl(fd, F_GETFL);
    return flags == -1 ? -1 : fcntl(fd, F_SETFL, flags | O_NONBLOCK);
}

void disconnect(Channel *ch)
{
    close(ch->fd);
    free(ch->line);
    free(ch->out);
    *ch = (Channel){.fd = -1};
}

int receive_lines(Channel *ch, int (*handle)(char *, void *), void *arg)
{
    char bytes[8192];
    ssize_t n = recv(ch->fd, bytes, sizeof bytes, 0);
    if (n < 0 && (errno == EAGAIN || errno == EINTR))
        return 0;
    if (n <= 0)
        return -1;

    for (ssize_t i = 0; i < n; i++) {
        if (!bytes[i] || ch->used >= LINE_LIMIT)
            return -1;
        if (ch->used == ch->capacity) {
            ch->capacity = ch->capacity ? ch->capacity * 2 : 256;
            ch->line = realloc(ch->line, ch->capacity);
            if (!ch->line)
                fatal("realloc");
        }
        if (bytes[i] != '\n') {
            ch->line[ch->used++] = bytes[i];
            continue;
        }
        ch->line[ch->used] = '\0';
        ch->used = 0;
        int rc = handle(ch->line, arg);
        if (rc != 0)
            return rc;
    }
    return 0;
}

void enqueue(Channel *ch, const void *data, size_t n)
{
    if (!n)
        return;
    if (ch->sent) {
        ch->len -= ch->sent;
        memmove(ch->out, ch->out + ch->sent, ch->len);
        ch->sent = 0;
    }
    ch->out = realloc(ch->out, ch->len + n);
    if (!ch->out)
        fatal("realloc");
    memcpy(ch->out + ch->len, data, n);
    ch->len += n;
}

void message(Channel *ch, const char *fmt, ...)
{
    va_list args;
    va_start(args, fmt);
    char *s;
    int n = vasprintf(&s, fmt, args);
    va_end(args);
    if (n < 0)
        fatal("vasprintf");
    enqueue(ch, s, n);
    free(s);
}

int flush(Channel *ch)
{
    while (ch->sent < ch->len) {
        ssize_t n = send(ch->fd, ch->out + ch->sent, ch->len - ch->sent, MSG_NOSIGNAL);
        if (n < 0 && errno == EINTR)
            continue;
        if (n < 0 && errno == EAGAIN)
            return 0;
        if (n <= 0)
            return -1;
        ch->sent += (size_t)n;
    }
    free(ch->out);
    ch->out = NULL;
    ch->sent = ch->len = 0;
    return 0;
}
