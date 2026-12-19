# 변경 이력

## 0.1.0 (2026-12-19)

- 첫 버전. `scripts/gg.mjs` 하나로 Gemini 웹 채팅 · Gemini Notebook(NotebookLM) · Antigravity(agy) 를 다룬다.
- Gemini: 채팅 · Gem 목록, 대화 읽기, 메시지 보내기(새 채팅 · 기존 채팅 · Gem · 주제), 생성 이미지 원본 받기.
- Notebook: 노트북 · 소스 목록, 소스 원문 마크다운(원본 Google Docs export 포함), 원본 링크, export · import(새 프로젝트), 질문, 소스 추가(텍스트 · URL · 파일), 스튜디오 목록 · 생성.
- agy: 프로젝트 · 대화 목록, 대화 읽기, 레지스트리 주제로 이어서 작업 보내기(delegate 스킬의 delegate-agy.ps1 기능을 Node 로 옮김).
- `scripts/install.mjs`: 한 원본을 Claude Code · Codex · Antigravity · 공용(.agents) 스킬 폴더에 링크.
