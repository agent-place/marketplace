# agent-place marketplace

AI 에이전트(Claude Code · Codex · Gemini CLI · Antigravity)용 범용 스킬 모음이다.
스킬마다 플러그인 하나로 묶어 두어, 플러그인 설치를 지원하는 에이전트에서는 필요한 스킬만 골라 설치한다.

## 설치

### Claude Code

마켓플레이스를 한 번 추가한 뒤, 원하는 스킬의 플러그인을 설치한다.

```
/plugin marketplace add agent-place/marketplace
/plugin install agent-keyring@agent-place
```

업데이트는 `/plugin` 메뉴의 Marketplaces 에서 받는다.

### Codex

```
codex plugin marketplace add agent-place/marketplace
```

Codex 를 실행한 뒤 `/plugins` 메뉴에서 설치한다.
업데이트는 `codex plugin marketplace upgrade agent-place` 를 실행한 뒤 `/plugins` 에서 받는다.

### Gemini CLI · Antigravity · 그 밖의 에이전트

마켓플레이스를 한꺼번에 추가하는 방법이 없어 스킬마다 설치한다. 명령은 아래 스킬 목록에서 각 스킬 README 의 설치 절을 본다.

## 스킬 목록

| 스킬 | 설명 | 환경 |
|---|---|---|
| [google-gemini](plugins/google-gemini/README.md) · [설치](plugins/google-gemini/README.md#3-설치) | Google 계정의 Gemini 웹 채팅 · Gemini Notebook(NotebookLM) · Antigravity(agy) 를 셸 명령으로 조회 · 연동 · 제어하는 스킬. 노트북 소스 마크다운 추출, 노트북으로 새 프로젝트 만들기, agy 대화 이어 쓰기 포함 | Windows (macOS · 리눅스 미검증, ego-browser · agy 필요) |
| [agent-keyring](plugins/agent-keyring/README.md) (에이전트 키링) · [설치](plugins/agent-keyring/README.md#2-설치) | AI 가 로그인 자동화(터미널 · 브라우저 · 앱)에서 아이디 · 암호 · 토큰을 대화에 드러내지 않고 꺼내 쓰는 스킬. 값은 macOS 키체인 · Windows 자격 증명 관리자에만 두고, 입력을 처리하는 명령 하나에만 넣는다. 입력창 저장, PC 간 암호화 동기화(비공개 git · 폴더), 업데이트 포함 | macOS · Windows |
