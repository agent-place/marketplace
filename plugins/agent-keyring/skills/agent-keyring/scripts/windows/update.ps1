# agent-keyring 업데이트 (Windows). GitHub 의 최신 버전(VERSION)과 이 스킬의 버전을 비교하고,
# 수동 설치(%USERPROFILE%\.claude\skills\agent-keyring 등)면 스킬 폴더를 최신본으로 바꾼다.
# 플러그인으로 설치한 경우(경로에 \plugins\cache\ 포함)는 파일을 바꾸지 않고 플러그인 업데이트 방법을 안내한다.
# 스킬 폴더에는 설정 · 비밀이 없다(설정은 %APPDATA%\agent-keyring, 비밀은 자격 증명 관리자). 교체해도 항목은 그대로다.
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File update.ps1 [-Check]
# 출력 첫 줄: current=<이 스킬 버전> latest=<최신 버전> status=<up-to-date|update-available|updated|plugin|unknown>
# 이전 버전은 %LOCALAPPDATA%\agent-keyring\backup\<이전 버전> 에 둔다 (스킬 폴더 밖. 안에 두면 같은 스킬이 둘로 보임)
# 바꿀 때: KS_UPDATE_REPO(기본 agent-place/marketplace), KS_UPDATE_REF(브랜치, 기본 main)
param([switch]$Check)
$ErrorActionPreference = 'Stop'
$repo = if ($env:KS_UPDATE_REPO) { $env:KS_UPDATE_REPO } else { 'agent-place/marketplace' }
$ref = if ($env:KS_UPDATE_REF) { $env:KS_UPDATE_REF } else { 'main' }
$sub = 'plugins/agent-keyring/skills/agent-keyring'
$skill = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$versionFile = Join-Path $skill 'VERSION'
$current = if (Test-Path $versionFile) { (Get-Content $versionFile -Raw).Trim() } else { '0.0.0' }
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function ConvertTo-KsVersion([string]$value) {
    try { return [version]$value } catch { return [version]'0.0.0' }
}

# PowerShell 프로필에 2.1.x 이하의 셸 로드 줄이 남아 있으면 알림 (clean-shell.ps1 -Check 의 둘째 줄부터)
function Write-KsShellHint {
    $cs = Join-Path $PSScriptRoot 'clean-shell.ps1'
    if (-not (Test-Path -LiteralPath $cs)) { return }
    try { $o = @(& $cs -Check) } catch { return }
    if ($o.Count -and $o[0] -eq 'shell=found') { $o | Select-Object -Skip 1 }
}

try {
    $latest = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 "https://raw.githubusercontent.com/$repo/$ref/$sub/VERSION").Content.Trim()
} catch {
    Write-Output "current=$current latest=? status=unknown"
    Write-Output '최신 버전을 확인하지 못했습니다 (네트워크 또는 저장소 접근).'
    exit 3
}
if ((ConvertTo-KsVersion $latest) -le (ConvertTo-KsVersion $current)) {
    Write-Output "current=$current latest=$latest status=up-to-date"
    Write-KsShellHint
    exit 0
}
if ($Check) {
    Write-Output "current=$current latest=$latest status=update-available"
    Write-KsShellHint
    exit 0
}
if ($skill -like '*\plugins\cache\*') {
    Write-Output "current=$current latest=$latest status=plugin"
    Write-Output '플러그인으로 설치되어 있습니다. Claude Code 의 /plugin 에서 agent-place 마켓플레이스를 갱신한 뒤 agent-keyring 를 업데이트하십시오.'
    Write-KsShellHint
    exit 0
}

$tmp = Join-Path ([IO.Path]::GetTempPath()) ('ks-update-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
    $zip = Join-Path $tmp 'source.zip'
    Invoke-WebRequest -UseBasicParsing -TimeoutSec 60 "https://codeload.github.com/$repo/zip/refs/heads/$ref" -OutFile $zip
    Expand-Archive -Path $zip -DestinationPath $tmp
    $src = Get-ChildItem -Path $tmp -Directory |
        ForEach-Object { Join-Path $_.FullName ($sub -replace '/', '\') } |
        Where-Object { (Test-Path (Join-Path $_ 'SKILL.md')) -and (Test-Path (Join-Path $_ 'VERSION')) } |
        Select-Object -First 1
    if (-not $src) {
        Write-Output "current=$current latest=$latest status=unknown"
        Write-Output '내려받은 파일에 스킬이 없습니다.'
        exit 1
    }
    $backup = Join-Path $env:LOCALAPPDATA "agent-keyring\backup\$current"
    if (Test-Path $backup) { Remove-Item $backup -Recurse -Force }
    New-Item -ItemType Directory -Path (Split-Path $backup -Parent) -Force | Out-Null
    Copy-Item -Path $skill -Destination $backup -Recurse
    Get-ChildItem -Path $skill -Force | Remove-Item -Recurse -Force
    Copy-Item -Path (Join-Path $src '*') -Destination $skill -Recurse -Force
    Write-Output "current=$current latest=$latest status=updated"
    Write-Output "이전 버전은 $backup 에 두었습니다. 새 셸부터 반영됩니다."
    Write-KsShellHint
} finally {
    Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
