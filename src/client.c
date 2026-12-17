#include "protocol.h"

#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static int usage(void)
{
    fprintf(stderr, "usage: ./client HOST PORT submit COMMAND SECONDS [PRIORITY]\n"
                    "       ./client HOST PORT status|cancel|fetch ID\n");
    return 1;
}

static int answer(int fd)
{
    char buf[8192];
    for (size_t i = 0; ; i++) {
        if (i == sizeof buf || read(fd, buf + i, 1) != 1)
            return 3;
        if (buf[i] == '\n') {
            buf[i] = '\0';
            break;
        }
    }
    char *rest = buf;
    char *kind = field(&rest);
    if (!strcmp(kind, "DATA")) {
        int left = number(rest, 0, OUTPUT_LIMIT);
        if (left < 0)
            return 3;
        while (left) {
            size_t wanted = left < (int)sizeof buf ? (size_t)left : sizeof buf;
            ssize_t got = read(fd, buf, wanted);
            if (got < 0 && errno == EINTR)
                continue;
            if (got <= 0 || fwrite(buf, 1, got, stdout) != (size_t)got)
                return 3;
            left -= got;
        }
        return fflush(stdout) ? 3 : 0;
    }
    int code = number(field(&rest), 0, 2);
    if (code < 0 || !rest || (strcmp(kind, "REPLY") && strcmp(kind, "ERROR")))
        return 3;
    fprintf(!strcmp(kind, "REPLY") ? stdout : stderr, "%s\n", rest);
    return code;
}

int main(int argc, char **argv)
{
    if (argc < 5 || strchr(argv[4], '\n') || !*argv[4])
        return usage();
    int port = number(argv[2], 1, 65535);
    if (port < 0)
        return usage();

    Channel ch = {.fd = -1};
    if (!strcmp(argv[3], "submit") && (argc == 6 || argc == 7)) {
        int timeout = number(argv[5], 1, INT_MAX);
        int priority = argc == 7 ? number(argv[6], 0, 9) : 0;
        if (timeout < 0 || priority < 0 || strlen(argv[4]) > CMD_LIMIT)
            return usage();
        message(&ch, "SUBMIT %d %d %s\n", timeout, priority, argv[4]);
    } else {
        if (argc != 5 || strlen(argv[4]) > 128 || strchr(argv[4], ' '))
            return usage();
        const char *verb = NULL;
        if (!strcmp(argv[3], "status")) verb = "STATUS";
        if (!strcmp(argv[3], "cancel")) verb = "CANCEL";
        if (!strcmp(argv[3], "fetch"))  verb = "FETCH";
        if (!verb)
            return usage();
        message(&ch, "%s %s\n", verb, argv[4]);
    }

    ch.fd = connect_to(argv[1], port);
    if (ch.fd < 0) {
        fprintf(stderr, "client: cannot connect to %s:%s\n", argv[1], argv[2]);
        disconnect(&ch);
        return 3;
    }
    int rc = flush(&ch) < 0 ? 3 : answer(ch.fd);
    disconnect(&ch);
    return rc;
}
