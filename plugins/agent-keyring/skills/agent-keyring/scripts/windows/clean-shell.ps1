# 2.1.x 이하가 PowerShell 프로필(Windows PowerShell 5.1 · PowerShell 7)에 남긴 셸 연동 로드 줄을 찾거나 지운다
# (2.2.0 부터 셸 시작 때 환경 변수로 올리지 않음).
#   지우는 것: 표시 블록(# >>> agent-keyring >>> ~ # <<< agent-keyring <<<, 예전 이름 keychain-secrets 블록)과
#              표시 블록 밖에 직접 넣은 README 의 로더(여러 줄)를 글자 그대로 찾은 경우
#   로더를 고쳐 넣은 경우처럼 글자 그대로 찾지 못한 load-env.ps1 줄은 지우면 문법이 깨질 수 있어 건드리지 않고 위치만 알린다
#   지우기 전에 <프로필>.bak-agent-keyring 에 백업한다. 다른 줄은 건드리지 않고, 파일의 BOM 유무를 유지한다
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File clean-shell.ps1 [-Check]
# 출력 첫 줄: shell=clean (없음) | shell=found (있음, -Check) | shell=cleaned (지움) | shell=manual (직접 지워야 할 줄만 남음)
#   -Paths 로 볼 파일을 직접 줄 수 있다(시험용). 주지 않으면 현재 사용자의 PowerShell 프로필들
param([switch]$Check, [string[]]$Paths)
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$blockPattern = '(?s)\r?\n?# >>> (agent-keyring|keychain-secrets) >>>.*?# <<< (agent-keyring|keychain-secrets) <<<[ \t]*\r?\n?'
$loadLinePattern = '(agent-keyring|keychain-secrets)[\\/].*load-env\.ps1'
# 2.1.x README · 셋업이 넣던 로더 (줄바꿈은 비교할 때 LF 로 맞춤)
$loaders = @(
    @'
$ks = @(Get-ChildItem "$HOME\.claude\plugins\cache\*\agent-keyring\*\skills\agent-keyring\scripts\windows\load-env.ps1" -ErrorAction SilentlyContinue |
    Sort-Object { try { [version]$_.Directory.Parent.Parent.Parent.Parent.Name } catch { [version]'0.0' } } -Descending) +
    @(Get-Item "$HOME\.claude\skills\agent-keyring\scripts\windows\load-env.ps1" -ErrorAction SilentlyContinue)
if ($ks) { . $ks[0].FullName }
Remove-Variable ks
'@
)

$docs = [Environment]::GetFolderPath('MyDocuments')
if (-not $Paths) {
    $Paths = @(
        (Join-Path $docs 'WindowsPowerShell\Microsoft.PowerShell_profile.ps1'),
        (Join-Path $docs 'PowerShell\Microsoft.PowerShell_profile.ps1'),
        (Join-Path $docs 'WindowsPowerShell\profile.ps1'),
        (Join-Path $docs 'PowerShell\profile.ps1')
    )
}
$profiles = @($Paths | Where-Object { Test-Path -LiteralPath $_ })

$results = @()
foreach ($pf in $profiles) {
    $bytes = [IO.File]::ReadAllBytes($pf)
    $bom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
    $text = [IO.File]::ReadAllText($pf, [Text.Encoding]::UTF8)
    if (-not ($text -match $blockPattern) -and -not ($text -match $loadLinePattern)) { continue }
    $crlf = $text.Contains("`r`n")
    $new = [regex]::Replace($text, $blockPattern, "`n")
    $norm = $new -replace "`r`n", "`n"
    foreach ($l in $loaders) {
        $norm = $norm.Replace(($l -replace "`r`n", "`n").TrimEnd() + "`n", '')
        $norm = $norm.Replace(($l -replace "`r`n", "`n").TrimEnd(), '')
    }
    $norm = $norm.TrimEnd() + "`n"
    $new = if ($crlf) { $norm -replace "`n", "`r`n" } else { $norm }
    $left = @(($new -split "`r?`n") | Select-String -Pattern $loadLinePattern | ForEach-Object { "  $($_.LineNumber): $($_.Line.Trim())" })
    $results += [pscustomobject]@{ Path = $pf; Changed = ($new -ne $text); New = $new; Bom = $bom; Left = $left
        Found = @(($text -split "`r?`n") | Select-String -Pattern "$loadLinePattern|# (>>>|<<<) (agent-keyring|keychain-secrets)" | ForEach-Object { "  $($_.LineNumber): $($_.Line.Trim())" }) }
}

if (-not $results.Count) { 'shell=clean'; exit 0 }
if ($Check) {
    'shell=found'
    foreach ($r in $results) {
        "예전 셸 로드 줄이 $($r.Path) 에 남아 있음 (2.2.0 부터 쓰지 않음). 지우려면 clean-shell.ps1 실행:"
        $r.Found
    }
    exit 0
}

$manual = @()
$cleaned = @()
foreach ($r in $results) {
    if ($r.Changed) {
        Copy-Item -LiteralPath $r.Path -Destination ($r.Path + '.bak-agent-keyring') -Force
        [IO.File]::WriteAllText($r.Path, $r.New, (New-Object Text.UTF8Encoding($r.Bom)))
        $cleaned += $r
    }
    if ($r.Left.Count) { $manual += $r }
}
if ($cleaned.Count) { 'shell=cleaned' } else { 'shell=manual' }
foreach ($r in $cleaned) { "지움: $($r.Path) (백업: $($r.Path).bak-agent-keyring)" }
foreach ($r in $manual) {
    "직접 지워야 함: $($r.Path) 의 아래 줄은 고쳐 넣은 로더라 자동으로 지우지 않음 (지우면 문법이 깨질 수 있음)"
    $r.Left
}
'새 PowerShell 창부터 반영된다. 이미 열린 창의 환경 변수는 그 창을 닫아야 사라진다'
