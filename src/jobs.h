#ifndef JOBS_H
#define JOBS_H

#include "protocol.h"
#include <stdbool.h>

typedef struct Job {
    char id[ID_SIZE], state[STATE_SIZE];
    char *command;
    int timeout, priority;
    int64_t queued_at;
    int worker;                 /* index in the server's connection table */
    bool cancelling;
    struct Job *next;
} Job;

extern Job *jobs;

void recover(void);
void close_jobs(void);
Job *lookup(const char *id);
Job *submit(int timeout, int priority, const char *command);
Job *choose(int64_t now, int *score);
void change(Job *job, const char *state);
bool terminal(const char *state);
void finish(Job *job, const char *state, const void *data, size_t len);
void fetch(Job *job, Channel *client);

#endif
