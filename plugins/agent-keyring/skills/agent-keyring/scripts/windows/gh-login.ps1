# GitHub 로그인 (Windows). 동기화 git 인증 방식 'gh' 에서 쓴다.
#   gh(GitHub CLI) 가 없으면 winget 으로 설치하고, 로그인돼 있지 않으면 PowerShell 창을 열어
#   gh auth login --web (브라우저 OAuth, 일회용 코드 입력) 을 실행한 뒤 로그인될 때까지 기다린다.
#   토큰은 gh 가 자기 저장소(자격 증명 관리자)에 둔다. 이 스크립트는 토큰을 읽거나 출력하지 않는다
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File gh-login.ps1 [-Check] [-GitHost <호스트>]
#   호스트 기본값 github.com. -Check 는 확인만(설치 · 로그인 창 없음)
# 출력 마지막 줄: gh=ok user=<계정> | gh=login-needed | gh=missing | gh=timeout | gh=failed
#   기다리는 시간은 -TimeoutSeconds (기본 300)
param([switch]$Check, [string]$GitHost = 'github.com', [int]$TimeoutSeconds = 300)
# kc.ps1 의 param 블록이 같은 이름의 변수를 덮어쓰지 않게 먼저 옮겨 둠
$checkOnly = [bool]$Check
$hostName = $GitHost
$timeout = $TimeoutSeconds
. (Join-Path $PSScriptRoot 'kc.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

if ($hostName -notmatch '^[A-Za-z0-9.-]+(:[0-9]+)?$') { "호스트 이름이 올바르지 않음: $hostName"; 'gh=failed'; exit 1 }

$gh = Get-KsGh
if (-not $gh) {
    if ($checkOnly) { 'gh=missing'; exit 1 }
    'gh 가 없어 winget 으로 설치 중... (winget install GitHub.cli)'
    if (-not (Install-KsGh)) { '실패: gh 가 없고 자동 설치에 실패. winget install GitHub.cli 로 직접 설치'; 'gh=missing'; exit 1 }
    $gh = Get-KsGh
}

function Test-GhLogin {
    & $gh auth status --hostname $hostName *> $null
    return ($LASTEXITCODE -eq 0)
}
function Write-GhOk {
    $user = (& $gh api --hostname $hostName user --jq .login 2> $null | Select-Object -First 1)
    "gh=ok user=$user"
}

if (Test-GhLogin) { Write-GhOk; exit 0 }
if ($checkOnly) { 'gh=login-needed'; exit 1 }

# 새 PowerShell 창에서 로그인. 명령은 -EncodedCommand 로 넘겨 경로의 공백 · 따옴표가 깨지지 않게 함
$manual = "gh auth login --hostname $hostName --git-protocol https --web"
$cmd = "& '$($gh.Replace("'", "''"))' auth login --hostname $hostName --git-protocol https --web"
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd))
try {
    Start-Process -FilePath 'powershell.exe' -ArgumentList "-NoProfile -NoExit -EncodedCommand $encoded" -ErrorAction Stop | Out-Null
} catch {
    "PowerShell 창을 열지 못함. 터미널에서 직접 실행: $manual"
    'gh=failed'
    exit 1
}
'새 PowerShell 창에서 GitHub 로그인을 진행: Enter 로 브라우저를 열고, 창에 나온 일회용 코드를 입력해 승인한다'
"  'Authenticate Git with your GitHub credentials?' 질문은 어느 쪽이든 동기화에 영향 없음 (n: 전역 git 설정을 바꾸지 않음)"
for ($waited = 0; $waited -lt $timeout; $waited += 3) {
    Start-Sleep -Seconds 3
    if (Test-GhLogin) { Write-GhOk; exit 0 }
}
"로그인을 ${timeout}초 안에 마치지 못함. 로그인을 마친 뒤 다시 실행"
'gh=timeout'
exit 1
