# git 자격 증명 도우미. git 이 요청할 때 자격 증명 관리자의 keyring/<NAME> 항목(옮기기 전 예전 접두어 aisecrets/ · env/ 포함)에서 사용자 이름 · 토큰을 꺼내 준다.
# 동기화 저장소의 .git/config 에 sync.ps1 이 등록한다:
#   helper = "!powershell.exe -NoProfile -ExecutionPolicy Bypass -File '<이 파일>' <NAME>"
# git 이 맨 끝에 동작(get · store · erase)을 붙여 호출한다. get 에만 응답하고 나머지는 무시한다
param([string]$Name, [string]$Action)

if ($Action -ne 'get') {
    exit 0
}
[void][Console]::In.ReadToEnd()
# kc.ps1 을 dot-source 하면 그 param 블록이 같은 이름의 $Name 을 빈 값으로 덮어쓰므로 먼저 옮겨 둔다
$target = $Name
. (Join-Path $PSScriptRoot 'kc.ps1')
if (-not (Test-KsName $target)) {
    exit 0
}
$item = Get-KsItem $target -WithPassword
if (-not $item) {
    exit 0
}
# 줄바꿈이 든 값은 자격 증명 프로토콜에서 다른 줄(url= 등)로 읽히므로 주지 않음
if ($item.User -match '[\r\n]' -or $item.Password -match '[\r\n]') {
    $item.Password = $null
    [Console]::Error.WriteLine("keyring/$target 의 사용자 이름 · 토큰에 줄바꿈이 있어 git 에 넘기지 않음")
    exit 0
}
$out = [Console]::OpenStandardOutput()
$text = "username=$($item.User)`npassword=$($item.Password)`n"
$bytes = (New-Object Text.UTF8Encoding($false)).GetBytes($text)
$out.Write($bytes, 0, $bytes.Length)
$out.Flush()
$item.Password = $null
