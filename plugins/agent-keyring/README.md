# agent-keyring (에이전트 키링)

**한국어** | [English](README.en.md)

agent-keyring은 AI 에이전트가 로그인 자동화에 필요한 아이디, 암호, 토큰을 대화에 노출하지 않고 사용하도록 하는 스킬입니다.

터미널(DB 접속, API 호출, git 인증), 브라우저 로그인 화면, 앱 로그인에 사용합니다.

- **지원 운영체제**: macOS, Windows, 리눅스(Termux 포함)
- **지원 에이전트**: Claude Code, Codex, Gemini CLI, Antigravity

## 동작 방식

![agent-keyring 동작 방식: AI 에이전트는 항목 정보만 조회하고, 비밀 값은 OS 저장소에서 자동화 명령으로 직접 전달된다](images/how-it-works.svg)

그림은 "GitHub에서 내 저장소 목록 조회해줘" 요청을 처리하는 흐름입니다. 항목 정보의 경로는 파란색 선으로, 비밀 값의 경로는 주황색 선으로 표시합니다.

- **보관**: 비밀 값은 OS 저장소(macOS 키체인, Windows 자격 증명 관리자, 리눅스 Secret Service)에 저장
- **조회**: AI는 항목의 이름, 사용자 이름, 웹사이트, 메모만 조회
- **전달**: 비밀 값은 입력을 처리하는 명령 하나에만 환경 변수로 전달하며, AI 에이전트와 대화를 거치지 않음
- **우선순위**: 로그인된 세션, SSO, `gh auth`, SSH 키 같은 기본 인증 방법을 먼저 사용하고, 로그인되지 않을 때 키링 사용

## 설치

### Claude Code

```
/plugin marketplace add agent-place/marketplace
/plugin install agent-keyring@agent-place
```

### Codex

```
codex plugin marketplace add agent-place/marketplace
```

Codex를 실행한 뒤 `/plugins` 메뉴에서 agent-keyring을 설치합니다.

### Gemini CLI

```
gemini skills install https://github.com/agent-place/marketplace.git --path plugins/agent-keyring/skills/agent-keyring
```

### Antigravity

```
git clone https://github.com/agent-place/marketplace.git
agy plugin install marketplace/plugins/agent-keyring
```

### 그 밖의 에이전트

저장소의 `plugins/agent-keyring/skills/agent-keyring` 폴더를 에이전트의 스킬 폴더(예: `~/.agents/skills/`)에 복사합니다.

스킬 폴더를 지원하지 않는 에이전트는 지침 파일(AGENTS.md 등)에 다음 문장을 추가합니다.

```
로그인 정보나 비밀 값이 필요하면 <스킬 폴더>/SKILL.md를 읽고 따른다.
```

리눅스에는 node 18 이상이 추가로 필요합니다([리눅스 안내](manual/linux.md)).

## 기본 기능

모든 기능은 에이전트에 대화로 요청합니다.

### 로그인 자동화

수행할 작업을 그대로 요청하면 에이전트가 필요한 항목을 찾아 사용합니다.

- "GitHub에서 내 저장소 목록 조회해줘"
- "개발 DB에서 테이블 목록 조회해줘"
- "사내 포털에 로그인해줘"

### 항목 저장

"GitHub 토큰 키링에 저장해줘"라고 요청하면 입력창이 표시됩니다. 비밀 값은 대화가 아니라 입력창에 직접 입력합니다.

미리 저장하지 않아도 됩니다. 작업 중 필요한 항목이 없으면 에이전트가 입력창을 표시하고, 저장이 끝나면 작업을 이어서 진행합니다.

<img src="images/save-macos.png" width="452" alt="macOS 저장 입력창: 제목, 사용자 이름, 암호, 웹사이트, 메모 칸과 취소, 저장 버튼">

그림은 macOS 화면이며 Windows도 같은 구성입니다. 리눅스에서는 터미널 화면으로 표시합니다.

`.env`, `.netrc`, `.pgpass` 등에 평문으로 기록한 비밀 값은 ".env 비밀 값 키링으로 옮겨줘"라고 요청해 옮깁니다.

### 항목 관리

| 요청 예 | 동작 |
|---|---|
| "키링 목록 보여줘" | 이름, 사용자 이름, 웹사이트, 메모 표시(암호는 표시하지 않음) |
| "GITHUB 메모 고쳐줘" | 입력창을 다시 표시 |
| "GITHUB를 GITHUB_WORK로 이름 바꿔줘" | 이름만 변경 |
| "GITHUB 지워줘" | 사용자 확인을 받은 뒤 삭제 |
| "GITHUB 암호 복사해줘" | 암호를 대화에 표시하지 않고 클립보드에 넣은 뒤 30초 후 비움 |

입력 칸, 명령에 전달할 칸 지정, 터미널에서 직접 실행하는 방법은 [사용법 상세](manual/usage.md)에서 설명합니다.

### 동기화 (선택)

"키링 셋업해줘"라고 요청해 셋업 창에서 연결합니다. 연결하면 이후 동기화는 자동으로 수행됩니다.

- **Bitwarden**: 여러 PC와 폰의 항목을 양방향으로 동기화
- **동기화 폴더**: 인터넷에 접속하지 않는 내부망 PC와 암호화 파일로 항목을 주고받음

연결 방법과 충돌 처리 규칙은 [동기화](manual/sync.md)에서 설명합니다.

### 잠금 (선택)

"키링 잠금 켜줘"라고 요청해 셋업 창의 잠금 탭에서 설정합니다. 잠금을 설정하면 정한 시간이 지난 뒤 키링이 잠기고, 잠긴 동안에는 승인해야 비밀 값을 사용할 수 있습니다.

- **macOS**: Touch ID로 잠금 해제([macOS 안내](manual/macos.md))
- **Windows**: Windows Hello 또는 키링 PIN으로 잠금 해제([Windows 안내](manual/windows.md#잠금))
- **리눅스**: 숫자 PIN으로 잠금 해제([리눅스 안내](manual/linux.md#pin-잠금))

macOS와 리눅스에서는 폰 지문 승인으로도 잠금을 해제할 수 있습니다.

## 운영체제별 지원

| 항목 | macOS | Windows | 리눅스 |
|---|---|---|---|
| 저장소 | 키체인 | 자격 증명 관리자 | Secret Service 또는 암호화 파일 |
| 입력창 | 창 | 창 | 터미널 화면 |
| 저장, 관리, 클립보드 복사, 평문 파일 옮기기 | 지원 | 지원 | 지원(클립보드 복사는 도구 설치 필요) |
| Bitwarden, 폴더 동기화 | 지원 | 지원 | 지원 |
| 잠금 | Touch ID | Windows Hello 또는 PIN | PIN |
| 폰 지문 승인 | 지원 | 지원하지 않음 | 지원 |
| 추가 설치 | 없음 | 없음 | node 18 이상 |
| 세부 안내 | [macOS](manual/macos.md) | [Windows](manual/windows.md) | [리눅스](manual/linux.md) |

## 업데이트

| 설치 방법 | 업데이트 방법 |
|---|---|
| Claude Code | 새 버전 알림에 동의하면 에이전트가 업데이트하며, Claude Code를 다시 시작하면 적용됨<br>자동으로 업데이트하지 못하면 `/plugin` 메뉴의 Marketplaces에서 agent-place를 갱신한 뒤 agent-keyring을 업데이트 |
| Codex | `codex plugin marketplace upgrade agent-place`를 실행한 뒤 `/plugins`에서 업데이트 |
| Antigravity | 복제한 저장소에서 `git pull`을 실행한 뒤 `agy plugin install`을 다시 실행 |
| Gemini CLI, 그 밖의 에이전트 | 에이전트에 "키링 스킬 업데이트해줘"라고 요청<br>이전 버전은 스킬 폴더 밖에 백업됨 |

새 버전은 키링 목록을 조회할 때 일주일에 한 번 확인합니다. 바로 확인하려면 "키링 업데이트 확인해줘"라고 요청합니다.

저장한 항목과 설정은 업데이트 후에도 유지됩니다.

## 삭제

플러그인을 직접 삭제하지 않고 에이전트에 "키링 삭제해줘"라고 요청해 주시기 바랍니다. 잠금을 켠 채 삭제하면 저장한 값이 암호문으로 남습니다.

에이전트는 잠금을 해제하고 git 연결을 정리한 뒤 플러그인을 삭제합니다. 저장한 항목은 유지됩니다([키링 삭제](manual/usage.md#키링-삭제)).

## 보안 유의 사항

- 값 비출력과 웹사이트 칸의 호스트로만 전송하는 제한은 스킬의 지시 사항이며, 기술적으로 강제되지 않음
- OS 저장소가 잠금 해제된 동안 같은 사용자 권한으로 실행한 프로그램은 항목을 읽을 수 있음
- 명령에 전달한 값은 해당 명령과 하위 프로세스가 읽을 수 있으므로, 토큰에는 필요한 최소 권한만 부여해야 함
- Bitwarden을 연결한 PC의 OS 저장소는 Bitwarden 금고 전체에 대한 접근 수단이 됨

전체 내용은 [보안과 제약](manual/security.md)에 기록합니다.

## 세부 문서

| 문서 | 내용 |
|---|---|
| [사용법 상세](manual/usage.md) | 입력 칸, 창 언어, 평문 파일 옮기기, 클립보드 복사, 전달할 칸 지정, 터미널에서 직접 실행 |
| [동기화](manual/sync.md) | Bitwarden과 동기화 폴더의 연결, 규칙, 해지, 한계 |
| [macOS](manual/macos.md) | Touch ID 잠금, 메뉴 막대, 임시 잠금, 잠금 제외 항목, 폰 승인, 새 Mac으로 옮기기 |
| [Windows](manual/windows.md) | 잠금(Windows Hello, PIN), 실행 방법, 제약 |
| [리눅스](manual/linux.md) | 설치 요건, 입력창 표시 위치, PIN 잠금, Termux |
| [보안과 제약](manual/security.md) | 보호 범위와 제약 |
| [문제 해결](manual/troubleshooting.md) | 증상별 조치 |
| [변경 내역](skills/agent-keyring/CHANGELOG.md) | 버전별 변경 사항과 업그레이드 시 필요한 조치 |
