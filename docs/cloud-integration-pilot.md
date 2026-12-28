# 지하철 알림 클라우드 연동 파일럿

웹 데모는 공개 가능한 모의 운행 화면이다. Android/iOS 앱은 React Native 0.81.5와 Expo SDK 54를 유지한다. 모바일에서는 기존 로컬 저장, GPS 권한과 백그라운드 동작을 사용한다. Spring 서버는 TEST 폴링, 안전 중단, 영수증과 향후 FCM 운영의 경계를 소유한다.

이번 MVP는 기존 Spring 서버와 기기 내 즐겨찾기를 사용한다. 지하철용 Supabase 프로젝트 생성과 계정 동기화는 전용 저장소, 사용자 권한 및 실제 데이터 격리를 별도 승인해 검증할 때까지 보류한다.

## 로컬 수용 조건

| 범위 | 수용 조건 | 재현 |
| --- | --- | --- |
| 웹 데모 | 동일한 HTML에서 2호선 모의 목록, 429, 시설 화면을 사용할 수 있고 외부 요청, 프레임 삽입, 임의 스크립트가 차단된다. | `python3 -B deploy/cloud-pilot/pack_demo.py /path/subway-demo.html /path/new-output` 및 `python3 -B deploy/cloud-pilot/preview-smoke.py /path/subway-demo.html /path/new-evidence` |
| 알림 영수증 | 전용 세션이 TLS와 advisory lock을 확인하고 제한된 DML 권한으로만 시작한다. 끊김이나 재시작 시 이전 추적은 안전하게 중단된다. | `mvn -f server/pom.xml verify` 후 `bash deploy/cloud-pilot/local-postgres-native.sh /path/postgresql-17/bin server/target/subway-alert-server-0.1.0.jar` |
| 계정 즐겨찾기 | 두 가상 계정을 분리하고 본인 계정의 선호에만 접근한다. 5개 슬롯, 방향, 요일과 자정을 넘는 유효 시간, 계정 삭제 동작을 시험한다. | 위 PostgreSQL 테스트에서 `postgres-isolation.sql` 포함 실행 |
| 엣지 조회 | 모의 2호선 공개 GET만 허용하고 인증 헤더, 쿠키, 잘못된 입력, 미래·만료 표본, 늦은 응답을 차단한다. | `node --test deploy/cloud-pilot/sample-worker.test.mjs` |

웹 입력은 `fcc50cf209e282067315a6209e5ccf2fa25c77b1` 기반 검토본이다. SHA-256은 `13a31ae545c58248e406b3968e989c41d0234e3d1ac44d24ab4614a4df97127b`다. 산출물 루트의 `manifest.json`에 파일별 해시가 있다. `vercel/`은 `public/`과 `vercel.json`을 포함한다. `cloudflare-pages/`는 `index.html`과 `_headers`를 포함한다. 브라우저 시험에는 기존 Playwright와 Chromium이 필요하다. 배포 전 HTTPS에서 같은 보안 헤더와 동작을 다시 시험한다.

PostgreSQL 시험은 공유 DB와 호스트 운영 설정을 건드리지 않는다. OpenSSL로 테스트용 인증서를 생성하고 loopback 임시 클러스터에서 검증한다. `auth.uid()` 시험은 가상 사용자 claim을 모사한다. Auth 토큰, PostgREST와 Supavisor의 실제 연결은 승인된 비운영 환경에서 확인한다.

## 데이터와 운영 경계

- `supabase/pilot/receipt-store.sql`은 비어 있는 승인 비운영 DB에서 운영자가 한 번 적용한다. `subway_receipt_runtime`을 별도 로그인 역할로 만들고 역할 멤버십, 복제, RLS 우회, 스키마 생성 권한을 부여하지 않는다. 이 역할은 영수증의 CRUD만 수행해야 한다. 기존 데이터나 타 앱의 프로젝트에는 적용하지 않는다. `subway_alert_private`를 Data API에 노출하지 않는다.
- Spring 환경은 `MONITOR_STORE=postgres-managed`, `MONITOR_DB_URL=jdbc:postgresql://<approved-host>:5432/<database>?sslmode=verify-full`, `MONITOR_DB_USER`, `MONITOR_DB_PASSWORD`, `MONITOR_DB_SSL_ROOT_CERT`를 요구한다. CA는 실행 서버의 읽기 전용 절대 경로에 둔다. URL에 비밀을 넣지 않는다. 직접 연결 또는 전용 세션을 유지하는 연결을 사용하고 트랜잭션 풀링 6543은 차단한다. IPv4 Supavisor 세션 모드에서는 전용 로그인 형식과 물리 세션 유지 여부를 연결 전에 실제로 검증한다. 영수증 쓰기·삭제·복구는 같은 트랜잭션 안에서 backend PID와 잠금을 확인한다. [Supabase PostgreSQL 연결 모드](https://supabase.com/docs/guides/database/connecting-to-postgres)
- 영수증의 저장 범위는 세션 ID, 해시, 만료, 상태다. FCM 토큰, GPS 좌표, 탑승 이력은 여기에서 수집하지 않는다. 만료 및 보존 기간이 지나면 기존 정책에 따라 정리한다. Spring 단일 인스턴스만 영수증 잠금을 소유한다. 운영 메트릭에 API 토큰, DB 비밀번호, FCM 토큰, 사용자 식별값을 넣지 않는다.
- `account-favorites.sql`은 별도 선택 단계다. 로그인 사용자에게만 본인 설정을 보여 주고 수정할 수 있게 한다. 현재 5개 시험역의 방향·요일·시간 선호만 저장한다. 자동 동기화, GPS, 알림 활성화는 포함되지 않는다. 앱 연동 전 명시적 동의, 이 기기부터 가져오기, 충돌 시 비교·선택, 삭제, 로그아웃 후 캐시 제거, 설정 복원과 알림 활성화 분리를 제품 QA한다.
- 요금, 정기결제, 외부 식별자 또는 카드 정보 없이 모의 데모를 제공한다. 유료화 도입은 호스팅 약관과 요금제, 개인정보 안내, 결제 동의와 환불 절차, 운영 지표를 별도 승인받는다.

## 호스팅 선택

| 선택지 | 이 앱에서 맡길 부분 | 비용·운영 근거 |
| --- | --- | --- |
| Vercel | 웹 루트의 모의 데모. 검증 후 관리 UI도 후보. | Hobby 약관은 개인·비상업 범위다. Functions의 WebSocket은 최대 실행 시간에 연결이 종료되므로 재연결과 외부 상태가 필요하다. Spring의 상시 폴링과 잠금은 전용 서버에 둔다. [Hobby 약관](https://vercel.com/legal/terms#4-hobby-plan) · [WebSocket](https://vercel.com/docs/functions/websockets) |
| Supabase | 승인 비운영 프로젝트의 PostgreSQL. Auth/Data API는 즐겨찾기 동의 흐름 검증 이후 연결. | Free 활성 프로젝트 최대 2개, 1주 비활동 시 일시 정지, DB 500MB, 자동 백업과 Branching 미포함. Branching은 Pro 이상에서도 사용량 비용이 적용된다. 앱 간 DB/키 공유로 운영 격리를 대체하지 않는다. [Supabase 가격](https://supabase.com/pricing) |
| Cloudflare Pages | 같은 모의 데모의 정적 호스팅 대안. | Free 빌드 500회/월. 보존 기간과 롤백 범위는 공급자 제한에 따르므로 승인된 ZIP을 별도 보관한다. [Pages 한도](https://developers.cloudflare.com/pages/platform/limits/) |
| Cloudflare Workers | 고정된 모의 조회 경로 연구. 실제 LIVE 앞단은 봇·등급·원본 쿼터·출처를 함께 검증한 뒤 후보. | Free 요청 10만 건/일 및 호출당 CPU 10ms. 로컬 메모리 캐시는 인스턴스별이므로 서울 API 1,000건/일 공용 한도를 보장할 수 없다. SQLite Durable Object는 Free 한도 안에서 공유 예산 후보이나 별도 검증이 필요하다. Container는 Workers Paid부터 과금되므로 이번 파일럿 범위 밖이다. [Workers](https://developers.cloudflare.com/workers/platform/pricing/) · [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [Containers](https://developers.cloudflare.com/containers/platform/pricing/) |

## 호스팅 및 실제 출시 수용 조건

1. 소유자가 subway 전용 Vercel 팀·프로젝트·repo 매핑과 Git/preview 웹훅, 비상업 처리, 무료 사용량을 확인한다. 프로젝트 설정과 외부 자동 실행 경로까지 안전하게 확인되면 전용 QA 브랜치를 사용한다. 공급자 선택 후 묶음 단위로 승인된 QA 환경에서 HTTPS/`/`/429/CSP와 SHA를 검증한다. Cloudflare는 정적 데모만 먼저 비교하고 앱 DNS는 그대로 둔다.
2. 소유자가 subway 전용 비운영 Supabase 프로젝트, 지역, 무료 용량과 DB 연결/인증 역할을 확인한다. 별도 승인 후 SQL과 CA를 적용한다. 빈 DB 연결, 일시 정지 후 복구, 방화벽/TLS, 앱용 역할의 RLS, 두 계정 삭제와 탈퇴, Data API 비노출, 로그 보존과 스냅샷 복구를 검증한다. 운영 비밀은 실행 서버에만 주입한다.
3. GitHub 필수 CI/QA가 승인 후보와 정확히 같은 SHA와 아티팩트인지 확인한다. 운영 승인자 `yuilyoung`, 자기 승인 금지, 우회 금지와 별도 실행 주체를 확인한다. 승인 없는 자동 배포 경로와 외부 미리보기 비용이 차단된 뒤에만 비운영 CI를 실행한다. 준비된 런북과 롤백 SHA는 검증 전에는 운영에 적용하지 않는다.
4. 실제 Android 15/16와 iOS, 운영 HTTPS, 실제 서울 LIVE 원본, 서울 날짜 기준 재시작·복제본 합산 페이지 예산, 운행 데이터 신선도, 테스트 장치에서 동의한 FCM 수신, 실탑승 오탐·누락을 별도 증거로 확인한다. LIVE 자동 하차와 실제 FCM은 그때까지 잠금 상태를 유지한다. DB 장애와 신선도 초과 시 사용할 수 없음을 표시한다.
5. 서비스 배포 전 다운타임 창, 단일 잠금 소유자와 증분 백업 및 복원을 검증한다. 릴리스 실패 시 새 인스턴스 중지, 이전 승인 SHA 복원, 기존 DB 설정을 복원한다. 호환되지 않는 DB를 조용히 메모리 모드로 전환하지 않는다. 영수증 읽기, 알림 중단, 인증 상태와 /api/health를 확인한다. 웹은 이전 정적 묶음 SHA로 돌아가고, 계정 기능은 동기화 비활성화와 계정 삭제 경로를 유지한다.
