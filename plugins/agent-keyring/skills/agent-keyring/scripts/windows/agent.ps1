# agent-keyring 잠금 상주 프로그램 (Windows). 승인(Windows Hello 또는 키링 PIN)을 받아 마스터 키를 이 프로세스의 메모리에만 두고, 명령의 요청으로 값을 풀고 암호화한다.
# lock.ps1 의 Start-KsAgent 가 숨은 Windows PowerShell 5.1(-STA)로 띄운다. 별도 실행 파일 없음. 직접 실행하지 않는다
#   agent.ps1 -ConfDir 폴더                 상주. 알림 영역에 아이콘(잠금 해제 · 지금 잠그기 · 설정 · 종료)
#   agent.ps1 -ConfDir 폴더 -HoldRelease    임시 잠금 풀기 승인만 받고 끝낸다. 승인하면 hold.json 을 지우고 0, 아니면 6.
#                                          Windows Hello 를 쓸 수 없고 폰 승인을 등록했으면 확인 창 대신 폰 승인 창(phone.ps1 Show-KsPhoneForm)
#   agent.ps1 -ConfDir 폴더 -HoldRelease -Purpose register   임시 잠금용 폰 승인 등록 전 본인 확인(Windows Hello, 쓸 수 없으면 확인 창). hold.json 은 그대로. 승인 0, 아니면 6
#   agent.ps1 -ConfDir 폴더 -PhoneServe 작업ID -PhoneOp reg|unlock [-PhonePage 주소]   폰 응답 대기 프로세스(phone.ps1 Invoke-KsPhoneServe)
# 잠그는 때: 마지막 사용 후 시간 · 최대 유지 시간(상한 30일) · 화면 잠금 · 사용자 전환 · 절전 · 잠금 요청 · KS_LOCK 이 바뀜. 잠가도 상주 프로그램과 아이콘은 남는다
# 요청(JSON 한 줄, 이 사용자만 여는 이름 있는 파이프): status · unlock · open · seal · lock · auth · enable · settings · forget · quit · phone-open · phone-wrap
#   마스터 키는 응답에 넣지 않는다. 값 · PIN 은 로그 · 파일에 남기지 않는다
# 창(Windows Forms)이 없는 곳(시험용 리눅스 컨테이너)에서는 아이콘 없이 돌고, 승인 창이 필요한 요청은 종료 코드 6 으로 답한다
param([string]$ConfDir, [switch]$HoldRelease, [string]$Purpose, [string]$PhoneServe, [string]$PhoneOp, [string]$PhonePage)

$ErrorActionPreference = 'Stop'
$script:KsAgentHold = [bool]$HoldRelease
if ($ConfDir -and (-not $env:APPDATA -or $ConfDir -ne (Join-Path $env:APPDATA 'agent-keyring'))) { $env:KS_CONF_DIR = $ConfDir }
# 명령을 부른 쪽의 표시가 따라오지 않게 한다(이 프로그램은 늘 창을 띄울 수 있음)
$env:KS_NO_PROMPT = $null
$env:SSH_CONNECTION = $null
$env:SSH_TTY = $null
. (Join-Path $PSScriptRoot 'kc.ps1')

if ($PhoneServe) {
    try { Invoke-KsPhoneServe $PhoneServe $PhoneOp $PhonePage } catch { }
    exit 0
}

$script:A = @{ Mk = $null; Text = ''; Next = ''; Method = ''; Idle = 0L; Max = 0L; UnlockedAt = $null; LastUse = $null; Declined = 0L; RegAllow = $null; Act = ''; Quit = $false; Ui = $false; Icon = $null; Menu = $null; Shown = '' }
$script:KsAskSec = 60

try {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $script:A.Ui = [Environment]::UserInteractive
} catch { $script:A.Ui = $false }

function New-KsLocked([string]$Message = $script:KsLockAsk) { return New-KsBwError $Message 6 }

# ── Windows Hello(WinRT, Windows PowerShell 5.1) ────────────

# WinRT 비동기 작업을 기다린다. 기다리는 동안 창 메시지를 처리하고 Hello 창을 앞으로 가져온다. 시간이 지나면 종료 코드 6
function Wait-KsWinRt($Op, [type]$Type, [switch]$Focus) {
    if (-not $script:KsAsTask) {
        Add-Type -AssemblyName System.Runtime.WindowsRuntime
        $script:KsAsTask = @([WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
            $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
    }
    $task = $script:KsAsTask.MakeGenericMethod($Type).Invoke($null, @($Op))
    $end = [DateTime]::UtcNow.AddSeconds($script:KsAskSec)
    $front = -not $Focus
    while (-not $task.IsCompleted) {
        if ([DateTime]::UtcNow -gt $end) {
            try { $Op.Cancel() } catch { }
            throw (New-KsLocked '승인을 기다리는 시간이 지났습니다. 다시 시도하십시오')
        }
        [System.Windows.Forms.Application]::DoEvents()
        if (-not $front) { try { $front = [KsWin]::FocusHello() } catch { $front = $true } }
        Start-Sleep -Milliseconds 30
    }
    if ($task.IsFaulted) { throw $task.Exception.InnerException }
    return $task.Result
}

function Import-KsWinRt {
    [void][Windows.Security.Credentials.KeyCredentialManager,Windows.Security.Credentials,ContentType=WindowsRuntime]
    [void][Windows.Security.Credentials.KeyCredentialRetrievalResult,Windows.Security.Credentials,ContentType=WindowsRuntime]
    [void][Windows.Security.Credentials.KeyCredentialOperationResult,Windows.Security.Credentials,ContentType=WindowsRuntime]
    [void][Windows.Security.Credentials.KeyCredentialCreationOption,Windows.Security.Credentials,ContentType=WindowsRuntime]
    [void][Windows.Security.Credentials.KeyCredentialStatus,Windows.Security.Credentials,ContentType=WindowsRuntime]
    [void][Windows.Security.Credentials.KeyCredential,Windows.Security.Credentials,ContentType=WindowsRuntime]
    [void][Windows.Security.Credentials.UI.UserConsentVerifier,Windows.Security.Credentials.UI,ContentType=WindowsRuntime]
    [void][Windows.Security.Cryptography.CryptographicBuffer,Windows.Security.Cryptography,ContentType=WindowsRuntime]
}

# 인자가 IBuffer(인터페이스)인 메서드는 리플렉션으로 부른다. PowerShell 5.1 이 __ComObject 를 WinRT 인터페이스 인자로 바꾸지 못할 수 있다
function Invoke-KsWinRtMethod([type]$Type, [string]$Name, $Target, $Value) {
    $arg = New-Object 'object[]' 1
    $arg[0] = $Value
    if ($Value -is [psobject]) { $arg[0] = $Value.PSObject.BaseObject }
    return $Type.GetMethod($Name).Invoke($Target, $arg)
}

function Test-KsHello {
    if (-not $script:A.Ui) { return $false }
    try {
        Import-KsWinRt
        return [bool](Wait-KsWinRt ([Windows.Security.Credentials.KeyCredentialManager]::IsSupportedAsync()) ([bool]))
    } catch { return $false }
}

# Hello 상태 값을 오류로. Success 면 그대로
function Assert-KsHelloStatus([string]$Status) {
    if ($Status -eq 'Success') { return }
    if ($Status -eq 'NotFound') { throw (New-KsBwError 'Windows Hello 키를 찾지 못했습니다(Hello 를 다시 설정했거나 다른 PC 의 잠금 설정). 셋업 창 잠금 탭의 [키링 초기화] 뒤 다시 연결하십시오' 1) }
    if ($Status -eq 'SecurityDeviceLocked') { throw (New-KsLocked 'Windows Hello 가 잠겨 있습니다. Windows 를 다시 시작한 뒤 시도하십시오') }
    throw (New-KsLocked 'Windows Hello 승인을 취소했습니다')
}

# 키 이름의 Hello 키로 챌린지(16진수)에 서명한 값(16진수). 서명은 같은 키 · 같은 챌린지면 늘 같다(RSA PKCS#1 v1.5). 부를 때마다 Hello 창이 뜬다
function Get-KsHelloSign([string]$Key, [string]$Challenge) {
    Import-KsWinRt
    $r = Wait-KsWinRt ([Windows.Security.Credentials.KeyCredentialManager]::OpenAsync($Key)) ([Windows.Security.Credentials.KeyCredentialRetrievalResult]) -Focus
    Assert-KsHelloStatus ([string]$r.Status)
    $buf = [Windows.Security.Cryptography.CryptographicBuffer]::DecodeFromHexString($Challenge)
    $s = Wait-KsWinRt (Invoke-KsWinRtMethod ([Windows.Security.Credentials.KeyCredential]) 'RequestSignAsync' $r.Credential $buf) ([Windows.Security.Credentials.KeyCredentialOperationResult]) -Focus
    Assert-KsHelloStatus ([string]$s.Status)
    return [string](Invoke-KsWinRtMethod ([Windows.Security.Cryptography.CryptographicBuffer]) 'EncodeToHexString' $null $s.Result)
}

function New-KsHelloKey([string]$Key) {
    Import-KsWinRt
    $opt = [Windows.Security.Credentials.KeyCredentialCreationOption]::ReplaceExisting
    $r = Wait-KsWinRt ([Windows.Security.Credentials.KeyCredentialManager]::RequestCreateAsync($Key, $opt)) ([Windows.Security.Credentials.KeyCredentialRetrievalResult]) -Focus
    Assert-KsHelloStatus ([string]$r.Status)
}

function Remove-KsHelloKey([string]$Key) {
    if (-not $script:A.Ui -or $Key -cnotmatch '^agent-keyring-[0-9a-f]+$') { return }
    try {
        Import-KsWinRt
        $act = [Windows.Security.Credentials.KeyCredentialManager]::DeleteAsync($Key)
        # 끝날 때까지 기다린다(최대 5초). 바로 끝내면 지우기 전에 프로세스가 사라질 수 있다
        Add-Type -AssemblyName System.Runtime.WindowsRuntime
        $wait = @([WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]
        [void]$wait.Invoke($null, @($act)).Wait(5000)
    } catch { }
}

# ── 키링 PIN ────────────────────────────────────────────────

function Get-KsFailFile { return (Join-Path (Get-KsBwConfDir) 'lock-fails.json') }

# 연속 실패 10회부터 60초, 두 배씩 늘어 최대 1시간 기다린다. 남은 초(없으면 0)
function Get-KsPinWait {
    $f = Read-KsJsonFile (Get-KsFailFile)
    if (-not ($f -is [Collections.IDictionary]) -or -not ($f['n'] -is [long]) -or -not ($f['at'] -is [long]) -or $f['n'] -lt 10) { return 0 }
    $wait = [Math]::Min(60 * [Math]::Pow(2, [Math]::Min($f['n'] - 10, 10)), 3600)
    $past = ([DateTime]::UtcNow.Ticks - $f['at']) / 1e7
    if ($past -lt 0) { $past = 0 }
    return [int][Math]::Max(0, [Math]::Ceiling($wait - $past))
}

function Add-KsPinFail {
    $n = 0L
    $f = Read-KsJsonFile (Get-KsFailFile)
    if ($f -is [Collections.IDictionary] -and $f['n'] -is [long]) { $n = $f['n'] }
    Write-KsReplaceText (Get-KsFailFile) (ConvertTo-KsJsonText ([ordered]@{ n = $n + 1; at = [DateTime]::UtcNow.Ticks }))
}

function Get-KsPinKek([string]$Pin, $Kdf, [string]$Salt) {
    $p = Get-KsUtf8Bytes $Pin
    try { $h = [KsArgon2]::Hash($p, [Convert]::FromBase64String($Salt), [int]$Kdf['t'], [int]$Kdf['m'], [int]$Kdf['p']) } finally { [Array]::Clear($p, 0, $p.Length) }
    return , ([KsLock]::Hkdf($h, 'agent-keyring/lock-kek'))
}

function Get-KsHelloKek([string]$Sign) { return , ([KsLock]::Hkdf((Get-KsUtf8Bytes $Sign), 'agent-keyring/lock-kek-hello')) }

$script:KsWrapAad = Get-KsUtf8Bytes 'agent-keyring/lock-wrap'

function Test-KsPin($Conf, [string]$Pin) {
    $wait = Get-KsPinWait
    if ($wait) { throw (New-KsLocked "PIN 을 여러 번 틀려 ${wait}초 뒤에 다시 입력할 수 있습니다") }
    $mk = [KsLock]::DecryptBytes((Get-KsPinKek $Pin $Conf['kdf'] ([string]$Conf['wrap']['salt'])), $script:KsWrapAad, [Convert]::FromBase64String([string]$Conf['wrap']['key']))
    if ($null -eq $mk) { Add-KsPinFail; return $null }
    Remove-Item -LiteralPath (Get-KsFailFile) -Force -ErrorAction SilentlyContinue
    return , $mk
}

# PIN 창. 맞는 PIN 이면 마스터 키, 취소 · 시간 초과면 종료 코드 6
function Show-KsPinForm($Conf) {
    $form = New-Object System.Windows.Forms.Form
    $form.Text = Get-KsText '키링 잠금 해제'
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true
    $form.ClientSize = New-Object System.Drawing.Size(340, 150)
    $l = New-Object System.Windows.Forms.Label
    $l.Text = Get-KsText '키링 PIN 을 입력하십시오'
    $l.SetBounds(12, 12, 316, 20)
    $why = New-Object System.Windows.Forms.Label
    $why.Text = Get-KsText '직접 요청하지 않은 잠금 해제 창이면 취소하십시오.'
    $why.ForeColor = [System.Drawing.SystemColors]::GrayText
    $why.SetBounds(12, 32, 316, 20)
    $t = New-Object System.Windows.Forms.TextBox
    $t.UseSystemPasswordChar = $true
    $t.SetBounds(12, 56, 316, 22)
    $note = New-Object System.Windows.Forms.Label
    $note.ForeColor = [System.Drawing.Color]::Firebrick
    $note.SetBounds(12, 82, 316, 20)
    $ok = New-Object System.Windows.Forms.Button
    $ok.Text = Get-KsText '확인'
    $ok.SetBounds(142, 110, 90, 30)
    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = Get-KsText '취소'
    $cancel.SetBounds(238, 110, 90, 30)
    $cancel.DialogResult = 'Cancel'
    foreach ($c in @($l, $why, $t, $note, $ok, $cancel)) { $form.Controls.Add($c) }
    $form.AcceptButton = $ok
    $form.CancelButton = $cancel
    $timer = New-Object System.Windows.Forms.Timer
    $timer.Interval = $script:KsAskSec * 1000
    $ui = @{ Form = $form; Text = $t; Note = $note; Conf = $Conf; Mk = $null; Timer = $timer }
    $timer.Tag = $ui
    $timer.Add_Tick({ param($s, $e) $s.Stop(); $s.Tag.Form.DialogResult = 'Cancel' })
    # 입력하는 동안에는 시간을 다시 센다
    $t.Tag = $ui
    $t.Add_TextChanged({ param($s, $e) $s.Tag.Timer.Stop(); $s.Tag.Timer.Start() })
    $ok.Tag = $ui
    $ok.Add_Click({
        param($s, $e)
        $u = $s.Tag
        $u.Timer.Stop()
        try {
            $mk = Test-KsPin $u.Conf $u.Text.Text
            if ($null -ne $mk) { $u.Mk = $mk; $u.Form.DialogResult = 'OK'; return }
            $u.Note.Text = Get-KsText 'PIN 이 맞지 않습니다'
        } catch { $u.Note.Text = Get-KsText (Get-KsInnerMessage $_) }
        $u.Text.Text = ''
        [void]$u.Text.Focus()
        $u.Timer.Start()
    })
    $form.Tag = $ui
    $form.Add_Shown({ param($s, $e) $s.Activate(); [void]$s.Tag.Text.Focus(); $s.Tag.Timer.Start() })
    try { [void]$form.ShowDialog() } finally { $timer.Stop(); $timer.Dispose(); $t.Text = ''; $form.Dispose() }
    if ($null -eq $ui.Mk) { throw (New-KsLocked '키링 PIN 입력을 취소했습니다') }
    return , $ui.Mk
}

# ── 마스터 키 ───────────────────────────────────────────────

# 승인을 받아 마스터 키를 푼다. 설정의 변조 방지 값도 확인한다
function Get-KsApprovedKey($Conf, [string]$Pin, [bool]$NoPrompt) {
    $mk = $null
    if ([string]$Conf['method'] -ceq 'pin') {
        if ($Pin) {
            $mk = Test-KsPin $Conf $Pin
            if ($null -eq $mk) { throw (New-KsLocked 'PIN 이 맞지 않습니다') }
        } elseif ($NoPrompt -or -not $script:A.Ui) { throw (New-KsLocked) }
        else { $mk = Show-KsPinForm $Conf }
    } else {
        if ($NoPrompt -or -not $script:A.Ui) { throw (New-KsLocked) }
        $kek = Get-KsHelloKek (Get-KsHelloSign ([string]$Conf['key']) ([string]$Conf['challenge']))
        $mk = [KsLock]::DecryptBytes($kek, $script:KsWrapAad, [Convert]::FromBase64String([string]$Conf['wrap']['key']))
        if ($null -eq $mk) { throw (New-KsBwError 'Windows Hello 키로 잠금을 풀 수 없습니다(Hello 를 다시 설정했거나 잠금 설정이 바뀜). 셋업 창 잠금 탭의 [키링 초기화] 뒤 다시 연결하십시오' 1) }
    }
    $mac = [Convert]::ToBase64String((Get-KsHmac $mk (Get-KsUtf8Bytes (Get-KsLockMacText $Conf))))
    if ($mac -cne [string]$Conf['mac']) { throw (New-KsBwError '잠금 설정이 변조됐습니다. 잠금을 풀지 않았습니다' 1) }
    return , $mk
}

# 마스터 키를 Method 로 감싼 KS_LOCK 사전. Hello 는 키를 만든 뒤 두 번 서명해 같은 값이 나오는지 확인하고, 다르면 쓰지 않는다
function New-KsLockConf([byte[]]$Mk, [string]$Method, [string]$Pin) {
    $c = New-KsMap
    $c['v'] = 1L
    $c['method'] = $Method
    $wrap = New-KsMap
    if ($Method -ceq 'pin') {
        $kdf = New-KsMap
        $kdf['t'] = 3L; $kdf['m'] = 65536L; $kdf['p'] = 4L
        $c['kdf'] = $kdf
        $wrap['salt'] = [Convert]::ToBase64String((Get-KsRandom 16))
        $kek = Get-KsPinKek $Pin $kdf $wrap['salt']
    } else {
        if (-not (Test-KsHello)) { throw (New-KsHelloSetupError) }
        $c['key'] = 'agent-keyring-' + (-join ((Get-KsRandom 8) | ForEach-Object { $_.ToString('x2') }))
        $c['challenge'] = -join ((Get-KsRandom 32) | ForEach-Object { $_.ToString('x2') })
        try {
            New-KsHelloKey $c['key']
            $one = Get-KsHelloSign $c['key'] $c['challenge']
            $two = Get-KsHelloSign $c['key'] $c['challenge']
            if (-not $one -or $one -cne $two) { throw (New-KsSetupError '이 PC 의 Windows Hello 는 같은 키를 다시 만들지 못해 잠금에 쓸 수 없습니다. 키링 PIN 을 고르십시오' 'method') }
        } catch { Remove-KsHelloKey $c['key']; throw }
        $kek = Get-KsHelloKek $one
    }
    $wrap['key'] = [Convert]::ToBase64String([KsLock]::EncryptBytes($kek, $script:KsWrapAad, $Mk))
    $c['wrap'] = $wrap
    return , $c
}

# 시간 · 제외 항목을 넣고 변조 방지 값을 붙인 글
function Complete-KsLockConf($Conf, $Req, [byte[]]$Mk) {
    $s = New-KsMap
    foreach ($k in @('idleSec', 'maxSec')) {
        $n = [long]$Req[$k]
        if ($n -lt 0 -or $n -gt $script:KsLockMax) { throw (New-KsBwError "잠금 시간이 범위를 벗어남: $k" 1) }
        $s[$k] = $n
    }
    $Conf['settings'] = $s
    $Conf['exempt'] = Get-KsSortedNames $Req['exempt']
    $Conf['mac'] = [Convert]::ToBase64String((Get-KsHmac $Mk (Get-KsUtf8Bytes (Get-KsLockMacText $Conf))))
    return ConvertTo-KsJsonText $Conf
}

function Write-KsExit([string]$Reason) {
    try { Write-KsReplaceText (Join-Path (Get-KsBwConfDir) 'agent-exit.json') (ConvertTo-KsJsonText ([ordered]@{ reason = $Reason; at = [DateTime]::UtcNow.Ticks })) } catch { }
}

function Lock-KsAgent([string]$Reason) {
    if ($null -eq $script:A.Mk) { return }
    [Array]::Clear($script:A.Mk, 0, $script:A.Mk.Length)
    $script:A.Mk = $null
    $script:A.Text = ''
    $script:A.Next = ''
    $script:A.RegAllow = $null
    Write-KsExit $Reason
}

# 폰 승인 등록(phone-wrap)을 받을 수 있는 때: 승인(auth · enable · settings) 뒤 폰 응답을 기다리는 시간 + 1분 안, 한 번
function Set-KsRegAllow { $script:A.RegAllow = [DateTime]::UtcNow.AddSeconds((Get-KsPhoneWaitSec) + 60) }

function Open-KsAgent([byte[]]$Mk, [string]$Text) {
    $conf = ConvertFrom-KsLockText $Text
    $script:A.Mk = $Mk
    $script:A.Text = $Text
    $script:A.Next = ''
    $script:A.Method = [string]$conf['method']
    $script:A.Idle = [long]$conf['settings']['idleSec']
    $script:A.Max = [long]$conf['settings']['maxSec']
    $script:A.UnlockedAt = [DateTime]::UtcNow
    $script:A.LastUse = [DateTime]::UtcNow
    Write-KsExit 'running'
}

function Get-KsMaxAt {
    $max = $script:A.Max
    if (-not $max) { $max = $script:KsLockMax }
    return $script:A.UnlockedAt.AddSeconds($max)
}

# 시간이 지났으면 잠근다
function Update-KsAgentTime {
    if ($null -eq $script:A.Mk) { return }
    $now = [DateTime]::UtcNow
    if ($now -ge (Get-KsMaxAt)) { Lock-KsAgent 'max' }
    elseif ($script:A.Idle -and $now -ge $script:A.LastUse.AddSeconds($script:A.Idle)) { Lock-KsAgent 'idle' }
}

# KS_LOCK 이 알고 있는 것과 다르면(잠금을 끔 · 초기화 · 다른 설정) 잠근다. 막 만든 설정(Next)은 명령 쪽이 저장하기 전까지 둘 다 받아들인다
function Update-KsAgentConf {
    if ($null -eq $script:A.Mk) { return }
    $t = Read-KsLockText
    if ($t -ceq $script:A.Text) { return }
    if ($script:A.Next -and $t -ceq $script:A.Next) { $script:A.Text = $t; $script:A.Next = ''; return }
    Lock-KsAgent 'lock'
}

# 해제한 뒤 한 번: 평문으로 남은 항목 암호화 · 동기화 받기(숨은 프로세스)
function Start-KsSweep {
    $env:KS_NO_PROMPT = '1'
    try {
        $kc = Join-Path $PSScriptRoot 'kc.ps1'
        $exe = (Get-Process -Id $PID).Path
        if (Test-KsWindows) { Start-Process $exe -WindowStyle Hidden -ArgumentList "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$kc`" lock-sweep" | Out-Null }
        else { Start-Process $exe -ArgumentList '-NoProfile', '-File', $kc, 'lock-sweep' -RedirectStandardOutput (Join-Path (Get-KsBwConfDir) 'agent-test.out') -RedirectStandardError (Join-Path (Get-KsBwConfDir) 'agent-test.err') | Out-Null }
    } catch { } finally { $env:KS_NO_PROMPT = $null }
}

# 승인을 받아 연다(이미 열려 있으면 그대로). At: 요청을 보낸 때(틱). 방금 거부한 승인보다 먼저 보낸 요청에는 창을 다시 띄우지 않는다
function Request-KsUnlock([string]$Pin, [bool]$NoPrompt, [long]$At) {
    if ($null -ne $script:A.Mk) { return }
    if (-not $Pin -and $At -and $At -le $script:A.Declined) { throw (New-KsLocked) }
    $text = Read-KsLockText
    $conf = ConvertFrom-KsLockText $text
    if ($null -eq $conf) { throw (New-KsBwError '잠금을 쓰지 않습니다' 1) }
    try { $mk = Get-KsApprovedKey $conf $Pin $NoPrompt }
    catch { if (-not $NoPrompt -and -not $Pin) { $script:A.Declined = [DateTime]::UtcNow.Ticks }; throw }
    Open-KsAgent $mk $text
    Start-KsSweep
}

# ── 요청 처리 ───────────────────────────────────────────────

function Invoke-KsAgentRequest($Req) {
    $op = [string]$Req['op']
    $noPrompt = $Req['noPrompt'] -eq $true
    $at = 0L
    [void][long]::TryParse([string]$Req['at'], [ref]$at)
    $out = New-KsMap
    $out['ok'] = $true
    Update-KsAgentTime
    Update-KsAgentConf
    switch -CaseSensitive ($op) {
        'status' {
            $out['unlocked'] = $null -ne $script:A.Mk
            $out['stamp'] = $script:KsMyStamp
            $out['ui'] = [bool]$script:A.Ui
            if ($out['unlocked']) { $out['idleSec'] = $script:A.Idle; $out['maxAt'] = [string](Get-KsMaxAt).Ticks }
        }
        'lock' { Lock-KsAgent 'lock' }
        'quit' { if ($Req['key']) { Remove-KsHelloKey ([string]$Req['key']) }; $script:A.Quit = $true }
        'forget' { Remove-KsHelloKey ([string]$Req['key']) }
        'unlock' { Request-KsUnlock ([string]$Req['pin']) $noPrompt $at }
        { $_ -ceq 'open' -or $_ -ceq 'seal' } {
            Request-KsUnlock '' $noPrompt $at
            if ($Req['bg'] -ne $true) { $script:A.LastUse = [DateTime]::UtcNow }
            $vals = New-KsList
            foreach ($it in $Req['items']) {
                $a = @([string]$it['name'], [string]$it['user'], [string]$it['site'], [string]$it['pw'])
                if ($op -ceq 'open') {
                    $v = [KsLock]::Open($script:A.Mk, $a[0], $a[1], $a[2], $a[3])
                } else { $v = [KsLock]::Seal($script:A.Mk, $a[0], $a[1], $a[2], $a[3]) }
                $vals.Add($v)
            }
            $out['items'] = $vals
        }
        'auth' {
            # 잠금 끄기: 열려 있어도 다시 승인을 받는다
            $text = Read-KsLockText
            $conf = ConvertFrom-KsLockText $text
            if ($null -eq $conf) { throw (New-KsBwError '잠금을 쓰지 않습니다' 1) }
            Open-KsAgent (Get-KsApprovedKey $conf ([string]$Req['pin']) $noPrompt) $text
            Set-KsRegAllow
        }
        'phone-open' {
            # 폰 승인 잠금 해제: 대기 프로세스가 넘긴 PRF 값으로 이 프로세스 안에서 마스터 키를 연다(마스터 키는 밖으로 나가지 않음)
            $text = Read-KsLockText
            $conf = ConvertFrom-KsLockText $text
            if ($null -eq $conf) { throw (New-KsBwError '잠금을 쓰지 않습니다' 1) }
            $k = Open-KsPhoneKey $Req $conf
            if ($null -ne $script:A.Mk) {
                Clear-KsBytes $k.Mk
                $out['msg'] = "이미 잠금을 해제했습니다$($k.Note)"
            } else {
                Open-KsAgent $k.Mk $text
                Start-KsSweep
                $out['msg'] = "폰 승인으로 키링 잠금을 해제했습니다$($k.Note)"
            }
        }
        'phone-wrap' {
            # 폰 승인 등록(잠금): 방금 받은 승인(auth · enable · settings) 뒤 한 번만 마스터 키를 감싼다
            if ($null -eq $script:A.Mk) { throw (New-KsLocked '키링이 잠겨 폰 승인을 등록하지 못했습니다. 다시 시도하십시오') }
            if ($null -eq $script:A.RegAllow -or [DateTime]::UtcNow -gt $script:A.RegAllow) { throw (New-KsBwError '폰 승인 등록 전 승인이 없거나 시간이 지났습니다. kc.ps1 phone add 로 다시 등록하십시오' 1) }
            $script:A.RegAllow = $null
            $out['box'] = Protect-KsPhoneKey $script:A.Mk $Req
        }
        'enable' {
            if (Read-KsLockText) { throw (New-KsBwError '이미 잠금을 쓰고 있습니다' 1) }
            if ([string]$Req['method'] -cne 'pin' -and $noPrompt) { throw (New-KsLocked) }
            if ([string]$Req['method'] -ceq 'pin') { $e = Get-KsPinError ([string]$Req['pin']); if ($e) { throw (New-KsSetupError $e 'pin') } }
            Remove-Item -LiteralPath (Get-KsFailFile) -Force -ErrorAction SilentlyContinue
            $mk = Get-KsRandom 32
            $conf = New-KsLockConf $mk ([string]$Req['method']) ([string]$Req['pin'])
            $text = Complete-KsLockConf $conf $Req $mk
            Open-KsAgent $mk $text
            # 명령 쪽이 KS_LOCK 을 저장하기 전에는 빈 값도 받아들인다
            $script:A.Text = ''
            $script:A.Next = $text
            $out['conf'] = $text
            $out['key'] = [string]$conf['key']
            Set-KsRegAllow
        }
        'settings' {
            $text = Read-KsLockText
            $conf = ConvertFrom-KsLockText $text
            if ($null -eq $conf) { throw (New-KsBwError '잠금을 쓰지 않습니다' 1) }
            # PIN 을 쓰는 동안 들어온 pin 은 새 PIN 이다. 승인은 지금 방식의 창으로 받는다(cur 는 창 없이 넘기는 지금 PIN)
            $mk = Get-KsApprovedKey $conf ([string]$Req['cur']) $noPrompt
            $old = ''
            $next = $conf
            if ([string]$Req['method'] -cne [string]$conf['method'] -or ([string]$Req['method'] -ceq 'pin' -and $Req['pin'])) {
                if ([string]$Req['method'] -ceq 'pin') { $e = Get-KsPinError ([string]$Req['pin']); if ($e) { throw (New-KsSetupError $e 'pin') } }
                $next = New-KsLockConf $mk ([string]$Req['method']) ([string]$Req['pin'])
                $old = [string]$conf['key']
            }
            $new = Complete-KsLockConf $next $Req $mk
            Open-KsAgent $mk $new
            $script:A.Text = $text
            $script:A.Next = $new
            $out['conf'] = $new
            $out['oldKey'] = $old
            Set-KsRegAllow
        }
        default { throw (New-KsBwError "모르는 요청: $op" 2) }
    }
    return , $out
}

function New-KsAgentError($ErrorRecord) {
    $o = New-KsMap
    $o['ok'] = $false
    $o['error'] = Get-KsInnerMessage $ErrorRecord
    $o['code'] = [long](Get-KsErrorCode $ErrorRecord)
    $f = Get-KsErrorField $ErrorRecord
    if ($f) { $o['field'] = $f }
    if (Test-KsHelloSetupError $ErrorRecord) { $o['hello'] = 'setup' }
    return , $o
}

# 연결 하나를 처리한다. 요청 한 줄은 5초 안에 와야 한다
function Invoke-KsAgentClient($Pipe) {
    try {
        $line = Read-KsPipeLine $Pipe 5000
        if (-not $line) { return }
        try { $res = Invoke-KsAgentRequest (ConvertFrom-KsJson $line) } catch { $res = New-KsAgentError $_ }
        $line = $null
        Write-KsPipeLine $Pipe $res
        # 받는 쪽이 다 읽기 전에 끊으면 응답이 사라진다
        if (Test-KsWindows) { $Pipe.WaitForPipeDrain() }
    } catch { }
}

function New-KsAgentPipe {
    $name = Get-KsAgentPipe
    $async = [IO.Pipes.PipeOptions]::Asynchronous
    if (-not (Test-KsWindows)) { return New-Object IO.Pipes.NamedPipeServerStream $name, ([IO.Pipes.PipeDirection]::InOut), 1, ([IO.Pipes.PipeTransmissionMode]::Byte), $async }
    # 이 사용자만 열 수 있다
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $sec = New-Object IO.Pipes.PipeSecurity
    $sec.SetOwner($me)
    $sec.SetAccessRuleProtection($true, $false)
    $sec.AddAccessRule((New-Object IO.Pipes.PipeAccessRule $me, ([IO.Pipes.PipeAccessRights]::FullControl), ([Security.AccessControl.AccessControlType]::Allow)))
    return New-Object IO.Pipes.NamedPipeServerStream $name, ([IO.Pipes.PipeDirection]::InOut), 1, ([IO.Pipes.PipeTransmissionMode]::Byte), $async, 65536, 65536, $sec
}

# ── 임시 잠금 풀기 승인 ─────────────────────────────────────

# 임시 잠금을 푸는 방법의 순서. 앞의 방법을 쓸 수 있으면 그 결과로 정하고 다음으로 넘어가지 않는다(취소해도).
#   hello: Windows Hello(지문 · 얼굴 · Hello PIN). phone: 폰 승인 창(등록했을 때). confirm: 확인 창
#   확인 창은 같은 사용자 권한의 프로그램이 눌러 넘길 수 있어 약하다. 확인 창 대신 키링 PIN 을 받으려면 여기서 'confirm' 을 'pin' 으로 바꾸고
#   Request-KsHoldRelease 에 그 경우(PIN 창 · PIN 저장 위치)를 더한다. 임시 잠금용 폰 승인 등록(Purpose register) 전 확인에는 폰 승인을 쓰지 않는다
function Get-KsHoldMethods([string]$Purpose) {
    if ($Purpose -ceq 'register') { return @('hello', 'confirm') }
    return @('hello', 'phone', 'confirm')
}

# 임시 잠금 풀기(또는 Purpose register: 임시 잠금용 폰 승인 등록) 본인 확인. 승인하면 $true
function Request-KsHoldRelease([string]$Purpose) {
    if (-not $script:A.Ui) { return $false }
    $reg = $Purpose -ceq 'register'
    foreach ($m in @(Get-KsHoldMethods $Purpose)) {
        if ($m -ceq 'hello') {
            $msg = $(if ($reg) { Get-KsText '이 PC 에 키링 폰 승인을 등록합니다' } else { Get-KsText '임시 잠금을 풀고 키링을 사용합니다' })
            try {
                Import-KsWinRt
                [void][Windows.Security.Credentials.UI.UserConsentVerifierAvailability,Windows.Security.Credentials.UI,ContentType=WindowsRuntime]
                [void][Windows.Security.Credentials.UI.UserConsentVerificationResult,Windows.Security.Credentials.UI,ContentType=WindowsRuntime]
                $can = [string](Wait-KsWinRt ([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability]))
                if ($can -eq 'Available') {
                    return [string](Wait-KsWinRt ([Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync($msg)) ([Windows.Security.Credentials.UI.UserConsentVerificationResult]) -Focus) -eq 'Verified'
                }
            } catch { if ((Get-KsErrorCode $_) -eq 6) { return $false } }
        } elseif ($m -ceq 'phone') {
            if ($null -eq (Get-KsPhoneReg)) { continue }
            # 폰 승인 대기 프로세스가 응답을 확인하고 hold.json 을 지운다
            return [bool](Show-KsPhoneForm 'unlock' '').Ok
        } elseif ($m -ceq 'confirm') {
            $q = $(if ($reg) { Get-KsText '이 PC 에 키링 폰 승인을 등록할까요?' } else { Get-KsText '키링 임시 잠금(사용 차단)을 풀까요?' })
            $owner = New-Object System.Windows.Forms.Form
            $owner.TopMost = $true
            try { $r = [System.Windows.Forms.MessageBox]::Show($owner, $q, (Get-KsText '키링'), 'OKCancel', 'Question', 'Button2') } finally { $owner.Dispose() }
            return $r -eq [System.Windows.Forms.DialogResult]::OK
        }
    }
    return $false
}

if ($script:KsAgentHold) {
    $ok = $false
    try { $ok = [bool](Request-KsHoldRelease $Purpose) } catch { $ok = $false }
    if (-not $ok) { exit 6 }
    if ($Purpose -cne 'register') { Remove-Item -LiteralPath (Get-KsHoldFile) -Force -ErrorAction SilentlyContinue }
    exit 0
}

# ── 알림 영역 아이콘 ────────────────────────────────────────

# 자물쇠 그림(잠김: 고리가 닫힘, 열림: 고리가 옆으로 열림)
function New-KsTrayImage([bool]$Open) {
    $bmp = New-Object System.Drawing.Bitmap 32, 32
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
        $g.SmoothingMode = 'AntiAlias'
        $color = $(if ($Open) { [System.Drawing.Color]::FromArgb(60, 160, 90) } else { [System.Drawing.Color]::FromArgb(230, 160, 40) })
        $pen = New-Object System.Drawing.Pen $color, 4
        $brush = New-Object System.Drawing.SolidBrush $color
        $x = $(if ($Open) { 14 } else { 9 })
        $g.DrawArc($pen, $x, 3, 14, 16, 180, 180)
        $g.DrawLine($pen, $x, 11, $x, 16)
        if (-not $Open) { $g.DrawLine($pen, 23, 11, 23, 16) }
        $g.FillRectangle($brush, 5, 15, 22, 14)
        $pen.Dispose()
        $brush.Dispose()
    } finally { $g.Dispose() }
    $h = $bmp.GetHicon()
    $icon = ([System.Drawing.Icon]::FromHandle($h)).Clone()
    [KsWin]::FreeIcon($h)
    $bmp.Dispose()
    return $icon
}

function Add-KsTrayItem($Menu, [string]$Text, [string]$Act) {
    $m = $Menu.Items.Add($Text)
    $m.Tag = $Act
    # 메뉴는 할 일만 적어 두고, 실행은 요청 처리가 끝난 뒤 본 고리가 한다(처리 중에 겹치지 않게)
    $m.Add_Click({ param($s, $e) $script:A.Act = [string]$s.Tag })
    return $m
}

function Start-KsTray {
    $script:KsIcons = @{ open = (New-KsTrayImage $true); locked = (New-KsTrayImage $false) }
    $menu = New-Object System.Windows.Forms.ContextMenuStrip
    $script:KsTrayHead = New-Object System.Windows.Forms.ToolStripMenuItem
    $script:KsTrayHead.Enabled = $false
    [void]$menu.Items.Add($script:KsTrayHead)
    $script:KsTrayUnlock = Add-KsTrayItem $menu (Get-KsText '잠금 해제...') 'unlock'
    $script:KsTrayLock = Add-KsTrayItem $menu (Get-KsText '지금 잠그기') 'lock'
    [void](Add-KsTrayItem $menu (Get-KsText '설정...') 'setup')
    [void](Add-KsTrayItem $menu (Get-KsText '키링 끝내기') 'quit')
    $icon = New-Object System.Windows.Forms.NotifyIcon
    $icon.ContextMenuStrip = $menu
    $icon.Add_DoubleClick({ if ($null -eq $script:A.Mk) { $script:A.Act = 'unlock' } })
    $script:A.Icon = $icon
    $script:A.Menu = $menu
    # 화면 잠금 · 사용자 전환 · 절전. 이벤트는 대기열에 쌓이고 본 고리가 꺼내 본다
    Register-ObjectEvent -InputObject ([Microsoft.Win32.SystemEvents]) -EventName SessionSwitch -SourceIdentifier KsSession
    Register-ObjectEvent -InputObject ([Microsoft.Win32.SystemEvents]) -EventName PowerModeChanged -SourceIdentifier KsPower
}

function Update-KsTray {
    if (-not $script:A.Icon) { return }
    $open = $null -ne $script:A.Mk
    $key = $(if ($open) { "open $((Get-KsMaxAt).Ticks)" } else { 'locked' })
    if ($script:A.Shown -ceq $key) { return }
    $script:A.Shown = $key
    $text = $(if ($open) { Get-KsText '키링: 열림 (최대 {0}까지)' ((Get-KsMaxAt).ToLocalTime().ToString('MM-dd HH:mm')) } else { Get-KsText '키링: 잠김' })
    $script:KsTrayHead.Text = $text
    $script:KsTrayUnlock.Visible = -not $open
    $script:KsTrayLock.Visible = $open
    $script:A.Icon.Icon = $script:KsIcons[$(if ($open) { 'open' } else { 'locked' })]
    $script:A.Icon.Text = $text
    $script:A.Icon.Visible = $true
}

function Invoke-KsTrayAct {
    $act = $script:A.Act
    $script:A.Act = ''
    switch ($act) {
        'lock' { Lock-KsAgent 'lock' }
        'quit' { $script:A.Quit = $true }
        'unlock' { try { Request-KsUnlock '' $false 0 } catch { if ((Get-KsErrorCode $_) -ne 6) { $script:A.Icon.ShowBalloonTip(5000, (Get-KsText '키링'), (Get-KsText (Get-KsInnerMessage $_)), 'Warning') } } }
        'setup' {
            $env:KS_SETUP_TAB = 'lock'
            try { Start-Process (Get-Process -Id $PID).Path -WindowStyle Hidden -ArgumentList "-NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(Join-Path $PSScriptRoot 'kc.ps1')`" setup" | Out-Null } catch { } finally { $env:KS_SETUP_TAB = $null }
        }
    }
}

function Read-KsSystemEvents {
    foreach ($e in @(Get-Event -SourceIdentifier KsSession -ErrorAction SilentlyContinue)) {
        $why = [string]$e.SourceEventArgs.Reason
        Remove-Event -EventIdentifier $e.EventIdentifier
        if (@('SessionLock', 'SessionLogoff', 'ConsoleDisconnect', 'RemoteDisconnect') -contains $why) { Lock-KsAgent 'screen' }
    }
    foreach ($e in @(Get-Event -SourceIdentifier KsPower -ErrorAction SilentlyContinue)) {
        $why = [string]$e.SourceEventArgs.Mode
        Remove-Event -EventIdentifier $e.EventIdentifier
        if ($why -eq 'Suspend') { Lock-KsAgent 'sleep' }
    }
}

# ── 본 고리 ─────────────────────────────────────────────────

# 이 프로그램이 하나만 떠 있게 agent.lock 을 끝날 때까지 잡고 있는다(명령 쪽의 확인과 잠깐 겹칠 수 있어 몇 번 다시 시도)
[void][IO.Directory]::CreateDirectory((Get-KsBwConfDir))
$held = $null
for ($i = 0; $i -lt 40 -and -not $held; $i++) {
    try { $held = [IO.File]::Open((Get-KsAgentLockFile), 'OpenOrCreate', 'ReadWrite', 'None') } catch { Start-Sleep -Milliseconds 50 }
}
if (-not $held) { exit 0 }
$script:KsMyStamp = Get-KsAgentStamp
$pipe = $null
try {
    if ($script:A.Ui) { try { Start-KsTray } catch { $script:A.Icon = $null } }
    $last = [DateTime]::UtcNow
    while (-not $script:A.Quit) {
        if (-not $pipe) { $pipe = New-KsAgentPipe }
        $ar = $null
        try { $ar = $pipe.BeginWaitForConnection($null, $null) } catch { $pipe.Dispose(); $pipe = $null; Start-Sleep -Milliseconds 50; continue }
        while (-not $script:A.Quit) {
            $ms = $(if ($script:A.Menu -and $script:A.Menu.Visible) { 10 } else { 50 })
            $hit = $ar.AsyncWaitHandle.WaitOne($ms)
            $now = [DateTime]::UtcNow
            # 절전 이벤트를 받지 못한 경우: 고리가 90초 넘게 멈췄으면 절전으로 본다
            if (($now - $last).TotalSeconds -gt 90) { Lock-KsAgent 'sleep' }
            if ($script:A.Ui) { [System.Windows.Forms.Application]::DoEvents() }
            if ($script:A.Icon) { Read-KsSystemEvents }
            Update-KsAgentTime
            if ($script:A.Act) { Invoke-KsTrayAct }
            Update-KsTray
            $last = [DateTime]::UtcNow
            if ($hit) { break }
        }
        if ($script:A.Quit) { break }
        try { $pipe.EndWaitForConnection($ar) } catch { $pipe.Dispose(); $pipe = $null; continue }
        Invoke-KsAgentClient $pipe
        $last = [DateTime]::UtcNow
        try { $pipe.Disconnect() } catch { $pipe.Dispose(); $pipe = $null }
    }
} finally {
    Lock-KsAgent 'quit'
    if ($pipe) { $pipe.Dispose() }
    if ($script:A.Icon) { $script:A.Icon.Visible = $false; $script:A.Icon.Dispose() }
    $held.Dispose()
}
exit 0
