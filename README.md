# agent-place marketplace

Claude Code 용 범용 스킬 모음이다.
스킬마다 플러그인 하나로 등록되어 있어 필요한 것만 골라 설치한다.

## 설치

Claude Code 에서 마켓플레이스를 한 번 추가한 뒤, 원하는 플러그인을 설치한다.

```
/plugin marketplace add agent-place/marketplace
/plugin install agent-keyring@agent-place
```

업데이트는 `/plugin` 메뉴의 Marketplaces 에서 받는다.

## 플러그인 목록

| 플러그인 | 설명 | 환경 |
|---|---|---|
| [agent-keyring](plugins/agent-keyring/README.md) (에이전트 키링) | macOS 키체인 · Windows 자격 증명 관리자에 비밀 값을 `keyring/<NAME>` 항목으로 저장하고, 값이 필요한 명령 하나에만 필요한 칸(`<NAME>_USER` · `<NAME>_PW` 등)을 넣어 쓰는 스킬. 입력창 저장, PC 간 암호화 동기화(비공개 git · 폴더), 업데이트 포함 | macOS · Windows |

`agent-keyring` 은 2.0.0 에서 `keychain-secrets` 의 이름을 바꾼 것이다. 옮기는 방법은 [플러그인 README](plugins/agent-keyring/README.md) 참고.
