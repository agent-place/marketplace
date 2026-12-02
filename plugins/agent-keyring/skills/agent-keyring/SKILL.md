---
name: agent-keyring
description: 에이전트 키링. 자동 로그인이 필요한 시점에 아이디 · 암호 · 토큰을 대화에 드러내지 않고 꺼내 쓸 때 — 터미널(DB 접속 · API 호출 · git), 브라우저 자동 로그인(아이디 · 암호 칸 채우기), 앱 로그인 자동화. 또 그 값을 OS 저장소(macOS 키체인 · Windows 자격 증명 관리자)에 저장 · 조회 · 이름 변경 · 삭제 · PC 간 동기화할 때. "에이전트 키링", "키링", "키링에 저장해줘", "토큰 저장해줘", "키링 목록", "비밀 값 지워줘", "로그인해줘", Jira · GitHub · DB · 사내 시스템 등 인증이 필요한 작업 포함
---

# agent-keyring (에이전트 키링)

사용자는 이 스킬을 **에이전트 키링** 이라고 부른다(줄여서 "키링"). "에이전트 키링에 저장해줘", "키링 목록", "키링 동기화" 처럼 말하면 이 스킬의 해당 절(저장 · 목록 · 동기화 등)을 따른다. 사용자에게 안내할 때도 이 이름을 쓴다.

이 스킬의 중심은 AI 가 로그인 자동화(터미널 · 브라우저 · 앱)에서 아이디 · 암호를 안전하게 꺼내 쓰는 것이다.
안전하다는 것은 값이 저장소에서 입력할 곳(명령 · 입력칸)으로 바로 가고, AI 의 대화 · 도구 인자 · 출력 · 로그에는 남지 않는다는 뜻이다.

비밀 값은 OS 저장소에만 저장한다. macOS 는 로그인 키체인의 일반 암호 항목, Windows 는 자격 증명 관리자의 일반 자격 증명이다.
셸 설정 · 파일에 값을 적지 않는다. 셸 시작 때 환경 변수로 올리지도 않는다(2.2.0~).
비밀 값이 필요한 명령을 실행할 때만, 그 작업에 필요한 항목만 저장소에서 읽어 그 명령 하나에 환경 변수로 넣는다(아래 사용 절). 명령이 끝나면 사라진다.

스크립트는 이 스킬 폴더(스킬을 불러올 때 표시되는 Base directory)의 `scripts/` 에 있다 (아래 `$D`).
macOS 는 `scripts/`, Windows 는 `scripts/windows/` 를 쓴다. 플러그인으로 설치하면 버전마다 경로가 달라지므로 고정 경로를 쓰지 않는다.
OS 는 Bash 도구에서 `uname` 으로 가른다(`Darwin` = macOS, `MINGW*` · `MSYS*` = Windows Git Bash).
Windows 에 Git for Windows 가 없으면 Claude Code 는 PowerShell 도구로 명령을 실행한다. 그때는 Windows 로 보고 `scripts/windows/` 를 쓴다.

Windows 의 PowerShell 스크립트는 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File <스크립트>` 로 실행한다 (아래 `$PS`).

## 항목 구성
암호 앱의 새 암호 창과 같은 칸을 저장소 항목에 담는다.

| 칸 | macOS 키체인 | Windows 자격 증명 | 규칙 |
|---|---|---|---|
| 제목 | 서비스 이름 · 레이블 | 대상 이름 | `keyring/<NAME>`. `NAME` 은 영문 대문자 · 숫자 · `_`, 서비스 단위 (예: `keyring/JIRA`). 이름 하나에 항목 하나 |
| 사용자 이름 | 계정 | 사용자 이름 | 함께 쓰는 로그인 ID. 없으면 OS 사용자 이름 |
| 암호 | 암호 | 자격 증명 값(UTF-8) | 토큰 · 비밀번호. 어떤 문자든 넣을 수 있다. 긴 값은 `<제목>~2` · `~3` … 에 나눠 저장한다(macOS 1,200바이트, Windows 2,560바이트 단위) |
| 웹사이트 | 일반 속성(`-G`) | 속성 `url` | 값을 보낼 곳. 이 호스트로만 보낸다. 256바이트 이하(두 OS 공통) |
| 메모 | 설명(`-j`) | 설명 | 이 항목을 쓰는 방법 · 제약. 쓰기 전에 읽고 따른다(아래 메모 절). 비밀은 넣지 않는다. 256자 이하(두 OS 공통) |

`keyring/<NAME>` 항목은 등록 없이 이름만으로 명령에 넣을 수 있다. 서비스마다 따로 설정하지 않는다.
- 넣으면 생기는 변수: `<NAME>_USER` = 사용자 이름, `<NAME>_PW` = 암호, `<NAME>_URL` = 웹사이트, `<NAME>_MEMO` = 메모 (웹사이트 · 메모는 있을 때만)
- 예: `keyring/JIRA` → `JIRA_USER` · `JIRA_PW`, `keyring/DEV_MEMBER_DB` → `DEV_MEMBER_DB_USER` · `DEV_MEMBER_DB_PW` · `DEV_MEMBER_DB_URL`
- 셸 시작 때 등록하지 않는다. 2.1.x 이하가 `~/.zshrc` · PowerShell 프로필에 넣은 로드 줄은 2.2.0 에서 아무것도 하지 않는다. 지우는 방법은 아래 "예전 셸 로드 줄 정리"

값(암호)은 출력 · 파일 저장 · 로그 · 대화에 남기지 않는다. 확인이 필요하면 길이나 종료 코드만 본다.

## 예전 이름 · 접두어에서 옮기기
2.0.0 부터 스킬 이름이 `keychain-secrets` 에서 `agent-keyring` 으로, 항목 접두어가 `keyring/` 으로 바뀌었다.
예전 접두어 `aisecrets/`(1.3.0) · `env/`(1.2.0 이하) 항목도 그대로 읽히므로 옮기기 전에도 동작한다. 같은 이름이 여럿이면 `keyring/` · `aisecrets/` · `env/` 순으로 쓴다.
"옮겨줘", "예전 항목 정리해줘" 같은 요청에 실행한다. 먼저 `--dry-run`(Windows `-DryRun`)으로 대상을 보여 준 뒤 옮긴다.
```bash
$D/migrate.sh --dry-run                        # macOS: 옮길 대상만
$D/migrate.sh                                  # macOS: 옮기기
$PS $D/windows/kc.ps1 migrate -DryRun          # Windows: 옮길 대상만
$PS $D/windows/kc.ps1 migrate                  # Windows: 옮기기
```
- 새 항목 저장을 확인한 뒤에만 예전 항목을 지운다. 값이 다른 같은 이름이 `keyring/` 에 있으면 건드리지 않고 알린다
- 저장 · 이름 변경 · 삭제 · 동기화도 그 항목의 예전 접두어 쪽을 함께 정리한다(저장하면 `keyring/` 로 옮겨짐)
- 동기화 파일(`secrets.json.age`)은 접두어를 뺀 이름을 쓰므로 형식이 그대로다. 다만 예전 버전 PC 는 예전 접두어로 다시 쓰므로, 동기화하는 PC 를 모두 2.0.0 으로 올린 뒤 각 PC 에서 옮긴다
- 설정 폴더는 예전 이름(`keychain-secrets`)만 있으면 처음 실행할 때 새 이름으로 옮겨진다. 예전 이름의 셸 로드 블록도 셋업을 저장하면 지워진다

## 셋업
"셋업해줘", "동기화 설정" 같은 요청에 셋업 창을 띄운다. 창이 받는 비밀 값은 git 동기화 토큰뿐이고(가린 입력칸), 대화로는 받지 않는다. timeout 을 넉넉히(300000) 준다.
```bash
$D/settings.sh                       # macOS
$PS $D/windows/settings.ps1          # Windows
```
- 저장 입력창 상단 오른쪽의 톱니바퀴 버튼으로도 셋업 창에 들어간다. 셋업을 마치면 입력하던 제목 · 사용자 이름 · 웹사이트 · 메모로 입력창이 다시 열리고, 암호는 다시 입력한다
- 셸 연동은 2.2.0 에서 없어졌다. 셋업은 `~/.zshrc` · PowerShell 프로필을 고치지 않는다
    - 2.1.x 이하가 넣은 셸 연동 코드가 남아 있으면 출력에 파일 · 줄이 나온다. 아래 "예전 셸 로드 줄 정리" 대로 사용자에게 물어 지운다
- 동기화 방식: 사용 안 함 · 비공개 git · 폴더 동기화. 고른 방식에 맞는 입력칸만 보인다
    - git: 저장소 · 브랜치 · git 인증 방식 두 가지
        - GitHub 로그인(처음 설치 기본값): 브라우저에서 승인하는 OAuth. 고르면 GitHub 계정 행(로그인 상태 · 로그인 버튼)이 나온다.
          로그인 버튼이나 저장으로 로그인을 진행한다(gh 가 없으면 자동 설치 → 터미널 창에서 `gh auth login --web`).
          이 PC 에 로그인된 gh 계정은 쓰지 않고, 창에서 로그인한 계정의 토큰만 `keyring/KS_GH_TOKEN`(내부 항목)에 둔다. 로그인돼 있으면 버튼이 "다시 로그인"(계정 바꾸기)
          GitHub 만 되고, 저장소 주소는 `https://` 만 쓴다(아래 "GitHub 로그인" 절)
        - 토큰 입력: 사용자 이름(비우면 `oauth2`) · 액세스 토큰을 창에 넣는다. GitHub · GitLab · 사내 git 등 어느 git 호스트든 된다.
          토큰은 이 PC 의 `keyring/KS_GIT_TOKEN`(내부 항목. 동기화 · 환경 변수 대상 아님)에 저장되고, 저장돼 있으면 칸을 비워 둬도 그대로 쓴다.
          PC 마다 한 번 넣는다. 그 저장소 하나에 읽기 · 쓰기만 주는 토큰(GitHub fine-grained token · GitLab project access token)을 권한다
        - 예전 설정의 "keyring/ 항목의 토큰" · "이 PC 의 git 설정" 은 창에서 "토큰 입력" 으로 보이고, 토큰을 새로 넣지 않으면 그대로 동작한다
- 창의 버튼: 왼쪽부터 동기화 · 저장 · 취소. "동기화" 는 저장한 뒤 바로 동기화하고 그 결과까지 출력한다(아래 "동기화" 절의 출력 규칙을 따른다). timeout 을 넉넉히(400000) 준다
    - 폴더 동기화: 구글 드라이브 · iCloud Drive 데스크톱 앱이 만든 로컬 폴더. 감지한 폴더가 목록에 나오고 직접 입력도 된다. 예전 설정 값 `gdrive` · `icloud` 는 폴더 동기화로 읽는다
- 자동 동기화: 저장 · 이름 변경 · 삭제할 때 자동으로 올릴지 (동기화를 켰을 때만 보인다)
- age(동기화) · gh(GitHub 로그인)는 필요할 때 자동으로 설치한다: macOS `brew install age` · `brew install gh`(Homebrew 필요),
  Windows `winget install FiloSottile.age` · `winget install GitHub.cli`. 설치에 1~2분 걸릴 수 있으니 timeout 을 넉넉히 준다
  - 설치가 안 되면(Homebrew · winget 없음 등) 출력의 "실패:" · 안내대로 사용자에게 알린다
- 동기화를 켜면 이 PC 의 age 키를 만든다. 비밀 키는 `keyring/KS_AGE_KEY`, 공개 키는 설정 파일에 둔다
  - 양자 내성 키(`AGE-SECRET-KEY-PQ-1…` · `age1pq1…`, age 1.3 이상)만 쓴다. age 가 낮으면 업그레이드하고, 예전 형식(X25519) 키는 새 키로 바꾼다
  - 동기화 출력의 "예전 형식(X25519)" 줄은 사용자에게 그대로 알린다. 원격 데이터를 지우는 안내가 나와도 사용자 확인 없이 지우지 않는다
- 설정 파일(비밀 없음): macOS `~/.config/agent-keyring/config.json`, Windows `%APPDATA%\agent-keyring\config.json`
- `KS_` 로 시작하는 이름은 스킬 내부용이다. 환경 변수 · 동기화 대상이 아니고, 사용자 항목 이름으로 쓰지 않는다

## 업데이트
**자동 확인은 따로 실행하지 않는다.** 목록(아래 "목록" 절) 출력 끝에 알릴 것이 있을 때만 `[agent-keyring 알림]` 으로 시작하는 줄이 붙는다.
- 알림이 있으면 하던 작업을 마친 뒤 사용자에게 짧게 전한다. 없으면 아무것도 하지 않는다. 사용자 동의 없이 적용하지 않는다
- 알림 내용: 지난번 뒤 바뀐 버전의 변경 내역(한 번), 새 버전 · 그 변경 내역(확인한 주에 한 번), 예전 셸 로드 줄(일주일에 한 번)
- GitHub 확인은 일주일에 한 번만 한다. 목록은 그 결과를 기다리지 않고(확인용 프로세스를 띄우고 바로 끝남), 결과는 다음 목록 때 알린다.
  스케줄 등록 · 상주 프로그램은 없다. 기록: macOS `~/.cache/agent-keyring/`, Windows `%LOCALAPPDATA%\agent-keyring\` 의 `last-check` · `notified` · `latest-CHANGELOG.md`
- 셸 로드 줄 안내가 있으면 아래 "예전 셸 로드 줄 정리" 절을 따른다

"업데이트 확인해줘" · "스킬 업데이트해줘" 처럼 사용자가 요청할 때만 아래를 실행한다. 이때는 바로 GitHub 를 확인한다.
```bash
$D/update.sh --check                   # macOS: 비교만
$D/update.sh                           # macOS: 새 버전 적용
$PS $D/windows/update.ps1 -Check       # Windows: 비교만
$PS $D/windows/update.ps1              # Windows: 새 버전 적용
```
- 출력 첫 줄의 `status`: `up-to-date`(최신) · `update-available`(새 버전 있음) · `updated`(적용함) · `plugin`(플러그인 설치라 안내만) · `unknown`(확인 실패)
- `unknown` 이면 버전 확인 실패는 알리지 않고 하던 작업을 계속한다(아래 "이번에 적용된 변경 내역" 은 그래도 알린다)
- 변경 내역: 첫 줄 뒤에 스킬 폴더의 `CHANGELOG.md` 에서 해당 버전 절을 골라 보여 준다. 사용자에게 요약해 전한다
  - `== 이번에 적용된 변경 내역 (<이전> → <현재>) ==`: 지난번 확인 뒤 버전이 바뀌었다(플러그인 자동 업데이트 포함).
    하던 작업을 마친 뒤 바뀐 점을 짧게 알리고, `- 올릴 때:` 줄은 할 일로 따로 짚는다
  - `== 새 버전 변경 내역 (<현재> → <최신>) ==`: 새 버전 알림과 함께 무엇이 바뀌는지 요약해 보여 주고 적용할지 묻는다
  - `== 적용한 변경 내역 (<이전> → <최신>) ==`: 적용 직후. 바뀐 점과 `- 올릴 때:` 할 일을 알린다
  - 지난번에 본 버전은 macOS `~/.cache/agent-keyring/seen-version`, Windows `%LOCALAPPDATA%\agent-keyring\seen-version` 에 둔다
- 버전별 변경 내역 전체는 스킬 폴더의 `CHANGELOG.md`. 새 버전을 낼 때 이 파일 맨 위에 절을 더한다
- 수동 설치(`~/.claude/skills/agent-keyring` 등)는 GitHub 최신본으로 스킬 폴더를 바꾼다. 이전 버전은 스킬 폴더 밖
  (macOS `~/.cache/agent-keyring/backup/<버전>`, Windows `%LOCALAPPDATA%\agent-keyring\backup\<버전>`)에 둔다
- 플러그인 설치는 파일을 바꾸지 않고, `/plugin` 에서 agent-place 마켓플레이스를 갱신한 뒤 agent-keyring 를 업데이트하라고 안내한다
- 설정 파일과 저장된 항목은 바뀌지 않는다. 적용 뒤에는 새 셸부터 반영된다

## 예전 셸 로드 줄 정리 (2.1.x 이하에서 올렸을 때)
2.1.x 이하는 셸이 시작될 때 모든 항목을 환경 변수로 올리는 로드 코드를 `~/.zshrc` · PowerShell 프로필에 넣었다.
2.2.0 부터 그 코드는 아무것도 하지 않지만(빈 `load-env`), 남겨 두지 않고 지운다. 사용자의 셸 설정 파일이므로 묻지 않고 고치지 않는다.
- 목록의 알림 · 업데이트 확인 · 셋업 출력에 "예전 셸 연동 코드가 … 에 남아 있음" 이 나오면,
  하던 작업을 마친 뒤 그 파일 · 줄을 사용자에게 보여 주고 두 가지를 묻는다: 지울지, 지우기 전에 백업할지
- 답에 따라 정리 스크립트를 실행한다. 백업 여부를 주지 않으면 지우지 않고 종료 코드 2 로 끝난다
  ```bash
  $D/clean-shell.sh --check                     # macOS: 찾기만 (~/.zshrc)
  $D/clean-shell.sh --backup                    # macOS: ~/.zshrc.bak-agent-keyring 에 백업하고 지움
  $D/clean-shell.sh --no-backup                 # macOS: 백업 없이 지움
  $PS $D/windows/clean-shell.ps1 -Check         # Windows: 찾기만 (PowerShell 5.1 · 7 프로필)
  $PS $D/windows/clean-shell.ps1 -Backup        # Windows: <프로필>.bak-agent-keyring 에 백업하고 지움
  $PS $D/windows/clean-shell.ps1 -NoBackup      # Windows: 백업 없이 지움
  ```
- 출력 첫 줄: `shell=clean`(없음) · `shell=found`(있음) · `shell=cleaned`(지움) · `shell=manual`(직접 지워야 할 줄만 남음)
- 지우는 방식: 범위(시작 ~ 끝 표시)로 지우지 않는다. 예전 버전이 넣은 코드와 글자까지 같은 부분만 찾아 바꿔 치운다
  - 표시 줄(`# >>> agent-keyring >>>` · `# <<< agent-keyring <<<`, 예전 이름 `keychain-secrets`)은 그 줄만 지운다. 표시 사이의 다른 줄은 남는다
  - 로드 코드(macOS 한 줄 로더, Windows 다섯 줄 로더)는 그 코드만 지운다. macOS 는 같은 줄에 다른 코드가 있으면 그 코드는 남긴다
- 글자가 다른(고쳐 넣은) 로드 줄은 지우면 문법이 깨질 수 있어 건드리지 않고 `shell=manual` 로 위치만 알린다. 그 줄은 사용자가 직접 지우게 안내한다
- 지운 뒤에도 이미 열린 터미널에는 예전 환경 변수가 남아 있다. 터미널(과 그 안에서 시작한 Claude Code)을 다시 열어야 사라진다고 알린다

## 동기화
"동기화해줘" 요청에 실행한다. 셋업에서 고른 방식(비공개 git · 폴더 동기화)으로 다른 PC 와 항목을 맞춘다. timeout 을 넉넉히(180000) 준다.
```bash
$D/sync.sh                     # macOS
$PS $D/windows/sync.ps1        # Windows
```
- 동기화 위치에는 `secrets.json.age`(전체 항목을 승인된 PC 공개 키로만 암호화)와 `recipients.txt`(PC 별 공개 키 · 기기 이름 · OS · 추가 일시)만 둔다
- 병합: 마지막 동기화본(base) 기준. 한쪽만 바뀌면 그쪽을 따르고, 양쪽이 다르게 바뀌면 최근 수정 값을 쓴다(삭제보다 남은 값 우선). 항목 단위로 병합한다
- 동기화 파일은 쓸 때마다 `rev` · `id` 를 새로 받고 이전 `id` 를 `history` 에 남긴다. base 의 `id` 가 원격 파일과 이어지지 않으면(클라우드 미반영 · 동시 쓰기 · 충돌 사본) 안전 병합으로 처리한다
  - 안전 병합: 양쪽 항목을 모두 남기고, 같은 이름은 최근 수정 값, 삭제는 그 뒤에 수정되지 않은 항목에만 반영한다
  - 클라우드 충돌 사본(`secrets.json (1).age` 등)은 합친 뒤 지운다
- base 가 있는데 원격 파일이 없으면 멈춘다(받지 않은 파일을 "모든 항목 삭제"로 처리하지 않게). 처음부터 다시 올리려면 설정 폴더의 `sync-base.age` 를 지운 뒤 동기화한다. 사용자 확인 없이 지우지 않는다
- 새 PC 는 첫 동기화에서 공개 키와 기기 정보만 올리고 "승인 대기(이 PC)" 로 끝난다. 사용자에게 기존 PC 에서 승인해야 한다고 알린다
- 자동 동기화를 켰으면 저장 · 이름 변경 · 삭제 뒤 백그라운드로 실행되고, 결과는 설정 폴더의 `last-sync.log` 에 남는다
- 비공개 저장소 · 개인 폴더만 쓴다. 공개 저장소에 올리지 않는다 (암호문이어도 노출 범위를 넓히지 않음)
  - GitHub 저장소가 공개면 동기화가 "공개 저장소임" 으로 멈춘다(로그인 없이 GitHub API 로 확인). 사용자에게 비공개로 바꾸라고 알리고, 공개 상태로 올리는 우회는 하지 않는다
  - 이미 공개 상태로 올렸으면 기록 · 포크에 암호문이 남는다. 비공개로 바꾼 뒤 중요한 값(암호 · 토큰)을 바꾸라고 안내한다
  - 동기화 위치에 쓸 수 있는 사람은 동기화 파일을 바꿔치울 수 있다(항목 추가 · 웹사이트 변경 등). 쓰기 권한은 본인만 갖게 하라고 안내한다(README "동기화 위치 지키기")
- 출력의 "충돌", "받기 실패", "안전 병합", "충돌 사본", "실패:" 줄은 사용자에게 그대로 알린다
- git 방식은 macOS · Windows 가 같은 저장소를 쓰므로, 동기화 저장소(설정 폴더의 `sync-repo`)에 PC 의 전역 git 설정과 상관없이 아래를 고정한다
  - `core.autocrlf=false` · `core.eol=lf` · `core.safecrlf=false`: 줄바꿈 변환을 하지 않아 암호문 · 공개 키 파일이 바이트 그대로 오간다
  - `core.filemode=false` · `core.quotepath=false` · `core.precomposeunicode=true`: 실행 권한 비트 · 한글 파일 이름 차이를 무시한다
  - `commit.gpgsign=false`, 커밋 · 올리기에 `--no-verify`: 전역 서명 설정 · 훅(pre-commit 등)이 백그라운드 동기화를 막거나 창을 띄우지 않게 한다
- "GitHub 로그인 필요" 가 나오면 아래 "GitHub 로그인" 절을 따른다
- 출력에 "승인 대기:" 줄이 있으면 아래 "새 PC 승인" 절을 따른다

## 새 PC 승인
`recipients.txt` 에 올라온 공개 키는 바로 받는 사람이 되지 않는다. 승인된 PC 에서 승인해야 그 PC 도 동기화 파일을 읽는다.
승인은 그 PC 에 모든 비밀 값을 주는 일이라 **AI 가 스스로 하지 않는다.** 반드시 사용자에게 묻고, 사용자가 그 PC 를 알아보고 승인한다고 답한 뒤에만 실행한다.
- 동기화 출력의 `승인 대기: <기기 이름> · <OS> · 추가 <UTC 일시> · 키 <공개 키>` 줄을 그대로 보여 주고 묻는다
  - 사용자가 방금 셋업한 PC 인지(이름 · OS · 추가 일시가 맞는지) 확인하게 한다. 모르는 PC 면 승인하지 말고 지우라고(아래 승인 취소) 권한다
  - `(전에 승인을 취소한 키)` 가 붙어 있으면 그 사실도 함께 알린다
  - 기기 이름 · OS 는 그 PC 가 스스로 적은 값이라 꾸밀 수 있다. 추가 일시가 사용자가 셋업한 때와 맞는지도 보게 한다
- 사용자가 승인하면 그 PC 를 골라 동기화한다. 공개 키 전체, 공개 키 앞부분(`age1` 포함 10자 이상), 기기 이름(대소문자 무시) 중 하나로 고른다
  ```bash
  $D/sync.sh --approve <공개 키 앞부분 또는 기기 이름>          # macOS
  $PS $D/windows/sync.ps1 -Approve <공개 키 앞부분 또는 기기 이름>  # Windows
  ```
  - 맞는 PC 가 없거나 여럿이면 아무것도 쓰지 않고 "실패:" 로 멈추며, 승인 대기 · 승인된 PC 목록을 보여 준다. 공개 키 앞부분을 더 길게 주어 다시 실행한다
  - 승인한 뒤 새 PC 에서 다시 동기화하면 항목을 받는다고 알린다
- 승인 취소(잃어버린 PC · 쓰지 않는 PC · 모르는 키): 사용자 확인 뒤 `--remove`(Windows `-Remove`). 다음 암호화부터 빠지고 `recipients.txt` 에서도 지운다. 이 PC 자신은 뺄 수 없다
  - 취소해도 그 PC 가 이미 받은 값은 남는다. 잃어버린 PC 면 중요한 암호 · 토큰을 바꾸라고 안내한다
- 출력 끝의 `승인된 PC: …` 줄로 지금 받는 PC 를 알 수 있다
- 2.1.x 이하가 쓴 동기화 파일(승인 목록 없음)은 그때 받는 사람이던 PC 를 승인된 것으로 본다. 동기화하는 PC 는 모두 2.2.0 으로 올린다(2.1.x 는 승인 목록을 지우고 모든 키로 암호화함)

## GitHub 로그인 (git 동기화 인증 방식 gh)
셋업 창의 로그인 버튼 · 저장이 실행한다. "GitHub 로그인해줘", 동기화가 "GitHub 로그인 필요" 로 멈췄을 때도 실행한다. timeout 을 넉넉히(400000) 준다.
```bash
$D/gh-login.sh --check                          # macOS: 확인만
$D/gh-login.sh                                  # macOS: 로그인돼 있지 않으면 터미널 창에서 로그인
$D/gh-login.sh --relogin                        # macOS: 다른 계정으로 새로 로그인
$PS $D/windows/gh-login.ps1 -Check              # Windows: 확인만
$PS $D/windows/gh-login.ps1                     # Windows: 로그인돼 있지 않으면 PowerShell 창에서 로그인
$PS $D/windows/gh-login.ps1 -Relogin            # Windows: 다른 계정으로 새로 로그인
```
- 이 PC 에 로그인된 gh 계정은 쓰지도 바꾸지도 않는다. agent-keyring 전용 gh 설정 폴더(설정 폴더의 `gh-login`)에서 로그인하고,
  받은 토큰을 `keyring/KS_GH_TOKEN`(사용자 이름 = GitHub 계정, 웹사이트 = `https://<호스트>`)으로 옮긴 뒤 그 폴더를 지운다. 스킬은 토큰을 출력하지 않는다
- gh(GitHub CLI)는 로그인할 때만 쓴다. 없으면 설치한다: macOS `brew install gh`, Windows `winget install GitHub.cli`
- 로그인돼 있지 않으면 새 터미널(PowerShell) 창에서 `gh auth login --web` 을 실행하고 로그인될 때까지(기본 5분) 기다린다.
  실행 전에 사용자에게 "새 창에서 Enter 로 브라우저를 열고, 창에 나온 일회용 코드를 입력해 승인" 하라고 알린다. 로그인하면 창은 닫힌다
- 출력 마지막 줄: `gh=ok user=<계정>` · `gh=login-needed`(확인만에서 로그인 안 됨) · `gh=missing`(gh 없음 · 설치 실패) · `gh=timeout` · `gh=failed`(창을 열지 못함, 출력의 명령을 사용자가 직접 실행)
- 동기화 때 git 이 요청하면 `git-cred.sh` · `git-cred.ps1` 이 `keyring/KS_GH_TOKEN` 을 꺼내 준다. 동기화에는 gh 가 필요 없다
- 로그인 토큰은 계정의 모든 저장소에 접근할 수 있다(`repo` 권한). 동기화 저장소 하나로 좁히려면 셋업에서 "토큰 입력" 을 고르고 그 저장소만 허용한 fine-grained 토큰을 넣게 안내한다
- 동기화 · 자동 동기화는 로그인 창을 띄우지 않는다. 로그인하지 않았거나 저장소 호스트가 다르면 "GitHub 로그인 필요" 로 멈춘다

## 목록
이름 · 사용자 이름 · 웹사이트 · 메모를 탭으로 구분해 보여 준다. 암호는 읽지 않는다.
```bash
osascript -l JavaScript $D/kc.js list        # macOS
$PS $D/windows/kc.ps1 list                   # Windows
```
- 끝에 `[agent-keyring 알림]` 줄이 붙으면 위 "업데이트" 절을 따른다(macOS 는 표준 오류로 나옴). 항목 줄이 아니다

## 메모
메모는 그 항목을 어떻게 써야 하는지 적는 칸이다. 저장할 때 채우고, 쓸 때 읽는다.

**쓸 때**
- 항목 · 칸 고르기는 AI 가 한다. 작업에 인증이 필요하면 사용자에게 어느 항목을 쓸지 묻지 않고, 목록의 이름 · 웹사이트 · 메모를 보고 골라 바로 쓴다
- 후보가 여럿이면 메모로 가르고, 그래도 가를 수 없을 때만 묻는다
- 쓰기 전에 그 항목의 메모(목록, 또는 macOS `osascript -l JavaScript $D/kc.js get NAME memo` · Windows `$PS $D/windows/kc.ps1 get NAME memo`)를 읽고 따른다
  - 인증 방식(Basic · Bearer · 헤더 이름 등), 대상 환경(dev · qa · prod), 허용 작업(읽기 전용 · 조회만 등), 만료일
- 메모의 제약과 요청이 어긋나면 실행하지 않고 그 내용을 알린다 (예: 메모 "읽기 전용" 인데 UPDATE 요청, 만료일 지남)
- 메모에 적힌 제약을 이유로 멈췄으면 그 문장을 인용해 보고한다

**저장할 때**
- 요청 · 대화에서 알 수 있는 내용으로 메모 제안값을 만든다. 형식: `<용도>. 인증: <방식>. 범위: <권한>. 주의: <제약>. 만료: <YYYY-MM-DD>`
  - 예: `Jira Cloud API. 인증: Basic, 사용자 이름은 Atlassian 이메일. 범위: 이슈 읽기/쓰기. 만료: 2027-11-26`
  - 예: `회원 DB dev (MySQL). 인증: 사용자/암호. 주의: 읽기 전용, SELECT 만`
- 모르는 항목은 빼고, 추측한 값은 넣지 않는다. Windows 는 메모 256자 제한

## 저장
- 비밀 값은 대화로 받지 않는다. 사용자가 값을 붙여 넣으려 하면 막는다
- 입력창(제목 · 사용자 이름 · 암호 · 웹사이트 · 메모)을 띄워 받는다. 요청에서 알 수 있는 제목 · 사용자 이름 · 웹사이트 · 메모를 제안값으로 넣고,
  모르면 빈 문자열로 둔다. 같은 이름이 있으면 빈 제안값을 기존 값으로 채운다. 사용자가 창에서 고칠 수 있다.
  사용자가 입력할 때까지 기다리므로 timeout 을 넉넉히(300000) 준다
  ```bash
  $D/save.sh keyring/JIRA user@example.com https://example.atlassian.net "Jira Cloud API. 인증: Basic. 범위: ..."           # macOS
  $PS $D/windows/save.ps1 keyring/JIRA user@example.com https://example.atlassian.net "Jira Cloud API. 인증: Basic. 범위: ..."  # Windows
  ```
- 출력은 저장한 칸 값과 암호 길이. 취소하면 종료 코드 1. 사용자 이름을 바꿔 저장해도 이름당 항목은 하나만 남는다
- 저장소는 암호에 어떤 문자든 담는다. macOS 는 사용자 이름 · 웹사이트 · 메모에 `"` · `\` 가 들어가면 저장하지 않는다
- 입력창의 암호 칸은 한 줄 입력칸이라, 여러 줄 값(개인 키 · 인증서 등)을 붙여 넣으면 OS 에 따라 줄바꿈이 사라지거나 첫 줄만 들어갈 수 있다.
  여러 줄 값이면 base64 한 줄로 바꿔 저장하게 안내하고 메모에 `base64` 를 적는다. 쓸 때는 명령 안에서 디코드한다(예: `printf %s "$KEY_PW" | base64 -d | ssh-add -`).
  저장 출력의 암호 길이가 원래 값 길이와 다르면 사용자에게 알린다
- 메모 256자, 웹사이트 256바이트를 넘으면 두 OS 모두 저장하지 않는다. 빈 사용자 이름 · 암호도 저장하지 않는다
- 입력창을 쓸 수 없을 때(SSH 등, macOS)는 터미널에서 직접 실행할 명령을 준다. `-w` 를 마지막에 두면 값을 보이지 않게 두 번 입력받는다
  ```bash
  security add-generic-password -U -a <사용자 이름> -s keyring/NAME -l keyring/NAME -G <웹사이트> -j "<메모>" -w
  ```
- 암호 앱 · 키체인 접근 앱 · 자격 증명 관리자의 새 항목 창은 명령으로 값을 채워 열 수 없다. 앱에서 직접 만들려면 위 표대로 넣게 안내한다.
  macOS 키체인 접근 앱에서 만든 항목은 처음 읽을 때 허용 창이 한 번 뜨며 "항상 허용"을 누르게 한다

## 사용
비밀 값은 셸 환경 변수에 미리 있지 않다. 값이 필요한 명령을 실행할 때마다, **그 명령에 필요한 항목 · 칸만** 그 명령 하나에 넣는다.
이 스킬의 목적은 AI 가 사용자 개입 없이 아이디 · 암호를 골라 쓰는 것이다. 항목 · 칸은 AI 가 목록 · 메모를 보고 고르며, 사용자에게 값을 묻거나 고르게 하지 않는다.
명령이 끝나면 변수는 사라진다. 다음 명령에서 또 필요하면 다시 넣는다.

**순서**
1. 목록(이름 · 사용자 이름 · 웹사이트 · 메모)을 보고 쓸 항목을 고른다. 메모의 제약을 먼저 확인한다(아래 메모 절)
2. 그 명령에 필요한 칸만 고른다. 지정 형식 `NAME[:칸+칸]`, 여러 항목은 쉼표로 잇는다
   | 지정 | 넣는 변수 | 쓰는 경우 |
   |---|---|---|
   | `JIRA` | `JIRA_USER` · `JIRA_PW` · `JIRA_URL` (기본) | 사용자 이름 + 암호 + 주소가 모두 필요한 Basic 인증 등 |
   | `GITHUB:PW` | `GITHUB_PW` 만 | 토큰만 쓰는 Bearer 인증. 주소를 명령에 직접 쓸 때 |
   | `DB:USER+PW` | `DB_USER` · `DB_PW` | 주소가 필요 없을 때 |
   | `JIRA,GITHUB:PW` | 두 항목 | 한 명령에 둘 다 필요할 때 |
   - 칸: `USER` · `PW` · `URL` · `MEMO`. 기본값에 `MEMO` 는 없다(명령에 필요 없음). `PW` 를 고르지 않으면 암호는 저장소에서 읽지도 않는다
   - 필요 없는 항목 · 칸은 넣지 않는다. 전체 항목을 넣는 방법은 없다
3. 아래 OS · 도구별 형식으로 명령 하나를 실행한다. 없는 항목 · 규칙에 맞지 않는 이름 · 모르는 칸이면 명령을 실행하지 않고 종료 코드 44 로 끝난다.
   그때는 목록으로 확인하고 저장 방법을 안내한 뒤 멈춘다

**OS · 도구별 형식**
- macOS (Bash 도구): `with-keyring.sh` 로 감싼다. 바깥 셸이 먼저 풀지 않게 `sh -c '...'` 를 작은따옴표로 감싼다
  ```bash
  $D/with-keyring.sh JIRA sh -c 'curl -s -u "$JIRA_USER:$JIRA_PW" "$JIRA_URL/rest/api/3/myself"'
  $D/with-keyring.sh GITHUB:PW sh -c 'curl -s -H "Authorization: Bearer $GITHUB_PW" https://api.github.com/user'
  ```
- Windows Git Bash (Bash 도구): 서브셸 `( ... )` 안에서 export 줄을 eval 로만 받고 같은 서브셸에서 명령을 실행한다. 출력을 화면 · 파일로 보내지 않는다.
  서브셸이 끝나면 변수가 사라진다. `&&` 로 이어 항목이 없으면 명령이 실행되지 않게 한다
  (Windows PowerShell 5.1 은 외부 명령 인자의 큰따옴표를 깨뜨려 with-keyring.ps1 에 `sh -c '..."..."'` 를 넘기지 않는다)
  ```bash
  ( e=$($PS $D/windows/export-env.ps1 JIRA) && eval "$e" && unset e && curl -s -u "$JIRA_USER:$JIRA_PW" "$JIRA_URL/rest/api/3/myself" )
  ```
- Windows PowerShell 도구: `kc.ps1` 을 불러와 `Invoke-WithKeyring` 의 스크립트 블록 안에서만 쓴다. 블록이 끝나면(오류여도) 변수를 원래대로 되돌린다.
  실행 정책으로 막히면 `Set-ExecutionPolicy -Scope Process Bypass -Force` 를 앞에 둔다(이 프로세스에만 적용)
  ```powershell
  . "$D\windows\kc.ps1"
  Invoke-WithKeyring JIRA {
      $auth = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("$($env:JIRA_USER):$($env:JIRA_PW)"))
      Invoke-RestMethod "$env:JIRA_URL/rest/api/3/myself" -Headers @{ Authorization = "Basic $auth" }
  }
  ```
- Windows cmd · PowerShell 7 등 그 밖의 셸: `$PS $D/windows/with-keyring.ps1 JIRA <명령> [인자...]`

**어디에 넣나 (터미널 · 브라우저 · 앱)**
원칙: AI 는 어디에 어떤 항목을 넣을지만 정하고, 값을 실제로 입력하는 것은 위 형식으로 감싼 자동화 프로그램(명령 · 스크립트) 하나다.
자동화 프로그램은 이미 있는 도구를 호출해도 되고, 그 작업에 맞게 AI 가 새로 만들어도 된다. 어느 쪽이든 값은 환경 변수(`$<NAME>_PW` 등)로만 받는다.
AI 가 값을 도구 호출 인자 · 타이핑할 글자로 직접 적지는 않는다(대화에 남음). MCP 브라우저 도구 · 화면 조작 도구도 입력칸을 찾고 클릭하는 데까지만 쓰고, 값 입력은 자동화 프로그램에 맡긴다.
- 터미널: DB 클라이언트 · curl · git 등. 도구가 지원하면 암호를 명령 인자 대신 환경 변수 · 표준 입력으로 넘긴다(인자는 프로세스 목록에 보일 수 있음)
  ```bash
  $D/with-keyring.sh DEV_DB:USER+PW sh -c 'MYSQL_PWD="$DEV_DB_PW" mysql -h db.dev.example.com -u "$DEV_DB_USER" -e "SELECT 1"'
  $D/with-keyring.sh DEV_PG:USER+PW sh -c 'PGPASSWORD="$DEV_PG_PW" psql -h pg.dev.example.com -U "$DEV_PG_USER" -c "select 1"'
  ```
- 브라우저: 브라우저 자동화 도구(ego-browser · Playwright · CDP 등)의 입력 명령이나, AI 가 만든 자동화 스크립트를 위 형식으로 감싸 아이디 · 암호 칸을 채운다
  - MCP 브라우저 도구로 작업 중이면 그 도구로 로그인 페이지까지 가고 입력칸에 포커스를 둔 뒤, 값 입력은 자동화 프로그램(포커스된 칸에 키 입력을 보내는 스크립트 등)이 한다
- 앱: 앱의 로그인 명령이나, AI 가 만든 자동화 스크립트(AppleScript · System Events, PowerShell UI Automation · SendKeys 등)를 위 형식으로 감싸 넣는다
  - 화면 조작 도구로 작업 중이면 그 도구로 입력칸을 클릭해 두고, 값 입력은 자동화 스크립트가 한다
- 브라우저 · 앱 공통으로 지킬 것
  - 입력 직전에 대상이 맞는지 프로그램이 확인한다: 브라우저는 지금 페이지의 호스트가 그 항목의 웹사이트(`<NAME>_URL`) 호스트와 같은지,
    키 입력 방식은 맨 앞 창(프로세스 · 창 제목)이 의도한 앱 · 사이트인지. 다르면 입력하지 않고 멈춘다(피싱 · 다른 창에 암호가 들어가는 것 방지)
  - 자동화 스크립트 파일에는 값을 적지 않고 환경 변수 이름만 적는다. 스크립트는 값을 출력 · 기록하지 않고 결과(성공 · 실패)만 낸다
  - 입력 뒤에는 로그인이 됐는지만 확인한다. 암호 칸의 값을 읽어 오지 않고, 암호가 가려지지 않은 화면을 캡처하지 않는다

**지킬 것**
- 값은 그 항목의 웹사이트(`<NAME>_URL`) 호스트로만 보낸다. 웹사이트가 비어 있으면 메모 · 요청에서 용도가 분명할 때만 쓴다
- 변수를 echo · 출력하지 않는다. 명령 안에서 참조만 한다. `env` · `set` · `printenv` 처럼 환경 변수를 통째로 출력하는 명령을 같은 범위에서 실행하지 않는다
- 셸 설정 파일 · 스크립트 파일에 export 줄이나 값을 쓰지 않는다

## 이름 변경
나머지 칸은 그대로 두고 이름만 바꾼다. 새 이름이 있으면 멈추고, 새 항목 저장을 확인한 뒤에만 기존 항목을 지운다.
사용자가 새 이름을 정하지 않았으면 대화로 묻는다. 끝나면 그 이름을 쓰던 곳(메모리 · 다른 스킬의 명령)도 고친다.
```bash
$D/rename.sh JIRA JIRA_CLOUD                    # macOS
$PS $D/windows/kc.ps1 rename JIRA JIRA_CLOUD    # Windows
```
다른 칸(사용자 이름 · 웹사이트 · 메모)을 고칠 때는 저장 입력창을 같은 제목으로 띄운다.

## 삭제
삭제할 항목의 목록 줄을 보여 주고 확인을 받은 뒤 실행한다.
```bash
$D/delete.sh NAME                               # macOS
$PS $D/windows/kc.ps1 delete NAME               # Windows
```
자동 동기화를 켰으면 삭제도 다른 PC 에 전파된다.
