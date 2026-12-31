# 업데이트 · 구버전 잔여물 정리 · 키링 삭제 · 예전 셸 로드 줄 정리 · 예전 항목 옮기기

`$D` 는 스킬 폴더의 `scripts/`, `$PS` 는 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File` 이다(SKILL.ko.md 첫머리). 비밀 값은 출력 · 기록하지 않는다.

## 업데이트
**자동 확인은 따로 실행하지 않는다.** SKILL.ko.md 의 목록 출력 끝에 알릴 것이 있을 때만 `[agent-keyring 알림]` 으로 시작하는 줄이 붙는다.
- 알림이 있으면 하던 작업을 마친 뒤 사용자에게 짧게 전한다. 없으면 아무것도 하지 않는다. 사용자 동의 없이 적용하지 않는다
- 새 버전 알림이면 설치 방법을 안내하지 말고 변경 내역을 2~3줄로 요약해 "지금 이 세션에서 업데이트할까요?" 라고 묻는다. 긍정 답이 오면 아래 적용 명령(`$D/update.sh`, Windows `$PS $D/windows/update.ps1`)을 실행하고 결과를 알린다. 거절하면 이 세션에서는 다시 묻지 않는다(새 버전 알림은 일주일에 한 번 다시 나올 수 있다)
- 알림 내용: 지난번 뒤 바뀐 버전의 변경 내역(한 번), 새 버전 · 그 변경 내역(확인한 주에 한 번), 예전 셸 로드 줄(일주일에 한 번)
- `만료 지남` · `만료 임박` 알림은 항목 메모의 만료일에서 나온다. SKILL.ko.md 의 목록 절을 따른다
- `Bitwarden 과 동기화하지 못했습니다` · `폴더와 동기화하지 못했습니다` 알림은 마지막 동기화 결과에서 나온다. `references/sync.ko.md` 의 "자동 동기화 · 자동 받기" 를 따른다
- GitHub 확인은 일주일에 한 번만 한다. 목록은 그 결과를 기다리지 않고(확인용 프로세스를 띄우고 바로 끝남), 결과는 다음 목록 때 알린다.
  스케줄 등록 · 상주 프로그램은 없다. 기록: macOS `~/.cache/agent-keyring/`, Windows `%LOCALAPPDATA%\agent-keyring\` 의 `last-check` · `notified` · `latest-CHANGELOG.md`
- 셸 로드 줄 안내가 있으면 `references/maintenance.ko.md` 의 "예전 셸 로드 줄 정리" 를 따른다

"업데이트 확인해줘" · "스킬 업데이트해줘" 처럼 사용자가 요청할 때만 아래를 실행한다. 이때는 바로 GitHub 를 확인한다.
```bash
$D/update.sh --check                   # macOS: 비교만
$D/update.sh                           # macOS: 새 버전 적용
$PS $D/windows/update.ps1 -Check       # Windows: 비교만
$PS $D/windows/update.ps1              # Windows: 새 버전 적용
```
- 출력 첫 줄의 `status`: `up-to-date`(최신) · `update-available`(새 버전 있음) · `updated`(적용함) · `plugin`(자동으로 올리지 못해 안내만) · `unknown`(확인 실패)
- `unknown` 이면 버전 확인 실패는 알리지 않고 하던 작업을 계속한다(아래 "이번에 적용된 변경 내역" 은 그래도 알린다)
- 변경 내역: 첫 줄 뒤에 스킬 폴더의 `CHANGELOG.md` 에서 해당 버전 절을 골라 보여 준다. 사용자에게 요약해 전한다
  - `== 이번에 적용된 변경 내역 (<이전> → <현재>) ==`: 지난번 확인 뒤 버전이 바뀌었다(플러그인 자동 업데이트 포함).
    하던 작업을 마친 뒤 바뀐 점을 짧게 알리고, `- 올릴 때:` · `- 정리:` 줄은 할 일로 따로 짚는다(`- 정리:` 는 아래 "구버전 잔여물 정리")
  - `== 새 버전 변경 내역 (<현재> → <최신>) ==`: 새 버전 알림과 함께 무엇이 바뀌는지 요약해 보여 주고 적용할지 묻는다
  - `== 적용한 변경 내역 (<이전> → <최신>) ==`: 적용 직후. 바뀐 점과 `- 올릴 때:` · `- 정리:` 할 일을 알린다
  - 지난번에 본 버전은 macOS `~/.cache/agent-keyring/seen-version`, Windows `%LOCALAPPDATA%\agent-keyring\seen-version` 에 둔다
- 버전별 변경 내역 전체는 스킬 폴더의 `CHANGELOG.md`. 새 버전을 낼 때 이 파일 맨 위에 절을 더한다
- 수동 설치(`~/.claude/skills/agent-keyring` 등)는 GitHub 최신본으로 스킬 폴더를 바꾼다. 이전 버전은 스킬 폴더 밖
  (macOS `~/.cache/agent-keyring/backup/<버전>`, Windows `%LOCALAPPDATA%\agent-keyring\backup\<버전>`)에 둔다
- Claude Code 플러그인 설치는 적용 명령이 `claude plugin marketplace update <마켓플레이스>` 와 `claude plugin update agent-keyring@<마켓플레이스>` 를 실행해 올린다(플러그인 캐시의 파일은 직접 바꾸지 않음). 출력 `status=updated` 와 함께 Claude Code 를 다시 시작해야 적용된다는 것(지금 세션은 이전 버전)을 알린다. 이때 Claude Code 가 명령 실행 허용을 물을 수 있다
  - `claude` 명령이 없거나 실패하면 `status=plugin` 과 사유, `/plugin` 에서 올리는 방법이 나온다. 그 안내를 전한다
- Codex `/plugins` · Antigravity `agy plugin` 설치는 파일을 바꾸지 않고, 출력에 나온 그 에이전트의 업데이트 방법을 안내한다
- Claude Code 플러그인 캐시에서 실행하면 목록 · 업데이트 확인 때 이 버전보다 낮은 버전 폴더를 지운다. 그 버전을 쓰는 프로세스(`.in_use`)가 살아 있거나 설치 정보가 가리키는 폴더는 남기고 다음에 다시 본다
- Gemini CLI 의 `gemini skills install` 로 설치한 곳(`~/.gemini/skills/agent-keyring`)은 업데이트 명령이 따로 없으므로 수동 설치와 같이 스킬 폴더를 최신본으로 바꾼다
- 설정 파일과 저장된 항목은 바뀌지 않는다. 적용 뒤에는 새 셸부터 반영된다

## 구버전 잔여물 정리
버전을 올린 뒤 예전 버전이 남긴 파일 · 프로세스를 정리한다. "구버전 정리해줘" 같은 요청이 있거나, 적용한 변경 내역에 `- 정리:` 줄이 있을 때 실행한다.
먼저 아래 대상을 찾아 목록으로 보여 주고, 사용자가 동의한 것만 지운다. 비밀 값은 읽지 않는다(키체인은 항목 이름만 확인).

**1. 플러그인 캐시의 예전 버전 폴더**
- 위치: `~/.claude/plugins/cache/<마켓플레이스>/agent-keyring/<버전>/`(Windows `%USERPROFILE%\.claude\plugins\cache\...`)
- 남길 폴더: `~/.claude/plugins/installed_plugins.json` 의 `installPath` 가 가리키는 폴더, 지금 실행 중인 스킬 폴더
- 나머지 버전 폴더는 목록 · 업데이트 확인 때 자동으로 지운다(위 "업데이트"). 그래도 남은 폴더는 `.in_use/<PID>` 의 프로세스가 살아 있어서다
  ```bash
  ls -d ~/.claude/plugins/cache/*/agent-keyring/*/
  grep -o '"installPath": *"[^"]*agent-keyring[^"]*"' ~/.claude/plugins/installed_plugins.json
  ls <버전 폴더>/.in_use/ 2>/dev/null                 # 파일 이름이 PID
  ps -p <PID> -o pid=,comm=                          # 그 PID 의 실행 파일
  ```
- `.in_use` 의 PID 는 그 버전을 불러온 프로세스다. Claude Code 일 수도, 다른 에이전트 · 도구일 수도 있다. 실행 파일 경로를 그대로 보여 주고 "이 프로그램을 끝내거나 다시 시작하면 다음 목록 · 업데이트 확인 때 지워집니다" 라고 알린다. 살아 있는 프로세스의 폴더는 지우지 않는다
- PID 가 모두 끝났는데 남은 폴더는 사용자 동의를 받고 `rm -rf` 로 지운다

**2. 2.x 동기화(age · git) 잔여물**
3.0.0 부터 쓰지 않는다(`references/sync.ko.md` 의 "2.x 동기화에서 옮기기"). 모든 PC 가 Bitwarden 이나 동기화 폴더로 동기화했는지 먼저 확인한다.
- 파일: 설정 폴더(`~/.config/agent-keyring/`, Windows `%APPDATA%\agent-keyring\`)의 `sync-repo/` · `sync-base.age` · `config.json.bak-2x-sync`
- 키체인 · 자격 증명 항목: `keyring/KS_AGE_KEY` · `keyring/KS_GH_TOKEN` · `keyring/KS_GIT_TOKEN`
  ```bash
  ls -d ~/.config/agent-keyring/{sync-repo,sync-base.age,config.json.bak-2x-sync} 2>/dev/null
  for n in KS_AGE_KEY KS_GH_TOKEN KS_GIT_TOKEN; do security find-generic-password -s "keyring/$n" >/dev/null 2>&1 && echo "keyring/$n"; done
  ```
- Windows 는 `cmdkey /list | findstr KS_` 로 대상 이름을 확인한다
- 내부 항목(`KS_`)은 키링 삭제 명령이 다루지 않는다. 동의하면 파일은 `rm -rf`(Windows `Remove-Item -Recurse`), 항목은 OS 도구로 지운다: macOS `security delete-generic-password -s "keyring/<이름>"`, Windows `cmdkey /delete:<목록에 나온 대상 이름>`
- 예전 git 저장소 · 공유 폴더의 `secrets.json.age` · `recipients.txt` 는 그 저장소 · 폴더의 주인이 지운다. 위치를 알려 주기만 한다

**3. 예전 버전의 상주 프로그램**
잠금 상주 프로그램은 버전을 올려도 스스로 바뀌지 않는다. 예전 버전 폴더에서 시작한 상주 프로그램은 잠기거나 끝날 때까지 예전 코드로 동작하고, 그 폴더도 남는다.
  ```bash
  pgrep -fl 'agent-keyring/.*(MacOS/keyring|MacOS/ksagent|mac/ksagent) (serve|phone-serve)'   # macOS
  pgrep -fl 'agent-keyring/.*linux/lib/(agent|phone)\.js'                                      # 리눅스
  ```
- 출력 경로의 버전이 지금 스킬 폴더와 다르면 예전 상주 프로그램이다. 동의하면 macOS 는 `<그 경로> quit`(예전 이름 `ksagent` 도 같음), 리눅스는 `node $D/linux/keyring.js lock` 뒤에도 남으면 `kill <PID>` 로 끝낸다
- 끝내면 키링이 잠긴다. 다음에 값이 필요한 명령이 새 버전 상주 프로그램을 시작한다(macOS Touch ID, 리눅스 PIN)

정리한 뒤 무엇을 지웠고 무엇을 남겼는지(남긴 이유 포함) 한 줄씩 알린다.

**변경 내역의 `- 정리:` 줄**
새 버전에서 이전 버전이 남긴 파일 · 항목 · 프로세스가 생기면 CHANGELOG 해당 버전 절에 `- 정리:` 줄로 대상과 확인 방법을 적는다. 적용한 변경 내역에 이 줄이 있으면 `- 올릴 때:` 줄처럼 할 일로 짚고, 위 절차대로 확인한 뒤 동의를 받아 정리한다.

## 키링 삭제 (플러그인 · 스킬 지우기)
플러그인을 지울 때 실행되는 훅이 없으므로, 지우기 전에 정리 명령을 실행한다. 잠금을 켠 채 지우면 값이 암호문(`ks1:`)으로 남는다.
```bash
osascript -l JavaScript $D/bw.js uninstall     # macOS (timeout 600000)
node $D/linux/keyring.js uninstall             # 리눅스
$PS $D/windows/kc.ps1 uninstall                # Windows
```
1. 정리 명령을 실행한다고 알리고 실행한다. 확인 창(리눅스는 터미널 화면)에서 사용자가 [진행]을 골라야 시작한다. AI 가 대신 고르지 않는다
   - 체크 `동기화 연결 정보와 설정도 지우기` 의 기본은 해제(남김)다. Windows 는 [예] 지우기 · [아니요] 남기기로 묻는다
2. 잠금을 끄고 모든 값을 원래대로 되돌린다. 잠겨 있으면 승인(Touch ID · Windows Hello · PIN)을 받는다. 이어서 git 연결을 모두 해지하고 상주 프로그램을 끝낸다
   - Windows 는 git 연결이 없다. 승인을 받지 못하면 종료 코드 6 이고 `지우지 마십시오` 줄이 나온다. 이때 플러그인을 지우지 않는다
3. `정리를 마쳤습니다. 이제 삭제할 수 있습니다: ...` 가 나오고 종료 코드가 0 이면, 사용자에게 알리고 그 줄의 삭제 명령을 실행한다
   - 0 이 아니면 플러그인을 지우지 않는다. 출력을 그대로 알린다. `정리를 멈췄습니다` 면 되돌리지 못한 항목이 있다
   - SSH 세션의 macOS 는 거부한다(Mac 앞에서 실행). 리눅스에서 띄울 터미널이 없으면 종료 코드 3 과 사용자가 직접 실행할 명령이 나온다
- 저장한 항목(`keyring/`)은 지우지 않는다. 다시 설치하면 그대로 쓴다. 항목까지 지우려는 사용자에게는 정리 전에 항목을 하나씩 삭제하는 방법(SKILL.ko.md "삭제")과, 동기화가 연결돼 있으면 다른 기기 · Bitwarden 에서도 지워진다는 점을 알린다
- 키링은 기기에 하나다. Codex 등 다른 에이전트에서 계속 쓸 것이면 먼저 알린다(정리하면 그쪽의 잠금 · git 연결도 풀린다)
- `저장소를 찾지 못해 건너뜀` 은 연결한 저장소를 옮겼거나 지운 것이다. 옮긴 저장소면 그 안에서 `$D/git.sh disconnect NAME` 을 실행한다. 연결 파일(`git-credential.sh`)은 남겨 둔다
- `설정 폴더에 남긴 파일` 은 스킬이 만들지 않았거나 저장한 항목을 읽는 데 필요한 파일이다(리눅스 `config.json` · `store.key`). `store.key` 를 지우면 암호화 파일 저장소의 항목을 읽을 수 없다
- 정리하지 않고 이미 지웠으면: 같은 기기에 다시 설치하고 정리 명령을 실행한 뒤 지운다. 잠금 키 정보(`keyring/KS_LOCK`)가 저장소에 남아 있어 복구할 수 있다

## 예전 셸 로드 줄 정리 (2.1.x 이하에서 올렸을 때)
2.1.x 이하는 셸이 시작될 때 모든 항목을 환경 변수로 올리는 로드 코드를 `~/.zshrc` · PowerShell 프로필에 넣었다.
2.2.0 부터 그 코드는 아무것도 하지 않지만(빈 `load-env`), 남겨 두지 않고 지운다. 사용자의 셸 설정 파일이므로 묻지 않고 고치지 않는다.
- 목록의 알림 · 업데이트 확인 출력에 "예전 셸 연동 코드가 … 에 남아 있음" 이 나오면,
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
- 지운 뒤에도 이미 열린 터미널에는 예전 환경 변수가 남아 있다. 터미널(과 그 안에서 시작한 에이전트)을 다시 열어야 사라진다고 알린다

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
- Bitwarden 동기화는 예전 접두어 항목도 같은 이름으로 다룬다. Bitwarden 에는 `keyring/NAME` 으로 올라간다
- 설정 폴더는 예전 이름(`keychain-secrets`)만 있으면 처음 실행할 때 새 이름으로 옮겨진다
