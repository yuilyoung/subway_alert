# 지하철 하차 알림 · 구현과 검증 지도

```mermaid
flowchart LR
  App["App.js · React Native + Expo"] --> Local["5개 역 · 출퇴근 · GPS 데모"]
  Local --> Store["AsyncStorage"]
  Local --> LocalNotice["로컬 알림"]
  App --> Browser["LiveTrains · 열차 선택"]
  Browser --> Map["LineBoard · 2호선 관측과 역 검색"]
  Map --> Facts["시설 36역 · 운임 안내"]
  Map --> Lines["본선 43역 · 지선 8역"]
  Browser --> Secure["SecureStore · 주소와 기기 키"]
  Browser --> Filter["ApiAccessFilter"]
  Filter --> View["LiveTrainController"]
  View --> Pages["SeoulTrainProvider · 페이지 예산"]
  Pages --> Seoul["서울시 열차 위치 API"]
  Browser --> Panel["MonitorPanel · 공개 샘플만"]
  Panel --> Flow["registrationFlow · 저장 후 등록"]
  Flow --> Secure
  Flow --> Filter
  Filter --> Test["MonitorService · TEST만"]
  Scheduler["MonitorScheduler · 공유 120초 / 대기 1초"] --> Sample["공개 샘플 제공자"]
  Sample --> Seoul
  Scheduler --> Test
  Test -.-> History["선택형 PostgreSQL · 등록과 취소 기록"]
  Test --> Match["LiveTrainMatcher · 직전역 출발"]
  Match -.-> Gateway["FirebaseNotificationGateway · 기본 꺼짐"]
  Gateway -.-> Phone["실제 휴대폰 수신 미검증"]
```

2026-12-26 KST 기준. [main 원본](https://github.com/yuilyoung/subway_alert/tree/3c735e22aea7f3e665c9cbcf00775c35934cb0cd)에서 분리한 로컬 코드 `9201fba1030660765707c40b9320d22ae1a6e527`를 검사했다. 점선은 기기까지의 전달이 확인되지 않은 구간이다. **LIVE는 조회만 가능하고 자동 하차 감시는 차단된다.** 저장소에서 별도 승인 PRD는 찾지 못했다. [목표 계획](superpowers/plans/2026-10-27-subway-alert.md)과 [설계 v1.3](architecture.md)을 기준으로 비교했다.

| 기능·약속 | 설계와 코드 | 후보·이슈 | 확인한 근거와 다음 결정 |
|---|---|---|---|
| 목적지 직전역 알림 | [감시 계획](superpowers/plans/2026-10-27-train-monitor.md) · [로컬 위치](../mobile/src/locationTask.js) · [시험 매칭](../server/src/main/java/com/subwayalert/server/live/LiveTrainMatcher.java) | [#1](https://github.com/yuilyoung/subway_alert/pull/1)은 초기 별도안 | [관측 회귀](../server/src/test/java/com/subwayalert/server/live/SeoulObservationTest.java)에서 최신 도착과 동시각 충돌은 시험 전송 0회. GPS는 탑승과 방향을 증명하지 못한다. 실제 노선·계통·시계·탑승 확인을 먼저 검증한다. |
| 열차 정보와 호출량 | [접근 계약](superpowers/specs/2026-10-27-private-api-access-design.md) · [제공자](../server/src/main/java/com/subwayalert/server/live/SeoulTrainProvider.java) · [열차 화면](../mobile/src/LiveTrains.js) | 로컬 예산·신선도 개선 | [일일 예산](../server/src/test/java/com/subwayalert/server/live/SeoulTrainBudgetTest.java)과 [시각 검사](../mobile/test/observationSafety.test.js) 통과. 실키 시도는 단일 제공자 하루 1,000페이지. 재시작과 여러 인스턴스를 아우르는 제한은 필요하다. |
| 시험 세션과 FCM | [응답 유실 복구](superpowers/specs/2026-10-28-registration-recovery-design.md) · [등록 흐름](../mobile/src/registrationFlow.js) · [서버](../server/src/main/java/com/subwayalert/server/monitor/MonitorService.java) | [#6](https://github.com/yuilyoung/subway_alert/pull/6)은 선택형 PostgreSQL 기록 보존과 재시작 시 중지 | 실행 JAR과 JS 클라이언트의 조회·재시도·취소, [선택형 기록](durable-receipts.md)의 재시작 시 중지를 확인했다. 등록 성공, FCM 수락, 기기 표시와 정시 전달은 각각 검증한다. |
| 출퇴근과 역 정보 | [앱](../mobile/App.js) · [위치·일정](../mobile/src/domain.js) · [샘플](../data/stations.sample.json) | [#7](https://github.com/yuilyoung/subway_alert/pull/7)은 조건 편집과 야간 중복 방지 | 호환판은 [요일·시간 편집](commute-schedules.md)과 최대 5개 즐겨찾기를 지원한다. GPS 샘플의 25칸은 비어 있다. [노선도](line-sources.md)는 51역 탐색과 [36역 화장실](station-sources.md), [조건부 운임 안내](fare-sources.md)를 별도로 제공한다. |
| 빌드와 운영 | [배포 계획](superpowers/plans/2026-10-28-docker-runtime.md) · [CI](../.github/workflows/ci.yml) | [#8](https://github.com/yuilyoung/subway_alert/pull/8)은 #7 기반의 별도 변경 | [main CI 47](https://github.com/yuilyoung/subway_alert/actions/runs/44916145255)에서 일반 APK는 성공했고 Firebase 준비 단계는 건너뛰었다. 로컬 변경은 원격 CI와 운영 환경에서 미검증이다. |

[검증 목표와 통과 조건](../GOAL.md) · [후속 출시 계획](../PLAN.md) · [사전 점검](../deploy/preflight.py) · [취소·조회 상태 회귀](../server/src/test/java/com/subwayalert/server/monitor/MonitorReadinessTest.java)

[React Native 기술 결정](ADR-react-native.md) · [시험 발송과 출시 차단](test-delivery.md) · [12월 28일 PR 통합 내역](pr-integration-20261228.md)

## 12월 29일 후속 검증

로컬 기준은 `a5b533b4645fe16196c70918ee2d44c60f597043`이다. 서울 2호선 시험 앱의 [시설 바로가기](../ci/mobile/ui-regression.cjs), [지연·충돌 GPS](../mobile/test/gpsSafety.test.js), [CI 실행 시도 일치](../deploy/test_ci_bundle.py)를 회귀 대상으로 추가했다. [무정차 공지 인수 기준](route-notice-acceptance.md)은 별도의 설계 모의 검증이다. 서울 1호선 종각의 실제 운행 상태 입력 및 실제 기기 수신은 아직 검증 범위 밖이다.

## 검증 범위

- [앱의 현재 진입점](../mobile/App.js)에서 주소 저장, 열차 조회와 선택, 시험 등록·상태·취소를 React 렌더러로 확인했다. 네이티브 모듈, 응답과 시계는 모의 입력이다.
- 공개 샘플은 일부 5행이다. 기본 120초 조회 간격은 관측 유효시간 60초보다 길다. 시간 차를 역 개수로 바꾸지 않는다. 운영 전 실측한 지연과 누락률로 주기와 예산을 함께 결정한다.
- main에 #6·#7 변경을 선별해 재적용하고 위치 데모를 보완했다. 별도 후보 `5c80497989b6ad1122c5fde56f56bf5b0895cef0`의 원본과 동일성은 확인하지 못했다. #8은 포함하지 않았다. 조회한 열린 일반 이슈는 0건이다. PR의 상태와 기기 검증 여부는 별도로 추적한다.
