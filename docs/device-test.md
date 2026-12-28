# Mac에서 Android TEST 알림과 서울 실키 조회 확인

Mac의 Rancher Desktop에서 `dockerd (moby)` 엔진을 선택합니다. `docker context show`로 Rancher Desktop 연결을, `docker version`과 `docker compose version`으로 Docker Engine 28 이상·Compose 2.24.4 이상을 확인하세요. Python 3와 Google Play 서비스가 있는 Android 실기기가 필요합니다. 아래 명령은 저장소 루트에서 실행합니다.

기존 DEMO는 `127.0.0.1:8080`에서 계속 사용할 수 있습니다. 실기기 백엔드는 고유 프로젝트·이미지 태그와 Mac의 `127.0.0.1:18080`을 사용합니다. `lsof -nP -iTCP:18080 -sTCP:LISTEN` 결과가 비어 있으면 바로 진행하세요. 이미 사용 중이면 다음 명령으로 게시 포트·프로젝트·서비스를 확인합니다.

```sh
docker ps --format 'table {{.Names}}\t{{.Ports}}\t{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.service"}}'
```

18080 점유자가 본인의 기존 지하철 `backend`일 때만 감시를 종료하고 `demo_project='확인한-프로젝트명'`을 지정한 뒤 `docker compose -p "$demo_project" -f compose.yaml stop backend`로 잠시 멈춥니다. 서버를 멈추면 메모리 세션이 사라집니다. 시험 종료 후 `device_compose down`을 먼저 실행하고 `docker compose -p "$demo_project" -f compose.yaml start backend`로 같은 컨테이너를 재개하세요. 다른 서비스가 18080을 사용하면 해당 운영자와 포트 사용을 조율하세요.

## 1. 서버 자격 증명 준비

서버 서비스 계정에는 시험용 Firebase 프로젝트의 FCM 전송 권한이 필요합니다. Android `google-services.json`은 같은 프로젝트, 패키지 `com.yuilyoung.subwayalert`용이어야 합니다. 키 원문은 비공개 편집기에서만 다루세요. Docker 관리자와 Mac 계정은 서버 비밀에 접근할 수 있으므로 신뢰하는 시험용 Mac을 사용합니다.

```sh
device_dir="$HOME/.config/subway-alert-device"
install -d -m 0700 "$device_dir"
python3 deploy/generate_api_tokens.py --output "$device_dir/device.env"
install -m 0444 '/실제/경로/서버-서비스-계정.json' "$device_dir/firebase-admin.json"
```

생성 명령은 처음 한 번 실행합니다. 기존 `device.env`가 있으면 재사용하세요. `0700` 디렉터리는 Mac의 다른 사용자 접근을 막고, 그 안의 `0444` 복사본은 컨테이너의 UID 10001이 읽을 수 있습니다. 단일 파일만 컨테이너에 읽기 전용으로 연결합니다. `device.env`의 권한은 `0600`으로 유지하고, 생성된 기기 키 옆에 다음 두 줄을 추가해 예시를 실제 값으로 바꿉니다.

```dotenv
DEVICE_FIREBASE_PROJECT_ID=your-firebase-project-id
DEVICE_FIREBASE_CREDENTIALS_FILE='/Users/your-account/.config/subway-alert-device/firebase-admin.json'
```

## 2. 백엔드 기동

```sh
device_compose() {
  docker compose -p subway-device-test --env-file "$device_dir/device.env" \
    -f compose.yaml -f compose.device.yaml "$@"
}
device_compose config --quiet && device_compose build backend && \
  device_compose run --rm --no-deps -T --entrypoint sh backend -ec \
    'test "$(id -u)" = 10001 && test -f "$GOOGLE_APPLICATION_CREDENTIALS" && test -s "$GOOGLE_APPLICATION_CREDENTIALS" && test -r "$GOOGLE_APPLICATION_CREDENTIALS"' && \
  device_compose up --no-build --wait --wait-timeout 180 backend
curl --fail http://127.0.0.1:18080/api/health
```

파일이 없으면 Docker가 마운트를 거부합니다. 읽기 검사에 실패하면 파일이 Mac 홈 디렉터리에 있는지, 지정한 절대 경로와 권한이 맞는지 확인하세요. health 200은 백엔드 기동을 확인합니다. Firebase 초기화·전송 성공은 다음 단계에서 확인합니다. `docker compose config`의 전체 출력과 `docker inspect`에는 키가 포함될 수 있습니다.

## 3. 공개 샘플로 TEST 푸시 수신 확인

**USB·Metro 개발 빌드**는 외부 HTTPS 경로 없이 사용할 수 있습니다. Node 24, JDK 17, Android SDK Platform 36·Build Tools 36.0.0·Platform Tools(`adb`)를 준비하세요. 기기의 개발자 옵션에서 USB 디버깅을 켜고 Mac 연결을 승인합니다. 네이티브 수정을 보관한 새 작업 복사본에서 Android 클라이언트 설정을 적용합니다.

```sh
android_json='/실제/경로/Android/google-services.json'
adb devices
adb reverse tcp:18080 tcp:18080
(cd mobile && export GOOGLE_SERVICES_JSON="$android_json" && npm ci && \
  npx expo prebuild --platform android --no-install && npx expo run:android --device)
```

Metro를 실행해 둔 상태로 앱의 서버 주소에 `http://127.0.0.1:18080`을 입력합니다.

**독립 ARM64 APK**의 시험에는 기기가 신뢰하는 기존 HTTPS origin과 승인된 시험 전용 설정이 필요합니다. [Actions 검증](../mobile/README.md)은 일반 시험 APK만 저장합니다. FCM 수신 시험에는 지정 기기와 수신 동의, 별도로 승인된 동일 Firebase 시험 프로젝트의 클라이언트 설정으로 앞 단계의 로컬 Android 빌드를 사용합니다. 비공개인 새 빌드 사본에서 같은 설정을 사용해 `android` 디렉터리의 `./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a`를 실행하고 기기용 파일을 내부에서만 취급하세요. 별도 승인 전에는 실제 송수신이나 LIVE 조회를 진행하지 않습니다.

1. 앱의 서버 연결 화면에 해당 빌드의 origin과 `device.env`의 참가자용 키 하나를 저장하고 Android 알림 권한을 허용합니다. **2호선 열차 조회**를 눌러 **서울시 공개 샘플** 표시(`SAMPLE`)에서 정보 시각이 최근 60초 이내인 일반 열차를 선택하고 서로 다른 직전역·목적지를 입력해 시험 감시를 시작합니다. 최신 일반 열차가 없으면 잠시 후 조회하세요.
2. **시험 알림 보내기**를 누른 뒤 앱의 **FCM 서버가 전송 요청을 수락함** 표시(`FCM_ACCEPTED`)와 휴대폰의 실제 알림 표시 시각을 각각 확인합니다. `UNAVAILABLE`이면 서버 파일과 프로젝트 설정을, `FAILED`이면 해당 프로젝트의 FCM 전송 권한과 기기 등록 상태를 확인합니다. 시험 종료 후 **시험 감시 종료**를 누릅니다.

### 승인된 TEST 기기에서 만료 경계 확인

- 서버 커밋, APK SHA-256, JAR SHA-256 또는 컨테이너 이미지의 불변 digest, 패키지와 앱 버전, 기기 Android 버전을 기록합니다. 수동 시험 알림은 HIGH·**30초 TTL**로 구성합니다. 자동 시험 알림은 관측 후 60초와 세션 만료 중 빠른 시각을 마감으로 적용하고, 서버가 벽시계·단조 시계의 남은 시간에서 1초를 빼고 초 단위로 내림합니다. TTL은 최대 30초이며 남은 시간이 2초 미만이면 전송 요청을 생략합니다. 사용 빌드에서 수동 30초, 자동 2초 등 실제 직렬화 값을 확인합니다.
- 소유자가 승인한 시험 프로젝트와 전용 수신 기기에서만 수행합니다. 먼저 기기를 네트워크에서 분리합니다. 서버의 TEST fixture로 식별 가능한 합성 알림 한 건을 만들고 서버가 `FCM_ACCEPTED`를 기록한 시각부터 **45초 이상** 오프라인을 유지합니다. 재연결 후 같은 건이 표시되지 않는지 알림 목록과 시각을 기록합니다.
- 같은 설정으로 기기가 온라인일 때 별도 식별자의 새 TEST 알림을 한 건 보내 표시되는지 확인합니다. 오래된 건이 다시 표시되거나 새 대조군이 도착하지 않으면 만료 시험을 통과 처리하지 않습니다. 앱 전경·백그라운드 조건을 각각 기록합니다. 공급자 수락은 단말 표시 증거와 별개입니다. 원문 자격 증명, 등록 토큰과 사용자 동선은 증거에 포함하지 않습니다.
- 자동 시험은 59초 관측을 서버의 오프라인 전송 대역에 넣어 호출 0건을 먼저 확인합니다. 기기 수신 시험에서는 같은 형식의 신선한 자동 대조군과 권한·잠금·오프라인 복귀 조건을 따로 기록합니다. 서버의 한 번 호출과 SDK의 HTTP 시도 횟수는 다를 수 있습니다. Firebase Admin SDK 9.12의 503 재시도와 백그라운드의 OS 표시까지 확인하기 전에는 관측 마감 이후 표시를 막았다고 판단하지 않습니다.

## 4. 서울 발급 키로 한 번 조회

`device.env`에 `DEVICE_SEOUL_SUBWAY_KEY`를 추가하고 발급 키를 비공개 편집기에서 입력한 뒤 `device_compose up --no-build --force-recreate --wait backend`를 실행합니다. 컨테이너를 다시 만들면 메모리 세션이 초기화됩니다. 앱에서 2호선을 한 번 조회해 **서울시 실시간 데이터 · 서버 제공** 표시(`LIVE`)와 열차의 정보 시각을 확인하세요. 결과가 비면 **조회된 열차가 없습니다**로 기록합니다. 서버는 서울 API에 실키를 HTTPS로만 전송합니다. `502`이면 실키 연결은 미확인 상태입니다. 직접 조회 1회에 최대 5페이지의 API 호출이 발생할 수 있습니다. TEST 감시는 계속 공개 샘플을 사용하며 LIVE 결과로 실제 하차 알림을 등록할 수 없습니다.

시험을 마치면 `device_compose down`을 실행하고 USB 포워딩을 쓴 경우 `adb reverse --remove tcp:18080`으로 해제합니다. 다음 FCM 시험은 비공개 환경 파일에서 `DEVICE_SEOUL_SUBWAY_KEY`를 지운 뒤 시작합니다. 결과를 공유할 때는 수신 여부·시각·응답 모드·건수만 기록하고 키, FCM 토큰, 인증 헤더는 제외하세요.
