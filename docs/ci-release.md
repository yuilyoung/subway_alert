# CI와 운영 승인의 경계

이 문서는 로컬 변경안을 반영한 뒤의 동작을 설명한다. [워크플로](../.github/workflows/ci.yml)는 단일 실행 안에서 빌드와 격리 QA를 연결한다. 운영 작업은 정적으로 꺼져 있고 별도 거부 단계만 있다. 기존 main에 설치했다는 뜻이 아니다.

## 실행 순서

1. 모든 PR의 병합 후보, main push, main 수동 시험에 대해 읽기 권한만 사용한다. checkout은 인증을 남기지 않는다. 작업마다 저장소, workflow ref, 이벤트와 ref 조합, 실제 HEAD와 GitHub SHA를 확인한다. PR은 병합 시험 SHA 기준이며 배포 자격이 없다. 다른 저장소·임의 브랜치 dispatch는 거부한다.
2. [품질 검사](../ci/quality/README.md), 앱·데이터 시험과 Android JS 번들, React 19.1 화면 대역, Java 17 빌드와 실제 JAR HTTP, 모바일 JS 복구, 엔진, 일반 ARM64 APK를 검사한다. 디버그 서명 APK만 제공한다. Firebase 선택은 main의 별도 수동 검증이며 항상 기본값은 꺼짐이다. 공개 APK에서 Firebase 리소스가 발견되면 실패한다.
3. 한 번 검증한 서버 JAR를 내려받아 체크섬과 출처를 확인한다. 기존 PostgreSQL 17 일회용 서비스에서 영속·취소·장애 검사를 수행한다. x64와 ARM64의 기존 Compose 시험은 각자 소스에서 빌드한 기본 구성을 검사한다. 시작·재생성·재시작에 실제 이미지 ID를 대조하고 Compose가 이미지를 새로 빌드하거나 내려받으면 시험을 진행하지 않는다. x64에서만 초안 스키마 추가 검사도 수행한다. 이 이미지와 배포 후보는 분리한다.
4. 두 아키텍처의 후보는 같은 서버 JAR를 [전용 Dockerfile](../deploy/Dockerfile.candidate)로 패키징한다. 태그는 `subway-alert:ci-<sha>-<run>-<attempt>-<arch>`다. 이미지 ID와 tar SHA-256, JAR SHA-256을 각각 기록한다. Actions 저장소에 이미지 tar를 보관하며 레지스트리 push는 없다. 런타임과 PostgreSQL의 원본 태그는 가변이다. 승인할 때 이전 QA를 거친 동일 바이트만 채택하고 재빌드하면 새 QA와 승인이 필요하다.
5. staging은 독립 Linux 실행기에서 같은 실행·시도의 tar를 읽고 시도 번호를 포함한 메타데이터와 아키텍처, 실제 이미지 ID와 컨테이너의 JAR를 다시 검사한다. 네트워크를 끈 컨테이너에서 loopback 헬스, 미설정 503, 인증 401·200, SAMPLE 설정, TEST 등록 응답 유실·복구·취소, FCM 비활성, 기존 설정 503 복구를 확인한다. 동일 이미지의 설정 복원이다. 다른 버전·DB 마이그레이션·외부 HTTPS·실제 서버·실기기 시험은 별도다.
6. **Required CI and artifact QA**는 항상 평가한다. 7개 선행 작업 이름과 모든 성공 결과, 두 아키텍처의 서로 다른 이미지 증거, SHA·표준 파일 목록·실행·시도 일치를 요구한다. 누락, 실패, 취소, 스킵, 잘못된 출처를 거부한다. 부분 재실행은 앞 시도의 파일을 재사용하지 못하므로 **Re-run all jobs**가 필요하다. PR과 수동 시험은 test-only다. main push만 owner-review-only 표시를 남긴다. 이 표시와 파일 체크섬은 실제 승인이나 서명이 아니다.

## 파일과 비용

모든 이름 뒤에 run_id와 run_attempt가 붙는다. 14일간 proof-quality, proof-mobile, proof-server, proof-postgres, proof-apk, proof-qa-amd64, proof-qa-arm64, backend-docker-smoke 두 개와 qa-index를 보관한다. image-amd64와 image-arm64의 tar·manifest·SHA256SUMS는 7일이다. 만료 시 재빌드부터 반복한다. proof.json은 정확한 파일명과 바이트의 SHA-256을 기록한다. qa-index의 index.json에 소스 SHA, 작업, 파일별 해시, 아키텍처별 이미지 ID와 tar 해시가 있다. 실패한 작업의 상세 로그는 Actions에서 조사한다. 성공한 증거만 gate가 읽는다. Compose 실패 보고서도 별도로 수집한다. 일반 사용자의 위치, 실제 토큰, 서버 자격, Firebase 파일은 보관 대상에서 제외한다.

두 아키텍처와 일회용 PostgreSQL, Android Gradle, 이미지 재다운로드는 분·저장공간을 소비한다. 정책과 잔여량을 확인하기 전 새 외부 실행을 예약하지 않는다. 이 규모에서는 기존 Compose 단일 인스턴스를 먼저 검증한다. 키별 서울 일자 합산 예산과 중복 발송 방지가 준비되기 전에 클러스터나 복제를 추가하지 않는다. 확인된 사설 레지스트리와 비용 승인이 없으므로 로그인·발행이나 Kubernetes 적용 스크립트를 제공하지 않는다.

## 일용님 승인 전후 절차

- 저장소는 공개다. [GitHub 환경 규칙](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)은 공개 저장소의 required reviewers 및 Prevent self-review 기능을 설명한다. 실제 production 등록·권한·조직 정책·실서버 설정은 미확인이다. 승인 없이 production을 참조하는 실행 가능한 작업을 추가하면 보호 규칙 없는 환경이 생길 수 있다.
- 먼저 기존 호스팅 자동 배포 및 PR 미리보기·외부 웹훅·비용, 배포 branch와 현재 운영 SHA, 이전 정상 버전과 데이터 복구 가능성을 확인한다. 외부 자동 연결이 있으면 변경 승인 후 자동 승격을 해제하고 차단을 실증해야 한다. 그 전에는 PR 생성과 main 반영을 보류한다. main 필수 검사에 위 gate를 지정하고 workflow·배포 코드·진단 목록의 독립 리뷰, 관리자 우회 방지와 최소 1인 검토를 설정한다. PR 코드와 동일 실행의 해시는 독립적인 신뢰의 근거가 되지 않는다.
- 운영 변경 승인 후 production 환경을 별도로 사전 등록한다. 허용 대상은 보호된 main으로 한정한다. 실제 일용님 계정을 확인한 뒤 **유일한 required reviewer**로 설정하고 본인 실행 승인과 관리자 우회를 금지한다. 여러 검토자를 등록하면 한 명만 승인해도 진행할 수 있다. 일용님이 실행을 시작하면 본인 승인 금지로 진행할 수 없다. 권한이 분리된 다른 담당자가 실행하는 절차를 먼저 정한다. 설정을 지원하지 않으면 자동 승격을 계속 끈다. [GitHub 승인 절차](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/review-deployments)를 참고한다.
- 승인 요청에는 저장소·main SHA·실행/시도·필수 결과와 QA·index SHA-256·정확한 tar/이미지 및 JAR 해시·대상 호스트·비용·배포 시간·중단 기준·이전 정상 해시를 제시한다. 실제 승인은 이 묶음 한 건에만 적용한다. workflow_dispatch, 변수, JSON 필드 또는 구두 추정을 승인으로 사용하지 않는다. 정상 운영 대상으로 확인된 고정 호스트와 별도 최소 권한 어댑터는 아직 없다. 그 구현과 감사 전에는 현재 거부 단계를 유지한다.
- 향후 승인된 실행에서 main HEAD와 승인한 SHA, 출처와 QA 성공, 이전에 확인한 manifest 및 hash를 다시 비교한다. 낡거나 손상되거나 승인이 취소되면 중지한다. DB 복구 가능성과 호환성을 확인하고 하나의 인스턴스만 교체한다. 헬스 200 외에 보호 API, SAMPLE/TEST·푸시 차단, 로그 비식별 처리, 재시작·429·이상 전송을 검사한다. 실패하면 새 요청을 차단하고 이전 검증 이미지·호환 설정으로 되돌려 같은 항목을 다시 검사한다. 삭제형 DB 복구, 데이터 손실 위험, 과금 또는 서버 자격 변경에는 별도 승인이 필요하다.

## 로컬 재현

JDK 17과 Maven, Node 24, Linux, Docker가 필요하다. 원격 호출 없이 기본 로직을 검사하려면 의존성과 이미지를 미리 준비한다.

```sh
bash ci/quality/install.sh
bash ci/quality/check.sh
python3 -m unittest discover -s ci -v
python3 -m unittest discover -s deploy -p test_ci_bundle.py -v
python3 -IBS -m unittest discover -s data/tests -v
npm ci --prefix mobile
npm ci --prefix ci/mobile --ignore-scripts
npm test --prefix mobile
node ci/mobile/board.cjs .
mvn -B -ntp -f server/pom.xml verify
jar=server/target/subway-alert-server-0.1.0.jar
python3 deploy/smoke_api_access.py --mobile-client --jar "$jar"
out=$(mktemp -d)
sha=$(git rev-parse HEAD)
python3 deploy/ci_bundle.py build --jar "$jar" --bundle "$out" --sha "$sha" --run 10001 --attempt 1 --arch amd64
python3 deploy/ci_bundle.py qa --jar "$jar" --bundle "$out" --sha "$sha" --run 10001 --attempt 1 --arch amd64
```

ARM64 실행기에서는 두 명령의 arch를 모두 arm64로 바꾼다. 일반 런타임이 없을 때 로컬 전용 Maven JDK 이미지로 양쪽 명령에 `--local-jdk`를 붙일 수 있다. 기존 로컬 JDK 묶음은 시도 번호를 생략해 다시 확인할 수 있다. 로컬 JDK 결과는 CI 인증 대상으로 취급할 수 없다.
