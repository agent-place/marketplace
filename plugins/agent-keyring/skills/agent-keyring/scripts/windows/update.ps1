# agent-keyring 업데이트 (Windows). GitHub 의 최신 버전(VERSION)과 이 스킬의 버전을 비교하고,
# 수동 설치(%USERPROFILE%\.claude\skills\agent-keyring 등)면 스킬 폴더를 최신본으로 바꾼다.
# 플러그인으로 설치한 경우(경로에 \plugins\cache\ 포함)는 파일을 바꾸지 않고 플러그인 업데이트 방법을 안내한다.
# 스킬 폴더에는 설정 · 비밀이 없다(설정은 %APPDATA%\agent-keyring, 비밀은 자격 증명 관리자). 교체해도 항목은 그대로다.
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File update.ps1 [-Check]
# 출력 첫 줄: current=<이 스킬 버전> latest=<최신 버전> status=<up-to-date|update-available|updated|plugin|unknown>
# 첫 줄 뒤에 변경 내역(스킬 폴더의 CHANGELOG.md)을 보여 준다
#   == 이번에 적용된 변경 내역 (<이전> → <현재>) ==   지난번 실행 뒤 버전이 바뀌었으면 (플러그인 자동 업데이트 포함)
#   == 새 버전 변경 내역 (<현재> → <최신>) ==          새 버전이 있으면 (GitHub 의 CHANGELOG.md)
#   == 적용한 변경 내역 (<이전> → <최신>) ==            이번 실행에서 새 버전을 적용했으면
#   지난번에 본 버전은 %LOCALAPPDATA%\agent-keyring\seen-version 에 둔다
# 그 뒤에, 2.1.x 이하가 PowerShell 프로필에 남긴 셸 로드 줄이 있으면 그 위치와 지우는 방법(clean-shell.ps1)을 알린다
# 이전 버전은 %LOCALAPPDATA%\agent-keyring\backup\<이전 버전> 에 둔다 (스킬 폴더 밖. 안에 두면 같은 스킬이 둘로 보임)
# 바꿀 때: KS_UPDATE_REPO(기본 agent-place/marketplace), KS_UPDATE_REF(브랜치, 기본 main)
param([switch]$Check)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$repo = if ($env:KS_UPDATE_REPO) { $env:KS_UPDATE_REPO } else { 'agent-place/marketplace' }
$ref = if ($env:KS_UPDATE_REF) { $env:KS_UPDATE_REF } else { 'main' }
$sub = 'plugins/agent-keyring/skills/agent-keyring'
$skill = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$versionFile = Join-Path $skill 'VERSION'
$current = if (Test-Path $versionFile) { (Get-Content $versionFile -Raw).Trim() } else { '0.0.0' }
$cacheDir = Join-Path $env:LOCALAPPDATA 'agent-keyring'
$seenFile = Join-Path $cacheDir 'seen-version'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function ConvertTo-KsVersion([string]$value) {
    try { return [version]$value } catch { return [version]'0.0.0' }
}

# PowerShell 프로필에 2.1.x 이하의 셸 로드 줄이 남아 있으면 알림 (clean-shell.ps1 -Check 의 둘째 줄부터)
function Write-KsShellHint {
    $cs = Join-Path $PSScriptRoot 'clean-shell.ps1'
    if (-not (Test-Path -LiteralPath $cs)) { return }
    try { $o = @(& $cs -Check) } catch { return }
    if ($o.Count -and $o[0] -in 'shell=found', 'shell=manual') { $o | Select-Object -Skip 1 }
}

# 변경 내역 글에서 From < 버전 <= To 인 절만 돌려줌. From 이 - 이면 To 절만
function Get-KsChanges([string]$Text, [string]$From, [string]$To) {
    $on = $false
    foreach ($line in ($Text -split "`r?`n")) {
        if ($line -match '^## (\d+\.\d+\.\d+)') {
            $v = ConvertTo-KsVersion $Matches[1]
            if ($From -eq '-') { $on = ($v -eq (ConvertTo-KsVersion $To)) }
            else { $on = ($v -gt (ConvertTo-KsVersion $From)) -and ($v -le (ConvertTo-KsVersion $To)) }
            if ($on) { $line }
            continue
        }
        if ($line.StartsWith('#')) { $on = $false; continue }
        if ($on -and $line) { $line }
    }
}

# 제목 줄과 변경 내역을 내용이 있을 때만 돌려줌
function Format-KsChanges([string]$Title, [string]$Text, [string]$From, [string]$To) {
    $body = @(Get-KsChanges $Text $From $To)
    if ($body.Count) { $Title; $body }
}

function Read-KsUtf8([string]$Path) {
    if (Test-Path -LiteralPath $Path) { [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) } else { '' }
}

# 지난번 실행 뒤 이 스킬의 버전이 바뀌었으면(플러그인 자동 업데이트 등) 그 사이 변경 내역을 만들어 둠.
# 기록이 없는데 예전에 쓰던 흔적(설정 파일 · 업데이트 백업)이 있으면 현재 버전의 절만 보여 줌. 처음 설치면 보여 주지 않음
$seen = (Read-KsUtf8 $seenFile).Trim()
$localLog = Read-KsUtf8 (Join-Path $skill 'CHANGELOG.md')
$applied = @()
if ($seen) {
    if ((ConvertTo-KsVersion $current) -gt (ConvertTo-KsVersion $seen)) {
        $applied = @(Format-KsChanges "== 이번에 적용된 변경 내역 ($seen → $current) ==" $localLog $seen $current)
    }
} elseif ((Test-Path (Join-Path $env:APPDATA 'agent-keyring\config.json')) -or (Test-Path (Join-Path $env:APPDATA 'keychain-secrets\config.json')) -or (Test-Path (Join-Path $cacheDir 'backup'))) {
    $applied = @(Format-KsChanges "== 이번에 적용된 변경 내역 ($current) ==" $localLog '-' $current)
}
# 이번에 본 버전을 기록 (새 버전 적용에 성공하면 아래에서 최신 버전으로 다시 씀)
try {
    New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
    [IO.File]::WriteAllText($seenFile, $current, (New-Object Text.UTF8Encoding($false)))
} catch { }

# 새 버전의 변경 내역 (GitHub 의 CHANGELOG.md). 받지 못하면 조용히 넘어감
function Write-KsUpcoming {
    try {
        $remoteLog = [Text.Encoding]::UTF8.GetString((Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 "https://raw.githubusercontent.com/$repo/$ref/$sub/CHANGELOG.md").RawContentStream.ToArray())
    } catch { return }
    Format-KsChanges "== 새 버전 변경 내역 ($current → $latest) ==" $remoteLog $current $latest
}

try {
    $latest = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 "https://raw.githubusercontent.com/$repo/$ref/$sub/VERSION").Content.Trim()
} catch {
    Write-Output "current=$current latest=? status=unknown"
    $applied
    Write-Output '최신 버전을 확인하지 못했습니다 (네트워크 또는 저장소 접근).'
    exit 3
}
if ((ConvertTo-KsVersion $latest) -le (ConvertTo-KsVersion $current)) {
    Write-Output "current=$current latest=$latest status=up-to-date"
    $applied
    Write-KsShellHint
    exit 0
}
if ($Check) {
    Write-Output "current=$current latest=$latest status=update-available"
    $applied
    Write-KsUpcoming
    Write-KsShellHint
    exit 0
}
if ($skill -like '*\plugins\cache\*') {
    Write-Output "current=$current latest=$latest status=plugin"
    $applied
    Write-KsUpcoming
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
        $applied
        Write-Output '내려받은 파일에 스킬이 없습니다.'
        exit 1
    }
    $backup = Join-Path $cacheDir "backup\$current"
    if (Test-Path $backup) { Remove-Item $backup -Recurse -Force }
    New-Item -ItemType Directory -Path (Split-Path $backup -Parent) -Force | Out-Null
    Copy-Item -Path $skill -Destination $backup -Recurse
    Get-ChildItem -Path $skill -Force | Remove-Item -Recurse -Force
    Copy-Item -Path (Join-Path $src '*') -Destination $skill -Recurse -Force
    try { [IO.File]::WriteAllText($seenFile, $latest, (New-Object Text.UTF8Encoding($false))) } catch { }
    Write-Output "current=$current latest=$latest status=updated"
    Format-KsChanges "== 적용한 변경 내역 ($current → $latest) ==" (Read-KsUtf8 (Join-Path $skill 'CHANGELOG.md')) $current $latest
    Write-Output "이전 버전은 $backup 에 두었습니다. 새 셸부터 반영됩니다."
    Write-KsShellHint
} finally {
    Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
