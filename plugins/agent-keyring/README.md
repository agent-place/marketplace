# agent-keyring (에이전트 키링)

비밀 값을 OS 저장소(macOS 키체인 · Windows 자격 증명 관리자)에 `keyring/<NAME>` 규칙으로 저장하고, 시스템 환경변수 `<NAME>_USER` · `<NAME>_PW` · `<NAME>_URL` · `<NAME>_MEMO` 로 쓰는 Claude Code 스킬이다.
저장 · 조회 · 이름 변경 · 삭제는 대화로 요청한다.

## 요구 사항

| 구분 | macOS | Windows |
|---|---|---|
| 기본 기능(저장 · 조회 · 환경 변수) | OS 기본 도구(`security`, `osascript`(JXA), zsh, `xxd`) | Windows PowerShell 5.1 이상, 자격 증명 관리자 |
| 동기화 | age (`brew install age`) | age (`winget install FiloSottile.age`) |
| 동기화 - 비공개 git 방식 | git (Xcode Command Line Tools) | Git for Windows |

- Claude Code 는 Windows 에서 Git for Windows 가 있으면 Git Bash(Bash 도구)로, 없으면 PowerShell 도구로 명령을 실행한다. 어느 쪽이든 쓸 수 있다
- PowerShell 도구는 PowerShell 프로필을 불러오지 않으므로, 아래 로드 줄을 넣어도 그 세션에는 환경 변수가 없다. 그때는 명령마다 값을 넣는다(SKILL.md 의 사용 절)

Windows 판은 Linux 컨테이너의 PowerShell 7 에서 자격 증명 API 만 가짜로 바꿔 시험했다(저장 · 나눠 저장 · 동기화 · macOS 와의 교차 동기화).
실제 Windows(PowerShell 5.1 · 자격 증명 관리자)에서는 미검증이다.

## 설치

```
/plugin marketplace add agent-place/marketplace
/plugin install agent-keyring@agent-place
```

플러그인 없이 쓰려면 `skills/agent-keyring` 폴더를 `~/.claude/skills/` 에 복사한다.

## 환경 변수 자동 등록

셸이 시작될 때 `keyring/` 항목을 모두 환경 변수로 등록하려면 로드 줄을 추가한다.
플러그인 설치 경로는 버전마다 달라지므로, 가장 높은 버전(없으면 수동 설치 경로)을 찾아 불러온다.
이 줄이 없어도 스킬은 동작한다. 그 경우 명령마다 값을 넣는다(SKILL.md 의 사용 절).

**macOS** (`~/.zshrc`)

```zsh
() { local f=( ~/.claude/plugins/cache/*/agent-keyring/*/skills/agent-keyring/scripts/load-env.zsh(NnOn) ~/.claude/skills/agent-keyring/scripts/load-env.zsh(N) ); (( $#f )) && source $f[1] }
```

**Windows** (PowerShell 프로필. `notepad $PROFILE` 로 열어 추가)

```powershell
$ks = @(Get-ChildItem "$HOME\.claude\plugins\cache\*\agent-keyring\*\skills\agent-keyring\scripts\windows\load-env.ps1" -ErrorAction SilentlyContinue |
    Sort-Object { try { [version]$_.Directory.Parent.Parent.Parent.Parent.Name } catch { [version]'0.0' } } -Descending) +
    @(Get-Item "$HOME\.claude\skills\agent-keyring\scripts\windows\load-env.ps1" -ErrorAction SilentlyContinue)
if ($ks) { . $ks[0].FullName }
Remove-Variable ks
```

프로필 실행이 막혀 있으면 한 번 실행한다: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`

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
- 설정 폴더(`keychain-secrets`)는 처음 실행할 때 새 이름 폴더로 옮겨진다. 셸 로드 줄은 셋업을 다시 저장하면 새 블록으로 바뀐다
- 동기화 파일 형식은 그대로다. 다만 예전 버전 PC 는 예전 접두어로 다시 쓰므로, 동기화하는 PC 를 모두 2.0.0 으로 올린 뒤 각 PC 에서 옮긴다
- 1.3.0 이하의 업데이트 스크립트는 예전 경로를 보므로 새 버전을 찾지 못한다(설치본은 그대로). 위 1 로 새로 설치한다

## 셋업

Claude Code 에 "셋업해줘" 라고 요청하면 셋업 창이 뜬다. 직접 실행할 수도 있다.

```
~/.claude/plugins/cache/agent-place/agent-keyring/<버전>/skills/agent-keyring/scripts/settings.sh         # macOS
powershell -ExecutionPolicy Bypass -File <같은 폴더>\scripts\windows\settings.ps1                                 # Windows
```

- 저장 입력창 상단 오른쪽의 톱니바퀴 버튼으로도 들어간다. 셋업을 마치면 입력하던 값(암호 제외)으로 입력창이 다시 열린다
- 셸 연동(위 로드 줄을 자동으로 넣거나 뺌), 동기화 방식(비공개 git · 폴더 동기화), 자동 동기화를 고른다. 고른 방식에 맞는 칸만 보인다
- 로드 줄이 이미 있으면 셸 연동이 체크된 채로 열린다. 직접 넣은 로드 줄은 건드리지 않고, 있으면 블록을 또 넣지 않는다
- git 인증 항목은 입력하면 이름에 그 글자가 든 `keyring/` 항목만 목록에 남는다
- 동기화를 켜면 PC 마다 age 키를 만든다. age 설치: macOS `brew install age`, Windows `winget install FiloSottile.age`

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

## 동기화

여러 PC(macOS · Windows)에서 같은 항목을 쓰려면 셋업에서 동기화 방식을 고르고, Claude Code 에 "동기화해줘" 라고 요청한다.

| 방식 | 동기화 위치 | 인증 |
|---|---|---|
| 비공개 git | 저장소의 지정 브랜치 | 토큰을 `keyring/` 항목으로 저장해 셋업에서 고름 |
| 폴더 동기화 | 구글 드라이브 · iCloud Drive 데스크톱 앱이 동기화하는 로컬 폴더 | 앱 로그인 (Windows 의 iCloud 는 iCloud 앱 필요) |

- 동기화 위치에는 암호문(`secrets.json.age`)과 PC 별 공개 키(`recipients.txt`)만 올라간다. 비밀 키는 각 PC 의 OS 저장소(`keyring/KS_AGE_KEY`)에 있다
- 병합은 마지막 동기화본 기준 3방향 병합이다. 한쪽만 바뀐 항목은 그쪽을, 양쪽이 다르게 바뀐 항목은 최근 수정 값을 쓴다. 삭제도 전파한다
- 동기화 파일은 쓸 때마다 리비전 번호(`rev`)와 고유 값(`id`)을 새로 받고, 이전 `id` 를 `history` 에 남긴다. 각 PC 는 마지막으로 본 `id` 를 기억한다
- 마지막으로 본 파일과 이어지지 않는 파일(클라우드 앱이 아직 받지 않은 옛 파일, 두 PC 가 동시에 쓴 파일)은 **안전 병합**으로 처리한다. 양쪽 항목을 모두 남기고, 삭제는 그 뒤에 수정되지 않은 항목에만 반영한다
- 클라우드 충돌 사본(`secrets.json (1).age`, `secrets.json 2.age` 등)은 안전 병합으로 합친 뒤 지운다
- 마지막 동기화 기록이 있는데 동기화 파일이 없으면 멈춘다. 받지 않은 파일을 "모든 항목 삭제"로 처리하지 않기 위함이다. iCloud 가 내려 둔 파일은 먼저 받아 본다
- PC 를 추가하면: 새 PC 에서 셋업 → 동기화(공개 키만 올라감) → 기존 PC 에서 동기화(다시 암호화) → 새 PC 에서 다시 동기화
- 비공개 저장소 · 개인 폴더만 쓴다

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
| "Jira 에서 내 이슈 조회해줘" | 메모를 읽고 `JIRA_USER` · `JIRA_PW` 로 요청 |

## 비밀 값 취급

- 비밀 값은 대화로 받지 않고 입력창으로 받는다. 암호 칸은 입력이 가려진다
- macOS 는 키체인에 `security -i` 의 표준 입력으로(값은 hex 로 변환) 넘기고, Windows 는 Windows API 로 직접 저장해 프로세스 목록 · 셸 기록에 남기지 않는다
- 값은 출력 · 파일 저장하지 않는다. 확인은 길이나 종료 코드로 한다
- 메모의 제약(읽기 전용, 만료일 등)과 요청이 어긋나면 실행하지 않는다

## 한계

- OS 저장소는 로그인과 함께 열린다. 열린 동안 같은 사용자로 실행한 프로그램은 항목을 읽을 수 있다
- 환경 변수로 등록한 값은 그 셸에서 실행한 모든 프로세스가 읽을 수 있다. 토큰 권한 범위를 필요한 만큼으로 제한한다
- macOS 키체인 접근 앱에서 직접 만든 항목은 처음 읽을 때 접근 허용 창이 한 번 뜬다
- 암호에는 어떤 문자든(`"` · `\` · 줄바꿈 · 한글) 넣을 수 있다. 사용자 이름 · 웹사이트 · 메모에는 macOS `security -i` 명령 형식상 `"` · `\` 를 넣지 못한다
- 메모는 256자, 웹사이트는 256바이트까지 저장한다(Windows 자격 증명 한도. macOS 도 같은 한도를 적용해 동기화가 막히지 않게 함)
- 긴 암호는 나눠 저장한다(macOS 1,200바이트, Windows 2,560바이트 단위로 `keyring/<NAME>~2` · `~3` … 에 이어 담음). 이 스킬 밖의 도구로 항목을 직접 읽으면 첫 조각만 보인다
- 동기화는 항목 단위다. 두 PC 에서 같은 항목의 다른 칸을 동시에 고치면 최근 수정한 쪽 항목 전체가 남는다
- 시각 비교로 충돌을 가르므로 PC 시계가 크게 틀리면 오래된 값이 남을 수 있다
