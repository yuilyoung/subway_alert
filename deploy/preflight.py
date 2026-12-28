#!/usr/bin/env python3
"""Offline review of repository defaults only. No credentials or runtime discovery."""
import argparse
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVER = 'server/src/main/java/com/subwayalert/server/'


def read_public(relative):
    """Only source names fixed below. Do not follow links into a private file."""
    path = ROOT / relative
    try:
        if path.resolve(strict=True) == path and path.is_file():
            return path.read_text(encoding='utf-8')
    except (OSError, UnicodeError, RuntimeError):
        pass
    return ''


def active(text):
    return '\n'.join(line.rstrip() for line in text.split('\n')
                     if line.strip() and not line.lstrip().startswith('#'))


# Recognize only this project's two reviewed layouts. No YAML expansion, .env,
# includes or fallback to Docker. Extra ports, duplicate keys and unknown fields
# must get a new review, even if a known safe line still occurs in the template.
LOCAL = '''services:
  backend:
    build:
      context: ./server
      dockerfile: Dockerfile
    image: subway-alert-backend:local
    ports:
      - target: 8080
        published: "${BACKEND_PORT:-8080}"
        host_ip: 127.0.0.1
        protocol: tcp
    environment:
      SERVER_ADDRESS: "0.0.0.0"
      PORT: "8080"
      SEOUL_SUBWAY_KEY: "sample"
      FCM_ENABLED: "false"
      SUBWAY_API_TOKENS: "${SUBWAY_API_TOKENS:-}"
      JAVA_TOOL_OPTIONS: "-XX:MaxRAMPercentage=75.0 -Djava.io.tmpdir=/tmp"
    init: true
    restart: "no"
    read_only: true
    tmpfs:
      - /tmp:rw,noexec,nosuid,size=128m
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    stop_grace_period: 20s'''

DEVICE = '''services:
  backend:
    image: subway-alert-backend:device-test
    ports: !override
      - target: 8080
        published: "18080"
        host_ip: 127.0.0.1
        protocol: tcp
    environment:
      SUBWAY_API_TOKENS: "${SUBWAY_API_TOKENS:?Generate a private tester key file}"
      FCM_ENABLED: "true"
      FIREBASE_PROJECT_ID: "${DEVICE_FIREBASE_PROJECT_ID:?Set the Firebase project ID}"
      GOOGLE_APPLICATION_CREDENTIALS: /run/secrets/firebase-admin.json
      SEOUL_SUBWAY_KEY: "${DEVICE_SEOUL_SUBWAY_KEY:-sample}"
    volumes:
      - type: bind
        source: "${DEVICE_FIREBASE_CREDENTIALS_FILE:?Set the absolute service account file path}"
        target: /run/secrets/firebase-admin.json
        read_only: true
        bind:
          create_host_path: false'''


def source(path):
    return re.sub(r'/\*.*?\*/|//[^\n]*', '', read_public(path), flags=re.S)


def java(name):
    return source(SERVER + name + '.java')


def number(text, pattern):
    values = sorted(set(re.findall(pattern, text)))
    return int(values[0]) if len(values) == 1 and re.fullmatch('[1-9][0-9]{0,5}', values[0]) else 0


def includes(source, *markers):
    return all(marker in source for marker in markers)


def poll_limit(monitor):
    # Receipt persistence can add a store argument. All constructors must agree.
    source = ''.join(monitor.split())
    if not (includes(source, 'if(budgetUsed>=dailyLimit)', '++budgetUsed;') or
            includes(source, 'date.isBefore(day)||(date.equals(day)&&used>=limit)',
                     'if(budget.blockedOn(today,dailyLimit))return;',
                     'budget=newPollBudget(today,today.isAfter(budget.day())?1:budget.used()+1);')):
        return 0
    return number(source, r'this\(gateway,Clock\.systemUTC\(\),([^,)]*)')


def optional_firebase_config(text):
    """Match the reviewed Expo opt-in without evaluating JavaScript or depending on its layout."""
    reviewed = """module.exports = ({config}) => {
        const googleServicesFile = process.env.GOOGLE_SERVICES_JSON;
        return {...config, android: {...config.android, ...(googleServicesFile ? {googleServicesFile} : {})}};
    };"""

    def tokens(js):
        parts = re.findall(r'[a-zA-Z_$][a-zA-Z_0-9$]*|=>|\.\.\.|\S', js)
        return [part for index, part in enumerate(parts)
                if part != ',' or parts[index + 1:index + 2] != ['}']]

    return tokens(text) == tokens(reviewed)


def audit():
    """Static checks detect source drift. No inference about running instances."""
    limits = java('access/ApiRateLimits')
    provider = java('live/SeoulTrainProvider')
    monitor = java('monitor/MonitorService')
    scheduler = java('monitor/MonitorScheduler')
    direct = number(limits, r'exhausted=liveUsed>=(\d+);')
    polls = poll_limit(monitor)
    pages = number(provider, r'DAILY_LIVE_PAGES\s*=\s*(\d+);')
    checks = {
        'compose.yaml': active(read_public('compose.yaml')) == LOCAL,
        'compose.device.yaml': active(read_public('compose.device.yaml')) == DEVICE,
        'api': includes(java('access/ApiAccessFilter'),
                        '@Value("${SUBWAY_API_TOKENS:}")',
                        'if(tokenHashes.isEmpty()) { reject(response,503,"API_UNAVAILABLE"); return; }',
                        'if(key<0) { reject(response,401,"API_UNAUTHORIZED"); return; }'),
        'quota': (0 < direct <= 240 and 0 < polls <= 600 and 0 < pages <= 1000
                  and includes(limits, '"/api/live/trains".equals(path)', 'liveUsed++;',
                               'liveDate==null || today.isAfter(liveDate)',
                               'if(today.isBefore(liveDate) || exhausted)')
                  and includes(provider, 'private synchronized void reserveLivePage()', 'pagesUsed++;',
                               'if(!sample)reserveLivePage();\n        Page page=parse(transport.get(url)',
                               'today.isBefore(budgetDay) || pagesUsed>=DAILY_LIVE_PAGES',
                               'pageSize=sample?5:1000;', 'if(start>5000)')),
        'monitor': (includes(monitor, 'sessions=new LinkedHashMap<>();', 'MAX_SESSIONS=500,',
                             '!"TEST".equals(req.mode())', '!"SAMPLE".equals(result.mode())')
                    and 'checkedAt.minusSeconds(60)' in provider
                    and includes(scheduler, 'provider=SeoulTrainProvider.sample(mapper);',
                                 'fixedDelayString="${monitor.poll-interval-ms:120000}"')),
        'dispatch': (
            includes(java('monitor/DispatchBudget'), 'BATCH=10;', 'CAPACITY=2*BATCH;',
                     'PERIOD=TimeUnit.SECONDS.toNanos(120)/BATCH;')
            and includes(scheduler, '@Scheduled(fixedDelay=1000,initialDelay=1000)',
                         'public void dispatch(){service.dispatchWaiting();}')
            and includes(monitor, 'MANUAL_TESTS_PER_MINUTE=30;', '!dispatchBudget.reserve()',
                         'job.event().ttlMillis(now,nanos.getAsLong(),s.expires)==0',
                         'Duration.between(checked,cutoff).toNanos()-elapsed',
                         'TimeUnit.NANOSECONDS.toSeconds(remaining)-1',
                         '|| ttlMillis==0)', 's.delivery="SENDING";persist(s);',
                         'gateway.send(target,s.previous,s.destination,"TEST",ttlMillis)')
            and '.setTtl(envelope.ttlMillis())' in java('push/FirebaseNotificationGateway')),
        'transport': (
            includes(provider, 'if(!https && !("http".equalsIgnoreCase(base.getScheme()) && "sample".equals(key)))',
                     'followRedirects(HttpClient.Redirect.NEVER)')
            and "protocol!=='https' && !(development && local && protocol==='http')" in source('mobile/src/apiAccess.js')),
        'firebase': (
            includes(java('push/NotificationConfiguration'), '!"true".equalsIgnoreCase(enabled)',
                     'GoogleCredentials.getApplicationDefault()')
            and optional_firebase_config(source('mobile/app.config.js'))
            and includes(active(read_public('.github/workflows/ci.yml')),
                         'workflow_dispatch:\n    inputs:\n      firebase_android:',
                         'type: boolean\n        default: false',
                         "if: github.event_name == 'workflow_dispatch' && inputs.firebase_android && github.ref == 'refs/heads/main'\n"
                         "        env:\n          FIREBASE_ANDROID_CONFIG_BASE64: "
                         "${{ secrets.FIREBASE_ANDROID_CONFIG_BASE64 }}")),
    }
    passed = all(checks.values())
    return {
        'scope': '저장소의 공개 템플릿과 소스 정적 검사 · 실행 환경, 외부 연결, 기기 수신 미확인',
        'test': 'PASS' if passed else 'FAIL',
        'checks': checks,
        'defaults': [
            'Compose 기본 127.0.0.1:8080 · SAMPLE · FCM 꺼짐 · 기기 키가 비면 보호 API 503',
            '기기 시험용 Compose 127.0.0.1:18080 · FCM 활성화 요청 · Firebase Android 빌드는 수동 선택',
            f'서울 날짜 기준 프로세스당 SAMPLE 직접 {direct}회 + 공유 {polls}회 = 최대 {direct + polls}회/일',
            f'LIVE 조회 최대 {direct}회 × 5페이지 = {direct * 5:,}페이지 · 하루 {pages:,}페이지 시도 허용 후 429',
            'TEST 세션 최대 500개 · /tmp 128 MiB · Compose에 CPU와 컨테이너 메모리 한도 없음',
            '자동 TEST는 한 번에 10건, 초기 최대 20건, 12초마다 1건 충전 · 만료된 관측 재전송 금지',
            'TEST 기본 120초 조회 간격은 60초 유효 관측을 놓칠 수 있음',
        ] if passed else [],
        # This branch implements TEST only. A source check must never approve a release.
        'release': 'BLOCKED',
        'blockers': {
            'live': 'LIVE는 조회 전용. 서울 API 실키 HTTPS 연동과 경로·방향·탑승·알림 지연 검증 필요',
            'fcm': '같은 Firebase 프로젝트의 Android 설정과 서버 인증 정보(ADC) 필요. FCM 수락과 기기 표시를 따로 검증',
            'quota': '기본 설정은 단일 프로세스 메모리 사용. 재시작 복구와 여러 인스턴스의 실키별 공유 예산 검증 필요',
            'coverage': '장시간 조회 간격, 부분 샘플, 전송 대기 및 과부하로 하차 시점을 놓칠 수 있음. 실사용 보장 불가',
            'device': '승인된 HTTPS 시험 주소와 실물 기기에서 DNS·443·권한·절전·취소·잠금화면·재연결 확인 필요',
            'resources': '상시 가동, 부하별 CPU·메모리와 비용 미검증. /api/health 성공만으로는 알림 가용성 확인 불가',
        },
    }


class Options(argparse.ArgumentParser):
    def error(self, message):
        # argparse normally echoes unknown arguments, including pasted credentials.
        super().error('사용 가능한 옵션은 --json, --require-release, --help 입니다.')


def main(argv=None):
    parser = Options(description='소스의 TEST 기본값을 오프라인으로 점검합니다. 설정이나 키 입력은 받지 않습니다.',
                     allow_abbrev=False)
    parser.add_argument('--require-release', action='store_true',
                        help='출시 차단 항목이 있으면 실패합니다. 현재 TEST 전용 버전은 항상 차단됩니다.')
    parser.add_argument('--json', action='store_true', help='동일한 판정을 JSON으로 표시합니다.')
    args = parser.parse_args(argv)
    result = audit()
    if args.json:
        print(json.dumps(result, ensure_ascii=False))
    else:
        print(result['scope'])
        print('TEST', result['test'])
        for name, passed in result['checks'].items():
            if not passed:
                print(f'  [확인 필요] {name} 공개 설정 또는 코드가 검토 기준과 다릅니다.')
        for item in result['defaults']:
            print('  -', item)
        print('RELEASE', result['release'])
        for name, reason in result['blockers'].items():
            print(f'  [{name}] {reason}')
    return int(result['test'] != 'PASS' or (args.require_release and result['release'] != 'PASS'))


if __name__ == '__main__':
    raise SystemExit(main())
