# agent-keyring 업데이트 (Windows). GitHub 의 최신 버전(VERSION)과 이 스킬의 버전을 비교하고,
# 수동 설치(%USERPROFILE%\.claude\skills\agent-keyring 등)면 스킬 폴더를 최신본으로 바꾼다.
# 플러그인으로 설치한 경우는 파일을 바꾸지 않는다. Claude Code 플러그인(경로에 \plugins\cache\ 포함)은 claude CLI 로
# 마켓플레이스를 갱신하고 플러그인을 올린다(재시작하면 적용). CLI 가 없거나 실패하면, 그리고 Codex · Antigravity 는 방법을 안내한다.
# 스킬 폴더에는 설정 · 비밀이 없다(설정은 %APPDATA%\agent-keyring, 비밀은 자격 증명 관리자). 교체해도 항목은 그대로다.
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File update.ps1 [-Check | -Notice]
#   (없음)    새 버전이 있으면 받아 적용 (사용자가 요청했을 때)
#   -Check    지금 GitHub 에서 확인하고 비교 결과 출력 (사용자가 요청했을 때)
#   -Notice   자동 확인. 목록(kc.ps1 list)이 부른다. 네트워크를 기다리지 않고, 알릴 것이 없으면 아무것도 출력하지 않는다
#     - GitHub 확인은 일주일에 한 번만, 백그라운드(-Refresh)로 한다. 결과는 다음 -Notice 가 읽는다
#     - 알릴 것: 지난번 뒤 바뀐 버전의 변경 내역(한 번), 새 버전(확인한 주에 한 번), 예전 셸 로드 줄(확인한 주에 한 번)
#     - 알릴 것이 있으면 첫 줄이 [agent-keyring 알림]
#   -Refresh  GitHub 에서 최신 버전 · 변경 내역을 받아 기록만 함 (-Notice 가 백그라운드로 실행)
# -Check · 적용의 출력 첫 줄: current=<이 스킬 버전> latest=<최신 버전> status=<up-to-date|update-available|updated|plugin|unknown>
# 첫 줄 뒤에 변경 내역(스킬 폴더의 CHANGELOG.md)을 보여 준다
#   == 이번에 적용된 변경 내역 (<이전> → <현재>) ==   지난번 실행 뒤 버전이 바뀌었으면 (플러그인 자동 업데이트 포함)
#   == 새 버전 변경 내역 (<현재> → <최신>) ==          새 버전이 있으면 (GitHub 의 CHANGELOG.md)
#   == 적용한 변경 내역 (<이전> → <최신>) ==            이번 실행에서 새 버전을 적용했으면
# 기록 (%LOCALAPPDATA%\agent-keyring): seen-version(지난번에 본 버전), last-check(마지막 GitHub 확인 시각 · 그때 최신 버전),
#   latest-CHANGELOG.md(새 버전이 있을 때 받아 둔 변경 내역), notified(새 버전을 마지막으로 알린 시각)
# 그 뒤에, 2.1.x 이하가 PowerShell 프로필에 남긴 셸 로드 줄이 있으면 그 위치와 지우는 방법(clean-shell.ps1)을 알린다
# 이전 버전은 %LOCALAPPDATA%\agent-keyring\backup\<이전 버전> 에 둔다 (스킬 폴더 밖. 안에 두면 같은 스킬이 둘로 보임)
# 바꿀 때: KS_UPDATE_REPO(기본 agent-place/marketplace), KS_UPDATE_REF(브랜치, 기본 main)
param([switch]$Check, [switch]$Notice, [switch]$Refresh)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$repo = if ($env:KS_UPDATE_REPO) { $env:KS_UPDATE_REPO } else { 'agent-place/marketplace' }
$ref = if ($env:KS_UPDATE_REF) { $env:KS_UPDATE_REF } else { 'main' }
$sub = 'plugins/agent-keyring/skills/agent-keyring'
$skill = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$versionFile = Join-Path $skill 'VERSION'
$current = if (Test-Path $versionFile) { (Get-Content $versionFile -Raw).Trim() } else { '0.0.0' }
$cacheDir = Join-Path $env:LOCALAPPDATA 'agent-keyring'
$seenFile = Join-Path $cacheDir 'seen-version'
$checkFile = Join-Path $cacheDir 'last-check'
$remoteLogFile = Join-Path $cacheDir 'latest-CHANGELOG.md'
$notifiedFile = Join-Path $cacheDir 'notified'
$week = 7 * 24 * 3600
$now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$utf8 = New-Object Text.UTF8Encoding($false)
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function ConvertTo-KsVersion([string]$value) {
    try { return [version]$value } catch { return [version]'0.0.0' }
}

function Read-KsUtf8([string]$Path) {
    if (Test-Path -LiteralPath $Path) { [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) } else { '' }
}

function Write-KsText([string]$Path, [string]$Text) {
    try {
        New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
        [IO.File]::WriteAllText($Path, $Text, $utf8)
    } catch { }
}

# GitHub 에서 최신 버전을 받아 $script:latest 에 두고 기록. 새 버전이면 변경 내역도 받아 둠.
# 받지 못해도 시각은 기록한다(자동 확인은 일주일 동안 다시 시도하지 않음)
function Update-KsLatest {
    $script:latest = ''
    try { $script:latest = "$((Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 "https://raw.githubusercontent.com/$repo/$ref/$sub/VERSION").Content)".Trim() } catch { }
    $log = ''
    if ($script:latest -and (ConvertTo-KsVersion $script:latest) -gt (ConvertTo-KsVersion $current)) {
        try {
            $log = [Text.Encoding]::UTF8.GetString((Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 "https://raw.githubusercontent.com/$repo/$ref/$sub/CHANGELOG.md").RawContentStream.ToArray())
        } catch { }
    }
    Write-KsText $checkFile "$now`n$($script:latest)"
    if ($log) { Write-KsText $remoteLogFile $log }
    else { try { Remove-Item -LiteralPath $remoteLogFile -Force -ErrorAction SilentlyContinue } catch { } }
}

if ($Refresh) {
    Update-KsLatest
    exit 0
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
Write-KsText $seenFile $current

# Claude Code 플러그인 캐시(<plugins>\cache\<마켓>\agent-keyring\<버전>)에서 실행 중이면 이 버전보다 낮은 버전 폴더를 지운다.
# 그 버전을 쓰는 프로세스(폴더의 .in_use\<PID>)가 살아 있거나, installed_plugins.json 이 가리키는 폴더면 남긴다(다음 실행 때 다시 봄)
function Remove-KsOldCache {
    $root = Split-Path (Split-Path $skill -Parent) -Parent
    $vdir = Split-Path $root -Parent
    $pdir = Split-Path (Split-Path (Split-Path $vdir -Parent) -Parent) -Parent
    if ((Split-Path $vdir -Leaf) -ne 'agent-keyring' -or (Split-Path (Split-Path (Split-Path $vdir -Parent) -Parent) -Leaf) -ne 'cache' -or (Split-Path $pdir -Leaf) -ne 'plugins') { return }
    $installed = @()
    try {
        $j = Get-Content -LiteralPath (Join-Path $pdir 'installed_plugins.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($prop in $j.plugins.PSObject.Properties) { foreach ($e in @($prop.Value)) { if ($e.installPath) { $installed += ([string]$e.installPath).TrimEnd('\') } } }
    } catch { }
    foreach ($sib in @(Get-ChildItem -LiteralPath $vdir -Directory -ErrorAction SilentlyContinue)) {
        if ($sib.FullName -eq $root -or $sib.Name -notmatch '^\d+\.\d+\.\d+$') { continue }
        if ((ConvertTo-KsVersion $sib.Name) -ge (ConvertTo-KsVersion $current)) { continue }
        if ($installed -contains $sib.FullName) { continue }
        $alive = $false
        foreach ($f in @(Get-ChildItem -LiteralPath (Join-Path $sib.FullName '.in_use') -Force -ErrorAction SilentlyContinue)) {
            # PID 가 아닌 표시는 모르는 것이라 남김
            if ($f.Name -notmatch '^\d+$' -or (Get-Process -Id ([int]$f.Name) -ErrorAction SilentlyContinue)) { $alive = $true; break }
        }
        if (-not $alive) { try { Remove-Item -LiteralPath $sib.FullName -Recurse -Force -ErrorAction Stop } catch { } }
    }
}
if (-not $Refresh) { try { Remove-KsOldCache } catch { } }

# 새 버전의 변경 내역 (받아 둔 GitHub 의 CHANGELOG.md). 없으면 조용히 넘어감
function Write-KsUpcoming {
    $remoteLog = Read-KsUtf8 $remoteLogFile
    if ($remoteLog) { Format-KsChanges "== 새 버전 변경 내역 ($current → $latest) ==" $remoteLog $current $latest }
}

if ($Notice) {
    $lines = @((Read-KsUtf8 $checkFile) -split "`r?`n")
    $last = if ($lines[0] -match '^\d+$') { [long]$lines[0] } else { 0 }
    $latest = if ($lines.Count -gt 1) { $lines[1].Trim() } else { '' }
    $notifiedText = (Read-KsUtf8 $notifiedFile).Trim()
    $notified = if ($notifiedText -match '^\d+$') { [long]$notifiedText } else { 0 }
    $out = New-Object Collections.Generic.List[string]
    foreach ($l in $applied) { $out.Add($l) }
    # 새 버전: GitHub 을 확인한 뒤 처음 한 번만 알림 (확인이 일주일에 한 번이므로 알림도 일주일에 한 번)
    if ($latest -and (ConvertTo-KsVersion $latest) -gt (ConvertTo-KsVersion $current) -and $last -gt $notified) {
        $out.Add("== 새 버전 $latest 있음 (현재 $current). 설치 방법 대신 '지금 이 세션에서 업데이트할까요?' 라고 묻고, 동의하면 update.ps1 ==")
        foreach ($l in @(Write-KsUpcoming)) { $out.Add($l) }
        Write-KsText $notifiedFile "$now"
    }
    # 일주일에 한 번: 백그라운드로 GitHub 확인(결과는 다음 번에 읽음), 예전 셸 로드 줄 점검
    if ($now - $last -ge $week) {
        Write-KsText $checkFile "$now`n$latest"
        try {
            Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-Refresh') | Out-Null
        } catch { }
        foreach ($l in @(Write-KsShellHint)) { $out.Add($l) }
    }
    if ($out.Count) {
        '[agent-keyring 알림] 하던 작업을 마친 뒤 사용자에게 짧게 전한다'
        $out
    }
    exit 0
}

Update-KsLatest
if (-not $latest) {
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
# 여기서 새 버전을 보여 주므로 자동 확인(-Notice)이 같은 내용을 다시 알리지 않게 함
Write-KsText $notifiedFile "$now"
if ($Check) {
    Write-Output "current=$current latest=$latest status=update-available"
    $applied
    Write-KsUpcoming
    Write-KsShellHint
    exit 0
}
# Claude Code 플러그인이면 claude CLI 로 마켓플레이스를 갱신하고 플러그인을 올린다.
# 사용자가 업데이트에 동의한 뒤에만 이 스크립트(적용 모드)를 부르므로 묻지 않고 바로 실행한다.
# 성공하면 $true. claude 가 없거나, 명령이 실패하거나, 설치 정보가 새 버전을 가리키지 않으면 $false (사유는 $script:claudeWhy)
$script:claudeWhy = ''
function Update-KsClaudePlugin {
    $root = Split-Path (Split-Path $skill -Parent) -Parent
    $mkt = Split-Path (Split-Path (Split-Path $root -Parent) -Parent) -Leaf
    $pdir = Split-Path (Split-Path (Split-Path (Split-Path $root -Parent) -Parent) -Parent) -Parent
    if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { $script:claudeWhy = 'claude 명령을 찾지 못했습니다'; return $false }
    $null = & claude plugin marketplace update $mkt 2>&1
    if ($LASTEXITCODE -ne 0) { $script:claudeWhy = "claude plugin marketplace update $mkt 실패"; return $false }
    $null = & claude plugin update "agent-keyring@$mkt" 2>&1
    if ($LASTEXITCODE -ne 0) { $script:claudeWhy = "claude plugin update agent-keyring@$mkt 실패"; return $false }
    $found = $false
    try {
        $j = Get-Content -LiteralPath (Join-Path $pdir 'installed_plugins.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($prop in $j.plugins.PSObject.Properties) {
            foreach ($e in @($prop.Value)) { if ($e.installPath -and ([string]$e.installPath).TrimEnd('\', '/') -like "*agent-keyring?$latest") { $found = $true } }
        }
    } catch { }
    if (-not $found) { $script:claudeWhy = "업데이트 뒤에도 설치 정보가 $latest 를 가리키지 않습니다"; return $false }
    return $true
}

# 에이전트의 플러그인 관리자가 설치한 곳이면 파일을 바꾸지 않는다. Claude Code 는 위의 Update-KsClaudePlugin 으로 올리고,
# 그 밖(Codex · Antigravity)이나 그것이 실패하면 그 관리자로 업데이트하게 안내한다
# (Gemini CLI 의 gemini skills install · 수동 복사는 아래에서 스킬 폴더를 바꾼다)
$ErrorActionPreference = 'Continue'
$claudeDone = ($skill -like '*\plugins\cache\*') -and (Update-KsClaudePlugin)
$ErrorActionPreference = 'Stop'
if ($claudeDone) {
    Write-KsText $seenFile $latest
    Write-Output "current=$current latest=$latest status=updated"
    $applied
    $remoteLog = Read-KsUtf8 $remoteLogFile
    if ($remoteLog) { Format-KsChanges "== 적용한 변경 내역 ($current → $latest) ==" $remoteLog $current $latest }
    Write-Output "Claude Code 플러그인을 $latest 로 올렸습니다. Claude Code 를 다시 시작하면 적용됩니다(지금 세션은 $current 로 동작)."
    Write-KsShellHint
    exit 0
}
$pluginHint = if ($skill -like '*\.codex\plugins\*') {
    'Codex 플러그인으로 설치되어 있습니다. codex plugin marketplace upgrade agent-place 로 마켓플레이스를 갱신한 뒤 Codex 의 /plugins 에서 agent-keyring 를 업데이트하십시오.'
} elseif ($skill -like '*\.gemini\config\plugins\*') {
    'Antigravity 플러그인으로 설치되어 있습니다. 저장소 최신본의 plugins\agent-keyring 폴더로 agy plugin install 을 다시 실행하십시오.'
} elseif ($skill -like '*\plugins\cache\*') {
    "플러그인으로 설치되어 있습니다. 자동 업데이트를 하지 못했습니다($script:claudeWhy). Claude Code 의 /plugin 에서 agent-place 마켓플레이스를 갱신한 뒤 agent-keyring 를 업데이트하십시오."
} else { '' }
if ($pluginHint) {
    Write-Output "current=$current latest=$latest status=plugin"
    $applied
    Write-KsUpcoming
    Write-Output $pluginHint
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
    Write-KsText $seenFile $latest
    Write-Output "current=$current latest=$latest status=updated"
    Format-KsChanges "== 적용한 변경 내역 ($current → $latest) ==" (Read-KsUtf8 (Join-Path $skill 'CHANGELOG.md')) $current $latest
    Write-Output "이전 버전은 $backup 에 두었습니다. 새 셸부터 반영됩니다."
    Write-KsShellHint
} finally {
    Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
