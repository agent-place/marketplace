# Bitwarden 동기화

`$D` 는 스킬 폴더의 `scripts/`, `$PS` 는 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File` 이다(SKILL.md 첫머리). 비밀 값은 출력 · 기록하지 않는다.

키링의 항목은 늘 OS 저장소(macOS 키체인 · Windows 자격 증명 관리자 · 리눅스 Secret Service 또는 암호화 파일)에 있다.
Bitwarden 을 연결하면 OS 저장소와 Bitwarden 금고를 양방향으로 맞춰 PC 사이에 항목을 전달한다. 연결하지 않으면 동기화 없이 OS 저장소만 쓴다.
연결은 `references/setup.md` 의 "Bitwarden 셋업" 을 따른다.

## 동기화 실행
"동기화해줘" 요청에 실행한다. timeout 을 넉넉히(180000) 준다.
```bash
$D/sync.sh                          # macOS
$PS $D/windows/sync.ps1             # Windows
node $D/linux/keyring.js sync       # 리눅스
```
- 첫 줄은 요약이다: `동기화했습니다: 올림 N, 받음 N, 키체인에서 지움 N, Bitwarden 휴지통 N, 충돌 N, 실패 N (항목 N개)`
  - Windows 는 "자격 증명 관리자에서 지움", 리눅스는 "바탕 저장소에서 지움" 으로 나온다
- 그 아래 줄(충돌, 되돌림, 다시 올림, 실패, 뺀 항목)은 사용자에게 그대로 알린다
- 종료 코드: 0 성공, 1 실패(일부 항목 실패 포함), 2 오프라인, 4 잠금 해제 필요(셋업에서 마스터 암호 입력), 5 마스터 암호 틀림
- 결과는 매번 설정 폴더의 `last-sync.log` 에 남는다(끝 줄 `== 결과: 종료 코드 N · <UTC 시각> ==`). 목록이 이 기록을 읽어 알린다
- 오프라인이어도 저장 · 이름 변경 · 삭제 · 사용은 OS 저장소에서 그대로 된다. 다음 동기화 때 Bitwarden 에 반영된다

## 맞추는 규칙
대상은 Bitwarden 금고의 `keyring` 폴더 항목이다(셋업에서 고른 다른 폴더는 아래 "다른 폴더"). 항목 이름은 `keyring/NAME` 이다.
설정 폴더의 `bitwarden/base.json` 에 마지막으로 맞춘 상태(Bitwarden 항목 ID, 수정 시각, 값 해시)를 두고 양쪽과 비교한다. 평문 값은 두지 않는다.

| OS 저장소 | Bitwarden | 처리 |
|---|---|---|
| 바뀜 | 그대로 | Bitwarden 에 올린다 |
| 그대로 | 바뀜 | OS 저장소에 쓴다 |
| 바뀜 | 바뀜 | 값이 같으면 그대로. 다르면 최근 수정 쪽을 남긴다(`충돌:` 줄). 진 Bitwarden 값은 Bitwarden 의 암호 기록에 남는다 |
| 새 항목 | 없음 | Bitwarden 에 만든다 |
| 없음 | 새 항목 | OS 저장소에 만든다 |
| 지움 | 그대로 | Bitwarden 휴지통으로 옮긴다(Bitwarden 앱에서 30일 안에 되살릴 수 있다) |
| 그대로 | 지움 | OS 저장소에서 지운다 |
| 지움 | 바뀜 | Bitwarden 값으로 다시 만든다 |
| 바뀜 | 지움 | Bitwarden 에 다시 올린다 |

- 올린 뒤에는 Bitwarden 값을 다시 받아 확인한다. 값이 다르면 `실패: NAME Bitwarden 에 올렸지만 값이 반영되지 않았습니다` 줄을 내고(종료 코드 1) OS 저장소 값은 그대로 둔다. 다음 동기화가 다시 올린다
- 기준과 수정 시각이 같은데 Bitwarden 값이 기준과 다르면(3.0.3 이하에서 올린 수정이 반영되지 않은 경우) OS 저장소 값을 다시 올리고 `Bitwarden 에 반영되지 않았던 수정을 다시 올렸습니다: NAME` 줄을 낸다
- 처음 동기화하는 PC 는 기준이 없다. 값이 같은 항목은 기준만 만들고, 한쪽에만 있는 항목은 다른 쪽에 만들고, 값이 다른 항목은 최근 수정 쪽을 남긴다
- Bitwarden `keyring` 폴더에서 이름 규칙(`keyring/` 뒤 영문 대문자 · 숫자 · `_`)에 맞지 않는 항목은 동기화하지 않고 개수를 알린다
- 같은 이름이 여럿이면 그 이름은 동기화하지 않고 알린다. 사용자에게 Bitwarden 앱에서 하나만 남기라고 안내한다
- 서버 암호문 검증(MAC · AES-GCM)에 실패하면 동기화를 멈춘다(종료 코드 1). OS 저장소의 값은 바뀌지 않는다. 사용자에게 그대로 알린다
- Bitwarden 의 다른 칸(TOTP, 추가 URI, 사용자 지정 필드, 첨부)은 동기화하지 않고, 키링이 고칠 때도 그대로 둔다

## 다른 폴더 (읽기 전용)
셋업의 폴더 선택에서 고른 다른 폴더(예: 회사 공유 폴더 `Work`)는 Bitwarden 에서 OS 저장소로만 내려받는 사본이다.
- 이름은 Bitwarden 항목 이름을 대문자 · `_` 로 바꾼 것이다(`github.com` -> `GITHUB_COM`). 영문 · 숫자가 없으면 `ITEM_<ID 앞 8자리>`
- `keyring` 폴더 항목과 이름이 겹치면 `keyring` 폴더가 우선이고, 다른 폴더 항목에는 `_2`, `_3` 을 붙인다
- 사본을 OS 저장소에서 고치면 다음 동기화가 Bitwarden 값으로 되돌리고 `읽기 전용(<폴더>) 항목이라 Bitwarden 값으로 되돌렸습니다` 줄을 낸다. 고치려면 Bitwarden 앱에서 고친다
- 폴더를 선택에서 빼거나 Bitwarden 에서 항목이 빠지면 OS 저장소의 사본을 지운다
- 사본과 같은 이름의 항목이 이미 OS 저장소에 있으면(사용자가 만든 항목) 덮어쓰지 않고 `이름이 겹쳐 … 받지 않았습니다` 를 알린다

## 자동 동기화 · 자동 받기
Bitwarden 이 연결돼 있으면 따로 요청하지 않아도 동기화한다. 설정 파일의 `"autoSync": false` 로 끌 수 있다.
- 자동 동기화: 저장 · 칸 고치기 · 이름 변경 · 삭제(가져오기 · 옮기기 포함) 뒤 동기화를 실행하고 끝날 때까지 기다린다. 출력 끝의 `== 자동 동기화 ==` 아래가 그 결과다
  - 실패 · 충돌 줄은 "동기화해줘" 결과와 같이 알린다. 동기화가 실패해도 저장 · 이름 변경 · 삭제는 끝난 것이다. 종료 코드는 그 작업의 결과다
- 자동 받기: 목록 · `with-keyring` 이 다른 PC 의 변경을 먼저 받는다
  - 목록: 마지막 동기화가 하루보다 오래됐으면 동기화한 뒤 목록을 낸다
  - 찾는 항목이 없을 때(주소가 맞는 항목이 없음 · `with-keyring` 의 없는 항목): 마지막 동기화가 1시간보다 오래됐으면 동기화하고 한 번 더 찾는다
  - 찾는 항목이 이 PC 에 있으면 기다리지 않고 뒤에서 동기화한다(`뒤에서 받고 있습니다`)
  - 15초까지 기다린다. 넘기면 목록은 그대로 내고 동기화는 뒤에서 마친다(결과는 다음 목록 때 알림)
  - 결과는 `== 자동 받기 ==` 아래에 나온다(macOS · 리눅스는 표준 오류)
  - 그 안에 다른 PC 의 새 항목이 필요하면 "동기화해줘" 로 바로 맞춘다
- 목록 알림 `[agent-keyring 알림] Bitwarden 과 동기화하지 못했습니다 (<시각>): <사유>` 는 마지막 동기화가 실패했다는 뜻이다
  - 사유를 사용자에게 전한다. 잠금 해제 필요 · API 키 오류면 `references/setup.md` 의 셋업을, 오프라인이면 다음 동기화를 안내한다

## 상태 · 폴더 · 연결 해지
```bash
osascript -l JavaScript $D/bw.js status        # macOS: 서버 · 계정 · 잠금 해제 여부 · 동기화한 항목 수 · 마지막으로 받은 시각
osascript -l JavaScript $D/bw.js folders       # macOS: 동기화할 폴더 선택 창
osascript -l JavaScript $D/bw.js disconnect    # macOS: 연결 해지
$PS $D/windows/kc.ps1 status                   # Windows
$PS $D/windows/kc.ps1 folders                  # Windows (창). kc.ps1 folders Work,Team 은 창 없이 그 폴더로
$PS $D/windows/kc.ps1 disconnect               # Windows
node $D/linux/keyring.js bitwarden status      # 리눅스 (folders · disconnect 도 같은 형식)
```
- 연결 해지는 사용자가 요청할 때만 실행한다. 이 PC 의 내부 항목(API 키, 사용자 키, 접근 토큰), 금고 사본, 기준, 설정의 `bitwarden` 부분을 지운다
  - OS 저장소의 항목과 Bitwarden 금고의 항목은 그대로 남는다. 해지한 뒤에는 동기화 없이 OS 저장소만 쓴다
  - API 키를 더 쓰지 않으려면 Bitwarden 웹 금고에서 API 키를 교체(Rotate)하라고 안내한다
- 셋업 창의 "연결 해지" 버튼도 같다

## 2.x 동기화(age · git · 폴더)에서 옮기기
3.0.0 부터 age · git · 폴더 동기화, PC 승인, GitHub 로그인은 지원하지 않는다. PC 사이 전달은 Bitwarden 이 맡는다.
- 각 PC 의 OS 저장소 항목은 그대로 남는다. PC 마다 Bitwarden 을 셋업하고 동기화하면 처음 동기화 규칙대로 합쳐진다
- 예전 동기화 저장소 · 폴더의 `secrets.json.age` 와 `recipients.txt`, 내부 항목 `keyring/KS_AGE_KEY` · `KS_GH_TOKEN` · `KS_GIT_TOKEN` 은 더 쓰지 않는다
  - 지우기 전에 모든 PC 가 Bitwarden 으로 동기화했는지 확인한다. 사용자 확인 없이 지우지 않는다
