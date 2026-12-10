# 고른 Bitwarden keyring 폴더 항목만 환경 변수(<NAME>_USER · _PW · _URL · _MEMO)로 넣고 명령 하나를 실행한다.
# 변수는 이 프로세스와 그 하위 프로세스에만, 명령이 도는 동안만 있다. cmd · PowerShell 7 에서 쓴다
# (Git Bash 는 PowerShell 5.1 이 인자의 큰따옴표를 깨뜨리므로 export-env.ps1 을, PowerShell 도구는 kc.ps1 의 Invoke-WithKeyring 을 쓴다).
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File with-keyring.ps1 NAME[:칸+칸][,NAME...] 명령 [인자...]
#   칸: USER · PW · URL · MEMO. 생략하면 USER+PW+URL. 예: JIRA, GITHUB:PW, JIRA,DB:USER+PW
# 종료 코드는 실행한 명령의 종료 코드. 없는 항목 · 규칙에 맞지 않는 이름이면 명령을 실행하지 않고 종료 코드 44
# kc.ps1 을 dot-source 하면 그 param 블록이 이 스크립트의 변수를 덮어쓸 수 있으므로 인자를 먼저 옮겨 둔다
$all = @($args)
if ($all.Count -lt 2) {
    [Console]::Error.WriteLine('사용: with-keyring.ps1 NAME[:칸+칸][,NAME...] 명령 [인자...]')
    exit 2
}
. (Join-Path $PSScriptRoot 'kc.ps1')
$names = $all[0]
$command = $all[1]
$rest = @()
if ($all.Count -gt 2) {
    $rest = $all[2..($all.Count - 1)]
}
try {
    [void](Resolve-KsNames $names)
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit (Get-KsErrorCode $_)
}
try {
    Invoke-WithKeyring $names { & $command @rest }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit (Get-KsErrorCode $_)
}
exit $LASTEXITCODE
