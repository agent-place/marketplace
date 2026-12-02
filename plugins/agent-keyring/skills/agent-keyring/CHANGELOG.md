# agent-keyring 변경 내역

버전마다 사용자에게 보이는 변화와 올릴 때 할 일을 적는다. 새 버전이 위에 온다.
업데이트 스크립트(`update.sh` · `update.ps1`)가 이 파일에서 올린 버전 사이의 절을 골라 보여 준다.
형식: `## <버전> (<YYYY-MM-DD>)` 아래에 `- ` 줄. 올릴 때 할 일은 `- 올릴 때:` 로 시작한다.

## 2.2.0 (2026-12-02)
- 셸 시작 때 모든 항목을 환경 변수로 올리던 셸 연동을 없앴다. 값은 그 값이 필요한 명령 하나에만, 고른 칸만 넣는다
  - `with-keyring.sh NAME[:USER+PW+URL+MEMO] 명령` · `Invoke-WithKeyring NAME { ... }` · `export-env.ps1 NAME`
  - 기본 칸은 USER+PW+URL. PW 를 고르지 않으면 암호를 읽지 않는다
  - 없는 항목 · 잘못된 이름 · `KS_` 내부 항목 · 모르는 칸이면 실행하지 않고 종료 코드 44
- 예전 셸 로드 줄 정리 `clean-shell.sh` · `clean-shell.ps1`
  - 범위(시작 ~ 끝 표시)로 지우지 않고, 예전 버전이 넣은 코드와 글자까지 같은 부분만 지운다
  - 지울 때 백업 여부(`--backup` · `--no-backup`, Windows `-Backup` · `-NoBackup`)를 꼭 정한다. 셋업은 셸 설정 파일을 고치지 않고 알리기만 한다
- git 동기화 인증에 GitHub 로그인(gh, 브라우저 OAuth) 추가. 처음 설치하는 PC 도 토큰을 따로 만들지 않고 동기화할 수 있다
- 동기화 저장소의 git 설정을 전역 설정과 상관없이 고정(줄바꿈 LF · 파일 권한 무시 · 서명 끔 · 훅 건너뜀). macOS · Windows 가 같은 저장소를 써도 충돌하지 않는다
- 동기화 저장소가 공개 저장소면 올리지 않고 멈춘다
- 새 PC 승인: 새 PC 의 공개 키는 `recipients.txt` 에 올라가도 바로 받는 사람이 되지 않는다. 기존 PC 에서 기기 이름 · OS · 추가 일시를 보고 승인해야 그 PC 도 읽을 수 있다
  - `sync.sh --approve` · `--remove`, Windows `sync.ps1 -Approve` · `-Remove`. 동기화 출력에 승인 대기 · 승인된 PC 를 보여 준다
- 동기화를 쓸 때 age 가 없으면 자동 설치(macOS Homebrew, Windows winget)
- 업데이트 확인 · 적용 때 이 변경 내역을 보여 준다. 플러그인 자동 업데이트로 버전이 바뀐 뒤 처음 쓸 때도 바뀐 내용을 알린다
- 고친 것
  - macOS 동기화 git 자격 증명 도우미가 인증 항목의 사용자 이름을 명령으로 실행할 수 있던 문제 (`git-cred.sh` 로 분리)
  - Windows `export-env.ps1` 출력이 CRLF 라 Git Bash 에서 값 끝에 `\r` 이 붙던 문제
  - 입력창이 여러 줄 암호의 줄바꿈을 공백으로 바꾸던 문제
  - Windows 동기화: 콘솔 코드 페이지가 UTF-8(65001)이면 age 표준 입력 앞에 BOM 이 붙던 문제. 비밀 키를 읽지 못하거나, macOS 가 그 PC 가 쓴 동기화 파일을 읽지 못할 수 있었다
  - 창 없이 설정을 바꾸는 경로(macOS `KS_SETUP_JSON`, Windows `-Json`) 제거. 사용자 확인 없이 동기화 위치를 바꿀 수 있었다
- 올릴 때: `~/.zshrc` · PowerShell 프로필에 남은 예전 로드 줄을 `clean-shell` 로 지운다(README "2.2.0 으로 올릴 때")
- 올릴 때: `with-keyring` 첫 인자가 항목 지정으로 바뀌었다. `Import-KsEnv` 는 없어졌다(`Invoke-WithKeyring` 사용)
- 올릴 때: 동기화하는 PC 를 모두 2.2.0 으로 올린다. 2.2.0 이 쓴 동기화 파일은 승인한 PC 에만 암호화된다

## 2.1.1 (2026-12-01)
- 명령 하나에만 값을 넣는 스크립트 이름 변경: `with-env.sh` → `with-keyring.sh`, `with-env.ps1` → `with-keyring.ps1`

## 2.1.0 (2026-12-01)
- 동기화 파일 형식 version 2 (`rev` · `id` · `history` · `writer`). 이어지지 않는 원격 파일(클라우드 미반영 · 동시 쓰기)은 안전 병합으로 양쪽 항목을 남긴다
- base 가 있는데 원격 파일이 없으면 동기화를 멈춘다(받지 않은 파일을 전부 삭제로 읽던 문제)
- 클라우드 충돌 사본(`secrets.json (1).age` 등)을 합친 뒤 지운다
- 암호에 `"` · `\` · 줄바꿈 · 한글 등 어떤 문자든 넣을 수 있다. 긴 암호는 `<제목>~2` … 에 나눠 저장한다
- 메모 256자 · 웹사이트 256바이트 한도를 두 OS 에 같게 적용
- 고친 것: Windows git 자격 증명 도우미가 토큰을 돌려주지 못하던 문제

## 2.0.0 (2026-12-01)
- 이름 변경: keychain-secrets → agent-keyring (에이전트 키링). 항목 접두어 `keyring/`
- 예전 접두어 `aisecrets/` · `env/` 항목도 읽는다. `migrate.sh` · `kc.ps1 migrate` 로 옮긴다
- 올릴 때: 동기화하는 PC 를 모두 올린 뒤 각 PC 에서 옮기기를 실행한다

## 1.3.0 (2026-12-01)
- 항목 접두어를 `env/` 에서 `aisecrets/` 로 변경. 예전 항목도 읽고, 옮기기 명령 추가

## 1.2.0 (2026-12-01)
- 셋업 창 개편(`settings.sh` · `settings.ps1`), 저장 입력창에 셋업 버튼(톱니바퀴)
- 구글 드라이브 · iCloud Drive 를 폴더 동기화 하나로 합침
- git 인증 항목 입력칸에 이름 검색

## 1.1.0 (2026-11-30)
- 업데이트 기능(`update.sh` · `update.ps1`). 수동 설치는 최신본으로 바꾸고 이전 버전을 백업, 플러그인 설치는 `/plugin` 업데이트를 안내

## 1.0.1 (2026-11-26)
- macOS 입력창에서 ⌘C · ⌘V 등 편집 단축키 지원
- Windows(자격 증명 관리자) 지원, macOS 의 Python 의존 제거
- 셋업 창(셸 연동 · 동기화 방식 · age 키)
- PC 간 동기화(age 암호화, 3방향 병합, git · 폴더)

## 1.0.0 (2026-11-26)
- 첫 버전 (keychain-secrets): macOS 키체인 항목을 `<NAME>_USER` · `_PW` · `_URL` · `_MEMO` 환경 변수로 쓰는 스킬
