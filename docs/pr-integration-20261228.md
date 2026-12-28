# 2026-12-28 지하철 알림 PR 통합

로컬 클라우드 후보 `11557e674f9d0f8b3a0d24b884e53c6493c162ec`에서 새 작업 사본을 만들었다. 이 후보의 직접 조상에는 원격 main `3c735e22aea7f3e665c9cbcf00775c35934cb0cd`와 #6·#7 재적용 커밋 `4a685704648053a1bffb68f6dc3413480f78e0a2`가 있다. React Native 0.81.5·Expo SDK 54와 SAMPLE/TEST/LIVE의 동작 범위를 유지한다.

| 열린 PR | 시작점에서 판정 | 통합 근거 |
| --- | --- | --- |
| [#1](https://github.com/yuilyoung/subway_alert/pull/1) · `dc62ea2` | 대체, 초기 구현 이식 보류 | 초기 TypeScript·Kotlin·Java MVP의 동일 기능을 현재 Expo/React Native 및 Spring 앱에서 구현한다. 초기 엔진은 목적지 전 종착·종착 미확인·9초 미래 관측에서 알림을 내는 반례가 있었다. 현재의 LIVE 조회 전용 정책과 위치·신선도 검사를 보존한다. |
| [#6](https://github.com/yuilyoung/subway_alert/pull/6) · `96d5147` | 기존 호환판에 포함 | 선택형 PostgreSQL 영수증, 취소 재현, 재시작 시 CANCELLED/EXPIRED·전송 불확실 UNKNOWN, 장애 503을 유지한다. 관리형 역할·TLS·RLS는 별도로 시험한다. 원격 PR은 열려 있다. |
| [#7](https://github.com/yuilyoung/subway_alert/pull/7) · `0f07fcf` | 기존 호환판에 포함, GPS 경합 후속 수정 | 실제 App.js 일정 수정·취소·재마운트·중복 거부와 자정을 넘는 알림 이력을 유지한다. 마커 읽기 또는 쓰기를 기다리는 중 새 좌표가 오면 이전 위치에 근거한 제안을 보내지 않는다. |
| [#8](https://github.com/yuilyoung/subway_alert/pull/8) · `70dfd37` | 검증 기능 선별 적용, 운영 전송 보류 | #8의 이미지 ID 대조와 빌드/내려받기 금지를 현재 Compose 시험에 반영했다. 현재 후보의 API·권한·`/tmp` 제한, 출처와 정확한 산출물 검증 및 운영 잠금을 유지한다. 승인 0명 예제와 `workflow_run` SSH 전송은 가져오지 않았다. 변경된 Dockerfile·ignore 파일도 그대로 적용하지 않았다. |

## 수용 조건

- [Node 앱 회귀](../mobile/test/gpsSafety.test.js), [React 앱 진입점](../ci/mobile/board.cjs), [Compose 이미지 회귀](../data/tests/test_compose_smoke.py), [정적 검사](../ci/quality/README.md), Maven, [패키징 JAR API](../deploy/smoke_api_access.py), [로컬 PostgreSQL](cloud-integration-pilot.md)과 [Workers 모의 테스트](../deploy/cloud-pilot/sample-worker.test.mjs)를 해당 후보에서 수행한다.
- 공급자의 실제 비운영 검증은 Vercel Git/preview와 Supabase 자동 브랜치 설정 확인 뒤 시작한다. `Required CI and artifact QA`가 정확한 후보 SHA와 아티팩트를 확인하고 운영 승인 전에는 승격하지 않는다. [승인형 CI 절차](ci-release.md)
- [기존 시험 기기 절차](device-test.md)의 별도 수신 승인과 실제 FCM TTL 시험을 적용한다. 60초 관측 경계와 30초 FCM TTL은 역할이 다르다. 공급자의 FCM 수락은 기기 표시를 보장하지 않는다. 실제 서울 LIVE·탑승·실물 기기와 장시간 Android 운영은 별도 승인 환경에서 검증한다.
