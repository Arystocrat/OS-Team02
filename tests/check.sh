#!/usr/bin/env bash
# Details 1 section 5.4, then Details 2 section 4.
source "$(dirname "$0")/common.sh"

start_server
start_worker 1
pass '01 build and startup lines'

id=$(C submit "echo hello" 10)
[[ $id =~ ^T02-[0-9]+$ ]] || fail "bad id $id"
sleep 2
expect "$(C status "$id")" "$id DONE 0"
C fetch "$id" >actual
printf 'hello\n' | cmp - actual
pass '02 echo, status and byte-exact fetch'

a=$(C submit "exit 3" 10)
b=$(C submit "ls /nonexistent" 10)
await_state "$a" "DONE 3"
await_state "$b" "DONE 2"
C fetch "$a" >actual
[[ ! -s actual ]]
C fetch "$b" | grep -q 'No such file'
pass '03 exit codes and stderr'

id=$(C submit "sleep 100" 2)
sleep 4
expect "$(C status "$id")" "$id KILLED TIMEOUT"
no_sleep 100
pass '04 timeout kills the process group'

id=$(C submit "sleep 30" 60)
sleep 1
expect "$(C status "$id")" "$id RUNNING"
expect "$(C cancel "$id")" "$id CANCELLED"
expect "$(C status "$id")" "$id CANCELLED"
no_sleep 30
pass '05 cancel running job'

ids=()
before=$(ms)
for i in 1 2 3; do ids+=("$(C submit "sleep 3" 10)"); done
while :; do
    n=$(pgrep -xfc "sleep 3" || true)
    (( n <= 1 )) || fail "K=1 exceeded"
    done_count=0
    for id in "${ids[@]}"; do
        if [[ $(C status "$id") == "$id DONE 0" ]]; then ((++done_count)); fi
    done
    (( $(ms) - before <= 12000 )) || fail "K=1 took over 12 s"
    if (( done_count == 3 )); then break; fi
    sleep .5
done
pass '06 K=1 serializes three jobs'

before=$(ms)
pids=()
for i in {1..8}; do
    C submit "sleep 2" 10 >"id$i" & pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
(( $(ms) - before < 2000 )) || fail "eight clients too slow"
expect "$(sort -u id? | wc -l)" 8
for id in $(cat id?); do await_state "$id" "DONE 0" 25000; done
(( $(ms) - before < 25000 )) || fail "eight jobs took over 25 s"
pass '07 eight concurrent clients, eight unique IDs'

# Hold stdin open until the second client has received its answer.
mkfifo silent
exec 9<>silent
nc 127.0.0.1 5000 <&9 & quiet=$!
sleep .1
kill -0 "$quiet"
before=$(ms)
id=$(C submit "echo x" 10)
(( $(ms) - before < 2000 )) || fail "silent client blocked submit"
kill "$quiet"; wait "$quiet" || true
quiet=
exec 9>&-
await_state "$id" "DONE 0"
pass '08 silent TCP peer'

rc=0
C status T12-99999 >actual || rc=$?
expect "$rc" 2
expect "$(cat actual)" "T12-99999 UNKNOWN"
pass '09 unknown ID and exit code'

no_zombies "$w"
pass '10 zero zombies'

sleep .1
sf=$(fds "$s")
wf=$(fds "$w")
for i in {1..100}; do id=$(C submit "echo hi" 10); done
await_state "$id" "DONE 0" 10000
sleep .1
expect "$(fds "$s")" "$sf"
expect "$(fds "$w")" "$wf"
no_zombies "$w"
pass "11 stable fd counts after 100 jobs (server $sf, worker $wf)"

id=$(C submit "sleep 30" 60)
sleep 1
stop_pid "$w"; w=
sleep 2
expect "$(C status "$id")" "$id KILLED SIGNAL 9"
no_sleep 30
stop_pid "$s"; s=
start_server
expect "$(C status "$id")" "$id KILLED SIGNAL 9"
pass '12 SIGTERM, result and immediate port reuse'

stop_pid "$s"; s=
rm -f jobs.log
start_server
start_worker 1
a=$(C submit "echo a" 10)
sleep 2
b=$(C submit "sleep 4" 20)
c=$(C submit "echo c" 10)
sleep 1
expect "$(C status "$b")" "$b RUNNING"
expect "$(C status "$c")" "$c QUEUED"
kill -KILL "$s"
kill -TERM "$w" 2>/dev/null || true
wait "$s" 2>/dev/null || true
wait "$w"
s= w=
start_server
start_worker 1
sleep 12
for id in "$a" "$b" "$c"; do expect "$(C status "$id")" "$id DONE 0"; done
expect "$(C fetch "$a")" a
expect "$(C fetch "$c")" c
d=$(C submit "echo d" 10)
expect "$d" "T02-4"
await_state "$d" "DONE 0"
pass '13 SIGKILL recovery, output and ID continuity'
