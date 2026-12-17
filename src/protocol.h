#ifndef PROTOCOL_H
#define PROTOCOL_H

#include <stddef.h>
#include <stdint.h>

#define CMD_LIMIT 4000
#define OUTPUT_LIMIT 65536
#define LINE_LIMIT (2 * OUTPUT_LIMIT + 128)
#define SLOT_LIMIT 128
#define ID_SIZE 32
#define STATE_SIZE 32

int64_t now_ms(void);
int number(const char *s, int low, int high);
char *field(char **line);
int connect_to(const char *host, int port);
int nonblocking(int fd);
void fatal(const char *message);

/* Each socket keeps its own partial line and unsent bytes. */
typedef struct {
    int fd;
    char *line, *out;
    size_t used, capacity, sent, len;
} Channel;

void disconnect(Channel *ch);
int receive_lines(Channel *ch, int (*handle)(char *, void *), void *arg);
void enqueue(Channel *ch, const void *data, size_t n);
void message(Channel *ch, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
int flush(Channel *ch);

#endif
