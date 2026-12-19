# google-gemini 사용자 설명서

google-gemini 는 AI 에이전트가 사용자 Google 계정의 세 가지 서비스를 셸 명령으로 조회 · 연동 · 제어하게 하는 스킬이다.

- Gemini 웹 채팅(gemini.google.com): 채팅 · Gem 목록, 대화 읽기, 메시지 보내기, 생성 이미지 받기
- Gemini Notebook · NotebookLM(notebook.google.com): 노트북 · 소스 목록, 소스 원문 마크다운 추출, 원본 Google Docs 링크, 노트북으로 새 프로젝트 만들기, 질문, 소스 추가, 스튜디오 결과물 생성 · 조회
- Antigravity(agy CLI): 프로젝트 · 대화 목록, 대화 읽기, 기존 프로젝트 · 대화에 이어서 작업 보내기

명령은 모두 `scripts/gg.mjs` 하나로 실행한다. Claude Code, Codex, Antigravity, Orca 워커 등 셸 명령을 실행할 수 있는 에이전트가 함께 쓴다.

## 목차

1. [동작 방식](#1-동작-방식)
2. [준비](#2-준비)
3. [설치](#3-설치)
4. [명령](#4-명령)
5. [보안과 제약](#5-보안과-제약)

## 1. 동작 방식

- **Gemini · Notebook**: 공개 API 가 개인 계정의 채팅 · 노트북을 열어 주지 않는다. Gemini API 는 새 대화만 만들 수 있고, NotebookLM Enterprise API 는 Google Cloud 조직 계정용이다. 그래서 ego-browser 에 로그인된 세션에서 웹 화면이 쓰는 내부 요청(batchexecute)을 불러 목록 · 원문을 읽는다. 질문 입력, 파일 올리기, 스튜디오 버튼처럼 화면에서만 되는 일은 화면을 조작하고, 결과는 다시 내부 요청으로 읽는다
- **Antigravity**: 브라우저를 쓰지 않는다. `~/.gemini/config/projects` 의 프로젝트 정의, `conversation_summaries.db` 의 대화 목록, 대화별 `transcript.jsonl` 을 읽고, 작업은 `agy -p` 로 보낸다
- **작업 탭**: 명령마다 ego-browser 에 `google-gemini <작업> <번호>` 공간을 만들고, 끝나면 `task.finish` 로 닫는다. 사용자가 연 탭은 닫지 않는다
- **위임 레지스트리**: `gemini send --topic`, `agy send --topic`, `notebook import` 는 `~/.claude/delegation/registry.json` 에 워크스페이스별 Antigravity 프로젝트 · 주제별 대화 · Gemini 채팅 · 노트북을 기록해 다음에 이어 쓴다(delegate 스킬과 같은 파일 · 형식)

## 2. 준비

| 항목 | 용도 |
|---|---|
| Node.js 22.5 이상 | CLI 실행, agy 대화 목록(node:sqlite) |
| ego-browser(ego lite) | Gemini · Notebook 명령. 브라우저에서 Google 계정에 로그인해 둔다 |
| agy CLI | Antigravity 명령. Antigravity 앱 · IDE 와 로그인을 함께 쓴다 |

ego-browser 를 PATH 에서 찾지 못하면 `~/.local/share/ego/active_version_dir/ego-browser` 를 쓴다. 다른 곳이면 환경 변수 `EGO_BROWSER` 에 경로를 넣는다. agy 는 `AGY_BIN` 으로 바꿀 수 있다.

## 3. 설치

### Claude Code

```
/plugin marketplace add agent-place/marketplace
/plugin install google-gemini@agent-place
```

### Codex

```
codex plugin marketplace add agent-place/marketplace
```

Codex 를 실행한 뒤 `/plugins` 메뉴에서 google-gemini 를 설치한다.

### 여러 에이전트에 한꺼번에 (로컬 링크)

저장소를 받은 뒤 설치 스크립트를 실행한다. 스킬 폴더를 `~/.agents/skills/google-gemini` 에 한 벌 복사하고(설치본), 다른 에이전트의 스킬 폴더는 그 설치본을 가리키는 링크로 만든다(Windows 는 정션). 저장소를 받아 새 버전이 오면 같은 명령을 다시 실행해 설치본을 갱신한다.

```
git clone https://github.com/agent-place/marketplace.git
node marketplace/plugins/google-gemini/skills/google-gemini/scripts/install.mjs
```

| 위치 | 종류 | 읽는 에이전트 |
|---|---|---|
| `~/.agents/skills/google-gemini` | 설치본(복사, `.installed-from` 에 원본 경로) | Codex, Orca 등 `.agents` 규칙을 따르는 에이전트 |
| `~/.claude/skills/google-gemini` | 링크 → 설치본 | Claude Code (Orca 의 Claude 워커 포함) |
| `~/.codex/skills/google-gemini` | 링크 → 설치본 | Codex (`~/.codex` 가 있을 때만) |
| `~/.gemini/config/skills/google-gemini` | 링크 → 설치본 | Antigravity (agy · IDE) |
| `~/.gemini/antigravity-cli/skills/google-gemini` | 링크 → 설치본 | Antigravity CLI |

- 저장소 폴더를 바로 링크하지 않는 까닭: Antigravity 는 실제 경로가 홈 폴더 밖(예: `D:\`)인 스킬 링크를 건너뛴다(2026-12 확인)
- `--check` 는 상태만 보고, `--remove` 는 설치본과 링크만 지운다
- `--dev` 는 설치본 자리에 저장소 폴더 링크를 둔다. 고치면 바로 반영되지만 Antigravity 에서는 보이지 않는다

### Gemini CLI · Antigravity (플러그인)

```
gemini skills install https://github.com/agent-place/marketplace.git --path plugins/google-gemini/skills/google-gemini
agy plugin install marketplace/plugins/google-gemini
```

## 4. 명령

전체 명령표는 [SKILL.md](skills/google-gemini/SKILL.md) 에 있다. 도움말은 `node scripts/gg.mjs help`.

```sh
G="node ~/.claude/skills/google-gemini/scripts/gg.mjs"
$G notebook list                                   # 노트북 목록
$G notebook sources "앱 기획"                          # 소스 목록과 원본 링크
$G notebook import "앱 기획" --dir ~/work/my-app --git # 노트북으로 새 프로젝트
$G gemini chats --limit 20                         # Gemini 채팅 목록
$G gemini send --new --prompt "요약해 줘" --no-wait   # 보내고 나중에 gemini read
$G agy projects                                    # Antigravity 프로젝트
$G agy send --topic docs-summary --prompt-file task.md
```

`notebook import` 결과 폴더:

```
<새 폴더>/
  README.md                  노트북 링크와 소개(없을 때만 만듦)
  docs/notebook/README.md    소스 목차 · 종류 · 원본 링크
  docs/notebook/01-<제목>.md  소스 원문(머리에 원본 링크 · 추출 방법)
  docs/notebook/notebook.json 노트북 · 소스 메타데이터
```

## 5. 보안과 제약

- 쿠키 · 세션 토큰은 브라우저 페이지 안에서만 쓰고 명령 출력 · 파일 · 로그에 남기지 않는다. 비밀 값이 필요한 기능은 없다
- 로그인이 풀려 있으면 종료 코드 3으로 멈추고 ego-browser 공간을 사용자에게 넘긴다. 사용자가 직접 로그인한다
- 쓰기(메시지 보내기, 노트북 만들기 · 질문 · 소스 추가, 스튜디오 생성)는 명령을 직접 부를 때만 일어난다. 삭제 명령은 없다
- 내부 요청과 화면 구조는 Google 이 예고 없이 바꿀 수 있다. 바뀌면 `scripts/browser/*.mjs` 의 RPC ID · 선택자를 고친다
- 마인드맵 · 오디오 · 동영상 결과물의 본문은 아직 읽지 못한다
- Gemini 답은 모델 · 혼잡도에 따라 몇 분 걸린다. `--no-wait` 로 보내고 `gemini read` 로 읽을 수 있다
