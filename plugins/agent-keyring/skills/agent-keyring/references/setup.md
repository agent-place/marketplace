# 셋업 · GitHub 로그인

`$D` 는 스킬 폴더의 `scripts/`, `$PS` 는 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File` 이다(SKILL.md 첫머리). 비밀 값은 출력 · 기록하지 않는다.

## 셋업
"셋업해줘", "동기화 설정" 같은 요청에 셋업 창을 띄운다. 창이 받는 비밀 값은 git 동기화 토큰뿐이고(가린 입력칸), 대화로는 받지 않는다. timeout 을 넉넉히(300000) 준다.
```bash
$D/settings.sh                       # macOS
$PS $D/windows/settings.ps1          # Windows
```
- 저장 입력창 상단 오른쪽의 톱니바퀴 버튼으로도 셋업 창에 들어간다. 셋업을 마치면 입력하던 제목 · 사용자 이름 · 웹사이트 · 메모로 입력창이 다시 열리고, 암호는 다시 입력한다
- 셸 연동은 2.2.0 에서 없어졌다. 셋업은 `~/.zshrc` · PowerShell 프로필을 고치지 않는다
    - 2.1.x 이하가 넣은 셸 연동 코드가 남아 있으면 출력에 파일 · 줄이 나온다. `references/maintenance.md` 의 "예전 셸 로드 줄 정리" 대로 사용자에게 물어 지운다
- 동기화 방식: 사용 안 함 · 비공개 git · 폴더 동기화. 고른 방식에 맞는 입력칸만 보인다
    - git: 저장소 · 브랜치 · git 인증 방식 두 가지
        - GitHub 로그인(처음 설치 기본값): 브라우저에서 승인하는 OAuth. 고르면 GitHub 계정 행(로그인 상태 · 로그인 버튼)이 나온다.
          로그인 버튼이나 저장으로 로그인을 진행한다(gh 가 없으면 자동 설치 → 터미널 창에서 `gh auth login --web`).
          이 PC 에 로그인된 gh 계정은 쓰지 않고, 창에서 로그인한 계정의 토큰만 `keyring/KS_GH_TOKEN`(내부 항목)에 둔다. 로그인돼 있으면 버튼이 "다시 로그인"(계정 바꾸기)
          GitHub 만 되고, 저장소 주소는 `https://` 만 쓴다(`references/setup.md` 의 "GitHub 로그인")
        - 토큰 입력: 사용자 이름(비우면 `oauth2`) · 액세스 토큰을 창에 넣는다. GitHub · GitLab · 사내 git 등 어느 git 호스트든 된다.
          토큰은 이 PC 의 `keyring/KS_GIT_TOKEN`(내부 항목. 동기화 · 환경 변수 대상 아님)에 저장되고, 저장돼 있으면 칸을 비워 둬도 그대로 쓴다.
          PC 마다 한 번 넣는다. 그 저장소 하나에 읽기 · 쓰기만 주는 토큰(GitHub fine-grained token · GitLab project access token)을 권한다
        - 예전 설정의 "keyring/ 항목의 토큰" · "이 PC 의 git 설정" 은 창에서 "토큰 입력" 으로 보이고, 토큰을 새로 넣지 않으면 그대로 동작한다
- 창의 버튼: 왼쪽부터 동기화 · 저장 · 취소. 동기화를 켠 채 저장해도 "동기화" 와 같이 저장한 뒤 바로 동기화하고 그 결과까지 출력한다
  (`references/sync.md` 의 "동기화"의 출력 규칙을 따른다. 새 PC 면 `동기화 승인 대기` 끝 안내로 끝남). timeout 을 넉넉히(400000) 준다
    - 폴더 동기화: 구글 드라이브 · iCloud Drive 데스크톱 앱이 만든 로컬 폴더. 감지한 폴더가 목록에 나오고 직접 입력도 된다. 예전 설정 값 `gdrive` · `icloud` 는 폴더 동기화로 읽는다
- 자동 동기화: 저장 · 이름 변경 · 삭제할 때 자동으로 올릴지 (동기화를 켰을 때만 보인다)
- age(동기화) · gh(GitHub 로그인)는 필요할 때 자동으로 설치한다: macOS `brew install age` · `brew install gh`(Homebrew 필요),
  Windows `winget install FiloSottile.age` · `winget install GitHub.cli`. 설치에 1~2분 걸릴 수 있으니 timeout 을 넉넉히 준다
  - 설치가 안 되면(Homebrew · winget 없음 등) 출력의 "실패:" · 안내대로 사용자에게 알린다
- 동기화를 켜면 이 PC 의 age 키를 만든다. 비밀 키는 `keyring/KS_AGE_KEY`, 공개 키는 설정 파일에 둔다.
  동기화(자동 동기화 포함)도 키가 없거나 예전 형식이면 같은 방법으로 새 키를 만든 뒤 진행한다(셋업을 다시 열지 않아도 됨)
  - 양자 내성 키(`AGE-SECRET-KEY-PQ-1…` · `age1pq1…`, age 1.3 이상)만 쓴다. age 가 낮으면 업그레이드하고, 예전 형식(X25519) 키는 새 키로 바꾼다
  - 동기화 출력의 "예전 형식(X25519)" 줄은 사용자에게 그대로 알린다. 예전 형식 동기화 파일은 동기화가 버리고 다시 만든다(`references/sync.md`). 그 밖의 원격 데이터는 사용자 확인 없이 지우지 않는다
- 설정 파일(비밀 없음): macOS `~/.config/agent-keyring/config.json`, Windows `%APPDATA%\agent-keyring\config.json`
- `KS_` 로 시작하는 이름은 스킬 내부용이다. 환경 변수 · 동기화 대상이 아니고, 사용자 항목 이름으로 쓰지 않는다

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
