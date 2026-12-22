# 평문 비밀 값 옮기기

`$D` 는 스킬 폴더의 `scripts/`, `$PS` 는 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File` 이다(SKILL.ko.md 첫머리). 비밀 값은 출력 · 기록하지 않는다.

`.env` 같은 평문 파일에 적힌 아이디 · 암호 · 토큰을 키링 항목으로 옮긴다. 스크립트가 파일을 읽어 저장소에 바로 넣으므로 값은 AI 를 거치지 않는다.
AI 는 이 파일들의 값을 읽거나(`cat` · 파일 읽기 도구) 출력하지 않는다. 목록은 아래 scan 출력(이름 · 길이)만 본다.

## 대상 파일
| 파일 | 종류 | 제안 이름 | 원본에서 지우는 방법 |
|---|---|---|---|
| `.env`, `.env.*` (현재 폴더. `.example` · `.sample` · `.template` · `.dist` · `.defaults` 제외) | 이름에 PASS · PWD · SECRET · TOKEN · API_KEY · ACCESS_KEY · PRIVATE_KEY · AUTH · CREDENTIAL 이 든 변수, 사용자 이름 · 암호가 든 URL(`postgres://u:p@host/db`) | 변수 이름에서 `_TOKEN` · `_PASSWORD` · `_URL` 등을 뗀 것. 같은 접두어의 `_USER` · `_URL` 변수를 사용자 이름 · 웹사이트로 씀 | 그 줄을 `# 변수: agent-keyring 으로 옮김 (keyring/NAME)` 주석으로 바꿈 |
| `~/.netrc` (Windows `%USERPROFILE%\_netrc` · `.netrc`) | `machine` 별 login · password | 호스트 이름 (`api.example.com` → `API_EXAMPLE_COM`), `default` 는 `NETRC_DEFAULT` | `password 값` 만 뺌 |
| `~/.pgpass` (Windows `%APPDATA%\postgresql\pgpass.conf`) | 줄마다 host:port:db:user:password | `PG_<호스트>_<DB>` | 그 줄을 지움 |
| `~/.aws/credentials` | 프로필마다 액세스 키 ID(사용자 이름) · 비밀 액세스 키(암호) | `AWS_<프로필>` | 비밀 액세스 키 줄을 지움 |
| `~/.git-credentials` | `https://user:pw@host` 줄 | `GIT_<호스트>` | 그 줄을 지움 |

- 여러 줄 값, `$OTHER` 처럼 다른 변수를 가리키는 값, `true` · 숫자 같은 설정 값은 옮기지 않는다
- 다른 파일은 `--file`(Windows `-Path 파일;파일`)로 준다. 종류는 파일 이름으로 가르고, 그 밖의 이름은 `.env` 형식으로 읽는다

## 순서
1. 훑어보기. 값은 나오지 않는다
   ```bash
   $D/import.sh scan                                   # macOS (현재 폴더 · 홈 폴더 기본 파일)
   $D/import.sh --file ./config/.env.local scan        # macOS (파일 지정)
   $PS $D/windows/import.ps1 scan                      # Windows
   $PS $D/windows/import.ps1 scan -Path '.\config\.env.local'
   ```
   출력: 번호 · 제안 이름 · 사용자 이름 · 웹사이트 · 출처(파일:줄) · 값 길이 · 상태(`새 항목` · `이미 있음`)를 탭으로 구분
2. 표로 보여 주고 사용자에게 묻는다
   - 옮길 번호와 바꿀 이름 (제안 이름이 어색하면 이름을 제안한다. `이미 있음` 은 다른 이름을 주지 않으면 건너뜀)
   - 원본 파일에서 값을 지울지, 지운다면 백업을 남길지 (백업에는 원래 값이 그대로 들어 있다)
3. 옮기기. `번호=이름` 으로 이름을 바꾼다
   ```bash
   $D/import.sh apply 1 2=JIRA_CLOUD                                 # macOS: 저장만 (원본 유지)
   $D/import.sh apply --remove-source --backup 1 2=JIRA_CLOUD        # macOS: 저장 뒤 원본에서 지움, 백업 남김
   $D/import.sh apply --remove-source --no-backup 1                  # macOS: 백업 없이 지움
   $PS $D/windows/import.ps1 apply 1 2=JIRA_CLOUD                     # Windows
   $PS $D/windows/import.ps1 apply -RemoveSource -Backup 1 2=JIRA_CLOUD
   ```
   - `--file` · `-Path` 를 scan 때 줬으면 apply 에도 같게 준다(번호가 같은 목록을 가리키게)
   - 저장을 확인한 항목만 원본에서 지운다. 실패 · 건너뛴 항목은 원본에 남는다
   - 원본을 지울 때는 백업 여부(`--backup` · `--no-backup`, Windows `-Backup` · `-NoBackup`)를 꼭 준다. 안 주면 종료 코드 2
   - 백업은 원본 옆의 `<파일>.bak-agent-keyring` (이미 있으면 뒤에 시각). 백업을 남겼으면 확인한 뒤 지우라고 알린다
   - 종료 코드: 0 성공, 1 하나라도 실패 · 건너뜀, 2 사용법 오류
4. 이어서 할 일을 알린다
   - 원본에서 지운 값을 쓰던 프로그램은 이제 키링에서 받아야 한다. 예: `.env` 를 읽던 앱은 `$D/with-keyring.sh JIRA,DATABASE <실행 명령>` 처럼 실행
   - git · netrc · pgpass 를 쓰던 도구는 각 도구의 기본 방법(자격 증명 도우미 등)이 먼저다(SKILL.ko.md 우선순위 절). 원본에서 지우기 전에 그 도구가 다른 방법으로 로그인되는지 사용자와 확인한다
   - `.env` 가 git 에 올라간 적이 있으면 값이 이력에 남아 있다. 그 값은 새로 발급(교체)하기를 권한다

## 지킬 것
- scan 없이 apply 하지 않는다. 사용자가 고른 번호만 옮긴다
- 원본 파일을 지우거나 백업을 지우는 것은 사용자 확인 뒤에만 한다
- 옮긴 항목의 메모에는 출처(`.env 의 JIRA_API_TOKEN 에서 옮김`)가 들어간다. 용도 · 인증 방식을 알면 같은 제목으로 입력창을 띄워 메모를 보완하게 안내한다
