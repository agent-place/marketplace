# agent-keyring Windows 안내

**한국어** | [English](windows.en.md)

[README로 돌아가기](../README.md)

Windows에서는 비밀 값을 자격 증명 관리자에 저장합니다. 저장 창과 셋업 창의 구성은 macOS와 같으며, 추가로 설치할 도구는 없습니다.

## 지원하지 않는 기능

- 잠금: Windows Hello 잠금은 이후 단계로 계획되어 있으며 이 버전에는 포함되지 않음
  - 임시 잠금, 잠금 제외 항목, 폰 지문 승인도 지원하지 않음

## 터미널에서 직접 실행

PowerShell에서는 `kc.ps1`을 불러온 뒤 `Invoke-WithKeyring`의 블록 안에서 값을 사용합니다. 환경 변수는 블록 안에서만 유지되고, 블록이 끝나면 복원됩니다.

```powershell
. <스킬 폴더>\scripts\windows\kc.ps1
Invoke-WithKeyring GITHUB:PW { Invoke-RestMethod https://api.github.com/user -Headers @{ Authorization = "Bearer $env:GITHUB_PW" } }
```

전달할 칸의 지정 방법은 [전달할 칸 지정](usage.md#전달할-칸-지정)과 같습니다.

## 클립보드 복사

- 직접 실행: `kc.ps1 copy NAME[:PW|USER] [-Clear 초]`
- 복사한 값은 클립보드 기록(Win+V)과 클라우드 클립보드에서 제외

공통 동작은 [클립보드 복사](usage.md#클립보드-복사)에서 설명합니다.

## 파일 위치

| 대상 | 위치 |
|---|---|
| 설정 폴더 | `%APPDATA%\agent-keyring\` |
| 동기화 폴더 기본값 | `%USERPROFILE%\agent-keyring` |

## 제약

- 메모는 256자까지 저장
- SSH 키로 로그온한 세션에서는 자격 증명 관리자를 사용할 수 없어 항목을 읽지 못할 수 있음
  - 읽지 못한 항목은 동기화에서 삭제로 처리하지 않음
- 강제로 끝난 동기화가 남긴 `sync.lock`은 자동으로 회수하지 않음
- 폴더 동기화 파일은 임시 파일에 쓴 뒤 교체
  - 교체를 지원하지 않는 일부 USB, 네트워크 파일 시스템에서는 덮어쓰기로 대신하며, 이 경우 교체가 원자적이지 않음
- 동기화 시간은 미측정
