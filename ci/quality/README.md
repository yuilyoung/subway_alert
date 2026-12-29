# 정적 검사 실행

프로젝트 루트에서 실행한다. Linux x86_64, Node 24와 npm, Python 3.12와 pip, JDK 17, Maven 3.9, Bash, curl, GNU tar와 coreutils가 필요하다. 앱용 npm 패키지, Android SDK, 운영 키는 필요 없다.

```bash
bash ci/quality/install.sh
bash ci/quality/check.sh
```

설치 명령은 별도 `ci/quality/node_modules`와 `ci/quality/build`를 쓴다. 검사 명령은 Java 컴파일에 필요한 Maven 의존성을 받아올 수 있다. 로컬 캐시가 완전하면 `MAVEN_ARGS="-o -Dmaven.repo.local=/absolute/path/to/repository" bash ci/quality/check.sh`로 오프라인에서 검사한다.

## 통과의 의미

기준 커밋 `1d52605ed41ab74b9cef04b8e93423dfdcd8ad0f`에 있던 **87개 진단이 남아 있다**. 로그에 도구·파일·행·규칙·진단을 출력한다. 도구 실패, 신규 진단, 해결 후 남은 기준 항목, 형식 위반, 검증용 오류를 탐지하지 못한 경우에 실패한다.

| 대상 | 검사 범위 | 기준 진단 |
| --- | --- | --- |
| JS·JSX | ESLint 권장 규칙, React 훅 호출·의존성, 정의되지 않은 JSX 식별자, Promise·반복문 검사 | 27건. 훅 의존성 6, 예외 원인 보존 13, 미사용 변수 6, 제어 문자 정규식과 Promise 반환 각 1 |
| JS 타입 | TypeScript `--checkJs --allowJs --noEmit`으로 mobile/src의 비네이티브 모듈 검사. Expo 진입점과 React 컴포넌트는 ESLint만 적용 | 7건. 저장 객체 속성·콜백, Promise 반환형, 역 자료의 추론 타입 |
| Python | Ruff E4·E7·E9·F와 B006·B023·B904. 인라인 noqa에 의한 생략 방지 | 8건. 테스트의 동적 경로 설정 이후 import 3, 반복 변수 캡처 5 |
| Java | 기존 POM을 임시 폴더로 복사하고 의존성 경로를 받아 main·test를 함께 `javac --release 17 -proc:none -Xlint:all`로 컴파일 | 45건. Jackson 폐기 예정 메서드 36, 예외 클래스 직렬화 ID 9 |
| Actions | actionlint로 .github/workflows의 yml·yaml 파싱, 표현식·참조 검사 | 0건. ShellCheck와 Pyflakes 자동 검색은 끄고 동일한 검사 범위를 유지 |
| 형식 | 소스와 워크플로의 충돌 표시, 줄 끝 공백, LF와 마지막 줄바꿈. 품질 설정 파일에는 Prettier, check.py에는 Ruff format, 두 실행 스크립트에는 bash -n 적용 | 전체 앱에 일괄 포맷을 적용하지 않음 |

`ci`, `mobile`, `server/src`, `data`, `deploy`, `supabase`에서 생성물·의존성 디렉터리를 제외하고 소스를 수집한다. JS 타입 검사는 `mobile/src`의 LineBoard, LiveTrains, MonitorPanel, FavoritePanel, background를 제외한다. 기본 타입 추론을 사용하므로 명시적 타입을 가진 코드와 같은 범위의 검증을 제공하지 않는다. Java의 실제 패키징·테스트와 의존성 범위 확인에는 별도 Maven verify가 필요하다.

### 기준 항목 관리

`reviewed.tsv`의 한 줄은 도구, 상대경로, 규칙, 열 번호와 원문 한 줄 및 진단 메시지의 SHA-256 지문을 담는다. 같은 파일에서 같은 진단을 복제해도 개수 차이로 실패한다. 기존 진단을 고쳤다면 로그의 `RESOLVED` 항목만 기준에서 제거한 뒤 다시 실행한다. `NEW`는 원인 코드와 의존성 버전을 확인해 해결한다. CI에는 기준 자동 갱신 기능이 없으며 도구나 기준 변경은 코드 검토가 필요하다.

검사할 때 임시 파일과 표준 입력으로 정의되지 않은 JSX 이름, 조건부 훅 호출, 타입 불일치, JS 형식 위반, Python 미정의 이름과 형식 위반, Java raw type, 잘못된 Actions 참조를 각각 주입한다. 각 도구의 실패와 기대한 진단이 모두 있어야 해당 대조 검사를 통과한다.

## 원본과 재현성

- [ESLint 10.17.0](https://registry.npmjs.org/eslint/10.17.0), [React Hooks 7.1.1](https://registry.npmjs.org/eslint-plugin-react-hooks/7.1.1), [TypeScript 5.9.3](https://registry.npmjs.org/typescript/5.9.3), [Prettier 3.6.2](https://registry.npmjs.org/prettier/3.6.2) 및 보조 도구는 전용 package-lock.json에 버전과 무결성 값을 고정했다. [ESLint 10의 JSX 참조 추적](https://eslint.org/docs/latest/use/migrate-to-10.0.0)을 사용한다. npm 설치 수명주기 스크립트를 실행하지 않는다.
- [Ruff 0.14.9](https://pypi.org/project/ruff/0.14.9/) Linux 휠의 SHA-256을 requirements.txt에, [actionlint 1.7.9](https://github.com/rhysd/actionlint/releases/tag/v1.7.9) Linux amd64 압축 파일의 [원본 체크섬](https://github.com/rhysd/actionlint/releases/download/v1.7.9/actionlint_1.7.9_checksums.txt)을 install.sh에 고정했다.
- [Maven Dependency Plugin 3.10.0](https://repo.maven.apache.org/maven2/org/apache/maven/plugins/maven-dependency-plugin/3.10.0/)으로 기존 서버 POM의 의존성 경로를 만든다. 저장소 POM을 변경하지 않는다. Maven 전이 의존성의 별도 체크섬 잠금이나 취약점·라이선스·비밀 정보 감사, 배포 검증은 이 검사에 포함되지 않는다.
