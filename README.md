# Team 02 | Distributed job runner

SOC 3010 · Operating Systems · Fall 2026

**Team leader** — Abdullaev Bekhruz (U2410011)

| Component | Owner |
| --- | --- |
| Protocol and Client | Ahmadov Azamat |
| Scheduler and Policy | Alisherov Oybek |
| Worker and Limits | Dadajonov Umid |
| Durability and Recovery | Ergashev Ibrohim |
| Operations and Report | Abdullaev Bekhruz |
| Testing and Load | Fayzullayev Biloliddin |

## OS Lab Desk

The optional desk lives on the `development` branch. Open
[tools/desk/index.html](tools/desk/index.html) locally in a browser.
It works offline and does not start or contact the C programs.

Use the top navigation to focus on one area. The address remembers the
selected view, so you can bookmark `#practice`, `#scheduling`, `#diagnostics`
or `#utilities`. Switching views keeps the current timer and inputs intact.

- Switch between local, Tashkent and UTC time, and choose a colour scheme.
- Draw random integers, roll a die or pick a job priority.
- Rehearse with a stopwatch or a 1, 2 or 10 minute countdown.
- Copy example client commands for a server on localhost, port 5000.
- Dispatch the report's example queue or advance its simulated time.
- Inspect a local `jobs.log` up to 4 MiB. Filter by job ID, last state or
  repeated runs across the entire log. Replay shows the last 500 matches
  and ignores an incomplete final line. It never runs commands or writes files.
- Compare exit codes, signals, timeouts and cancellation in the process exit lab.
- Inspect UTF-8 byte counts, RESULT hex encoding and the DATA header for fetch.
- Compare one to four worker slots on an interactive timeline of equal-priority jobs.
- Practice with 12 questions by component. Save questions for a mixed review
  deck on the same browser. If storage is unavailable, marks last for this session.

To share the desk as one file, use Node.js 20 or later from the project root.

```sh
node --test tools/desk/test.cjs
node tools/desk/pack.cjs
```

Open the generated `tools/desk/OS-Lab-Desk.html` in a browser.
For the original course submission, check out commit `3346716`.

## Build and run

Ubuntu 22.04 or 24.04 with build-essential. Use an isolated lab network and
an unprivileged account. The server listens on all IPv4 interfaces. Anyone
who can reach it can submit a shell command to a worker. Keep it off public
networks. The programs do not sandbox commands.

```sh
make
./server 5000                  # machine A
./worker 127.0.0.1 5000 1      # local test, separate terminal
./client 127.0.0.1 5000 submit "echo hello" 10
./client 127.0.0.1 5000 status T02-1
./client 127.0.0.1 5000 fetch T02-1
```

For a two-machine run, build on both machines. Use `ip a` on machine A
and replace 127.0.0.1 in the worker command with A's reachable IPv4 address
on machine B. The client may run on A. Use the actual returned ID for lookups.

## Commands

- `./server PORT` keeps its journal and output files in the working directory.
- `./worker HOST PORT [K]` accepts 1 to 128 parallel jobs, default 1.
- `./client HOST PORT submit "COMMAND" TIMEOUT [PRIORITY]` prints a job ID.
  TIMEOUT is a positive integer in seconds. Priority defaults to 0 and goes up to 9.
- `./client HOST PORT status ID` prints the current state.
- `./client HOST PORT cancel ID` removes a waiting job or stops a running group.
- `./client HOST PORT fetch ID` returns up to 64 KiB of combined stdout and stderr.

See [PROTOCOL.md](PROTOCOL.md) for framing, limits and exit codes.

## Scheduling and recovery

The first free worker slot takes the job with the highest effective priority.
Each five seconds in the queue adds one point up to 9. Earlier submissions
win ties. Waiting time starts afresh on requeue or server restart. A worker
creates a process group per job. It drains the shared output pipe even after
the capture limit. This keeps verbose jobs from blocking on a full pipe.

The server appends each transition to `jobs.log` and syncs it before changing
the table. It saves final output under `out/ID` before recording completion.
Run only one server per working directory. Restart it in that same directory.
Finished jobs keep their output. Unfinished jobs may execute again, so use
commands that are safe to repeat. Stop a worker with SIGTERM and start a new
one after a server restart. The worker also stops when its TCP connection closes.

## Checks

Build with `make`. On an isolated lab network use `make test` for the 13
assignment rows and `make extra` for edge cases. The tests use Bash, procps,
netcat-openbsd, coreutils and port 5000. They create temporary directories
and leave the server's real journal alone. On Linux with unprivileged user
namespaces enabled, run both suites in a private network like this:

```sh
unshare -Urn bash -ec 'ip link set lo up && make test extra'
```

`make clean` removes only the three executables. The build itself needs
only build-essential.

## Two-machine rehearsal

1. Start the server on A, then the worker on B with A's address and K=1.
   Use separate terminals for the server and client. Verify both addresses.
2. Submit `"echo a"` with timeout 10. Check its status and fetch its output.
3. Submit `"sleep 4"` with timeout 20 and then `"echo c"` with timeout 10.
   While the sleep job is RUNNING, send SIGKILL to the server PID. Send
   SIGTERM to the worker PID if it is still running.
4. Restart the server on the same port and in the same directory, then
   restart the worker. Check all three IDs and fetch both echo outputs.
   Submit a fourth job to show the IDs continue.
