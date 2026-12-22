# 리눅스 · Termux

`uname` 이 `Linux` 이면(데스크톱 리눅스 · 화면 없는 서버 · Android Termux) 이 문서를 따른다.
명령은 하나의 진입점 `node $D/linux/keyring.js <명령>` 이다(아래 `$K`). 명령 이름 · 출력 · 종료 코드는 macOS 스크립트와 같다.
SKILL.ko.md 와 다른 문서의 macOS 명령은 아래 표로 바꿔 읽는다.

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
| (macOS 에 없음) | `$K unlock` · `$K lock` · `$K status` (PIN 잠금, 아래 "잠금(PIN)") |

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
- 규칙 · 출력은 `references/sync.ko.md`, 셋업은 `references/setup.ko.md` 와 같다. macOS · Windows PC 와 같은 Bitwarden 계정 · 같은 동기화 폴더 파일로 함께 동기화한다(세 OS 가 같은 `.keyring` 형식)
- 작업 저장소는 위 "저장소" 의 Secret Service 또는 암호화 파일이다. 동기화 출력의 "바탕 저장소" 는 이 저장소를 뜻한다
- 잠금 해제를 다시 할 때(시험 · 자동화) 표준 입력의 마스터 암호로 `$K bitwarden unlock` 을 쓸 수 있다. 사용자가 셸에 직접 칠 때만 쓰고, AI 가 마스터 암호를 받아 넘기지 않는다

## 잠금(PIN)
저장한 암호를 PIN 으로 잠그는 선택 기능이다. 기본값은 사용 안 함이고, 켜지 않으면 모든 명령의 출력과 동작이 위와 같다.
켜면 항목의 암호를 기기마다 만든 마스터 키로 암호화(`ks1:`)해 두고, PIN 을 입력한 뒤에만 상주 프로그램이 마스터 키를 메모리에 둔다. 사용자 이름 · 웹사이트 · 메모는 암호화하지 않는다.

- 켜기 · 설정 변경 · 끄기: `$K setup` 의 잠금 탭. 사용자가 "키링 잠금 켜줘" 라고 하면 셋업 화면을 띄우고, 탭 머리줄에서 ←/→ 로 잠금 탭으로 옮기라고 안내한다
  - PIN 과 시간은 그 창에서만 받는다. 대화 · 명령 인자 · 환경 변수로 받지 않는다
  - 잠금을 쓰지 않을 때: PIN · PIN 확인. 쓰고 있을 때: 현재 PIN(필수) · 새 PIN · 새 PIN 확인(바꿀 때만)
  - 시간 칸: 마지막 사용 후(일 · 시간 · 분, 모두 비우면 미사용 시간으로 잠그지 않음), 최대 유지(일 · 시간 · 분, 모두 비우면 30일). 각 합계는 30일 이하. 켤 때는 시간 칸을 하나 이상 채운다
  - [끄기]: 모든 값을 평문으로 되돌리고 잠금을 끈다. 잠금을 해제한 상태에서만 된다
- 명령

  | 명령 | 동작 |
  |---|---|
  | `$K unlock` | PIN 화면을 띄운다(입력창과 같은 순서, timeout 300000). PIN 이 맞으면 상주 프로그램을 시작하고 `잠금을 해제했습니다`. 잠금을 쓰지 않으면 `잠금을 쓰지 않습니다`, 이미 열려 있으면 `이미 잠금을 해제했습니다`(모두 종료 코드 0). 취소 1, 띄울 터미널 없음 3(`직접 실행:` 명령). PIN 은 인자 · 환경 변수 · 표준 입력으로 받지 않는다 |
  | `$K lock` | 지금 잠근다(상주 프로그램 종료). `잠갔습니다` 또는 `이미 잠겨 있습니다` |
  | `$K status` | `잠금: 사용 안 함` · `잠금: 잠김 (keyring.js unlock)` · `잠금: 열림, ... 최대 YYYY-MM-DD HH:MM까지`. 열려 있으면 최근 요청 5개, 1일 안에 잠기면 `N시간 뒤 잠김`. Android Keystore 사용 여부. `kernel.yama.ptrace_scope` 가 0 이면 경고 줄 |

- 잠긴 동안
  - `list` 와 `get NAME user|site|memo` 는 그대로 동작한다
  - 값을 읽거나 암호화해야 하는 명령(`with` · `edit` · `rename` 등)은 종료 코드 6 과 표준 오류 `키링이 잠겨 있습니다. keyring.js unlock 으로 PIN 을 입력하십시오.` 로 끝난다. 저장 창은 열리지만 [저장] 때 창 안에 같은 문구를 보인다
  - `sync` 는 `실패: 바탕 저장소 항목 목록을 읽지 못해 동기화하지 않았습니다 (키링이 잠겨 있습니다. ...)` 줄과 종료 코드 1 로 끝난다. `delete` 는 지우고, 뒤따르는 자동 동기화만 같은 `실패:` 줄을 남긴다
  - 목록 · 찾지 못한 조회가 시작하는 자동 받기는 하지 않는다. 이때 동기화(Bitwarden · 동기화 폴더)가 연결돼 있고 자동 동기화를 끄지 않았으면 표준 오류에 `잠겨 있어 동기화를 건너뜀` 한 줄을 남긴다. 동기화를 연결하지 않았으면 이 줄은 나오지 않는다
  - 잠금을 해제해도 자동으로 다시 받지 않는다. 받을 것이 있으면 `$K sync` 를 실행한다
- 종료 코드 6 의 처리는 SKILL.ko.md "사용" 절의 규칙을 따른다(사용자에게 알리고 `$K unlock` 으로 PIN 화면을 띄운 뒤 같은 명령을 한 번 다시 실행). 사용자가 요청한 `sync` 가 위 `실패:` 줄로 끝났을 때도 같다. 자동 동기화의 `실패:` 줄은 잠금을 해제한 뒤 `$K sync` 로 다시 맞춘다
- 목록의 표준 오류에 `N시간 뒤 잠김` 이 나오면 하던 작업을 마친 뒤 사용자에게 알린다(최대 유지 시간이 다 되어 PIN 을 다시 입력해야 함)
  - `list` 는 잠금을 해제한 상태에서 목록을 정상적으로 낼 때, 최대 유지 시간이 1일 안으로 남았으면 이 줄을 붙인다. 잠긴 동안에는 나오지 않는다. `status` 도 잠금을 해제한 상태에서만 이 줄을 보인다
- PIN 규칙: 숫자만. Android Keystore 를 쓰면 4자리 이상, 아니면 8자리 이상. 10회 연속 틀리면 60초를 기다려야 하고, 그 뒤 틀릴 때마다 대기가 두 배로 늘어 최대 3600초다. 잠금 탭에서 현재 PIN 을 틀린 것도 같이 센다
- Termux: Termux:API 앱과 `pkg install termux-api` 가 있으면 Android Keystore 서명을 PIN 과 함께 마스터 키 보호에 쓴다(PIN 4자리 이상). 없으면 잠금 탭에 설치 권고 줄이 보이고 PIN 은 8자리 이상이다. 일반 리눅스는 PIN 만 쓴다
- cron 처럼 터미널이 없는 작업은 PIN 을 묻지 않고 종료 코드 6 으로 끝난다. SSH 연결을 끊어도 상주 프로그램은 남는다. 기기를 다시 시작하면 잠긴다
- Android 가 배경 프로세스를 종료하면(배터리 최적화 등) 상주 프로그램도 끝나 잠긴다. 자동화 작업을 Termux 에서 실행하면 `termux-wake-lock` 과 Termux 의 배터리 최적화 제외를 권한다(Termux 실기기 미확인)
- PIN 을 잊으면 이 기기에 저장한 값은 풀 수 없다. Bitwarden · 동기화 폴더로 동기화한 항목은 Bitwarden 과 다른 기기에 남는다
