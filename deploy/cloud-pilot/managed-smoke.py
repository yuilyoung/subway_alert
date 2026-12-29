"""Exercise the packaged API and JDBC over TLS against an isolated PostgreSQL."""
import hashlib
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from smoke_api_access import isolated_java_environment, request
from smoke_postgres import Database, JarServer, SmokeFailure, json_request, require


class ManagedJar(JarServer):
    def __init__(self, jar, database, api_token, ca, private_values=()):
        super().__init__(jar, database, api_token, private_values)
        self.ca = ca

    def launch(self):
        env = isolated_java_environment()
        env.update(
            SERVER_ADDRESS='127.0.0.1', PORT=str(self.port),
            MONITOR_STORE='postgres-managed', MONITOR_DB_URL=self.database.url,
            MONITOR_DB_USER=self.database.user, MONITOR_DB_PASSWORD=self.database.password,
            MONITOR_DB_SSL_ROOT_CERT=self.ca, SUBWAY_API_TOKENS=self.api_tokens,
            FCM_ENABLED='false', SEOUL_SUBWAY_KEY='sample', MONITOR_POLL_INTERVAL_MS='3600000',
        )
        self.log = tempfile.TemporaryFile()
        self.process = subprocess.Popen(
            ['java', '-jar', str(self.jar), '--monitor.poll-interval-ms=3600000'], env=env,
            stdout=self.log, stderr=subprocess.STDOUT,
        )


def expect_startup_refusal(server, stage):
    server.launch()
    try:
        try:
            result = server.process.wait(timeout=20)
        except subprocess.TimeoutExpired:
            raise SmokeFailure(stage) from None
        require(result != 0, stage)
    finally:
        server.close()


def exercise(db_query, port, jar, ca):
    actor = 'subway_receipt_runtime'
    password = 'isolated-test-receipt-password'
    url = f'jdbc:postgresql://localhost:{port}/postgres?sslmode=verify-full'
    db = Database(url, actor, password, {})
    api_token, receipt_secret = secrets.token_urlsafe(32), secrets.token_hex(32)
    ident, fcm_stub = str(uuid.uuid4()), 'this-fixture-never-sends-fcm'
    path = '/api/monitor-sessions/' + ident
    private = (receipt_secret, fcm_stub)
    body = json.dumps({
        'lineId': '2', 'trainId': 'fixture-nonmatching', 'direction': 'INNER',
        'previousStation': '선릉', 'destinationStation': '삼성', 'fcmToken': fcm_stub, 'mode': 'TEST',
    })
    wrong_host = Database(url.replace('//localhost:', '//127.0.0.1:'), actor, password, {})
    expect_startup_refusal(ManagedJar(jar, wrong_host, api_token, ca), 'wrong-tls-host-was-accepted')
    print('PASS TLS verifies hostname')
    db_query('GRANT authenticated TO subway_receipt_runtime')
    try:
        expect_startup_refusal(ManagedJar(jar, db, api_token, ca), 'inherited-role-was-accepted')
    finally:
        db_query('REVOKE authenticated FROM subway_receipt_runtime')
    print('PASS managed role refuses inherited privileges')
    with ManagedJar(jar, db, api_token, ca, private) as first:
        _, _, raw_health = request(first.port, '/api/health')
        require(json.loads(raw_health)['pushEnabled'] is False, 'fcm-must-remain-disabled')
        created = json_request(first.port, '/api/monitor-sessions', api_token, 'POST', body, receipt_secret, ident)
        require(created['status'] == 'TRACKING' and created['mode'] == 'TEST', 'managed-registration')
        require(db_query("""
          SELECT count(*) FROM pg_stat_ssl
          JOIN pg_stat_activity USING (pid) WHERE ssl AND usename='subway_receipt_runtime'
            AND application_name='subway-alert-monitor-store'
        """) == '1', 'dedicated-tls-connection-required')
        expect_startup_refusal(ManagedJar(jar, db, api_token, ca, private), 'second-lock-owner-was-accepted')
        digest, state = db_query("SELECT session_hash, state FROM subway_alert_private.monitor_receipts").split('|')
        require(digest == hashlib.sha256(receipt_secret.encode()).hexdigest() and state == 'TRACKING',
                'private-receipt-record')
    print('PASS TLS/DML-only registration, single advisory-lock owner, hashed receipt, disabled FCM')
    with ManagedJar(jar, db, api_token, ca, private) as restarted:
        after = json_request(restarted.port, path, api_token, secret=receipt_secret)
        require(after['status'] == 'CANCELLED' and after['expiresAt'] == created['expiresAt'], 'durable-safe-stop')
        # The control role is connected to the fresh loopback cluster.
        pid = db_query("""
          SELECT pid FROM pg_stat_activity WHERE usename='subway_receipt_runtime'
            AND application_name='subway-alert-monitor-store'
        """)
        require(re.fullmatch(r'[1-9][0-9]*', pid) is not None, 'test-session-identity')
        require(db_query('SELECT pg_terminate_backend(' + pid + ')') == 't', 'disconnect-fixture')
        json_request(restarted.port, path, api_token, secret=receipt_secret, status=503)
    print('PASS restart cancels tracking, copied receipt restores, broken JDBC fails closed')


if __name__ == '__main__':
    try:
        psql, root, port_text, jar, ca = sys.argv[1:]
        directory = Path(root).resolve(strict=True)
        require(re.fullmatch(r'subway-pg-pilot\.[a-zA-Z0-9]+', directory.name) is not None,
                'isolated-native-directory')
        port = int(port_text)
        require(1024 <= port <= 65535, 'isolated-native-port')
        def query(sql):
            return subprocess.check_output(
                [psql, '-h', str(directory), '-p', str(port), '-U', 'postgres', '-d', 'postgres',
                 '-XqAtw', '-v', 'ON_ERROR_STOP=1', '-c', sql],
                env=isolated_java_environment(), text=True, timeout=10).strip()
        require(query('SHOW data_directory') == str(directory / 'data'), 'isolated-native-data-directory')
        exercise(query, port, Path(jar), ca)
    except (OSError, SmokeFailure, subprocess.SubprocessError, ValueError) as exc:
        # SmokeFailure carries only fixed stage names. Other diagnostics can include credentials.
        print('FAIL managed smoke', str(exc) if isinstance(exc, SmokeFailure) else type(exc).__name__)
        sys.exit(1)
