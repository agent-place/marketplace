# agent-keyring Bitwarden 동기화 (Windows). 자격 증명 관리자의 keyring/ 항목(작업 저장소)과 Bitwarden 금고를 양방향으로 맞춘다. macOS bw.js 와 같은 규칙이다.
# 금고의 keyring 폴더는 양방향, 고른 다른 폴더는 Bitwarden -> 자격 증명 관리자 읽기 전용 사본.
# 서버가 준 암호문은 설정 폴더의 bitwarden\vault.json 에 그대로 두고(평문 저장 없음), 기준 상태(항목 ID · 수정 시각 · 값 해시)는 bitwarden\base.json 에 둔다.
# 자격 증명 관리자에는 사용자 항목과 함께 내부 항목을 둔다: 개인 API 키(keyring/KS_BW_API, 사용자 이름 = client_id, 암호 = client_secret),
#   복호화한 사용자 키(keyring/KS_BW_KEY), 만료 전 접근 토큰(keyring/KS_BW_TOKEN). 마스터 암호는 저장하지 않는다.
# 암호문은 EncString 형식 2(AES-256-CBC + HMAC-SHA256, MAC 먼저 확인)와 형식 7(v2, COSE · XAES-256-GCM)을 받는다. KDF 는 PBKDF2-SHA256 · Argon2id.
# 사용: kc.ps1 이 점 소싱한다(. bw.ps1). 이 파일은 함수만 정의한다
# 시험용 환경 변수: KS_CONF_DIR(설정 폴더), KS_TEST_CRED_DIR(자격 증명 관리자 대신 그 폴더의 <NAME>.json. Windows 가 아닌 곳에서 시험할 때),
#   KS_BW_CACERT(자체 서명 시험 서버의 인증서), KS_TEST_LIST_FAIL(1 이면 동기화의 항목 목록 읽기가 실패한 것으로),
#   KS_TEST_UNREADABLE(쉼표로 나눈 이름. 목록에는 있지만 값을 읽지 못한 것으로. Get-KsLocalItems 만 봄)

# KsHttp · KsCred2 · KsArgon2 · KsCose 는 ks.cs (kc.ps1 의 Import-KsNative 가 불러옴)

$script:KsBwPrefix = 'keyring/'
$script:KsBwKeyItem = 'KS_BW_KEY'
$script:KsBwApiItem = 'KS_BW_API'
$script:KsBwTokenItem = 'KS_BW_TOKEN'
# Bitwarden DeviceType.WindowsCLI
$script:KsBwDeviceType = '23'
$script:KsBwClientVersion = '2026.11.1'
$script:KsBwToken = $null

# 종료 코드를 담은 오류 (1 실패, 2 네트워크 · 사용법, 4 잠금 해제 필요, 5 마스터 암호 틀림, 6 키링이 잠겨 있음, 44 항목 없음)
#   6 이고 폰 승인으로 지금 열 수 있으면(phone.ps1 Get-KsPhoneHint) 다음 줄에 "폰 승인으로 열려면: kc.ps1 unlock -Phone" 을 붙인다(표준 오류로 나감)
function New-KsBwError([string]$Message, [int]$Code) {
    if ($Code -eq 6 -and $Message -and (Get-Command Get-KsPhoneHint -ErrorAction SilentlyContinue)) {
        $hint = Get-KsPhoneHint
        if ($hint -and -not $Message.Contains($hint)) { $Message = "$Message`n$hint" }
    }
    $e = New-Object Exception $Message
    $e.Data['KsCode'] = $Code
    return $e
}

# 오류의 종료 코드(없으면 1)
function Get-KsErrorCode($ErrorRecord) {
    $ex = $ErrorRecord
    if ($ErrorRecord -is [Management.Automation.ErrorRecord]) { $ex = $ErrorRecord.Exception }
    while ($ex) {
        if ($ex.Data -and $ex.Data.Contains('KsCode')) { return [int]$ex.Data['KsCode'] }
        $ex = $ex.InnerException
    }
    return 1
}

# 설정 폴더(%APPDATA%\agent-keyring, 시험용 KS_CONF_DIR)
function Get-KsBwConfDir {
    if ($env:KS_CONF_DIR) { return $env:KS_CONF_DIR }
    return (Join-Path $env:APPDATA 'agent-keyring')
}

function Get-KsBwVaultFile { return (Join-Path (Join-Path (Get-KsBwConfDir) 'bitwarden') 'vault.json') }

function Get-KsBwBaseFile { return (Join-Path (Join-Path (Get-KsBwConfDir) 'bitwarden') 'base.json') }

# ── 작업 저장소(자격 증명 관리자) ────────────────────────────
# 대상 이름 keyring/<NAME>. 예전 접두어(aisecrets/ · env/)는 읽기만 하고, 같은 이름을 고쳐 쓰거나 지울 때 함께 정리한다.
# 시험용 KS_TEST_CRED_DIR 이면 자격 증명 관리자 대신 그 폴더의 <NAME>.json(User · Password · Site · Memo, 수정 시각 = 파일 수정 시각)에 둔다
$script:KsLegacyPrefixes = @('aisecrets/', 'env/')

# 이름 규칙: 영문 대문자 · 숫자 · _
function Test-KsName([string]$Name) { return $Name -cmatch '^[A-Z0-9_]+$' }

# KS_ 로 시작하는 이름은 스킬 내부용. 환경 변수 · 동기화 대상이 아님
function Test-KsInternal([string]$Name) { return $Name.StartsWith('KS_') }

function ConvertTo-KsUtcText([datetime]$Time) { return $Time.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'") }

# 항목 목록(암호 제외, 내부 항목 포함). Name · Target · User · Site · Memo · Modified. 같은 이름이 여럿이면 keyring/ 우선. 조각(<NAME>~2 …)은 뺀다
function Get-KsLocalRows {
    if ($env:KS_TEST_CRED_DIR) {
        if (-not (Test-Path -LiteralPath $env:KS_TEST_CRED_DIR)) { return }
        foreach ($f in @(Get-ChildItem -LiteralPath $env:KS_TEST_CRED_DIR -Filter '*.json' | Sort-Object Name)) {
            $o = [IO.File]::ReadAllText($f.FullName, [Text.Encoding]::UTF8) | ConvertFrom-Json
            [pscustomobject]@{ Name = $f.BaseName; Target = $script:KsBwPrefix + $f.BaseName; User = [string]$o.User; Site = [string]$o.Site; Memo = [string]$o.Memo; Modified = (ConvertTo-KsUtcText $f.LastWriteTimeUtc) }
        }
        return
    }
    $seen = @{}
    foreach ($prefix in @($script:KsBwPrefix) + $script:KsLegacyPrefixes) {
        foreach ($it in @([KsCred2]::List($prefix + '*') | Where-Object { $_ -and $_.Name.StartsWith($prefix) })) {
            $n = $it.Name.Substring($prefix.Length)
            if ($n.Contains('~') -or $seen.ContainsKey($n)) { continue }
            $seen[$n] = $true
            [pscustomobject]@{ Name = $n; Target = $prefix + $n; User = $it.User; Site = $it.Site; Memo = $it.Memo; Modified = $it.Modified }
        }
    }
}

# 저장소에 있는 그대로 읽는다(잠금을 쓰면 Password 는 암호화된 ks1: 글). keyring/ 에 없으면 예전 접두어에서 찾는다. 없으면 $null. -WithPassword 면 Password 도
function Read-KsRaw([string]$Name, [switch]$WithPassword) {
    if ($env:KS_TEST_CRED_DIR) {
        $f = Join-Path $env:KS_TEST_CRED_DIR "$Name.json"
        if (-not (Test-Path -LiteralPath $f)) { return $null }
        $o = [IO.File]::ReadAllText($f, [Text.Encoding]::UTF8) | ConvertFrom-Json
        $pw = $null
        if ($WithPassword) { $pw = [string]$o.Password }
        return [pscustomobject]@{ Name = $Name; Target = $script:KsBwPrefix + $Name; User = [string]$o.User; Site = [string]$o.Site; Memo = [string]$o.Memo
            Password = $pw; Modified = (ConvertTo-KsUtcText (Get-Item -LiteralPath $f).LastWriteTimeUtc) }
    }
    foreach ($prefix in @($script:KsBwPrefix) + $script:KsLegacyPrefixes) {
        $it = [KsCred2]::Read($prefix + $Name, [bool]$WithPassword)
        if ($it) {
            return [pscustomobject]@{ Name = $Name; Target = $prefix + $Name; User = $it.User; Site = $it.Site; Memo = $it.Memo; Password = $it.Password; Modified = $it.Modified }
        }
    }
    return $null
}

# 항목 하나. 값이 필요하면(-WithPassword) 임시 잠금을 확인하고 암호화된 값은 푼다(잠겨 있으면 승인 창, 받지 못하면 종료 코드 6. lock.ps1)
function Read-KsLocal([string]$Name, [switch]$WithPassword) {
    if ($WithPassword) { Assert-KsHold }
    $it = Read-KsRaw $Name -WithPassword:$WithPassword
    if ($it -and $WithPassword -and (Test-KsSealed $it.Password)) { $it.Password = Open-KsValue $it }
    return $it
}

# keyring/<NAME> 에 저장한다. 잠금을 쓰면 암호화해 쓴다(잠금 제외 항목은 그대로)
function Write-KsLocal([string]$Name, [string]$User, [string]$Password, [string]$Site, [string]$Memo) {
    Write-KsRaw $Name $User (Protect-KsValue $Name $User $Site $Password) $Site $Memo
}

# 받은 글을 그대로 keyring/<NAME> 에 쓴다(같은 이름이면 덮어씀). 쓴 뒤 예전 접두어에 남은 같은 이름은 지운다
function Write-KsRaw([string]$Name, [string]$User, [string]$Password, [string]$Site, [string]$Memo) {
    if ($env:KS_TEST_CRED_DIR) {
        [void](New-Item -ItemType Directory -Force -Path $env:KS_TEST_CRED_DIR)
        $json = [ordered]@{ User = $User; Password = $Password; Site = $Site; Memo = $Memo } | ConvertTo-Json -Compress
        [IO.File]::WriteAllText((Join-Path $env:KS_TEST_CRED_DIR "$Name.json"), $json, (New-Object Text.UTF8Encoding($false)))
        return
    }
    [KsCred2]::Write($script:KsBwPrefix + $Name, $User, $Password, $Site, $Memo)
    if ([KsCred2]::Read($script:KsBwPrefix + $Name, $false)) {
        foreach ($prefix in $script:KsLegacyPrefixes) { [void][KsCred2]::Delete($prefix + $Name) }
    }
}

# 모든 접두어의 같은 이름(과 조각)을 지운다. 하나라도 지웠으면 $true
function Remove-KsLocal([string]$Name) {
    if ($env:KS_TEST_CRED_DIR) {
        $f = Join-Path $env:KS_TEST_CRED_DIR "$Name.json"
        if (-not (Test-Path -LiteralPath $f)) { return $false }
        Remove-Item -LiteralPath $f -Force
        return $true
    }
    $any = $false
    foreach ($prefix in @($script:KsBwPrefix) + $script:KsLegacyPrefixes) { if ([KsCred2]::Delete($prefix + $Name)) { $any = $true } }
    return $any
}

# 내부 항목 읽기 · 쓰기 · 지우기. 읽기는 @{ User; Password } 또는 $null
function Read-KsCred([string]$Name) {
    $it = Read-KsLocal $Name -WithPassword
    if (-not $it) { return $null }
    return @{ User = $it.User; Password = $it.Password }
}

function Write-KsCred([string]$Name, [string]$User, [string]$Password, [string]$Memo) { Write-KsLocal $Name $User $Password '' $Memo }

function Remove-KsCred([string]$Name) { [void](Remove-KsLocal $Name) }

# ── 암호 ────────────────────────────────────────────────────

function Get-KsHmac([byte[]]$Key, [byte[]]$Data) {
    $h = New-Object Security.Cryptography.HMACSHA256 (, $Key)
    try { return , $h.ComputeHash($Data) } finally { $h.Dispose() }
}

function Join-KsBytes {
    $list = New-Object Collections.Generic.List[byte]
    foreach ($a in $args) { if ($a) { $list.AddRange([byte[]]$a) } }
    return , $list.ToArray()
}

function Get-KsRandom([int]$Count) {
    $b = New-Object byte[] $Count
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($b) } finally { $rng.Dispose() }
    return , $b
}

# 상수 시간 비교
function Test-KsSame([byte[]]$A, [byte[]]$B) {
    if ($A.Length -ne $B.Length) { return $false }
    $d = 0
    for ($i = 0; $i -lt $A.Length; $i++) { $d = $d -bor ($A[$i] -bxor $B[$i]) }
    return $d -eq 0
}

# 64바이트 키(암호화 32 + MAC 32). Bitwarden 의 예전 형식(AES-CBC-HMAC) 키
function New-KsSymKey([byte[]]$Raw) {
    if ($Raw.Length -ne 64) { throw (New-KsBwError "키 길이가 맞지 않습니다 ($($Raw.Length))" 1) }
    return @{ Kind = 'legacy'; Enc = [byte[]]$Raw[0..31]; Mac = [byte[]]$Raw[32..63]; Raw = $Raw }
}

# ks.cs 의 Bitwarden v2 처리(KsCose) 오류를 종료 코드 1 의 오류로
function Invoke-KsCose([scriptblock]$Block) {
    try { return (& $Block) }
    catch {
        $ex = $_.Exception
        while ($ex.InnerException) { $ex = $ex.InnerException }
        if ($ex.Data -and $ex.Data.Contains('KsCode')) { throw $ex }
        throw (New-KsBwError $ex.Message 1)
    }
}

# 사용자 키 · 항목 키 바이트를 키 객체로. 64바이트는 예전 형식, 65바이트 이상은 v2(COSE 키, XAES-256-GCM)
function Get-KsKeyFromBytes([byte[]]$Bytes) {
    if ($Bytes.Length -eq 64) { return New-KsSymKey $Bytes }
    $ks = Invoke-KsCose { [KsCose]::ParseKeyBytes($Bytes) }
    return @{ Kind = 'xaes'; Ks = $ks; Raw = $Bytes }
}

# 항목 키 암호문을 풀어 키 객체로. 형식 7 은 내용 형식(COSE 키 · 예전 형식 키)에 따라 가른다
function Get-KsUnwrappedKey([string]$Enc, $Key) {
    if ($Enc.StartsWith('7.')) {
        $fmt = $null
        $plain = Invoke-KsCose { [KsCose]::Decrypt($Enc, $Key.Ks, [ref]$fmt) }
        if ($fmt -eq 'cose-key') { return @{ Kind = 'xaes'; Ks = (Invoke-KsCose { [KsCose]::ParseCoseKey($plain) }) } }
        return New-KsSymKey $plain
    }
    return New-KsSymKey (ConvertFrom-KsEnc $Enc $Key)
}

# 새 항목 키(64바이트)를 사용자 키로 감싼다. v2 사용자 키면 형식 7(legacy-key)
function ConvertTo-KsWrappedKey([byte[]]$Raw, $Key) {
    if ($Key.Kind -eq 'xaes') { return Invoke-KsCose { [KsCose]::WrapLegacyKey($Raw, $Key.Ks) } }
    return ConvertTo-KsEnc $Raw $Key
}

# 마스터 키를 HKDF-Expand(extract 없음)로 늘린 키
function Get-KsStretched([byte[]]$MasterKey) {
    $one = [byte[]](1)
    return @{
        Kind = 'legacy'
        Enc = Get-KsHmac $MasterKey (Join-KsBytes ([Text.Encoding]::UTF8.GetBytes('enc')) $one)
        Mac = Get-KsHmac $MasterKey (Join-KsBytes ([Text.Encoding]::UTF8.GetBytes('mac')) $one)
    }
}

function Invoke-KsAes([bool]$Encrypt, [byte[]]$Key, [byte[]]$Iv, [byte[]]$Data) {
    $aes = [Security.Cryptography.Aes]::Create()
    try {
        $aes.Mode = 'CBC'
        $aes.Padding = 'PKCS7'
        $aes.Key = $Key
        $aes.IV = $Iv
        $t = if ($Encrypt) { $aes.CreateEncryptor() } else { $aes.CreateDecryptor() }
        return , $t.TransformFinalBlock($Data, 0, $Data.Length)
    } finally { $aes.Dispose() }
}

# EncString 복호화. 형식 2 는 MAC 을 먼저 확인하고, 형식 7(v2)은 KsCose 로 푼다. 검증 실패 · 모르는 형식이면 값을 쓰지 않고 예외
function ConvertFrom-KsEnc([string]$Enc, $Key) {
    if ($Enc.StartsWith('7.')) {
        $fmt = $null
        return , (Invoke-KsCose { [KsCose]::Decrypt($Enc, $Key.Ks, [ref]$fmt) })
    }
    if ($Key.Kind -eq 'xaes') { throw (New-KsBwError '형식 2 암호문에 v2 키를 쓸 수 없습니다' 1) }
    if ($Enc -notmatch '^(\d+)\.([^|]+)\|([^|]+)\|([^|]+)$') {
        if ($Enc -match '^(\d+)\.') { throw (New-KsBwError "지원하지 않는 암호문 형식입니다 (형식 $($Matches[1]))" 1) }
        throw (New-KsBwError '암호문 형식이 아닙니다' 1)
    }
    if ($Matches[1] -ne '2') { throw (New-KsBwError "지원하지 않는 암호문 형식입니다 (형식 $($Matches[1]))" 1) }
    $iv = [Convert]::FromBase64String($Matches[2])
    $ct = [Convert]::FromBase64String($Matches[3])
    $mac = [Convert]::FromBase64String($Matches[4])
    if ($iv.Length -ne 16 -or $mac.Length -ne 32 -or -not (Test-KsSame (Get-KsHmac $Key.Mac (Join-KsBytes $iv $ct)) $mac)) {
        throw (New-KsBwError '암호문 검증(MAC)에 실패했습니다' 1)
    }
    return , (Invoke-KsAes $false $Key.Enc $iv $ct)
}

# EncString 을 문자열로. 값이 없으면 빈 문자열
function ConvertFrom-KsEncString($Enc, $Key) {
    if (-not $Enc) { return '' }
    return [Text.Encoding]::UTF8.GetString((ConvertFrom-KsEnc ([string]$Enc) $Key))
}

function ConvertTo-KsEnc([byte[]]$Plain, $Key) {
    $iv = Get-KsRandom 16
    $ct = Invoke-KsAes $true $Key.Enc $iv $Plain
    $mac = Get-KsHmac $Key.Mac (Join-KsBytes $iv $ct)
    return "2.$([Convert]::ToBase64String($iv))|$([Convert]::ToBase64String($ct))|$([Convert]::ToBase64String($mac))"
}

# 문자열을 EncString 으로. 빈 값은 $null
function ConvertTo-KsEncString([string]$Text, $Key) {
    if (-not $Text) { return $null }
    if ($Key.Kind -eq 'xaes') { return Invoke-KsCose { [KsCose]::EncryptText($Text, $Key.Ks) } }
    return ConvertTo-KsEnc ([Text.Encoding]::UTF8.GetBytes($Text)) $Key
}

# Bitwarden 서버의 칸 한도(암호화한 문자열 길이). 넘으면 서버가 400 으로 거부한다(macOS bw.js 와 같음).
# 메모 · 웹사이트 · 이름은 저장 때 한도(메모 256자, 웹사이트 256바이트)가 더 작아 넘지 않는다
$script:KsBwMaxPw = 5000
$script:KsBwMaxUser = 1000

# 긴 암호 나누기(macOS bw.js 와 같음). 암호 칸 하나에 들어가지 않는 암호는 앞부분을 암호 칸에, 나머지를 숨김 사용자 지정 칸
# keyring-pw-2, keyring-pw-3, … 에 차례로 넣는다. keyring-pw-sha 에 전체 값의 SHA-256(base64)을 두어 폰 · 웹 금고에서 암호 칸만 고친 경우를 가린다.
# 메모 끝에는 폰 · 웹 금고에서 보는 사람을 위한 안내를 붙이고, 받을 때 떼어 낸다
$script:KsPwPart = 'keyring-pw-'
$script:KsPwSha = 'keyring-pw-sha'
$script:KsPwPartBytes = 3000
$script:KsPwMaxParts = 20
$script:KsPwNote = '[agent-keyring] 암호가 길어 나눠 저장함: 암호 칸 값 뒤에 숨김 칸 keyring-pw-2, keyring-pw-3 … 의 값을 차례로 이어 붙인 것이 전체 암호. 이 안내와 숨김 칸은 키링 동기화가 관리함'
$script:KsPwNoteRe = '(?:\n\n)?\[agent-keyring\] 암호가 길어 나눠 저장함:[\s\S]*$'

function Get-KsSha256Text([string]$Text) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text))) } finally { $sha.Dispose() }
}

# 칸 하나에 들어가면 @(암호), 아니면 UTF-8 3000바이트 이하 조각들(글자 중간에서 자르지 않음)
function Split-KsBwPassword([string]$Password, $Key) {
    $enc = ConvertTo-KsEncString $Password $Key
    if (-not $enc -or $enc.Length -le $script:KsBwMaxPw) { return , @($Password) }
    $parts = New-Object Collections.Generic.List[string]
    $cur = New-Object Text.StringBuilder
    $n = 0
    $i = 0
    while ($i -lt $Password.Length) {
        # 대리 쌍(이모지 등)은 한 글자로
        $len = $(if ([char]::IsHighSurrogate($Password[$i]) -and $i + 1 -lt $Password.Length) { 2 } else { 1 })
        $ch = $Password.Substring($i, $len)
        $b = [Text.Encoding]::UTF8.GetByteCount($ch)
        if ($n + $b -gt $script:KsPwPartBytes -and $cur.Length) {
            $parts.Add($cur.ToString())
            [void]$cur.Clear()
            $n = 0
        }
        [void]$cur.Append($ch)
        $n += $b
        $i += $len
    }
    $parts.Add($cur.ToString())
    return , $parts.ToArray()
}

# 우리가 쓰는 숨김 칸인지(이름을 풀어 봄)
function Test-KsBwPwField($Field, $Key) { return (ConvertFrom-KsEncString $Field.name $Key).StartsWith($script:KsPwPart) }

# 나눈 암호의 숨김 칸(조각 2번부터 + 검사값)을 하나씩 낸다. 나누지 않았으면 없음. 부르는 쪽이 @() 로 묶는다
function New-KsBwPwFields($Parts, [string]$Password, $Key) {
    if (@($Parts).Count -lt 2) { return }
    for ($i = 1; $i -lt @($Parts).Count; $i++) {
        [ordered]@{ type = 1; name = (ConvertTo-KsEncString "$($script:KsPwPart)$($i + 1)" $Key); value = (ConvertTo-KsEncString $Parts[$i] $Key); linkedId = $null }
    }
    [ordered]@{ type = 1; name = (ConvertTo-KsEncString $script:KsPwSha $Key); value = (ConvertTo-KsEncString (Get-KsSha256Text $Password) $Key); linkedId = $null }
}

# Bitwarden 메모: 나눈 암호면 안내를 덧붙인다
function Get-KsBwNoteText([string]$Memo, [bool]$Split) {
    if (-not $Split) { return $Memo }
    if ($Memo) { return "$Memo`n`n$($script:KsPwNote)" }
    return $script:KsPwNote
}

# 항목의 전체 암호. 숨김 칸 조각을 이어 붙이고, 검사값이 맞지 않으면(암호 칸만 고침) 암호 칸 값
function Get-KsBwCipherPassword($C, $Key) {
    $pw = ConvertFrom-KsEncString $C.password $Key
    $parts = @()
    $sha = $null
    foreach ($f in @($C.fields | Where-Object { $_ })) {
        $name = ConvertFrom-KsEncString $f.name $Key
        if ($name -ceq $script:KsPwSha) { $sha = ConvertFrom-KsEncString $f.value $Key; continue }
        if ($name.StartsWith($script:KsPwPart) -and $name.Substring($script:KsPwPart.Length) -match '^\d+$') {
            $parts += [pscustomobject]@{ N = [int]$name.Substring($script:KsPwPart.Length); V = (ConvertFrom-KsEncString $f.value $Key) }
        }
    }
    if (-not $parts.Count -or $null -eq $sha) { return $pw }
    $full = $pw + ((@($parts | Sort-Object N) | ForEach-Object { $_.V }) -join '')
    if ((Get-KsSha256Text $full) -ceq $sha) { return $full }
    return $pw
}

# 항목의 메모(나눈 암호 안내를 뗌)
function Get-KsBwCipherMemo($C, $Key) { return ((ConvertFrom-KsEncString $C.notes $Key) -replace $script:KsPwNoteRe, '') }

# 한도를 넘으면 오류(Data.KsLimit). 서버에 보내기 전에 확인해 매 동기화 실패로 남지 않게 한다
function Assert-KsBwLimits([string]$User, [string]$Password, $EncUser, $Parts) {
    $msg = $null
    if ($EncUser -and ([string]$EncUser).Length -gt $script:KsBwMaxUser) {
        $msg = "사용자 이름 $([Text.Encoding]::UTF8.GetByteCount($User))바이트. Bitwarden 은 암호화 뒤 $($script:KsBwMaxUser)자(원문 약 $([Math]::Floor(($script:KsBwMaxUser - 80) * 3 / 4))바이트)까지 받음"
    } elseif (@($Parts).Count -gt $script:KsPwMaxParts) {
        $msg = "암호 $([Text.Encoding]::UTF8.GetByteCount($Password))바이트. 나눠 담을 수 있는 크기($($script:KsPwMaxParts * $script:KsPwPartBytes)바이트)를 넘음"
    }
    if ($msg) {
        $e = New-KsBwError $msg 1
        $e.Data['KsLimit'] = $true
        throw $e
    }
}

# 로그인 항목의 URI 한 칸. 공식 클라이언트는 uriChecksum 이 맞지 않는 URI 를 버리므로 함께 넣는다
function New-KsUriEntry([string]$Site, $Key) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $sum = [Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Site))) } finally { $sha.Dispose() }
    return [ordered]@{ uri = (ConvertTo-KsEncString $Site $Key); uriChecksum = (ConvertTo-KsEncString $sum $Key); match = $null }
}

# ── 설정 · HTTP ─────────────────────────────────────────────

function Read-KsBwConfigFile {
    $f = Join-Path (Get-KsBwConfDir) 'config.json'
    if (-not (Test-Path -LiteralPath $f)) { return [pscustomobject]@{} }
    return ([IO.File]::ReadAllText($f, [Text.Encoding]::UTF8) | ConvertFrom-Json)
}

function Write-KsBwConfigFile($Conf) {
    $dir = Get-KsBwConfDir
    [void](New-Item -ItemType Directory -Force -Path $dir)
    [IO.File]::WriteAllText((Join-Path $dir 'config.json'), ($Conf | ConvertTo-Json -Depth 10), (New-Object Text.UTF8Encoding($false)))
}

# config.json 의 bitwarden 설정. 기기 ID 가 없으면 만들어 저장한다
function Get-KsBwConfig {
    $c = Read-KsBwConfigFile
    if (-not $c.bitwarden -or -not $c.bitwarden.server) {
        throw (New-KsBwError 'Bitwarden 서버 주소가 설정되지 않았습니다. 셋업(setup)에서 설정하십시오.' 1)
    }
    if (-not $c.bitwarden.deviceId) {
        $c.bitwarden | Add-Member -NotePropertyName deviceId -NotePropertyValue ([guid]::NewGuid().ToString()) -Force
        Write-KsBwConfigFile $c
    }
    $folder = if ($c.bitwarden.folder) { [string]$c.bitwarden.folder } else { 'keyring' }
    $extra = @()
    if ($c.bitwarden.extraFolders) { $extra = @($c.bitwarden.extraFolders | ForEach-Object { [string]$_ }) }
    return @{ Server = [string]$c.bitwarden.server; Folder = $folder; ExtraFolders = $extra; DeviceId = [string]$c.bitwarden.deviceId }
}

# 서버 주소에서 API · identity 주소 (macOS bw.js urls 와 같음)
function Get-KsBwUrls([string]$Server) {
    $s = $Server.Trim().TrimEnd('/')
    if ($s -notmatch '^https://[^/\s]+') { throw (New-KsBwError "Bitwarden 서버 주소는 https:// 로 시작해야 합니다: $s" 1) }
    if ($s -match '^https://(?:vault\.)?bitwarden\.(com|eu)$') {
        return @{ Api = "https://api.bitwarden.$($Matches[1])"; Identity = "https://identity.bitwarden.$($Matches[1])" }
    }
    return @{ Api = "$s/api"; Identity = "$s/identity" }
}

# HTTPS 요청. @{ Status; Body } (JSON 이면 파싱한 값)
function Invoke-KsHttp([string]$Method, [string]$Url, $Form, $Json, [string]$Token) {
    [KsHttp]::Init($env:KS_BW_CACERT)
    $h = @('Accept', 'application/json', 'Device-Type', $script:KsBwDeviceType, 'Bitwarden-Client-Name', 'cli', 'Bitwarden-Client-Version', $script:KsBwClientVersion)
    if ($Token) { $h += @('Authorization', "Bearer $Token") }
    $body = $null
    $ctype = $null
    if ($Form) {
        $body = (@($Form.Keys) | ForEach-Object { [Uri]::EscapeDataString($_) + '=' + [Uri]::EscapeDataString([string]$Form[$_]) }) -join '&'
        $ctype = 'application/x-www-form-urlencoded; charset=utf-8'
    } elseif ($null -ne $Json) {
        $body = $Json | ConvertTo-Json -Depth 20 -Compress
        $ctype = 'application/json; charset=utf-8'
    }
    $text = $null
    $status = [KsHttp]::Send($Method, $Url, [string[]]$h, $body, $ctype, [ref]$text)
    if ($status -lt 0) { throw (New-KsBwError "Bitwarden 서버에 연결하지 못했습니다 ($text)" 2) }
    $parsed = $text
    if ($text) { try { $parsed = $text | ConvertFrom-Json } catch { $parsed = $text } } else { $parsed = $null }
    return @{ Status = $status; Body = $parsed }
}

function Get-KsBwErrText($Res) {
    $b = $Res.Body
    $m = $null
    if ($b -is [psobject]) {
        foreach ($k in @('message', 'error_description', 'error')) { if ($b.$k) { $m = $b.$k; break } }
        if (-not $m -and $b.errorModel -and $b.errorModel.message) { $m = $b.errorModel.message }
    }
    if ($m) { return "$($Res.Status) $m" }
    return "$($Res.Status)"
}

# API 키로 접근 토큰을 새로 받는다. @{ T; Exp(초) }
function Request-KsBwToken($Conf, $Urls) {
    $api = Read-KsCred $script:KsBwApiItem
    if (-not $api -or -not $api.User -or -not $api.Password) {
        throw (New-KsBwError "Bitwarden API 키가 없습니다(keyring/$($script:KsBwApiItem)). 셋업(setup)에서 입력하십시오." 4)
    }
    $form = [ordered]@{
        grant_type = 'client_credentials'; scope = 'api'; client_id = $api.User; client_secret = $api.Password
        deviceType = $script:KsBwDeviceType; deviceIdentifier = $Conf.DeviceId; deviceName = 'agent-keyring'
    }
    $res = Invoke-KsHttp 'POST' "$($Urls.Identity)/connect/token" $form
    if ($res.Status -ne 200 -or -not $res.Body.access_token) {
        throw (New-KsBwError "Bitwarden 로그인에 실패했습니다 ($(Get-KsBwErrText $res)). API 키를 확인하십시오." 1)
    }
    $exp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() + $(if ($res.Body.expires_in) { [int]$res.Body.expires_in } else { 3600 })
    return @{ T = [string]$res.Body.access_token; Exp = $exp }
}

# 접근 토큰. 로그인 횟수 제한에 걸리지 않게 만료 1분 전까지 자격 증명 관리자(keyring/KS_BW_TOKEN, 사용자 이름 = 만료 시각)에 두고 다시 쓴다
function Get-KsBwToken($Conf, $Urls, [switch]$Fresh) {
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    if (-not $Fresh) {
        if ($script:KsBwToken) { return $script:KsBwToken }
        $c = Read-KsCred $script:KsBwTokenItem
        if ($c -and [int64]$c.User -gt $now + 60) {
            $script:KsBwToken = $c.Password
            return $script:KsBwToken
        }
    }
    $r = Request-KsBwToken $Conf $Urls
    try { Write-KsCred $script:KsBwTokenItem ([string]$r.Exp) $r.T 'agent-keyring 내부 항목: Bitwarden 접근 토큰' } catch { }
    $script:KsBwToken = $r.T
    return $script:KsBwToken
}

# API 요청. 토큰이 거부되면(401) 한 번 새로 받아 다시 보낸다
function Invoke-KsBwApi($Conf, $Urls, [string]$Method, [string]$PathAndQuery, $Json) {
    $res = Invoke-KsHttp $Method "$($Urls.Api)$PathAndQuery" $null $Json (Get-KsBwToken $Conf $Urls)
    if ($res.Status -eq 401) { $res = Invoke-KsHttp $Method "$($Urls.Api)$PathAndQuery" $null $Json (Get-KsBwToken $Conf $Urls -Fresh) }
    return $res
}

# ── 금고 ────────────────────────────────────────────────────

# 금고를 받아 keyring 폴더에 들어 있을 수 있는 로그인 항목만 로컬 사본 형식으로 줄인다(암호문 그대로)
function Get-KsBwRemoteVault($Conf, $Urls) {
    $res = Invoke-KsBwApi $Conf $Urls 'GET' '/sync?excludeDomains=true'
    if ($res.Status -ne 200 -or -not $res.Body) { throw (New-KsBwError "금고를 받지 못했습니다 ($(Get-KsBwErrText $res))" 1) }
    $p = $res.Body.profile
    $ciphers = @()
    foreach ($c in @($res.Body.ciphers)) {
        if ($c.type -ne 1 -or $c.deletedDate -or $c.organizationId -or -not $c.folderId) { continue }
        $uri = $null
        if ($c.login -and $c.login.uris -and @($c.login.uris).Count) { $uri = @($c.login.uris)[0].uri }
        $ciphers += [ordered]@{
            id = $c.id; folderId = $c.folderId; key = $c.key; name = $c.name; notes = $c.notes
            username = $(if ($c.login) { $c.login.username } else { $null }); password = $(if ($c.login) { $c.login.password } else { $null })
            uri = $uri; revisionDate = $c.revisionDate
            # 사용자 지정 칸(나눈 암호의 조각이 들어 있을 수 있음. 암호문 그대로)
            fields = @(@($c.fields) | Where-Object { $_ } | ForEach-Object { [ordered]@{ name = $_.name; value = $_.value } })
        }
    }
    return [ordered]@{
        version = 1; server = $Conf.Server; email = $p.email; userId = $p.id; userKey = $p.key
        folders = @(@($res.Body.folders) | Where-Object { $_ } | ForEach-Object { [ordered]@{ id = $_.id; name = $_.name } })
        ciphers = $ciphers; fetched = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    }
}

# 로컬 사본은 고른 폴더(keyring + extraFolders)의 항목만 남겨 저장한다(폴더 목록은 폴더 선택에 쓰려고 모두 둔다)
function Save-KsBwVault($Vault, $Key, $Conf) {
    $sel = Get-KsBwSelectedFolders $Vault $Key $Conf
    $Vault['ciphers'] = @(@($Vault['ciphers']) | Where-Object { $_ -and $sel.ContainsKey([string]$_['folderId']) })
    $f = Get-KsBwVaultFile
    [void](New-Item -ItemType Directory -Force -Path (Split-Path $f))
    $tmp = "$f.tmp"
    [IO.File]::WriteAllText($tmp, ($Vault | ConvertTo-Json -Depth 10 -Compress), (New-Object Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $tmp -Destination $f -Force
}

function Read-KsBwVault {
    $f = Get-KsBwVaultFile
    if (-not (Test-Path -LiteralPath $f)) { throw (New-KsBwError 'Bitwarden 금고를 아직 받지 않았습니다. 셋업(setup)에서 잠금 해제하십시오.' 4) }
    return ([IO.File]::ReadAllText($f, [Text.Encoding]::UTF8) | ConvertFrom-Json)
}

# 저장된 사용자 키. 없으면 종료 코드 4
function Get-KsBwUserKey {
    $k = Read-KsCred $script:KsBwKeyItem
    if (-not $k -or -not $k.Password) { throw (New-KsBwError 'Bitwarden 잠금 해제가 필요합니다. 셋업(setup)에서 마스터 암호를 입력하십시오.' 4) }
    return Get-KsKeyFromBytes ([Convert]::FromBase64String($k.Password))
}

# 폴더 ID -> @{ Name; Primary; Rank }. keyring 폴더(Rank 0)와 고른 다른 폴더(ExtraFolders 순서) (macOS bw.js 와 같음)
function Get-KsBwSelectedFolders($Vault, $Key, $Conf) {
    $out = @{}
    foreach ($f in @($Vault.folders)) {
        if (-not $f) { continue }
        $name = $null
        try { $name = ConvertFrom-KsEncString $f.name $Key } catch { continue }
        if ($name -ceq $Conf.Folder) { $out[[string]$f.id] = @{ Name = $name; Primary = $true; Rank = 0 } }
        elseif ($Conf.ExtraFolders -ccontains $name) { $out[[string]$f.id] = @{ Name = $name; Primary = $false; Rank = [array]::IndexOf([string[]]$Conf.ExtraFolders, $name) + 1 } }
    }
    return $out
}

# 다른 폴더 항목의 키링 이름(macOS bw.js derivedName 과 같음): 대문자, 영문 · 숫자 아닌 글자는 _, 남는 글자가 없으면 ITEM_<ID 앞 8자리>
function Get-KsDerivedName([string]$Title, [string]$Id) {
    $n = ([regex]::Replace($Title.ToUpperInvariant(), '[^A-Z0-9]+', '_')).Trim('_')
    if ($n -and -not $n.StartsWith('KS_')) { return $n }
    $hex = ($Id -replace '[^0-9a-fA-F]', '')
    return 'ITEM_' + $hex.Substring(0, [Math]::Min(8, $hex.Length)).ToUpperInvariant()
}

# 로컬 사본에서 키링 항목들(macOS bw.js vaultItems 와 같은 규칙). 우선순위: keyring 폴더 > 다른 폴더(고른 순서).
#   keyring 폴더는 이름 규칙에 맞는 것만, 같은 이름이 여럿이면 빼고 알린다. 다른 폴더는 이름을 바꾸고, 겹치면 _2, _3 을 붙인다
#   @{ Items = @{ NAME = @{ Cipher; Key; Folder; Primary } }; Skipped; Dup }
function Get-KsBwItems($Vault, $Key, $Conf) {
    $sel = Get-KsBwSelectedFolders $Vault $Key $Conf
    $items = @{}
    $dup = @{}
    $skipped = 0
    $entries = New-Object Collections.Generic.List[object]
    foreach ($c in @($Vault.ciphers)) {
        if (-not $c) { continue }
        $f = $sel[[string]$c.folderId]
        if (-not $f) { continue }
        $k = $Key
        if ($c.key) { $k = Get-KsUnwrappedKey ([string]$c.key) $Key }
        $entries.Add(@{ C = $c; K = $k; F = $f; Title = (ConvertFrom-KsEncString $c.name $k) })
    }
    foreach ($e in @($entries | Where-Object { $_.F.Primary })) {
        $name = $e.Title
        if ($name.StartsWith($script:KsBwPrefix)) { $name = $name.Substring($script:KsBwPrefix.Length) }
        if ($name -cnotmatch '^[A-Z0-9_]+$' -or $name.StartsWith('KS_')) { $skipped++; continue }
        if ($items.ContainsKey($name)) { $dup[$name] = $true; continue }
        $items[$name] = @{ Cipher = $e.C; Key = $e.K; Folder = $e.F.Name; Primary = $true }
    }
    foreach ($n in @($dup.Keys)) { $items.Remove($n) }
    $others = @($entries | Where-Object { -not $_.F.Primary } | Sort-Object @{ Expression = { $_.F.Rank } }, @{ Expression = { $_.Title } }, @{ Expression = { [string]$_.C.id } })
    foreach ($e in $others) {
        $base = Get-KsDerivedName $e.Title ([string]$e.C.id)
        $name = $base
        $i = 2
        while ($items.ContainsKey($name) -or $dup.ContainsKey($name)) { $name = "${base}_$i"; $i++ }
        $items[$name] = @{ Cipher = $e.C; Key = $e.K; Folder = $e.F.Name; Primary = $false }
    }
    return @{ Items = $items; Skipped = $skipped; Dup = @($dup.Keys | Sort-Object) }
}

# keyring 폴더 밖 항목은 바꾸지 않는다
function Assert-KsWritable($It, [string]$Name) {
    if ($It -and -not $It.Primary) { throw (New-KsBwError "keyring/$Name 은 $($It.Folder) 폴더 항목이라 키링에서 바꾸지 않습니다. Bitwarden 앱에서 고치십시오." 1) }
}

# ── 잠금 해제 · 받기 ────────────────────────────────────────

# 마스터 암호로 사용자 키를 풀어 자격 증명 관리자에 두고 금고를 받는다. 결과 한 줄
function Invoke-KsBwUnlock([string]$MasterPassword) {
    if (-not $MasterPassword) { throw (New-KsBwError '마스터 암호가 비어 있습니다' 1) }
    $conf = Get-KsBwConfig
    $u = Get-KsBwUrls $conf.Server
    $vault = Get-KsBwRemoteVault $conf $u
    if (-not $vault.email -or -not $vault.userKey) { throw (New-KsBwError '금고 응답에 계정 정보가 없습니다' 1) }
    $pre = Invoke-KsHttp 'POST' "$($u.Identity)/accounts/prelogin" $null @{ email = $vault.email }
    if ($pre.Status -ne 200) { throw (New-KsBwError "KDF 설정을 받지 못했습니다 ($(Get-KsBwErrText $pre))" 1) }
    $email = [Text.Encoding]::UTF8.GetBytes(([string]$vault.email).Trim().ToLowerInvariant())
    $pwBytes = [Text.Encoding]::UTF8.GetBytes($MasterPassword)
    switch ([int]$pre.Body.kdf) {
        0 {
            $kdf = New-Object Security.Cryptography.Rfc2898DeriveBytes -ArgumentList $pwBytes, $email, ([int]$pre.Body.kdfIterations), ([Security.Cryptography.HashAlgorithmName]::SHA256)
            try { $mk = $kdf.GetBytes(32) } finally { $kdf.Dispose() }
        }
        1 {
            # Argon2id: 솔트는 이메일의 SHA-256, 메모리는 MiB 단위로 온다(ks.cs KsArgon2)
            $sha = [Security.Cryptography.SHA256]::Create()
            try { $salt = $sha.ComputeHash($email) } finally { $sha.Dispose() }
            $mk = [KsArgon2]::Hash($pwBytes, $salt, [int]$pre.Body.kdfIterations, [int]$pre.Body.kdfMemory * 1024, [int]$pre.Body.kdfParallelism)
        }
        default { throw (New-KsBwError "지원하지 않는 KDF 입니다 ($($pre.Body.kdf))" 1) }
    }
    try {
        $uk = ConvertFrom-KsEnc $vault.userKey (Get-KsStretched $mk)
    } catch {
        if ($_.Exception.Message -match 'MAC') { throw (New-KsBwError '마스터 암호가 맞지 않습니다' 5) }
        throw
    }
    $userK = Get-KsKeyFromBytes $uk
    Write-KsCred $script:KsBwKeyItem ([string]$vault.email) ([Convert]::ToBase64String($uk)) 'agent-keyring 내부 항목: Bitwarden 사용자 키'
    Save-KsBwVault $vault $userK $conf
    $n = (Get-KsBwItems (Read-KsBwVault) $userK $conf).Items.Count
    return "잠금 해제했습니다: $($vault.email) ($($conf.Folder) 폴더 항목 ${n}개)"
}

# 저장된 사용자 키로 금고를 풀 수 있는지(키 교체 확인). 못 풀면 종료 코드 4
function Assert-KsBwKey($Vault, $Key) {
    if (-not @($Vault.ciphers).Count) { return }
    $c = @($Vault.ciphers)[0]
    try { if ($c.key) { [void](Get-KsUnwrappedKey ([string]$c.key) $Key) } else { [void](ConvertFrom-KsEnc ([string]$c.name) $Key) } }
    catch { throw (New-KsBwError '저장된 사용자 키로 금고를 풀지 못했습니다(키 교체). 셋업(setup)에서 다시 잠금 해제하십시오.' 4) }
}

# 셋업 값 저장: API 키는 자격 증명 관리자, 서버 주소는 설정 파일. client_secret 이 비면 저장된 값(같은 client_id)을 쓴다
function Save-KsBwSetup([string]$Server, [string]$ClientId, [string]$ClientSecret) {
    [void](Get-KsBwUrls $Server)
    if ($ClientId -notmatch '^user\.[\w-]+$') { throw (New-KsBwError 'client_id 는 user. 으로 시작합니다' 1) }
    $old = Read-KsCred $script:KsBwApiItem
    $secret = $ClientSecret
    if (-not $secret -and $old -and $old.User -eq $ClientId) { $secret = $old.Password }
    if (-not $secret) { throw (New-KsBwError 'client_secret 을 입력하십시오' 1) }
    Write-KsCred $script:KsBwApiItem $ClientId $secret 'agent-keyring 내부 항목: Bitwarden API 키'
    # API 키가 바뀌었을 수 있으므로 저장해 둔 접근 토큰은 버린다
    Remove-KsCred $script:KsBwTokenItem
    $script:KsBwToken = $null
    $c = Read-KsBwConfigFile
    $bw = $c.bitwarden
    if (-not $bw) { $bw = [pscustomobject]@{}; $c | Add-Member -NotePropertyName bitwarden -NotePropertyValue $bw -Force }
    $bw | Add-Member -NotePropertyName server -NotePropertyValue ($Server.Trim().TrimEnd('/')) -Force
    Write-KsBwConfigFile $c
}

# ── 쓰기(온라인에서만) ──────────────────────────────────────

# 서버에 쓰기 위한 준비: 사용자 키 · 최신 금고(로컬 사본도 바꿈) · 고른 폴더 항목 · 뺀 항목 수 · 같은 이름이 여럿인 이름
function New-KsBwSession {
    $conf = Get-KsBwConfig
    $u = Get-KsBwUrls $conf.Server
    $key = Get-KsBwUserKey
    $remote = Get-KsBwRemoteVault $conf $u
    Assert-KsBwKey $remote $key
    Save-KsBwVault $remote $key $conf
    $vault = Read-KsBwVault
    $r = Get-KsBwItems $vault $key $conf
    return @{ Conf = $conf; Urls = $u; Key = $key; Vault = $vault; Items = $r.Items; Skipped = $r.Skipped; Dup = @($r.Dup) }
}

# keyring 폴더 ID. 없으면 만든다
function Get-KsBwFolderId($S) {
    foreach ($f in @($S.Vault.folders)) {
        if (-not $f) { continue }
        try { if ((ConvertFrom-KsEncString $f.name $S.Key) -ceq $S.Conf.Folder) { return $f.id } } catch { }
    }
    $res = Invoke-KsBwApi $S.Conf $S.Urls 'POST' '/folders' @{ name = (ConvertTo-KsEncString $S.Conf.Folder $S.Key) }
    if ($res.Status -ne 200 -or -not $res.Body.id) { throw (New-KsBwError "$($S.Conf.Folder) 폴더를 만들지 못했습니다 ($(Get-KsBwErrText $res))" 1) }
    return $res.Body.id
}

# 응답 객체의 필드 이름을 camelCase 로 맞춘 사전(Vaultwarden 예전 버전은 PascalCase)
function ConvertTo-KsCamel($O) {
    if ($null -eq $O) { return $null }
    if ($O -is [Array]) { return , @($O | ForEach-Object { ConvertTo-KsCamel $_ }) }
    if ($O -is [psobject] -and $O -isnot [string] -and $O -isnot [ValueType]) {
        $d = [ordered]@{}
        foreach ($p in $O.PSObject.Properties) { $d[$p.Name.Substring(0, 1).ToLowerInvariant() + $p.Name.Substring(1)] = ConvertTo-KsCamel $p.Value }
        return $d
    }
    return $O
}

# 서버의 항목 전체(다루지 않는 칸 포함). 고칠 때 다른 칸을 잃지 않게 받은 그대로 다시 보낸다
function Get-KsBwFullCipher($S, [string]$Id) {
    $res = Invoke-KsBwApi $S.Conf $S.Urls 'GET' "/ciphers/$Id"
    if ($res.Status -ne 200 -or -not $res.Body) { throw (New-KsBwError "항목을 받지 못했습니다 ($(Get-KsBwErrText $res))" 1) }
    return ConvertTo-KsCamel $res.Body
}

function Send-KsBwCipher($S, [string]$Method, [string]$Path, $Body) {
    # encryptedFor: 이 계정의 사용자 키로 암호화했음을 알린다(서버가 확인)
    $Body['encryptedFor'] = $S.Vault.userId
    $res = Invoke-KsBwApi $S.Conf $S.Urls $Method $Path $Body
    if ($res.Status -ne 200) { throw (New-KsBwError "Bitwarden 에 저장하지 못했습니다 ($(Get-KsBwErrText $res))" 1) }
}

# 항목 하나를 서버에 쓴다. 같은 이름이 있으면 고치고(다른 칸 · 항목 키 유지, 암호가 바뀌면 암호 기록에 남김), 없으면 새 항목 키로 만든다
#   고쳤으면 $true
function Write-KsBwItem($S, [string]$Name, [string]$User, [string]$Password, [string]$Site, [string]$Memo) {
    Assert-KsPlain $Name $Password
    $now = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    $old = $S.Items[$Name]
    Assert-KsWritable $old $Name
    if ($old) {
        $c = Get-KsBwFullCipher $S $old.Cipher.id
        $k = $old.Key
        $login = $c['login']
        if (-not $login) { $login = [ordered]@{} }
        $oldPw = Get-KsBwCipherPassword $old.Cipher $k
        if ($oldPw -and $oldPw -cne $Password) {
            # 칸 하나에 들어가지 않는 예전 값은 암호 기록에 남기지 않는다(기록 칸도 같은 한도)
            $h = ConvertTo-KsEncString $oldPw $k
            if ($h.Length -le $script:KsBwMaxPw) {
                $hist = @([ordered]@{ password = $h; lastUsedDate = $now }) + @($c['passwordHistory'] | Where-Object { $_ })
                $c['passwordHistory'] = @($hist | Select-Object -First 5)
            }
            $login['passwordRevisionDate'] = $now
        }
        $parts = Split-KsBwPassword $Password $k
        $login['username'] = ConvertTo-KsEncString $User $k
        Assert-KsBwLimits $User $Password $login['username'] $parts
        $login['password'] = ConvertTo-KsEncString $parts[0] $k
        # 사용자가 더한 다른 사용자 지정 칸은 그대로 두고 우리 숨김 칸만 바꾼다
        $c['fields'] = @(@($c['fields'] | Where-Object { $_ -and -not (Test-KsBwPwField $_ $k) }) + @(New-KsBwPwFields $parts $Password $k))
        $uris = @($login['uris'] | Where-Object { $_ })
        if ($Site) {
            $first = New-KsUriEntry $Site $k
            if ($uris.Count) { $first['match'] = $uris[0]['match'] }
            $login['uris'] = @($first) + @($uris | Select-Object -Skip 1)
        } else {
            $login['uris'] = @($uris | Select-Object -Skip 1)
        }
        $c['login'] = $login
        $c['notes'] = ConvertTo-KsEncString (Get-KsBwNoteText $Memo (@($parts).Count -gt 1)) $k
        $c['lastKnownRevisionDate'] = $c['revisionDate']
        # 응답의 data(고치기 전 칸을 담은 JSON)를 그대로 보내면 서버가 login · notes 대신 그 값을 써서 수정이 반영되지 않는다
        $c.Remove('data')
        Send-KsBwCipher $S 'PUT' "/ciphers/$($c['id'])" $c
        return $true
    }
    # 새 항목 키(64바이트)를 사용자 키로 감싸 두고, 칸은 항목 키로 암호화(공식 클라이언트와 같은 형식)
    $raw = Get-KsRandom 64
    $k = New-KsSymKey $raw
    $uris = @()
    if ($Site) { $uris = @(New-KsUriEntry $Site $k) }
    $parts = Split-KsBwPassword $Password $k
    $login = [ordered]@{ username = (ConvertTo-KsEncString $User $k); password = (ConvertTo-KsEncString $parts[0] $k); uris = $uris; totp = $null }
    Assert-KsBwLimits $User $Password $login['username'] $parts
    Send-KsBwCipher $S 'POST' '/ciphers' ([ordered]@{
        type = 1; folderId = (Get-KsBwFolderId $S); key = (ConvertTo-KsWrappedKey $raw $S.Key); name = (ConvertTo-KsEncString ($script:KsBwPrefix + $Name) $k)
        notes = (ConvertTo-KsEncString (Get-KsBwNoteText $Memo (@($parts).Count -gt 1)) $k); favorite = $false; reprompt = 0
        login = $login; fields = @(New-KsBwPwFields $parts $Password $k)
    })
    return $false
}

# ── 동기화(자격 증명 관리자 <-> Bitwarden, 3방향 병합) ──────

# 기준 상태의 값 해시 키(사용자 키에서 유도. 평문 대신 해시만 기준 파일에 둔다. macOS bw.js baseKey 와 같음)
function Get-KsBwBaseKey($Key) {
    $material = if ($Key.Kind -eq 'xaes') { $Key.Ks.K } else { $Key.Raw }
    return , (Get-KsHmac $material (Join-KsBytes ([Text.Encoding]::UTF8.GetBytes('agent-keyring-base')) ([byte[]]@(1))))
}

# 값 해시(사용자 이름 · 암호 · 웹사이트 · 메모). 칸마다 길이를 앞에 붙여 이어 경계가 섞이지 않게 한다
function Get-KsBwValueHash([byte[]]$Hk, $It) {
    $parts = foreach ($v in @($It.User, $It.Password, $It.Site, $It.Memo)) { $t = [string]$v; "$($t.Length):$t" }
    return [Convert]::ToBase64String((Get-KsHmac $Hk ([Text.Encoding]::UTF8.GetBytes(($parts -join '|')))))
}

# 수정 시각을 비교용 문자열로. PowerShell 7 의 ConvertFrom-Json 은 날짜 문자열을 DateTime 으로 바꾸므로 같은 형식으로 맞춘다
function ConvertTo-KsRevText($V) {
    if ($V -is [datetime]) { return $V.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fffffff'Z'") }
    return [string]$V
}

function Get-KsUtcTime($V) {
    if ($V -is [datetime]) { return $V.ToUniversalTime() }
    $t = [DateTimeOffset]::MinValue
    if ([DateTimeOffset]::TryParse([string]$V, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$t)) { return $t.UtcDateTime }
    return [datetime]::MinValue
}

# 자격 증명 관리자의 사용자 항목 맵(이름 -> 항목, 암호 포함). KS_ 와 이름 규칙에 맞지 않는 것은 뺀다. 동기화가 한 번 읽어 폴더 받기 · Bitwarden · 폴더 쓰기가 함께 쓴다.
#   Unreadable(List[string])을 주면 목록에는 있지만 값을 읽지 못한 이름을 담는다. 동기화는 이 이름을 지운 것으로 보지 않고 건드리지 않는다.
#   목록 자체를 읽지 못하면 예외(빈 목록으로 보면 모든 항목이 지워진 것으로 판정되므로)
function Get-KsLocalItems($Unreadable) {
    if ($env:KS_TEST_LIST_FAIL) { throw (New-KsBwError '자격 증명 관리자 목록을 읽지 못했습니다 (KS_TEST_LIST_FAIL)' 1) }
    $fake = @(([string]$env:KS_TEST_UNREADABLE) -split ',')
    $local = New-Object Collections.Specialized.OrderedDictionary ([StringComparer]::Ordinal)
    Assert-KsHold
    $sealed = New-Object Collections.Generic.List[object]
    foreach ($row in @(Get-KsLocalRows)) {
        if (-not $row -or -not (Test-KsName $row.Name) -or (Test-KsInternal $row.Name)) { continue }
        $it = $null
        if ($fake -cnotcontains $row.Name) { $it = Read-KsRaw $row.Name -WithPassword }
        if ($it -and $null -ne $it.Password) { $local[$row.Name] = $it; if (Test-KsSealed $it.Password) { $sealed.Add($it) } }
        elseif ($null -ne $Unreadable) { $Unreadable.Add([string]$row.Name) }
    }
    # 암호화된 값은 한 번에 푼다. 풀 수 없는 값(변조 · 잠금 설정 없음)은 읽지 못한 항목으로 본다
    if ($sealed.Count) {
        $vals = $null
        if (Test-KsLockOn) { $vals = Invoke-KsAgentValues 'open' $sealed }
        for ($i = 0; $i -lt $sealed.Count; $i++) {
            if ($null -ne $vals -and $null -ne $vals[$i]) { $sealed[$i].Password = [string]$vals[$i]; continue }
            $local.Remove([string]$sealed[$i].Name)
            if ($null -ne $Unreadable) { $Unreadable.Add([string]$sealed[$i].Name) }
        }
    }
    return , $local
}

# 읽지 못한 항목 줄
function Get-KsUnreadableLine($Names) { return "실패: 자격 증명 관리자에서 값을 읽지 못해 동기화하지 않은 항목: $($Names -join ', ') (자격 증명 관리자 확인 뒤 다시 동기화하십시오)" }

# 자격 증명 관리자 keyring/ 항목과 Bitwarden(keyring 폴더 + 고른 다른 폴더)을 맞춘다(macOS bw.js bwSync 와 같은 규칙).
#   keyring 폴더는 양방향(한쪽만 바뀌면 그쪽, 양쪽이 다르면 최근 수정 우선, 삭제는 다른 쪽이 그대로일 때만),
#   다른 폴더는 Bitwarden -> 자격 증명 관리자 읽기 전용 사본. 기준 상태는 bitwarden\base.json(항목 ID · 수정 시각 · 값 해시)
#   받아 쓴 항목은 원래 수정 시각 기록부(Book, folder.ps1)에 (쓴 직후 수정 시각, Bitwarden 수정 시각)으로 남기고, 충돌 비교에는 자격 증명 관리자 값의
#   원래 수정 시각(기록부로 구함, Get-KsEffectiveOrig)을 쓴다. 폴더에서 받은 값이 동기화가 쓴 시각이 아니라 실제로 고친 시각으로 비교되게 하기 위함이다.
#   읽기 전용 사본은 기록부에 ro 를 붙인다. 자격 증명 관리자에서 그 항목이 없어질 때까지 남아 폴더 파일로 내보내지 않게 한다(Get-KsReadOnlyNames)
#   목록에는 있지만 값을 읽지 못한 항목(Unreadable)은 받지도 올리지도 지우지도 않는다(Bitwarden 휴지통으로 옮기지 않음). 기준은 그대로 둔다.
#   기록부에 ro 가 붙은 항목(읽기 전용 사본)은 keyring 폴더에 올리지 않는다(폴더 선택을 뺀 뒤 사본이 남았거나 base.json 을 잃었을 때 개인 금고로 새지 않게).
#   Book: 기록부(고침. 파일 저장은 부른 쪽 Invoke-KsSync). Local: 같은 실행의 자격 증명 관리자 항목 맵(Get-KsLocalItems). 주면 다시 읽지 않고 받기 · 지우기 결과를 반영한다.
#   Unreadable: Local 과 함께 읽은 이름(줄은 부른 쪽이 냄). Local 을 주지 않으면 여기서 읽고, 읽지 못한 항목이 있으면 실패 줄을 내고 실패로 센다
#   결과 줄. 실패한 항목이 있으면 결과 줄을 담아 종료 코드 1 로 throw
function Invoke-KsBwSync($Book, $Local, $Unreadable) {
    if ($null -eq $Book) { $Book = New-Object Collections.Specialized.OrderedDictionary ([StringComparer]::Ordinal) }
    $s = New-KsBwSession
    $hk = Get-KsBwBaseKey $s.Key
    $bf = Get-KsBwBaseFile
    $baseItems = @{}
    if (Test-Path -LiteralPath $bf) {
        try {
            $saved = [IO.File]::ReadAllText($bf, [Text.Encoding]::UTF8) | ConvertFrom-Json
            if ([string]$saved.userId -eq [string]$s.Vault.userId -and $saved.items) {
                foreach ($p in $saved.items.PSObject.Properties) {
                    $baseItems[$p.Name] = @{ Id = [string]$p.Value.id; Rev = (ConvertTo-KsRevText $p.Value.rev); H = [string]$p.Value.h; Ro = [bool]$p.Value.ro }
                }
            }
        } catch { $baseItems = @{} }
    }
    $local = $Local
    $held = New-Object 'Collections.Generic.List[string]'
    $noted = $null -ne $local
    if ($null -ne $Unreadable) { foreach ($n in $Unreadable) { $held.Add([string]$n) } }
    if ($null -eq $local) { $local = Get-KsLocalItems $held }
    $remote = @{}
    foreach ($n in @($s.Items.Keys)) {
        $it = $s.Items[$n]
        $c = $it.Cipher
        $k = $it.Key
        $remote[$n] = [pscustomobject]@{
            User = (ConvertFrom-KsEncString $c.username $k); Password = (Get-KsBwCipherPassword $c $k); Site = (ConvertFrom-KsEncString $c.uri $k)
            Memo = (Get-KsBwCipherMemo $c $k); Rev = (ConvertTo-KsRevText $c.revisionDate); Id = [string]$c.id; Primary = [bool]$it.Primary; Folder = $it.Folder
        }
    }
    $next = @{}
    $pushed = New-Object Collections.Generic.List[string]
    $out = New-Object Collections.Generic.List[string]
    $count = @{ Up = 0; Down = 0; DelLocal = 0; DelRemote = 0; Conflict = 0; Fail = 0 }
    $pull = {
        param($n, $R, $why)
        $ok = $false
        $chk = $null
        try {
            Write-KsLocal $n $R.User $R.Password $R.Site $R.Memo
            $chk = Read-KsLocal $n -WithPassword
            $ok = [bool]$chk -and ([string]$chk.Password -ceq [string]$R.Password)
        } catch { $ok = $false }
        if ($ok) {
            # 기록부: 쓴 직후 수정 시각과 Bitwarden 수정 시각(밀리초 ISO). 읽기 전용 표시는 지우지 않는다
            $Book[$n] = New-KsLedgerEntry ([string]$chk.Modified) (ConvertTo-KsIsoMs $R.Rev) ((-not $R.Primary) -or (Test-KsLedgerRo $Book $n))
            $local[$n] = $chk
            $e = @{ Id = $R.Id; Rev = $R.Rev; H = (Get-KsBwValueHash $hk $R) }
            if (-not $R.Primary) { $e.Ro = $true }
            $next[$n] = $e
            $count.Down++
            if ($why) { $out.Add($why) }
        } else {
            $count.Fail++
            $out.Add("실패: $n 자격 증명 관리자에 쓰지 못했습니다(메모 256자 · 웹사이트 256바이트 한도)")
            if ($baseItems.ContainsKey($n)) { $next[$n] = $baseItems[$n] }
        }
    }
    $push = {
        param($n, $L, $why)
        if (Test-KsLedgerRo $Book $n) {
            $out.Add("읽기 전용 사본이라 Bitwarden $($s.Conf.Folder) 폴더에 올리지 않았습니다: $n (필요 없으면 자격 증명 관리자에서 지우십시오)")
            if ($baseItems.ContainsKey($n)) { $next[$n] = $baseItems[$n] }
            return
        }
        try {
            [void](Write-KsBwItem $s $n $L.User $L.Password $L.Site $L.Memo)
            $pushed.Add($n)
            $count.Up++
            if ($why) { $out.Add($why) }
        } catch {
            if ($_.Exception.Data -and $_.Exception.Data.Contains('KsLimit')) {
                # 값을 줄이기 전에는 다시 해도 같으므로 실패로 세지 않고 알리기만 한다
                $out.Add("Bitwarden 한도를 넘어 올리지 않았습니다: $n ($($_.Exception.Message)). 자격 증명 관리자 · 동기화 폴더에는 그대로 있습니다")
                if ($baseItems.ContainsKey($n)) { $next[$n] = $baseItems[$n] }
                return
            }
            $count.Fail++
            $out.Add("실패: $n Bitwarden 에 올리지 못했습니다 ($($_.Exception.Message))")
            if ($baseItems.ContainsKey($n)) { $next[$n] = $baseItems[$n] }
        }
    }
    if ($s.Skipped) { $out.Add("Bitwarden $($s.Conf.Folder) 폴더에서 이름 규칙(keyring/ 뒤 영문 대문자 · 숫자 · _)에 맞지 않아 뺀 항목 $($s.Skipped)개") }
    if ($s.Dup.Count) { $out.Add("Bitwarden $($s.Conf.Folder) 폴더에 같은 이름이 여럿이라 동기화하지 않은 항목: $($s.Dup -join ', ') (Bitwarden 앱에서 하나만 남기십시오)") }
    if ($held.Count -and -not $noted) {
        $out.Add((Get-KsUnreadableLine $held))
        $count.Fail++
    }
    $names = @(@($local.Keys) + @($remote.Keys) + @($baseItems.Keys) | Sort-Object -Unique)
    foreach ($n in $names) {
        $L = $local[$n]
        $R = $remote[$n]
        $B = $baseItems[$n]
        if ($held -ccontains $n) {
            # 값을 읽지 못한 항목: 받지도 올리지도 지우지도 않는다
            if ($B) { $next[$n] = $B }
            continue
        }
        if ($s.Dup -ccontains $n) {
            # 어느 항목과 맞출지 정할 수 없으므로 양쪽 모두 그대로 둔다
            if ($B) { $next[$n] = $B }
            continue
        }
        $hL = if ($L) { Get-KsBwValueHash $hk $L } else { $null }
        $hR = if ($R) { Get-KsBwValueHash $hk $R } else { $null }
        if ($R -and -not $R.Primary) {
            # 다른 폴더: 읽기 전용 사본
            if ($L -and -not ($B -and $B.Ro) -and $hL -cne $hR) { $out.Add("이름이 겹쳐 $($R.Folder) 폴더 항목을 받지 않았습니다: $n (자격 증명 관리자 항목 유지)"); continue }
            if (-not $L -or $hL -cne $hR) {
                $why = ''
                if ($L -and $B -and $B.Ro -and $hL -cne $B.H) { $why = "읽기 전용($($R.Folder)) 항목이라 Bitwarden 값으로 되돌렸습니다: $n" }
                & $pull $n $R $why
            } else {
                $next[$n] = @{ Id = $R.Id; Rev = $R.Rev; H = $hR; Ro = $true }
                # 이 판 전에 받아 둔 사본도 기록부에 ro 를 붙인다
                Set-KsLedgerRo $Book $n ([string]$L.Modified)
            }
            continue
        }
        if ($B -and $B.Ro -and -not $R) {
            # 읽기 전용 폴더에서 빠졌거나 폴더 선택에서 뺐다
            if ($L) {
                [void](Remove-KsLocal $n)
                # 지우지 못했으면 ro 표시를 남겨 폴더 파일로 내보내지 않는다
                if (-not (Read-KsLocal $n)) { $Book.Remove($n); $local.Remove($n) }
                $count.DelLocal++
            }
            continue
        }
        if ($L -and $R) {
            if ($hL -ceq $hR) { $next[$n] = @{ Id = $R.Id; Rev = $R.Rev; H = $hR }; continue }
            $lChanged = (-not $B) -or ($hL -cne $B.H)
            $rChanged = (-not $B) -or ($R.Rev -cne $B.Rev)
            if ($lChanged -and -not $rChanged) { & $push $n $L '' }
            elseif (-not $lChanged -and $rChanged) { & $pull $n $R '' }
            elseif (-not $lChanged -and -not $rChanged) {
                # 기준과 같은 수정 시각인데 서버 값이 기준 해시와 다르다: 전에 올린 수정이 서버에 반영되지 않은 것이므로 자격 증명 관리자 값을 다시 올린다
                & $push $n $L "Bitwarden 에 반영되지 않았던 수정을 다시 올렸습니다: $n"
            }
            elseif ((Get-KsUtcTime (Get-KsEffectiveOrig @{ mtime = [string]$L.Modified } $Book[$n])) -ge (Get-KsUtcTime $R.Rev)) {
                $count.Conflict++
                & $push $n $L "충돌: $n 양쪽에서 바뀌어 최근 수정(자격 증명 관리자)을 남겼습니다. Bitwarden 값은 암호 기록에 남습니다"
            } else {
                $count.Conflict++
                & $pull $n $R "충돌: $n 양쪽에서 바뀌어 최근 수정(Bitwarden)을 남겼습니다"
            }
        } elseif ($L) {
            if (-not $B) { & $push $n $L '' }
            elseif ($hL -ceq $B.H) {
                [void](Remove-KsLocal $n)
                if (-not (Read-KsLocal $n)) { $Book.Remove($n); $local.Remove($n) }
                $count.DelLocal++
            }
            else { & $push $n $L "Bitwarden 에서 지워졌지만 자격 증명 관리자에서 바뀐 항목이라 다시 올렸습니다: $n" }
        } elseif ($R) {
            if (-not $B) { & $pull $n $R '' }
            elseif ($R.Rev -ceq $B.Rev) {
                try {
                    $res = Invoke-KsBwApi $s.Conf $s.Urls 'PUT' "/ciphers/$($R.Id)/delete"
                    if ($res.Status -ne 200 -and $res.Status -ne 204) { throw (New-KsBwError (Get-KsBwErrText $res) 1) }
                    $count.DelRemote++
                } catch {
                    $count.Fail++
                    $out.Add("실패: $n Bitwarden 휴지통으로 옮기지 못했습니다 ($($_.Exception.Message))")
                    $next[$n] = $B
                }
            } else { & $pull $n $R "자격 증명 관리자에서 지워졌지만 Bitwarden 에서 바뀐 항목이라 다시 받았습니다: $n" }
        }
    }
    # 올린 항목은 새 수정 시각 · ID 로 기준을 잡는다
    if ($pushed.Count -or $count.DelRemote) {
        Save-KsBwVault (Get-KsBwRemoteVault $s.Conf $s.Urls) $s.Key $s.Conf
        $items2 = (Get-KsBwItems (Read-KsBwVault) $s.Key $s.Conf).Items
        foreach ($n in $pushed) {
            $it = $items2[$n]
            if (-not $it) { continue }
            $c2 = $it.Cipher
            $k2 = $it.Key
            $hL2 = Get-KsBwValueHash $hk $local[$n]
            $hR2 = Get-KsBwValueHash $hk ([pscustomobject]@{
                User = (ConvertFrom-KsEncString $c2.username $k2); Password = (Get-KsBwCipherPassword $c2 $k2)
                Site = (ConvertFrom-KsEncString $c2.uri $k2); Memo = (Get-KsBwCipherMemo $c2 $k2)
            })
            if ($hR2 -ceq $hL2) {
                $next[$n] = @{ Id = [string]$c2.id; Rev = (ConvertTo-KsRevText $c2.revisionDate); H = $hL2 }
                continue
            }
            # 서버가 받았다고 답했지만 값이 다르다. 기준을 서버 값으로 잡아 자격 증명 관리자 값을 그대로 두고 다음 동기화가 다시 올리게 한다
            $next[$n] = @{ Id = [string]$c2.id; Rev = (ConvertTo-KsRevText $c2.revisionDate); H = $hR2 }
            $count.Up--
            $count.Fail++
            $out.Add("실패: $n Bitwarden 에 올렸지만 값이 반영되지 않았습니다(자격 증명 관리자 값은 그대로 둠)")
        }
    }
    $items = [ordered]@{}
    foreach ($n in @($next.Keys | Sort-Object)) {
        $e = $next[$n]
        $o = [ordered]@{ id = $e.Id; rev = $e.Rev; h = $e.H }
        if ($e.Ro) { $o.ro = $true }
        $items[$n] = $o
    }
    $doc = [ordered]@{ version = 1; userId = [string]$s.Vault.userId; synced = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"); items = $items }
    [void](New-Item -ItemType Directory -Force -Path (Split-Path $bf))
    [IO.File]::WriteAllText("$bf.tmp", ($doc | ConvertTo-Json -Depth 5 -Compress), (New-Object Text.UTF8Encoding($false)))
    Move-Item -LiteralPath "$bf.tmp" -Destination $bf -Force
    # 어디에도 없는 이름은 기록부에서 뺀다(읽지 못한 항목은 남김)
    foreach ($n in @($Book.get_Keys())) { if (-not $local.Contains($n) -and -not $next.ContainsKey($n) -and $held -cnotcontains $n) { $Book.Remove($n) } }
    $out.Insert(0, "동기화했습니다: 올림 $($count.Up), 받음 $($count.Down), 자격 증명 관리자에서 지움 $($count.DelLocal), Bitwarden 휴지통 $($count.DelRemote), 충돌 $($count.Conflict), 실패 $($count.Fail) (항목 $($next.Count)개)")
    if ($count.Fail) { throw (New-KsBwError ($out -join "`n") 1) }
    foreach ($l in $out) { $l }
}

# 기준 상태의 항목 수(상태 표시용). 없으면 $null
function Get-KsBwSyncedCount {
    $bf = Get-KsBwBaseFile
    if (-not (Test-Path -LiteralPath $bf)) { return $null }
    try { return @(([IO.File]::ReadAllText($bf, [Text.Encoding]::UTF8) | ConvertFrom-Json).items.PSObject.Properties).Count } catch { return $null }
}

# 상태 줄
function Get-KsBwStatus {
    $c = Read-KsBwConfigFile
    $v = $null
    try { $v = Read-KsBwVault } catch { }
    $unlocked = [bool](Read-KsLocal $script:KsBwKeyItem)
    $server = '-'
    if ($c.bitwarden -and $c.bitwarden.server) { $server = $c.bitwarden.server }
    "서버: $server"
    "계정: $(if ($v) { $v.email } else { '-' })"
    "잠금 해제: $(if ($unlocked) { '됨' } else { '안 됨' })"
    $n = $null
    if ($unlocked) { $n = Get-KsBwSyncedCount }
    "동기화한 항목: $(if ($null -ne $n) { $n } else { '-' })"
    "마지막으로 받은 시각: $(if ($v) { ConvertTo-KsRevText $v.fetched } else { '-' })"
}

# 이 기기의 Bitwarden 연결을 끊는다(macOS bw.js disconnect 와 같음): 자격 증명 관리자의 내부 항목, 로컬 사본, 설정의 bitwarden 부분을 지운다.
#   Bitwarden 금고의 항목은 그대로 둔다. 결과 줄
function Invoke-KsBwDisconnect {
    $removed = @()
    foreach ($n in @($script:KsBwApiItem, $script:KsBwKeyItem, $script:KsBwTokenItem)) {
        if (Read-KsLocal $n) { Remove-KsCred $n; $removed += "keyring/$n" }
    }
    $script:KsBwToken = $null
    Remove-Item -LiteralPath (Get-KsBwVaultFile), (Get-KsBwBaseFile) -Force -ErrorAction SilentlyContinue
    $c = Read-KsBwConfigFile
    if ($c.PSObject.Properties['bitwarden']) { $c.PSObject.Properties.Remove('bitwarden') }
    Write-KsBwConfigFile $c
    $list = if ($removed.Count) { $removed -join ', ' } else { '없음' }
    "Bitwarden 연결을 해지했습니다. 지운 내부 항목: $list, 로컬 사본 · 기준 상태 · 설정"
    '자격 증명 관리자의 항목과 Bitwarden 금고의 항목은 그대로입니다. API 키를 더 쓰지 않으려면 Bitwarden 웹 금고에서 API 키를 교체(Rotate)하십시오.'
}

# 동기화할 폴더: keyring 을 뺀 금고의 폴더 이름(가나다순) · 지금 고른 폴더 · 다시 저장할 금고. 오프라인이면 로컬 사본 기준
function Get-KsBwFolderChoices {
    $conf = Get-KsBwConfig
    $u = Get-KsBwUrls $conf.Server
    $key = Get-KsBwUserKey
    $offline = $false
    try { $vault = Get-KsBwRemoteVault $conf $u }
    catch { if ((Get-KsErrorCode $_) -ne 2) { throw }; $vault = $null; $offline = $true }
    $folders = if ($vault) { @($vault['folders']) } else { @((Read-KsBwVault).folders) }
    $names = New-Object Collections.Generic.List[string]
    foreach ($f in $folders) {
        if (-not $f) { continue }
        try { $n = ConvertFrom-KsEncString $f.name $key } catch { continue }
        if ($n -cne $conf.Folder -and -not $names.Contains($n)) { $names.Add($n) }
    }
    $sorted = @($names | Sort-Object)
    return @{ Names = $sorted; Selected = @($conf.ExtraFolders | Where-Object { $sorted -ccontains $_ }); Primary = $conf.Folder; Vault = $vault; Key = $key; Offline = $offline }
}

# 고른 폴더를 config.json 의 extraFolders 에 쓰고 로컬 사본을 다시 저장한다. 결과 한 줄
function Set-KsBwFolders($Choices, [string[]]$Picked) {
    $c = Read-KsBwConfigFile
    $c.bitwarden | Add-Member -NotePropertyName extraFolders -NotePropertyValue @($Picked) -Force
    Write-KsBwConfigFile $c
    $conf = Get-KsBwConfig
    if ($Choices.Vault) { Save-KsBwVault $Choices.Vault $Choices.Key $conf }
    $n = (Get-KsBwItems (Read-KsBwVault) $Choices.Key $conf).Items.Count
    $note = ''
    if ($Choices.Offline) { $note = ' - 오프라인이라 저장된 사본 기준입니다. 다음 받기 때 반영됩니다.' }
    return "동기화할 폴더: $((@($conf.Folder) + @($Picked)) -join ', ') (항목 ${n}개)$note"
}

# 폴더 선택 창(Windows Forms CheckedListBox). keyring 폴더는 기본값. 결과 한 줄(한글 그대로, 창 글만 창 언어)
function Show-KsBwFolders {
    $ch = Get-KsBwFolderChoices
    if (-not $ch.Names.Count) { return "$($ch.Primary) 폴더 밖의 폴더가 없습니다." }
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $form = New-Object System.Windows.Forms.Form
    $form.Text = Get-KsText 'agent-keyring - 동기화할 Bitwarden 폴더'
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true
    $label = New-Object System.Windows.Forms.Label
    $label.Text = Get-KsText '{0} 폴더는 기본값이며 키링으로 저장 · 변경 · 삭제합니다. 다른 폴더는 읽기와 with 에만 쓰고, 이름은 대문자와 _ 로 바꾸며(github.com -> GITHUB_COM) 겹치면 keyring 폴더 · 위쪽 폴더가 우선이고 나머지는 _2, _3 을 붙입니다.' $ch.Primary
    # 안내 글 높이는 언어마다 달라 재서 정한다(최소 64)
    $size = [System.Windows.Forms.TextRenderer]::MeasureText($label.Text, $label.Font, (New-Object System.Drawing.Size(436, 1000)), [System.Windows.Forms.TextFormatFlags]::WordBreak)
    $lh = [Math]::Max($size.Height + 4, 64)
    $label.SetBounds(12, 10, 436, $lh)
    $form.Controls.Add($label)
    $ly = 16 + $lh
    $form.ClientSize = New-Object System.Drawing.Size(460, ($ly + 280))
    $list = New-Object System.Windows.Forms.CheckedListBox
    $list.CheckOnClick = $true
    $list.SetBounds(12, $ly, 436, 230)
    foreach ($n in $ch.Names) { [void]$list.Items.Add($n, ($ch.Selected -ccontains $n)) }
    $form.Controls.Add($list)
    $ok = New-Object System.Windows.Forms.Button
    $ok.Text = Get-KsText '저장'
    $ok.SetBounds(262, ($ly + 240), 90, 30)
    $ok.DialogResult = 'OK'
    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = Get-KsText '취소'
    $cancel.SetBounds(358, ($ly + 240), 90, 30)
    $cancel.DialogResult = 'Cancel'
    $form.Controls.Add($ok)
    $form.Controls.Add($cancel)
    $form.AcceptButton = $ok
    $form.CancelButton = $cancel
    $answer = $form.ShowDialog()
    $picked = @($ch.Names | Where-Object { $list.CheckedItems.Contains($_) })
    $form.Dispose()
    if ($answer -ne 'OK') { return '폴더 선택을 취소했습니다.' }
    return Set-KsBwFolders $ch $picked
}

# ── 셋업 창(키링 동기화: Bitwarden 탭 · 폴더 탭) ─────────────
# 판정(처음 탭 · 상태 줄 · 보이는 칸과 버튼 · 저장 · 칸 오류 · 해지)은 Windows Forms 형식을 쓰지 않는 함수에 두고(Invoke-KsSyncSetup 등, 리눅스 컨테이너에서 시험),
#   창(Show-KsSyncSetupForm) · 확인 창은 그 함수를 부르는 얇은 층으로 둔다.
# [저장]은 지금 탭만 처리한다(한쪽이 실패했을 때 결과 설명이 복잡해지지 않게 두 탭을 한 번에 저장하지 않음).
# 값은 이 프로세스 안에서만 쓰고 출력하지 않는다(API 키 · 폴더 키는 자격 증명 관리자, 마스터 암호 · 동기화 암호는 버림)

# 탭별 칸(창의 줄 순서)과 칸 이름(창 언어. 이 파일을 불러올 때 정함)
$script:KsSetupFields = @{ bitwarden = @('server', 'id', 'secret', 'pw'); folder = @('path', 'name', 'pass', 'confirm') }
$script:KsSetupLabels = @{ server = (Get-KsText '서버 주소'); id = 'client_id'; secret = 'client_secret'; pw = (Get-KsText '마스터 암호')
    path = (Get-KsText '폴더'); name = (Get-KsText '기기 이름'); pass = (Get-KsText '동기화 암호'); confirm = (Get-KsText '암호 확인') }
# 가리는 칸(값을 다듬지 않고 '보기' 로 평문 보기 전환)
$script:KsSetupSecret = @('secret', 'pw', 'pass', 'confirm')

# 칸이 정해진 셋업 오류(셋업 창이 그 칸 이름을 빨갛게 표시). 종료 코드 1
function New-KsSetupError([string]$Message, [string]$Field) {
    $e = New-KsBwError $Message 1
    if ($Field) { $e.Data['KsField'] = $Field }
    return $e
}

# 오류의 칸(폴더 오류 · 셋업 오류의 KsField). 없으면 ''
function Get-KsErrorField($ErrorRecord) {
    $ex = $ErrorRecord
    if ($ErrorRecord -is [Management.Automation.ErrorRecord]) { $ex = $ErrorRecord.Exception }
    while ($ex) {
        if ($ex.Data -and $ex.Data.Contains('KsField')) { return [string]$ex.Data['KsField'] }
        $ex = $ex.InnerException
    }
    return ''
}

# 웹 금고의 API 키 화면 주소(macOS bw.js apiKeyPage 와 같음). bitwarden.com · bitwarden.eu 는 vault 주소, 자체 서버는 그 주소
function Get-KsApiKeyPage([string]$Server) {
    $s = "$Server".Trim().TrimEnd('/')
    if ($s -match '^https://(?:vault\.)?bitwarden\.(com|eu)$') { $s = "https://vault.bitwarden.$($Matches[1])" }
    if (-not $s) { $s = 'https://vault.bitwarden.com' }
    return "$s/#/settings/security/security-keys"
}

# Bitwarden 탭 상태 줄: 마지막 동기화 시각(bitwarden\base.json 의 synced). 연결됐지만 기록이 없으면 "연결됨"
function Get-KsBwStatusText([bool]$On) {
    if (-not $On) { return '연결 안 됨' }
    $b = Read-KsJsonFile (Get-KsBwBaseFile)
    if ((Test-KsHas $b 'synced') -and $b['synced'] -is [string]) {
        $t = Format-KsShortTime $b['synced']
        if ($t -ne '-') { return "$t 동기화" }
    }
    return '연결됨'
}

# 셋업 창의 처음 상태. 처음 열 탭은 폴더만 연결된 PC 는 폴더, 그 밖에는 Bitwarden(서버 접속은 확인하지 않음).
#   @{ Tab; Bitwarden = @{ Connected; HasSecret; Status; Values = @{ server; id; secret; pw } }; Folder = @{ Connected; Status; Confirm(암호 확인 칸 표시); Values = @{ path; name; pass; confirm } } }
function Get-KsSyncState {
    $c = Read-KsBwConfigFile
    # 창을 여는 것만으로 승인 창이 뜨지 않게 값은 읽지 않는다
    $api = Read-KsLocal $script:KsBwApiItem
    $bwOn = [bool]($api -or (Read-KsLocal $script:KsBwKeyItem) -or (Test-Path -LiteralPath (Get-KsBwVaultFile)))
    $server = 'https://vault.bitwarden.com'
    if ($c.bitwarden -and $c.bitwarden.server) { $server = [string]$c.bitwarden.server }
    $id = ''
    if ($api) { $id = [string]$api.User }
    $f = Get-KsFolderConf
    $folderOn = [bool]$f.Path
    $st = $null
    if ($folderOn) { $st = Test-KsFolderKey }
    $path = $f.Path
    if (-not $path) { $path = Get-KsFolderDefault }
    $name = $f.Name
    if (-not $name) { $name = Get-KsHostName }
    $tab = 'bitwarden'
    if ($folderOn -and -not $bwOn) { $tab = 'folder' }
    # 알림 영역 [설정...] 과 kc.ps1 setup 을 잠금 탭으로 열 때(값 없음, 탭만 고름)
    if ($env:KS_SETUP_TAB -ceq 'lock') { $tab = 'lock' }
    return @{
        Tab = $tab
        Bitwarden = @{ Connected = $bwOn; HasSecret = [bool]$api; Status = (Get-KsBwStatusText $bwOn)
            Values = @{ server = $server; id = $id; secret = ''; pw = '' } }
        Folder = @{ Connected = $folderOn; Status = (Get-KsFolderStatusText); Confirm = ((-not $st) -and (Test-KsFolderNeedsConfirm $path))
            Values = @{ path = $path; name = $name; pass = ''; confirm = '' } }
        Lock = Get-KsLockTabState
    }
}

# 잠금 탭의 처음 상태. Values: use(잠금 사용), idle · max(@{ D; H; M } 글자), method(hello | pin), pin · pin2, exempt(이름 배열), names(고를 수 있는 항목 이름)
function Get-KsLockTabState {
    $on = Test-KsLockOn
    $broken = $false
    $conf = $null
    if ($on) { try { $conf = Read-KsLockConf } catch { $broken = $true } }
    $v = @{ use = $on; idle = @{ D = ''; H = ''; M = '' }; max = @{ D = ''; H = ''; M = '' }; method = 'hello'; pin = ''; pin2 = ''; exempt = @() }
    $status = '잠금 사용 안 함'
    if ($conf) {
        $v.idle = ConvertFrom-KsLockSeconds $conf['settings']['idleSec']
        $v.max = ConvertFrom-KsLockSeconds $conf['settings']['maxSec']
        $v.method = [string]$conf['method']
        $v.exempt = @(Get-KsLockExempt $conf)
        $status = '잠금 사용 중 (잠김)'
        try { if ((Get-KsLockState) -eq 'open') { $status = '잠금 사용 중 (열림)' } } catch { }
    } elseif ($broken) { $status = '잠금 설정을 읽을 수 없음' }
    # 폰 승인 상태 줄(phone.ps1). 잠금용 등록이 없으면 잠금 탭 [저장]에 이어 등록 창이 뜬다
    $phone = ''
    $reg = $null
    try { $reg = Get-KsPhoneReg } catch { $reg = $null }
    if ($reg) { $phone = "폰 승인: 등록됨 (패스키 $(Get-KsPhoneCredShort $reg)$(if (-not $on) { ', 임시 잠금용' }))" }
    elseif ($on) { $phone = '폰 승인: 등록 안 됨 · 저장하면 등록 화면이 이어집니다' }
    else { $phone = '폰 승인: 등록 안 됨 · 잠금을 켜고 저장하면 등록 화면이 이어집니다 (임시 잠금용: kc.ps1 phone add)' }
    # Windows Hello 를 쓸 수 없으면 선택지는 그대로 두고 "설정 필요" 로 보인다($false). 알 수 없으면 $null
    $hello = Test-KsHelloReady
    return @{ Connected = $on; Method = $v.method; Status = $status; Values = $v; Phone = $phone; HelloReady = $hello }
}

# 잠금 탭 [저장]. 켜기 · 설정 변경은 상주 프로그램이 승인(Windows Hello · 키링 PIN)을 받는다. 끄기는 확인 창(ConfirmOff)을 거친다. 결과 줄, 확인 창에서 취소하면 $null
function Save-KsSyncLock($State, [scriptblock]$ConfirmOff) {
    $v = $State.Lock.Values
    $on = Test-KsLockOn
    if (-not $v.use) {
        if (-not $on) { return '잠금은 사용 안 함 그대로입니다.' }
        if (-not [bool](@(& $ConfirmOff)[-1])) { return $null }
        return (@(Disable-KsLock) -join "`n")
    }
    $o = @{ method = $v.method; pin = $v.pin; exempt = @($v.exempt)
        idleSec = (ConvertTo-KsLockSeconds $v.idle.D $v.idle.H $v.idle.M 'idle'); maxSec = (ConvertTo-KsLockSeconds $v.max.D $v.max.H $v.max.M 'max') }
    if ($v.method -cne 'pin') {
        $o.pin = ''
        # Windows Hello 를 새로 쓰려는데 이 PC 에 설정돼 있지 않으면 상주 프로그램을 띄우기 전에 알린다(셋업 창이 Windows 설정을 연다)
        $was = $(if ($on) { [string](Read-KsLockConf)['method'] } else { '' })
        #   한 번 알린 뒤 다시 [저장]하면 확인을 건너뛰고 상주 프로그램이 Hello 키를 만들어 본다(판정이 틀려도 막히지 않게)
        if ($was -cne 'hello' -and -not $State.Lock.HelloAsked -and (Test-KsHelloReady) -eq $false) { $State.Lock.HelloAsked = $true; throw (New-KsHelloSetupError) }
    }
    elseif ([string]$v.pin -cne [string]$v.pin2) { throw (New-KsSetupError 'PIN 확인이 PIN 과 다릅니다' 'pin2') }
    if ($on) { return (@(Set-KsLock $o) -join "`n") }
    return (@(Enable-KsLock $o) -join "`n")
}

# 탭 하나의 모습(창과 시험이 같이 씀). Err = @{ Text; Field; Tab }(직전 [저장]의 실패), Values = 지금 칸 값(커서 칸 판정용).
#   @{ Fields(보이는 칸, 줄 순서); Buttons(보이는 버튼, 왼쪽부터); Status; Error(실패 사유. 실패한 탭에서만); ErrorField(빨간 칸); Focus(커서 칸) }
#   커서 칸: 실패한 칸, 없으면 처음 빈 칸, 없으면 마지막 칸(암호)
function Get-KsSetupView($State, [string]$Tab, $Err, [bool]$ConfirmShown, $Values) {
    if ($Tab -eq 'lock') {
        $buttons = @()
        if ($State.Lock.Connected) { $buttons += '키링 초기화' }
        $buttons += '닫기', '저장'
        $bad = $Err -and $Err.Text -and $Err.Tab -eq 'lock'
        return @{ Fields = @('use', 'idle', 'max', 'method', 'pin', 'pin2', 'exempt'); Buttons = $buttons; Status = [string]$State.Lock.Status
            Error = $(if ($bad) { $Err.Text } else { '' }); ErrorField = $(if ($bad) { [string]$Err.Field } else { '' }); Focus = $(if ($bad -and $Err.Field) { [string]$Err.Field } else { 'use' }) }
    }
    $fields = @($script:KsSetupFields[$Tab] | Where-Object { $_ -ne 'confirm' -or $ConfirmShown })
    $part = $State.Bitwarden
    $buttons = @('API 키 링크')
    if ($Tab -eq 'folder') { $part = $State.Folder; $buttons = @('선택...') }
    if ($part.Connected) { $buttons += '해지' }
    $buttons += '닫기', '저장'
    $text = ''
    $errField = ''
    if ($Err -and $Err.Text -and $Err.Tab -eq $Tab) {
        $text = $Err.Text
        if ($fields -contains $Err.Field) { $errField = $Err.Field }
    }
    $focus = $errField
    if (-not $focus) { $focus = $fields | Where-Object { -not [string]$Values[$_] } | Select-Object -First 1 }
    if (-not $focus) { $focus = $fields[-1] }
    return @{ Fields = $fields; Buttons = $buttons; Status = [string]$part.Status; Error = $text; ErrorField = $errField; Focus = [string]$focus }
}

# 창의 칸 글자(@{ 칸: 글자 })를 저장할 값으로: 가리지 않는 칸과 client_secret 은 앞뒤 공백을 빼고, 숨은 암호 확인 칸은 비운다.
#   @{ bitwarden = @{ server; id; secret; pw }; folder = @{ path; name; pass; confirm } }
function Get-KsSetupValues($Texts, [bool]$ConfirmShown) {
    $v = @{}
    foreach ($k in @($script:KsSetupLabels.Keys)) {
        $t = [string]$Texts[$k]
        if ($k -eq 'secret' -or $script:KsSetupSecret -notcontains $k) { $t = $t.Trim() }
        $v[$k] = $t
    }
    if (-not $ConfirmShown) { $v['confirm'] = '' }
    return @{
        bitwarden = @{ server = $v['server']; id = $v['id']; secret = $v['secret']; pw = $v['pw'] }
        folder = @{ path = $v['path']; name = $v['name']; pass = $v['pass']; confirm = $v['confirm'] }
    }
}

# 연결 직후 첫 동기화. sync.ps1 이 잠금 · last-sync.log 를 맡는다(같은 프로세스에서 실행). @{ Lines; Code }
function Invoke-KsFirstSync {
    $global:LASTEXITCODE = 0
    $out = @(& (Join-Path $PSScriptRoot 'sync.ps1') 2>&1 | ForEach-Object { "$_" })
    $code = [int]$LASTEXITCODE
    # 부른 스크립트(kc.ps1 setup · save.ps1)의 종료 코드는 바꾸지 않는다(실패는 결과 줄로 알림)
    $global:LASTEXITCODE = 0
    return @{ Lines = $out; Code = $code }
}

# 폴더 탭 [저장]. 폴더에 키링 파일이 없는데 암호 확인 칸이 숨어 있으면(경로를 직접 입력한 경우) 칸을 보이고(State.Folder.Confirm) 칸 오류로 창을 유지한다.
#   연결돼 있고 동기화 암호를 비웠으면 경로 · 기기 이름만 바꾼다(Update-KsFolder). 연결 · 변경 뒤 첫 동기화를 하고 연결 줄과 동기화 결과 줄을 모두 돌려준다(동기화가 실패해도 보이게).
#   기기 이름을 바꿨으면 폴더에 남은 예전 이름의 이 PC 파일을 지운다(Remove-KsFolderOldFile). 결과 줄(줄바꿈으로 이음)
function Save-KsSyncFolder($State) {
    $v = $State.Folder.Values
    $st = $null
    try { $st = Get-KsFolderState } catch { $st = $null }
    $oldName = (Get-KsFolderConf).Name
    $lines = New-Object Collections.Generic.List[string]
    if ($st -and -not $v.pass) {
        foreach ($l in @(Update-KsFolder $st @{ path = $v.path; name = $v.name })) { $lines.Add($l) }
    } else {
        if (-not $State.Folder.Confirm -and (Test-KsFolderNeedsConfirm $v.path)) {
            $State.Folder.Confirm = $true
            throw (New-KsSetupError '폴더에 키링 파일이 없습니다. 암호 확인을 입력하십시오.' 'confirm')
        }
        $o = @{ path = $v.path; name = $v.name; pass = $v.pass }
        if ($State.Folder.Confirm) { $o['confirm'] = $v.confirm }
        try { foreach ($l in @(Connect-KsFolder $o)) { $lines.Add($l) } } finally { $o = $null }
    }
    $s = Invoke-KsFirstSync
    foreach ($l in $s.Lines) { if ($l) { $lines.Add($l) } }
    if ($s.Code -ne 0) { $lines.Add("첫 동기화 종료 코드: $($s.Code)") }
    foreach ($l in @(Remove-KsFolderOldFile $oldName)) { $lines.Add($l) }
    return ($lines -join "`n")
}

# Bitwarden 탭 [저장]: API 키를 자격 증명 관리자에 두고 잠금을 푼 뒤 동기화할 폴더를 고른다(ChooseFolders: 결과 한 줄).
#   연결돼 있고 마스터 암호를 비웠으면 서버 주소 · client_id 가 그대로이고 사용자 키가 있을 때만 client_secret 을 갱신한다.
#   그 밖에는 아무것도 쓰기 전에 마스터 암호 칸 오류를 낸다(잠금을 다시 풀어야 함). 결과 줄
function Save-KsSyncBitwarden($State, [scriptblock]$ChooseFolders) {
    $v = $State.Bitwarden.Values
    $api0 = Read-KsCred $script:KsBwApiItem
    try { [void](Get-KsBwUrls $v.server) } catch { throw (New-KsSetupError $_.Exception.Message 'server') }
    if ($v.id -notmatch '^user\.[\w-]+$') { throw (New-KsSetupError 'client_id 는 user. 으로 시작합니다' 'id') }
    $secret = $v.secret
    if (-not $secret -and $api0 -and $api0.User -ceq $v.id) { $secret = $api0.Password }
    if (-not $secret) { throw (New-KsSetupError 'client_secret 을 입력하십시오' 'secret') }
    $server = $v.server.Trim().TrimEnd('/')
    if (-not $v.pw) {
        $c = Read-KsBwConfigFile
        $server0 = ''
        if ($c.bitwarden -and $c.bitwarden.server) { $server0 = [string]$c.bitwarden.server }
        if (-not ($api0 -and $api0.User -ceq $v.id -and $server0 -ceq $server -and (Read-KsLocal $script:KsBwKeyItem))) {
            throw (New-KsSetupError '마스터 암호를 입력하십시오' 'pw')
        }
        if ($secret -ceq $api0.Password) { return 'Bitwarden 설정은 그대로입니다.' }
        Write-KsCred $script:KsBwApiItem $v.id $secret 'agent-keyring 내부 항목: Bitwarden API 키'
        # API 키가 바뀌었으므로 저장해 둔 접근 토큰은 버린다
        Remove-KsCred $script:KsBwTokenItem
        $script:KsBwToken = $null
        return 'Bitwarden client_secret 을 바꿨습니다.'
    }
    Save-KsBwSetup $server $v.id $secret
    try {
        $res = Invoke-KsBwUnlock $v.pw
    } catch {
        # 마스터 암호 틀림(종료 코드 5)은 마스터 암호 칸
        if ((Get-KsErrorCode $_) -eq 5) { $_.Exception.Data['KsField'] = 'pw' }
        throw
    }
    # 잠금 해제에 이어 동기화할 폴더를 고른다(다른 폴더가 있을 때만 창이 뜬다)
    $folders = ''
    try { $folders = (@(& $ChooseFolders) -join "`n") } catch { $folders = "폴더 선택을 건너뛰었습니다 ($($_.Exception.Message))" }
    return "$res`n$folders"
}

# 해지 확인 창의 글(창과 시험이 같이 씀, 창 언어). Check = 폴더 탭 체크 상자 제목, CheckDefault = 체크 상자 처음 상태
function Get-KsDisconnectPrompt([string]$Tab) {
    if ($Tab -eq 'lock-off') {
        return @{ Title = (Get-KsText '키링 잠금 끄기')
            Text = (Get-KsText '키링 잠금을 끌까요?') + "`n" + (Get-KsText '승인을 받은 뒤 모든 값을 암호화 전 값으로 되돌려 자격 증명 관리자에 저장합니다.') }
    }
    if ($Tab -eq 'lock-reset') {
        return @{ Title = (Get-KsText '키링 초기화')
            Text = (Get-KsText '암호화된 항목을 모두 지우고 잠금을 끌까요?') + "`n" + (Get-KsText 'PIN 을 잊었거나 Windows Hello 를 다시 설정해 잠금을 해제할 수 없을 때만 사용합니다. 되돌릴 수 없습니다.') + "`n" +
                (Get-KsText 'Bitwarden 과 동기화 폴더 연결도 해지합니다. 동기화해 둔 항목은 다시 연결하면 받을 수 있고, 동기화하지 않은 항목은 복구할 수 없습니다.') }
    }
    if ($Tab -eq 'folder') {
        return @{ Title = (Get-KsText '폴더 동기화 해지')
            Text = (Get-KsText '폴더 동기화를 해지할까요?') + "`n" + (Get-KsText '이 PC 의 폴더 키 · 병합 기준 · 설정의 폴더 경로를 지웁니다. 자격 증명 관리자의 항목과 폴더 안의 다른 기기 파일은 그대로 남습니다.')
            Check = (Get-KsText '이 PC 파일도 폴더에서 지우기'); CheckDefault = $false }
    }
    return @{ Title = (Get-KsText 'Bitwarden 연결 해지')
        Text = (Get-KsText 'Bitwarden 연결을 해지할까요?') + "`n" + (Get-KsText '이 기기의 API 키 · 사용자 키 · 로컬 사본을 지웁니다. Bitwarden 금고의 항목은 그대로 남습니다.') + "`n" + (Get-KsText '해지하면 다시 셋업할 때까지 키링으로 항목을 읽을 수 없습니다.') }
}

# 셋업 창의 흐름(macOS bw.js cmdSetup 과 같음). 창 · 확인 창 · 폴더 선택 창은 스크립트 블록으로 받는다(Show-KsSyncSetup 은 Windows Forms, 시험은 가짜).
#   Ask: param($State, $Err) -> @{ Tab; Action = save | cancel | disconnect; Values(Get-KsSetupValues 모양); ConfirmShown }
#   잠금 탭의 [키링 초기화]는 Action = reset. ConfirmLockOff(잠금 끄기) · ConfirmReset(초기화): -> $true | $false
#   ConfirmFolder: -> $null(취소) | @{ RemoveFile }, ConfirmBitwarden: -> $true | $false, ChooseFolders: -> 결과 한 줄
#   [저장]이 실패하면 이유를 창에 보여 주고(칸이 정해진 실패는 그 칸) 다시 받는다. 다시 받을 암호 칸은 비운다(마스터 암호는 늘, 동기화 암호 · 암호 확인은 그 칸이 틀렸을 때).
#   확인 창에서 취소하면 셋업 창으로 돌아온다. 결과 줄, 닫으면 $null
#   RegisterPhone: 잠금을 켜거나 바꿔 저장한 뒤 잠금용 폰 승인이 없으면 부른다 -> 결과 한 줄. OpenHelloSettings: Windows Hello 가 설정돼 있지 않을 때 Windows 설정을 연다
function Invoke-KsSyncSetup([scriptblock]$Ask, [scriptblock]$ConfirmFolder, [scriptblock]$ConfirmBitwarden, [scriptblock]$ChooseFolders, [scriptblock]$ConfirmLockOff = { $false }, [scriptblock]$ConfirmReset = { $false },
    [scriptblock]$RegisterPhone = { $null }, [scriptblock]$OpenHelloSettings = { }) {
    $state = Get-KsSyncState
    $err = @{ Text = ''; Field = ''; Tab = '' }
    while ($true) {
        # 창 코드가 실수로 파이프라인에 낸 값이 섞여도 마지막 값(결과)만 쓴다
        $r = @(& $Ask $state $err)[-1]
        $state.Tab = $r.Tab
        $state.Bitwarden.Values = $r.Values.bitwarden
        $state.Folder.Values = $r.Values.folder
        if ($r.Values.lock) { $state.Lock.Values = $r.Values.lock }
        $state.Folder.Confirm = [bool]$r.ConfirmShown
        $err = @{ Text = ''; Field = ''; Tab = '' }
        if ($r.Action -eq 'cancel') { return $null }
        if ($r.Action -eq 'disconnect') {
            if ($r.Tab -eq 'folder') {
                $c = @(& $ConfirmFolder)[-1]
                if ($c) { return ((Disconnect-KsFolder -RemoveFile:([bool]$c.RemoveFile)) -join "`n") }
            } elseif ([bool](@(& $ConfirmBitwarden)[-1])) {
                return ((Invoke-KsBwDisconnect) -join "`n")
            }
            continue
        }
        try {
            if ($r.Tab -eq 'lock') {
                if ($r.Action -eq 'reset') {
                    if ([bool](@(& $ConfirmReset)[-1])) { return (@(Reset-KsLock) -join "`n") }
                    continue
                }
                $out = Save-KsSyncLock $state $ConfirmLockOff
                if ($null -eq $out) { continue }
                # 잠금용 폰 승인이 없으면 등록 창을 잇는다(방금 받은 승인으로 마스터 키를 감쌈, 승인을 다시 받지 않음)
                if ($state.Lock.Values.use -and (Test-KsLockOn) -and $null -eq (Get-KsPhoneReg)) {
                    $ph = @(& $RegisterPhone)[-1]
                    if ($ph) { $out = "$out`n$ph" }
                }
                return $out
            }
            # 연결 정보도 잠금으로 암호화하므로 저장 전에 승인을 받는다
            Assert-KsReady
            if ($r.Tab -eq 'folder') { return (Save-KsSyncFolder $state) }
            return (Save-KsSyncBitwarden $state $ChooseFolders)
        } catch {
            $err = @{ Text = (Get-KsInnerMessage $_); Field = (Get-KsErrorField $_); Tab = $r.Tab }
            if (Test-KsHelloSetupError $_) { try { & $OpenHelloSettings } catch { } }
            if ($r.Tab -eq 'lock') { if ($err.Field -like 'pin*') { $state.Lock.Values.pin = ''; $state.Lock.Values.pin2 = '' } }
            elseif ($r.Tab -eq 'bitwarden') { $state.Bitwarden.Values.pw = '' }
            elseif ($err.Field -eq 'pass') { $state.Folder.Values.pass = ''; $state.Folder.Values.confirm = '' }
            elseif ($err.Field -eq 'confirm') { $state.Folder.Values.confirm = '' }
        }
    }
}

# ── 셋업 창 화면(Windows Forms) ─────────────────────────────

# 칸 한 줄(이름 · 입력 칸, 가리는 칸은 오른쪽 '보기')을 Page 의 Y 위치에 둔다. 이름 칸 너비는 Ui.LabelWidth. Ui.Labels · Inputs · Rows 에 넣는다
function Add-KsSetupRow($Ui, $Page, [string]$Key, [int]$Y, [int]$Width) {
    $l = New-Object System.Windows.Forms.Label
    $l.Text = $script:KsSetupLabels[$Key]
    $l.SetBounds(8, $Y + 3, $Ui.LabelWidth, 20)
    $x = 12 + $Ui.LabelWidth
    $t = New-Object System.Windows.Forms.TextBox
    $t.SetBounds($x, $Y, $Width, 22)
    $Page.Controls.Add($l)
    $Page.Controls.Add($t)
    $row = @($l, $t)
    if ($script:KsSetupSecret -contains $Key) {
        $t.UseSystemPasswordChar = $true
        $cb = New-Object System.Windows.Forms.CheckBox
        $cb.Text = Get-KsText '보기'
        $cb.Tag = $t
        $cb.SetBounds($x + $Width + 6, $Y, 56, 22)
        $cb.Add_CheckedChanged({ param($s, $e) $s.Tag.UseSystemPasswordChar = -not $s.Checked })
        $Page.Controls.Add($cb)
        $row += $cb
    }
    $Ui.Labels[$Key] = $l
    $Ui.Inputs[$Key] = $t
    $Ui.Rows[$Key] = $row
}

# 암호 확인 칸을 보이거나 숨긴다. 숨기면 값을 비운다
function Set-KsSetupConfirm($Ui, [bool]$Show) {
    $Ui.ConfirmShown = $Show
    foreach ($c in $Ui.Rows['confirm']) { $c.Visible = $Show }
    if (-not $Show) { $Ui.Inputs['confirm'].Text = '' }
}

# 지금 칸 글자 @{ 칸: 글자 }
function Get-KsSetupTexts($Ui) {
    $texts = @{}
    foreach ($k in @($Ui.Inputs.Keys)) { $texts[$k] = $Ui.Inputs[$k].Text }
    return $texts
}

# 탭 전환: 해지 버튼(지금 탭이 연결된 경우만)을 맞추고 커서를 둔다(Get-KsSetupView)
function Update-KsSetupTab($Ui) {
    $Ui.Tab = @('bitwarden', 'folder', 'lock')[$Ui.Tabs.SelectedIndex]
    $view = Get-KsSetupView $Ui.State $Ui.Tab $Ui.Err $Ui.ConfirmShown (Get-KsSetupTexts $Ui)
    $Ui.Off.Visible = $view.Buttons -contains '해지'
    $Ui.Reset.Visible = $view.Buttons -contains '키링 초기화'
    if ($Ui.Tab -eq 'lock') { $Ui.Form.ActiveControl = $Ui.Lock[$view.Focus]; return }
    $Ui.Form.ActiveControl = $Ui.Inputs[$view.Focus]
}

# ── 잠금 탭 화면 ────────────────────────────────────────────

# 칸을 쓸 수 있는지 맞춘다: 잠금 사용이 꺼져 있으면 모두, 키링 PIN 이 아니면 PIN 칸을 쓸 수 없다
function Update-KsLockTab($Ui) {
    $k = $Ui.Lock
    $on = $k.use.Checked
    foreach ($c in @($k.Times) + @($k.method, $k.byPin, $k.exempt)) { $c.Enabled = $on }
    foreach ($c in @($k.pin, $k.pin2)) { $c.Enabled = $on -and $k.byPin.Checked }
}

# 잠금 탭의 칸을 Page 의 Y 위치부터 놓는다. 다음 Y 를 돌려준다
function Add-KsLockRows($Ui, $Page, [int]$Y, $View) {
    $v = $Ui.State.Lock.Values
    $lw = $Ui.LabelWidth
    $x = 12 + $lw
    $k = @{ Times = @(); Picked = @($v.exempt) }
    $Ui.Lock = $k
    $label = {
        param([string]$Text, [string]$Field, [int]$At)
        $l = New-Object System.Windows.Forms.Label
        $l.Text = $Text
        $l.SetBounds(8, $At + 3, $lw, 20)
        if ($Field -and $View.ErrorField -eq $Field) { $l.ForeColor = [System.Drawing.Color]::Firebrick }
        $Page.Controls.Add($l)
    }
    $use = New-Object System.Windows.Forms.CheckBox
    $use.Text = Get-KsText '잠금 사용'
    $use.Checked = [bool]$v.use
    $use.SetBounds($x, $Y, 330, 22)
    $use.Tag = $Ui
    $Page.Controls.Add($use)
    $k.use = $use
    $Y += 30
    foreach ($f in @('idle', 'max')) {
        & $label $(if ($f -eq 'idle') { Get-KsText '마지막 사용 후' } else { Get-KsText '최대 유지' }) $f $Y
        $tx = $x
        foreach ($p in @('D', 'H', 'M')) {
            $t = New-Object System.Windows.Forms.TextBox
            $t.Text = [string]$v[$f][$p]
            $t.TextAlign = 'Right'
            $t.SetBounds($tx, $Y, 44, 22)
            $u = New-Object System.Windows.Forms.Label
            $u.Text = $(if ($p -eq 'D') { Get-KsText '일' } elseif ($p -eq 'H') { Get-KsText '시간' } else { Get-KsText '분' })
            $u.SetBounds($tx + 47, $Y + 3, 50, 20)
            $Page.Controls.Add($t)
            $Page.Controls.Add($u)
            $k["$f$p"] = $t
            $k.Times += $t
            $tx += 100
        }
        $k[$f] = $k["${f}D"]
        $Y += 30
    }
    & $label (Get-KsText '승인 방식') 'method' $Y
    $hello = New-Object System.Windows.Forms.RadioButton
    # Hello 가 설정돼 있지 않아도 고를 수 있게 두고 "설정 필요" 를 붙인다([저장]하면 Windows 설정을 연다)
    $hello.Text = $(if ($Ui.State.Lock.HelloReady -eq $false) { Get-KsText 'Windows Hello (설정 필요)' } else { 'Windows Hello' })
    $hello.Checked = $v.method -cne 'pin'
    $hello.SetBounds($x, $Y, 130, 22)
    $byPin = New-Object System.Windows.Forms.RadioButton
    $byPin.Text = Get-KsText '키링 PIN'
    $byPin.Checked = $v.method -ceq 'pin'
    $byPin.SetBounds($x + 136, $Y, 150, 22)
    $byPin.Tag = $Ui
    $Page.Controls.Add($hello)
    $Page.Controls.Add($byPin)
    $k.method = $hello
    $k.byPin = $byPin
    $Y += 30
    foreach ($f in @('pin', 'pin2')) {
        & $label $(if ($f -eq 'pin') { Get-KsText '키링 PIN' } else { Get-KsText 'PIN 확인' }) $f $Y
        $t = New-Object System.Windows.Forms.TextBox
        $t.UseSystemPasswordChar = $true
        $t.Text = [string]$v[$f]
        $t.SetBounds($x, $Y, 140, 22)
        $Page.Controls.Add($t)
        $k[$f] = $t
        if ($f -eq 'pin') {
            $h = New-Object System.Windows.Forms.Label
            $h.Text = $(if ($Ui.State.Lock.Connected -and $Ui.State.Lock.Method -ceq 'pin') { Get-KsText '바꿀 때만 입력' } else { Get-KsText '숫자 8자리 이상' })
            $h.ForeColor = [System.Drawing.SystemColors]::GrayText
            $h.SetBounds($x + 148, $Y + 3, 190, 20)
            $Page.Controls.Add($h)
        }
        $Y += 30
    }
    & $label (Get-KsText '잠금 제외') '' $Y
    $b = New-Object System.Windows.Forms.Button
    $b.Text = Get-KsText '선택...'
    $b.SetBounds($x, $Y - 1, 80, 24)
    $b.Tag = $Ui
    $n = New-Object System.Windows.Forms.Label
    $n.Text = Get-KsText '{0}개' @($k.Picked).Count
    $n.SetBounds($x + 88, $Y + 3, 200, 20)
    $k.Num = $n
    $b.Add_Click({
        param($s, $e)
        $u = $s.Tag
        $got = Show-KsExemptForm $u.Form $u.Lock.Picked
        if ($null -eq $got) { return }
        $u.Lock.Picked = @($got.Names)
        $u.Lock.Num.Text = Get-KsText '{0}개' @($got.Names).Count
    })
    $Page.Controls.Add($b)
    $Page.Controls.Add($n)
    $k.exempt = $b
    $Y += 30
    # 폰 승인 상태 줄(칸 없음. 등록은 [저장]에 이어 뜨는 창에서)
    $ph = New-Object System.Windows.Forms.Label
    $ph.Text = Get-KsText ([string]$Ui.State.Lock.Phone)
    $ph.ForeColor = [System.Drawing.SystemColors]::GrayText
    $ph.SetBounds(8, $Y + 3, (452 + $lw - 100), 20)
    $Page.Controls.Add($ph)
    $Y += 26
    $use.Add_CheckedChanged({
        param($s, $e)
        $u = $s.Tag
        # 켤 때 시간 칸이 모두 비어 있으면 권장값(마지막 사용 후 15분, 최대 유지 4시간)을 채운다
        if ($s.Checked -and -not @($u.Lock.Times | Where-Object { $_.Text.Trim() }).Count) { $u.Lock.idleM.Text = '15'; $u.Lock.maxH.Text = '4' }
        Update-KsLockTab $u
    })
    $byPin.Add_CheckedChanged({ param($s, $e) Update-KsLockTab $s.Tag })
    Update-KsLockTab $Ui
    return $Y
}

# 잠금 탭의 지금 칸 값(Get-KsLockTabState 의 Values 와 같은 모양)
function Get-KsLockTabValues($Ui) {
    $k = $Ui.Lock
    return @{ use = $k.use.Checked; idle = @{ D = $k.idleD.Text; H = $k.idleH.Text; M = $k.idleM.Text }; max = @{ D = $k.maxD.Text; H = $k.maxH.Text; M = $k.maxM.Text }
        method = $(if ($k.byPin.Checked) { 'pin' } else { 'hello' }); pin = $k.pin.Text; pin2 = $k.pin2.Text; exempt = @($k.Picked) }
}

# 잠금 제외 항목 선택 창. 취소하면 $null, 확인이면 @{ Names }
function Show-KsExemptForm($Owner, $Picked) {
    $form = New-Object System.Windows.Forms.Form
    $form.Text = Get-KsText '잠금 제외 항목'
    $form.StartPosition = 'CenterParent'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.ClientSize = New-Object System.Drawing.Size(380, 372)
    $l = New-Object System.Windows.Forms.Label
    $l.Text = Get-KsText '고른 항목은 암호화하지 않고, 잠겨 있어도 승인 없이 사용합니다.'
    $l.SetBounds(12, 10, 356, 34)
    $list = New-Object System.Windows.Forms.CheckedListBox
    $list.CheckOnClick = $true
    $list.SetBounds(12, 48, 356, 272)
    foreach ($it in @(Get-KsList)) { [void]$list.Items.Add([string]$it.Name, (@($Picked) -ccontains $it.Name)) }
    $ok = New-Object System.Windows.Forms.Button
    $ok.Text = Get-KsText '확인'
    $ok.SetBounds(182, 332, 90, 30)
    $ok.DialogResult = 'OK'
    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = Get-KsText '취소'
    $cancel.SetBounds(278, 332, 90, 30)
    $cancel.DialogResult = 'Cancel'
    foreach ($c in @($l, $list, $ok, $cancel)) { $form.Controls.Add($c) }
    $form.AcceptButton = $ok
    $form.CancelButton = $cancel
    try {
        if ($form.ShowDialog($Owner) -ne [System.Windows.Forms.DialogResult]::OK) { return $null }
        return @{ Names = @($list.CheckedItems | ForEach-Object { [string]$_ }) }
    } finally { $form.Dispose() }
}

# 셋업 창(키링 동기화)을 한 번 띄운다. 위쪽 TabControl(Bitwarden · 폴더)의 탭마다 실패 사유(그 탭이 실패했을 때) · 칸 · 상태 줄을 두고,
#   아래 버튼 줄은 왼쪽 해지(지금 탭이 연결된 경우만), 오른쪽 닫기 · 저장(Enter 는 저장, Esc 는 닫기). 창 안에 안내 글은 두지 않는다.
#   Bitwarden 탭 위쪽 링크는 서버 주소 칸에 맞는 웹 금고의 API 키 화면을 연다. 폴더 칸 옆 선택... 은 FolderBrowserDialog 를 열고, 고른 뒤 암호 확인 칸 표시를 다시 판정한다.
#   Invoke-KsSyncSetup 의 Ask. 결과 @{ Tab; Action; Values; ConfirmShown }
function Show-KsSyncSetupForm($State, $Err) {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $ui = @{ State = $State; Err = $Err; Labels = @{}; Inputs = @{}; Rows = @{}; Statuses = @{}; ConfirmShown = [bool]$State.Folder.Confirm; Tab = $State.Tab }
    $form = New-Object System.Windows.Forms.Form
    $form.Text = Get-KsText '키링 동기화'
    # 칸 이름 너비: 가장 긴 이름에 맞춘다(최소 100. 영문 "Confirm password" 등이 잘리지 않게, 글꼴은 칸 이름과 같은 창 기본 글꼴).
    #   늘어난 만큼($wide) 칸 · 버튼을 오른쪽으로 옮기고 창을 넓힌다
    $lw = 100
    foreach ($n in @($script:KsSetupLabels.Values)) { $lw = [Math]::Max($lw, [System.Windows.Forms.TextRenderer]::MeasureText([string]$n, $form.Font).Width + 6) }
    $ui.LabelWidth = $lw
    $wide = $lw - 100
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true
    $ui.Form = $form
    $tabs = New-Object System.Windows.Forms.TabControl
    $ui.Tabs = $tabs
    $pages = @{}
    $heights = @{}
    foreach ($tab in @('bitwarden', 'folder', 'lock')) {
        $page = New-Object System.Windows.Forms.TabPage
        $page.Text = $(if ($tab -eq 'folder') { Get-KsText '폴더' } elseif ($tab -eq 'lock') { Get-KsText '잠금' } else { 'Bitwarden' })
        $page.UseVisualStyleBackColor = $true
        $tabs.TabPages.Add($page)
        $pages[$tab] = $page
        $view = Get-KsSetupView $State $tab $Err $true @{}
        $y = 10
        if ($view.Error) {
            # 실패 사유: 실패한 탭 위쪽에 빨간 글자. 다른 코드에서 온 한글 메시지라 보일 때 창 언어로 바꾼다(patterns)
            $note = New-Object System.Windows.Forms.Label
            $note.Text = Get-KsText $view.Error
            $note.ForeColor = [System.Drawing.Color]::Firebrick
            # 긴 사유(경로 · .NET 메시지)는 줄을 바꿔 다 보이게 높이를 잰다(최대 5줄 정도)
            $size = [System.Windows.Forms.TextRenderer]::MeasureText($note.Text, $note.Font, (New-Object System.Drawing.Size((452 + $wide), 1000)), [System.Windows.Forms.TextFormatFlags]::WordBreak)
            $h = [Math]::Min([Math]::Max($size.Height + 4, 20), 80)
            $note.SetBounds(8, $y, (452 + $wide), $h)
            $page.Controls.Add($note)
            $y += $h + 6
        }
        if ($tab -eq 'bitwarden') {
            $link = New-Object System.Windows.Forms.LinkLabel
            $link.Text = Get-KsText 'Bitwarden 웹 금고에서 API 키 보기 (설정 > 보안 > 키)'
            $link.SetBounds((8 + $lw), $y, 350, 20)
            $link.Tag = $ui
            $link.Add_LinkClicked({ param($s, $e) try { Start-Process (Get-KsApiKeyPage $s.Tag.Inputs['server'].Text) } catch { } })
            $page.Controls.Add($link)
            $y += 26
            foreach ($k in $script:KsSetupFields[$tab]) {
                $w = 346
                if ($script:KsSetupSecret -contains $k) { $w = 286 }
                Add-KsSetupRow $ui $page $k $y $w
                $y += 30
            }
            # 연결된 경우만: 동기화 폴더 [선택...] 으로 동기화할 Bitwarden 폴더 선택 창을 연다(고르면 바로 저장). 결과는 이 탭의 상태 줄에
            if ($State.Bitwarden.Connected) {
                $fl = New-Object System.Windows.Forms.Label
                $fl.Text = Get-KsText '동기화 폴더'
                $fl.SetBounds(8, $y + 3, $lw, 20)
                $page.Controls.Add($fl)
                $fb = New-Object System.Windows.Forms.Button
                $fb.Text = Get-KsText '선택...'
                $fb.SetBounds((12 + $lw), ($y - 1), 80, 24)
                $fb.Tag = $ui
                $fb.Add_Click({
                    param($s, $e)
                    $u = $s.Tag
                    try { $msg = [string](@(Show-KsBwFolders) | Select-Object -First 1) } catch { $msg = "폴더 선택을 건너뛰었습니다 ($($_.Exception.Message))" }
                    $u.Statuses['bitwarden'].Text = Get-KsText $msg
                })
                $page.Controls.Add($fb)
                $y += 30
            }
        } elseif ($tab -eq 'lock') {
            $y = Add-KsLockRows $ui $page $y $view
        } else {
            Add-KsSetupRow $ui $page 'path' $y 262
            $pick = New-Object System.Windows.Forms.Button
            $pick.Text = Get-KsText '선택...'
            $pick.SetBounds((380 + $wide), ($y - 1), 80, 24)
            $pick.Tag = $ui
            $pick.Add_Click({
                param($s, $e)
                $u = $s.Tag
                $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
                try {
                    $dlg.ShowNewFolderButton = $true
                    try { $p = Resolve-KsFolderInput $u.Inputs['path'].Text; if ([IO.Directory]::Exists($p)) { $dlg.SelectedPath = $p } } catch { }
                    if ($dlg.ShowDialog($u.Form) -eq [System.Windows.Forms.DialogResult]::OK) {
                        $u.Inputs['path'].Text = $dlg.SelectedPath
                        Set-KsSetupConfirm $u (Test-KsFolderNeedsConfirm $dlg.SelectedPath)
                    }
                } catch {
                    [void][System.Windows.Forms.MessageBox]::Show((Get-KsText $_.Exception.Message), (Get-KsText '키링 동기화'))
                } finally {
                    $dlg.Dispose()
                }
            })
            $page.Controls.Add($pick)
            $y += 30
            Add-KsSetupRow $ui $page 'name' $y 346
            $y += 30
            foreach ($k in @('pass', 'confirm')) {
                Add-KsSetupRow $ui $page $k $y 286
                $y += 30
            }
        }
        # 상태 줄(Get-KsSyncState 의 한글)도 보일 때 창 언어로(patterns)
        $status = New-Object System.Windows.Forms.Label
        $status.Text = Get-KsText $view.Status
        $status.ForeColor = [System.Drawing.SystemColors]::GrayText
        $status.SetBounds(8, $y + 6, (452 + $wide), 20)
        $page.Controls.Add($status)
        $ui.Statuses[$tab] = $status
        $heights[$tab] = $y + 34
    }
    $pageHeight = [Math]::Max([Math]::Max($heights['bitwarden'], $heights['folder']), $heights['lock'])
    $tabs.SetBounds(12, 12, (476 + $wide), $pageHeight + 28)
    $form.Controls.Add($tabs)
    # 칸 값과 빨간 칸 이름(직전 [저장]이 실패한 칸)
    foreach ($k in @($State.Bitwarden.Values.Keys)) { $ui.Inputs[$k].Text = [string]$State.Bitwarden.Values[$k] }
    foreach ($k in @($State.Folder.Values.Keys)) { $ui.Inputs[$k].Text = [string]$State.Folder.Values[$k] }
    $first = Get-KsSetupView $State $State.Tab $Err $true @{}
    if ($first.ErrorField -and $State.Tab -ne 'lock') { $ui.Labels[$first.ErrorField].ForeColor = [System.Drawing.Color]::Firebrick }
    Set-KsSetupConfirm $ui $ui.ConfirmShown
    # 버튼 줄: 해지는 잘못 누르지 않게 저장 버튼과 떨어진 왼쪽
    $by = $tabs.Bottom + 10
    $ok = New-Object System.Windows.Forms.Button
    $ok.Text = Get-KsText '저장'
    $ok.SetBounds((398 + $wide), $by, 90, 30)
    $ok.DialogResult = 'OK'
    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = Get-KsText '닫기'
    $cancel.SetBounds((302 + $wide), $by, 90, 30)
    $cancel.DialogResult = 'Cancel'
    $off = New-Object System.Windows.Forms.Button
    $off.Text = Get-KsText '해지'
    $off.SetBounds(12, $by, 90, 30)
    $off.DialogResult = 'Abort'
    $ui.Off = $off
    # 잠금 탭의 [키링 초기화](잠금을 쓸 때만 보임)
    $reset = New-Object System.Windows.Forms.Button
    $reset.Text = Get-KsText '키링 초기화'
    $reset.SetBounds(12, $by, 110, 30)
    $reset.DialogResult = 'Retry'
    $ui.Reset = $reset
    $form.Controls.Add($reset)
    $form.Controls.Add($ok)
    $form.Controls.Add($cancel)
    $form.Controls.Add($off)
    $form.AcceptButton = $ok
    $form.CancelButton = $cancel
    $form.ClientSize = New-Object System.Drawing.Size((500 + $wide), ($by + 42))
    if ($State.Tab -eq 'folder') { $tabs.SelectedIndex = 1 } elseif ($State.Tab -eq 'lock') { $tabs.SelectedIndex = 2 }
    Update-KsSetupTab $ui
    $tabs.Tag = $ui
    $tabs.Add_SelectedIndexChanged({ param($s, $e) Update-KsSetupTab $s.Tag })
    $answer = $form.ShowDialog()
    $values = Get-KsSetupValues (Get-KsSetupTexts $ui) $ui.ConfirmShown
    $values.lock = Get-KsLockTabValues $ui
    $result = @{ Tab = $ui.Tab; Values = $values; ConfirmShown = $ui.ConfirmShown; Action = 'cancel' }
    if ($answer -eq [System.Windows.Forms.DialogResult]::OK) { $result.Action = 'save' }
    elseif ($answer -eq [System.Windows.Forms.DialogResult]::Abort) { $result.Action = 'disconnect' }
    elseif ($answer -eq [System.Windows.Forms.DialogResult]::Retry) { $result.Action = 'reset' }
    $ui.Lock.pin.Text = ''
    $ui.Lock.pin2.Text = ''
    foreach ($t in @($ui.Inputs.Values)) { $t.Text = '' }
    $form.Dispose()
    return $result
}

# 폴더 동기화 해지 확인 창. 체크 상자(기본 해제)로 폴더의 이 PC 파일도 지울지 고른다(folder-disconnect --remove-file). 취소하면 $null, 해지면 @{ RemoveFile }
function Show-KsFolderDisconnectConfirm {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $p = Get-KsDisconnectPrompt 'folder'
    $form = New-Object System.Windows.Forms.Form
    $form.Text = $p.Title
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true
    $label = New-Object System.Windows.Forms.Label
    $label.Text = $p.Text
    $size = [System.Windows.Forms.TextRenderer]::MeasureText($p.Text, $label.Font, (New-Object System.Drawing.Size(396, 1000)), [System.Windows.Forms.TextFormatFlags]::WordBreak)
    $h = [Math]::Max($size.Height + 4, 40)
    $label.SetBounds(12, 12, 396, $h)
    $box = New-Object System.Windows.Forms.CheckBox
    $box.Text = $p.Check
    $box.Checked = $p.CheckDefault
    $box.SetBounds(12, 20 + $h, 396, 22)
    $by = 52 + $h
    $form.ClientSize = New-Object System.Drawing.Size(420, ($by + 40))
    $ok = New-Object System.Windows.Forms.Button
    $ok.Text = Get-KsText '해지'
    $ok.SetBounds(222, $by, 90, 30)
    $ok.DialogResult = 'OK'
    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = Get-KsText '취소'
    $cancel.SetBounds(318, $by, 90, 30)
    $cancel.DialogResult = 'Cancel'
    $form.Controls.Add($label)
    $form.Controls.Add($box)
    $form.Controls.Add($ok)
    $form.Controls.Add($cancel)
    $form.AcceptButton = $ok
    $form.CancelButton = $cancel
    $answer = $form.ShowDialog()
    $remove = $box.Checked
    $form.Dispose()
    if ($answer -ne [System.Windows.Forms.DialogResult]::OK) { return $null }
    return @{ RemoveFile = $remove }
}

# Bitwarden 연결 해지 확인 창. 해지면 $true
function Show-KsBwDisconnectConfirm {
    Add-Type -AssemblyName System.Windows.Forms
    $p = Get-KsDisconnectPrompt 'bitwarden'
    $sure = [System.Windows.Forms.MessageBox]::Show($p.Text, $p.Title, 'OKCancel', 'Warning')
    return ($sure -eq [System.Windows.Forms.DialogResult]::OK)
}

# 잠금 끄기(lock-off) · 키링 초기화(lock-reset) 확인 창. 기본 버튼은 취소. 확인이면 $true
function Show-KsLockConfirm([string]$Kind) {
    Add-Type -AssemblyName System.Windows.Forms
    $p = Get-KsDisconnectPrompt $Kind
    $owner = New-Object System.Windows.Forms.Form
    $owner.TopMost = $true
    try { $sure = [System.Windows.Forms.MessageBox]::Show($owner, $p.Text, $p.Title, 'OKCancel', 'Warning', 'Button2') } finally { $owner.Dispose() }
    return ($sure -eq [System.Windows.Forms.DialogResult]::OK)
}

# 키링 삭제 준비 확인 창. 'settings'(동기화 연결 정보 · 설정도 지움) · 'keep'(남김, 기본) · 'cancel'
function Show-KsUninstallConfirm {
    Add-Type -AssemblyName System.Windows.Forms
    $text = (Get-KsText '동기화 연결 정보와 설정도 지울까요?') + "`n`n" + (Get-KsText '저장한 항목은 자격 증명 관리자에 그대로 남고, 다시 설치하면 이어서 쓸 수 있습니다.') + "`n" +
        (Get-KsText '[예] 지우기, [아니요] 남기기, [취소] 그만두기')
    if (Test-KsLockOn) {
        $text = (Get-KsText '키링 잠금을 먼저 끕니다. 승인을 받은 뒤 모든 값을 암호화 전 값으로 되돌립니다.') + "`n" +
            (Get-KsText '다른 에이전트에도 키링을 설치해 쓰고 있으면 그쪽의 잠금도 함께 풀립니다.') + "`n`n" + $text
    }
    $owner = New-Object System.Windows.Forms.Form
    $owner.TopMost = $true
    try { $r = [System.Windows.Forms.MessageBox]::Show($owner, $text, (Get-KsText '키링 삭제 준비'), 'YesNoCancel', 'Question', 'Button2') } finally { $owner.Dispose() }
    if ($r -eq [System.Windows.Forms.DialogResult]::Yes) { return 'settings' }
    if ($r -eq [System.Windows.Forms.DialogResult]::No) { return 'keep' }
    return 'cancel'
}

# 플러그인을 지우기 전 정리(kc.ps1 uninstall). Windows 는 git 연결이 없다. 자격 증명 관리자의 항목은 지우지 않는다.
#   잠금을 쓰면 승인을 받아 먼저 끄고(모든 값을 암호화 전 값으로), 하나라도 되돌리지 못하면 멈추고 플러그인을 지우지 말라고 알린다(플러그인이 없으면 값을 풀 수 없으므로).
#   임시 잠금이 걸려 있으면 승인을 받아 푼다. 그 뒤 상주 프로그램을 끝내고, 고른 경우만 동기화 연결 정보와 설정을 지운다.
#   Ask 는 Show-KsUninstallConfirm(시험은 가짜). @{ Lines; Code }
function Invoke-KsUninstall([scriptblock]$Ask) {
    $answer = & $Ask
    if ($answer -ne 'settings' -and $answer -ne 'keep') { return @{ Lines = @('취소했습니다. 바꾼 것이 없습니다'); Code = 1 } }
    $dir = Get-KsBwConfDir
    $lines = New-Object Collections.Generic.List[string]
    try {
        if (Test-KsLockOn) { foreach ($l in @(Disable-KsLock)) { $lines.Add($l) } } else { Assert-KsHold }
    } catch {
        $lines.Add("실패: $(Get-KsInnerMessage $_)")
        $lines.Add('정리하지 못했습니다. 플러그인을 지우면 암호화된 값을 풀 수 없으므로 지우지 마십시오. 승인한 뒤 다시 실행하십시오')
        $lines.Add('PIN 을 잊었거나 Windows Hello 를 다시 설정해 해제할 수 없으면 셋업 창 잠금 탭의 [키링 초기화]를 먼저 사용하십시오')
        return @{ Lines = $lines.ToArray(); Code = $(if ((Get-KsErrorCode $_) -eq 6) { 6 } else { 1 }) }
    }
    Stop-KsAgent
    Remove-KsLockFiles
    $sealed = @(Get-KsSealedNames)
    if ($sealed.Count) { $lines.Add("경고: 잠금 설정이 없어 풀 수 없는 항목이 있습니다: $($sealed -join ', ')") }
    if ($answer -eq 'keep') {
        $lines.Add("동기화 연결 정보와 설정은 남겼습니다: $dir")
    } elseif (Test-Path -LiteralPath $dir) {
        # sync.ps1 과 같은 잠금 파일. 60초 기다려도 열리지 않으면 멈춘다
        $lock = Join-Path $dir 'sync.lock'
        $fs = $null
        for ($i = 0; $i -lt 60 -and -not $fs; $i++) {
            try { $fs = [IO.File]::Open($lock, 'OpenOrCreate', 'ReadWrite', 'None') } catch { Start-Sleep -Seconds 1 }
        }
        if (-not $fs) { return @{ Lines = @("다른 동기화가 진행 중입니다 ($lock). 끝난 뒤 다시 실행하십시오."); Code = 1 } }
        try {
            [void](Invoke-KsBwDisconnect)
            [void](Disconnect-KsFolder)
            foreach ($f in @('config.json', 'bitwarden', 'folder', 'orig.json', 'last-sync.log', 'last-sync.started', 'pull.out', 'pull.out.done', 'hold.json')) {
                Remove-Item -LiteralPath (Join-Path $dir $f) -Recurse -Force -ErrorAction SilentlyContinue
            }
        } finally {
            $fs.Close()
            Remove-Item -LiteralPath $lock -Force -ErrorAction SilentlyContinue
        }
        $lines.Add('동기화 연결 정보와 설정을 지웠습니다(Bitwarden 금고와 동기화 폴더의 파일은 그대로)')
        $items = @(@($script:KsBwApiItem, $script:KsBwKeyItem, $script:KsBwTokenItem, $script:KsFolderKeyItem) | Where-Object { Read-KsLocal $_ } | ForEach-Object { "keyring/$_" })
        if ($items.Count) {
            $lines.Add("실패: 연결 정보를 지우지 못했습니다: $($items -join ', ')")
            $lines.Add('위의 실패한 줄을 확인한 뒤 다시 실행하십시오')
            return @{ Lines = $lines.ToArray(); Code = 1 }
        }
        $left = @(Get-ChildItem -LiteralPath $dir -Force | ForEach-Object { $_.Name })
        if ($left.Count) { $lines.Add("설정 폴더에 남긴 파일: $($left -join ', ') ($dir)") } else { Remove-Item -LiteralPath $dir -Force -ErrorAction SilentlyContinue }
    } else {
        $lines.Add('지울 동기화 연결 정보와 설정이 없습니다')
    }
    $lines.Add('저장한 항목은 자격 증명 관리자에 그대로 남아 있습니다. 다시 설치하면 그대로 쓸 수 있습니다')
    $how = '설치한 도구에서 플러그인을 삭제하거나 스킬 폴더를 지웁니다'
    if ($PSScriptRoot -match '[\\/]\.claude[\\/]plugins[\\/]cache[\\/]([^\\/]+)[\\/]agent-keyring[\\/]') { $how = "claude plugin uninstall agent-keyring@$($Matches[1])" }
    $lines.Add("정리를 마쳤습니다. 이제 삭제할 수 있습니다: $how")
    return @{ Lines = $lines.ToArray(); Code = 0 }
}

# 셋업 창(키링 동기화). kc.ps1 setup · save.ps1 톱니바퀴 버튼이 부른다. 결과 줄(연결 · 첫 동기화 · 해지 결과), 닫으면 $null
function Show-KsSyncSetup {
    return Invoke-KsSyncSetup -Ask { param($s, $e) Show-KsSyncSetupForm $s $e } -ConfirmFolder { Show-KsFolderDisconnectConfirm } `
        -ConfirmBitwarden { Show-KsBwDisconnectConfirm } -ChooseFolders { Show-KsBwFolders } `
        -ConfirmLockOff { Show-KsLockConfirm 'lock-off' } -ConfirmReset { Show-KsLockConfirm 'lock-reset' } `
        -RegisterPhone { (Show-KsPhoneForm 'reg' '').Msg } -OpenHelloSettings { Start-Process 'ms-settings:signinoptions' }
}
