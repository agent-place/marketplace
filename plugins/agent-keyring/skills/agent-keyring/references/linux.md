# 리눅스 · Termux

`uname` 이 `Linux` 이면(데스크톱 리눅스 · 화면 없는 서버 · Android Termux) 이 문서를 따른다.
명령은 하나의 진입점 `node $D/linux/keyring.js <명령>` 이다(아래 `$K`). 명령 이름 · 출력 · 종료 코드는 macOS 스크립트와 같다.
SKILL.md 와 다른 문서의 macOS 명령은 아래 표로 바꿔 읽는다.

| macOS | 리눅스 |
|---|---|
| `osascript -l JavaScript $D/kc.js list [--site 주소] [--match 단어]` | `$K list [--site 주소] [--match 단어]` |
| `osascript -l JavaScript $D/kc.js get NAME user\|site\|memo` | `$K get NAME user\|site\|memo` |
| `$D/save.sh keyring/NAME 사용자 웹사이트 "메모"` | `$K save keyring/NAME 사용자 웹사이트 "메모"` |
| `$D/rename.sh OLD NEW` · `$D/delete.sh NAME` | `$K rename OLD NEW` · `$K delete NAME` |
| `$D/with-keyring.sh NAME[:칸+칸] 명령 ...` | `$K with NAME[:칸+칸] 명령 ...` |
| `$D/sync.sh [--approve 이름] [--remove 이름]` | `$K sync [--approve 이름] [--remove 이름]` |
| `$D/settings.sh` | `$K setup` |
| `$D/gh-login.sh` | `$K gh-login` |
| `$D/import.sh [--file 파일]... scan\|apply ...` | `$K import [--file 파일]... scan\|apply ...` |
| `$D/migrate.sh [--dry-run]` | `$K migrate [--dry-run]` |
| `$D/update.sh [--check]` | `$K update [--check]` |

- 필요한 것: node 18 이상. 동기화에는 age 1.3 이상과(git 방식이면) git
  - Termux: `pkg install nodejs age git`. 데비안 · 우분투: `apt install nodejs git`, age 는 배포판 패키지가 1.3 보다 낮으면 github.com/FiloSottile/age/releases 에서 받는다
  - Termux 는 동기화 · GitHub 로그인 때 age · gh 가 없으면 `pkg` 로 자동 설치한다(macOS 의 Homebrew 자동 설치와 같음)
  - 그 밖의 리눅스는 설치 명령을 사용자에게 안내한다. AI 가 sudo 로 설치하지 않는다
- 업데이트 알림은 macOS 와 같이 목록의 표준 오류로 나온다. Claude Code 플러그인 설치면 동의한 뒤 `claude` CLI 로 올리고, 그 밖의 플러그인 설치는 파일을 바꾸지 않고 안내만 한다
- 리눅스판은 처음부터 `keyring/` 접두어만 써서 `migrate` 는 늘 "옮길 예전 접두어 항목 없음" 이다

## 저장소
- Secret Service(GNOME 키링 · KWallet 등, `secret-tool` 명령)가 있으면 거기에 저장한다. 없으면(서버 · Termux) 암호화 파일 저장소를 쓴다
  - 파일 저장소: `~/.local/share/agent-keyring/store.enc`(AES-256-GCM), 키 `~/.config/agent-keyring/store.key`(권한 600)
  - 파일 저장소는 키 파일과 같은 사용자 권한으로 읽을 수 있다. 다른 사용자 · 백업 · 복사본에서 값을 숨기는 정도다. 처음 쓸 때 이 점을 사용자에게 한 번 알린다
- Secret Service 저장이 "Object does not exist" · 잠김으로 실패하면(데스크톱에 로그인하지 않은 SSH 세션 등) 사용자에게 데스크톱에서 키링을 열라고 알린다. 그 PC 를 늘 화면 없이 쓰면 설정 파일의 `linux.store` 를 `file` 로 바꾸라고 안내한다(이미 저장한 항목은 옮겨지지 않음)
- 처음 고른 저장소를 설정 파일(`~/.config/agent-keyring/config.json` 의 `linux.store`)에 적고 계속 쓴다. `$K store` 가 지금 쓰는 저장소를 보여 준다

## 입력창(저장 · 셋업)
- 입력창은 터미널 화면(TUI)이다. 값은 그 창에서 바로 저장소에 들어가고 AI 에게 가지 않는다. 출력은 저장한 칸과 암호 길이뿐이다
- 사용자가 보는 터미널에 띄운다. 순서: 명령을 실행한 터미널(TTY) → tmux 팝업 · 새 창 → Termux 새 세션 → 데스크톱 터미널 앱
  - timeout 을 넉넉히(300000) 준다. 취소하면 종료 코드 1
- 띄울 터미널이 없으면(에이전트가 화면 없는 셸에서 실행) 종료 코드 3 과 `직접 실행:` 명령을 낸다. 사용자에게 그 명령을 자기 터미널에서 실행하라고 알리고, 끝났다고 하면 이어서 진행한다
  - tmux 안에서 에이전트를 실행하면 입력창이 같은 tmux 에 뜬다(권장)
  - Termux 에서 새 세션으로 띄우려면 `~/.termux/termux.properties` 에 `allow-external-apps = true` 가 필요하다. 없으면 위처럼 직접 실행할 명령을 준다
- 조작: Tab · Shift+Tab 다음/이전 칸, Enter 다음 칸(마지막 칸이면 저장), Ctrl+S 저장, Esc 취소. 붙여 넣기는 한 덩어리로 들어간다

## 동기화
- 규칙 · 출력 · 승인은 `references/sync.md` 와 같다. 동기화 파일 형식이 같아 macOS · Windows PC 와 함께 동기화한다
- 셋업의 git 인증
  - GitHub 로그인: `$K gh-login` 이 보이는 터미널에서 gh 로그인(브라우저 · 기기 코드)을 띄운다. 토큰은 `keyring/KS_GH_TOKEN` 에 들어간다
  - 토큰 입력: 셋업 창의 토큰 칸. `keyring/KS_GIT_TOKEN` 에 들어간다
- 폴더 방식은 Syncthing · rclone 마운트처럼 다른 PC 와 맞춰지는 로컬 폴더를 고른다
