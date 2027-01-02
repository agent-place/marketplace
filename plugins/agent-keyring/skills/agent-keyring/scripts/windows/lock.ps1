# agent-keyring 잠금 (Windows). 자격 증명 관리자의 값을 마스터 키로 암호화(ks1:, AES-256-GCM)해 두고, 승인을 받은 동안만 푼다.
# 마스터 키는 상주 프로그램(agent.ps1)의 메모리에만 있다. 이 파일은 명령 쪽 함수만 정의한다(kc.ps1 이 점 소싱).
#   승인 방식: hello(Windows Hello 지문 · 얼굴 · Hello PIN) 또는 pin(8자리 이상 키링 PIN. Hello 를 쓸 수 없는 PC)
#   KS_LOCK(keyring/KS_LOCK 의 암호 칸, JSON, 평문이지만 비밀 값 없음): { v, method, key(Hello 키 이름), challenge, kdf, wrap(감싼 마스터 키), settings{idleSec,maxSec}, exempt, mac }
#   잠금을 쓰지 않으면(KS_LOCK 없음) 상주 프로그램을 띄우지 않고 예전과 같이 동작한다
#   임시 잠금(사용 차단): 잠금을 쓰지 않을 때 kc.ps1 lock 이 설정 폴더에 hold.json 을 둔다. 값은 암호화하지 않고 키링 명령만 막는다
# 환경 변수 KS_NO_PROMPT=1 이면(자동 동기화 · 자동 받기) 승인 창을 띄우지 않고 종료 코드 6 으로 끝낸다. PIN 은 창 · 터미널 입력으로만 받는다(인자 · 환경 변수 없음)

$script:KsLockItem = 'KS_LOCK'
# 암호화하지 않는 내부 항목: 잠금 설정, 폰 승인 등록 · 키 조각(잠겨 있어도 읽어야 폰 승인으로 열 수 있음, phone.ps1)
$script:KsLockKeep = @('KS_LOCK', 'KS_PHONE', 'KS_PHONE_KEY')
$script:KsLockMax = 2592000
$script:KsLockPinMin = 8
$script:KsLockSkipSync = '잠겨 있어 동기화를 건너뜀'
$script:KsLockAsk = '키링이 잠겨 있습니다. kc.ps1 unlock 으로 승인한 뒤 다시 시도하십시오.'
$script:KsHoldAsk = '키링이 임시 잠금(사용 차단) 상태입니다. kc.ps1 unlock 으로 승인한 뒤 다시 시도하십시오.'

function Test-KsWindows { return [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT }

function Test-KsSealed($S) { return ($S -is [string]) -and $S.StartsWith('ks1:', [StringComparison]::Ordinal) }

# ── 설정(KS_LOCK) ───────────────────────────────────────────

# KS_LOCK 의 글. 없으면 ''
function Read-KsLockText {
    $r = Read-KsRaw $script:KsLockItem -WithPassword
    if (-not $r) { return '' }
    return [string]$r.Password
}

# KS_LOCK 을 사전으로. 없으면 $null, 형식이 틀리면 예외
function ConvertFrom-KsLockText([string]$Text) {
    if (-not $Text) { return $null }
    $c = $null
    try { $c = ConvertFrom-KsJson $Text } catch { $c = $null }
    if (-not ($c -is [Collections.IDictionary]) -or -not ($c['settings'] -is [Collections.IDictionary]) -or -not ($c['wrap'] -is [Collections.IDictionary]) -or
        @('hello', 'pin') -cnotcontains [string]$c['method']) {
        throw (New-KsBwError "잠금 설정을 읽을 수 없습니다: keyring/$($script:KsLockItem)" 1)
    }
    return $c
}

function Read-KsLockConf { return ConvertFrom-KsLockText (Read-KsLockText) }

function Test-KsLockOn { return [bool](Read-KsRaw $script:KsLockItem) }

# 잠금 제외 항목 이름
function Get-KsLockExempt($Conf) {
    if ($null -eq $Conf -or -not ($Conf['exempt'] -is [Collections.IList])) { return @() }
    return @($Conf['exempt'] | ForEach-Object { [string]$_ })
}

# 설정 변조 방지 값의 대상 글. 키 순서를 고정한다
function Get-KsLockMacText($Conf) {
    $o = New-KsMap
    $o['idleSec'] = [long]$Conf['settings']['idleSec']
    $o['maxSec'] = [long]$Conf['settings']['maxSec']
    $o['method'] = [string]$Conf['method']
    $o['exempt'] = Get-KsSortedNames (Get-KsLockExempt $Conf)
    return ConvertTo-KsJsonText $o
}

# 일 · 시간 · 분 칸(빈 칸은 0)을 초로. 숫자가 아니거나 30일을 넘으면 셋업 오류(칸 Field)
function ConvertTo-KsLockSeconds([string]$D, [string]$H, [string]$M, [string]$Field) {
    $n = @()
    foreach ($s in @($D, $H, $M)) {
        $t = "$s".Trim()
        if (-not $t) { $n += 0L; continue }
        if ($t -cnotmatch '^[0-9]{1,7}$') { throw (New-KsSetupError '시간은 숫자만 입력하십시오' $Field) }
        $n += [long]$t
    }
    $sec = $n[0] * 86400 + $n[1] * 3600 + $n[2] * 60
    if ($sec -gt $script:KsLockMax) { throw (New-KsSetupError '최대 30일을 넘을 수 없습니다' $Field) }
    return $sec
}

# 초를 @{ D; H; M } 칸 글자로(0 인 칸은 빈 글)
function ConvertFrom-KsLockSeconds([long]$Sec) {
    $f = { param($n) if ($n) { [string]$n } else { '' } }
    return @{ D = (& $f ([Math]::Floor($Sec / 86400))); H = (& $f ([Math]::Floor(($Sec % 86400) / 3600))); M = (& $f ([Math]::Floor(($Sec % 3600) / 60))) }
}

function Format-KsLockTime([long]$Sec) {
    $x = ConvertFrom-KsLockSeconds $Sec
    $p = @()
    if ($x.D) { $p += "$($x.D)일" }
    if ($x.H) { $p += "$($x.H)시간" }
    if ($x.M) { $p += "$($x.M)분" }
    if (-not $p.Count) { return "${Sec}초" }
    return ($p -join ' ')
}

function Format-KsLockSettings([long]$Idle, [long]$Max) {
    $p = @()
    if ($Idle) { $p += "마지막 사용 후 $(Format-KsLockTime $Idle)" }
    $p += $(if ($Max) { "최대 유지 $(Format-KsLockTime $Max)" } else { '최대 유지 없음(30일 상한)' })
    return ($p -join ', ')
}

# PIN 규칙. 오류 문장 또는 ''
function Get-KsPinError([string]$Pin) {
    if ($Pin -cnotmatch '^[0-9]+$') { return 'PIN 은 숫자만 입력하십시오' }
    if ($Pin.Length -lt $script:KsLockPinMin) { return "PIN 은 $($script:KsLockPinMin)자리 이상이어야 합니다" }
    return ''
}

# ── Windows Hello 준비 ──────────────────────────────────────

# 승인 방식을 Windows Hello 로 골랐는데 이 PC 에 Hello 가 설정돼 있지 않을 때의 셋업 오류(칸 method). 셋업 창은 이 오류면
# Windows 설정의 로그인 옵션(ms-settings:signinoptions)을 열고, 사용자가 Hello PIN 을 만든 뒤 다시 [저장]하면 이어서 켠다
function New-KsHelloSetupError {
    $e = New-KsSetupError 'Windows Hello 가 설정돼 있지 않습니다. Windows 설정의 로그인 옵션을 열었습니다. Hello PIN(또는 지문 · 얼굴)을 설정한 뒤 다시 [저장]하십시오. Hello 없이 쓰려면 키링 PIN 을 고르십시오' 'method'
    $e.Data['KsHelloSetup'] = $true
    return $e
}

function Test-KsHelloSetupError($ErrorRecord) {
    $ex = $ErrorRecord
    if ($ErrorRecord -is [Management.Automation.ErrorRecord]) { $ex = $ErrorRecord.Exception }
    while ($ex) {
        if ($ex.Data -and $ex.Data.Contains('KsHelloSetup')) { return $true }
        $ex = $ex.InnerException
    }
    return $false
}

# Windows Hello 가 이 사용자에게 설정돼 있는지. 셋업 창의 "설정 필요" 표시와 [저장] 전 확인에만 쓴다(최종 판정은 상주 프로그램이 Hello 키를 만들 때)
#   셋 중 하나라도 아니면 $false: dsregcmd /status 의 User State NgcSet 이 YES, KeyCredentialManager.IsSupportedAsync, UserConsentVerifier 가 Available.
#   실측(이 PC, Hello PIN 없음): IsSupportedAsync 는 Hello 서비스(NgcSvc)가 멈춰 있으면 False, 떠 있으면 True 였고 UserConsentVerifier 도 따라 바뀌었다.
#   NgcSet 은 늘 NO 였다. 그래서 NgcSet 을 함께 본다(dsregcmd 가 없거나 줄이 없으면 그 조건은 건너뜀)
#   WinRT 는 PowerShell 7 에서 바로 부를 수 없어 Windows PowerShell 5.1 로 한 번 묻는다(약 1초). $true | $false | $null(Windows 가 아니거나 알 수 없음)
#   시험은 KS_TEST_HELLO=ready|missing 으로 정한다
function Test-KsHelloReady {
    if ($env:KS_TEST_HELLO -eq 'ready') { return $true }
    if ($env:KS_TEST_HELLO -eq 'missing') { return $false }
    if (-not (Test-KsWindows)) { return $null }
    try {
        $o = @(& (Join-Path $env:SystemRoot 'System32\dsregcmd.exe') /status 2>$null)
        $i = [Array]::FindIndex([string[]]$o, [Predicate[string]] { param($l) $l -match '\|\s*User State' })
        if ($i -ge 0) {
            foreach ($l in $o[$i..([Math]::Min($i + 8, $o.Count - 1))]) { if ($l -match '^\s*NgcSet\s*:\s*NO\s*$') { return $false } }
        }
    } catch { }
    $code = @"
`$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Security.Credentials.KeyCredentialManager,Windows.Security.Credentials,ContentType=WindowsRuntime]
[void][Windows.Security.Credentials.UI.UserConsentVerifier,Windows.Security.Credentials.UI,ContentType=WindowsRuntime]
[void][Windows.Security.Credentials.UI.UserConsentVerifierAvailability,Windows.Security.Credentials.UI,ContentType=WindowsRuntime]
`$m = @([WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { `$_.Name -eq 'AsTask' -and `$_.IsGenericMethod -and `$_.GetParameters().Count -eq 1 -and `$_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation``1' })[0]
`$a = `$m.MakeGenericMethod([bool]).Invoke(`$null, @([Windows.Security.Credentials.KeyCredentialManager]::IsSupportedAsync()))
`$b = `$m.MakeGenericMethod([Windows.Security.Credentials.UI.UserConsentVerifierAvailability]).Invoke(`$null, @([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()))
if (`$a.Wait(10000) -and `$b.Wait(10000)) { [string](`$a.Result -and [string]`$b.Result -eq 'Available') } else { 'unknown' }
"@
    try {
        $exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code))
        $out = [string](& $exe -NoProfile -NonInteractive -EncodedCommand $enc 2>$null | Where-Object { $_ -is [string] -and $_ -match '^(True|False|unknown)$' } | Select-Object -Last 1)
        if ($out -eq 'True') { return $true }
        if ($out -eq 'False') { return $false }
    } catch { }
    return $null
}
# ── 상주 프로그램 연결(이름 있는 파이프) ────────────────────
# 요청 · 응답은 JSON 한 줄씩. 파이프는 이 사용자만 열 수 있고, 명령 쪽은 파이프 소유자가 이 사용자인지 확인한 뒤 값을 보낸다.
# 상주 프로그램은 켜져 있는 동안 설정 폴더의 agent.lock 을 잡고 있다(살아 있는지 판정 · 둘이 뜨는 것 방지)

function Get-KsAgentPipe {
    $who = [Environment]::UserName
    if (Test-KsWindows) { $who = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $b = $sha.ComputeHash((Get-KsUtf8Bytes "$who|$([IO.Path]::GetFullPath((Get-KsBwConfDir)).ToLowerInvariant())")) } finally { $sha.Dispose() }
    return 'agent-keyring-' + (-join ($b[0..11] | ForEach-Object { $_.ToString('x2') }))
}

function Get-KsAgentLockFile { return (Join-Path (Get-KsBwConfDir) 'agent.lock') }

function Test-KsAgentAlive {
    $f = Get-KsAgentLockFile
    if (-not [IO.File]::Exists($f)) { return $false }
    try { ([IO.File]::Open($f, 'Open', 'ReadWrite', 'None')).Close(); return $false } catch { return [IO.File]::Exists($f) }
}

# 이 스킬 판의 표시(경로와 잠금 코드의 해시). 업데이트 뒤 예전 판 상주 프로그램을 가려낸다
function Get-KsAgentStamp {
    if ($script:KsAgentStampCache) { return $script:KsAgentStampCache }
    $t = $PSScriptRoot
    foreach ($n in @('agent.ps1', 'lock.ps1', 'phone.ps1', 'ks.cs')) { $t += "`n" + [IO.File]::ReadAllText((Join-Path $PSScriptRoot $n), [Text.Encoding]::UTF8) }
    $script:KsAgentStampCache = Get-KsSha256Text $t
    return $script:KsAgentStampCache
}

# 한 줄을 읽는다(줄바꿈 전까지). Check 가 $false 를 내거나 시간이 지나면 $null
function Read-KsPipeLine($Pipe, [int]$Ms, [scriptblock]$Check) {
    $ms0 = New-Object IO.MemoryStream
    $buf = New-Object byte[] 65536
    $end = [DateTime]::UtcNow.AddMilliseconds($Ms)
    try {
        while ($true) {
            $ar = $Pipe.BeginRead($buf, 0, $buf.Length, $null, $null)
            while (-not $ar.AsyncWaitHandle.WaitOne(500)) {
                if ([DateTime]::UtcNow -gt $end) { return $null }
                if ($Check -and -not (& $Check)) { return $null }
            }
            $n = $Pipe.EndRead($ar)
            if ($n -le 0) { return $null }
            $ms0.Write($buf, 0, $n)
            if ($buf[$n - 1] -eq 10) { return [Text.Encoding]::UTF8.GetString($ms0.ToArray()) }
            if ($ms0.Length -gt 67108864) { return $null }
        }
    } finally {
        [Array]::Clear($buf, 0, $buf.Length)
        $ms0.Dispose()
    }
}

function Write-KsPipeLine($Pipe, $Obj) {
    $b = Get-KsUtf8Bytes ((ConvertTo-KsJsonText $Obj) + "`n")
    try { $Pipe.Write($b, 0, $b.Length); $Pipe.Flush() } finally { [Array]::Clear($b, 0, $b.Length) }
}

# 파이프의 주인이 이 사용자인지(다른 사용자가 같은 이름으로 먼저 만든 파이프에 값 · PIN 을 보내지 않게)
function Assert-KsPipeOwner($Pipe) {
    if (-not (Test-KsWindows)) { return }
    if ($PSVersionTable.PSVersion.Major -ge 6) {
        Add-Type -AssemblyName System.IO.Pipes.AccessControl
        $sec = [IO.Pipes.PipesAclExtensions]::GetAccessControl($Pipe)
    } else { $sec = $Pipe.GetAccessControl() }
    $own = $sec.GetOwner([Security.Principal.SecurityIdentifier])
    if ($own.Value -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) {
        throw (New-KsBwError '잠금 상주 프로그램의 파이프가 다른 사용자의 것이라 연결하지 않았습니다' 1)
    }
}

# 떠 있는 상주 프로그램에 요청 하나를 보낸다. 없으면 $null
#   승인 창을 기다리는 동안 다른 요청은 차례를 기다리므로 넉넉히(3분) 기다린다. 상주 프로그램이 끝나면 바로 그만둔다
function Send-KsAgent($Req) {
    if (-not (Test-KsAgentAlive)) { return $null }
    $end = [DateTime]::UtcNow.AddSeconds(180)
    $Req['at'] = [string][DateTime]::UtcNow.Ticks
    $p = $null
    try {
        while (-not $p) {
            $p = New-Object IO.Pipes.NamedPipeClientStream '.', (Get-KsAgentPipe), ([IO.Pipes.PipeDirection]::InOut), ([IO.Pipes.PipeOptions]::Asynchronous)
            try { $p.Connect(1000) }
            catch [UnauthorizedAccessException] { throw (New-KsBwError '잠금 상주 프로그램이 관리자 권한으로 실행 중이라 연결할 수 없습니다. 알림 영역의 키링 아이콘에서 종료한 뒤 다시 시도하십시오' 1) }
            catch {
                $p.Dispose()
                $p = $null
                if (-not (Test-KsAgentAlive)) { return $null }
                if ([DateTime]::UtcNow -gt $end) { throw (New-KsBwError '잠금 상주 프로그램이 응답하지 않습니다' 1) }
            }
        }
        Assert-KsPipeOwner $p
        Write-KsPipeLine $p $Req
        $line = Read-KsPipeLine $p 180000 { Test-KsAgentAlive }
        if (-not $line) { throw (New-KsBwError '잠금 상주 프로그램이 응답하지 않습니다' 1) }
        return ConvertFrom-KsJson $line
    } finally { if ($p) { $p.Dispose() } }
}

# 응답의 오류를 예외로
function Assert-KsAgentOk($R) {
    if ($null -eq $R) { throw (New-KsBwError '잠금 상주 프로그램이 실행되고 있지 않습니다' 1) }
    if ($R['ok'] -eq $true) { return }
    $e = New-KsBwError ([string]$R['error']) ([int]$R['code'])
    if ($R['field']) { $e.Data['KsField'] = [string]$R['field'] }
    if ($R['hello'] -eq 'setup') { $e.Data['KsHelloSetup'] = $true }
    throw $e
}

# 상주 프로그램을 띄운다(이미 떠 있으면 그대로). 잠긴 채 떠 있는 것이 예전 판이거나, 화면이 없는 곳(SSH)에서 띄워 창을 못 띄우는 것이면 끝내고 새로 띄운다
function Start-KsAgent {
    $s = Send-KsAgent @{ op = 'status' }
    if ($s) {
        $blind = $s['ui'] -ne $true -and (Test-KsWindows) -and (Test-KsCanPrompt)
        if ($s['unlocked'] -eq $true -or ([string]$s['stamp'] -ceq (Get-KsAgentStamp) -and -not $blind)) { return }
        Stop-KsAgent
    }
    $dir = Get-KsBwConfDir
    [void][IO.Directory]::CreateDirectory($dir)
    $file = Join-Path $PSScriptRoot 'agent.ps1'
    if (Test-KsWindows) {
        # Windows Hello(WinRT)는 PowerShell 7 에서 바로 부를 수 없어 늘 Windows PowerShell 5.1 로 띄운다
        $exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $line = "-NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$file`" -ConfDir `"$dir`""
        $done = $false
        if ($env:SSH_CONNECTION) {
            # SSH 세션의 하위 프로세스는 접속이 끝나면 함께 끝나므로 WMI 로 세션 밖에 띄운다
            try { $done = (Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = "`"$exe`" $line" } -ErrorAction Stop).ReturnValue -eq 0 } catch { $done = $false }
        }
        if (-not $done) { Start-Process $exe -WindowStyle Hidden -ArgumentList $line | Out-Null }
    } else {
        # 시험(리눅스 컨테이너)
        $log = Join-Path $dir 'agent-test'
        Start-Process (Get-Process -Id $PID).Path -ArgumentList '-NoProfile', '-File', $file, '-ConfDir', $dir -RedirectStandardOutput "$log.out" -RedirectStandardError "$log.err" | Out-Null
    }
    $end = [DateTime]::UtcNow.AddSeconds(30)
    while ([DateTime]::UtcNow -lt $end) {
        if (Test-KsAgentAlive) { if (Send-KsAgent @{ op = 'status' }) { return } }
        Start-Sleep -Milliseconds 100
    }
    throw (New-KsBwError '잠금 상주 프로그램을 시작하지 못했습니다' 1)
}

# 상주 프로그램을 끝낸다(떠 있지 않으면 그대로). KeyName 을 주면 그 Windows Hello 키도 지우게 한다
function Stop-KsAgent([string]$KeyName) {
    try { [void](Send-KsAgent @{ op = 'quit'; key = $KeyName }) } catch { }
    for ($i = 0; $i -lt 100 -and (Test-KsAgentAlive); $i++) { Start-Sleep -Milliseconds 100 }
}

# 승인 창을 띄울 수 있는 명령인지. 배경 동기화(KS_NO_PROMPT)와 SSH 명령(창이 원격 PC 화면에 뜸)은 아니다
function Test-KsCanPrompt { return $env:KS_NO_PROMPT -ne '1' -and -not $env:SSH_CONNECTION -and -not $env:SSH_TTY -and [Environment]::UserInteractive }

# 배경 동기화는 "마지막 사용" 으로 세지 않는다
function New-KsAgentRequest([string]$Op) {
    $r = New-KsMap
    $r['op'] = $Op
    $r['noPrompt'] = -not (Test-KsCanPrompt)
    $r['bg'] = $env:KS_NO_PROMPT -eq '1'
    return , $r
}

# off(잠금 안 씀) | locked | open
function Get-KsLockState {
    if (-not (Test-KsLockOn)) { return 'off' }
    $s = Send-KsAgent @{ op = 'status' }
    if ($s -and $s['unlocked'] -eq $true) { return 'open' }
    return 'locked'
}

# 잠겨 있으면 승인을 받는다(상주 프로그램이 창을 띄움). 받지 못하면 종료 코드 6. Pin 은 SSH 터미널에서 입력받은 값
function Unlock-KsLock([string]$Pin) {
    $req = New-KsAgentRequest 'unlock'
    if (-not $Pin -and $req['noPrompt'] -and (Get-KsLockState) -eq 'locked') { throw (New-KsBwError $script:KsLockAsk 6) }
    Start-KsAgent
    if ($Pin) { $req['pin'] = $Pin }
    Assert-KsAgentOk (Send-KsAgent $req)
}

# 값이 필요한 일을 시작하기 전에(저장 창 · 가져오기 · 동기화): 임시 잠금과 잠금을 확인하고 필요하면 승인을 받는다
function Assert-KsReady {
    Assert-KsHold
    if ((Get-KsLockState) -eq 'locked') { Unlock-KsLock }
}

# 지금 값을 쓸 수 없는지(창을 띄우지 않고 판정). 자동 받기 · 자동 동기화가 건너뛸지 정할 때 쓴다
function Test-KsBlocked {
    if (Test-KsHold) { return $true }
    return (Get-KsLockState) -eq 'locked'
}

# ── 값 풀기 · 암호화(여러 항목을 한 번에) ───────────────────

# Rows(Name · User · Site · Password)를 상주 프로그램에 보내 푼 값 · 암호화한 값의 목록을 받는다. 풀 수 없는 값은 $null
function Invoke-KsAgentValues([string]$Op, $Rows) {
    # List 를 @() 로 감싸지 않는다(PowerShell 7.7 은 "Argument types do not match" 예외를 낸다)
    $list = $Rows
    $out = New-Object Collections.Generic.List[object]
    if (-not $list.Count) { return , $out }
    if (Test-KsCanPrompt) { Start-KsAgent } elseif (-not (Test-KsAgentAlive)) { throw (New-KsBwError $script:KsLockAsk 6) }
    for ($i = 0; $i -lt $list.Count; $i += 50) {
        $items = New-KsList
        for ($j = $i; $j -lt $i + 50 -and $j -lt $list.Count; $j++) {
            $r = $list[$j]
            $items.Add([ordered]@{ name = [string]$r.Name; user = [string]$r.User; site = [string]$r.Site; pw = [string]$r.Password })
        }
        $req = New-KsAgentRequest $Op
        $req['items'] = $items
        $res = Send-KsAgent $req
        # 보내는 사이 상주 프로그램이 끝났으면(최대 유지 · 로그아웃) 한 번 더
        if ($null -eq $res -and (Test-KsCanPrompt)) { Start-KsAgent; $res = Send-KsAgent $req }
        if ($null -eq $res) { throw (New-KsBwError $script:KsLockAsk 6) }
        Assert-KsAgentOk $res
        if ($res['items'].Count -ne $items.Count) { throw (New-KsBwError '잠금 상주 프로그램 응답 오류: 값 개수가 다름' 1) }
        foreach ($v in $res['items']) { $out.Add($v) }
    }
    return , $out
}

# 암호화된 항목의 값을 푼 글. 풀 수 없으면 종료 코드 1
function Open-KsValue($Row) {
    if (-not (Test-KsLockOn)) { throw (New-KsBwError "잠금 설정(keyring/$($script:KsLockItem))이 없어 값을 풀 수 없습니다: $($Row.Name)" 1) }
    $v = (Invoke-KsAgentValues 'open' @($Row))[0]
    if ($null -eq $v) { throw (New-KsBwError "값을 풀 수 없습니다(변조 또는 키 불일치): $($Row.Name)" 1) }
    return [string]$v
}

# 저장할 값: 잠금을 쓰고 잠금 제외 항목이 아니면 암호화한 글, 아니면 그대로
function Protect-KsValue([string]$Name, [string]$User, [string]$Site, [string]$Password) {
    if ($script:KsLockKeep -ccontains $Name) { return $Password }
    $conf = Read-KsLockConf
    if ($null -eq $conf -or (Get-KsLockExempt $conf) -ccontains $Name) { return $Password }
    $v = (Invoke-KsAgentValues 'seal' @([pscustomobject]@{ Name = $Name; User = $User; Site = $Site; Password = $Password }))[0]
    if (-not (Test-KsSealed $v)) { throw (New-KsBwError "값을 암호화하지 못했습니다: $Name" 1) }
    return [string]$v
}

# 암호화된 값은 Bitwarden · 폴더로 보내지 않는다
function Assert-KsPlain([string]$Name, $Password) {
    if (Test-KsSealed $Password) { throw (New-KsBwError "암호화된 값은 보내지 않음: $Name" 1) }
}

# 저장소의 항목을 한꺼번에 암호화하거나(seal) 암호화 전 값으로 되돌린다(open). Names 를 주면 그 이름만, Skip 은 뺄 이름.
#   쓰기 직전에 다시 읽어 그 사이 바뀐 항목은 건드리지 않고, 쓴 뒤 다시 읽어 확인한다.
#   -All 이면 하나라도 읽거나 풀 수 없을 때 아무것도 쓰지 않는다(잠금 끄기: 일부만 평문으로 남지 않게).
#   내용이 바뀐 것이 아니므로 원래 수정 시각을 기록부에 남긴다(동기화가 방금 고친 항목으로 보지 않게). @{ Count; Failed(이름) }
function Convert-KsStore([string]$Op, $Names, $Skip, [switch]$All) {
    $failed = New-Object Collections.Generic.List[string]
    $rows = New-Object Collections.Generic.List[object]
    foreach ($row in @(Get-KsLocalRows)) {
        if (-not $row -or -not (Test-KsName $row.Name) -or $script:KsLockKeep -ccontains $row.Name) { continue }
        if ($null -ne $Names -and @($Names) -cnotcontains $row.Name) { continue }
        if ($null -ne $Skip -and @($Skip) -ccontains $row.Name) { continue }
        $it = $null
        try { $it = Read-KsRaw $row.Name -WithPassword } catch { $it = $null }
        if (-not $it -or $null -eq $it.Password) { $failed.Add([string]$row.Name); continue }
        if ((Test-KsSealed $it.Password) -ne ($Op -eq 'seal')) { $rows.Add($it) }
    }
    $count = 0
    if ($rows.Count) {
        $vals = Invoke-KsAgentValues $Op $rows
        if ($All) {
            for ($i = 0; $i -lt $rows.Count; $i++) { if ($null -eq $vals[$i]) { $failed.Add([string]$rows[$i].Name) } }
            if ($failed.Count) { return @{ Count = 0; Failed = $failed.ToArray() } }
        }
        $book = Read-KsLedger
        $dirty = $false
        for ($i = 0; $i -lt $rows.Count; $i++) {
            $it = $rows[$i]
            $v = $vals[$i]
            $ok = $false
            if ($null -ne $v) {
                try {
                    $now = Read-KsRaw $it.Name -WithPassword
                    # 그 사이 지웠거나 고친 항목
                    if (-not $now -or [string]$now.Password -cne [string]$it.Password -or [string]$now.User -cne [string]$it.User -or [string]$now.Site -cne [string]$it.Site) { continue }
                    Write-KsRaw $it.Name $it.User ([string]$v) $it.Site $now.Memo
                    $chk = Read-KsRaw $it.Name -WithPassword
                    $ok = $chk -and [string]$chk.Password -ceq [string]$v
                    if ($ok -and -not (Test-KsInternal $it.Name)) {
                        $orig = Get-KsEffectiveOrig @{ mtime = [string]$now.Modified } $book[$it.Name]
                        $book[$it.Name] = New-KsLedgerEntry ([string]$chk.Modified) $orig (Test-KsLedgerRo $book $it.Name)
                        $dirty = $true
                    }
                } catch { $ok = $false }
            }
            $it.Password = $null
            if ($ok) { $count++ } else { $failed.Add([string]$it.Name) }
        }
        if ($dirty) { Write-KsLedger $book }
    }
    return @{ Count = $count; Failed = $failed.ToArray() }
}

# 동기화와 겹치지 않게 sync.lock 을 잡고 실행한다(sync.ps1 과 같은 파일). 60초 안에 잡지 못하면 오류
function Invoke-KsWithSyncLock([scriptblock]$Block) {
    $dir = Get-KsBwConfDir
    [void][IO.Directory]::CreateDirectory($dir)
    $lock = Join-Path $dir 'sync.lock'
    $fs = $null
    for ($i = 0; $i -lt 60 -and -not $fs; $i++) {
        try { $fs = [IO.File]::Open($lock, 'OpenOrCreate', 'ReadWrite', 'None') } catch { Start-Sleep -Seconds 1 }
    }
    if (-not $fs) { throw (New-KsBwError "다른 동기화가 진행 중입니다 ($lock). 끝난 뒤 다시 실행하십시오." 1) }
    try { & $Block } finally {
        $fs.Close()
        Remove-Item -LiteralPath $lock -Force -ErrorAction SilentlyContinue
    }
}

# ── 켜기 · 설정 변경 · 끄기 · 초기화(셋업 창 잠금 탭) ───────

# O: @{ method(hello | pin); idleSec; maxSec; exempt(이름 배열); pin }. 값 검사. 켤 때(-New)와 방식을 pin 으로 바꿀 때는 PIN 이 필요하다
function Test-KsLockInput($O, [bool]$NeedPin) {
    if (-not $O.idleSec -and -not $O.maxSec) { throw (New-KsSetupError '시간 칸을 하나 이상 채우십시오' 'idle') }
    if ($O.method -ceq 'pin' -and ($NeedPin -or $O.pin)) {
        $e = Get-KsPinError ([string]$O.pin)
        if ($e) { throw (New-KsSetupError $e 'pin') }
    }
}

function New-KsLockRequest([string]$Op, $O) {
    $req = New-KsAgentRequest $Op
    $req['method'] = [string]$O.method
    $req['idleSec'] = [long]$O.idleSec
    $req['maxSec'] = [long]$O.maxSec
    $req['exempt'] = Get-KsSortedNames @($O.exempt | Where-Object { $_ -and (Test-KsName $_) -and -not (Test-KsInternal $_) } | Select-Object -Unique)
    if ($O.pin) { $req['pin'] = [string]$O.pin }
    return , $req
}

# KS_LOCK 을 쓰고 다시 읽어 확인한다
function Write-KsLockText([string]$Text) {
    Write-KsRaw $script:KsLockItem 'agent-keyring' $Text '' 'agent-keyring 내부 항목: 잠금 설정 (지우면 암호화된 값을 풀 수 없음)'
    if ((Read-KsLockText) -cne $Text) { throw (New-KsBwError "잠금 설정을 저장하지 못했습니다: keyring/$($script:KsLockItem)" 1) }
}

function Get-KsStoreFailLine($Failed, [string]$What) { return "실패: $What 못한 항목: $($Failed -join ', ')" }

# 잠금을 켠다. 상주 프로그램이 승인을 받아 마스터 키를 만들고, 풀 수 있는지 확인한 뒤에만 값을 암호화한다. 결과 줄
function Enable-KsLock($O) {
    Test-KsLockInput $O $true
    if (Test-KsLockOn) { throw (New-KsBwError '이미 잠금을 쓰고 있습니다' 1) }
    foreach ($row in @(Get-KsLocalRows)) {
        $it = Read-KsRaw $row.Name -WithPassword
        if ($it -and (Test-KsSealed $it.Password)) { throw (New-KsBwError "예전 잠금으로 암호화된 항목이 남아 있어 켜지 않았습니다: $($row.Name). 그 항목을 지운 뒤 다시 시도하십시오" 1) }
    }
    Invoke-KsWithSyncLock {
        Start-KsAgent
        $res = Send-KsAgent (New-KsLockRequest 'enable' $O)
        Assert-KsAgentOk $res
        try { Write-KsLockText ([string]$res['conf']) }
        catch {
            if ((Read-KsLockText) -cne '') { [void](Remove-KsLocal $script:KsLockItem) }
            Stop-KsAgent ([string]$res['key'])
            throw
        }
        Remove-Item -LiteralPath (Get-KsHoldFile) -Force -ErrorAction SilentlyContinue
        # 임시 잠금용 폰 승인 등록은 마스터 키를 감싸지 않아 잠금에 쓸 수 없다. 지우고 셋업 창이 잠금용 등록 창을 이어서 띄운다
        $phoneGone = Remove-KsPhoneReg
        $r = Convert-KsStore 'seal' $null @($O.exempt)
        $ex = @($O.exempt | Where-Object { $_ }).Count
        "잠금을 켰습니다: 항목 $($r.Count)개 암호화, $(Format-KsLockSettings $O.idleSec $O.maxSec)$(if ($ex) { ", 잠금 제외 ${ex}개" }), $(if ($O.method -ceq 'pin') { '키링 PIN' } else { 'Windows Hello' })"
        if ($r.Failed.Count) { Get-KsStoreFailLine $r.Failed '암호화하지'; '다음에 잠금을 해제하면 다시 암호화합니다' }
        if ($phoneGone) { '임시 잠금용 폰 승인 등록을 지웠습니다(잠금용으로 다시 등록)' }
    }
}

# 잠금 설정(시간 · 제외 항목 · 승인 방식 · PIN)을 바꾼다. 잠금이 풀려 있어도 다시 승인을 받는다. 결과 줄
function Set-KsLock($O) {
    $conf = Read-KsLockConf
    if ($null -eq $conf) { throw (New-KsBwError '잠금을 쓰지 않습니다' 1) }
    Test-KsLockInput $O ([string]$conf['method'] -cne 'pin')
    Invoke-KsWithSyncLock {
        Start-KsAgent
        $res = Send-KsAgent (New-KsLockRequest 'settings' $O)
        Assert-KsAgentOk $res
        Write-KsLockText ([string]$res['conf'])
        if ($res['oldKey']) { try { [void](Send-KsAgent @{ op = 'forget'; key = [string]$res['oldKey'] }) } catch { } }
        $exempt = @($O.exempt | Where-Object { $_ })
        $free = @{ Count = 0; Failed = @() }
        if ($exempt.Count) { $free = Convert-KsStore 'open' $exempt $null }
        $seal = Convert-KsStore 'seal' $null $exempt
        "잠금 설정을 바꿨습니다: $(Format-KsLockSettings $O.idleSec $O.maxSec)$(if ($exempt.Count) { ", 잠금 제외 $($exempt.Count)개" }), $(if ($O.method -ceq 'pin') { '키링 PIN' } else { 'Windows Hello' })"
        if ($free.Count) { "잠금 제외 항목 $($free.Count)개를 암호화 전 값으로 바꿨습니다" }
        if ($free.Failed.Count) { Get-KsStoreFailLine $free.Failed '암호화 전 값으로 되돌리지' }
        if ($seal.Failed.Count) { Get-KsStoreFailLine $seal.Failed '암호화하지' }
    }
}

# 잠금을 끈다. 다시 승인을 받고 모든 값을 암호화 전 값으로 되돌린 뒤에만 KS_LOCK 을 지운다. 하나라도 되돌리지 못하면 KS_LOCK 을 남기고 오류. 결과 줄
function Disable-KsLock {
    $conf = Read-KsLockConf
    if ($null -eq $conf) { throw (New-KsBwError '잠금을 쓰지 않습니다' 1) }
    Invoke-KsWithSyncLock {
        Start-KsAgent
        Assert-KsAgentOk (Send-KsAgent (New-KsAgentRequest 'auth'))
        $r = Convert-KsStore 'open' $null $null -All
        $left = @(Get-KsSealedNames)
        if ($r.Failed.Count -or $left.Count) {
            $names = $r.Failed
            if (-not $names.Count) { $names = $left }
            throw (New-KsBwError "암호화 전 값으로 되돌리지 못한 항목이 있어 잠금을 끄지 않았습니다: $($names -join ', ')" 1)
        }
        [void](Remove-KsLocal $script:KsLockItem)
        if (Test-KsLockOn) { throw (New-KsBwError "잠금 설정을 지우지 못했습니다: keyring/$($script:KsLockItem) (값은 암호화 전 값으로 저장됨, 다시 실행하십시오)" 1) }
        Stop-KsAgent ([string]$conf['key'])
        $phoneGone = Remove-KsPhoneReg
        Remove-KsLockFiles
        "잠금을 껐습니다: 항목 $($r.Count)개를 암호화 전 값으로 저장"
        if ($phoneGone) { '폰 승인 등록도 지웠습니다 (임시 잠금에 쓰려면 kc.ps1 phone add 로 다시 등록)' }
    }
}

# 암호화된 채 남은 항목 이름(내부 항목 포함)
function Get-KsSealedNames {
    foreach ($row in @(Get-KsLocalRows)) {
        if (-not $row) { continue }
        $it = $null
        try { $it = Read-KsRaw $row.Name -WithPassword } catch { $it = $null }
        if ($it -and (Test-KsSealed $it.Password)) { [string]$row.Name }
    }
}

function Remove-KsLockFiles {
    foreach ($n in @('lock-fails.json', 'agent-exit.json', 'agent.lock', 'agent-test.out', 'agent-test.err', 'phone.json', 'phone-test.out', 'phone-test.err')) {
        Remove-Item -LiteralPath (Join-Path (Get-KsBwConfDir) $n) -Force -ErrorAction SilentlyContinue
    }
}

# 키링 초기화: PIN 을 잊었거나 Windows Hello 를 다시 설정해 풀 수 없게 된 PC 용. 셋업 창 잠금 탭의 [키링 초기화](확인 창을 거침)에서만 부른다(명령으로는 열지 않음).
#   승인 없이 동작한다. 먼저 Bitwarden · 폴더 연결을 해지해(내부 항목 · 기준 상태 · 기록부) 지운 항목이 다른 기기로 퍼지지 않게 하고,
#   폴더는 초기화 표시(resetAt)를 남겨 다시 연결한 뒤 첫 동기화가 이 PC 의 예전 파일에서도 항목을 받게 한다. 결과 줄
function Reset-KsLock {
    if (-not (Test-KsLockOn)) { throw (New-KsBwError '잠금을 쓰지 않습니다' 1) }
    Invoke-KsWithSyncLock {
        $key = ''
        try { $key = [string](Read-KsLockConf)['key'] } catch { }
        $c = Read-KsBwConfigFile
        $was = @()
        if ($c.bitwarden -and $c.bitwarden.server) { $was += 'Bitwarden' }
        if ($c.folder -and $c.folder.path) { $was += '폴더' }
        [void](Invoke-KsBwDisconnect)
        [void](Disconnect-KsFolder)
        Set-KsFolderReset
        Remove-Item -LiteralPath (Get-KsLedgerFile) -Force -ErrorAction SilentlyContinue
        $names = @(Get-KsSealedNames)
        foreach ($n in $names) { try { [void](Remove-KsLocal $n) } catch { } }
        $left = @(Get-KsSealedNames)
        if ($left.Count) { throw (New-KsBwError "항목을 지우지 못했습니다: $($left -join ', ') (다시 실행하십시오)" 1) }
        [void](Remove-KsLocal $script:KsLockItem)
        if (Test-KsLockOn) { throw (New-KsBwError "잠금 설정을 지우지 못했습니다: keyring/$($script:KsLockItem) (다시 실행하십시오)" 1) }
        if ($key) { try { Start-KsAgent } catch { } }
        Stop-KsAgent $key
        $phoneGone = Remove-KsPhoneReg
        Remove-KsLockFiles
        $users = @($names | Where-Object { -not (Test-KsInternal $_) })
        "키링 초기화: 암호화된 항목 $($users.Count)개를 지우고 잠금을 껐습니다$(if ($users.Count) { " ($($users -join ', '))" })"
        if ($phoneGone) { '폰 승인 등록도 지웠습니다' }
        "연결 해지: $(if ($was.Count) { $was -join ' · ' } else { '연결된 동기화 없음' }) (내부 항목 · 기준 상태 · 설정)"
        'kc.ps1 setup 에서 Bitwarden 이나 동기화 폴더를 다시 연결해 항목을 받으십시오. 동기화하지 않은 항목은 복구할 수 없습니다.'
    }
}

# 잠금을 해제한 뒤 한 번(상주 프로그램이 숨은 프로세스로 부름, kc.ps1 lock-sweep): 평문으로 남은 항목(예전 판이 저장한 것 등)을 암호화하고 동기화를 받는다
function Invoke-KsLockSweep {
    # 설정은 sync.lock 을 잡은 뒤 읽는다(그 사이 잠금을 껐으면 다시 암호화하지 않게)
    Invoke-KsWithSyncLock {
        $conf = Read-KsLockConf
        if ($null -ne $conf) { $r = Convert-KsStore 'seal' $null (Get-KsLockExempt $conf); "암호화한 항목: $($r.Count)" }
    }
    if (Test-KsSyncOn) { & (Join-Path $PSScriptRoot 'sync.ps1') 2>&1 | ForEach-Object { "$_" } }
}

# ── 임시 잠금(사용 차단) ────────────────────────────────────

function Get-KsHoldFile { return (Join-Path (Get-KsBwConfDir) 'hold.json') }

function Test-KsHold { return [IO.File]::Exists((Get-KsHoldFile)) -and -not (Test-KsLockOn) }

# 임시 잠금이 걸려 있으면 승인을 받아 푼다. 받지 못하면 종료 코드 6
function Assert-KsHold {
    if (-not (Test-KsHold)) { return }
    if (Test-KsCanPrompt) {
        $file = Join-Path $PSScriptRoot 'agent.ps1'
        $dir = Get-KsBwConfDir
        try {
            if (Test-KsWindows) {
                $exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
                Start-Process $exe -WindowStyle Hidden -Wait -ArgumentList "-NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$file`" -ConfDir `"$dir`" -HoldRelease" | Out-Null
            } else {
                & (Get-Process -Id $PID).Path -NoProfile -File $file -ConfDir $dir -HoldRelease | Out-Null
            }
        } catch { }
    }
    if (Test-KsHold) { throw (New-KsBwError $script:KsHoldAsk 6) }
}

# ── 명령(kc.ps1 lock · unlock · lock-status) ────────────────

# 지금 잠근다. 잠금을 쓰지 않으면 임시 잠금을 건다. 결과 줄
function Lock-KsNow {
    if (Test-KsLockOn) {
        if ((Get-KsLockState) -ne 'open') { return '이미 잠겨 있습니다' }
        Assert-KsAgentOk (Send-KsAgent @{ op = 'lock' })
        return '잠갔습니다'
    }
    if (Test-KsHold) { return '이미 임시 잠금(사용 차단)이 걸려 있습니다' }
    Write-KsReplaceText (Get-KsHoldFile) (ConvertTo-KsJsonText ([ordered]@{ at = (Get-KsNowIso) }))
    '임시 잠금(사용 차단)을 걸었습니다. 값은 암호화하지 않으며, 키링 명령이 값을 쓰려면 승인이 필요합니다'
    '값까지 암호화하려면 셋업 창 잠금 탭에서 [잠금 사용]을 켜십시오'
}

# 잠금 · 임시 잠금을 푼다. 결과 줄. PIN 방식이고 SSH 터미널이면 그 터미널에서 PIN 을 받는다(화면에 보이지 않음)
#   승인 창을 띄울 수 없는 곳(SSH)에서 폰 승인을 등록했으면 폰 승인 링크를 내고 끝난다(키링 PIN 을 입력할 터미널이 있으면 PIN).
#   배경 동기화(KS_NO_PROMPT=1)는 링크를 내지 않는다
function Invoke-KsUnlockCommand {
    $phone = -not (Test-KsCanPrompt) -and $env:KS_NO_PROMPT -ne '1' -and $null -ne (Get-KsPhoneReg)
    if (-not (Test-KsLockOn)) {
        if (-not (Test-KsHold)) { return '잠금을 쓰지 않습니다' }
        if ($phone) { return (Write-KsPhoneLink) }
        Assert-KsHold
        return '임시 잠금을 풀었습니다'
    }
    if ((Get-KsLockState) -eq 'open') { return '이미 잠금을 해제했습니다' }
    if (Test-KsCanPrompt) { Unlock-KsLock; return '잠금을 해제했습니다' }
    if ($phone -and ([string](Read-KsLockConf)['method'] -cne 'pin' -or [Console]::IsInputRedirected)) { return (Write-KsPhoneLink) }
    if ([string](Read-KsLockConf)['method'] -cne 'pin') {
        throw (New-KsBwError 'SSH 접속에서는 Windows Hello 창을 쓸 수 없습니다. 이 PC 앞에서 해제하거나, 셋업 창 잠금 탭에서 승인 방식을 키링 PIN 으로 바꾸십시오' 6)
    }
    if ($env:KS_NO_PROMPT -eq '1' -or [Console]::IsInputRedirected) {
        throw (New-KsBwError '키링이 잠겨 있습니다. 이 PC 에 접속한 터미널에서 kc.ps1 unlock 을 실행해 PIN 을 입력하십시오' 6)
    }
    $sec = Read-Host '키링 PIN' -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    try { Unlock-KsLock ([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); $sec.Dispose() }
    '잠금을 해제했습니다'
}

function Format-KsLockAt([long]$Ticks) { return (New-Object DateTime $Ticks, ([DateTimeKind]::Utc)).ToLocalTime().ToString('MM-dd HH:mm') }

# 상태 줄(비밀 값 없음)
function Get-KsLockStatus {
    $conf = Read-KsLockConf
    if ($null -eq $conf) {
        if (Test-KsHold) { '잠금: 사용 안 함, 임시 잠금(사용 차단) 걸림 (kc.ps1 unlock)' } else { '잠금: 사용 안 함' }
        Get-KsPhoneStatusLines
        return
    }
    $s = Send-KsAgent @{ op = 'status' }
    if ($s -and $s['unlocked'] -eq $true) {
        $idle = ''
        if ([long]$s['idleSec']) { $idle = "마지막 사용 후 $(Format-KsLockTime $s['idleSec']) 뒤 잠김, " }
        "잠금: 열림, ${idle}최대 $(Format-KsLockAt ([long]$s['maxAt']))까지"
    } else {
        '잠금: 잠김 (kc.ps1 unlock)'
        $x = Read-KsJsonFile (Join-Path (Get-KsBwConfDir) 'agent-exit.json')
        if ($x -is [Collections.IDictionary] -and $x['at']) {
            $why = @{ idle = '미사용 시간 초과'; max = '최대 유지 시간 도달'; lock = '잠금 요청'; quit = '상주 프로그램 종료'; screen = '화면 잠금 · 사용자 전환'; sleep = '절전'
                running = '상주 프로그램이 강제 종료됨 (로그아웃 · 다시 시작 등)' }[[string]$x['reason']]
            if ($why) { "마지막 잠김: $why ($(Format-KsLockAt ([long]$x['at'])))" }
        }
    }
    "승인 방식: $(if ([string]$conf['method'] -ceq 'pin') { '키링 PIN' } else { 'Windows Hello' })"
    "설정: $(Format-KsLockSettings $conf['settings']['idleSec'] $conf['settings']['maxSec'])"
    $ex = @(Get-KsLockExempt $conf)
    if ($ex.Count) { "잠금 제외: $($ex.Count)개 ($($ex -join ', '))" }
    Get-KsPhoneStatusLines
}
