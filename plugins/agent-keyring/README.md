# agent-keyring (에이전트 키링)

AI 에이전트가 로그인이 필요한 자동화에서 아이디 · 암호 · 토큰을 **대화에 드러내지 않고** 꺼내 쓰게 하는 Claude Code 스킬이다.
터미널(DB · API · git), 브라우저 자동 로그인, 앱 로그인처럼 자동 로그인이 필요한 시점에 쓴다.

- **보관**: 비밀 값은 OS 저장소(macOS 키체인 · Windows 자격 증명 관리자)의 `keyring/<NAME>` 항목에만 둔다. 저장할 때도 대화가 아니라 입력창으로 받는다
- **고르기**: AI 는 목록의 이름 · 사용자 이름 · 웹사이트 · 메모만 보고 쓸 항목을 고른다. 메모에 적은 제약(읽기 전용, 대상 환경 등)을 따른다
- **꺼내 쓰기**: 값은 저장소에서 입력을 처리하는 명령 하나로 바로 간다. 그 명령에만 필요한 칸이 환경 변수(`<NAME>_USER` · `<NAME>_PW` · `<NAME>_URL`)로 들어가고,
  명령이 끝나면 사라진다. AI 는 값을 보거나 출력하지 않으므로 대화 · 로그에 남지 않는다
  - 터미널: DB 클라이언트 · curl · git 등에 넣는다
  - 브라우저: 브라우저 자동화 도구(ego-browser · Playwright 등)나 AI 가 만든 자동화 스크립트가 아이디 · 암호 칸을 채운다
  - 앱: 앱의 로그인 명령이나 AI 가 만든 자동화 스크립트(키 입력 · UI 자동화)가 넣는다
  - AI 는 어디에 어떤 항목을 넣을지만 정하고, 값을 직접 타이핑하거나 도구 인자에 적지 않는다. 입력 직전에 대상 사이트 · 창이 맞는지 확인한다
- **여러 PC**: 승인한 PC 끼리만 읽을 수 있게 암호화해 동기화한다(비공개 git · 구글 드라이브 · iCloud Drive)

저장 · 조회 · 이름 변경 · 삭제 · 동기화는 대화로 요청한다. 셸 시작 때 모든 값을 환경 변수로 올리던 방식은 2.2.0 에서 없앴다.

## 요구 사항

| 구분 | macOS | Windows |
|---|---|---|
| 기본 기능(저장 · 조회 · 명령에 넣기) | OS 기본 도구(`security`, `osascript`(JXA), zsh, `xxd`) | Windows PowerShell 5.1 이상, 자격 증명 관리자 |
| 동기화 | age — 없으면 셋업 · 동기화 때 `brew install age` 로 자동 설치(Homebrew 필요) | age — 없으면 셋업 · 동기화 때 `winget install FiloSottile.age` 로 자동 설치 |
| 동기화 - 비공개 git 방식 | git (Xcode Command Line Tools) | Git for Windows |
| 동기화 - git 인증 GitHub 로그인 | gh(로그인할 때만) — 없으면 `brew install gh` 로 자동 설치 | gh(로그인할 때만) — 없으면 `winget install GitHub.cli` 로 자동 설치 |
| 동기화 - git 인증 토큰 입력 | 추가 설치 없음 (git 만) | 추가 설치 없음 (git 만) |

- age 는 동기화를 쓸 때만 필요하다(두 OS 모두). 동기화를 쓰지 않으면 설치하지 않는다
- Node.js 는 필요 없다. `.js` 파일은 macOS 기본 JXA(`osascript -l JavaScript`)로 실행하는 macOS 전용 스크립트다
- Claude Code 는 Windows 에서 Git for Windows 가 있으면 Git Bash(Bash 도구)로, 없으면 PowerShell 도구로 명령을 실행한다. 어느 쪽이든 쓸 수 있다

Windows 판은 실제 Windows 11(PowerShell 5.1 · 자격 증명 관리자)에서 저장 · 나눠 저장 · 명령에 넣기 · git 자격 증명 도우미 · 셸 로드 줄 정리를 시험했다.
macOS 판의 셸 스크립트는 Linux 컨테이너의 zsh 에서 `security` · `osascript` 를 가짜로 바꿔 시험했다. 동기화와 입력창 · 셋업 창은 이번 변경(2.2.0)에서 실제 기기로 다시 시험하지 않았다.

## 설치

```
/plugin marketplace add agent-place/marketplace
/plugin install agent-keyring@agent-place
```

플러그인 없이 쓰려면 `skills/agent-keyring` 폴더를 `~/.claude/skills/` 에 복사한다.

## 비밀 값을 쓰는 방식

셸 시작 때 환경 변수로 올리지 않는다. AI 가 값이 필요한 명령을 실행할 때마다 그 명령에 필요한 항목 · 칸만 넣는다.

| 지정 | 넣는 변수 |
|---|---|
| `JIRA` | `JIRA_USER` · `JIRA_PW` · `JIRA_URL` (기본. 메모는 넣지 않음) |
| `GITHUB:PW` | `GITHUB_PW` 만 (고르지 않은 칸은 저장소에서 읽지도 않음) |
| `JIRA,DB:USER+PW` | `JIRA_USER` · `JIRA_PW` · `JIRA_URL` · `DB_USER` · `DB_PW` |

```bash
# macOS
<스킬 폴더>/scripts/with-keyring.sh JIRA sh -c 'curl -s -u "$JIRA_USER:$JIRA_PW" "$JIRA_URL/rest/api/3/myself"'
# Windows Git Bash: 서브셸 안에서만
( e=$(powershell.exe -NoProfile -ExecutionPolicy Bypass -File <스킬 폴더>/scripts/windows/export-env.ps1 JIRA) && eval "$e" && unset e && curl -s -u "$JIRA_USER:$JIRA_PW" "$JIRA_URL/rest/api/3/myself" )
```

```powershell
# Windows PowerShell: 블록이 끝나면 변수를 되돌림
. <스킬 폴더>\scripts\windows\kc.ps1
Invoke-WithKeyring JIRA { Invoke-RestMethod "$env:JIRA_URL/rest/api/3/myself" -Headers @{ Authorization = 'Basic ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("$($env:JIRA_USER):$($env:JIRA_PW)")) } }
```

- 없는 항목 · 규칙에 맞지 않는 이름 · 모르는 칸이면 명령을 실행하지 않고 종료 코드 44 로 끝난다
- 사람이 터미널에서 직접 쓸 때도 같은 명령을 쓴다

## 2.2.0 으로 올릴 때 (셸 로드 줄 지우기)

2.2.0 에서 "셸 시작 때 모든 항목을 환경 변수로 등록" 기능(셸 연동)을 없앴다. 2.1.x 이하에서 셸 연동을 켰거나 README 의 로드 줄을 직접 넣었다면,
`~/.zshrc` · PowerShell 프로필에 그 줄이 남아 있다. 남은 줄은 2.2.0 에서 아무것도 하지 않지만(빈 `load-env`) 지운다.

1. 플러그인을 2.2.0 으로 올린다 (`/plugin` 에서 agent-place 마켓플레이스 갱신 → agent-keyring 업데이트. 수동 설치는 `update.sh` · `update.ps1`)
2. Claude Code 에 "키링 셸 로드 줄 정리해줘" 라고 요청하거나 직접 실행한다. 키링 목록의 알림 · 업데이트 확인(`update.sh --check`) · 셋업 출력에도 남은 줄의 위치가 나온다.
   Claude 는 지울지와 백업할지를 먼저 묻는다. 백업 여부(`--backup` · `--no-backup`)를 주지 않으면 스크립트는 지우지 않는다

   ```bash
   <스킬 폴더>/scripts/clean-shell.sh --check       # macOS: 찾기만
   <스킬 폴더>/scripts/clean-shell.sh --backup      # macOS: ~/.zshrc.bak-agent-keyring 에 백업하고 지움
   <스킬 폴더>/scripts/clean-shell.sh --no-backup   # macOS: 백업 없이 지움
   ```
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File <스킬 폴더>\scripts\windows\clean-shell.ps1 -Check      # Windows: 찾기만
   powershell -NoProfile -ExecutionPolicy Bypass -File <스킬 폴더>\scripts\windows\clean-shell.ps1 -Backup     # Windows: <프로필>.bak-agent-keyring 에 백업하고 지움 (5.1 · 7)
   powershell -NoProfile -ExecutionPolicy Bypass -File <스킬 폴더>\scripts\windows\clean-shell.ps1 -NoBackup   # Windows: 백업 없이 지움
   ```
3. 열려 있는 터미널을 모두 닫고 새로 연다. 이미 열린 터미널(과 그 안에서 시작한 Claude Code)에는 예전 환경 변수가 남아 있다

직접 지우려면 `~/.zshrc` 에서 아래 줄을 지운다(표시 블록이면 `# >>> agent-keyring >>>` 부터 `# <<< agent-keyring <<<` 까지, 예전 이름 `keychain-secrets` 블록도).

```zsh
() { local f=( ~/.claude/plugins/cache/*/agent-keyring/*/skills/agent-keyring/scripts/load-env.zsh(NnOn) ~/.claude/skills/agent-keyring/scripts/load-env.zsh(N) ); (( $#f )) && source $f[1] }
```

Windows 는 PowerShell 프로필(`notepad $PROFILE`)에서 `$ks = @(Get-ChildItem ... load-env.ps1 ...` 부터 `Remove-Variable ks` 까지 다섯 줄을 지운다.

- 스크립트는 범위(시작 ~ 끝 표시)로 지우지 않는다. 표시 줄과, 예전 버전이 넣은 로드 코드와 글자까지 같은 부분만 지운다. 표시 사이에 사용자가 넣은 다른 줄은 남는다
- 글자를 고쳐 넣은 로드 줄은 건드리지 않고 `shell=manual` 로 위치만 알린다. 그 줄은 직접 지운다
- 셋업은 셸 설정 파일을 고치지 않는다(남은 줄을 알리기만 함)
- `with-keyring.sh` · `with-keyring.ps1` 의 첫 인자가 항목 지정(`JIRA` 등)으로 바뀌었다. 예전처럼 `with-keyring.sh sh -c '...'` 로 부르면 이름 규칙 오류(종료 코드 44)로 실행하지 않는다
- `kc.ps1` 의 `Import-KsEnv`(모든 항목을 현재 세션에 넣음)를 없앴다. `Invoke-WithKeyring NAME { ... }` 를 쓴다
- `export-env.ps1` 은 항목 지정이 필요하고, 출력 줄바꿈을 LF 로 바꿨다(2.1.x 는 CRLF 라 Git Bash 에서 값 끝에 `\r` 이 붙었음)
- macOS 동기화의 git 자격 증명 도우미를 `git-cred.sh` 로 분리했다. 2.1.x 는 인증 항목의 사용자 이름을 도우미 명령 문자열에 그대로 넣어,
  사용자 이름에 셸 문법(`;` · `$(...)`)이 있으면 동기화 때 명령으로 실행될 수 있었다. 동기화로 받은 항목도 해당하므로 macOS PC 는 모두 올린다

## 2.1.x 로 올릴 때

- 2.1.1 부터 명령 하나에만 값을 넣어 실행하는 스크립트의 이름이 `with-env` 에서 `with-keyring` 으로 바뀌었다(`with-keyring.sh` · `windows/with-keyring.ps1`). 예전 이름으로 직접 호출하던 곳은 고친다
- Windows 는 암호를 UTF-8 로 저장하도록 바뀌었다(2.0.0 이하는 UTF-16). 2.0.0 이하는 새로 저장한 값을 깨진 값으로 읽고, 동기화하면 그 값을 다른 PC 에 올린다. **Windows PC 는 모두 함께 올린다**
- 기존 항목은 그대로 읽힌다. 다시 저장하거나 옮기기(migrate)를 하면 UTF-8 로 바뀐다
- 동기화 파일에 리비전 정보(`rev` · `id` · `history`)가 들어간다. 2.0.0 이하 PC 가 쓰면 이 정보가 빠져, 다른 PC 는 다음 동기화를 안전 병합으로 처리한다(아래 동기화 절)

## keychain-secrets 에서 옮길 때 (2.0.0)

2.0.0 부터 이름이 `keychain-secrets` 에서 `agent-keyring` 으로, 항목 접두어가 `keyring/` 으로 바뀌었다.

1. 새 이름으로 설치한다. 플러그인은 `/plugin install agent-keyring@agent-place` 후 `keychain-secrets` 를 제거, 수동 설치는 `~/.claude/skills/agent-keyring` 으로 복사하고 예전 폴더를 지운다
2. 예전 접두어 `aisecrets/`(1.3.0) · `env/`(1.2.0 이하) 항목도 그대로 읽히므로 바로 동작한다. Claude Code 에 "예전 항목 옮겨줘" 라고 요청하거나 직접 옮긴다

```
<스킬 폴더>/scripts/migrate.sh [--dry-run]                                                        # macOS
powershell -NoProfile -ExecutionPolicy Bypass -File <스킬 폴더>\scripts\windows\kc.ps1 migrate [-DryRun]   # Windows
```

- 새 항목 저장을 확인한 뒤에만 예전 항목을 지운다. 값이 다른 같은 이름이 `keyring/` 에 있으면 건드리지 않고 알린다
- 설정 폴더(`keychain-secrets`)는 처음 실행할 때 새 이름 폴더로 옮겨진다. 예전 셸 로드 줄은 위 "2.2.0 으로 올릴 때" 대로 지운다
- 동기화 파일 형식은 그대로다. 다만 예전 버전 PC 는 예전 접두어로 다시 쓰므로, 동기화하는 PC 를 모두 2.0.0 으로 올린 뒤 각 PC 에서 옮긴다
- 1.3.0 이하의 업데이트 스크립트는 예전 경로를 보므로 새 버전을 찾지 못한다(설치본은 그대로). 위 1 로 새로 설치한다

## 셋업

Claude Code 에 "셋업해줘" 라고 요청하면 셋업 창이 뜬다. 직접 실행할 수도 있다.

```
~/.claude/plugins/cache/agent-place/agent-keyring/<버전>/skills/agent-keyring/scripts/settings.sh         # macOS
powershell -ExecutionPolicy Bypass -File <같은 폴더>\scripts\windows\settings.ps1                                 # Windows
```

- 저장 입력창 상단 오른쪽의 톱니바퀴 버튼으로도 들어간다. 셋업을 마치면 입력하던 값(암호 제외)으로 입력창이 다시 열린다
- 동기화 방식(사용 안 함 · 비공개 git · 폴더 동기화)과 자동 동기화를 고른다. 고른 방식에 맞는 칸만 보인다. 셸 연동 선택은 2.2.0 에서 없어졌다
- 셸 설정 파일(`~/.zshrc` · PowerShell 프로필)은 고치지 않는다. 2.1.x 이하가 넣은 셸 연동 코드가 남아 있으면 알리기만 한다(위 `clean-shell` 로 지움)
- git 인증 방식은 두 가지다
  - GitHub 로그인(기본): 고르면 GitHub 계정 행에 로그인 상태와 로그인 버튼이 나온다. 로그인을 누르면 gh 가 없을 때 설치하고,
    새 터미널(PowerShell) 창에서 `gh auth login --web` 을 열어 브라우저 승인을 기다린다. 버튼을 누르지 않고 저장해도 같은 로그인을 진행한다. GitHub 전용
    - 이 PC 에 이미 로그인된 gh 계정은 쓰지 않는다. 셋업 창에서 로그인한 계정의 토큰만 `keyring/KS_GH_TOKEN`(내부 항목)에 두고 동기화에 쓴다
    - 로그인돼 있으면 버튼이 "다시 로그인" 으로 바뀐다(계정 바꾸기)
  - 토큰 입력: 사용자 이름(비우면 `oauth2`)과 액세스 토큰을 창에 넣는다(토큰 칸은 가림). 어느 git 호스트든 된다.
    토큰은 이 PC 의 `keyring/KS_GIT_TOKEN`(내부 항목, 동기화 · 환경 변수 대상 아님)에 저장되고, PC 마다 한 번 넣는다
  - 2.1.x 의 "`keyring/` 항목의 토큰" · "이 PC 의 git 설정" 은 창에서 "토큰 입력" 으로 보이며, 토큰을 새로 넣지 않으면 그대로 동작한다
- 창의 버튼은 왼쪽부터 동기화 · 저장 · 취소. 동기화는 저장한 뒤 바로 동기화하고 결과까지 보여 준다
- 동기화를 켜면 PC 마다 age 키를 만든다. 키는 양자 내성 키(ML-KEM-768 + X25519)만 쓰며 age 1.3 이상이 필요하다(낮으면 자동 업그레이드)
  - 예전 형식(X25519) 키가 있으면 저장할 때 새 키로 바꾼다. 동기화는 예전 형식 키를 받는 PC 에서 뺀다
- age · gh 는 필요할 때 자동으로 설치한다(macOS Homebrew, Windows winget). 설치가 안 되면 그 작업을 멈추고 직접 설치하는 명령을 알려 준다

## 업데이트

```bash
<스킬 폴더>/scripts/update.sh --check     # macOS: 최신 버전과 비교만
<스킬 폴더>/scripts/update.sh             # macOS: 새 버전 적용
powershell -NoProfile -ExecutionPolicy Bypass -File <스킬 폴더>\scripts\windows\update.ps1 [-Check]   # Windows
```

- 스킬 폴더의 `VERSION` 과 GitHub `main` 의 `VERSION` 을 비교한다.
- 수동 설치는 스킬 폴더를 최신본으로 바꾸고, 이전 버전은 스킬 폴더 밖(macOS `~/.cache/agent-keyring/backup/`,
  Windows `%LOCALAPPDATA%\agent-keyring\backup\`)에 둔다. 설정과 저장된 항목은 바뀌지 않는다.
- 플러그인 설치는 `/plugin` 에서 마켓플레이스를 갱신한 뒤 업데이트한다. 스크립트는 안내만 한다.
- 출력 첫 줄 뒤에 변경 내역을 보여 준다. 버전별 변경 내역은 [CHANGELOG.md](skills/agent-keyring/CHANGELOG.md)
  - 새 버전이 있으면 현재 버전 다음부터 최신 버전까지의 절(GitHub 의 `CHANGELOG.md`)
  - 적용하면 적용한 버전들의 절
  - 플러그인 자동 업데이트처럼 스크립트 밖에서 버전이 바뀌었으면, 그 뒤 처음 확인할 때 바뀐 버전들의 절.
    지난번에 본 버전은 macOS `~/.cache/agent-keyring/seen-version`, Windows `%LOCALAPPDATA%\agent-keyring\seen-version` 에 둔다
- 자동 확인: Claude Code 가 따로 확인 명령을 실행하지 않는다(토큰 · 도구 호출을 쓰지 않음). 키링 목록(`kc.js list` · `kc.ps1 list`) 출력 끝에
  알릴 것이 있을 때만 `[agent-keyring 알림]` 줄이 붙고, Claude Code 가 하던 작업을 마친 뒤 알려 준다. 알릴 것이 없으면 아무것도 붙지 않는다
  - GitHub 확인은 일주일에 한 번만. 목록은 기다리지 않고 확인용 프로세스를 띄운 뒤 바로 끝나며, 결과는 다음 목록 때 알린다.
    스케줄 등록 · 상주 프로그램은 없고, 키링 목록을 쓰지 않으면 아무것도 실행되지 않는다
  - 알리는 것: 바뀐 버전의 변경 내역과 올릴 때 할 일(`- 올릴 때:` 줄, 한 번), 새 버전(확인한 주에 한 번), 예전 셸 로드 줄(일주일에 한 번)
  - 기록: macOS `~/.cache/agent-keyring/`, Windows `%LOCALAPPDATA%\agent-keyring\` 의 `last-check`(마지막 확인 시각 · 최신 버전) · `notified` · `latest-CHANGELOG.md`
  - "업데이트 확인해줘" 처럼 직접 요청하면(`--check` · `-Check`) 그 자리에서 GitHub 를 확인한다

## 동기화

여러 PC(macOS · Windows)에서 같은 항목을 쓰려면 셋업에서 동기화 방식을 고르고, Claude Code 에 "동기화해줘" 라고 요청한다.

| 방식 | 동기화 위치 | 인증 |
|---|---|---|
| 비공개 git | 저장소의 지정 브랜치 | GitHub 로그인(gh, 브라우저 OAuth) · 토큰 입력(아무 git 호스트) 중 셋업에서 고름 |
| 폴더 동기화 | 구글 드라이브 · iCloud Drive 데스크톱 앱이 동기화하는 로컬 폴더 | 앱 로그인 (Windows 의 iCloud 는 iCloud 앱 필요) |

- 동기화 위치에는 암호문(`secrets.json.age`)과 PC 별 공개 키 · 기기 정보(`recipients.txt`)만 올라간다. 비밀 키는 각 PC 의 OS 저장소(`keyring/KS_AGE_KEY`)에 있다
- 암호문은 승인된 PC 의 공개 키로만 만든다. 새 PC 는 승인을 받아야 읽는다(아래 "새 PC 승인")
- 병합은 마지막 동기화본 기준 3방향 병합이다. 한쪽만 바뀐 항목은 그쪽을, 양쪽이 다르게 바뀐 항목은 최근 수정 값을 쓴다. 삭제도 전파한다
- 동기화 파일은 쓸 때마다 리비전 번호(`rev`)와 고유 값(`id`)을 새로 받고, 이전 `id` 를 `history` 에 남긴다. 각 PC 는 마지막으로 본 `id` 를 기억한다
- 마지막으로 본 파일과 이어지지 않는 파일(클라우드 앱이 아직 받지 않은 옛 파일, 두 PC 가 동시에 쓴 파일)은 **안전 병합**으로 처리한다. 양쪽 항목을 모두 남기고, 삭제는 그 뒤에 수정되지 않은 항목에만 반영한다
- 클라우드 충돌 사본(`secrets.json (1).age`, `secrets.json 2.age` 등)은 안전 병합으로 합친 뒤 지운다
- 마지막 동기화 기록이 있는데 동기화 파일이 없으면 멈춘다. 받지 않은 파일을 "모든 항목 삭제"로 처리하지 않기 위함이다. iCloud 가 내려 둔 파일은 먼저 받아 본다
- PC 를 추가하면: 새 PC 에서 셋업 → 동기화(공개 키 · 기기 정보만 올라감, "승인 대기") → 기존 PC 에서 동기화해 승인 대기 정보를 확인하고 승인 → 새 PC 에서 다시 동기화
- 비공개 저장소 · 개인 폴더만 쓴다. 아래 "동기화 위치 지키기"
- git 방식의 GitHub 로그인은 처음 설치한 PC 에도 미리 만든 토큰 없이 쓸 수 있다. gh 는 브라우저 로그인에만 쓴다.
  로그인은 agent-keyring 전용 gh 설정 폴더(설정 폴더의 `gh-login`)에서 하고, 받은 토큰을 OS 저장소 `keyring/KS_GH_TOKEN` 으로 옮긴 뒤 그 폴더를 지운다.
  이 PC 의 gh 로그인(계정 · 토큰)은 읽지도 바꾸지도 않는다. 동기화 때는 git 이 요청하면 `git-cred.sh` · `git-cred.ps1` 이 이 항목을 꺼내 준다(gh 가 없어도 됨).
  로그인 토큰은 계정의 모든 저장소에 접근할 수 있으므로, 동기화 저장소 하나로 좁히려면 셋업에서 "토큰 입력" 을 고르고 그 저장소만 허용한 fine-grained 토큰을 넣는다.
- git 방식의 토큰 입력은 GitHub · GitLab · Gitea · 사내 git 등 HTTPS 로 접근하는 어느 호스트든 같다. 토큰은 PC 의 OS 저장소(`keyring/KS_GIT_TOKEN`)에만 있고,
  동기화 때 git 이 요청하면 `git-cred.sh` · `git-cred.ps1` 이 꺼내 준다. PC 의 git 자격 증명 도우미는 쓰지 않는다
- GitHub 로그인을 하지 않았거나 저장소 호스트가 로그인한 호스트와 다르면 동기화가 "GitHub 로그인 필요" 로 멈춘다. 셋업 창에서 로그인하거나
  "GitHub 로그인해줘" 라고 요청한다(`gh-login.sh` · `windows\gh-login.ps1`)
- git 방식은 macOS · Windows 가 같은 저장소를 쓰므로, 동기화 저장소에 PC 의 전역 git 설정과 상관없이 줄바꿈 변환 끔(`core.autocrlf=false` · `core.eol=lf`),
  실행 권한 · 한글 파일 이름 차이 무시(`core.filemode=false` · `core.quotepath=false` · `core.precomposeunicode=true`), 커밋 서명 끔(`commit.gpgsign=false`)을 고정하고,
  커밋 · 올리기에 `--no-verify` 를 붙여 전역 훅이 백그라운드 동기화를 막지 않게 한다

### 동기화 규칙 (합치기 · 삭제 · 충돌)

동기화는 늘어나기만 하지 않는다. 각 PC 가 기억하는 마지막 동기화본(base)과 비교해 "그 뒤 어느 쪽이 무엇을 바꿨는지"를 보고 합친다.

| 상황 | 결과 | 출력 |
|---|---|---|
| 한쪽에만 있는 항목 | 다른 쪽으로 전해짐 | `올림 X` · `받음 X` |
| 한쪽만 고친 항목 | 고친 값으로 맞춰짐 | `올림 X` · `받음 X` |
| 양쪽이 다르게 고친 항목 | 최근 수정 값 | `충돌 X: … 값 사용` |
| 한쪽이 지우고 다른 쪽은 그대로 | 양쪽에서 지워짐 | `삭제 올림 X` · `삭제 받음 X` |
| 한쪽이 지우고 다른 쪽은 고침 | 고친 값이 남음 (삭제보다 남은 값 우선) | `충돌 X: … 값 사용` |

![처음 합치기: PC1 의 A · B · E 와 PC2 의 C · D · E 가 합쳐져 두 PC 모두 A ~ E](docs/sync-merge.png)

![삭제 전파: PC1 에서 D 를 지우면 원격과 PC2 에서도 D 가 지워짐](docs/sync-delete.png)

![삭제와 수정이 겹치면: PC2 가 고친 D 가 남고 PC1 도 그 값을 다시 받음](docs/sync-conflict.png)

- 원격에는 지운 항목의 삭제 표시를 90일 동안 남긴다. 안전 병합(위)에서는 이 표시가 그 PC 의 마지막 수정보다 나중일 때만 지운다
- 그림의 원본은 `docs/sync-rules.html` (`?s=merge` · `?s=delete` · `?s=conflict`)

## 항목 구성

| 칸 | macOS 키체인 | Windows 자격 증명 | 환경 변수 |
|---|---|---|---|
| 제목 `keyring/<NAME>` | 서비스 이름 · 레이블 | 대상 이름 | - |
| 사용자 이름 | 계정 | 사용자 이름 | `<NAME>_USER` |
| 암호 | 암호 | 자격 증명 값 | `<NAME>_PW` |
| 웹사이트 | 일반 속성 (`-G`) | 속성 `url` | `<NAME>_URL` |
| 메모 | 설명 (`-j`) | 설명 | `<NAME>_MEMO` |

- `NAME` 은 영문 대문자 · 숫자 · `_` 만 쓴다. 예: `keyring/JIRA` → `JIRA_USER` · `JIRA_PW`
- 웹사이트는 그 값을 보낼 곳이다. 스킬은 이 호스트로만 값을 보낸다
- 메모에는 사용 조건을 적는다. 형식: `<용도>. 인증: <방식>. 범위: <권한>. 주의: <제약>. 만료: <YYYY-MM-DD>`

## 사용 예

| 요청 | 동작 |
|---|---|
| "Jira 토큰 저장해줘" | 입력창(제목 · 사용자 이름 · 암호 · 웹사이트 · 메모)을 띄워 저장 |
| "키체인 목록 보여줘" | 이름 · 사용자 이름 · 웹사이트 · 메모 출력 (암호 제외) |
| "JIRA 를 JIRA_CLOUD 로 이름 바꿔줘" | 값과 다른 칸을 유지한 채 이름만 변경 |
| "JIRA 지워줘" | 확인 후 삭제 |
| "Jira 에서 내 이슈 조회해줘" | 메모를 읽고, 그 명령에만 `JIRA` 의 사용자 이름 · 암호 · 웹사이트를 넣어 요청 |

## 비밀 값 취급

- 비밀 값은 대화로 받지 않고 입력창으로 받는다. 암호 칸은 입력이 가려진다
- macOS 는 키체인에 `security -i` 의 표준 입력으로(값은 hex 로 변환) 넘기고, Windows 는 Windows API 로 직접 저장해 프로세스 목록 · 셸 기록에 남기지 않는다
- 값은 출력 · 파일 저장하지 않는다. 확인은 길이나 종료 코드로 한다
- 셸 시작 때 환경 변수로 올리지 않는다. 값이 필요한 명령 하나에, 고른 항목 · 칸만 넣고 명령이 끝나면 사라진다. 고르지 않은 칸(특히 암호)은 저장소에서 읽지도 않는다
- 메모의 제약(읽기 전용, 만료일 등)과 요청이 어긋나면 실행하지 않는다

### 새 PC 승인

새 PC 가 처음 동기화하면 `recipients.txt` 에 아래처럼 공개 키와 기기 정보를 올리고, 값은 받지 못한 채 "승인 대기" 로 끝난다.

```
# name: MY-WIN-PC | os: Windows 11 Pro | added: 2026-12-02T10:15:00Z
age1...
```

이미 쓰고 있는 PC 에서 동기화하면 `승인 대기: MY-WIN-PC · Windows 11 Pro · 추가 2026-12-02T10:15:00Z · 키 age1...` 가 나온다.
방금 셋업한 PC 가 맞는지(이름 · OS · 추가 일시) 확인한 뒤 승인한다. Claude Code 는 이 줄을 보여 주고 승인할지 묻는다. 스스로 승인하지 않는다.

```bash
<스킬 폴더>/scripts/sync.sh --approve <공개 키 앞부분 또는 기기 이름>       # macOS
<스킬 폴더>/scripts/sync.sh --remove <공개 키 앞부분 또는 기기 이름>        # macOS: 승인 취소 · 모르는 키 지우기
```
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File <스킬 폴더>\scripts\windows\sync.ps1 -Approve <공개 키 앞부분 또는 기기 이름>
powershell -NoProfile -ExecutionPolicy Bypass -File <스킬 폴더>\scripts\windows\sync.ps1 -Remove <공개 키 앞부분 또는 기기 이름>
```

- 고르는 값: 공개 키 전체, 공개 키 앞부분(`age1` 포함 10자 이상), 기기 이름(대소문자 무시). 맞는 PC 가 없거나 여럿이면 아무것도 쓰지 않고 멈춘다
- 승인 목록(기기 이름 · OS · 추가 일시 · 승인 일시 · 승인한 PC)은 암호문 안에 있다. 출력 끝의 `승인된 PC:` 줄로 지금 받는 PC 를 본다
- 승인 취소하면 다음 암호화부터 그 PC 를 빼고 `recipients.txt` 에서도 지운다. 이미 받아 간 값은 남으므로 잃어버린 PC 면 중요한 값을 바꾼다
- 기기 이름 · OS 는 그 PC 가 스스로 적은 값이다. 추가 일시가 내가 셋업한 때와 맞는지도 본다
- 2.1.x 이하가 쓴 동기화 파일(승인 목록 없음)은 그때 받는 사람이던 PC 를 승인된 것으로 보고 넘어간다. 2.1.x PC 가 다시 쓰면 승인 목록이 지워지므로 모든 PC 를 2.2.0 으로 올린다

### 동기화 위치 지키기

동기화 파일은 암호문이지만, 동기화 위치를 지키는 것은 이 스킬이 아니라 저장소 · 폴더의 권한 설정이다.
동기화 위치에 **쓸 수 있는** 사람은 자기 공개 키를 넣거나 동기화 파일을 바꿔치울 수 있다(항목 추가, 웹사이트를 자기 주소로 바꾸기 등).
age 암호문은 누가 썼는지 증명하지 않으므로, 쓰기 권한이 곧 신뢰다.

- **비공개 저장소만 쓴다.** GitHub 저장소가 공개면 동기화는 "공개 저장소임" 으로 멈춘다(로그인 없이 GitHub API 로 확인, 셋업 저장 때도 경고).
  GitHub 밖(GitLab 등) 저장소는 확인하지 않으니 직접 비공개인지 본다
- **쓰기 권한은 본인만.** GitHub 저장소 Settings 에서 확인한다
  - Collaborators: 아무도 없게 (조직 저장소면 개인 계정 저장소로 옮기거나, 쓰기 권한이 있는 팀 · 멤버가 없게)
  - Deploy keys: 쓰기 허용(Allow write access) 키가 없게
  - GitHub Apps · Actions: 이 저장소에 쓰기 권한을 가진 앱 · 워크플로가 없게
- **동기화 전용 저장소를 쓴다.** 다른 코드와 섞지 않는다. 다른 사람이 PR · 포크로 들어올 이유가 없게 한다
- **토큰 범위를 좁힌다.** GitHub 로그인 토큰은 계정의 모든 저장소에 쓸 수 있다. 셋업에서 "토큰 입력" 으로 동기화 저장소만 허용한 fine-grained 토큰을 쓰면 그 토큰이 새도 다른 저장소는 안전하다
- **폴더 동기화는 공유하지 않는다.** 구글 드라이브 · iCloud 의 동기화 폴더를 다른 사람과 공유하거나 링크 공유를 켜지 않는다
- **실수로 공개했으면** 비공개로 바꿔도 이미 받아 간 사본 · 포크 · 기록은 남는다. 저장소를 지우고 새로 만든 뒤, 중요한 암호 · 토큰을 모두 바꾼다
- 새 PC 승인(아래 "새 PC 승인")은 동기화 위치에 공개 키만 넣어 값을 받아 가는 것을 막는다. 쓰기 권한이 있는 사람이 동기화 파일 자체를 바꿔치우는 것까지 막지는 못한다

## 한계

- OS 저장소는 로그인과 함께 열린다. 열린 동안 같은 사용자로 실행한 프로그램은 항목을 읽을 수 있다
- 명령에 넣은 값은 그 명령과 그 명령이 띄운 하위 프로세스가 읽을 수 있다. 토큰 권한 범위를 필요한 만큼으로 제한한다
- macOS 키체인 접근 앱에서 직접 만든 항목은 처음 읽을 때 접근 허용 창이 한 번 뜬다
- 저장소(키체인 · 자격 증명)는 암호에 어떤 문자든(`"` · `\` · 줄바꿈 · 한글) 담는다. 사용자 이름 · 웹사이트 · 메모에는 macOS `security -i` 명령 형식상 `"` · `\` 를 넣지 못한다
- 입력창의 암호 칸은 한 줄 입력칸이다. 여러 줄 값(개인 키 · 인증서 등)을 붙여 넣으면 OS 에 따라 줄바꿈이 사라지거나 첫 줄만 들어갈 수 있다.
  여러 줄 값은 base64 한 줄로 바꿔 저장하고 메모에 `base64` 라고 적는다. 저장 뒤 출력되는 암호 길이로 확인한다
- 메모는 256자, 웹사이트는 256바이트까지 저장한다(Windows 자격 증명 한도. macOS 도 같은 한도를 적용해 동기화가 막히지 않게 함)
- 긴 암호는 나눠 저장한다(macOS 1,200바이트, Windows 2,560바이트 단위로 `keyring/<NAME>~2` · `~3` … 에 이어 담음). 이 스킬 밖의 도구로 항목을 직접 읽으면 첫 조각만 보인다
- 동기화는 항목 단위다. 두 PC 에서 같은 항목의 다른 칸을 동시에 고치면 최근 수정한 쪽 항목 전체가 남는다
- 시각 비교로 충돌을 가르므로 PC 시계가 크게 틀리면 오래된 값이 남을 수 있다
- 동기화 파일은 서명하지 않는다. 동기화 위치(저장소 · 폴더)에 쓸 수 있는 사람은 다른 PC 의 공개 키로 동기화 파일을 새로 만들어 바꿔치울 수 있다.
  `recipients.txt` 에 키를 넣는 것만으로는 값을 받지 못하지만(새 PC 승인), 쓰기 권한은 본인만 갖게 한다("동기화 위치 지키기")
- "값을 출력하지 않는다", "웹사이트 호스트로만 보낸다" 는 스킬 지시문이라 강제 수단이 없다. 넣는 범위를 명령 하나 · 고른 칸으로 줄여 영향을 좁힐 뿐이다
- 업데이트(`update.sh` · `update.ps1`)는 GitHub `main` 최신본을 서명 검증 없이 받는다. 사용자 동의 뒤에만 적용하지만, 저장소가 변조되면 그 코드가 키체인에 접근할 수 있다
