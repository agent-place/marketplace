# agent-keyring 폰 승인 (Windows). 승인 페이지(docs/keyring/) · 중계(ppng.io) · 요청(v2) · 응답 형식은 macOS(mac/src/Phone.swift) · 리눅스(linux/lib/phone.js)와 같다.
# kc.ps1 이 점 소싱한다. 폰 패스키의 PRF 값과 이 PC 의 키 조각이 함께 있어야 풀리는 사본을 keyring/KS_PHONE 에 둔다.
#   KEK = HKDF-SHA256(ikm = s_dev || PRF(패스키, salt), info "agent-keyring/lock-kek-phone-windows"), 사본 = AES-256-GCM(KEK, 비밀 32바이트)
#   s_dev: 자격 증명 관리자 내부 항목 keyring/KS_PHONE_KEY 의 무작위 32바이트(봉인 · 동기화하지 않음)
#   비밀: 잠금(잠금 사용)에서는 마스터 키, 임시 잠금(잠금 사용 안 함)에서는 무작위 키(확인용. 잠금 해제마다 새로 만듦)
#   KS_PHONE(암호 칸, JSON, 비밀 값 없음): { v, lock(잠금용 등록인지), cred(패스키 ID), s1(다음 salt), box(사본, base64), page, at }
# 요청 명령은 링크를 출력하고 바로 끝난다. 응답은 분리 실행한 대기 프로세스(agent.ps1 -PhoneServe)가 받는다.
#   대기 프로세스가 요청(일회용 키)을 만들고 일회용 비밀 키는 그 프로세스 밖으로 나가지 않는다. 결과는 설정 폴더 phone.json 에
#   { id(요청 ID), job, op(reg | unlock), mode(lock | hold), state(waiting | ok | fail), exp, at, url, msg } 로 쓴다. kc.ps1 phone wait 가 기다린다
#   잠금 해제: 대기 프로세스는 받은 PRF 값을 상주 프로그램(agent.ps1)에 넘기고, 마스터 키는 상주 프로그램 안에서만 연다(phone-open)
#   등록(잠금): 상주 프로그램이 방금 받은 승인으로 마스터 키를 감싼다(phone-wrap, 승인 뒤 한 번만)
# 시험용 환경 변수: KS_TEST_RELAY_DIR(중계 대신 그 폴더의 <경로 이름> 파일), KS_PHONE_WAIT(기다리는 초). 둘 다 암호 확인을 건너뛰지 않는다
# PRF 값 · 키 · 마스터 키는 출력 · 로그 · 파일에 평문으로 남기지 않는다

$script:KsPhoneItem = 'KS_PHONE'
$script:KsPhoneKeyItem = 'KS_PHONE_KEY'
$script:KsPhonePage = 'https://agent-place.github.io/marketplace/keyring/'
# 중계 목록. 요청에는 번호만 담는다(승인 페이지 docs/keyring/crypto.js RELAYS 와 같은 순서)
$script:KsPhoneRelays = @('https://ppng.io/')
# 요청의 기기 표시 최대 길이(UTF-8 바이트)
$script:KsPhoneMaxName = 96
$script:KsPhoneMaxResp = 65536
$script:KsPhoneHint = '폰 승인으로 열려면: kc.ps1 unlock -Phone'

function Get-KsPhoneWaitSec {
    $n = 0
    if ([int]::TryParse([string]$env:KS_PHONE_WAIT, [ref]$n) -and $n -gt 0) { return $n }
    return 300
}

function Get-KsNowSec { return [long][DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }

function Get-KsPhoneMinutes([long]$Sec) { return [string][Math]::Max(1, [Math]::Ceiling($Sec / 60)) }

function ConvertTo-KsB64u([byte[]]$B) { return [Convert]::ToBase64String($B).TrimEnd('=').Replace('+', '-').Replace('/', '_') }

# base64url 을 바이트로. 형식이 틀리면 $null
function ConvertFrom-KsB64u($S) {
    if (-not ($S -is [string]) -or $S -cnotmatch '^[A-Za-z0-9_-]*$') { return $null }
    $t = $S.Replace('-', '+').Replace('_', '/')
    switch ($t.Length % 4) { 2 { $t += '==' } 3 { $t += '=' } 1 { return $null } }
    try { return , [Convert]::FromBase64String($t) } catch { return $null }
}

function Join-KsPhoneBytes {
    $list = New-Object Collections.Generic.List[byte]
    foreach ($a in $args) { if ($null -ne $a) { $list.AddRange([byte[]]$a) } }
    return , $list.ToArray()
}

function Clear-KsBytes($B) { if ($B -is [byte[]]) { [Array]::Clear($B, 0, $B.Length) } }

# 승인 페이지 주소: https 이고 # · ? 가 없어야 한다
function Test-KsPhonePage([string]$S) {
    if (-not $S -or -not $S.StartsWith('https://') -or $S.Contains('#') -or $S.Contains('?') -or $S.Length -gt 200) { return $false }
    $u = $null
    return [Uri]::TryCreate($S, [UriKind]::Absolute, [ref]$u) -and [bool]$u.Host
}

# ── 등록(KS_PHONE) · 키 조각(KS_PHONE_KEY) ─────────────────

# 등록 사전. 없거나 형식이 틀리면 $null
function Read-KsPhoneReg {
    $r = $null
    try { $r = Read-KsRaw $script:KsPhoneItem -WithPassword } catch { $r = $null }
    if (-not $r -or -not $r.Password) { return $null }
    $c = $null
    try { $c = ConvertFrom-KsJson ([string]$r.Password) } catch { return $null }
    if (-not ($c -is [Collections.IDictionary]) -or -not ($c['cred'] -is [string]) -or -not ($c['box'] -is [string]) -or
        (ConvertFrom-KsB64u $c['s1']).Length -ne 32 -or -not (Test-KsPhonePage ([string]$c['page']))) { return $null }
    return $c
}

function Write-KsPhoneReg($Reg) {
    $t = ConvertTo-KsJsonText $Reg
    Write-KsRaw $script:KsPhoneItem 'agent-keyring' $t '' 'agent-keyring 내부 항목: 폰 승인 등록 (지우면 폰 승인을 다시 등록)'
    $chk = Read-KsRaw $script:KsPhoneItem -WithPassword
    if (-not $chk -or [string]$chk.Password -cne $t) { throw (New-KsBwError "폰 승인 등록을 저장하지 못했습니다: keyring/$($script:KsPhoneItem)" 1) }
}

# 지금 모드에 맞는 등록(잠금을 쓰면 잠금용, 아니면 임시 잠금용). 없으면 $null
function Get-KsPhoneReg {
    $reg = Read-KsPhoneReg
    if ($null -eq $reg) { return $null }
    if (($reg['lock'] -eq $true) -ne [bool](Test-KsLockOn)) { return $null }
    return $reg
}

# 이 PC 의 키 조각(32바이트). Create 면 없을 때 만든다. 없으면 예외
function Get-KsPhoneShare([switch]$Create) {
    $it = $null
    try { $it = Read-KsRaw $script:KsPhoneKeyItem -WithPassword } catch { $it = $null }
    $hex = $(if ($it) { [string]$it.Password } else { '' })
    if ($hex -cmatch '^[0-9a-f]{64}$') {
        $b = New-Object byte[] 32
        for ($i = 0; $i -lt 32; $i++) { $b[$i] = [Convert]::ToByte($hex.Substring($i * 2, 2), 16) }
        return , $b
    }
    if (-not $Create) { throw (New-KsBwError "이 PC 의 폰 승인 키 조각이 없습니다: keyring/$($script:KsPhoneKeyItem) (kc.ps1 phone remove 뒤 kc.ps1 phone add 로 다시 등록하십시오)" 1) }
    $k = Get-KsRandom 32
    Write-KsRaw $script:KsPhoneKeyItem 'agent-keyring' (-join ($k | ForEach-Object { $_.ToString('x2') })) '' 'agent-keyring 내부 항목: 폰 승인 키 조각 (지우면 폰 승인을 다시 등록)'
    return , $k
}

# 키 조각의 지문(16진 6자). 승인 페이지의 기기 표시에 넣는다
function Get-KsPhoneTag([byte[]]$Share) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $h = $sha.ComputeHash((Join-KsPhoneBytes (Get-KsUtf8Bytes 'agent-keyring/phone-tag') $Share)) } finally { $sha.Dispose() }
    return -join ($h[0..2] | ForEach-Object { $_.ToString('x2') })
}

function Get-KsPhoneKek([byte[]]$Share, [byte[]]$Prf) {
    $ikm = Join-KsPhoneBytes $Share $Prf
    try { return , ([KsLock]::Hkdf($ikm, [byte[]]@(), 'agent-keyring/lock-kek-phone-windows')) } finally { Clear-KsBytes $ikm }
}

# 비밀(32바이트)을 키 조각 · PRF 값으로 감싼 사본(base64)
function Protect-KsPhoneSecret([byte[]]$Secret, [byte[]]$Share, [byte[]]$Prf) {
    $kek = Get-KsPhoneKek $Share $Prf
    try { return [Convert]::ToBase64String([KsLock]::EncryptBytes($kek, (Get-KsUtf8Bytes 'agent-keyring/phone-wrap-windows'), $Secret)) } finally { Clear-KsBytes $kek }
}

# 사본을 푼 비밀. PRF 값 · 키 조각이 틀리면 $null
function Unprotect-KsPhoneSecret([string]$Box, [byte[]]$Share, [byte[]]$Prf) {
    $b = $null
    try { $b = [Convert]::FromBase64String($Box) } catch { return $null }
    $kek = Get-KsPhoneKek $Share $Prf
    try { $s = [KsLock]::DecryptBytes($kek, (Get-KsUtf8Bytes 'agent-keyring/phone-wrap-windows'), $b) } finally { Clear-KsBytes $kek }
    if ($null -eq $s -or $s.Length -ne 32) { return $null }
    return , $s
}

# ── 요청 · 응답 ─────────────────────────────────────────────

# 문자열을 UTF-8 N 바이트 이하로(글자 중간에서 자르지 않음)
function Limit-KsUtf8([string]$S, [int]$N) {
    $e = New-Object Text.UTF8Encoding($false)
    while ($S.Length -and $e.GetByteCount($S) -gt $N) {
        $cut = 1
        if ($S.Length -ge 2 -and [char]::IsLowSurrogate($S[$S.Length - 1])) { $cut = 2 }
        $S = $S.Substring(0, $S.Length - $cut)
    }
    return $S
}

# Windows 이름(예: Windows 11 24H2). 빌드 22000 이상은 11
function Get-KsWindowsName {
    $ver = ''
    try {
        $cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction Stop
        $build = 0
        [void][int]::TryParse([string]$cv.CurrentBuild, [ref]$build)
        $major = $(if ($build -ge 22000) { '11' } elseif ($build) { '10' } else { '' })
        $ver = (@($major, [string]$cv.DisplayVersion) | Where-Object { $_ }) -join ' '
    } catch { $ver = '' }
    if (-not $ver -and [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) { $ver = [string][Environment]::OSVersion.Version }
    return ('Windows ' + $ver).Trim()
}

# 승인 페이지에 보일 기기 표시: <컴퓨터 이름> · Windows <버전> · <키 지문 6자>. 링크의 # 뒤(서버로 가지 않음)에만 담긴다
function Get-KsPhoneDeviceName([string]$Tag) {
    $tail = " · $(Get-KsWindowsName) · $Tag"
    $room = [Math]::Max(1, $script:KsPhoneMaxName - (New-Object Text.UTF8Encoding($false)).GetByteCount($tail))
    return (Limit-KsUtf8 (Get-KsHostName) $room) + $tail
}

# 다음 salt(s2) = SHA-256("agent-keyring/phone-s2" || rid). 링크에 담지 않고 승인 페이지도 같은 값을 계산한다
function Get-KsPhoneS2([byte[]]$Rid) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return , $sha.ComputeHash((Join-KsPhoneBytes (Get-KsUtf8Bytes 'agent-keyring/phone-s2') $Rid)) } finally { $sha.Dispose() }
}

# 요청(v2)을 만든다. [0]=2 [1]=op(1 reg · 2 unlock) [2]=중계 번호 [3..18]=rid [19..22]=exp(u32 BE) [23..87]=epk(65) [88..119]=s1 [120]=n [121..]=기기 표시
#   @{ D(일회용 비밀 키, 이 프로세스에만); Rid; Id; Relay; Exp; Url; Op }
function New-KsPhoneRequest([string]$Page, [string]$Op, [byte[]]$S1, [string]$DeviceName) {
    $d = $null
    $pub = $null
    [KsP256]::NewKey([ref]$d, [ref]$pub)
    $rid = Get-KsRandom 16
    $id = ConvertTo-KsB64u $rid
    $exp = (Get-KsNowSec) + (Get-KsPhoneWaitSec)
    $nm = Get-KsUtf8Bytes (Limit-KsUtf8 $DeviceName $script:KsPhoneMaxName)
    $head = [byte[]]@(2, $(if ($Op -ceq 'reg') { 1 } else { 2 }), 0)
    $e = [byte[]]@((($exp -shr 24) -band 255), (($exp -shr 16) -band 255), (($exp -shr 8) -band 255), ($exp -band 255))
    $b = Join-KsPhoneBytes $head $rid $e $pub $S1 ([byte[]]@($nm.Length)) $nm
    return @{ D = $d; Rid = $rid; Id = $id; Relay = $script:KsPhoneRelays[0] + $id; Exp = [long]$exp; Url = "$Page#$(ConvertTo-KsB64u $b)"; Op = $Op }
}

# 응답 봉투 { v, rid, epk, iv, ct } 를 푼 본문 사전. 이 요청의 것이 아니거나 풀리지 않으면 $null(가짜 응답이면 계속 기다린다)
function Open-KsPhoneResponse([byte[]]$Data, [byte[]]$D, [byte[]]$Rid, [string]$Op) {
    $ridS = ConvertTo-KsB64u $Rid
    $o = $null
    try { $o = ConvertFrom-KsJson ((New-Object Text.UTF8Encoding($false, $true)).GetString($Data)) } catch { return $null }
    if (-not ($o -is [Collections.IDictionary]) -or [string]$o['v'] -cne '1' -or [string]$o['rid'] -cne $ridS) { return $null }
    $epk = ConvertFrom-KsB64u $o['epk']
    $iv = ConvertFrom-KsB64u $o['iv']
    $ct = ConvertFrom-KsB64u $o['ct']
    if ($null -eq $epk -or $epk.Length -ne 65 -or $null -eq $iv -or $iv.Length -ne 12 -or $null -eq $ct -or $ct.Length -le 16) { return $null }
    $ss = [KsP256]::Shared($D, $epk)
    if ($null -eq $ss) { return $null }
    $key = [KsLock]::Hkdf($ss, $Rid, 'agent-keyring/phone-resp/v1')
    Clear-KsBytes $ss
    try { $plain = [KsLock]::GcmOpen($key, $iv, (Get-KsUtf8Bytes "$Op$([char]0)$ridS"), $ct) } finally { Clear-KsBytes $key }
    if ($null -eq $plain) { return $null }
    try {
        $body = ConvertFrom-KsJson ((New-Object Text.UTF8Encoding($false, $true)).GetString($plain))
    } catch { return $null } finally { Clear-KsBytes $plain }
    if (-not ($body -is [Collections.IDictionary]) -or [string]$body['rid'] -cne $ridS -or [string]$body['op'] -cne $Op) { return $null }
    return $body
}

# 중계에서 한 번 받는다. 못 받으면 $null. 시험(KS_TEST_RELAY_DIR)은 그 폴더의 <경로 이름> 파일을 읽고 지운다
function Receive-KsPhoneRelay([string]$Relay, [int]$Sec) {
    $dir = $env:KS_TEST_RELAY_DIR
    if ($dir) {
        $f = Join-Path $dir $Relay.Substring($Relay.LastIndexOf('/') + 1)
        $end = [DateTime]::UtcNow.AddSeconds([Math]::Min($Sec, 2))
        while ([DateTime]::UtcNow -lt $end) {
            if ([IO.File]::Exists($f)) {
                try {
                    $d = [IO.File]::ReadAllBytes($f)
                    if ($d.Length) { Remove-Item -LiteralPath $f -Force; return , $d }
                } catch { }
            }
            Start-Sleep -Milliseconds 100
        }
        return $null
    }
    $d = [KsRelay]::Get($Relay, [Math]::Max(1, $Sec), $script:KsPhoneMaxResp)
    if ($null -eq $d) { return $null }
    return , $d
}

# ── 결과 파일(phone.json) ───────────────────────────────────

function Get-KsPhoneStateFile { return (Join-Path (Get-KsBwConfDir) 'phone.json') }

# 다른 프로세스가 바꿔 넣는 중이면(공유 위반 · 반쯤 복사된 파일) 잠깐 뒤 다시 읽는다
function Read-KsPhoneState {
    $f = Get-KsPhoneStateFile
    for ($i = 0; $i -lt 10; $i++) {
        $s = Read-KsJsonFile $f
        if ($s -is [Collections.IDictionary]) { return $s }
        # 바꿔 넣는 순간 잠깐 없어 보일 수 있어 없을 때도 세 번까지 본다
        if (-not [IO.File]::Exists($f) -and $i -ge 2) { return $null }
        Start-Sleep -Milliseconds 50
    }
    return $null
}

function Write-KsPhoneState($S) { Write-KsReplaceText (Get-KsPhoneStateFile) (ConvertTo-KsJsonText $S) }

# 이 요청이 아직 기다리는 마지막 요청인지. 새 요청이 오거나 취소되면 대기 프로세스는 조용히 끝난다
function Test-KsPhoneCurrent([string]$Id) {
    $s = Read-KsPhoneState
    return [bool]($s -and [string]$s['id'] -ceq $Id -and [string]$s['state'] -ceq 'waiting')
}

# 결과를 쓴다(아직 이 요청을 기다릴 때만)
function Complete-KsPhoneState([string]$Id, [bool]$Ok, [string]$Msg) {
    $s = Read-KsPhoneState
    if (-not $s -or [string]$s['id'] -cne $Id -or [string]$s['state'] -cne 'waiting') { return }
    $s['state'] = $(if ($Ok) { 'ok' } else { 'fail' })
    $s['at'] = Get-KsNowSec
    $s['msg'] = $Msg
    Write-KsPhoneState $s
}

# 기다리는 요청을 취소한다([나중에] · 취소 · phone remove). Only 를 주면 그 요청일 때만. 취소했으면 $true
function Stop-KsPhoneRequest([string]$Only) {
    $s = Read-KsPhoneState
    if (-not $s -or [string]$s['state'] -cne 'waiting' -or ($Only -and [string]$s['id'] -cne $Only)) { return $false }
    $s['state'] = 'fail'
    $s['at'] = Get-KsNowSec
    $s['msg'] = $(if ([string]$s['op'] -ceq 'reg') { '폰 승인을 등록하지 않았습니다' } else { '폰 승인 요청을 취소했습니다' })
    Write-KsPhoneState $s
    return $true
}

# ── 대기 프로세스 ───────────────────────────────────────────

# 숨은 Windows PowerShell 5.1 로 agent.ps1 을 띄운다(Start-KsAgent 와 같은 방법. SSH 세션 밖에 띄움)
function Start-KsPhoneProcess([string]$Extra) {
    $file = Join-Path $PSScriptRoot 'agent.ps1'
    $dir = Get-KsBwConfDir
    [void][IO.Directory]::CreateDirectory($dir)
    if (Test-KsWindows) {
        $exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $line = "-NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$file`" -ConfDir `"$dir`" $Extra"
        $done = $false
        # 시험(KS_TEST_CRED_DIR)은 환경 변수를 넘겨야 하므로 WMI 를 쓰지 않는다(WMI 로 띄운 프로세스는 부른 쪽 환경 변수를 받지 않음)
        if ($env:SSH_CONNECTION -and -not $env:KS_TEST_CRED_DIR) {
            try { $done = (Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = "`"$exe`" $line" } -ErrorAction Stop).ReturnValue -eq 0 } catch { $done = $false }
        }
        if (-not $done) { Start-Process $exe -WindowStyle Hidden -ArgumentList $line | Out-Null }
    } else {
        $log = Join-Path $dir 'phone-test'
        Start-Process (Get-Process -Id $PID).Path -ArgumentList (@('-NoProfile', '-File', $file, '-ConfDir', $dir) + @($Extra -split ' ' | Where-Object { $_ })) -RedirectStandardOutput "$log.out" -RedirectStandardError "$log.err" | Out-Null
    }
}

# 폰 요청을 시작한다: 대기 프로세스를 띄우고 그 프로세스가 링크를 쓸 때까지 기다린다. Op: reg | unlock. @{ Id; Url; Exp; Mode }
function Start-KsPhoneRequest([string]$Op, [string]$Page) {
    $job = -join ((Get-KsRandom 8) | ForEach-Object { $_.ToString('x2') })
    $extra = "-PhoneServe $job -PhoneOp $Op"
    if ($Page) { $extra += " -PhonePage $Page" }
    Start-KsPhoneProcess $extra
    $end = [DateTime]::UtcNow.AddSeconds(45)
    while ([DateTime]::UtcNow -lt $end) {
        $s = Read-KsPhoneState
        if ($s -and [string]$s['job'] -ceq $job) {
            if ([string]$s['state'] -ceq 'waiting' -and $s['url']) { return @{ Id = [string]$s['id']; Url = [string]$s['url']; Exp = [long]$s['exp']; Mode = [string]$s['mode'] } }
            throw (New-KsBwError ([string]$s['msg']) 1)
        }
        Start-Sleep -Milliseconds 150
    }
    throw (New-KsBwError '폰 승인 요청을 시작하지 못했습니다(대기 프로세스가 응답하지 않음)' 1)
}

# (대기 프로세스, agent.ps1 -PhoneServe) 요청을 만들어 phone.json 에 링크를 쓰고, 응답을 받아 처리한다
function Invoke-KsPhoneServe([string]$Job, [string]$Op, [string]$Page) {
    $mode = $(if (Test-KsLockOn) { 'lock' } else { 'hold' })
    $fail = {
        param([string]$Msg)
        $st = New-KsMap
        $st['id'] = ''; $st['job'] = $Job; $st['op'] = $Op; $st['mode'] = $mode; $st['state'] = 'fail'; $st['exp'] = 0L; $st['at'] = Get-KsNowSec; $st['msg'] = $Msg
        Write-KsPhoneState $st
    }
    $reg = $null
    try {
        if ($Op -ceq 'reg') {
            if (-not $Page) { $Page = $script:KsPhonePage }
            if (-not (Test-KsPhonePage $Page)) { & $fail '승인 페이지 주소는 https:// 로 시작하고 # · ? 가 없어야 합니다'; return }
            $share = Get-KsPhoneShare -Create
            $s1 = Get-KsRandom 32
        } elseif ($Op -ceq 'unlock') {
            $reg = Get-KsPhoneReg
            if ($null -eq $reg) { & $fail '폰 승인이 등록돼 있지 않습니다. 이 PC 에서 kc.ps1 phone add 로 등록하십시오.'; return }
            $share = Get-KsPhoneShare
            $s1 = ConvertFrom-KsB64u $reg['s1']
            $Page = [string]$reg['page']
        } else { & $fail "모르는 폰 요청: $Op"; return }
        $r = New-KsPhoneRequest $Page $Op $s1 (Get-KsPhoneDeviceName (Get-KsPhoneTag $share))
    } catch { & $fail (Get-KsInnerMessage $_); return }
    $st = New-KsMap
    $st['id'] = $r.Id; $st['job'] = $Job; $st['op'] = $Op; $st['mode'] = $mode; $st['state'] = 'waiting'; $st['exp'] = $r.Exp; $st['at'] = Get-KsNowSec; $st['url'] = $r.Url
    Write-KsPhoneState $st
    $body = $null
    try {
        while ($null -eq $body -and (Get-KsNowSec) -lt $r.Exp) {
            if (-not (Test-KsPhoneCurrent $r.Id)) { return }
            $left = [int]($r.Exp - (Get-KsNowSec))
            $d = Receive-KsPhoneRelay $r.Relay ([Math]::Min(30, [Math]::Max(1, $left)))
            if ($null -ne $d) { $body = Open-KsPhoneResponse $d $r.D $r.Rid $Op } else { Start-Sleep -Milliseconds 200 }
        }
    } finally { Clear-KsBytes $r.D }
    if ($null -eq $body) { Clear-KsBytes $share; Complete-KsPhoneState $r.Id $false '폰 응답을 시간 안에 받지 못했습니다'; return }
    # 기다리는 사이 취소했거나 새 요청이 왔으면 응답을 적용하지 않는다
    if (-not (Test-KsPhoneCurrent $r.Id)) { return }
    try {
        if ($Op -ceq 'reg') { $res = Complete-KsPhoneReg $body $share $s1 $Page $mode $r.Id }
        else { $res = Complete-KsPhoneUnlock $body $reg $share $mode (ConvertTo-KsB64u (Get-KsPhoneS2 $r.Rid)) }
    } catch { $res = @{ Ok = $false; Msg = (Get-KsInnerMessage $_) } }
    finally { Clear-KsBytes $share }
    Complete-KsPhoneState $r.Id $res.Ok $res.Msg
}

# 등록 응답 { cred, p1 } 을 저장한다. 잠금이면 상주 프로그램이 마스터 키를 감싼다. @{ Ok; Msg }
function Complete-KsPhoneReg($B, [byte[]]$Share, [byte[]]$S1, [string]$Page, [string]$Mode, [string]$Id) {
    $cred = $B['cred']
    $p1 = ConvertFrom-KsB64u $B['p1']
    if (-not ($cred -is [string]) -or -not $cred -or $cred.Length -gt 1400 -or $null -eq (ConvertFrom-KsB64u $cred) -or $null -eq $p1 -or $p1.Length -ne 32) {
        return @{ Ok = $false; Msg = '폰 등록 응답 형식 오류' }
    }
    try {
        if ((Test-KsLockOn) -ne ($Mode -ceq 'lock')) { return @{ Ok = $false; Msg = '폰 승인을 저장하지 못했습니다: 그 사이 잠금 설정이 바뀌었습니다' } }
        if ($Mode -ceq 'lock') {
            $req = New-KsMap
            $req['op'] = 'phone-wrap'
            $req['p1'] = ConvertTo-KsB64u $p1
            $res = Send-KsAgent $req
            $req['p1'] = $null
            if ($null -eq $res) { return @{ Ok = $false; Msg = '폰 승인을 저장하지 못했습니다: 잠금 상주 프로그램이 실행되고 있지 않습니다' } }
            if ($res['ok'] -ne $true) { return @{ Ok = $false; Msg = "폰 승인을 저장하지 못했습니다: $([string]$res['error'])" } }
            $box = [string]$res['box']
        } else {
            $secret = Get-KsRandom 32
            try { $box = Protect-KsPhoneSecret $secret $Share $p1 } finally { Clear-KsBytes $secret }
        }
        # 저장 직전에 [나중에] · phone remove 로 취소됐으면 저장하지 않는다
        if (-not (Test-KsPhoneCurrent $Id)) { return @{ Ok = $false; Msg = '폰 승인 요청이 취소됐습니다' } }
        $reg = New-KsMap
        $reg['v'] = 1L
        $reg['lock'] = ($Mode -ceq 'lock')
        $reg['cred'] = $cred
        $reg['s1'] = ConvertTo-KsB64u $S1
        $reg['box'] = $box
        $reg['page'] = $Page
        $reg['at'] = Get-KsNowIso
        Write-KsPhoneReg $reg
        return @{ Ok = $true; Msg = "폰 승인을 등록했습니다 (패스키 $($cred.Substring(0, [Math]::Min(8, $cred.Length)))$(if ($Mode -cne 'lock') { ', 임시 잠금용' }))" }
    } finally { Clear-KsBytes $p1 }
}

# 해제 응답 { cred, p1, p2 } 를 처리한다. 잠금이면 상주 프로그램이 열고, 임시 잠금이면 확인한 뒤 hold.json 을 지운다. 둘 다 salt 를 바꾼다. @{ Ok; Msg }
function Complete-KsPhoneUnlock($B, $Reg, [byte[]]$Share, [string]$Mode, [string]$S2) {
    $p1 = ConvertFrom-KsB64u $B['p1']
    $p2 = ConvertFrom-KsB64u $B['p2']
    try {
        if ([string]$B['cred'] -cne [string]$Reg['cred'] -or $null -eq $p1 -or $p1.Length -ne 32 -or $null -eq $p2 -or $p2.Length -ne 32) { return @{ Ok = $false; Msg = '폰 승인 응답 형식 오류' } }
        if ($Mode -ceq 'lock') {
            Start-KsAgent
            $req = New-KsMap
            $req['op'] = 'phone-open'
            $req['cred'] = [string]$Reg['cred']
            $req['s1'] = [string]$Reg['s1']
            $req['s2'] = $S2
            $req['p1'] = ConvertTo-KsB64u $p1
            $req['p2'] = ConvertTo-KsB64u $p2
            $res = Send-KsAgent $req
            $req['p1'] = $null; $req['p2'] = $null
            if ($null -eq $res) { return @{ Ok = $false; Msg = '잠금 상주 프로그램이 실행되고 있지 않습니다' } }
            if ($res['ok'] -ne $true) { return @{ Ok = $false; Msg = [string]$res['error'] } }
            return @{ Ok = $true; Msg = [string]$res['msg'] }
        }
        $cur = Get-KsPhoneReg
        if ($null -eq $cur -or [string]$cur['cred'] -cne [string]$Reg['cred'] -or [string]$cur['s1'] -cne [string]$Reg['s1']) { return @{ Ok = $false; Msg = '폰 승인 등록이 그 사이 바뀌었습니다' } }
        $secret = Unprotect-KsPhoneSecret ([string]$cur['box']) $Share $p1
        if ($null -eq $secret) { return @{ Ok = $false; Msg = '폰 승인 값을 확인하지 못했습니다' } }
        Clear-KsBytes $secret
        # salt 교체: 새 무작위 비밀을 다음 salt 의 PRF 값(p2)으로 감싼다. 지난 PRF 값은 이후 쓸 수 없다
        $note = ''
        $next = Get-KsRandom 32
        try {
            $cur['s1'] = $S2
            $cur['box'] = Protect-KsPhoneSecret $next $Share $p2
            Write-KsPhoneReg $cur
        } catch { $note = ' (salt 교체를 저장하지 못함, 다음에 다시 교체)' } finally { Clear-KsBytes $next }
        $had = [IO.File]::Exists((Get-KsHoldFile))
        Remove-Item -LiteralPath (Get-KsHoldFile) -Force -ErrorAction SilentlyContinue
        if ([IO.File]::Exists((Get-KsHoldFile))) { return @{ Ok = $false; Msg = "임시 잠금 표시 파일을 지우지 못했습니다: $(Get-KsHoldFile)" } }
        return @{ Ok = $true; Msg = "$(if ($had) { '폰 승인으로 임시 잠금을 풀었습니다' } else { '폰 승인으로 확인했습니다 (임시 잠금은 이미 풀려 있음)' })$note" }
    } finally { Clear-KsBytes $p1; Clear-KsBytes $p2 }
}

# (상주 프로그램) phone-open: 폰 PRF 값으로 마스터 키를 열고 설정 변조 방지 값을 확인한 뒤 salt 를 바꾼다. 마스터 키(바이트). 틀리면 예외
function Open-KsPhoneKey($Req, $Conf) {
    $reg = Get-KsPhoneReg
    if ($null -eq $reg -or [string]$reg['cred'] -cne [string]$Req['cred'] -or [string]$reg['s1'] -cne [string]$Req['s1']) {
        throw (New-KsBwError '폰 승인 등록이 그 사이 바뀌어 열지 않았습니다' 6)
    }
    $p1 = ConvertFrom-KsB64u $Req['p1']
    $p2 = ConvertFrom-KsB64u $Req['p2']
    $s2 = ConvertFrom-KsB64u $Req['s2']
    $share = $null
    try {
        if ($null -eq $p1 -or $p1.Length -ne 32 -or $null -eq $p2 -or $p2.Length -ne 32 -or $null -eq $s2 -or $s2.Length -ne 32) { throw (New-KsBwError '폰 승인 응답 형식 오류' 1) }
        $share = Get-KsPhoneShare
        $mk = Unprotect-KsPhoneSecret ([string]$reg['box']) $share $p1
        if ($null -eq $mk) { throw (New-KsBwError '폰 승인 값으로 마스터 키를 열지 못했습니다' 6) }
        $mac = [Convert]::ToBase64String((Get-KsHmac $mk (Get-KsUtf8Bytes (Get-KsLockMacText $Conf))))
        if ($mac -cne [string]$Conf['mac']) { Clear-KsBytes $mk; throw (New-KsBwError '잠금 설정이 변조됐습니다. 잠금을 풀지 않았습니다' 1) }
        $note = ''
        try {
            $reg['s1'] = [string]$Req['s2']
            $reg['box'] = Protect-KsPhoneSecret $mk $share $p2
            Write-KsPhoneReg $reg
        } catch { $note = ' (salt 교체를 저장하지 못함, 다음에 다시 교체)' }
        return @{ Mk = $mk; Note = $note }
    } finally { Clear-KsBytes $p1; Clear-KsBytes $p2; Clear-KsBytes $share }
}

# (상주 프로그램) phone-wrap: 마스터 키를 키 조각 · 등록 PRF 값으로 감싼 사본(base64)
function Protect-KsPhoneKey([byte[]]$Mk, $Req) {
    $p1 = ConvertFrom-KsB64u $Req['p1']
    if ($null -eq $p1 -or $p1.Length -ne 32) { throw (New-KsBwError '폰 등록 응답 형식 오류' 1) }
    $share = Get-KsPhoneShare
    try { return Protect-KsPhoneSecret $Mk $share $p1 } finally { Clear-KsBytes $p1; Clear-KsBytes $share }
}

# ── 기다리기 · 상태 · 삭제 ──────────────────────────────────

# phone wait [초]: 마지막 요청의 결과를 기다린다. @{ Code(0 성공 · 6 거부 · 시간 초과 · 1 기다리는 요청 없음); Msg }. 기본은 기다리는 시간 + 10초
function Wait-KsPhoneResult([int]$Limit = -1, [string]$Id) {
    if ($Limit -lt 0) { $Limit = (Get-KsPhoneWaitSec) + 10 }
    $end = [DateTime]::UtcNow.AddSeconds($Limit)
    while ($true) {
        $s = Read-KsPhoneState
        if (-not $s -or ($Id -and [string]$s['id'] -cne $Id)) { return @{ Code = 1; Msg = '기다리는 폰 요청이 없습니다' } }
        $state = [string]$s['state']
        if ($state -ceq 'ok') { return @{ Code = 0; Msg = [string]$s['msg'] } }
        if ($state -ceq 'fail') { return @{ Code = 6; Msg = $(if ($s['msg']) { [string]$s['msg'] } else { '폰 승인 실패' }) } }
        if ((Get-KsNowSec) -gt [long]$s['exp'] + 15) { return @{ Code = 6; Msg = '폰 응답을 시간 안에 받지 못했습니다' } }
        if ([DateTime]::UtcNow -ge $end) { return @{ Code = 6; Msg = '아직 폰 응답을 기다리는 중입니다' } }
        Start-Sleep -Milliseconds 300
    }
}

# 폰 승인 등록(KS_PHONE · KS_PHONE_KEY)을 지운다. 기다리는 요청도 취소한다(늦은 응답이 등록을 되살리거나 키링을 열지 않게). 지웠으면 $true
function Remove-KsPhoneReg {
    [void](Stop-KsPhoneRequest)
    $had = $false
    foreach ($n in @($script:KsPhoneItem, $script:KsPhoneKeyItem)) {
        if (Read-KsRaw $n) { [void](Remove-KsLocal $n); $had = $true }
    }
    return $had
}

# 패스키 ID 앞 8자(비밀 값 아님)
function Get-KsPhoneCredShort($Reg) { $c = [string]$Reg['cred']; return $c.Substring(0, [Math]::Min(8, $c.Length)) }

# 상태 줄. 잠금을 쓰거나 임시 잠금이 걸렸거나 등록돼 있을 때만
function Get-KsPhoneStatusLines {
    $reg = Get-KsPhoneReg
    $on = Test-KsLockOn
    if ($reg) { "폰 승인: 등록됨 (패스키 $(Get-KsPhoneCredShort $reg)$(if (-not $on) { ', 임시 잠금용' }), kc.ps1 unlock -Phone)" }
    elseif ($on -or (Test-KsHold)) { '폰 승인: 등록 안 됨 (kc.ps1 phone add)' }
    $s = Read-KsPhoneState
    if ($s -and [string]$s['state'] -ceq 'waiting' -and (Get-KsNowSec) -le [long]$s['exp']) {
        "폰 승인: $(if ([string]$s['op'] -ceq 'reg') { '등록' } else { '해제' }) 응답 기다리는 중 ($(Get-KsPhoneMinutes ([long]$s['exp'] - (Get-KsNowSec)))분 남음, kc.ps1 phone wait)"
    }
}

# 잠김(종료 코드 6)으로 끝나는 오류에 붙일 안내 한 줄. 지금 폰 승인으로 열 수 있을 때만(잠겨 있거나 임시 잠금이 걸렸고 등록돼 있음). 없으면 ''
function Get-KsPhoneHint {
    try {
        if (-not (Test-KsLockOn) -and -not (Test-KsHold)) { return '' }
        if (Get-KsPhoneReg) { return $script:KsPhoneHint }
    } catch { }
    return ''
}

# ── 명령 ────────────────────────────────────────────────────

# 해제 요청을 시작하고 링크를 출력한다. 등록하지 않았으면 종료 코드 3
function Write-KsPhoneLink {
    if ($null -eq (Get-KsPhoneReg)) {
        throw (New-KsBwError '폰 승인이 등록돼 있지 않습니다. 이 PC 앞에서 kc.ps1 phone add 로 등록하십시오.' 1)
    }
    $r = Start-KsPhoneRequest 'unlock' ''
    "폰 승인 링크($(Get-KsPhoneMinutes ($r.Exp - (Get-KsNowSec)))분 안에 폰에서 열고 지문으로 승인):"
    $r.Url
    '링크를 사용자에게 먼저 전달하십시오. 결과 확인: kc.ps1 phone wait (백그라운드로 실행)'
}

# kc.ps1 unlock -Phone: 잠금 · 임시 잠금을 폰 승인으로 푸는 링크를 내고 바로 끝난다
function Invoke-KsPhoneUnlock {
    if (Test-KsLockOn) {
        if ((Get-KsLockState) -eq 'open') { return '이미 잠금을 해제했습니다' }
    } elseif (-not (Test-KsHold)) { return '잠금을 쓰지 않습니다' }
    Write-KsPhoneLink
}

# kc.ps1 phone add [-Replace] [-Page URL]: 이 PC 앞에서 승인(잠금: Windows Hello · 키링 PIN, 임시 잠금용: Windows Hello 또는 확인 창)을 받은 뒤 등록 창(QR · 링크).
#   등록 0, [나중에] · 거부 · 시간 초과 · 승인 취소 6, 이미 등록됨 3, SSH · 창을 띄울 수 없음 1, 주소 형식 오류 2
function Invoke-KsPhoneAdd([bool]$Replace, [string]$Page) {
    if ($Page -and -not (Test-KsPhonePage $Page)) { return @{ Lines = @('승인 페이지 주소는 https:// 로 시작하고 # · ? 가 없어야 합니다'); Code = 2 } }
    $reg = Get-KsPhoneReg
    if ($reg -and -not $Replace) {
        return @{ Lines = @("폰 승인이 이미 등록돼 있습니다 (패스키 $(Get-KsPhoneCredShort $reg)). 다시 등록하면 예전 등록은 지워집니다(새 등록을 끝내지 않으면 예전 등록 그대로).", '다시 등록하려면: kc.ps1 phone add -Replace'); Code = 3 }
    }
    if (-not (Test-KsCanPrompt) -or -not (Test-KsWindows)) {
        return @{ Lines = @('SSH 접속 등 승인 창을 띄울 수 없는 곳에서는 등록할 수 없습니다. 이 PC 앞에서 kc.ps1 phone add 를 실행하십시오.'); Code = 1 }
    }
    try {
        if (Test-KsLockOn) {
            Start-KsAgent
            $req = New-KsAgentRequest 'auth'
            $req['phoneReg'] = $true
            Assert-KsAgentOk (Send-KsAgent $req)
        } else {
            $exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
            $p = Start-Process $exe -WindowStyle Hidden -Wait -PassThru -ArgumentList "-NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(Join-Path $PSScriptRoot 'agent.ps1')`" -ConfDir `"$(Get-KsBwConfDir)`" -HoldRelease -Purpose register"
            if ($p.ExitCode -ne 0) { return @{ Lines = @('승인을 받지 못해 등록하지 않았습니다'); Code = 6 } }
        }
    } catch { return @{ Lines = @(Get-KsInnerMessage $_); Code = (Get-KsErrorCode $_) } }
    $r = Show-KsPhoneForm 'reg' $Page
    return @{ Lines = @($r.Msg); Code = $(if ($r.Ok) { 0 } else { 6 }) }
}

# ── 창(Windows Forms): 등록 · 해제 대기 ─────────────────────

# 링크 QR 그림(모듈 Scale 점, 둘레 4모듈 여백). 만들 수 없으면 $null
function New-KsQrImage([string]$Text, [int]$Scale = 4) {
    $m = [KsQr]::Encode($Text)
    if ($null -eq $m) { return $null }
    $n = $m.GetLength(0)
    $size = ($n + 8) * $Scale
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
        $g.Clear([System.Drawing.Color]::White)
        for ($y = 0; $y -lt $n; $y++) {
            for ($x = 0; $x -lt $n; $x++) {
                if ($m[$y, $x]) { $g.FillRectangle([System.Drawing.Brushes]::Black, ($x + 4) * $Scale, ($y + 4) * $Scale, $Scale, $Scale) }
            }
        }
    } finally { $g.Dispose() }
    return $bmp
}

# 폰 승인 창. Op: reg(등록) | unlock(해제 · 임시 잠금 풀기). 대기 프로세스를 띄워 링크 · QR · 남은 시간을 보이고 결과를 기다린다.
#   [나중에](등록) · [취소] · Esc 는 요청을 취소한다. @{ Ok; Msg }
function Show-KsPhoneForm([string]$Op, [string]$Page) {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    try { $r = Start-KsPhoneRequest $Op $Page } catch { return @{ Ok = $false; Msg = (Get-KsInnerMessage $_) } }
    $form = New-Object System.Windows.Forms.Form
    $form.Text = $(if ($Op -ceq 'reg') { Get-KsText '키링 폰 승인 등록' } else { Get-KsText '키링 폰 승인' })
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true
    $w = 420
    $l = New-Object System.Windows.Forms.Label
    $l.Text = $(if ($Op -ceq 'reg') { Get-KsText '폰 카메라로 QR 을 찍거나 [링크 복사]로 링크를 폰에 보내 여십시오. 패스키를 고르거나 만든 뒤 지문으로 승인하면 등록됩니다.' }
        else { Get-KsText '폰 카메라로 QR 을 찍거나 [링크 복사]로 링크를 폰에 보내 여십시오. 지문으로 승인하면 풀립니다. 직접 요청하지 않았으면 취소하십시오.' })
    $l.SetBounds(12, 10, $w - 24, 48)
    $form.Controls.Add($l)
    $y = 62
    $img = $null
    try { $img = New-KsQrImage $r.Url 4 } catch { $img = $null }
    if ($img) {
        $pic = New-Object System.Windows.Forms.PictureBox
        $pic.Image = $img
        $pic.SizeMode = 'AutoSize'
        $pic.Left = [int](($w - $img.Width) / 2)
        $pic.Top = $y
        $form.Controls.Add($pic)
        $y += $img.Height + 8
    }
    $link = New-Object System.Windows.Forms.TextBox
    $link.ReadOnly = $true
    $link.Text = $r.Url
    $link.SetBounds(12, $y, $w - 24, 22)
    $form.Controls.Add($link)
    $y += 30
    $left = New-Object System.Windows.Forms.Label
    $left.SetBounds(12, $y, $w - 24, 20)
    $form.Controls.Add($left)
    $y += 22
    $note = New-Object System.Windows.Forms.Label
    $note.SetBounds(12, $y, $w - 24, 36)
    $form.Controls.Add($note)
    $y += 40
    $copy = New-Object System.Windows.Forms.Button
    $copy.Text = Get-KsText '링크 복사'
    $copy.SetBounds(12, $y, 110, 30)
    $form.Controls.Add($copy)
    $stop = New-Object System.Windows.Forms.Button
    $stop.Text = $(if ($Op -ceq 'reg') { Get-KsText '나중에' } else { Get-KsText '취소' })
    $stop.SetBounds($w - 102, $y, 90, 30)
    $stop.DialogResult = 'Cancel'
    $form.Controls.Add($stop)
    $form.CancelButton = $stop
    $form.ClientSize = New-Object System.Drawing.Size($w, ($y + 42))
    $ui = @{ Form = $form; Id = $r.Id; Exp = $r.Exp; Left = $left; Note = $note; Stop = $stop; Result = $null; Link = $r.Url }
    $copy.Tag = $ui
    $copy.Add_Click({ param($s, $e) try { [System.Windows.Forms.Clipboard]::SetText($s.Tag.Link); $s.Tag.Note.Text = Get-KsText '링크를 복사했습니다' } catch { $s.Tag.Note.Text = Get-KsText '링크를 복사하지 못했습니다. 칸에서 직접 복사하십시오' } })
    $timer = New-Object System.Windows.Forms.Timer
    $timer.Interval = 500
    $timer.Tag = $ui
    $timer.Add_Tick({
        param($s, $e)
        $u = $s.Tag
        if ($u.Result) { return }
        $sec = [Math]::Max(0, $u.Exp - (Get-KsNowSec))
        $u.Left.Text = Get-KsText '남은 시간 {0}' ('{0}:{1:00}' -f [Math]::Floor($sec / 60), ($sec % 60))
        $st = Read-KsPhoneState
        if (-not $st -or [string]$st['id'] -cne $u.Id) { $u.Result = @{ Ok = $false; Msg = '폰 승인 요청이 다른 요청으로 바뀌었습니다' } }
        elseif ([string]$st['state'] -ceq 'ok') { $u.Result = @{ Ok = $true; Msg = [string]$st['msg'] } }
        elseif ([string]$st['state'] -ceq 'fail') { $u.Result = @{ Ok = $false; Msg = [string]$st['msg'] } }
        elseif ((Get-KsNowSec) -gt $u.Exp + 15) { $u.Result = @{ Ok = $false; Msg = '폰 응답을 시간 안에 받지 못했습니다' } }
        if ($u.Result) {
            $u.Note.Text = Get-KsText $u.Result.Msg
            $u.Note.ForeColor = $(if ($u.Result.Ok) { [System.Drawing.Color]::SeaGreen } else { [System.Drawing.Color]::Firebrick })
            $u.Stop.Text = Get-KsText '확인'
            $u.Form.AcceptButton = $u.Stop
            # 성공하면 잠깐 보인 뒤 닫는다
            if ($u.Result.Ok) { $c = New-Object System.Windows.Forms.Timer; $c.Interval = 1500; $c.Tag = $u.Form; $c.Add_Tick({ param($a, $b) $a.Stop(); $a.Tag.Close() }); $c.Start() }
        }
    })
    $form.Add_Shown({ param($s, $e) $s.Activate() })
    $timer.Start()
    try { [void]$form.ShowDialog() } finally { $timer.Stop(); $timer.Dispose(); if ($img) { $img.Dispose() }; $form.Dispose() }
    if ($ui.Result) { return $ui.Result }
    # 결과 전에 닫았으면 요청을 취소한다. 그 사이 결과가 났으면 그 결과
    if (Stop-KsPhoneRequest $r.Id) {
        return @{ Ok = $false; Msg = $(if ($Op -ceq 'reg') { '폰 승인을 등록하지 않았습니다 (나중에 등록: kc.ps1 phone add)' } else { '폰 승인 요청을 취소했습니다' }) }
    }
    $w2 = Wait-KsPhoneResult 0 $r.Id
    return @{ Ok = ($w2.Code -eq 0); Msg = $w2.Msg }
}
