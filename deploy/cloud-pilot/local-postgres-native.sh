#!/usr/bin/env bash
# Exercise SQL, JDBC and the HTTP entry points in a new loopback-only cluster.
set -euo pipefail
cd "$(dirname "$0")/../.."
pgbin="$(realpath "${1:?supply local PostgreSQL bin directory}")"
jar="$(realpath "${2:-server/target/subway-alert-server-0.1.0.jar}")"
"$pgbin/postgres" --version | grep -E '^postgres \(PostgreSQL\) 17\.'
test -f "$jar"
work="$(mktemp -d "${TMPDIR:-/tmp}/subway-pg-pilot.XXXXXX")"
started=false
cleanup() {
    if "$started"; then "$pgbin/pg_ctl" -D "$work/data" stop -s -m fast; fi
    # Reclaim only the fresh test cluster, certificate and logs allocated above.
    test -n "$work" && rm -r -- "$work"
}
trap cleanup EXIT
umask 077
"$pgbin/initdb" -D "$work/data" --auth-local=trust --auth-host=scram-sha-256 -U postgres --locale=C >"$work/init.log"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
    -addext subjectAltName=DNS:localhost -keyout "$work/data/server.key" -out "$work/data/server.crt" >/dev/null 2>&1
port="$(python3 - <<'PY'
import socket
with socket.socket() as s:
    s.bind(('127.0.0.1', 0))
    print(s.getsockname()[1])
PY
)"
cat >"$work/data/pg_hba.conf" <<'HBA'
local all all trust
hostssl all all 127.0.0.1/32 scram-sha-256
HBA
"$pgbin/pg_ctl" -D "$work/data" -l "$work/db.log" \
   -o "-c listen_addresses=127.0.0.1 -c unix_socket_directories='$work' -p $port -c ssl=on -c jit=off" -w start
started=true
for script in deploy/cloud-pilot/postgres-fixture.sql supabase/pilot/receipt-store.sql supabase/pilot/account-favorites.sql deploy/cloud-pilot/postgres-isolation.sql; do
    env -i PATH="$PATH" "$pgbin/psql" -h "$work" -p "$port" -U postgres -d postgres -XqAtw -v ON_ERROR_STOP=1 <"$script"
done
python3 -B deploy/cloud-pilot/managed-smoke.py "$pgbin/psql" "$work" "$port" "$jar" "$work/data/server.crt"
