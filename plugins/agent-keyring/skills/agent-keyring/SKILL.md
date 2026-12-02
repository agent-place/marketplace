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

이 문서는 Claude Code · Codex · Antigravity · Gemini CLI 등 셸 명령을 실행할 수 있는 에이전트가 함께 쓴다.
스크립트는 이 스킬 폴더(이 SKILL.md 가 있는 폴더. Claude Code 는 스킬을 불러올 때 Base directory 로 알려 줌)의 `scripts/` 에 있다 (아래 `$D`).
macOS 는 `scripts/`, Windows 는 `scripts/windows/` 를 쓴다. 설치 방식(플러그인 · 스킬 설치 · 수동 복사)과 버전마다 경로가 다르므로 고정 경로를 쓰지 않는다.
OS 는 POSIX 셸(bash · zsh)에서 `uname` 으로 가른다(`Darwin` = macOS, `MINGW*` · `MSYS*` = Windows Git Bash).
명령을 PowerShell 로만 실행할 수 있으면(Windows 에 Git for Windows 가 없을 때 등) Windows 로 보고 `scripts/windows/` 를 쓴다.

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
- 셸 시작 때 등록하지 않는다. 2.1.x 이하가 `~/.zshrc` · PowerShell 프로필에 넣은 로드 줄은 2.2.0 에서 아무것도 하지 않는다. 지우는 방법은 `references/maintenance.md` 의 "예전 셸 로드 줄 정리"

값(암호)은 출력 · 파일 저장 · 로그 · 대화에 남기지 않는다. 확인이 필요하면 길이나 종료 코드만 본다.

## 그 밖의 작업 (필요할 때 읽는 문서)
아래 요청 · 상황이면 스킬 폴더의 해당 문서를 먼저 읽고 따른다.

| 요청 · 상황 | 문서 |
|---|---|
| "셋업해줘", "동기화 설정", "GitHub 로그인해줘", 동기화가 "GitHub 로그인 필요" 로 멈춤 | `references/setup.md` |
| "동기화해줘", 새 PC 승인 · 승인 취소, 동기화 출력에 "승인 대기:" | `references/sync.md` |
| "업데이트 확인해줘" · "스킬 업데이트해줘", 셸 로드 줄 정리, 예전 이름 · 접두어(`aisecrets/` · `env/`) 항목 옮기기 | `references/maintenance.md` |

- 목록 출력 끝에 `[agent-keyring 알림]` 으로 시작하는 줄이 있으면 하던 작업을 마친 뒤 사용자에게 짧게 전한다. 업데이트는 사용자 동의 없이 적용하지 않는다(`references/maintenance.md`)
- 동기화 · 셋업 · 승인 출력의 "충돌", "받기 실패", "안전 병합", "실패:", "예전 형식(X25519)" 줄은 사용자에게 그대로 알린다. 새 PC 승인 · 원격 데이터 삭제는 AI 가 스스로 하지 않는다
- 설정 파일(비밀 없음): macOS `~/.config/agent-keyring/config.json`, Windows `%APPDATA%\agent-keyring\config.json`. `KS_` 로 시작하는 이름은 스킬 내부용(동기화 · 명령 주입 대상 아님)이다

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
