# agent-keyring 의 Windows 핵심. 항목은 자격 증명 관리자 keyring/<NAME> 에 두고, Bitwarden 이 연결돼 있으면 금고와 양방향으로 동기화한다(bw.ps1). 추가 설치 없음.
# 사용:
#   . kc.ps1                                 함수만 불러옴 (save.ps1 · sync.ps1 · with-keyring.ps1 · export-env.ps1 · import.ps1 이 사용)
#   . kc.ps1; Invoke-WithKeyring JIRA { ... } 고른 항목 · 칸만(NAME[:칸+칸]) 환경 변수로 넣고 스크립트 블록을 실행한 뒤 바로 지움 (PowerShell 도구용)
#   powershell -File kc.ps1 list             이름 · 사용자 이름 · 웹사이트 · 메모를 탭으로 구분해 출력 (암호 제외)
#                                            알릴 것(업데이트 · 변경 내역)이 있으면 update.ps1 -Notice 의 출력을 덧붙인다 (KS_NOTICE=0 이면 하지 않음)
#                                            동기화 실패 알림은 Invoke-KsSyncNotice
#                                            자동 받기: Bitwarden 이 연결돼 있으면 목록 전에 Invoke-KsAutoPull list (마지막 동기화가 하루보다 오래됐으면 동기화하고 15초까지 기다림).
#                                            거른 목록은 이 PC 에서 먼저 찾아, 있으면 기다리지 않고 뒤에서 돌리고(-NoWait),
#                                            없으면 list(하루) · miss(1시간) 주기로 동기화를 기다려 한 번 더 거른다. 결과는 "== 자동 받기 ==" 아래
#                                            메모의 만료일이 지났거나 7일 안이면 [agent-keyring 알림] 만료 줄도 덧붙인다
#   powershell -File kc.ps1 list [-Site 주소] [-Match 단어] [-Any] [-Save keyring/NAME [-SaveUser U] [-SaveSite S] [-SaveMemo M]]
#                                            거른 목록 · 한 번에 찾기. -Save: 맞는 항목이 없으면 같은 프로세스에서 save.ps1 입력창을 띄움
#   powershell -File kc.ps1 list -Query "자연어 요청" [-Top N] [-Site 주소] [-Match 단어] [-Any]
#                                            순위 검색(BM25, macOS · 리눅스 search.js 와 같음). 단어(한글은 두 글자씩)가 많이 맞는 순서로 최대 N개(기본 10)
#   powershell -File kc.ps1 get NAME FIELD   속성 하나 출력 (FIELD: user | site | memo). 항목이 없으면 종료 코드 44
#   powershell -File kc.ps1 rename OLD NEW   이름만 변경. 새 이름이 있으면 종료 코드 1
#   powershell -File kc.ps1 delete NAME      삭제. 항목이 없으면 종료 코드 44
#   powershell -File kc.ps1 migrate [-DryRun] 예전 접두어(aisecrets/ · env/) 항목을 keyring/ 로 옮김
#   powershell -File kc.ps1 put              표준 입력(제목 · 사용자 이름 · 웹사이트 · 메모 한 줄씩, 나머지 전부가 암호)으로 저장(시험 · 자동화용)
#                                            rename · delete · migrate · put · save.ps1 · import.ps1 뒤에는 자동 동기화(Bitwarden 연결 · autoSync 가 false 가 아닐 때)
#   powershell -File kc.ps1 setup            Bitwarden 셋업 창(서버 주소 · API 키 · 마스터 암호)으로 잠금 해제
#   powershell -File kc.ps1 unlock           표준 입력의 마스터 암호로 잠금 해제(셋업을 마친 뒤 · 시험용)
#   powershell -File kc.ps1 status           서버 · 계정 · 잠금 해제 여부 · 동기화한 항목 수 · 마지막으로 받은 시각
#   powershell -File kc.ps1 disconnect       Bitwarden 연결 해지(내부 항목 · 로컬 사본 · 기준 상태 · 설정을 지움, 자격 증명 관리자 항목과 금고는 그대로)
#   powershell -File kc.ps1 folders [폴더,폴더] 동기화할 폴더 선택 창(keyring 폴더는 늘 포함, 다른 폴더는 읽기 전용). 이름을 주면 창 없이 그 폴더로
# 종료 코드: 0 성공, 1 실패, 2 오프라인 · 사용법 오류, 4 잠금 해제 필요, 5 마스터 암호 틀림, 44 항목 없음
# -Site · -Match 는 별칭. 이 파일을 점 소싱하면 param 변수가 부른 쪽 변수를 덮으므로(save.ps1 의 $Site 등) 겹치지 않는 이름을 쓴다
param([string]$Command, [string]$Name, [string]$Arg, [switch]$DryRun, [Alias('Site')][string]$ListSite, [Alias('Match')][string]$ListMatch,
    [Alias('Any')][switch]$ListAny, [Alias('Query')][string]$ListQuery, [Alias('Top')][int]$ListTop = 10, [Alias('Save')][string]$SaveTitle, [string]$SaveUser = '', [string]$SaveSite = '', [string]$SaveMemo = '')

# 2.0.0 이하의 KsCred(UTF-16 저장)가 같은 세션에 올라와 있어도 섞이지 않게 이름을 바꿈
# 네이티브 코드(ks.cs: 자격 증명 관리자 · HTTPS · Argon2id · Bitwarden v2 암호화).
# 처음 실행할 때 한 번 컴파일해 %LOCALAPPDATA%\agent-keyring\bin\ks-<해시>-ps<버전>.dll 로 두고, 이후에는 그 DLL 을 불러온다
# (실측, PowerShell 7: 매번 메모리에서 컴파일하면 0.5~1.1초, 저장해 둔 DLL 을 불러오면 약 0.3초). ks.cs 가 바뀌면 해시가 달라져 새로 컴파일한다.
# DLL 을 쓰거나 불러올 수 없으면(AppLocker 의 사용자 폴더 DLL 차단 등) 메모리에서 컴파일한다
function Import-KsNative {
    if ('KsCose' -as [type]) { return }
    $code = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'ks.cs'), [Text.Encoding]::UTF8)
    $major = $PSVersionTable.PSVersion.Major
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $digest = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes("$code`n$major")) } finally { $sha.Dispose() }
    $hash = -join ($digest[0..7] | ForEach-Object { $_.ToString('x2') })
    if ($major -ge 6) {
        # PowerShell 6 이상(.NET)은 형식이 여러 어셈블리로 나뉘어 있어 실제 형식의 어셈블리 위치를 참조한다
        $refs = @([Net.Http.HttpClient], [Security.Cryptography.X509Certificates.X509Certificate2], [Security.Cryptography.X509Certificates.X509Chain],
            [Net.Security.SslPolicyErrors], [Net.ServicePointManager], [Net.SecurityProtocolType], [Collections.CollectionBase],
            [Security.Cryptography.Aes], [Security.Cryptography.SHA256], [Security.Cryptography.CryptographicException],
            [Collections.Generic.List[byte]], [Runtime.InteropServices.Marshal], [Uri], [Text.Encoding], [Object]) |
            ForEach-Object { $_.Assembly.Location } | Select-Object -Unique
        # 참조를 지정하면 기본 참조 일부가 빠지므로 컬렉션 · 상호 운용 어셈블리를 이름으로 더한다
        $refs = @($refs) + @('System.Collections', 'System.Runtime.InteropServices', 'System.Security.Cryptography', 'Microsoft.Win32.Primitives', 'System.Text.Encoding.Extensions')
    } else {
        $refs = @('System.Net.Http', 'System.Core')
    }
    $root = $env:LOCALAPPDATA
    if (-not $root) { $root = [IO.Path]::GetTempPath() }
    $dir = Join-Path (Join-Path $root 'agent-keyring') 'bin'
    $dll = Join-Path $dir "ks-$hash-ps$major.dll"
    if (Test-Path -LiteralPath $dll) {
        try { Add-Type -Path $dll; return } catch { }
    }
    try {
        [void](New-Item -ItemType Directory -Force -Path $dir)
        $tmp = Join-Path $dir "ks-$hash-ps$major-$PID.dll"
        Add-Type -IgnoreWarnings -WarningAction SilentlyContinue -ReferencedAssemblies $refs -TypeDefinition $code -OutputAssembly $tmp -OutputType Library -ErrorAction Stop
        Move-Item -LiteralPath $tmp -Destination $dll -Force
        Add-Type -Path $dll
        return
    } catch { }
    Add-Type -IgnoreWarnings -WarningAction SilentlyContinue -ReferencedAssemblies $refs -TypeDefinition $code
}
Import-KsNative

$script:KsPrefix = 'keyring/'

# 작업 저장소(자격 증명 관리자)와 Bitwarden 동기화 함수
. (Join-Path $PSScriptRoot 'bw.ps1')

# 설정 폴더(%APPDATA%\agent-keyring, 시험용 KS_CONF_DIR)
function Get-KsConfDir {
    $dir = Get-KsBwConfDir
    [void](New-Item -ItemType Directory -Force -Path $dir)
    return $dir
}

# ── 항목(자격 증명 관리자, bw.ps1 의 작업 저장소 함수 위) ─────

# 사용자 항목 목록(KS_ 제외). Name · Target · User · Site · Memo · Modified
function Get-KsList([switch]$Legacy) {
    $all = @(Get-KsLocalRows | Where-Object { $_ -and (Test-KsName $_.Name) -and -not (Test-KsInternal $_.Name) } | Sort-Object Name)
    # -Legacy 면 아직 예전 접두어로만 있는 항목만(옮길 대상)
    if ($Legacy) { return @($all | Where-Object { -not $_.Target.StartsWith($script:KsPrefix) }) }
    return $all
}

# 항목 하나. keyring/ 에 없으면 예전 접두어에서 찾는다. 없으면 $null. Target 에 실제 대상 이름이 들어감
function Get-KsItem([string]$Name, [switch]$WithPassword) { return Read-KsLocal $Name -WithPassword:$WithPassword }

# 모든 접두어의 같은 이름을 지운다. 하나라도 지웠으면 $true
function Remove-KsItem([string]$Name) { return Remove-KsLocal $Name }

# 저장. 같은 이름이 있으면 덮어씀 (Windows 는 대상 이름이 같으면 항목이 하나라 사용자 이름을 바꿔도 하나만 남음)
function Save-KsItem([string]$Name, [string]$User, [string]$Password, [string]$Site, [string]$Memo) {
    if (-not (Test-KsName $Name) -or (Test-KsInternal $Name)) { throw "이름 규칙에 맞지 않음: $Name" }
    if (-not $User -or -not $Password) { throw '사용자 이름 · 암호가 비어 있음' }
    if ($Memo.Length -gt 256) { throw "메모가 256자를 넘음 ($($Memo.Length)자)" }
    if ([Text.Encoding]::UTF8.GetByteCount($Site) -gt 256) { throw '웹사이트가 256바이트를 넘음' }
    Write-KsLocal $Name $User $Password $Site $Memo
}

# 이름만 변경. 새 항목 저장을 확인한 뒤에만 기존 항목을 지움
function Rename-KsItem([string]$Old, [string]$New) {
    if (-not (Test-KsName $New) -or (Test-KsInternal $New)) { throw "이름 규칙에 맞지 않음: $New" }
    if (Get-KsItem $New) { throw "이미 있음: $New" }
    $item = $null
    if (-not (Test-KsInternal $Old)) { $item = Get-KsItem $Old -WithPassword }
    if (-not $item) { throw "없음: $Old" }
    try {
        Write-KsLocal $New $item.User $item.Password $item.Site $item.Memo
    } finally {
        $item.Password = $null
    }
    if (-not (Get-KsItem $New)) { throw '새 이름 저장 실패, 기존 항목 유지' }
    [void](Remove-KsItem $Old)
}

# 예전 접두어(aisecrets/ · env/) 항목을 keyring/ 로 옮김. 새 항목 저장을 확인한 뒤에만 예전 항목을 지움. 마지막 값은 성공 여부
function Move-KsLegacy([switch]$DryRun) {
    $failed = $false
    $list = @(Get-KsList -Legacy)
    if (-not $list.Count) { '옮길 예전 접두어 항목 없음'; return $true }
    foreach ($entry in $list) {
        $old = $entry.Target
        $new = $script:KsPrefix + $entry.Name
        if ($DryRun) { "옮길 대상: $old -> $new (사용자 이름 $($entry.User))"; continue }
        $item = [KsCred2]::Read($old, $true)
        if (-not $item) { "건너뜀: $old (읽지 못함)"; $failed = $true; continue }
        $saved = $null
        try {
            [KsCred2]::Write($new, $item.User, $item.Password, $item.Site, $item.Memo)
            $saved = [KsCred2]::Read($new, $true)
            if ($saved -and $saved.Password -eq $item.Password -and $saved.User -eq $item.User) {
                [void][KsCred2]::Delete($old)
                "옮김: $old -> $new"
            } else {
                "실패: $new 저장을 확인하지 못해 $old 유지"
                $failed = $true
            }
        } finally {
            $item.Password = $null
            if ($saved) { $saved.Password = $null }
        }
    }
    return -not $failed
}

# Bitwarden 이 연결돼 있고 자동 동기화를 끄지 않았는지(config.json 의 bitwarden.server · autoSync)
function Test-KsSyncOn {
    $c = Read-KsBwConfigFile
    return [bool]($c.bitwarden -and $c.bitwarden.server) -and $c.autoSync -ne $false
}

# 저장 · 이름 변경 · 삭제 · 옮기기 뒤 자동 동기화. save.ps1 · kc.ps1(rename · delete · migrate · put) · import.ps1 이 부른다
#   "== 자동 동기화 ==" 아래에 sync.ps1 의 결과를 그대로 낸다(결과는 last-sync.log 에도 남음). 같은 프로세스에서 실행해 PowerShell 을 새로 띄우지 않는다.
#   동기화가 실패해도 부른 스크립트의 종료 코드는 바꾸지 않는다
function Invoke-KsAutoSync {
    if (-not (Test-KsSyncOn)) { return }
    '== 자동 동기화 =='
    & (Join-Path $PSScriptRoot 'sync.ps1') 2>&1 | ForEach-Object { "$_" }
    $global:LASTEXITCODE = 0
}

# 2.2.0 부터 셸 시작 때 항목을 환경 변수로 올리지 않는다. 비밀 값이 필요한 명령 하나에만, 필요한 항목 · 칸만 읽어 넣는다
# 지정 형식: NAME[:칸+칸] 을 쉼표 · 공백으로 이어 씀. 칸은 USER · PW · URL · MEMO
#   JIRA          → JIRA_USER · JIRA_PW · JIRA_URL (기본. 메모는 명령에 필요 없어 넣지 않음)
#   GITHUB:PW     → GITHUB_PW 만 (토큰만 쓰는 경우)
#   DB:USER+PW    → DB_USER · DB_PW
# PW 를 고르지 않으면 암호는 저장소에서 읽지도 않는다
$script:KsEnvFields = @('USER', 'PW', 'URL', 'MEMO')
$script:KsEnvDefault = @('USER', 'PW', 'URL')

# 지정 목록을 @{ Name; Fields } 로 풂. 이름 규칙에 맞지 않거나 내부용(KS_) · 모르는 칸이면 throw
function Resolve-KsNames([string[]]$Names) {
    $specs = @($Names | ForEach-Object { "$_" -split '[,\s]+' } | Where-Object { $_ })
    if (-not $specs.Count) { throw (New-KsBwError '항목 이름이 필요함 (예: JIRA, GITHUB:PW, JIRA,DB:USER+PW)' 44) }
    $byName = [ordered]@{}
    foreach ($spec in $specs) {
        $parts = $spec.Split(':', 2)
        $n = $parts[0]
        if (-not (Test-KsName $n) -or (Test-KsInternal $n)) { throw (New-KsBwError "쓸 수 없는 이름: $n" 44) }
        $fields = if ($parts.Count -gt 1) { @($parts[1].ToUpperInvariant().Split('+') | Where-Object { $_ }) } else { $script:KsEnvDefault }
        if (-not $fields.Count) { throw (New-KsBwError "칸이 비어 있음: $spec" 44) }
        foreach ($f in $fields) { if ($script:KsEnvFields -notcontains $f) { throw (New-KsBwError "모르는 칸: $f (USER · PW · URL · MEMO)" 44) } }
        if (-not $byName.Contains($n)) { $byName[$n] = New-Object Collections.Generic.List[string] }
        foreach ($f in $fields) { if (-not $byName[$n].Contains($f)) { $byName[$n].Add($f) } }
    }
    return @($byName.Keys | ForEach-Object { [pscustomobject]@{ Name = $_; Fields = @($byName[$_]) } })
}

# 고른 항목 · 칸의 환경 변수 이름 → 값. 없는 항목이 하나라도 있으면 throw. 비어 있는 웹사이트 · 메모는 넣지 않음
function Get-KsEnvPairs([string[]]$Names) {
    $pairs = [ordered]@{}
    foreach ($spec in (Resolve-KsNames $Names)) {
        $n = $spec.Name
        $item = Get-KsItem $n -WithPassword:($spec.Fields -contains 'PW')
        if (-not $item -and $env:KS_NOTICE -ne '0') {
            # 없으면 자동 받기(다른 PC 가 막 올렸을 수 있음) 뒤 한 번 더 찾음. 받기 결과는 표준 오류로(export-env 의 출력은 eval 용)
            $pulled = 0
            try { $pulled = Invoke-KsAutoPull 'miss' -ToError } catch { }
            if ($pulled -eq 3) { $item = Get-KsItem $n -WithPassword:($spec.Fields -contains 'PW') }
        }
        if (-not $item) { throw (New-KsBwError "없음: keyring/$n" 44) }
        foreach ($f in $spec.Fields) {
            $v = switch ($f) { 'USER' { $item.User } 'PW' { $item.Password } 'URL' { $item.Site } 'MEMO' { $item.Memo } }
            if ($f -eq 'PW' -or $f -eq 'USER' -or $v) { $pairs["${n}_$f"] = $v }
        }
        $item.Password = $null
    }
    return $pairs
}

# 고른 항목만 이 프로세스의 환경 변수로 넣고 스크립트 블록을 실행한 뒤, 끝나면(오류여도) 원래 값으로 되돌림
# 하위 프로세스(curl · git 등)는 실행 중에만 값을 물려받는다. 스크립트 블록의 출력은 그대로 나간다
function Invoke-WithKeyring([string[]]$Names, [scriptblock]$ScriptBlock) {
    if (-not $ScriptBlock) { throw '실행할 스크립트 블록이 필요함: Invoke-WithKeyring JIRA { ... }' }
    $pairs = Get-KsEnvPairs $Names
    $saved = @{}
    try {
        foreach ($k in @($pairs.Keys)) {
            $saved[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
            [Environment]::SetEnvironmentVariable($k, $pairs[$k], 'Process')
        }
        $pairs = $null
        & $ScriptBlock
    } finally {
        foreach ($k in @($saved.Keys)) { [Environment]::SetEnvironmentVariable($k, $saved[$k], 'Process') }
    }
}

# 자동 받기. macOS sync.sh --pull 과 같은 규칙. list 는 목록 전, miss 는 찾는 항목이 없을 때(거른 목록이 빔 · with-keyring 의 없는 항목) 부른다
#   Bitwarden 이 연결돼 있고 자동 동기화가 켜져 있고, 진행 중인 동기화가 없고, 마지막 동기화(또는 받기 시작)가 list 는 KS_PULL_EVERY 분(기본 1440, 하루), miss 는 KS_PULL_MISS 분(기본 60)보다
#   오래됐으면 sync.ps1 을 숨은 창으로 띄우고 KS_PULL_WAIT 초(기본 15)까지 기다린다. "== 자동 받기 ==" 아래에 결과를 낸다(-ToError 면 표준 오류로)
#   숨은 창은 부른 쪽의 출력 파이프를 물려받지 않게(Start-Process 리디렉션 없이) 띄우고, 결과는 그 창이 파일에 쓴다
#   -NoWait: 기다리지 않고 뒤에서 받는다(거른 목록에 찾는 항목이 이미 있을 때. 결과는 다음 목록 때 알림)
#   반환: 0 받지 않음(출력 없음) · 3 끝남 · 4 시간 안에 끝나지 않아 뒤에서 계속
function Invoke-KsAutoPull([string]$Mode = 'list', [switch]$ToError, [switch]$NoWait) {
    if (-not (Test-KsSyncOn)) { return 0 }
    $confDir = Get-KsConfDir
    $lock = Join-Path $confDir 'sync.lock'
    if (Test-Path -LiteralPath $lock) {
        # 진행 중인 동기화가 잠금 파일을 열어 두고 있으면 열리지 않음
        try { ([IO.File]::Open($lock, 'Open', 'ReadWrite', 'None')).Close() } catch { return 0 }
    }
    $every = 60 * $(if ($Mode -eq 'miss') { if ($env:KS_PULL_MISS) { [int]$env:KS_PULL_MISS } else { 60 } } else { if ($env:KS_PULL_EVERY) { [int]$env:KS_PULL_EVERY } else { 1440 } })
    $log = Join-Path $confDir 'last-sync.log'
    $started = Join-Path $confDir 'last-sync.started'
    $limit = (Get-Date).AddSeconds(-$every)
    foreach ($f in @($log, $started)) {
        if ((Test-Path -LiteralPath $f) -and (Get-Item -LiteralPath $f).LastWriteTime -gt $limit) { return 0 }
    }
    [IO.File]::WriteAllText($started, '')
    $out = Join-Path $confDir 'pull.out'
    $done = "$out.done"
    Remove-Item -LiteralPath $out, $done -Force -ErrorAction SilentlyContinue
    $q = { param($s) "'" + ($s -replace "'", "''") + "'" }
    $sync = Join-Path $PSScriptRoot 'sync.ps1'
    # 지금 실행 중인 PowerShell(Windows PowerShell 5.1 · PowerShell 7)로 받기를 띄운다
    $exe = (Get-Process -Id $PID).Path
    $cmd = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; " +
        "`$o = @(& $(& $q $exe) -NoProfile -ExecutionPolicy Bypass -File $(& $q $sync) 2>&1 | ForEach-Object { `"`$_`" }); " +
        "`$code = `$LASTEXITCODE; " +
        "[IO.File]::WriteAllLines($(& $q $out), [string[]]`$o, (New-Object Text.UTF8Encoding(`$false))); " +
        "[IO.File]::WriteAllText($(& $q $done), [string]`$code)"
    $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd))
    Start-Process $exe -WindowStyle Hidden -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $enc | Out-Null
    $wait = if ($NoWait) { 0 } elseif ($env:KS_PULL_WAIT) { [int]$env:KS_PULL_WAIT } else { 15 }
    $deadline = (Get-Date).AddSeconds($wait)
    while (-not (Test-Path -LiteralPath $done) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
    $lines = New-Object Collections.Generic.List[string]
    $lines.Add('== 자동 받기 ==')
    $code = 4
    if (Test-Path -LiteralPath $done) {
        if (Test-Path -LiteralPath $out) { foreach ($l in [IO.File]::ReadAllLines($out, [Text.Encoding]::UTF8)) { $lines.Add($l) } }
        Remove-Item -LiteralPath $out, $done -Force -ErrorAction SilentlyContinue
        $code = 3
    } elseif ($NoWait) {
        $lines.Add('뒤에서 받고 있습니다 (결과는 다음 목록 때 알립니다).')
    } else {
        $lines.Add("${wait}초 안에 끝나지 않아 뒤에서 계속합니다 (결과는 다음 목록 때 알립니다).")
    }
    $w = if ($ToError) { [Console]::Error } else { [Console]::Out }
    foreach ($l in $lines) { $w.WriteLine($l) }
    $w.Flush()
    return $code
}

# 입력창의 암호 칸 값을 살펴 빈 칸에 넣을 제안값과 알릴 점을 돌려준다. 값 자체는 돌려주지 않는다
# 웹사이트 · 메모(· 사용자 이름)는 비어 있을 때만 채운다. macOS prompt.js 의 inspectSecret 과 같은 규칙
$script:KsTokenKinds = @(
    @{ Re = '^github_pat_'; Kind = 'GitHub fine-grained 토큰'; Site = 'https://github.com'; Auth = 'Bearer' },
    @{ Re = '^gh[pousr]_'; Kind = 'GitHub 토큰'; Site = 'https://github.com'; Auth = 'Bearer' },
    @{ Re = '^glpat-'; Kind = 'GitLab 액세스 토큰'; Site = 'https://gitlab.com'; Auth = 'Bearer' },
    @{ Re = '^xox[abp]-'; Kind = 'Slack 토큰'; Site = 'https://slack.com'; Auth = 'Bearer' },
    @{ Re = '^sk-ant-'; Kind = 'Anthropic API 키'; Site = 'https://api.anthropic.com'; Auth = 'x-api-key 헤더' },
    @{ Re = '^sk-proj-'; Kind = 'OpenAI API 키'; Site = 'https://api.openai.com'; Auth = 'Bearer' },
    @{ Re = '^ATATT'; Kind = 'Atlassian API 토큰'; Site = ''; Auth = 'Basic, 사용자 이름은 Atlassian 이메일' },
    @{ Re = '^npm_'; Kind = 'npm 액세스 토큰'; Site = 'https://registry.npmjs.org'; Auth = 'Bearer' },
    @{ Re = '^pypi-'; Kind = 'PyPI API 토큰'; Site = 'https://upload.pypi.org'; Auth = '사용자 이름 __token__'; User = '__token__' },
    @{ Re = '^eyJ[\w-]*\.[\w-]*\.[\w-]*$'; Kind = 'JWT 토큰'; Site = ''; Auth = 'Bearer' }
)
function Get-KsSecretHint([string]$Password, [string]$User, [string]$Site, [string]$Memo) {
    $r = [pscustomobject]@{ User = $User; Site = $Site; Memo = $Memo; Notes = @(); Warnings = @() }
    if (-not $Password) { return $r }
    $k = $script:KsTokenKinds | Where-Object { $Password -cmatch $_.Re } | Select-Object -First 1
    if ($k) {
        $filled = @()
        if (-not $Site -and $k.Site) { $r.Site = $k.Site; $filled += '웹사이트' }
        if (-not $Memo) { $r.Memo = "$($k.Kind). 인증: $($k.Auth)"; $filled += '메모' }
        if (-not $User -and $k.User) { $r.User = $k.User; $filled += '사용자 이름' }
        $r.Notes += "토큰 종류: $($k.Kind)$(if ($filled) { '. ' + ($filled -join ' · ') + ' 칸을 채웠음' })"
    }
    if ($Password -match '^https?://') { $r.Warnings += '암호 칸에 URL 이 들어 있음' }
    if ($Password -match '^[^@\s]+@[^@\s]+\.[^@\s]+$') { $r.Warnings += '암호 칸에 이메일 주소가 들어 있음' }
    if ($Password -cne $Password.Trim()) { $r.Warnings += '암호 앞뒤에 공백이 있음' }
    if ($User -and $Password -ceq $User) { $r.Warnings += '암호가 사용자 이름과 같음' }
    if ($Password -cmatch '^(AKIA|ASIA)[A-Z0-9]{16}$') { $r.Warnings += 'AWS 액세스 키 ID 로 보임. 키 ID 는 사용자 이름 칸, 비밀 액세스 키는 암호 칸에 넣음' }
    if ($Password -cmatch '-----BEGIN [A-Z0-9 ]+-----') { $r.Warnings += '키 · 인증서로 보임. 줄바꿈이 사라졌을 수 있으므로 base64 한 줄로 바꿔 저장' }
    return $r
}

# 메모의 "만료: YYYY-MM-DD" 가 지났거나 7일 안에 오는 항목. 목록 끝에 [agent-keyring 알림] 줄로 붙인다
# macOS kc.js 의 expiryNotes 와 같은 규칙. $Today 는 시험용
function Get-KsExpiryNotes($Items, [datetime]$Today = (Get-Date).Date) {
    foreach ($it in @($Items | Sort-Object Name)) {
        if ("$($it.Memo)" -notmatch '만료\s*[:：]?\s*(\d{4})-(\d{2})-(\d{2})') { continue }
        try { $d = New-Object DateTime ([int]$Matches[1]), ([int]$Matches[2]), ([int]$Matches[3]) } catch { continue }  # 없는 날짜(2월 30일 등)는 건너뜀
        $left = [int][Math]::Round(($d - $Today).TotalDays)
        $ymd = $d.ToString('yyyy-MM-dd')
        if ($left -lt 0) { "[agent-keyring 알림] 만료 지남: $($it.Name) ($ymd). 새 값으로 저장하거나 지우기를 권함" }
        elseif ($left -le 7) { "[agent-keyring 알림] 만료 임박: $($it.Name) ($ymd, ${left}일 남음)" }
    }
}

# 웹사이트 값(URL · 호스트 · jdbc:mysql://host:port/db 등)에서 호스트만 소문자로 꺼낸다. macOS kc.js 의 siteHost 와 같은 규칙
function Get-KsSiteHost([string]$Site) {
    $s = "$Site".Trim().ToLowerInvariant()
    $i = $s.IndexOf('://')
    if ($i -ge 0) { $s = $s.Substring($i + 3) }
    $s = ($s -split '[/?#]', 2)[0]
    $s = $s.Substring($s.LastIndexOf('@') + 1)
    return ($s -replace ':\d*$', '' -replace '^\[|\]$', '' -replace '\.$', '')
}

# 순위 검색(BM25). macOS · 리눅스 search.js 와 같은 규칙
#   토큰: 영문 · 숫자는 단어, 그 밖의 글자(한글 등)는 두 글자씩. 영문 3자 이상 질의 단어는 그 단어로 시작하는 단어에도 맞음(jenk -> jenkins)
#   칸 가중치: 이름 3, 웹사이트 호스트 2, 웹사이트 전체 1, 사용자 이름 1, 메모 1. k1 1.2, b 0.75
function Get-KsSearchTokens([string]$Text) {
    $out = New-Object Collections.Generic.List[string]
    $s = "$Text".Normalize([Text.NormalizationForm]::FormC).ToLowerInvariant()
    foreach ($m in [regex]::Matches($s, '[a-z0-9]+|(?:(?![\x00-\x7f])[\p{L}\p{N}])+')) {
        $w = $m.Value
        if ($w -cmatch '^[a-z0-9]') { $out.Add($w); continue }
        $chars = New-Object Collections.Generic.List[string]
        for ($i = 0; $i -lt $w.Length; $i++) {
            if ([char]::IsHighSurrogate($w[$i]) -and $i + 1 -lt $w.Length) { $chars.Add($w.Substring($i, 2)); $i++ } else { $chars.Add([string]$w[$i]) }
        }
        if ($chars.Count -eq 1) { $out.Add($w) } else { for ($k = 0; $k + 1 -lt $chars.Count; $k++) { $out.Add($chars[$k] + $chars[$k + 1]) } }
    }
    return $out.ToArray()
}

function Get-KsSearchDoc($It) {
    $tf = New-Object 'Collections.Generic.Dictionary[string,double]' ([StringComparer]::Ordinal)
    $len = 0.0
    $fields = @(
        @{ Text = $It.Name; W = 3 }, @{ Text = (Get-KsSiteHost $It.Site); W = 2 }, @{ Text = $It.Site; W = 1 },
        @{ Text = $It.User; W = 1 }, @{ Text = $It.Memo; W = 1 })
    foreach ($f in $fields) {
        foreach ($t in @(Get-KsSearchTokens $f.Text)) {
            if (-not $t) { continue }
            $v = 0.0
            [void]$tf.TryGetValue($t, [ref]$v)
            $tf[$t] = $v + $f.W
            $len += $f.W
        }
    }
    return @{ Tf = $tf; Len = $len }
}

function Get-KsSearchFreq($Doc, [string]$Q) {
    if (-not ($Q.Length -ge 3 -and $Q -cmatch '^[a-z0-9]+$')) {
        $v = 0.0
        if ($Doc.Tf.TryGetValue($Q, [ref]$v)) { return $v }
        return 0.0
    }
    $f = 0.0
    foreach ($kv in $Doc.Tf.GetEnumerator()) { if ($kv.Key.StartsWith($Q, [StringComparison]::Ordinal)) { $f += $kv.Value } }
    return $f
}

# 질의에 맞는 항목을 점수 순으로(같으면 이름 순). 맞는 단어가 없는 항목은 뺀다. @{ Item; Score }
function Get-KsRanked($Items, [string]$Query) {
    $qs = @(@(Get-KsSearchTokens $Query) | Where-Object { $_ } | Select-Object -Unique)
    $list = @($Items | Where-Object { $_ })
    if (-not $qs.Count -or -not $list.Count) { return }
    $docs = @($list | ForEach-Object { Get-KsSearchDoc $_ })
    $sum = 0.0
    foreach ($d in $docs) { $sum += $d.Len }
    $avg = $sum / $docs.Count
    if (-not $avg) { $avg = 1.0 }
    $n = $docs.Count
    $idf = @{}
    foreach ($q in $qs) {
        $df = @($docs | Where-Object { (Get-KsSearchFreq $_ $q) -gt 0 }).Count
        $idf[$q] = [Math]::Log(1 + ($n - $df + 0.5) / ($df + 0.5))
    }
    $out = for ($i = 0; $i -lt $n; $i++) {
        $score = 0.0
        foreach ($q in $qs) {
            $f = Get-KsSearchFreq $docs[$i] $q
            if ($f -gt 0) { $score += $idf[$q] * ($f * 2.2) / ($f + 1.2 * (0.25 + 0.75 * $docs[$i].Len / $avg)) }
        }
        if ($score -gt 0) { [pscustomobject]@{ Item = $list[$i]; Score = $score; Name = [string]$list[$i].Name } }
    }
    @($out) | Sort-Object @{ Expression = 'Score'; Descending = $true }, @{ Expression = { $_.Name } } | ForEach-Object { @{ Item = $_.Item; Score = $_.Score } }
}

# list -Query: -Match 로 거르고, -Site 는 거르기(-Any 면 웹사이트가 맞는 항목을 앞에). 점수 순으로 최대 $Top 개
function Get-KsRankedList($All, [string]$Query, [string]$Site, [string]$Match, [switch]$Any, [int]$Top = 10) {
    $site2 = if ($Any) { '' } else { $Site }
    $items = @($All | Where-Object { $_ -and (Test-KsListMatch $_ $site2 $Match) })
    $ranked = @(Get-KsRanked $items $Query | ForEach-Object { $_.Item })
    $rows = $ranked
    if ($Any -and $Site) {
        $inSite = @($items | Where-Object { Test-KsListMatch $_ $Site '' })
        $rows = @($ranked | Where-Object { $inSite -contains $_ }) + @($inSite | Where-Object { $ranked -notcontains $_ }) + @($ranked | Where-Object { $inSite -notcontains $_ })
    }
    return @($rows | Select-Object -First $Top)
}

# 목록 거르기. macOS kc.js 의 listMatches 와 같은 규칙
#   $Site: 호스트가 같거나 한쪽이 다른 쪽의 하위 도메인(짧은 쪽에 점이 있을 때만. "net" 같은 최상위 도메인만으로는 맞지 않음)
#   $Match: 이름 · 사용자 이름 · 웹사이트 · 메모 중 하나에 든 글자(대소문자 무시). 둘 다 주면 둘 다 맞아야 함
#   $Any: 둘 다 주었을 때 하나만 맞아도 됨(웹사이트로도 이름으로도 한 번에 찾기)
function Test-KsListMatch($Item, [string]$Site, [string]$Match, [switch]$Any) {
    if ($Any -and $Site -and $Match) {
        return (Test-KsListMatch $Item $Site '') -or (Test-KsListMatch $Item '' $Match)
    }
    if ($Site) {
        $q = Get-KsSiteHost $Site
        $h = Get-KsSiteHost $Item.Site
        if (-not $q -or -not $h) { return $false }
        $sub = { param($a, $b) $a.EndsWith(".$b", [StringComparison]::Ordinal) -and $b.Contains('.') }
        if (-not ($q -ceq $h -or (& $sub $q $h) -or (& $sub $h $q))) { return $false }
    }
    if ($Match) {
        $w = $Match.ToLowerInvariant()
        $hit = $false
        foreach ($f in @($Item.Name, $Item.User, $Item.Site, $Item.Memo)) {
            if ("$f".ToLowerInvariant().Contains($w)) { $hit = $true; break }
        }
        if (-not $hit) { return $false }
    }
    return $true
}

# 마지막 동기화가 실패했으면 알림 줄(macOS sync.sh --notice 와 같음)
function Invoke-KsSyncNotice {
    $log = Join-Path (Get-KsConfDir) 'last-sync.log'
    if (-not (Test-Path -LiteralPath $log)) { return }
    $lines = @([IO.File]::ReadAllLines($log, [Text.Encoding]::UTF8))
    if ($lines.Count -and $lines[-1] -match '^== 결과: 종료 코드 (\d+) · (\S+) ==$' -and [int]$Matches[1] -ne 0) {
        $when = $Matches[2]
        $reason = @($lines | Select-Object -First ($lines.Count - 1) | Where-Object { "$_".Trim() }) | Select-Object -Last 1
        "[agent-keyring 알림] Bitwarden 과 동기화하지 못했습니다 ($when): $("$reason" -replace '^실패: ', '')"
    }
}

if (-not $Command) {
    return
}

[Console]::OutputEncoding = [Text.Encoding]::UTF8
switch ($Command) {
    'list' {
        if (-not $ListMatch -and $Name) { $ListMatch = $Name }
        $filtered = [bool]($ListSite -or $ListMatch -or $ListQuery)
        $notice = $env:KS_NOTICE -ne '0'
        $read = {
            if ($ListQuery) { @(Get-KsRankedList @(Get-KsList) $ListQuery $ListSite $ListMatch -Any:$ListAny -Top $ListTop) }
            else { @(Get-KsList | Where-Object { -not $filtered -or (Test-KsListMatch $_ $ListSite $ListMatch -Any:$ListAny) }) }
        }
        $pulled = 0
        $items = @()
        if ($filtered) {
            # 거른 목록은 이 PC 에서 먼저 찾는다. 있으면 받기(하루 주기)를 기다리지 않고 뒤에서 돌린다
            $items = & $read
            if ($notice -and $items.Count) { try { $pulled = Invoke-KsAutoPull 'list' -NoWait } catch { } }
            # 없으면 받기를 기다려 한 번 더 거름. 하루 주기가 안 됐으면 1시간 주기(miss)로
            if ($notice -and -not $items.Count) {
                try { $pulled = Invoke-KsAutoPull 'list' } catch { }
                if (-not $pulled) { try { $pulled = Invoke-KsAutoPull 'miss' } catch { } }
                if ($pulled -eq 3) { $items = & $read }
            }
        } else {
            # 자동 받기: 다른 PC 가 올린 항목을 목록 전에 받음
            if ($notice) { try { $pulled = Invoke-KsAutoPull 'list' } catch { } }
            $items = & $read
        }
        $items | ForEach-Object { "$($_.Name)`t$($_.User)`t$($_.Site)`t$($_.Memo)" }
        # 알릴 것(업데이트 · 변경 내역 · 만료일)이 있으면 덧붙임. 네트워크를 기다리지 않고, 없으면 아무것도 내지 않는다
        # 방금 받았으면 그 결과에 동기화 알림이 들어 있으므로 Invoke-KsSyncNotice 는 건너뜀
        if ($notice) {
            try { & (Join-Path $PSScriptRoot 'update.ps1') -Notice } catch { }
            if (-not $pulled) { try { Invoke-KsSyncNotice } catch { } }
            Get-KsExpiryNotes $items
        }
        if ($filtered -and -not $items.Count) {
            # -Save: 찾는 항목이 없으면 같은 프로세스에서 저장 입력창을 띄움(PowerShell 을 새로 띄우지 않음). 종료 코드는 save.ps1 의 것(0 저장 · 1 취소)
            if ($SaveTitle) {
                '== 찾는 항목이 없어 저장 창을 띄움 =='
                & (Join-Path $PSScriptRoot 'save.ps1') $SaveTitle $SaveUser $SaveSite $SaveMemo
                exit $LASTEXITCODE
            }
            exit 1
        }
    }
    'get' {
        $item = $null
        if (-not (Test-KsInternal "$Name")) { $item = Get-KsItem $Name }
        if (-not $item) { exit 44 }
        switch ($Arg) {
            'user' { $item.User }
            'site' { $item.Site }
            'memo' { $item.Memo }
            default { Write-Error 'FIELD: user | site | memo'; exit 2 }
        }
    }
    'rename' {
        try {
            Rename-KsItem $Name $Arg
        } catch {
            Write-Output $_.Exception.Message
            exit 1
        }
        "변경됨: keyring/$Name -> keyring/$Arg"
        Invoke-KsAutoSync
    }
    'delete' {
        if ((Test-KsInternal "$Name") -or -not (Get-KsItem $Name)) { exit 44 }
        [void](Remove-KsItem $Name)
        "삭제됨: keyring/$Name"
        Invoke-KsAutoSync
    }
    'migrate' {
        $results = @(Move-KsLegacy -DryRun:$DryRun)
        $ok = $results[-1]
        $results[0..($results.Count - 2)] | Where-Object { $_ -is [string] }
        if (-not $DryRun -and $ok -is [bool] -and $ok) { Invoke-KsAutoSync }
        if (-not ($ok -is [bool] -and $ok)) { exit 1 }
    }
    'setup' {
        try { $r = Show-KsBwSetup } catch { Write-Output $_.Exception.Message; exit (Get-KsErrorCode $_) }
        if (-not $r) { '취소됨'; exit 1 }
        $r
    }
    'unlock' {
        try { Invoke-KsBwUnlock ([Console]::In.ReadToEnd() -replace '\r?\n$', '') } catch { [Console]::Error.WriteLine($_.Exception.Message); exit (Get-KsErrorCode $_) }
    }
    'put' {
        $text = [Console]::In.ReadToEnd()
        $parts = $text -split "`n"
        $title = "$($parts[0])".Trim()
        $n = $title
        if ($title.StartsWith('keyring/')) { $n = $title.Substring(8) }
        $pwText = ''
        if ($parts.Count -gt 4) { $pwText = ($parts[4..($parts.Count - 1)] -join "`n") }
        try {
            Save-KsItem $n "$($parts[1])".Trim() $pwText "$($parts[2])".Trim() "$($parts[3])".Trim()
        } catch { $pwText = $null; [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
        "제목: keyring/$n"
        "암호 길이: $($pwText.Length)"
        $pwText = $null
        Invoke-KsAutoSync
    }
    'status' { Get-KsBwStatus }
    'disconnect' { Invoke-KsBwDisconnect }
    'folders' {
        # 인자 없으면 선택 창. -Arg 'A,B' 면 창 없이 그 폴더로(빈 문자열이면 keyring 만)
        try {
            if ($PSBoundParameters.ContainsKey('Arg') -or $PSBoundParameters.ContainsKey('Name')) {
                $spec = if ($PSBoundParameters.ContainsKey('Arg')) { $Arg } else { $Name }
                $ch = Get-KsBwFolderChoices
                $want = @("$spec".Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                $missing = @($want | Where-Object { $ch.Names -cnotcontains $_ })
                if ($missing.Count) { Write-Output "금고에 없는 폴더: $($missing -join ', ')"; exit 1 }
                Set-KsBwFolders $ch $want
            } else { Show-KsBwFolders }
        } catch { Write-Output $_.Exception.Message; exit (Get-KsErrorCode $_) }
    }
    default {
        Write-Error '사용: kc.ps1 list [-Query 요청 [-Top N]] [-Site 주소] [-Match 단어] [-Any] [-Save keyring/NAME -SaveUser U -SaveSite S -SaveMemo M] | get NAME user|site|memo | rename OLD NEW | delete NAME | migrate [-DryRun] | put | setup | unlock | status | disconnect | folders [폴더,폴더]'
        exit 2
    }
}
