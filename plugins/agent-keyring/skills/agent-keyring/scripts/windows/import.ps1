# 평문 파일에 적힌 비밀 값을 자격 증명 관리자 keyring/<NAME> 항목으로 옮긴다 (Windows). 값은 출력하지 않는다
#   대상: .env(.env.*) · _netrc(.netrc) · pgpass.conf(.pgpass) · .aws\credentials · .git-credentials. 종류는 파일 이름으로 가른다
# 사용:
#   powershell -File import.ps1 scan [-Path 파일;파일]
#       옮길 수 있는 값의 목록. 번호 · 제안 이름 · 사용자 이름 · 웹사이트 · 출처 · 값 길이 · 상태(새 항목 | 이미 있음)를 탭으로 구분
#       -Path 가 없으면 현재 폴더의 .env · .env.*(예시 파일 제외)와 홈 폴더 · %APPDATA% 의 위 파일 중 있는 것을 읽는다
#   powershell -File import.ps1 apply [-Path 파일;파일] [-RemoveSource (-Backup | -NoBackup)] 번호[=이름] ...
#       고른 번호를 옮긴다. =이름 으로 제안 이름을 바꾼다. 같은 이름의 항목이 이미 있으면 건너뛴다
#       -RemoveSource: 옮긴 값을 원본 파일에서 지운다(.env 는 그 줄을 주석으로 바꿈). 백업 여부(-Backup · -NoBackup)를 꼭 정한다
# 종료 코드: 0 성공, 1 하나라도 실패 · 건너뜀, 2 사용법 오류, 6 키링이 잠겨 있음
# import.sh(macOS)와 같은 규칙
param(
    [Parameter(Position = 0)][string]$Mode,
    [string[]]$Path,
    [switch]$RemoveSource,
    [switch]$Backup,
    [switch]$NoBackup,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Pick
)

. (Join-Path $PSScriptRoot 'kc.ps1')  # kc.ps1 의 param($Command …)이 이 범위에 들어오므로 여기서는 $Mode 를 씀
[Console]::OutputEncoding = [Text.Encoding]::UTF8

if ($Mode -notin @('scan', 'apply')) {
    '사용: import.ps1 scan [-Path 파일;파일] | import.ps1 apply [-Path 파일;파일] [-RemoveSource (-Backup | -NoBackup)] 번호[=이름] ...'
    exit 2
}

$files = @()
foreach ($p in @($Path)) {
    foreach ($q in ([string]$p).Split(';')) { if ($q.Trim()) { $files += $q.Trim() } }
}
if (-not $files.Count) {
    foreach ($f in @(Get-ChildItem -Force -File -Filter '.env*' -ErrorAction SilentlyContinue)) {
        if ($f.Name -ne '.env' -and -not $f.Name.StartsWith('.env.')) { continue }
        if ($f.Name -match '\.(example|sample|template|dist|defaults)$') { continue }
        $files += $f.FullName
    }
    foreach ($f in @((Join-Path $HOME '_netrc'), (Join-Path $HOME '.netrc'), (Join-Path $env:APPDATA 'postgresql\pgpass.conf'),
            (Join-Path $HOME '.pgpass'), (Join-Path $HOME '.aws\credentials'), (Join-Path $HOME '.git-credentials'))) {
        if (Test-Path -LiteralPath $f -PathType Leaf) { $files += $f }
    }
}

# 후보: Name · User · Site · Memo · Value · File · Line · Remove(comment · delete · netrc) · Key(.env 변수 이름)
$cands = New-Object System.Collections.ArrayList

# 이름 규칙(영문 대문자 · 숫자 · _)에 맞게 바꿈. 내부용 KS_ 로 시작하면 앞에 IMPORTED_ 를 붙임
function ConvertTo-ImportName([string]$Text) {
    $v = $Text.ToUpperInvariant().Replace('*', 'ANY')
    $v = ($v -creplace '[^A-Z0-9_]', '_') -replace '_+', '_'
    $v = $v.Trim('_')
    if (-not $v) { $v = 'IMPORTED' }
    if ($v.StartsWith('KS_')) { $v = 'IMPORTED_' + $v }
    return $v
}

function Get-ShortPath([string]$File) {
    if ($File.StartsWith($HOME, [StringComparison]::OrdinalIgnoreCase)) { return '~' + $File.Substring($HOME.Length) }
    return $File
}

function Add-Candidate([string]$Name, [string]$User, [string]$Site, [string]$Memo, [string]$Value, [string]$File, [int]$Line, [string]$Remove, [string]$Key = '') {
    if ($Memo.Length -gt 256) { $Memo = $Memo.Substring(0, 256) }
    [void]$cands.Add([pscustomobject]@{ Name = $Name; User = $User; Site = $Site; Memo = $Memo; Value = $Value; File = $File; Line = $Line; Remove = $Remove; Key = $Key })
}

# 파일 읽기. 줄 끝의 \r 은 남겨 두어 다시 쓸 때 줄바꿈 방식을 지킨다. BOM 여부도 함께 돌려줌
function Read-SourceFile([string]$File) {
    $bytes = [IO.File]::ReadAllBytes($File)
    $bom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
    $text = if ($bom) { [Text.Encoding]::UTF8.GetString($bytes, 3, $bytes.Length - 3) } else { [Text.Encoding]::UTF8.GetString($bytes) }
    return @{ Bom = $bom; Lines = $text.Split("`n") }
}

function Read-Env([string]$File) {
    $lines = (Read-SourceFile $File).Lines
    $kv = @{}; $kl = @{}; $keys = New-Object System.Collections.ArrayList
    for ($i = 0; $i -lt $lines.Count; $i++) {
        $l = $lines[$i].TrimEnd("`r")
        $m = [regex]::Match($l, '^\s*(export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$')
        if (-not $m.Success) { continue }
        $key = $m.Groups[2].Value; $val = $m.Groups[3].Value
        if ($val.StartsWith('"')) {
            $sb = New-Object Text.StringBuilder; $esc = $false; $closed = $false
            for ($j = 1; $j -lt $val.Length; $j++) {
                $ch = $val[$j]
                if ($esc) {
                    switch -CaseSensitive ($ch) { 'n' { [void]$sb.Append("`n") } 'r' { [void]$sb.Append("`r") } 't' { [void]$sb.Append("`t") } default { [void]$sb.Append($ch) } }
                    $esc = $false
                } elseif ($ch -eq '\') { $esc = $true }
                elseif ($ch -eq '"') { $closed = $true; break }
                else { [void]$sb.Append($ch) }
            }
            if (-not $closed) { continue }  # 여러 줄 값은 옮기지 않음
            $val = $sb.ToString()
        } elseif ($val.StartsWith("'")) {
            $rest = $val.Substring(1)
            $end = $rest.IndexOf("'")
            if ($end -lt 0) { continue }
            $val = $rest.Substring(0, $end)
        } else {
            $val = ($val -replace '\s#.*$', '').TrimEnd()
        }
        $k = $key.ToUpperInvariant()
        if (-not $kv.ContainsKey($k)) { [void]$keys.Add($key) }  # 같은 변수가 또 나오면 뒤의 값을 씀
        $kv[$k] = $val; $kl[$k] = $i + 1
    }
    foreach ($key in $keys) {
        $k = $key.ToUpperInvariant()
        $val = $kv[$k]
        if (-not $val -or $val.StartsWith('$')) { continue }
        # URL 안에 사용자 이름 · 암호가 든 값 (DATABASE_URL=postgres://user:pw@host/db 등)
        $m = [regex]::Match($val, '^([A-Za-z][A-Za-z0-9+.-]*)://([^:/@]+):([^@/]*)@(.+)$')
        if ($m.Success) {
            if (-not $m.Groups[3].Value) { continue }
            $base = $k
            foreach ($suf in @('_CONNECTION_STRING', '_URL', '_URI', '_DSN')) { if ($base.EndsWith($suf)) { $base = $base.Substring(0, $base.Length - $suf.Length); break } }
            Add-Candidate (ConvertTo-ImportName $base) ([Uri]::UnescapeDataString($m.Groups[2].Value)) ($m.Groups[1].Value + '://' + ($m.Groups[4].Value -replace '\?.*$', '')) `
                "$(Get-ShortPath $File) 의 $key 에서 옮김 (URL 의 사용자 이름 · 암호)" ([Uri]::UnescapeDataString($m.Groups[3].Value)) $File $kl[$k] 'comment' $key
            continue
        }
        if ($k -notmatch '(PASS|PWD|SECRET|TOKEN|APIKEY|API_KEY|ACCESS_KEY|PRIVATE_KEY|AUTH|CREDENTIAL)') { continue }
        if ($k -match '_(URL|URI|HOST|ENDPOINT|DOMAIN|PATH|FILE|ID|USER|USERNAME|NAME|TYPE|MODE|ENABLED|METHOD|PROVIDER|PORT|TIMEOUT|EXPIRES|EXPIRY|TTL|LENGTH|HEADER|ALGORITHM)$') { continue }
        if ($val -match '^(true|false|yes|no|on|off|none|null)$' -or $val -match '^\d+$') { continue }
        $base = $k
        foreach ($suf in @('_ACCESS_TOKEN', '_AUTH_TOKEN', '_API_TOKEN', '_SECRET_KEY', '_API_KEY', '_APIKEY', '_PASSWORD', '_PASSWD', '_SECRET', '_TOKEN', '_PASS', '_PWD', '_KEY')) {
            if ($base.EndsWith($suf) -and $base -ne $suf) { $base = $base.Substring(0, $base.Length - $suf.Length); break }
        }
        $u = ''; $s = ''
        foreach ($suf in @('_USER', '_USERNAME', '_LOGIN', '_EMAIL')) { if ($kv[$base + $suf]) { $u = $kv[$base + $suf]; break } }
        foreach ($suf in @('_URL', '_BASE_URL', '_ENDPOINT', '_HOST', '_SERVER', '_DOMAIN')) {
            $c = $kv[$base + $suf]
            if ($c -and $c -notmatch '://[^/]*:[^/]*@') { $s = $c; break }
        }
        Add-Candidate (ConvertTo-ImportName $base) $u $s "$(Get-ShortPath $File) 의 $key 에서 옮김" $val $File $kl[$k] 'comment' $key
    }
}

function Read-Netrc([string]$File) {
    $lines = (Read-SourceFile $File).Lines
    $toks = New-Object System.Collections.ArrayList
    $skip = $false
    for ($i = 0; $i -lt $lines.Count; $i++) {
        $l = $lines[$i].TrimEnd("`r")
        if ($skip) { if (-not $l.Trim()) { $skip = $false }; continue }
        foreach ($w in ($l -split '\s+' | Where-Object { $_ })) {
            if ($w -eq 'macdef') { $skip = $true; break }
            [void]$toks.Add(@{ W = $w; L = $i + 1 })
        }
    }
    $st = @{ Host = ''; User = ''; Pw = ''; Line = 0 }
    $flush = {
        if ($st.Pw) {
            $nm = if ($st.Host -eq 'default') { 'NETRC_DEFAULT' } else { ConvertTo-ImportName $st.Host }
            $site = if ($st.Host -eq 'default') { '' } else { 'https://' + $st.Host }
            Add-Candidate $nm $st.User $site "$(Get-ShortPath $File) 의 machine $($st.Host) 에서 옮김" $st.Pw $File $st.Line 'netrc'
        }
        $st.Host = ''; $st.User = ''; $st.Pw = ''; $st.Line = 0
    }
    $expect = ''
    foreach ($t in $toks) {
        $w = $t.W
        # 앞 낱말이 키워드였으면 이 낱말은 그 값
        if ($expect) {
            if ($expect -eq 'machine') { $st.Host = $w }
            elseif ($expect -eq 'login') { $st.User = $w }
            elseif ($expect -eq 'password') { $st.Pw = $w; $st.Line = $t.L }
            $expect = ''
        } elseif ($w -ceq 'machine') { & $flush; $expect = 'machine' }
        elseif ($w -ceq 'default') { & $flush; $st.Host = 'default' }
        elseif ($w -cin @('login', 'password', 'account')) { $expect = $w }
    }
    & $flush
}

function Read-Pgpass([string]$File) {
    $lines = (Read-SourceFile $File).Lines
    for ($i = 0; $i -lt $lines.Count; $i++) {
        $l = $lines[$i].TrimEnd("`r")
        if (-not $l -or $l.StartsWith('#')) { continue }
        $fl = New-Object System.Collections.ArrayList; $sb = New-Object Text.StringBuilder; $esc = $false
        foreach ($ch in $l.ToCharArray()) {
            if ($esc) { [void]$sb.Append($ch); $esc = $false }
            elseif ($ch -eq '\') { $esc = $true }
            elseif ($ch -eq ':' -and $fl.Count -lt 4) { [void]$fl.Add($sb.ToString()); [void]$sb.Clear() }
            else { [void]$sb.Append($ch) }
        }
        [void]$fl.Add($sb.ToString())
        if ($fl.Count -ne 5 -or -not $fl[4]) { continue }
        $site = if ($fl[0] -eq '*') { '' } else { "postgresql://$($fl[0]):$($fl[1])/$($fl[2])" }
        Add-Candidate (ConvertTo-ImportName "PG_$($fl[0])_$($fl[2])") $fl[3] $site `
            "$(Get-ShortPath $File) 에서 옮김 (PostgreSQL $($fl[0]):$($fl[1])/$($fl[2]))" $fl[4] $File ($i + 1) 'delete'
    }
}

function Read-Aws([string]$File) {
    $lines = (Read-SourceFile $File).Lines
    $st = @{ Sec = ''; Id = ''; Secret = ''; Line = 0 }
    $flush = {
        if ($st.Secret) {
            Add-Candidate (ConvertTo-ImportName ('AWS_' + ($st.Sec -replace '^profile ', ''))) $st.Id 'https://aws.amazon.com' `
                "$(Get-ShortPath $File) 의 [$($st.Sec)] 에서 옮김. 사용자 이름은 액세스 키 ID" $st.Secret $File $st.Line 'delete'
        }
        $st.Id = ''; $st.Secret = ''; $st.Line = 0
    }
    for ($i = 0; $i -lt $lines.Count; $i++) {
        $l = $lines[$i].TrimEnd("`r")
        $m = [regex]::Match($l, '^\s*\[([^\]]+)\]\s*$')
        if ($m.Success) { & $flush; $st.Sec = $m.Groups[1].Value; continue }
        $m = [regex]::Match($l, '^\s*([A-Za-z_]+)\s*=\s*(.*\S)\s*$')
        if ($m.Success) {
            switch ($m.Groups[1].Value.ToLowerInvariant()) {
                'aws_access_key_id' { $st.Id = $m.Groups[2].Value }
                'aws_secret_access_key' { $st.Secret = $m.Groups[2].Value; $st.Line = $i + 1 }
            }
        }
    }
    & $flush
}

function Read-GitCred([string]$File) {
    $lines = (Read-SourceFile $File).Lines
    for ($i = 0; $i -lt $lines.Count; $i++) {
        $m = [regex]::Match($lines[$i].TrimEnd("`r"), '^([A-Za-z][A-Za-z0-9+.-]*)://([^:/@]*):([^@]*)@([^/]+)(/.*)?$')
        if (-not $m.Success -or -not $m.Groups[3].Value) { continue }
        $h = $m.Groups[4].Value
        Add-Candidate (ConvertTo-ImportName ('GIT_' + ($h -replace ':.*$', ''))) ([Uri]::UnescapeDataString($m.Groups[2].Value)) ($m.Groups[1].Value + '://' + $h) `
            "$(Get-ShortPath $File) 에서 옮김 (git 자격 증명 $h)" ([Uri]::UnescapeDataString($m.Groups[3].Value)) $File ($i + 1) 'delete'
    }
}

foreach ($f in $files) {
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { "읽을 수 없음: $f"; continue }
    $f = (Resolve-Path -LiteralPath $f).ProviderPath
    $leaf = Split-Path $f -Leaf
    $parent = Split-Path (Split-Path $f -Parent) -Leaf
    try {
        if ($leaf -in @('.netrc', '_netrc')) { Read-Netrc $f }
        elseif ($leaf -in @('.pgpass', 'pgpass.conf')) { Read-Pgpass $f }
        elseif ($leaf -eq '.git-credentials') { Read-GitCred $f }
        elseif ($leaf -eq 'credentials' -and $parent -eq '.aws') { Read-Aws $f }
        else { Read-Env $f }
    } catch {
        "읽을 수 없음: $f ($($_.Exception.Message))"
    }
}

# 같은 제안 이름이 여럿이면 뒤에 _2 · _3 … 을 붙임
$seen = @{}
foreach ($c in $cands) {
    $base = $c.Name; $n = 2
    while ($seen.ContainsKey($c.Name)) { $c.Name = "${base}_$n"; $n++ }
    $seen[$c.Name] = $true
}

function Clear-Values { foreach ($c in $cands) { $c.Value = $null } }

if ($Mode -eq 'scan') {
    if (-not $cands.Count) { '옮길 값 없음'; exit 0 }
    "번호`t이름`t사용자 이름`t웹사이트`t출처`t길이`t상태"
    for ($i = 0; $i -lt $cands.Count; $i++) {
        $c = $cands[$i]
        $state = if (Get-KsItem $c.Name) { '이미 있음' } else { '새 항목' }
        $user = if ($c.User) { $c.User } else { $env:USERNAME }
        "$($i + 1)`t$($c.Name)`t$user`t$($c.Site)`t$(Get-ShortPath $c.File):$($c.Line)`t$($c.Value.Length)`t$state"
    }
    Clear-Values
    exit 0
}

# apply
if ($RemoveSource -and -not ($Backup -or $NoBackup)) { '-RemoveSource 는 -Backup 또는 -NoBackup 을 함께 줌'; Clear-Values; exit 2 }
if ($Backup -and $NoBackup) { '-Backup 과 -NoBackup 중 하나만 줌'; Clear-Values; exit 2 }
$sel = @($Pick | Where-Object { $_ })
if (-not $sel.Count) { '옮길 번호를 줌 (먼저 scan 으로 확인)'; Clear-Values; exit 2 }
# 잠겨 있으면 옮기기 전에 승인을 받는다(중간에 멈추지 않게)
try { Assert-KsReady } catch { Get-KsInnerMessage $_; Clear-Values; exit (Get-KsErrorCode $_) }

$failed = 0; $moved = 0
$rmLines = @{}   # "파일`n줄" -> 동작(comment:이름:변수 · delete · netrc)
foreach ($s in $sel) {
    $num = $s.Split('=')[0]; $nm = ''
    if ($s.Contains('=')) { $nm = $s.Substring($s.IndexOf('=') + 1) }
    $n = 0
    if (-not [int]::TryParse($num, [ref]$n) -or $n -lt 1 -or $n -gt $cands.Count) { "건너뜀: $s (없는 번호)"; $failed = 1; continue }
    $c = $cands[$n - 1]
    if (-not $nm) { $nm = $c.Name }
    if (-not (Test-KsName $nm) -or (Test-KsInternal $nm)) { "건너뜀: $n (이름 규칙에 맞지 않음: $nm)"; $failed = 1; continue }
    if (Get-KsItem $nm) { "건너뜀: $n (keyring/$nm 이 이미 있음. 다른 이름으로: $n=새이름)"; $failed = 1; continue }
    $site = $c.Site
    if ([Text.Encoding]::UTF8.GetByteCount($site) -gt 256) { $site = '' }
    $user = if ($c.User) { $c.User } else { $env:USERNAME }
    try {
        [void](Save-KsItem $nm $user $c.Value $site $c.Memo)
        if (-not (Get-KsItem $nm)) { throw '저장을 확인하지 못함' }
    } catch {
        "실패: $n $($_.Exception.Message) (원본 유지)"; $failed = 1; continue
    }
    "옮김: $(Get-ShortPath $c.File):$($c.Line) -> keyring/$nm (길이 $($c.Value.Length))"
    $moved++
    $rmLines["$($c.File)`n$($c.Line)"] = if ($c.Remove -eq 'comment') { "comment:${nm}:$($c.Key)" } else { $c.Remove }
}
Clear-Values

if ($RemoveSource -and $rmLines.Count) {
    $byFile = @{}
    foreach ($k in $rmLines.Keys) { $byFile[$k.Split("`n")[0]] = $true }
    foreach ($f in $byFile.Keys) {
        $src = Read-SourceFile $f
        $out = New-Object System.Collections.ArrayList
        for ($i = 0; $i -lt $src.Lines.Count; $i++) {
            $line = $src.Lines[$i]
            $act = $rmLines["$f`n$($i + 1)"]
            if (-not $act) { [void]$out.Add($line); continue }
            $cr = if ($line.EndsWith("`r")) { "`r" } else { '' }
            if ($act.StartsWith('comment:')) {
                $a = $act.Substring(8).Split(':')
                [void]$out.Add("# $($a[1]): agent-keyring 으로 옮김 (keyring/$($a[0]))$cr")
            } elseif ($act -eq 'netrc') {
                $w = @($line.TrimEnd("`r") -split '\s+' | Where-Object { $_ })
                $keep = New-Object System.Collections.ArrayList
                for ($j = 0; $j -lt $w.Count; $j++) {
                    if ($w[$j] -ceq 'password' -and $j + 1 -lt $w.Count) { $j++; continue }
                    [void]$keep.Add($w[$j])
                }
                [void]$out.Add(($keep -join ' ') + $cr)
            }
            # delete: 줄을 넣지 않음
        }
        if ($Backup) {
            $bak = "$f.bak-agent-keyring"
            if (Test-Path -LiteralPath $bak) { $bak = "$f.bak-agent-keyring-$(Get-Date -Format yyyyMMddHHmmss)" }
            Copy-Item -LiteralPath $f -Destination $bak
            "백업: $(Get-ShortPath $bak) (원래 값이 들어 있음. 확인한 뒤 지움)"
        }
        $bytes = [Text.Encoding]::UTF8.GetBytes(($out -join "`n"))
        if ($src.Bom) { $bytes = [byte[]](@(0xEF, 0xBB, 0xBF) + $bytes) }
        [IO.File]::WriteAllBytes($f, $bytes)
        "원본에서 지움: $(Get-ShortPath $f)"
    }
} elseif (-not $RemoveSource -and $moved) {
    '원본 파일의 값은 그대로 남아 있음. 지우려면 -RemoveSource 로 다시 실행'
}
if ($moved) { Invoke-KsAutoSync }
exit $failed
