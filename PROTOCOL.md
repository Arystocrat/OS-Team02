# Team 02 • TCP protocol

One TCP port accepts both roles. The first message identifies a short-lived client
or registers a worker. Each control message ends with LF. Fields use one ASCII
space. The command is the entire remainder of the line, including quotes and
spaces. Commands are nonempty, at most 4000 bytes and contain no LF or NUL.

| Sender → receiver | Line | Response |
| --- | --- | --- |
| Client → server | `SUBMIT seconds priority command` | `REPLY 0 id` |
| Client → server | `STATUS id` | `REPLY 0 id state` |
| Client → server | `CANCEL id` | `REPLY 0 id CANCELLED` or `REPLY 1 id ALREADY FINISHED` |
| Client → server | `FETCH id` | `DATA n` followed by exactly n raw bytes, or `ERROR 1 id NOT FINISHED` |
| Server → client | `REPLY 2 id UNKNOWN` | Unknown ID for any lookup |
| Server → client | `ERROR 1 reason` | Invalid request or unavailable output |
| Worker → server | `WORKER K` | Register K slots, wait for work |
| Server → worker | `RUN id seconds command` | One RESULT after reaping the shell |
| Server → worker | `STOP id` | Kill the process group, finish the same RUN |
| Worker → server | `RESULT id hex state` | Persist output and state, free one slot |
| Worker → server | `DRAIN` | Stop assigning work while the worker shuts down |

REPLY prints its text to stdout, ERROR to stderr. The number is the client
exit code. DATA has no trailing delimiter and exits 0. A client closes after
one answer. An incomplete line at EOF is discarded.

States are `QUEUED`, `RUNNING`, `DONE code`, `KILLED TIMEOUT`, `KILLED SIGNAL number`
and `CANCELLED`. RESULT only carries a terminal state. Hex encodes the first
65,536 bytes of the combined stdout/stderr pipe. A dash denotes empty output.
An accepted STOP wins a race with a RESULT still in transit. A disconnected
worker's unfinished jobs are requeued unless cancellation was requested.

Use only on an isolated, trusted network. The protocol deliberately runs
shell commands with the worker user's privileges and has no authentication.
