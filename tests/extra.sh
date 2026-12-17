#!/usr/bin/env bash
source "$(dirname "$0")/common.sh"

rc=0
C status T02-1 >actual 2>err || rc=$?
expect "$rc" 3
expect "$(cat err)" "client: cannot connect to 127.0.0.1:5000"
touch out
rc=0
timeout 2 ./server 5000 >startup.txt 2>&1 || rc=$?
expect "$rc" 1
grep -qx 'open output directory: Not a directory' startup.txt
[[ ! -e jobs.log ]]
rm out
pass 'reject a regular file named out before listening'
start_server
printf 'SUBMIT 10 0 unfinished' | nc -N 127.0.0.1 5000
a=$(C submit "echo first" 10 0)
expect "$a" T02-1
rc=0
C fetch "$a" >actual 2>err || rc=$?
expect "$rc" 1
[[ ! -s actual ]]
expect "$(cat err)" "$a NOT FINISHED"
q=$(C submit "echo never" 10 9)
expect "$(C cancel "$q")" "$q CANCELLED"
rc=0
C cancel "$q" >actual || rc=$?
expect "$rc" 1
expect "$(cat actual)" "$q ALREADY FINISHED"
pass 'incomplete request, offline exit, pending fetch and queued cancel'

# Hold back the worker to expose both aging and the FIFO tie break.
sleep 5.2
b=$(C submit "echo second" 10 1)
c=$(C submit "echo third" 10 9)
start_worker 1
await_state "$b" "DONE 0"
expect "$(awk '/server: sent/{print $3}' server.txt | paste -sd,)" "$c,$a,$b"
grep '^server: sent' server.txt
pass 'priority, aging and tie break'

id=$(C submit 'printf "a\000b"; printf "c" >&2; printf "d"' 10)
await_state "$id" "DONE 0"
C fetch "$id" >actual
printf 'a\000bcd' | cmp - actual
id=$(C submit 'head -c 1048576 /dev/zero' 10)
await_state "$id" "DONE 0"
C fetch "$id" >actual
head -c 65536 /dev/zero | cmp - actual
id=$(C submit 'kill -TERM $$' 10)
await_state "$id" "KILLED SIGNAL 15"
pass 'NUL, no final LF, stderr ordering, output cap and signal'

stop_pid "$w"; w=
start_worker 2
a=$(C submit "sleep 8" 20)
b=$(C submit "sleep 8" 20)
c=$(C submit "echo extra" 20)
await_state "$a" "RUNNING"
await_state "$b" "RUNNING"
expect "$(C status "$c")" "$c QUEUED"
./worker 127.0.0.1 5000 >other.txt 2>&1 & other=$!
await_state "$c" "DONE 0"
stop_pid "$w"; w=
await_state "$a" "KILLED SIGNAL 9"
await_state "$b" "KILLED SIGNAL 9"
stop_pid "$other"; other=
pass 'two slots, a second worker, and SIGTERM for both slots'

stop_pid "$s"; s=
printf 'UNRECOGNIZED record\nSTATE %s KILL' "$c" >>jobs.log
start_server
expect "$(C status "$c")" "$c DONE 0"
expect "$(C fetch "$c")" extra
if grep -q "STATE $c KILL" jobs.log; then fail 'torn tail retained'; fi
expect "$(grep -c "^SUBMIT $c " jobs.log)" 1
pass 'unknown entry, torn tail and replay without duplication'
