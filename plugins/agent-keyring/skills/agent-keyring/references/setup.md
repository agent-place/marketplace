# Bitwarden 셋업

`$D` 는 스킬 폴더의 `scripts/`, `$PS` 는 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File` 이다(SKILL.md 첫머리). 비밀 값은 출력 · 기록하지 않는다.

Bitwarden 연결은 선택이다. 연결하지 않으면 키링은 OS 저장소만 쓰고 동기화하지 않는다.
연결하면 OS 저장소와 Bitwarden 금고의 `keyring` 폴더를 양방향으로 맞춘다(`references/sync.md`). 무료 계정 · 유료 계정 · 자체 호스팅(Vaultwarden 등) 모두 쓸 수 있다.

## 셋업 창
"셋업해줘", "Bitwarden 연결해줘", "동기화 설정" 같은 요청에 셋업 창을 띄운다. 창이 받는 값은 대화로 받지 않는다. timeout 을 넉넉히(300000) 준다.
```bash
osascript -l JavaScript $D/bw.js setup           # macOS
$PS $D/windows/kc.ps1 setup                      # Windows
node $D/linux/keyring.js setup                   # 리눅스 (터미널 화면 입력창, references/linux.md)
```
- 저장 입력창 상단 오른쪽의 톱니바퀴 버튼으로도 셋업 창에 들어간다
- 창의 칸
  - 서버 주소: 기본 `https://vault.bitwarden.com`. 유럽 서버는 `https://vault.bitwarden.eu`, 자체 호스팅은 그 주소(`https://` 만)
  - client_id · client_secret: Bitwarden 웹 금고의 설정 > 보안 > 키 > API 키 보기에서 받는 개인 API 키. macOS 창은 그 화면 링크를 보여 준다. 다른 OS 는 사용자에게 그 경로를 안내한다
  - 마스터 암호: 사용자 키를 풀 때만 쓰고 저장하지 않는다
- 저장하면 잠금을 풀고 금고를 받은 뒤 폴더 선택 창으로 이어진다. 그 다음 "동기화해줘" 와 같이 `references/sync.md` 의 동기화를 실행해 처음 동기화를 마친다
- 결과 줄 `잠금 해제했습니다: <계정> (keyring 폴더 항목 N개)` 를 사용자에게 알린다
- "마스터 암호가 맞지 않습니다"(종료 코드 5), "Bitwarden 로그인에 실패했습니다"(API 키 오류)는 그대로 알리고 창을 다시 띄운다
- 셋업 창의 "연결 해지" 버튼은 이 PC 의 연결만 끊는다(`references/sync.md` 의 "상태 · 폴더 · 연결 해지")

## 폴더 선택
셋업에 이어 뜨고, "동기화할 폴더 바꿔줘" 요청에도 띄운다.
```bash
osascript -l JavaScript $D/bw.js folders         # macOS
$PS $D/windows/kc.ps1 folders                    # Windows
node $D/linux/keyring.js bitwarden folders       # 리눅스
```
- `keyring` 폴더는 늘 동기화한다(읽기 · 쓰기). 고른 다른 폴더는 읽기 전용 사본이다(`references/sync.md` 의 "다른 폴더")
- 고른 폴더는 설정 파일의 `bitwarden.extraFolders` 에 적힌다. 바꾼 뒤 동기화하면 반영된다

## 저장하는 값과 위치
| 값 | 위치 |
|---|---|
| 개인 API 키 | OS 저장소 `keyring/KS_BW_API` (사용자 이름 = client_id, 암호 = client_secret) |
| 사용자 키(마스터 암호로 푼 금고 키) | OS 저장소 `keyring/KS_BW_KEY` |
| 접근 토큰(만료 전까지) | OS 저장소 `keyring/KS_BW_TOKEN` |
| 서버 주소 · 기기 ID · 고른 폴더 | 설정 파일 `bitwarden` 부분 |
| 금고 사본(암호문 그대로) · 동기화 기준(ID · 수정 시각 · 값 해시) | 설정 폴더 `bitwarden/vault.json` · `base.json` |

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
- 셋업 · 동기화에는 네트워크가 필요하다. 목록 · 저장 · 사용은 오프라인에서도 OS 저장소로 된다
