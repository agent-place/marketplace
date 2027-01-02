# agent-keyring Windows 폰 승인 시험. Windows PowerShell 5.1 에서 실행한다(kc.ps1 도 5.1 로 띄움).
#   powershell -NoProfile -ExecutionPolicy Bypass -File tests\agent-keyring\windows-phone.tests.ps1 [-Live] [-SkipLock]
# 이 PC 의 실제 키링 · 잠금 설정은 건드리지 않는다: 설정 폴더(KS_CONF_DIR) · 자격 증명(KS_TEST_CRED_DIR) · 중계(KS_TEST_RELAY_DIR)를 임시 폴더로 격리한다.
# 폰은 phone-sim.js 가 흉내 낸다(승인 페이지와 같은 docs/keyring/crypto.js 로 응답을 봉인, PRF 는 HMAC 흉내).
#   -Live: 중계 폴더 대신 실제 중계(ppng.io)로 해제 한 번(암호문만 지나감)
#   -SkipLock: 잠금(상주 프로그램 · 키링 PIN) 시험을 건너뜀
param([switch]$Live, [switch]$SkipLock)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$win = Join-Path $root 'plugins\agent-keyring\skills\agent-keyring\scripts\windows'
$kc = Join-Path $win 'kc.ps1'
$sim = Join-Path $PSScriptRoot 'phone-sim.js'
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$tmp = Join-Path ([IO.Path]::GetTempPath()) "ks-phone-test-$PID"
$env:KS_CONF_DIR = Join-Path $tmp 'conf'
$env:KS_TEST_CRED_DIR = Join-Path $tmp 'cred'
$env:KS_TEST_RELAY_DIR = Join-Path $tmp 'relay'
$env:KS_PHONE_WAIT = '60'
$env:KS_NOTICE = '0'
Remove-Item Env:KS_NO_PROMPT -ErrorAction SilentlyContinue
foreach ($d in @($env:KS_CONF_DIR, $env:KS_TEST_CRED_DIR, $env:KS_TEST_RELAY_DIR)) { [void](New-Item -ItemType Directory -Force $d) }
$secret = '11' * 32
$wrong = '22' * 32
$script:fail = 0
$script:pass = 0

function Check([string]$Name, [bool]$Ok, [string]$Detail = '') {
    if ($Ok) { $script:pass++; Write-Host "ok   $Name" } else { $script:fail++; Write-Host "FAIL $Name $Detail" -ForegroundColor Red }
}

# 자식 PowerShell 5.1 로 실행해 @{ Out; Err; Code } 를 받는다
function Invoke-Ps([string[]]$ArgList, [string]$In) {
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = $ps
    $psi.Arguments = (@('-NoProfile', '-ExecutionPolicy', 'Bypass') + $ArgList | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.RedirectStandardInput = $true
    $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
    $p = [Diagnostics.Process]::Start($psi)
    if ($In) { $p.StandardInput.Write($In) }
    $p.StandardInput.Close()
    $o = $p.StandardOutput.ReadToEndAsync()
    $e = $p.StandardError.ReadToEndAsync()
    $p.WaitForExit()
    return @{ Out = $o.Result.Trim(); Err = $e.Result.Trim(); Code = $p.ExitCode }
}

function Invoke-Kc { return Invoke-Ps (@('-File', $kc) + $args) }
# kc.ps1 을 점 소싱한 뒤 명령 글을 실행한다
function Invoke-Dot([string]$Code) { return Invoke-Ps @('-Command', "[Console]::OutputEncoding = [Text.Encoding]::UTF8; . '$kc'; $Code") }

function Send-Phone([string]$Url, [string]$Key, [string]$Cred = '') {
    $a = @($sim, $Url, $env:KS_TEST_RELAY_DIR, $Key)
    if ($Cred) { $a += $Cred }
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { $r = & node @a 2>&1 } finally { $ErrorActionPreference = $old }
    return "$r"
}

function Get-Info([string]$Url) { return (& node $sim $Url $env:KS_TEST_RELAY_DIR $secret --print) | ConvertFrom-Json }

function Get-Reg { $f = Join-Path $env:KS_TEST_CRED_DIR 'KS_PHONE.json'; if (Test-Path $f) { return ([IO.File]::ReadAllText($f) | ConvertFrom-Json).Password | ConvertFrom-Json }; return $null }

function Get-Link($R) { return @($R.Out -split "`r?`n" | Where-Object { $_ -like 'https://*#*' })[0] }

try {
    # ── 명령 도움말 · 사용법 ──
    $r = Invoke-Kc 'phone'
    Check 'phone 사용법 종료 코드 2' ($r.Code -eq 2) "$($r.Code)"
    Check 'phone 사용법 문구' ($r.Out -like '*phone add `[-Replace`]*phone remove*phone wait*') $r.Out
    $r = Invoke-Kc 'phone' 'bogus'
    Check 'phone 모르는 하위 명령 2' ($r.Code -eq 2)
    $r = Invoke-Kc 'unlock' 'extra'
    Check 'unlock 인자 오류 2' ($r.Code -eq 2) "$($r.Code) $($r.Err)"
    $r = Invoke-Kc 'phone' 'add' '-Page' 'http://x/'
    Check 'phone add 주소 형식 오류 2' ($r.Code -eq 2 -and $r.Out -like '*https://*') "$($r.Code) $($r.Out)"
    $r = Invoke-Kc 'nosuch'
    Check '사용법에 phone 명령' ($r.Err -like '*unlock `[-Phone`]*phone add*') $r.Err

    # ── 잠금 · 임시 잠금 없음 ──
    $r = Invoke-Kc 'unlock' '-Phone'
    Check 'unlock -Phone 잠금 안 씀 0' ($r.Code -eq 0 -and $r.Out -eq '잠금을 쓰지 않습니다') "$($r.Code) $($r.Out)"
    $r = Invoke-Kc 'phone' 'wait' '1'
    Check 'phone wait 요청 없음 1' ($r.Code -eq 1 -and $r.Err -like '*기다리는 폰 요청이 없습니다*') "$($r.Code) $($r.Err)"
    $r = Invoke-Kc 'phone' 'remove'
    Check 'phone remove 등록 없음' ($r.Code -eq 0 -and $r.Out -eq '폰 승인이 등록돼 있지 않습니다') "$($r.Code) $($r.Out)"
    $r = Invoke-Ps @('-File', $kc, 'put') "T1`nuser1`nhttps://t1.example`nmemo`nvalue-one"
    Check '시험 항목 저장' ($r.Code -eq 0) "$($r.Code) $($r.Err)"

    # ── 임시 잠금(사용 차단) ──
    $r = Invoke-Kc 'lock'
    Check '임시 잠금 걸기' ($r.Code -eq 0 -and $r.Out -like '임시 잠금*') $r.Out
    $r = Invoke-Kc 'unlock' '-Phone'
    Check 'unlock -Phone 미등록 1' ($r.Code -eq 1 -and $r.Err -like '*kc.ps1 phone add*') "$($r.Code) $($r.Err)"
    $env:KS_NO_PROMPT = '1'
    $r = Invoke-Ps @('-File', (Join-Path $win 'with-keyring.ps1'), 'T1', 'cmd', '/c', 'exit', '0')
    Remove-Item Env:KS_NO_PROMPT
    Check '임시 잠금 중 값 명령 6 (미등록: 안내 없음)' ($r.Code -eq 6 -and $r.Err -notlike '*unlock -Phone*') "$($r.Code) $($r.Err)"
    $env:SSH_CONNECTION = '10.0.0.1 1 10.0.0.2 22'
    $r = Invoke-Kc 'phone' 'add'
    Check 'SSH 에서 phone add 1' ($r.Code -eq 1 -and $r.Out -like '*이 PC 앞에서*') "$($r.Code) $($r.Out)"
    $r = Invoke-Kc 'unlock'
    Check 'SSH 에서 unlock(미등록, 임시 잠금) 6' ($r.Code -eq 6) "$($r.Code) $($r.Err)"
    Remove-Item Env:SSH_CONNECTION

    # 임시 잠금용 등록(승인 창 단계는 건너뛰고 등록 요청부터)
    $r = Invoke-Dot "(Start-KsPhoneRequest 'reg' '').Url"
    $url = $r.Out
    Check '등록 요청 링크' ($r.Code -eq 0 -and $url -like 'https://agent-place.github.io/marketplace/keyring/#*') "$($r.Code) $($r.Out) $($r.Err)"
    $info = Get-Info $url
    Check '등록 요청 op reg' ($info.op -eq 'reg') $info.op
    Check '기기 표시 Windows 형식' ($info.name -cmatch '^.+ · Windows [0-9][^·]* · [0-9a-f]{6}$') $info.name
    Check '링크 길이 300자 이하' ($url.Length -le 300) "$($url.Length)"
    $st = [IO.File]::ReadAllText((Join-Path $env:KS_CONF_DIR 'phone.json'))
    Check 'phone.json 에 키 · PRF 없음' ($st -notmatch '"(eph|d|mk|p1|p2|sdev|prf)"') $st
    Check '등록 응답 보냄' ((Send-Phone $url $secret) -eq 'sent reg')
    $r = Invoke-Kc 'phone' 'wait' '30'
    Check '등록 phone wait 0' ($r.Code -eq 0 -and $r.Out -like '폰 승인을 등록했습니다 (패스키 c2ltLXBh, 임시 잠금용)') "$($r.Code) $($r.Out) $($r.Err)"
    $reg = Get-Reg
    Check '등록: 임시 잠금용(lock=false)' ($reg -and $reg.lock -eq $false -and $reg.cred -eq 'c2ltLXBhc3NrZXktMDAwMQ') ($reg | ConvertTo-Json -Compress)
    Check '등록: 키 조각 항목' (Test-Path (Join-Path $env:KS_TEST_CRED_DIR 'KS_PHONE_KEY.json'))
    $r = Invoke-Kc 'lock-status'
    Check '상태 줄: 임시 잠금용 등록' ($r.Out -like '*폰 승인: 등록됨 (패스키 c2ltLXBh, 임시 잠금용, kc.ps1 unlock -Phone)*') $r.Out
    $r = Invoke-Kc 'phone' 'add'
    Check '이미 등록 3' ($r.Code -eq 3 -and $r.Out -like '*이미 등록돼 있습니다*' -and $r.Out -like '*phone add -Replace*') "$($r.Code) $($r.Out)"
    $env:SSH_CONNECTION = '10.0.0.1 1 10.0.0.2 22'
    $r = Invoke-Kc 'phone' 'add' '--replace'
    Remove-Item Env:SSH_CONNECTION
    Check '--replace 받음(SSH 라 1)' ($r.Code -eq 1) "$($r.Code) $($r.Out)"

    $env:KS_NO_PROMPT = '1'
    $r = Invoke-Ps @('-File', (Join-Path $win 'with-keyring.ps1'), 'T1', 'cmd', '/c', 'exit', '0')
    Remove-Item Env:KS_NO_PROMPT
    Check '임시 잠금 중 값 명령 6 + 폰 안내 줄' ($r.Code -eq 6 -and $r.Err -like '*kc.ps1 unlock 으로 승인*' -and $r.Err -like '*폰 승인으로 열려면: kc.ps1 unlock -Phone*') "$($r.Code) $($r.Err)"

    # 틀린 PRF(다른 패스키 값) → 거부, 임시 잠금 그대로
    $r = Invoke-Kc 'unlock' '-Phone'
    $url = Get-Link $r
    Check 'unlock -Phone 링크 0' ($r.Code -eq 0 -and $url -and $r.Out -like '*결과 확인: kc.ps1 phone wait*') "$($r.Code) $($r.Out) $($r.Err)"
    Check '해제 요청 op unlock' ((Get-Info $url).op -eq 'unlock')
    [void](Send-Phone $url $wrong)
    $r = Invoke-Kc 'phone' 'wait' '30'
    Check '틀린 PRF 거부 6' ($r.Code -eq 6 -and $r.Err -like '*확인하지 못했습니다*') "$($r.Code) $($r.Err)"
    Check '틀린 PRF 뒤 임시 잠금 유지' (Test-Path (Join-Path $env:KS_CONF_DIR 'hold.json'))

    # 다른 패스키 ID → 형식 오류로 거부
    $r = Invoke-Kc 'unlock' '-Phone'
    [void](Send-Phone (Get-Link $r) $secret 'b3RoZXI')
    $r = Invoke-Kc 'phone' 'wait' '30'
    Check '다른 패스키 거부 6' ($r.Code -eq 6) "$($r.Code) $($r.Err)"

    # 취소한 요청에 늦게 온 승인은 적용하지 않음
    $r = Invoke-Kc 'unlock' '-Phone'
    $url = Get-Link $r
    [void](Invoke-Dot 'Stop-KsPhoneRequest | Out-Null')
    [void](Send-Phone $url $secret)
    Start-Sleep -Seconds 3
    Check '취소 뒤 승인: 임시 잠금 유지' (Test-Path (Join-Path $env:KS_CONF_DIR 'hold.json'))

    # 맞는 승인 → 풀림, salt 교체
    $s1 = (Get-Reg).s1
    $r = Invoke-Kc 'unlock' '-Phone'
    $url = Get-Link $r
    $old = $url
    [void](Send-Phone $url $secret)
    $r = Invoke-Kc 'phone' 'wait' '30'
    Check '맞는 승인 0' ($r.Code -eq 0 -and $r.Out -like '폰 승인으로 임시 잠금을 풀었습니다*') "$($r.Code) $($r.Out) $($r.Err)"
    Check '임시 잠금 풀림' (-not (Test-Path (Join-Path $env:KS_CONF_DIR 'hold.json')))
    Check 'salt 교체' ((Get-Reg).s1 -ne $s1)

    # 지난 응답을 다시 보내도(재사용) 새 요청은 열리지 않음
    [void](Invoke-Kc 'lock')
    $env:KS_PHONE_WAIT = '8'
    $r = Invoke-Kc 'unlock' '-Phone'
    $url = Get-Link $r
    $rid = (Get-Info $url).rid
    $oldInfo = Get-Info $old
    [void](& node $sim $old $env:KS_TEST_RELAY_DIR $secret)
    Move-Item (Join-Path $env:KS_TEST_RELAY_DIR $oldInfo.rid) (Join-Path $env:KS_TEST_RELAY_DIR $rid) -Force
    $r = Invoke-Kc 'phone' 'wait' '30'
    Check '지난 응답 재사용 거부(시간 초과 6)' ($r.Code -eq 6) "$($r.Code) $($r.Err)"
    Check '재사용 뒤 임시 잠금 유지' (Test-Path (Join-Path $env:KS_CONF_DIR 'hold.json'))
    $env:KS_PHONE_WAIT = '60'

    # SSH(창 없음)에서 unlock 은 등록했으면 폰 링크
    $env:SSH_CONNECTION = '10.0.0.1 1 10.0.0.2 22'
    $r = Invoke-Kc 'unlock'
    Remove-Item Env:SSH_CONNECTION
    Check 'SSH unlock → 폰 링크 0' ($r.Code -eq 0 -and (Get-Link $r)) "$($r.Code) $($r.Out) $($r.Err)"
    [void](Send-Phone (Get-Link $r) $secret)
    $r = Invoke-Kc 'phone' 'wait' '30'
    Check 'SSH 경로 승인 0' ($r.Code -eq 0) "$($r.Code) $($r.Err)"

    if ($Live) {
        [void](Invoke-Kc 'lock')
        $saved = $env:KS_TEST_RELAY_DIR
        Remove-Item Env:KS_TEST_RELAY_DIR
        $r = Invoke-Kc 'unlock' '-Phone'
        $url = Get-Link $r
        $info = Get-Info $url
        $liveDir = Join-Path $tmp 'live'
        [void](New-Item -ItemType Directory -Force $liveDir)
        [void](& node $sim $url $liveDir $secret)
        $body = [IO.File]::ReadAllBytes((Join-Path $liveDir $info.rid))
        $sent = $false
        for ($i = 0; $i -lt 10 -and -not $sent; $i++) {
            try { [void](Invoke-WebRequest -UseBasicParsing -Method Post -Uri $info.relay -Body $body -TimeoutSec 60); $sent = $true } catch { Start-Sleep -Seconds 2 }
        }
        $r = Invoke-Kc 'phone' 'wait' '60'
        Check '실제 중계(ppng.io)로 해제 0' ($sent -and $r.Code -eq 0) "$sent $($r.Code) $($r.Err)"
        $env:KS_TEST_RELAY_DIR = $saved
    }

    $r = Invoke-Kc 'phone' 'remove'
    Check 'phone remove' ($r.Out -eq '폰 승인 등록을 지웠습니다' -and -not (Test-Path (Join-Path $env:KS_TEST_CRED_DIR 'KS_PHONE.json')) -and -not (Test-Path (Join-Path $env:KS_TEST_CRED_DIR 'KS_PHONE_KEY.json'))) $r.Out
    [void](Invoke-Kc 'lock')
    $r = Invoke-Kc 'unlock' '-Phone'
    Check '지운 뒤 unlock -Phone 1' ($r.Code -eq 1) "$($r.Code)"
    Remove-Item (Join-Path $env:KS_CONF_DIR 'hold.json') -Force

    # ── 잠금(잠금 사용, 키링 PIN, 격리된 상주 프로그램) ──
    if (-not $SkipLock) {
        $r = Invoke-Dot "Enable-KsLock @{ method = 'pin'; pin = '24681357'; idleSec = 900L; maxSec = 0L; exempt = @() }"
        Check '잠금 켜기(격리, 키링 PIN)' ($r.Code -eq 0 -and $r.Out -like '잠금을 켰습니다*') "$($r.Code) $($r.Out) $($r.Err)"
        $t1 = [IO.File]::ReadAllText((Join-Path $env:KS_TEST_CRED_DIR 'T1.json')) | ConvertFrom-Json
        Check '값 암호화됨' ($t1.Password -like 'ks1:*')
        $r = Invoke-Dot "(Start-KsPhoneRequest 'reg' '').Url"
        $url = $r.Out
        [void](Send-Phone $url $secret)
        $r = Invoke-Kc 'phone' 'wait' '30'
        Check '잠금용 등록 0' ($r.Code -eq 0) "$($r.Code) $($r.Out) $($r.Err)"
        $reg = Get-Reg
        Check '잠금용 등록(lock=true)' ($reg -and $reg.lock -eq $true)
        Check '키 조각 · 등록은 암호화하지 않음' (([IO.File]::ReadAllText((Join-Path $env:KS_TEST_CRED_DIR 'KS_PHONE_KEY.json')) | ConvertFrom-Json).Password -cmatch '^[0-9a-f]{64}$')
        # 승인 직후 한 번만 감쌀 수 있음(두 번째 등록 요청은 거부)
        $r = Invoke-Dot "(Start-KsPhoneRequest 'reg' '').Url"
        [void](Send-Phone $r.Out $secret)
        $r = Invoke-Kc 'phone' 'wait' '30'
        Check '승인 없이 두 번째 잠금용 등록 거부 6' ($r.Code -eq 6 -and $r.Err -like '*승인이 없거나*') "$($r.Code) $($r.Err)"
        Check '거부 뒤 예전 등록 유지' ((Get-Reg).s1 -eq $reg.s1)
        $r = Invoke-Kc 'lock'
        Check '잠그기' ($r.Out -eq '잠갔습니다') $r.Out
        $env:KS_NO_PROMPT = '1'
        $r = Invoke-Ps @('-File', (Join-Path $win 'with-keyring.ps1'), 'T1', 'cmd', '/c', 'exit', '0')
        Remove-Item Env:KS_NO_PROMPT
        Check '잠김 종료 코드 6 + 폰 안내 줄' ($r.Code -eq 6 -and $r.Err -like '*폰 승인으로 열려면: kc.ps1 unlock -Phone*') "$($r.Code) $($r.Err)"
        $r = Invoke-Kc 'lock-status'
        Check '상태 줄: 잠금용 등록' ($r.Out -like '*잠금: 잠김*' -and $r.Out -like '*폰 승인: 등록됨 (패스키 c2ltLXBh, kc.ps1 unlock -Phone)*') $r.Out
        $r = Invoke-Kc 'unlock' '-Phone'
        [void](Send-Phone (Get-Link $r) $wrong)
        $r = Invoke-Kc 'phone' 'wait' '30'
        Check '잠금: 틀린 PRF 거부 6' ($r.Code -eq 6 -and $r.Err -like '*마스터 키를 열지 못했습니다*') "$($r.Code) $($r.Err)"
        $s1 = (Get-Reg).s1
        $r = Invoke-Kc 'unlock' '-Phone'
        [void](Send-Phone (Get-Link $r) $secret)
        $r = Invoke-Kc 'phone' 'wait' '30'
        Check '잠금: 폰 승인 해제 0' ($r.Code -eq 0 -and $r.Out -like '폰 승인으로 키링 잠금을 해제했습니다*') "$($r.Code) $($r.Out) $($r.Err)"
        Check '잠금: salt 교체' ((Get-Reg).s1 -ne $s1)
        $r = Invoke-Kc 'lock-status'
        Check '잠금: 열림' ($r.Out -like '잠금: 열림*') $r.Out
        $r = Invoke-Dot "if ((Read-KsLocal 'T1' -WithPassword).Password -ceq 'value-one') { 'match' } else { 'differ' }"
        Check '잠금: 해제 뒤 값 풀림' ($r.Out -eq 'match') "$($r.Out) $($r.Err)"
        $r = Invoke-Kc 'unlock' '-Phone'
        Check '열려 있으면 링크 없이 0' ($r.Code -eq 0 -and $r.Out -eq '이미 잠금을 해제했습니다') $r.Out
        # 잠금 설정을 바꿔 끼우면(변조) 폰 경로도 거부
        [void](Invoke-Kc 'lock')
        $r = Invoke-Dot "Stop-KsAgent; `$c = Read-KsLockConf; `$c['settings']['idleSec'] = 60L; Write-KsLockText (ConvertTo-KsJsonText `$c); 'ok'"
        $u = Invoke-Kc 'unlock' '-Phone'
        [void](Send-Phone (Get-Link $u) $secret)
        $r = Invoke-Kc 'phone' 'wait' '30'
        Check '잠금: 변조된 설정 거부' ($r.Code -eq 6 -and $r.Err -like '*변조*') "$($r.Code) $($r.Err) | unlock: $($u.Code) $($u.Out) $($u.Err)"
        [void](Invoke-Dot 'Stop-KsAgent')
    }
    # ── 셋업 창 흐름(창 대신 가짜 Ask, setup-flow.ps1) ──
    [void](Invoke-Dot 'Stop-KsAgent')
    $env:KS_CONF_DIR = Join-Path $tmp 'conf2'
    $env:KS_TEST_CRED_DIR = Join-Path $tmp 'cred2'
    foreach ($d in @($env:KS_CONF_DIR, $env:KS_TEST_CRED_DIR)) { [void](New-Item -ItemType Directory -Force $d) }
    $flow = ". '$(Join-Path $PSScriptRoot 'setup-flow.ps1')'"
    $st = Invoke-Dot '(Get-KsLockTabState).Phone'
    Check '잠금 탭 폰 상태 줄(잠금 안 씀)' ($st.Out -like '폰 승인: 등록 안 됨 · 잠금을 켜고 저장하면*') $st.Out
    $env:KS_TEST_HELLO = 'missing'
    $st = Invoke-Dot '(Get-KsLockTabState).HelloReady'
    Check '잠금 탭: Hello 설정 필요 판정' ($st.Out -eq 'False') $st.Out
    $env:T_METHOD = 'hello'
    $r = Invoke-Dot $flow
    Check 'Hello 미설정: 설정 창 열기 · 칸 오류로 창 유지' ($r.Out -like '*opened=1 regd=0 n=2*' -and $r.Out -like '*seen=|Windows Hello 가 설정돼 있지 않습니다*') "$($r.Out) $($r.Err)"
    Check 'Hello 미설정: 잠금 켜지 않음' (-not (Test-Path (Join-Path $env:KS_TEST_CRED_DIR 'KS_LOCK.json')))
    Remove-Item Env:KS_TEST_HELLO
    if (-not $SkipLock) {
        $env:T_METHOD = 'pin'
        $r = Invoke-Dot $flow
        Check '키링 PIN 으로 켠 뒤 등록 창 이어짐' ($r.Out -like '*opened=0 regd=1*' -and $r.Out -like '*잠금을 켰습니다*' -and $r.Out -like '*등록 창 결과 줄*') "$($r.Out) $($r.Err)"
        $st = Invoke-Dot '(Get-KsLockTabState).Phone'
        Check '잠금 탭 폰 상태 줄(잠금, 미등록)' ($st.Out -eq '폰 승인: 등록 안 됨 · 저장하면 등록 화면이 이어집니다') $st.Out
        [void](Invoke-Dot 'Stop-KsAgent')
    }
} finally {
    try { [void](Invoke-Dot 'Stop-KsAgent') } catch { }
    Start-Sleep -Milliseconds 500
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
Write-Host "pass $($script:pass) fail $($script:fail)"
if ($script:fail) { exit 1 }
