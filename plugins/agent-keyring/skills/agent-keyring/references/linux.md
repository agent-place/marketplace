# 리눅스 · Termux

`uname` 이 `Linux` 이면(데스크톱 리눅스 · 화면 없는 서버 · Android Termux) 이 문서를 따른다.
명령은 하나의 진입점 `node $D/linux/keyring.js <명령>` 이다(아래 `$K`). 명령 이름 · 출력 · 종료 코드는 macOS 스크립트와 같다.
SKILL.md 와 다른 문서의 macOS 명령은 아래 표로 바꿔 읽는다.

| macOS | 리눅스 |
|---|---|
| `osascript -l JavaScript $D/kc.js list [--site 주소] [--query 단어] [--match 단어] [--any]` | `$K list [--site 주소] [--query 단어] [--match 단어] [--any]` |
| `osascript -l JavaScript $D/kc.js get NAME user\|site\|memo` | `$K get NAME user\|site\|memo` |
| `$D/save.sh keyring/NAME 사용자 웹사이트 "메모"` | `$K save keyring/NAME 사용자 웹사이트 "메모"` |
| `$D/edit.sh NAME [--user U] [--site S] [--memo M]` | `$K edit NAME [--user U] [--site S] [--memo M]` |
| `$D/rename.sh OLD NEW` · `$D/delete.sh NAME` | `$K rename OLD NEW` · `$K delete NAME` |
| `$D/with-keyring.sh NAME[:칸+칸] 명령 ...` | `$K with NAME[:칸+칸] 명령 ...` |
| `$D/sync.sh` | `$K sync` |
| `osascript -l JavaScript $D/bw.js setup` | `$K setup` |
| `osascript -l JavaScript $D/bw.js folders` · `status` · `disconnect` | `$K bitwarden folders` · `status` · `disconnect` |
| `osascript -l JavaScript $D/bw.js folder-status` · `folder-disconnect [--remove-file]` | `$K folder status` · `folder disconnect [--remove-file]` |
| `$D/import.sh [--file 파일]... scan\|apply ...` | `$K import [--file 파일]... scan\|apply ...` |
| `$D/migrate.sh [--dry-run]` | `$K migrate [--dry-run]` |
| `$D/update.sh [--check]` | `$K update [--check]` |

- 필요한 것: node 18 이상. Bitwarden 동기화 · 폴더 동기화에 추가로 설치할 것은 없다
  - Termux: `pkg install nodejs`. 데비안 · 우분투: `apt install nodejs`
  - node 가 없으면 설치 명령을 사용자에게 안내한다. AI 가 sudo 로 설치하지 않는다
  - Argon2id 계정의 잠금 해제는 node 의 내장 Argon2(`crypto.argon2Sync`)가 있으면 그것을, 없으면 순수 JavaScript 구현을 쓴다(수 초)
- 업데이트 알림은 macOS 와 같이 목록의 표준 오류로 나온다. Claude Code 플러그인 설치면 동의한 뒤 `claude` CLI 로 올리고, 그 밖의 플러그인 설치는 파일을 바꾸지 않고 안내만 한다
- 리눅스판은 처음부터 `keyring/` 접두어만 써서 `migrate` 는 늘 "옮길 예전 접두어 항목 없음" 이다

## 저장소
- Secret Service(GNOME 키링 · KWallet 등, `secret-tool` 명령)가 있으면 거기에 저장한다. 없으면(서버 · Termux) 암호화 파일 저장소를 쓴다
  - 파일 저장소: `~/.local/share/agent-keyring/store.enc`(AES-256-GCM), 키 `~/.config/agent-keyring/store.key`(권한 600)
  - 파일 저장소는 키 파일과 같은 사용자 권한으로 읽을 수 있다. 다른 사용자 · 백업 · 복사본에서 값을 숨기는 정도다. 처음 쓸 때 이 점을 사용자에게 한 번 알린다
- Secret Service 저장이 "Object does not exist" · 잠김으로 실패하면(데스크톱에 로그인하지 않은 SSH 세션 등) 사용자에게 데스크톱에서 키링을 열라고 알린다. 그 PC 를 늘 화면 없이 쓰면 설정 파일의 `linux.store` 를 `file` 로 바꾸라고 안내한다(이미 저장한 항목은 옮겨지지 않음)
- 처음 고른 저장소를 설정 파일(`~/.config/agent-keyring/config.json` 의 `linux.store`)에 적고 계속 쓴다. `$K store` 가 지금 쓰는 저장소를 보여 준다

## 입력창(저장 · 셋업 · 폴더 선택)
- 입력창은 터미널 화면(TUI)이다. 값은 그 창에서 바로 저장소에 들어가고 AI 에게 가지 않는다. 출력은 저장한 칸과 암호 길이뿐이다
- 사용자가 보는 터미널에 띄운다. 순서: 명령을 실행한 터미널(TTY) → tmux 팝업 · 새 창 → Termux 새 세션 → 데스크톱 터미널 앱
  - timeout 을 넉넉히(300000) 준다. 취소하면 종료 코드 1
- 띄울 터미널이 없으면(에이전트가 화면 없는 셸에서 실행) 종료 코드 3 과 `직접 실행:` 명령을 낸다. 사용자에게 그 명령을 자기 터미널에서 실행하라고 알리고, 끝났다고 하면 이어서 진행한다
  - tmux 안에서 에이전트를 실행하면 입력창이 같은 tmux 에 뜬다(권장)
  - Termux 에서 새 세션으로 띄우려면 `~/.termux/termux.properties` 에 `allow-external-apps = true` 가 필요하다. 없으면 위처럼 직접 실행할 명령을 준다
- 조작: Tab · Shift+Tab 다음/이전 칸, Enter 다음 칸(마지막 칸이면 저장), Ctrl+S 저장, Esc 취소. 붙여 넣기는 한 덩어리로 들어간다

## 동기화
- 규칙 · 출력은 `references/sync.md`, 셋업은 `references/setup.md` 와 같다. macOS · Windows PC 와 같은 Bitwarden 계정 · 같은 동기화 폴더 파일로 함께 동기화한다(세 OS 가 같은 `.keyring` 형식)
- 작업 저장소는 위 "저장소" 의 Secret Service 또는 암호화 파일이다. 동기화 출력의 "바탕 저장소" 는 이 저장소를 뜻한다
- 잠금 해제를 다시 할 때(시험 · 자동화) 표준 입력의 마스터 암호로 `$K bitwarden unlock` 을 쓸 수 있다. 사용자가 셸에 직접 칠 때만 쓰고, AI 가 마스터 암호를 받아 넘기지 않는다
