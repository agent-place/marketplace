# 자격 증명 관리자의 keyring/<NAME> 항목을 모두 환경 변수(<NAME>_USER · _PW · _URL · _MEMO)로 넣고 명령 하나를 실행한다.
# 변수는 이 프로세스와 그 하위 프로세스에만 있다. 프로필에 load-env.ps1 을 넣지 않은 셸, Git Bash 에서 쓴다.
# 사용 (Git Bash · cmd · PowerShell 어디서든):
#   powershell -NoProfile -ExecutionPolicy Bypass -File with-keyring.ps1 sh -c 'curl -u "$JIRA_USER:$JIRA_PW" "$JIRA_URL/rest/api/3/myself"'
# 종료 코드는 실행한 명령의 종료 코드
if ($args.Count -eq 0) {
    Write-Error '사용: with-keyring.ps1 명령 [인자...]'
    exit 2
}
. (Join-Path $PSScriptRoot 'kc.ps1')
Import-KsEnv
$command = $args[0]
$rest = @()
if ($args.Count -gt 1) {
    $rest = $args[1..($args.Count - 1)]
}
& $command @rest
exit $LASTEXITCODE
