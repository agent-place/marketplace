# 2.1.x 이하가 PowerShell 프로필(Windows PowerShell 5.1 · PowerShell 7)에 남긴 셸 연동 코드를 찾거나 지운다
# (2.2.0 부터 셸 시작 때 환경 변수로 올리지 않음).
#   지우는 것: 예전 버전이 넣은 코드와 글자까지 같은 부분만 바꿔 치워 지운다. 범위(시작 ~ 끝 표시)로 지우지 않는다
#     - 표시 줄: # >>> agent-keyring >>> · # <<< agent-keyring <<< (예전 이름 keychain-secrets 도)
#     - 로드 코드: 셋업 · README 가 넣던 다섯 줄 로더($ks = @(Get-ChildItem ... load-env.ps1 ...) ~ Remove-Variable ks, 예전 이름도)
#   글자가 다른(고쳐 넣은) load-env.ps1 줄은 지우면 문법이 깨질 수 있어 건드리지 않고 위치만 알린다 (shell=manual)
#   백업은 사용자가 정한다: 지울 때 -Backup(<프로필>.bak-agent-keyring 에 백업) 또는 -NoBackup 중 하나를 꼭 준다. 파일의 BOM · 줄바꿈은 유지한다
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File clean-shell.ps1 -Check | -Backup | -NoBackup
# 출력 첫 줄: shell=clean (없음) | shell=found (있음, -Check) | shell=cleaned (지움) | shell=manual (직접 지워야 할 줄만 남음)
#   종료 코드: 0, 백업 여부를 주지 않으면 2
#   -Paths 로 볼 파일을 직접 줄 수 있다(시험용). 주지 않으면 현재 사용자의 PowerShell 프로필들
param([switch]$Check, [switch]$Backup, [switch]$NoBackup, [string[]]$Paths)
[Console]::OutputEncoding = [Text.Encoding]::UTF8

if (-not ($Check -or $Backup -or $NoBackup) -or ($Backup -and $NoBackup)) {
    '백업 여부를 정해 다시 실행: -Backup (<프로필>.bak-agent-keyring 에 백업) 또는 -NoBackup. 찾기만 하려면 -Check'
    exit 2
}

$template = @'
$ks = @(Get-ChildItem "$HOME\.claude\plugins\cache\*\NAME\*\skills\NAME\scripts\windows\load-env.ps1" -ErrorAction SilentlyContinue |
    Sort-Object { try { [version]$_.Directory.Parent.Parent.Parent.Parent.Name } catch { [version]'0.0' } } -Descending) +
    @(Get-Item "$HOME\.claude\skills\NAME\scripts\windows\load-env.ps1" -ErrorAction SilentlyContinue)
if ($ks) { . $ks[0].FullName }
Remove-Variable ks
'@ -replace "`r`n", "`n"
$names = @('agent-keyring', 'keychain-secrets')
$loaders = @($names | ForEach-Object { $template.Replace('NAME', $_).TrimEnd() })
$markers = @($names | ForEach-Object { "# >>> $_ >>>"; "# <<< $_ <<<" })
$leftoverPattern = '(agent-keyring|keychain-secrets)[\\/].*load-env\.ps1'

$docs = [Environment]::GetFolderPath('MyDocuments')
if (-not $Paths) {
    $Paths = @(
        (Join-Path $docs 'WindowsPowerShell\Microsoft.PowerShell_profile.ps1'),
        (Join-Path $docs 'PowerShell\Microsoft.PowerShell_profile.ps1'),
        (Join-Path $docs 'WindowsPowerShell\profile.ps1'),
        (Join-Path $docs 'PowerShell\profile.ps1')
    )
}

$results = @()
foreach ($pf in @($Paths | Where-Object { Test-Path -LiteralPath $_ })) {
    $bytes = [IO.File]::ReadAllBytes($pf)
    $bom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
    $text = [IO.File]::ReadAllText($pf, [Text.Encoding]::UTF8)
    $crlf = $text.Contains("`r`n")
    $norm = $text -replace "`r`n", "`n"
    $removed = New-Object Collections.Generic.List[string]
    # 1) 여러 줄 로더: 글자까지 같은 부분만 바꿔 치움 (로더 뒤 줄바꿈까지)
    foreach ($l in $loaders) {
        while (($idx = $norm.IndexOf($l, [StringComparison]::Ordinal)) -ge 0) {
            $after = $idx + $l.Length
            if ($after -lt $norm.Length -and $norm[$after] -eq "`n") { $after++ }
            $norm = $norm.Remove($idx, $after - $idx)
            foreach ($x in ($l -split "`n")) { $removed.Add("  $($x.Trim())") }
        }
    }
    # 2) 표시 줄: 줄 전체가 표시 문구인 줄만 지움
    $kept = New-Object Collections.Generic.List[string]
    $manual = New-Object Collections.Generic.List[string]
    foreach ($line in ($norm -split "`n")) {
        if ($markers -contains $line.Trim()) { $removed.Add("  $($line.Trim())"); continue }
        if ($line -match $leftoverPattern) { $manual.Add("  $line") }
        $kept.Add($line)
    }
    if (-not $removed.Count -and -not $manual.Count) { continue }
    $new = (($kept -join "`n").TrimEnd()) + "`n"
    if ($crlf) { $new = $new -replace "`n", "`r`n" }
    $results += [pscustomobject]@{ Path = $pf; Changed = [bool]$removed.Count; New = $new; Bom = $bom; Removed = $removed; Manual = $manual }
}

if (-not $results.Count) { 'shell=clean'; exit 0 }
$anyChange = @($results | Where-Object { $_.Changed }).Count -gt 0
if ($Check) {
    if ($anyChange) { 'shell=found' } else { 'shell=manual' }
    foreach ($r in $results) {
        if ($r.Changed) { "예전 셸 연동 코드가 $($r.Path) 에 남아 있음 (2.2.0 부터 쓰지 않음). 지울 줄:"; $r.Removed }
        if ($r.Manual.Count) { "직접 지워야 함: $($r.Path) 의 아래 줄은 예전 버전이 넣은 코드와 글자가 달라 건드리지 않음"; $r.Manual }
    }
    if ($anyChange) { "지우려면 사용자에게 지울지 · 백업할지 물은 뒤: $PSCommandPath -Backup (<프로필>.bak-agent-keyring 에 백업) 또는 -NoBackup" }
    exit 0
}

if ($anyChange) { 'shell=cleaned' } else { 'shell=manual' }
foreach ($r in $results) {
    if ($r.Changed) {
        if ($Backup) { Copy-Item -LiteralPath $r.Path -Destination ($r.Path + '.bak-agent-keyring') -Force }
        [IO.File]::WriteAllText($r.Path, $r.New, (New-Object Text.UTF8Encoding($r.Bom)))
        "지움: $($r.Path) ($(if ($Backup) { "백업: $($r.Path).bak-agent-keyring" } else { '백업 없음 (-NoBackup)' }))"
        $r.Removed
    }
    if ($r.Manual.Count) { "직접 지워야 함: $($r.Path) 의 아래 줄은 예전 버전이 넣은 코드와 글자가 달라 건드리지 않음 (지우면 문법이 깨질 수 있음)"; $r.Manual }
}
'새 PowerShell 창부터 반영된다. 이미 열린 창의 환경 변수는 그 창을 닫아야 사라진다'
