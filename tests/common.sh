# Sourced by the two test suites. Always use a fresh, private job directory.
set -euo pipefail
export LC_ALL=C COLUMNS=100 LINES=30
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
s= w= other= quiet=
cd "$work"
for exe in client server worker; do ln -s "$root/$exe" "$exe"; done

cleanup() {
    rc=$?
    trap - EXIT
    set +e
    for pid in "$quiet" "$other" "$w" "$s"; do
        if [[ -n $pid ]]; then kill -TERM "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; fi
    done
    if ((rc)); then
        for log in server.txt worker.txt jobs.log; do
            if [[ -f $log ]]; then echo "---- $log"; tail -n 15 "$log"; fi
        done
    fi
    cd "$root"
    rm -rf -- "$work"
    exit "$rc"
}
trap cleanup EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "PASS $*"; }
expect() { [[ $1 == "$2" ]] || fail "expected '$2', got '$1'"; }
ms() { date +%s%3N; }
C() { timeout 4 ./client 127.0.0.1 5000 "$@"; }

start_server() {
    : >server.txt
    ./server 5000 >server.txt 2>&1 & s=$!
    for ((i=0; i<100; i++)); do
        if grep -qx 'server: listening on port 5000' server.txt; then
            kill -0 "$s" && return 0
        fi
        sleep 0.02
    done
    fail "server did not start"
}
start_worker() {
    : >worker.txt
    ./worker 127.0.0.1 5000 "$1" >worker.txt 2>&1 & w=$!
    for ((i=0; i<100; i++)); do
        if grep -qx "worker: connected to 127.0.0.1:5000, K=$1" worker.txt &&
           grep -q "registered K=$1" server.txt; then return 0; fi
        sleep 0.02
    done
    fail "worker did not register"
}
stop_pid() {
    local before=$(ms)
    kill -TERM "$1"
    for ((i=0; i<100; i++)); do
        if ! kill -0 "$1" 2>/dev/null; then break; fi
        sleep 0.02
    done
    if kill -0 "$1" 2>/dev/null; then kill -KILL "$1"; fail "shutdown stalled"; fi
    wait "$1"
    (( $(ms) - before < 2000 )) || fail "shutdown slower than two seconds"
}
await_state() {
    local job=$1 state=$2 end=$(( $(ms) + ${3:-3000} )) line
    while :; do
        line=$(C status "$job")
        if [[ $line == "$job $state" ]]; then return 0; fi
        (( $(ms) < end )) || fail "waiting for $job $state, got $line"
        sleep .025
    done
}
no_zombies() {
    if ps -o stat= --ppid "$1" | grep -q '^Z'; then fail "zombies under $1"; fi
}
no_sleep() {
    if pgrep -xf "sleep $1" >/dev/null; then fail "sleep $1 survived"; fi
}
fds() { ls "/proc/$1/fd" | wc -l; }
