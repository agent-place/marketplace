# 고른 keyring/<NAME> 항목(옮기기 전 예전 접두어 aisecrets/ · env/ 포함)만 bash 용 export 줄로 출력한다.
# Git Bash(Windows 의 Claude Code Bash 도구)에서 서브셸 안의 eval 로만 쓴다. 값은 그 서브셸의 명령에만 있고 끝나면 사라진다:
#   ( e=$(powershell.exe -NoProfile -ExecutionPolicy Bypass -File export-env.ps1 JIRA) && eval "$e" && unset e && curl ... )
# 출력에는 암호가 들어 있으므로 화면 · 파일로 보내지 않고 eval 에만 넘긴다.
# 지정은 하나 이상 필요: NAME[:칸+칸] (칸 USER · PW · URL · MEMO, 생략하면 USER+PW+URL). 예: JIRA, GITHUB:PW, JIRA,DB:USER+PW. 없는 항목 · 규칙에 맞지 않는 이름이면 아무것도 출력하지 않고 종료 코드 44
# Windows PowerShell 5.1 은 외부 명령에 넘기는 인자의 큰따옴표를 깨뜨리므로, Git Bash 에서는 with-keyring.ps1 대신 이 방식을 쓴다
# kc.ps1 을 dot-source 하면 그 param 블록이 이 스크립트의 변수를 덮어쓸 수 있으므로 인자를 먼저 옮겨 둔다
$requested = @($args)
. (Join-Path $PSScriptRoot 'kc.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

# bash 작은따옴표 문자열로 감쌈. 값 안의 ' 는 '\'' 로 바꿈
function ConvertTo-BashQuoted([string]$Value) {
    return "'" + ($Value -replace "'", "'\''") + "'"
}

try {
    $pairs = Get-KsEnvPairs $requested
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit (Get-KsErrorCode $_)
}
# PowerShell 의 줄 출력은 CRLF 라 bash 에서 값 끝에 \r 이 붙으므로, LF 로 이은 UTF-8(BOM 없음) 바이트를 직접 씀
$text = (@($pairs.Keys) | ForEach-Object { "export $_=$(ConvertTo-BashQuoted $pairs[$_])" }) -join "`n"
$pairs = $null
$bytes = (New-Object Text.UTF8Encoding($false)).GetBytes($text + "`n")
$text = $null
$out = [Console]::OpenStandardOutput()
$out.Write($bytes, 0, $bytes.Length)
$out.Flush()
[Array]::Clear($bytes, 0, $bytes.Length)
