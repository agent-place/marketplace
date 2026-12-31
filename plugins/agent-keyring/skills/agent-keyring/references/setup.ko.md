# 셋업 (Bitwarden · 동기화 폴더)

`$D` 는 스킬 폴더의 `scripts/`, `$PS` 는 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File` 이다(SKILL.ko.md 첫머리). 비밀 값은 출력 · 기록하지 않는다.

동기화는 선택이다. 연결하지 않으면 키링은 OS 저장소만 쓰고 동기화하지 않는다. 대상은 둘이고, 하나만 또는 둘 다 연결할 수 있다.
- Bitwarden: OS 저장소와 Bitwarden 금고의 `keyring` 폴더를 양방향으로 맞춘다. 인터넷 PC · 폰 사이 전달. 무료 계정 · 유료 계정 · 자체 호스팅(Vaultwarden 등) 모두 쓸 수 있다
- 동기화 폴더: 기기마다 암호화 파일(`<기기 이름>.keyring`)을 폴더에 쓰고, 폴더의 다른 기기 파일을 읽어 맞춘다. 인터넷이 닿지 않는 내부망 PC 용. 파일은 사용자가 옮긴다(USB · 망연계 · 동기화 프로그램)
- 둘 다 연결한 인터넷 PC 가 두 대상을 잇는다. 규칙은 `references/sync.ko.md`

## 셋업 창
"셋업해줘", "Bitwarden 연결해줘", "폴더 동기화 연결해줘", "내부망 PC 연결", "동기화 설정" 같은 요청에 셋업 창을 띄운다. 창이 받는 값은 대화로 받지 않는다. timeout 을 넉넉히(300000) 준다.
```bash
osascript -l JavaScript $D/bw.js setup           # macOS
$PS $D/windows/kc.ps1 setup                      # Windows
node $D/linux/keyring.js setup                   # 리눅스 (터미널 화면 입력창, references/linux.ko.md)
```
- 저장 입력창 상단 오른쪽의 톱니바퀴 버튼으로도 셋업 창에 들어간다
- 창 제목은 "키링 동기화" 이고 Bitwarden 탭 · 폴더 탭으로 나뉜다. 폴더만 연결된 PC 는 폴더 탭, 그 밖에는 Bitwarden 탭으로 열린다
  - 폴더 동기화를 요청했는데 Bitwarden 탭으로 열리면 사용자에게 폴더 탭으로 옮기라고 안내한다. 리눅스는 커서가 탭 머리줄에 있을 때 ←/→ 로 바꾼다
- [저장] 은 지금 탭만 저장 · 연결한다. [해지] 는 연결된 탭에만 보이고 그 대상만 끊는다(`references/sync.ko.md` 의 "상태 · 연결 해지")
- 연결된 탭의 암호 칸은 비어 있다. 비운 채 저장하면 나머지 칸만 바꾼다
- 탭 아래 상태 줄: 마지막 동기화 시각(Bitwarden `12-15 10:46 동기화`, 폴더 `12-15 10:46 동기화 / 기기 2대`), 연결 전이면 `연결 안 됨`

### Bitwarden 탭
- 서버 주소: 기본 `https://vault.bitwarden.com`. 유럽 서버는 `https://vault.bitwarden.eu`, 자체 호스팅은 그 주소(`https://` 만)
- client_id · client_secret: Bitwarden 웹 금고의 설정 > 보안 > 키 > API 키 보기에서 받는 개인 API 키. 창 위쪽에 그 화면 링크가 있다
- 마스터 암호: 사용자 키를 풀 때만 쓰고 저장하지 않는다
- 저장하면 잠금을 풀고 금고를 받은 뒤 폴더 선택 창으로 이어진다. 그 다음 "동기화해줘" 와 같이 `references/sync.ko.md` 의 동기화를 실행해 처음 동기화를 마친다
- 결과 줄 `잠금 해제했습니다: <계정> (keyring 폴더 항목 N개)` 를 사용자에게 알린다
- "마스터 암호가 맞지 않습니다"(종료 코드 5), "Bitwarden 로그인에 실패했습니다"(API 키 오류)는 그대로 알리고 창을 다시 띄운다

### 폴더 탭
- 폴더: 기본 `~/agent-keyring`(Windows `%USERPROFILE%\agent-keyring`). [선택...](macOS · Windows)으로 고르거나 직접 적는다. 없으면 저장할 때 만든다
- 기기 이름: 컴퓨터 이름이 미리 채워진다. 이 PC 파일 이름이 된다(`<기기 이름>.keyring`, 영문 · 숫자 · `.` · `_` · `-` 밖의 글자는 `_`)
- 동기화 암호: 12자 이상. 저장하지 않는다(폴더 키를 감싸는 데만 씀)
- 암호 확인: 폴더에 `.keyring` 파일이 없을 때만 보인다(처음 연결하는 PC 가 새 동기화 암호를 정함). 경로를 직접 적었으면 [저장] 때 칸을 보이고 창을 유지한다
- 폴더에 파일이 있으면 그 파일로 동기화 암호를 검증한다. 틀리면 칸을 오류로 표시하고 창을 유지한다
- 저장하면 연결하고 첫 동기화를 한다. 결과 줄을 그대로 알린다
  - `폴더 동기화를 연결했습니다: ~/agent-keyring (기기 이름 MacBook-Pro, 새 동기화 암호)` 또는 `(…, 폴더에 있는 파일의 동기화 암호)`
  - 그 다음 줄은 첫 동기화 결과(`references/sync.ko.md`). 실패하면 `첫 동기화 종료 코드: N` 도 나온다
- 칸 오류 줄: `동기화 암호는 12자 이상이어야 합니다`, `암호 확인이 동기화 암호와 다릅니다`, `동기화 암호가 맞지 않습니다`, `폴더에 같은 이름의 다른 기기 파일이 있습니다: <파일>. 기기 이름을 바꾸십시오.`(대소문자만 달라도 같은 이름), `폴더를 만들지 못했습니다: <경로> (<이유>)`, `폴더가 아닙니다: <경로>`
- 연결된 PC 에서 동기화 암호를 비우고 폴더 · 기기 이름만 바꾸면 `폴더 동기화 설정을 바꿨습니다: <경로> (기기 이름 <이름>)`. 기기 이름을 바꾸면 새 이름 파일을 쓴 뒤 예전 이름의 이 PC 파일을 지운다(`예전 이름의 이 PC 파일을 폴더에서 지웠습니다: <파일>`)
- 동기화 암호는 새 PC 를 연결할 때만 필요하다. 사용자에게 Bitwarden 항목 하나로 보관해 두기를 권한다
- 첫 PC 연결 뒤 다른 PC 를 연결하려면, 먼저 첫 PC 의 파일을 그 PC 의 폴더로 옮기게 안내한다. 빈 폴더로 먼저 연결하면 새 동기화 암호가 생겨 두 PC 파일이 서로 건너뛰어진다
- 명령 `bw.js folder-connect` · `keyring.js folder connect` · `kc.ps1 folder-connect` 는 표준 입력 JSON 으로 동기화 암호를 받는다. 셋업 창 · 시험용이다. AI 는 동기화 암호를 대화로 받아 넘기지 않고 셋업 창을 띄운다

## 폴더 선택
셋업에 이어 뜨고, 셋업 창 Bitwarden 탭의 `동기화 폴더` [선택...](연결된 경우만 보임)으로도 연다. "동기화할 폴더 바꿔줘" 요청에는 아래 명령으로 띄운다.
```bash
osascript -l JavaScript $D/bw.js folders         # macOS
$PS $D/windows/kc.ps1 folders                    # Windows
node $D/linux/keyring.js bitwarden folders       # 리눅스
```
- `keyring` 폴더는 기본값이며 늘 동기화한다(읽기 · 쓰기). 고른 다른 폴더는 읽기 전용 사본이다(`references/sync.ko.md` 의 "다른 폴더")
- 고른 폴더는 설정 파일의 `bitwarden.extraFolders` 에 적힌다. 바꾼 뒤 동기화하면 반영된다

## 저장하는 값과 위치
| 값 | 위치 |
|---|---|
| 개인 API 키 | OS 저장소 `keyring/KS_BW_API` (사용자 이름 = client_id, 암호 = client_secret) |
| 사용자 키(마스터 암호로 푼 금고 키) | OS 저장소 `keyring/KS_BW_KEY` |
| 접근 토큰(만료 전까지) | OS 저장소 `keyring/KS_BW_TOKEN` |
| 서버 주소 · 기기 ID · 고른 폴더 | 설정 파일 `bitwarden` 부분 |
| 금고 사본(암호문 그대로) · 동기화 기준(ID · 수정 시각 · 값 해시) | 설정 폴더 `bitwarden/vault.json` · `base.json` |
| 폴더 키(사용자 이름 = 키 ID, 암호 = 키) | OS 저장소 `keyring/KS_FOLDER_KEY` |
| 폴더 경로 · 기기 이름 · 기기 ID | 설정 파일 `folder` 부분(해지하면 경로만 지움) |
| 원래 수정 시각 기록부(항목별 기록 직후 수정 시각 · 원래 수정 시각 · 읽기 전용 표시) | 설정 폴더 `orig.json` |
| 감싼 폴더 키 · 이 PC 파일 사본 · 기기 파일별 병합 기준(순번 · 값 해시) · 마지막으로 읽은 파일(수정 시각 · 크기) | 설정 폴더 `folder/lock.json` · `self.keyring` · `base/<기기 ID>.json` · `last-in` |

- 평문 값은 위 설정 폴더 파일에 두지 않는다(폴더 파일 · `self.keyring` 은 폴더 키로 암호화)
- 마스터 암호는 저장하지 않는다. 마스터 암호를 바꿔도 사용자 키는 같으므로 다시 잠금을 풀 필요가 없다
  - 계정 암호화 키를 교체(Rotate)하면 다음 동기화가 "저장된 사용자 키로 금고를 풀지 못했습니다"(종료 코드 4)로 멈춘다. 셋업 창에서 다시 잠금을 푼다
  - API 키를 교체하면 "Bitwarden 로그인에 실패했습니다" 로 멈춘다. 셋업 창에 새 API 키를 넣는다
- `KS_` 로 시작하는 이름은 스킬 내부용이다. 목록 · 환경 변수 · 동기화 대상이 아니고, 사용자 항목 이름으로 쓰지 않는다
- 설정 파일(비밀 없음): macOS · 리눅스 `~/.config/agent-keyring/config.json`, Windows `%APPDATA%\agent-keyring\config.json`

## 지원 범위
- 공식 `bw` CLI 와 노드를 쓰지 않는다. macOS 는 JXA(CommonCrypto · URLSession), Windows 는 PowerShell 과 처음 실행 때 컴파일해 두는 `ks.cs`, 리눅스는 node 로 직접 통신한다
- 암호화: Bitwarden 의 예전 형식(AES-256-CBC + HMAC-SHA256)과 v2 형식(COSE, XAES-256-GCM)을 모두 읽고 쓴다
- KDF: PBKDF2-SHA256 · Argon2id. Argon2id 잠금 해제는 수 초 걸린다(macOS 약 2.5초, 실측)
- 개인 금고만 다룬다. 조직(Organization) 항목은 동기화하지 않는다
- Bitwarden 셋업 · 동기화에는 네트워크가 필요하다. 목록 · 저장 · 사용은 오프라인에서도 OS 저장소로 된다
- 폴더 파일: 폴더 키(256비트)로 본문을 AES-256-GCM 암호화. 폴더 키는 동기화 암호에서 Argon2id(t=3, m=64 MiB, p=4)로 만든 키로 감싸 모든 기기 파일 머리말에 둔다. 머리말에는 항목 이름 · 값이 없다
- 폴더 동기화는 네트워크를 쓰지 않는다. 세 OS 가 같은 파일 형식을 읽고 쓴다
