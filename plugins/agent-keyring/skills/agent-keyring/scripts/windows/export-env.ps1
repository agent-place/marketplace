# 자격 증명 관리자의 keyring/<NAME> 항목(옮기기 전 예전 접두어 aisecrets/ · env/ 포함)을 bash 용 export 줄로 출력한다. Git Bash(Windows 의 Claude Code Bash 도구)에서 eval 로 쓴다.
#   eval "$(powershell.exe -NoProfile -ExecutionPolicy Bypass -File export-env.ps1)"
# 출력에는 암호가 들어 있으므로 화면 · 파일로 보내지 않고 eval 에만 넘긴다.
# Windows PowerShell 5.1 은 외부 명령에 넘기는 인자의 큰따옴표를 깨뜨리므로, Git Bash 에서는 with-keyring.ps1 대신 이 방식을 쓴다
. (Join-Path $PSScriptRoot 'kc.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

# bash 작은따옴표 문자열로 감쌈. 값 안의 ' 는 '\'' 로 바꿈
function ConvertTo-BashQuoted([string]$Value) {
    return "'" + ($Value -replace "'", "'\''") + "'"
}

foreach ($entry in Get-KsList) {
    if (-not (Test-KsName $entry.Name) -or (Test-KsInternal $entry.Name)) { continue }
    $item = Get-KsItem $entry.Name -WithPassword
    if (-not $item) { continue }
    "export $($entry.Name)_USER=$(ConvertTo-BashQuoted $item.User)"
    "export $($entry.Name)_PW=$(ConvertTo-BashQuoted $item.Password)"
    if ($item.Site) { "export $($entry.Name)_URL=$(ConvertTo-BashQuoted $item.Site)" }
    if ($item.Memo) { "export $($entry.Name)_MEMO=$(ConvertTo-BashQuoted $item.Memo)" }
    $item.Password = $null
}
