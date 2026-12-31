# agent-place marketplace

**한국어** | [English](README.en.md)

AI 에이전트(Claude Code · Codex · Gemini CLI · Antigravity)용 범용 스킬 모음입니다.

플러그인 설치를 지원하는 에이전트에서 필요한 스킬만 골라 설치할 수 있도록 스킬마다 플러그인 하나로 묶었습니다.

## 설치

### Claude Code

마켓플레이스를 한 번 추가한 뒤, 원하는 스킬의 플러그인을 설치해 주시기 바랍니다.

```
/plugin marketplace add agent-place/marketplace
/plugin install agent-keyring@agent-place
```

업데이트는 `/plugin` 메뉴의 Marketplaces 에서 받습니다.

### Codex

```
codex plugin marketplace add agent-place/marketplace
```

Codex 를 실행한 뒤 `/plugins` 메뉴에서 설치해 주시기 바랍니다.

업데이트는 `codex plugin marketplace upgrade agent-place` 를 실행한 뒤 `/plugins` 에서 받습니다.

### Gemini CLI · Antigravity · 그 밖의 에이전트

마켓플레이스를 한꺼번에 추가하는 방법이 없으므로, 아래 스킬 목록에서 각 스킬 README 의 설치 절을 참고해 스킬마다 설치해 주시기 바랍니다.

## 스킬 목록

| 스킬 | 설명 | 환경 |
|---|---|---|
| [agent-keyring](plugins/agent-keyring/README.md) (에이전트 키링) · [설치](plugins/agent-keyring/README.md#2-설치) | AI 가 로그인 자동화(터미널 · 브라우저 · 앱)에서 아이디 · 암호 · 토큰을 대화에 드러내지 않고 꺼내 쓰는 스킬<br>값은 OS 저장소(키체인 · 자격 증명 관리자 · Secret Service)에만 두고, 입력을 처리하는 명령 하나에만 넣음<br>입력창 저장, Bitwarden 동기화(PC · 폰), 내부망 PC 용 암호화 폴더 동기화, Touch ID · PIN 잠금과 폰 지문 승인 해제, `.env` 옮기기 포함 | macOS · Windows · 리눅스(Termux 포함) |
