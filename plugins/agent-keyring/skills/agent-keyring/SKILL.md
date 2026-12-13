---
name: agent-keyring
description: 에이전트 키링. 로그인 자동화(터미널 DB 접속 · API 호출 · git, 브라우저 아이디 · 암호 칸, 앱 로그인)에서 그 도구 · 에이전트의 기본 인증(브라우저 암호 관리자 자동 채우기 · 로그인된 세션 · SSO · gh auth · git 자격 증명 · SSH 키 등)이 없거나 실패했을 때, 또는 사용자가 키링을 쓰라고 할 때 아이디 · 암호 · 토큰을 대화에 드러내지 않고 꺼내 쓴다. 또 그 값을 OS 저장소(macOS 키체인 · Windows 자격 증명 관리자 · 리눅스 Secret Service)에 저장 · 조회 · 이름 변경 · 삭제하고 Bitwarden 과 동기화(선택, PC · 폰 간 전달)하고, .env · .netrc 등 평문 파일의 비밀 값을 저장소로 옮길 때. "에이전트 키링", "키링", "키링에 저장해줘", "토큰 저장해줘", "키링 목록", "비밀 값 지워줘", ".env 비밀 값 옮겨줘", 다른 인증 방법으로 로그인이 안 되는 Jira · GitHub · DB · 사내 시스템 작업 포함
---

# agent-keyring (에이전트 키링)

사용자는 이 스킬을 **에이전트 키링** 이라고 부른다(줄여서 "키링"). "에이전트 키링에 저장해줘", "키링 목록", "키링 동기화" 처럼 말하면 이 스킬의 해당 절(저장 · 목록 · 동기화 등)을 따른다. 사용자에게 안내할 때도 이 이름을 쓴다.

이 스킬의 중심은 AI 가 로그인 자동화(터미널 · 브라우저 · 앱)에서 아이디 · 암호를 안전하게 꺼내 쓰는 것이다.
안전하다는 것은 값이 저장소에서 입력할 곳(명령 · 입력칸)으로 바로 가고, AI 의 대화 · 도구 인자 · 출력 · 로그에는 남지 않는다는 뜻이다.

## 우선순위 (다른 인증 방법 먼저)
키링은 대체 수단이다. 작업하는 도구 · 에이전트가 기본으로 쓰는 인증 방법이 있으면 그것을 먼저 쓴다.
- 브라우저: 그 브라우저에 설치된 암호 관리자의 자동 채우기(Bitwarden 확장 · 브라우저 내장 암호 관리자), 이미 로그인된 세션 · 쿠키, SSO, 패스키
  - Bitwarden 을 연결했으면 키링 항목은 금고의 `keyring` 폴더에도 있으므로, 브라우저의 Bitwarden 확장 자동 채우기가 곧 키링 값을 채우는 길이다. 값이 AI 를 거치지 않는다
  - 자동화용 브라우저는 평소 쓰는 브라우저와 데이터 폴더가 따로이고 동기화되지 않을 수 있다. 그 브라우저 프로필에 Bitwarden 확장을 설치 · 로그인해 두어야 위 방법이 통한다
- 터미널: `gh auth`, git 자격 증명 도우미, SSH 키 · ssh-agent, CLI 자체 로그인(`aws sso login` · `gcloud auth` 등), 프로젝트에 이미 있는 인증 설정

키링은 다음 경우에만 쓴다.
- 위 방법이 없거나, 써 봤는데 로그인되지 않았을 때(자동 채우기가 비어 있음, 로그인 화면에 머묾, 401, "인증 실패")
- 사용자가 키링을 쓰라고 했을 때 (예: "키링으로 로그인해")
- 쓰려는 항목의 메모에 `우선 사용` 이 있을 때. 그 항목의 웹사이트 · 용도에는 키링을 먼저 쓴다

다른 방법을 쓸지 사용자에게 묻지 않는다. 먼저 시도하고, 안 되면 키링으로 넘어가며 한 줄로 알린다
(예: "Bitwarden 확장 자동 채우기가 비어 있어 키링 항목 JIRA 를 씀"). 키링에도 맞는 항목이 없으면 아래 "필요할 때 저장" 을 따른다.

비밀 값은 OS 저장소에 저장한다. macOS 는 로그인 키체인의 일반 암호 항목, Windows 는 자격 증명 관리자의 일반 자격 증명이다.
Bitwarden 을 연결하면 같은 항목이 Bitwarden 금고의 `keyring` 폴더에도 암호화된 채로 동기화된다(`references/sync.md`).
셸 설정 · 파일에 값을 적지 않는다. 셸 시작 때 환경 변수로 올리지도 않는다(2.2.0~).
비밀 값이 필요한 명령을 실행할 때만, 그 작업에 필요한 항목만 저장소에서 읽어 그 명령 하나에 환경 변수로 넣는다(아래 사용 절). 명령이 끝나면 사라진다.

이 문서는 Claude Code · Codex · Antigravity · Gemini CLI 등 셸 명령을 실행할 수 있는 에이전트가 함께 쓴다.
스크립트는 이 스킬 폴더(이 SKILL.md 가 있는 폴더, Claude Code 의 Base directory)의 `scripts/` 에 있다 (아래 `$D`).
설치 방식 · 버전마다 경로가 다르므로 고정 경로를 쓰지 않는다. OS 는 POSIX 셸에서 `uname` 으로 가른다.
- `Darwin`: macOS, `scripts/`
- `MINGW*` · `MSYS*`: Windows Git Bash, `scripts/windows/`. PowerShell 로만 실행할 수 있어도 Windows 로 본다
- `Linux`(Termux 포함): `node $D/linux/keyring.js <명령>`. 명령 · 출력은 macOS 와 같다. 먼저 `references/linux.md` 를 읽는다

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
- 셸 시작 때 등록하지 않는다. 2.1.x 이하가 `~/.zshrc` · PowerShell 프로필에 넣은 로드 줄은 아무것도 하지 않는다(정리: `references/maintenance.md`)

값(암호)은 출력 · 파일 저장 · 로그 · 대화에 남기지 않는다. 확인이 필요하면 길이나 종료 코드만 본다.

## 그 밖의 작업 (필요할 때 읽는 문서)
아래 요청 · 상황이면 스킬 폴더의 해당 문서를 먼저 읽고 따른다.

| 요청 · 상황 | 문서 |
|---|---|
| "셋업해줘", "Bitwarden 연결해줘", "동기화 설정", "동기화할 폴더 바꿔줘", 동기화가 "잠금 해제가 필요합니다" · "로그인에 실패했습니다" 로 멈춤 | `references/setup.md` |
| "동기화해줘", "Bitwarden 연결 해지해줘", 동기화 · 자동 동기화 · 자동 받기 출력, 목록 알림 "Bitwarden 과 동기화하지 못했습니다", 2.x(age · git) 동기화에서 옮기기 | `references/sync.md` |
| "업데이트 확인해줘" · "스킬 업데이트해줘", 셸 로드 줄 정리, 예전 이름 · 접두어(`aisecrets/` · `env/`) 항목 옮기기 | `references/maintenance.md` |
| ".env 비밀 값 옮겨줘", "평문 비밀 정리해줘", 작업 중 `.env` · `.netrc` · `.pgpass` · `~/.aws/credentials` · `~/.git-credentials` 에 비밀 값이 평문으로 있는 것을 봄 | `references/import.md` |

- 목록 출력 끝에 `[agent-keyring 알림]` 으로 시작하는 줄이 있으면 하던 작업을 마친 뒤 사용자에게 짧게 전한다. 새 버전 알림이면 설치 방법 대신 "지금 이 세션에서 업데이트할까요?" 라고 묻고, 동의하면 적용 명령을 실행한다. 업데이트는 사용자 동의 없이 적용하지 않는다(`references/maintenance.md`)
- Bitwarden 연결은 선택이다. 연결하지 않으면 OS 저장소만 쓰고, 아래 모든 절이 그대로 동작한다
- 동기화 출력의 "충돌:", "되돌렸습니다", "다시 올렸습니다", "다시 받았습니다", "실패:" 줄은 사용자에게 그대로 알린다. 연결 해지 · Bitwarden 항목 정리는 AI 가 스스로 하지 않는다
- 설정 파일(비밀 없음): macOS · 리눅스 `~/.config/agent-keyring/config.json`, Windows `%APPDATA%\agent-keyring\config.json`. `KS_` 로 시작하는 이름은 스킬 내부용(목록 · 동기화 · 명령 주입 대상 아님)이다

## 목록
이름 · 사용자 이름 · 웹사이트 · 메모를 탭으로 구분해 보여 준다. 암호는 읽지 않는다.
```bash
osascript -l JavaScript $D/kc.js list        # macOS
$PS $D/windows/kc.ps1 list                   # Windows
# 찾기: 작업 주소 + 용도 단어(한 번만 부른다)
osascript -l JavaScript $D/kc.js list --site https://jira.example.com/rest/api --query "지라 jira 토큰" --any   # macOS
$PS $D/windows/kc.ps1 list -Site https://jira.example.com/rest/api -Query "지라 jira 토큰" -Any                # Windows
node $D/linux/keyring.js list --site https://jira.example.com/rest/api --query "지라 jira 토큰" --any          # 리눅스
```
- 항목을 고를 때는 거른 목록부터 본다(작업과 무관한 항목 정보를 대화에 들이지 않기 위해). 주소도 용도도 모를 때만 전체 목록을 본다
- **목록은 한 번만 부른다.** `--site`(Windows `-Site`)에는 작업 대상 주소를 그대로 준다(API URL, git remote, DB 접속 주소, 로그인 페이지).
  `--query`(`-Query`)에는 요청의 서비스 이름 · 용도 단어를 준다. `--any`(`-Any`)를 붙인다. 주소만 알면 `--site` 만, 주소를 모르면 `--query` 만 준다
  - `--query` 는 영문을 단어 단위로, 한글을 두 글자씩 비교한다. 영문 세 글자 이상은 앞부분만 맞아도 된다(`jenk` → `jenkins`).
    한글 음차와 영문 이름은 서로 맞지 않으므로("지라"와 `JIRA`) 서비스 이름은 한글과 영문을 함께 넣는다
  - 이름 · 메모의 글자로 정확히 거를 때는 `--match`(`-Match`)를 쓴다. `--any` 없이 주면 주소와 함께 맞아야 한다
- **출력 순서와 묶음**: 주소가 맞는 항목이 먼저, 가까운 순서로 나온다(최대 10개, `--top N`).
  - 주소가 맞는다는 것은 호스트가 같거나 하위 · 상위 도메인이라는 뜻이다. 그 안에서 호스트 일치 → 포트 일치 → 경로 일치 → 용도 단어가 많이 맞는 순이다.
    첫 줄이 가장 가깝다. 같은 호스트에 항목이 여럿이면 메모로 용도를 확인한다
  - `== 주소가 다른 후보 ==` 줄 아래 항목은 **호스트가 작업 주소와 다르다**(용도 단어 · `--match` 로만 찾음).
    이 항목의 값을 작업 주소로 보내지 않는다. 사용자에게 "작업 주소 X 에 저장된 항목이 없고, 다른 주소 Y 의 NAME 이 있음. 이것을 쓸지" 확인받은 뒤에만 쓴다.
    비슷한 이름의 다른 도메인(피싱 · 다른 회사)에 비밀 값이 넘어가는 것을 막기 위해서다
- 주소가 맞는 항목(`--site` 가 없으면 거른 항목)이 없으면 종료 코드 1. 이때도 주소가 다른 후보는 출력한다.
  로그인 등 작업에 그 항목이 필요하면 다시 목록을 부르지 말고 "필요할 때 저장" 으로 간다(다른 후보가 있으면 먼저 위 확인)
- 찾는 항목이 이 PC 에 있으면 자동 받기를 기다리지 않는다(뒤에서 받고 `뒤에서 받고 있습니다` 줄만 붙음). 없을 때만 받기를 기다린 뒤 한 번 더 찾는다
- 끝에 `[agent-keyring 알림]` 줄이 붙으면 위 "그 밖의 작업" 절을 따른다(macOS 는 표준 오류로 나옴). 항목 줄이 아니다
- 메모의 `만료: YYYY-MM-DD` 가 지났거나 7일 안이면 `[agent-keyring 알림] 만료 지남: NAME` · `만료 임박: NAME` 줄이 붙는다.
  하던 작업을 마친 뒤 알린다. 만료가 지난 항목을 쓰려는 작업이면 쓰기 전에 알리고, 새 값은 같은 제목으로 입력창을 띄워 받는다

## 메모
메모는 그 항목을 어떻게 써야 하는지 적는 칸이다. 저장할 때 채우고, 쓸 때 읽는다.

**쓸 때**
- 항목 · 칸 고르기는 AI 가 한다. 키링을 쓰기로 했으면(위 우선순위 절) 사용자에게 어느 항목을 쓸지 묻지 않고, 목록의 이름 · 웹사이트 · 메모를 보고 골라 바로 쓴다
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
- 사용자가 그 사이트에는 키링을 먼저 쓰라고 하면 메모 끝에 `우선 사용` 을 넣는다

## 필요할 때 저장 (작업 중 항목이 없을 때)
사용자가 미리 "키링에 저장해줘" 라고 하지 않아도 된다. 작업에 인증이 필요한데 다른 방법(우선순위 절)이 안 되고 키링에도 맞는 항목이 없으면, 멈추고 안내하는 대신 저장 입력창을 바로 띄운다.
- 먼저 한 줄로 알린다 (예: "ex.atlassian.net 로그인 정보가 없어 저장 창을 띄움. 저장하면 이어서 진행함")
- 제안값은 작업 맥락에서 채운다
  - 제목: 서비스 이름 (`keyring/JIRA`, `keyring/DEV_MEMBER_DB`)
  - 웹사이트: 지금 페이지 · API 의 `scheme://host` (경로 · 쿼리 제외). DB 는 `mysql://host:port/db` 처럼, git 은 원격 주소의 `https://host`
  - 사용자 이름: 화면 · 설정 파일 · 명령에 보이는 로그인 ID. 모르면 비운다
  - 메모: 메모 절 형식의 초안 (용도 · 인증 방식 · 대상 환경)
- **찾기와 저장 창을 명령 하나로 한다.** 작업에 항목이 필요하면 처음부터 목록과 저장을 묶어 부른다. 있으면 목록만 나오고, 없으면 바로 창이 뜬다
  ```bash
  # Windows: 같은 PowerShell 프로세스에서 창을 띄움(-Save 제목, -SaveUser · -SaveSite · -SaveMemo 는 제안값)
  $PS $D/windows/kc.ps1 list -Site https://jira.example.com -Query "지라 jira" -Any -Save keyring/JIRA -SaveUser "" -SaveSite https://jira.example.com -SaveMemo "Jira Cloud API. 인증: Basic"
  # macOS · 리눅스: 한 번의 Bash 호출로 이어 실행 (종료 코드 1 = 없음일 때만 저장 창)
  osascript -l JavaScript $D/kc.js list --site https://jira.example.com --query "지라 jira" --any || $D/save.sh keyring/JIRA "" https://jira.example.com "Jira Cloud API. 인증: Basic"
  node $D/linux/keyring.js list --site https://jira.example.com --query "지라 jira" --any || node $D/linux/keyring.js save keyring/JIRA "" https://jira.example.com "Jira Cloud API. 인증: Basic"
  ```
  - 출력에 `== 찾는 항목이 없어 저장 창을 띄움 ==`(Windows) 또는 저장 결과(`제목:` 줄)가 있으면 창을 띄운 것이다. 사용자가 입력할 때까지 기다리므로 timeout 300000
  - 목록 줄이 나오면(종료 코드 0) 창 없이 첫 줄 항목을 쓴다
  - 주소가 맞는 항목이 없으면 `== 주소가 다른 후보 ==` 아래 후보가 출력되더라도 저장 창이 뜬다. 사용자가 창을 취소하면,
    후보가 있었을 때만 "다른 주소 Y 의 NAME 을 쓸지" 묻는다. 동의 없이 후보의 값을 작업 주소로 보내지 않는다
- 저장되면(종료 코드 0) 하던 작업을 이어서 한다. 취소하면(종료 코드 1) 그 작업을 멈추고 알린다. 같은 작업에서 창을 다시 띄우지 않는다

키링 값으로 했는데 로그인되지 않으면(401, 로그인 화면에 머묾, "아이디 또는 암호가 틀림") 값이 바뀐 것으로 본다.
- 한 줄로 알리고 같은 제목으로 입력창을 다시 띄운다 (예: "keyring/JIRA 값으로 로그인 실패. 새 값을 넣을 창을 띄움"). 기존 사용자 이름 · 웹사이트 · 메모가 채워진 채로 열린다
- 저장되면 한 번만 다시 시도한다. 또 실패하면 멈추고 알린다
- 권한 부족(403 등) · 네트워크 · 주소 오류처럼 값 문제가 아니면 창을 띄우지 않고 그 내용을 알린다

사용자가 비밀 값을 대화에 붙여 넣었으면 이미 대화 기록에 남은 것으로 본다.
- 그 값을 따라 적거나 명령 인자로 쓰지 않는다
- 키링에 넣도록 입력창을 띄우고(값은 사용자가 창에 다시 붙여 넣음), 발급처에서 그 값을 새로 발급(교체)하기를 권한다

## 저장
- 비밀 값은 대화로 받지 않는다. 사용자가 값을 붙여 넣으려 하면 막고 입력창을 띄운다
- 입력창(제목 · 사용자 이름 · 암호 · 웹사이트 · 메모)을 띄워 받는다. 요청에서 알 수 있는 제목 · 사용자 이름 · 웹사이트 · 메모를 제안값으로 넣고,
  모르면 빈 문자열로 둔다. 같은 이름이 있으면 빈 제안값을 기존 값으로 채운다. 사용자가 창에서 고칠 수 있다.
  사용자가 입력할 때까지 기다리므로 timeout 을 넉넉히(300000) 준다
  ```bash
  $D/save.sh keyring/JIRA user@example.com https://example.atlassian.net "Jira Cloud API. 인증: Basic. 범위: ..."           # macOS
  $PS $D/windows/save.ps1 keyring/JIRA user@example.com https://example.atlassian.net "Jira Cloud API. 인증: Basic. 범위: ..."  # Windows
  ```
- 출력은 저장한 칸 값과 암호 길이. 취소하면 종료 코드 1. 사용자 이름을 바꿔 저장해도 이름당 항목은 하나만 남는다
- 입력창은 암호 칸에 붙여 넣은 값을 창 안에서만 살핀다. 값은 AI 에게 오지 않는다
  - 토큰 앞부분으로 종류(GitHub · GitLab · Slack · Anthropic · OpenAI · Atlassian · npm · PyPI · JWT)를 알아내 빈 웹사이트 · 메모를 채운다. PyPI 는 사용자 이름 `__token__`
  - URL · 이메일 · 앞뒤 공백 · 사용자 이름과 같은 값 · AWS 액세스 키 ID · 개인 키처럼 잘못 넣은 것으로 보이면 저장을 한 번 멈추고 창에 알린다. 다시 저장을 누르면 그대로 저장한다
  - 그래서 저장 출력의 웹사이트 · 메모가 제안값과 다를 수 있다. 출력에 나온 값을 기준으로 이어서 작업한다
- 저장소는 어떤 문자든 담는다. 사용자 이름 · 웹사이트 · 메모에는 줄바꿈만 넣을 수 없다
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
1. 목록(위 목록 절, 주소 · 이름을 함께 준 한 번의 호출. 필요하면 저장 창까지 묶음)을 보고 쓸 항목을 고른다. 메모의 제약을 먼저 확인한다(아래 메모 절)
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
   항목이 없어서였으면 위 "필요할 때 저장" 을 따른다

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
AI 가 값을 도구 호출 인자 · 타이핑할 글자로 직접 적지는 않는다(대화에 남음).
- 터미널: DB 클라이언트 · curl · git 등. 도구가 지원하면 암호를 명령 인자 대신 환경 변수 · 표준 입력으로 넘긴다(인자는 프로세스 목록에 보일 수 있음)
  ```bash
  $D/with-keyring.sh DEV_DB:USER+PW sh -c 'MYSQL_PWD="$DEV_DB_PW" mysql -h db.dev.example.com -u "$DEV_DB_USER" -e "SELECT 1"'
  $D/with-keyring.sh DEV_PG:USER+PW sh -c 'PGPASSWORD="$DEV_PG_PW" psql -h pg.dev.example.com -U "$DEV_PG_USER" -c "select 1"'
  ```
- 브라우저: 먼저 브라우저의 Bitwarden 확장 자동 채우기를 쓴다(위 우선순위). 그래도 안 될 때 브라우저 자동화 도구(Playwright · CDP 등)의 입력 명령이나, AI 가 만든 자동화 스크립트를 위 형식으로 감싸 아이디 · 암호 칸을 채운다
  - 셸 환경 변수를 물려받지 않는 스크립트 실행기는 위 형식으로 감쌀 수 없다. 이때는 스크립트 안에서 키링 조회 명령을 자식 프로세스로 실행해 값을 변수로만 받고, 출력 · 반환 · 파일 기록 없이 입력칸에 채운다. 스크립트에 값을 적지 않는다
- 앱: 앱의 로그인 명령이나, AI 가 만든 자동화 스크립트(AppleScript · System Events, PowerShell UI Automation · SendKeys 등)를 위 형식으로 감싸 넣는다
- 브라우저 · 앱 공통으로 지킬 것
  - 입력 직전에 대상이 맞는지 프로그램이 확인한다: 브라우저는 지금 페이지의 호스트가 그 항목의 웹사이트(`<NAME>_URL`) 호스트와 같은지,
    키 입력 방식은 맨 앞 창(프로세스 · 창 제목)이 의도한 앱 · 사이트인지. 다르면 입력하지 않고 멈춘다(피싱 · 다른 창에 암호가 들어가는 것 방지)
  - 자동화 스크립트 파일에는 값을 적지 않고 환경 변수 이름만 적는다. 스크립트는 값을 출력 · 기록하지 않고 결과(성공 · 실패)만 낸다
  - 입력 뒤에는 로그인이 됐는지만 확인한다. 암호 칸의 값을 읽어 오지 않고, 암호가 가려지지 않은 화면을 캡처하지 않는다
  - 2단계 인증 화면이 나오면 인증(폰 승인 · 코드 입력)은 사용자에게 넘긴다. 그 화면에 "이 브라우저에서 다시 묻지 않기" · "자주 사용하는 기기로 등록" · "이 기기 신뢰" 같은 선택지가 있으면 넘기기 전에 켜 둔다.
    다음 로그인부터 이 브라우저에서는 2단계 인증 없이 아이디 · 암호만으로 들어가게 하기 위해서다. 사용자에게는 켰다고 한 줄로 알린다
  - 폰 알림이 로그인 직후 바로 가는 사이트가 있어, 사용자가 먼저 승인하면 선택지를 켤 틈이 없다. 로그인 버튼을 누른 같은 단계(같은 명령 · 스크립트) 안에서 로그인 완료 또는 2단계 인증 화면을 기다렸다가, 2단계 인증 화면이면 바로 선택지를 켜고 넘긴다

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
Bitwarden 이 연결돼 있으면 저장 · 이름 변경 · 삭제가 Bitwarden 동기화까지 마치고, 목록 · `with-keyring` 은 다른 PC 의 변경을 먼저 받는다(timeout 180000 이상).
삭제한 항목은 Bitwarden 휴지통으로 옮겨진다(Bitwarden 앱에서 30일 안에 되살릴 수 있다). `== 자동 동기화 ==` · `== 자동 받기 ==` 아래 결과는 `references/sync.md` 대로 알린다.
