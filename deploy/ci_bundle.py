#!/usr/bin/env python3
"""Build a local image from the verified JAR or rehearse the saved image offline.

The workflow must download artifacts from this same run. Digests detect corruption
and mismatched inputs, not a malicious producer. No deployment or registry push.
"""
import argparse
from contextlib import contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import platform
import re
import secrets
import shutil
import subprocess
import tarfile
import tempfile
import threading
import time
import zipfile

if __package__:
    from .smoke_api_access import request
else:
    from smoke_api_access import request

ROOT = Path(__file__).resolve().parents[1]
REPO = 'yuilyoung/subway_alert'
RUNTIME = 'eclipse-temurin:17-jre-jammy'
CACHED_JDK = 'maven:3.9.9-eclipse-temurin-17'
LABELS = ('repo', 'sha', 'run', 'jar_sha256', 'runtime')
HEX = r'[0-9a-f]{64}'


class Failure(Exception):
    """Only fixed stage names are safe for the job log."""


def require(ok, stage):
    if not ok:
        raise Failure(stage)


def docker(*args, token=None, timeout=150, payload=None):
    env = {'PATH': os.environ['PATH']}
    if token is not None:
        env['SUBWAY_API_TOKENS'] = token
    try:
        # Keep buildx state and registry configuration outside the user's home.
        with tempfile.TemporaryDirectory(prefix='bundle-docker-') as config:
            env['DOCKER_CONFIG'] = config
            result = subprocess.run(['docker', *args], input=payload, capture_output=True,
                                    timeout=timeout, env=env)
    except (OSError, subprocess.SubprocessError):
        raise Failure('docker-' + args[0]) from None
    require(result.returncode == 0, 'docker-' + args[0])
    return result.stdout if payload is not None else result.stdout.decode().strip()


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def identity(args):
    require(re.fullmatch('[a-f0-9]{40}', args.sha) and re.fullmatch('[1-9][0-9]{0,19}', args.run)
            and args.arch in ('amd64', 'arm64'), 'identity')
    attempt = args.attempt
    require((args.local_jdk and attempt is None)
            or (isinstance(attempt, str) and re.fullmatch('[1-9][0-9]{0,19}', attempt)),
            'attempt')
    profile = 'local-jdk' if args.local_jdk else 'ci'
    run_identity = f'{args.run}-{attempt}' if attempt is not None else args.run
    tag = f'subway-alert:{profile}-{args.sha}-{run_identity}-{args.arch}'
    record = dict(repo=REPO, sha=args.sha, run=args.run, arch=args.arch, tag=tag,
                  runtime=CACHED_JDK if args.local_jdk else RUNTIME)
    if attempt is not None:
        record['attempt'] = attempt
    return record


def labels_for(record):
    return (*LABELS, 'attempt') if 'attempt' in record else LABELS


def sums(folder):
    return ''.join(f'{digest(folder / name)}  {name}\n' for name in ('candidate.tar', 'manifest.json'))


def write_manifest(folder, record):
    (folder / 'manifest.json').write_text(json.dumps(record, sort_keys=True, indent=2) + '\n')
    (folder / 'SHA256SUMS').write_text(sums(folder))


def verify(args):
    folder = args.bundle
    for name in ('manifest.json', 'SHA256SUMS', 'candidate.tar'):
        path = folder / name
        require(path.is_file() and not path.is_symlink(), 'missing-file')
    require((folder / 'SHA256SUMS').read_text() == sums(folder), 'checksums')
    record = json.loads((folder / 'manifest.json').read_text())
    expected = identity(args)
    require(isinstance(record, dict) and set(record) == set(expected) | {'image_id', 'tar_sha256', 'jar_sha256'}
            and all(record[k] == v for k, v in expected.items()), 'provenance')
    require(re.fullmatch('sha256:' + HEX, record['image_id']) and re.fullmatch(HEX, record['jar_sha256'])
            and record['tar_sha256'] == digest(folder / 'candidate.tar'), 'digests')
    if args.jar:
        require(record['jar_sha256'] == digest(args.jar), 'verified-jar')
    return record


def inspect_image(tag, labels):
    fmt = '{{.Id}}|{{.Os}}|{{.Architecture}}|{{.Config.User}}|' + '|'.join(
        '{{index .Config.Labels "subway.' + key + '"}}' for key in labels)
    values = docker('image', 'inspect', '--format', fmt, tag).split('|')
    require(len(values) == 4 + len(labels) and values[1] == 'linux'
            and values[3] == '10001:10001', 'runtime-policy')
    return dict(image_id=values[0], arch=values[2], **dict(zip(labels, values[4:])))


def verify_image(record):
    labels = labels_for(record)
    actual = inspect_image(record['tag'], labels)
    require(all(actual[k] == record[k] for k in (*labels, 'image_id', 'arch')), 'image-identity')


def build(args):
    meta = identity(args)
    require(args.jar and args.jar.is_file(), 'missing-jar')
    args.bundle.mkdir(parents=True, exist_ok=True)
    require(not any(args.bundle.iterdir()), 'nonempty-bundle')
    with tempfile.TemporaryDirectory() as tmp:
        jar = Path(tmp) / 'server.jar'
        shutil.copyfile(args.jar, jar)
        shutil.copyfile(ROOT / 'deploy/Dockerfile.candidate', Path(tmp) / 'Dockerfile')
        with zipfile.ZipFile(jar) as z:
            require('BOOT-INF/classes/com/subwayalert/server/SubwayAlertApplication.class' in z.namelist()
                    and 'org/springframework/boot/loader/launch/JarLauncher.class' in z.namelist(), 'server-jar')
        meta['jar_sha256'] = digest(jar)
        flags = [arg for key in labels_for(meta) for arg in ('--label', 'subway.' + key + '=' + meta[key])]
        docker('build', '--network=none', '--platform=linux/' + args.arch,
               '--build-arg', 'RUNTIME=' + meta['runtime'], *flags, '--tag', meta['tag'], tmp, timeout=480)
    meta['image_id'] = inspect_image(meta['tag'], labels_for(meta))['image_id']
    verify_image(meta)
    archive = args.bundle / 'candidate.tar'
    docker('save', '--output', str(archive), meta['tag'], timeout=300)
    meta['tar_sha256'] = digest(archive)
    write_manifest(args.bundle, meta)
    return verify(args)


def load(args):
    record = verify(args)
    archive = args.bundle / 'candidate.tar'
    # Only read Docker's small index. Never extract the archive into the checkout.
    with tarfile.open(archive, mode='r:') as tar:
        indexes = [m for m in tar if m.name == 'manifest.json']
        require(len(indexes) == 1 and indexes[0].isfile() and indexes[0].size < 1024 * 1024, 'tar-index')
        images = json.load(tar.extractfile(indexes[0]))
        require(len(images) == 1 and images[0].get('RepoTags') in (
            [record['tag']], ['docker.io/library/' + record['tag']]), 'tar-tag')
    docker('load', '--input', str(archive), timeout=300)
    verify_image(record)
    return record


@contextmanager
def container(record, token):
    # No published ports, Docker socket, external network or host volumes.
    cid = docker('create', '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL',
                 '--security-opt=no-new-privileges', '--tmpfs=/tmp:rw,noexec,nosuid,size=128m',
                 '-e', 'SUBWAY_API_TOKENS', '-e', 'SERVER_ADDRESS=127.0.0.1',
                 '-e', 'FCM_ENABLED=false', '-e', 'MONITOR_STORE=memory', '-e', 'SEOUL_SUBWAY_KEY=sample',
                 '-e', 'JAVA_TOOL_OPTIONS=-Xmx256m', record['image_id'],
                 '--monitor.poll-interval-ms=3600000', token=token)
    require(re.fullmatch(HEX, cid), 'container-id')
    try:
        docker('start', cid)
        actual = docker('inspect', '--format',
                        '{{.Image}}|{{.HostConfig.NetworkMode}}|{{.HostConfig.ReadonlyRootfs}}', cid)
        require(actual == record['image_id'] + '|none|true', 'container-policy')
        docker('exec', cid, 'sh', '-ec',
               'test "$SEOUL_SUBWAY_KEY" = sample && test "$FCM_ENABLED" = false && test "$MONITOR_STORE" = memory')
        check = docker('exec', cid, 'sha256sum', '/app/server.jar')
        require(check == record['jar_sha256'] + '  /app/server.jar', 'container-jar')
        yield cid
    finally:
        # Only the exact id returned by this invocation of docker create.
        docker('rm', '--force', cid)


class Loopback(BaseHTTPRequestHandler):
    """Send one bounded HTTP request via stdin to the container's own loopback.

    No bridge network is needed, including on runners that lack Docker iptables.
    The command is constant. No user data, tokens or headers enter its arguments.
    """
    timeout = 10

    def log_message(self, *args):
        pass

    def forward(self):
        size = int(self.headers.get('Content-Length', '0'))
        if not 0 <= size <= 65536 or not self.path.startswith('/api/') or 'Transfer-Encoding' in self.headers:
            self.send_error(400)
            return
        lines = [self.requestline, 'Connection: close']
        lines.extend(k + ': ' + v for k, v in self.headers.raw_items() if k.lower() != 'connection')
        wire = ('\r\n'.join(lines) + '\r\n\r\n').encode('latin1') + self.rfile.read(size)
        try:
            response = docker('exec', '-i', self.server.cid, 'bash', '-ec',
                              'exec 3<>/dev/tcp/127.0.0.1/8080; cat >&3; cat <&3',
                              timeout=8, payload=wire)
            self.wfile.write(response)
        except (Failure, OSError):
            self.send_error(502)

    do_GET = do_POST = do_DELETE = forward


@contextmanager
def relay(cid):
    with ThreadingHTTPServer(('127.0.0.1', 0), Loopback) as server:
        server.cid = cid
        thread = threading.Thread(target=server.serve_forever, args=(0.1,), daemon=True)
        thread.start()
        try:
            yield server.server_port
        finally:
            server.shutdown()
            thread.join(timeout=5)


def probe(cid, token):
    deadline = time.monotonic() + 100
    while True:
        health = docker('inspect', '--format', '{{.State.Running}}|{{.State.Health.Status}}', cid)
        if health == 'true|healthy':
            break
        require(health == 'true|starting' and time.monotonic() < deadline, 'container-health')
        time.sleep(1)
    with relay(cid) as port:
        status, _, body = request(port, '/api/health')
        require(status == 200 and json.loads(body).get('pushEnabled') is False, 'health')
        lines = '/api/lines'
        if not token:
            require(request(port, lines)[0] == 503, 'fail-closed')
            return
        require(request(port, lines)[0] == 401 and request(port, lines, 'wrong')[0] == 401
                and request(port, lines, token, duplicate=True)[0] == 401, 'auth-denied')
        status, _, body = request(port, lines, token)
        require(status == 200 and any(row.get('id') == '2' for row in json.loads(body)), 'auth-ok')
        # Same JS client as packaged-server smoke. Simulate response loss,
        # replay, status, disabled push, cancellation and legacy record cleanup.
        result = subprocess.run(['node', str(ROOT / 'mobile/integration/registration.cjs'), str(port)],
                                env={'PATH': os.environ['PATH'], 'SMOKE_DEVICE_KEY': token},
                                capture_output=True, timeout=45)
        require(result.returncode == 0, 'mobile-registration')


def rehearse(record, report=None):
    # This is a same-image configuration rollback, never a previous release test.
    with container(record, '') as previous:
        probe(previous, '')
        docker('stop', '--time=12', previous)
        try:
            token = secrets.token_urlsafe(32)
            with container(record, token) as candidate:
                probe(candidate, token)
        finally:
            if report is not None:
                report['rollback'] = 'failed'
            docker('start', previous)
            probe(previous, '')
            if report is not None:
                report['rollback'] = 'same-image-503'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage', choices=['build', 'qa'])
    parser.add_argument('--jar', type=Path, help='Maven verify output, required for build and recommended for QA')
    parser.add_argument('--bundle', type=Path, required=True)
    parser.add_argument('--sha', required=True)
    parser.add_argument('--run', required=True)
    parser.add_argument('--attempt', help='Required for CI bundles. Legacy local JDK bundles omit it.')
    parser.add_argument('--arch', choices=['amd64', 'arm64'], required=True)
    parser.add_argument('--local-jdk', action='store_true', help='Exercise cached JDK locally, never a CI JRE artifact')
    args = parser.parse_args()
    report = {'status': 'failed', 'stage': args.stage}
    try:
        native = {'x86_64': 'amd64', 'aarch64': 'arm64', 'arm64': 'arm64'}.get(platform.machine())
        require(args.arch == native, 'native-architecture')
        if args.stage == 'build':
            report.update(build(args))
        else:
            meta = load(args)
            report.update(meta)
            rehearse(meta, report)
            report.update(checks=['network-none', 'loopback-health-200', 'auth-503-401-200',
                'sample-config', 'test-mobile-recovery', 'fcm-disabled', 'same-image-rollback-503'])
        report['status'] = 'passed'
    except Failure as exc:
        report['error'] = str(exc)
    except Exception as exc:
        # Never serialize Docker diagnostics, request bodies, task environments or credentials.
        report['error'] = type(exc).__name__
    print(json.dumps(report, sort_keys=True))
    return 0 if report['status'] == 'passed' else 1


if __name__ == '__main__':
    raise SystemExit(main())
