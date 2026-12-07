# GitHub 로그인 (Windows). 동기화 git 인증 방식 'gh' 에서 쓴다.
#   이 PC 의 gh 로그인(계정 · 토큰)은 쓰지도 바꾸지도 않는다. agent-keyring 전용 gh 설정 폴더(GH_CONFIG_DIR)에서
#   gh auth login --web (브라우저 OAuth, 일회용 코드 입력)을 진행하고, 받은 토큰을 자격 증명 keyring/KS_GH_TOKEN
#   (내부 항목, 동기화 · 환경 변수 대상 아님)으로 옮긴 뒤 그 폴더를 지운다. 동기화는 이 항목만 쓴다(git-cred.ps1)
#   gh(GitHub CLI)가 없으면 winget 으로 자동 설치한다. 토큰은 출력하지 않는다
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File gh-login.ps1 [-Check | -Relogin] [-GitHost <호스트>]
#   호스트 기본값 github.com. -Check 는 확인만(설치 · 로그인 창 없음). -Relogin 은 로그인돼 있어도 새로 로그인(계정 바꾸기)
# 출력 마지막 줄: gh=ok user=<계정> | gh=login-needed | gh=missing | gh=timeout | gh=failed
#   기다리는 시간은 -TimeoutSeconds (기본 300)
param([switch]$Check, [switch]$Relogin, [string]$GitHost = 'github.com', [int]$TimeoutSeconds = 300)
# kc.ps1 의 param 블록이 같은 이름의 변수를 덮어쓰지 않게 먼저 옮겨 둠
$checkOnly = [bool]$Check
$forceLogin = [bool]$Relogin
$hostName = $GitHost
$timeout = $TimeoutSeconds
. (Join-Path $PSScriptRoot 'kc.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

if ($hostName -notmatch '^[A-Za-z0-9.-]+(:[0-9]+)?$') { "호스트 이름이 올바르지 않습니다: $hostName"; 'gh=failed'; exit 1 }

$tokenName = 'KS_GH_TOKEN'
$tokenMemo = 'agent-keyring GitHub 로그인 토큰 (셋업 창에서 로그인). 환경 변수 · 동기화 대상 아님'
$site = "https://$hostName"
$ghDir = Join-Path (Get-KsConfDir) 'gh-login'
# 이 PC 의 gh 설정 · 환경 변수 토큰을 쓰지 않게 함 (이 프로세스와 여기서 여는 로그인 창에만 적용)
foreach ($v in 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_HOST') {
    Remove-Item "Env:$v" -ErrorAction SilentlyContinue
}
$env:GH_CONFIG_DIR = $ghDir
$gh = Get-KsGh

function Remove-GhDir { Remove-Item -LiteralPath $ghDir -Recurse -Force -ErrorAction SilentlyContinue }

# 저장된 토큰이 이 호스트 것이고 아직 쓸 수 있으면 계정 이름, 아니면 $null. gh 가 없으면 확인 없이 저장된 계정
function Get-SavedLogin {
    $item = Get-KsItem $tokenName -WithPassword
    if (-not $item) { return $null }
    try {
        if ($item.Site -ne $site -or -not $item.Password) { return $null }
        if (-not $gh) { return $item.User }
        $var = if ($hostName -eq 'github.com') { 'GH_TOKEN' } else { 'GH_ENTERPRISE_TOKEN' }
        Set-Item "Env:$var" $item.Password
        # 출력을 다 받은 뒤 첫 줄을 고름 (Select-Object -First 가 gh 를 먼저 끊으면 종료 코드를 믿을 수 없음)
        $out = @(& $gh api --hostname $hostName user --jq .login 2> $null)
        $login = $out | Select-Object -First 1
        if ($LASTEXITCODE -eq 0 -and $login) { return $login }
        return $null
    } finally {
        Remove-Item Env:GH_TOKEN, Env:GH_ENTERPRISE_TOKEN -ErrorAction SilentlyContinue
        $item.Password = $null
    }
}

# 전용 폴더에서 로그인을 마쳤으면 토큰을 keyring/KS_GH_TOKEN 으로 옮기고 폴더를 지움. 옮겼으면 계정 이름, 아니면 $null
#   (기다리는 시간이 지났거나 셋업 창을 닫은 뒤 로그인을 마친 경우도 다음 실행 때 옮긴다)
function Import-GhLogin {
    if (-not $gh -or -not (Test-Path -LiteralPath $ghDir)) { return $null }
    & $gh auth status --hostname $hostName *> $null
    if ($LASTEXITCODE -ne 0) { return $null }
    $login = @(& $gh api --hostname $hostName user --jq .login 2> $null) | Select-Object -First 1
    $token = "$(@(& $gh auth token --hostname $hostName 2> $null) | Select-Object -First 1)".Trim()
    try {
        if (-not $login -or -not $token) { return $null }
        Save-KsItem $tokenName $login $token $site $tokenMemo
    } catch {
        Write-Host "토큰을 자격 증명 관리자에 저장하지 못했습니다: $($_.Exception.Message)"
        return $null
    } finally {
        $token = $null
    }
    Remove-GhDir
    return $login
}

$imported = Import-GhLogin
if (-not $forceLogin) {
    $login = if ($imported) { $imported } else { Get-SavedLogin }
    if ($login) { "gh=ok user=$login"; exit 0 }
}
if ($checkOnly) {
    if ($gh) { 'gh=login-needed' } else { 'gh=missing' }
    exit 1
}

if (-not $gh) {
    if (-not (Install-KsGh)) { '실패: GitHub 로그인에 gh 가 필요합니다 (자동 설치 실패). winget install GitHub.cli 로 설치하거나 셋업에서 토큰 입력을 고르십시오.'; 'gh=missing'; exit 1 }
    $gh = Get-KsGh
}

# 새 PowerShell 창에서 로그인. 창은 이 프로세스의 GH_CONFIG_DIR(전용 폴더)을 물려받는다.
#   토큰은 전용 폴더 파일에 잠시 두었다가(--insecure-storage) 바로 자격 증명으로 옮긴다. PC 의 gh 가 쓰는 자격 증명은 건드리지 않음
#   --git-protocol ssh --skip-ssh-key: git 자격 증명 설정 · SSH 키 질문을 건너뜀(이 PC 의 git 설정을 바꾸지 않음. 토큰만 씀)
#   명령은 -EncodedCommand 로 넘겨 경로의 공백 · 따옴표가 깨지지 않게 함. 로그인하면 창이 닫히고, 실패하면 Enter 를 누를 때까지 남음
Remove-GhDir
New-Item -ItemType Directory -Force -Path $ghDir | Out-Null
$manual = "gh auth login --hostname $hostName --git-protocol ssh --skip-ssh-key --web"
$cmd = "& '$($gh.Replace("'", "''"))' auth login --hostname $hostName --git-protocol ssh --skip-ssh-key --web --insecure-storage; " +
    "if (`$LASTEXITCODE -ne 0) { Read-Host 'GitHub 로그인에 실패했습니다. Enter 를 누르면 창을 닫습니다' }"
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd))
try {
    Start-Process -FilePath 'powershell.exe' -ArgumentList "-NoProfile -EncodedCommand $encoded" -ErrorAction Stop | Out-Null
} catch {
    "PowerShell 창을 열지 못했습니다. 터미널에서 GH_CONFIG_DIR=$ghDir 로 직접 실행하십시오: $manual"
    'gh=failed'
    exit 1
}
'새 PowerShell 창에서 GitHub 로그인을 진행합니다. Enter 로 브라우저를 열고, 창에 나온 일회용 코드를 입력해 승인하십시오.'
for ($waited = 0; $waited -lt $timeout; $waited += 3) {
    Start-Sleep -Seconds 3
    $login = Import-GhLogin
    if ($login) { "gh=ok user=$login"; exit 0 }
}
"로그인을 ${timeout}초 안에 마치지 못했습니다. 로그인을 마친 뒤 다시 실행하십시오."
'gh=timeout'
exit 1
