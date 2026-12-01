# 자격 증명 관리자의 keyring/<NAME> 항목(옮기기 전 예전 접두어 aisecrets/ · env/ 포함)을 모두 환경 변수로 등록한다. PowerShell 프로필($PROFILE)에서 dot-source 한다.
#   <NAME>_USER = 사용자 이름, <NAME>_PW = 암호, <NAME>_URL = 웹사이트, <NAME>_MEMO = 메모 (웹사이트 · 메모는 있을 때만)
# 항목을 추가 · 삭제하면 새 셸부터 반영된다. 읽지 못한 항목은 건너뛴다
. (Join-Path $PSScriptRoot 'kc.ps1')
Import-KsEnv
