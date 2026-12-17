CC = gcc
CFLAGS ?= -O2 -g -Wall -Wextra -Wpedantic
COMMON = src/protocol.c
PROGRAMS = server worker client

.PHONY: all clean test extra
all: $(PROGRAMS)

server: src/server.c src/jobs.c $(COMMON) src/jobs.h src/protocol.h src/journal.h
	$(CC) $(CFLAGS) $(filter %.c,$^) $(LDFLAGS) -o $@

worker: src/worker.c $(COMMON) src/protocol.h
	$(CC) $(CFLAGS) $(filter %.c,$^) $(LDFLAGS) -o $@

client: src/client.c $(COMMON) src/protocol.h
	$(CC) $(CFLAGS) $(filter %.c,$^) $(LDFLAGS) -o $@

test: all
	bash tests/check.sh

extra: all
	bash tests/extra.sh

clean:
	rm -f $(PROGRAMS)
