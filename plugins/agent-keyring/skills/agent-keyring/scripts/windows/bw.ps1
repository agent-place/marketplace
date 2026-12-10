# agent-keyring 저장소 (Windows). Bitwarden 금고 keyring 폴더의 항목을 읽고 쓴다. macOS bw.js 와 같은 규칙 · 같은 로컬 사본 형식이다.
# 서버가 준 암호문을 설정 폴더의 bitwarden\vault.json 에 그대로 두고(평문 저장 없음), 읽을 때 필요한 칸만 복호화한다.
# 자격 증명 관리자에는 내부 항목만 둔다: 개인 API 키(keyring/KS_BW_API, 사용자 이름 = client_id, 암호 = client_secret),
#   복호화한 사용자 키(keyring/KS_BW_KEY), 만료 전 접근 토큰(keyring/KS_BW_TOKEN). 마스터 암호는 저장하지 않는다.
# 암호문은 EncString 형식 2(AES-256-CBC + HMAC-SHA256)만 받고 MAC 을 먼저 확인한다. KDF 는 PBKDF2-SHA256 만 지원한다. 쓰기는 온라인에서만 된다.
# 사용: kc.ps1 이 점 소싱한다(. bw.ps1). 이 파일은 함수만 정의한다
# 시험용 환경 변수: KS_CONF_DIR(설정 폴더), KS_TEST_CRED_DIR(자격 증명 관리자 대신 파일. Windows 가 아닌 곳에서 시험할 때),
#   KS_BW_CACERT(자체 서명 시험 서버의 인증서)

# KsHttp · KsCred2 · KsArgon2 · KsCose 는 ks.cs (kc.ps1 의 Import-KsNative 가 불러옴)

$script:KsBwPrefix = 'keyring/'
$script:KsBwKeyItem = 'KS_BW_KEY'
$script:KsBwApiItem = 'KS_BW_API'
$script:KsBwTokenItem = 'KS_BW_TOKEN'
# Bitwarden DeviceType.WindowsCLI
$script:KsBwDeviceType = '23'
$script:KsBwClientVersion = '2026.11.1'
$script:KsBwToken = $null

# 종료 코드를 담은 오류 (1 실패, 2 네트워크 · 사용법, 4 잠금 해제 필요, 5 마스터 암호 틀림, 44 항목 없음)
function New-KsBwError([string]$Message, [int]$Code) {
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

# ── 내부 항목(자격 증명 관리자) ──────────────────────────────

# 내부 항목 읽기. 없으면 $null. @{ User; Password }
function Read-KsCred([string]$Name) {
    if ($env:KS_TEST_CRED_DIR) {
        $f = Join-Path $env:KS_TEST_CRED_DIR "$Name.json"
        if (-not (Test-Path -LiteralPath $f)) { return $null }
        $o = [IO.File]::ReadAllText($f, [Text.Encoding]::UTF8) | ConvertFrom-Json
        return @{ User = [string]$o.User; Password = [string]$o.Password }
    }
    $it = [KsCred2]::Read($script:KsBwPrefix + $Name, $true)
    if (-not $it) { return $null }
    return @{ User = $it.User; Password = $it.Password }
}

function Write-KsCred([string]$Name, [string]$User, [string]$Password, [string]$Memo) {
    if ($env:KS_TEST_CRED_DIR) {
        [void](New-Item -ItemType Directory -Force -Path $env:KS_TEST_CRED_DIR)
        $json = @{ User = $User; Password = $Password } | ConvertTo-Json -Compress
        [IO.File]::WriteAllText((Join-Path $env:KS_TEST_CRED_DIR "$Name.json"), $json, (New-Object Text.UTF8Encoding($false)))
        return
    }
    [KsCred2]::Write($script:KsBwPrefix + $Name, $User, $Password, '', $Memo)
}

function Remove-KsCred([string]$Name) {
    if ($env:KS_TEST_CRED_DIR) {
        Remove-Item -LiteralPath (Join-Path $env:KS_TEST_CRED_DIR "$Name.json") -Force -ErrorAction SilentlyContinue
        return
    }
    [void][KsCred2]::Delete($script:KsBwPrefix + $Name)
}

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

# 금고를 받아 로컬 사본을 바꾼다. 결과 줄
function Invoke-KsBwPull {
    $conf = Get-KsBwConfig
    $u = Get-KsBwUrls $conf.Server
    $key = Get-KsBwUserKey
    $vault = Get-KsBwRemoteVault $conf $u
    if (@($vault.ciphers).Count) {
        $c = @($vault.ciphers)[0]
        try { if ($c.key) { [void](Get-KsUnwrappedKey ([string]$c.key) $key) } else { [void](ConvertFrom-KsEnc ([string]$c.name) $key) } }
        catch { throw (New-KsBwError '저장된 사용자 키로 금고를 풀지 못했습니다(키 교체). 셋업(setup)에서 다시 잠금 해제하십시오.' 4) }
    }
    Save-KsBwVault $vault $key $conf
    $r = Get-KsBwItems (Read-KsBwVault) $key $conf
    "받았습니다: 항목 $($r.Items.Count)개 ($((@($conf.Folder) + $conf.ExtraFolders) -join ', ') 폴더)"
    if ($r.Skipped) { "이름 규칙에 맞지 않아 뺀 항목 $($r.Skipped)개" }
    if ($r.Dup.Count) { "같은 이름이 여럿이라 뺀 항목: $($r.Dup -join ', ')" }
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

# 서버에 쓰기 위한 준비: 사용자 키 · 최신 금고(로컬 사본도 바꿈) · keyring 폴더 항목
function New-KsBwSession {
    $conf = Get-KsBwConfig
    $u = Get-KsBwUrls $conf.Server
    $key = Get-KsBwUserKey
    $remote = Get-KsBwRemoteVault $conf $u
    Save-KsBwVault $remote $key $conf
    $vault = Read-KsBwVault
    return @{ Conf = $conf; Urls = $u; Key = $key; Vault = $vault; Items = (Get-KsBwItems $vault $key $conf).Items }
}

function Update-KsBwVault($S) { Save-KsBwVault (Get-KsBwRemoteVault $S.Conf $S.Urls) $S.Key $S.Conf }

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
    $now = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    $old = $S.Items[$Name]
    Assert-KsWritable $old $Name
    if ($old) {
        $c = Get-KsBwFullCipher $S $old.Cipher.id
        $k = $old.Key
        $login = $c['login']
        if (-not $login) { $login = [ordered]@{} }
        $oldPw = ConvertFrom-KsEncString $old.Cipher.password $k
        if ($oldPw -and $oldPw -cne $Password) {
            $hist = @([ordered]@{ password = (ConvertTo-KsEncString $oldPw $k); lastUsedDate = $now }) + @($c['passwordHistory'] | Where-Object { $_ })
            $c['passwordHistory'] = @($hist | Select-Object -First 5)
            $login['passwordRevisionDate'] = $now
        }
        $login['username'] = ConvertTo-KsEncString $User $k
        $login['password'] = ConvertTo-KsEncString $Password $k
        $uris = @($login['uris'] | Where-Object { $_ })
        if ($Site) {
            $first = New-KsUriEntry $Site $k
            if ($uris.Count) { $first['match'] = $uris[0]['match'] }
            $login['uris'] = @($first) + @($uris | Select-Object -Skip 1)
        } else {
            $login['uris'] = @($uris | Select-Object -Skip 1)
        }
        $c['login'] = $login
        $c['notes'] = ConvertTo-KsEncString $Memo $k
        $c['lastKnownRevisionDate'] = $c['revisionDate']
        Send-KsBwCipher $S 'PUT' "/ciphers/$($c['id'])" $c
        return $true
    }
    # 새 항목 키(64바이트)를 사용자 키로 감싸 두고, 칸은 항목 키로 암호화(공식 클라이언트와 같은 형식)
    $raw = Get-KsRandom 64
    $k = New-KsSymKey $raw
    $uris = @()
    if ($Site) { $uris = @(New-KsUriEntry $Site $k) }
    Send-KsBwCipher $S 'POST' '/ciphers' ([ordered]@{
        type = 1; folderId = (Get-KsBwFolderId $S); key = (ConvertTo-KsWrappedKey $raw $S.Key); name = (ConvertTo-KsEncString ($script:KsBwPrefix + $Name) $k)
        notes = (ConvertTo-KsEncString $Memo $k); favorite = $false; reprompt = 0
        login = [ordered]@{ username = (ConvertTo-KsEncString $User $k); password = (ConvertTo-KsEncString $Password $k); uris = $uris; totp = $null }
    })
    return $false
}

# ── 저장소 함수(kc.ps1 · save.ps1 · import.ps1 · with-keyring.ps1 이 쓴다) ──

# 이름 규칙: 영문 대문자 · 숫자 · _
function Test-KsName([string]$Name) { return $Name -cmatch '^[A-Z0-9_]+$' }

# KS_ 로 시작하는 이름은 스킬 내부용. 환경 변수 대상이 아님
function Test-KsInternal([string]$Name) { return $Name.StartsWith('KS_') }

# 항목 목록(Name · User · Site · Memo · Target). 알릴 것(규칙 위반 · 중복)은 $script:KsBwNotes
function Get-KsList {
    $conf = Get-KsBwConfig
    $r = Get-KsBwItems (Read-KsBwVault) (Get-KsBwUserKey) $conf
    $script:KsBwNotes = @()
    if ($r.Skipped) { $script:KsBwNotes += "[agent-keyring 알림] Bitwarden $($conf.Folder) 폴더에 이름 규칙(keyring/ 뒤 영문 대문자 · 숫자 · _)에 맞지 않는 항목 $($r.Skipped)개가 있어 뺐습니다" }
    if ($r.Dup.Count) { $script:KsBwNotes += "[agent-keyring 알림] Bitwarden $($conf.Folder) 폴더에 같은 이름이 여럿이라 뺀 항목: $($r.Dup -join ', ')" }
    foreach ($n in @($r.Items.Keys | Sort-Object)) {
        $it = $r.Items[$n]
        [pscustomobject]@{
            Name = $n; User = (ConvertFrom-KsEncString $it.Cipher.username $it.Key); Site = (ConvertFrom-KsEncString $it.Cipher.uri $it.Key)
            Memo = (ConvertFrom-KsEncString $it.Cipher.notes $it.Key); Target = $script:KsBwPrefix + $n
        }
    }
}

# 항목 하나. 없으면 $null. -WithPassword 면 Password 도(고른 항목만 복호화)
function Get-KsItem([string]$Name, [switch]$WithPassword) {
    $conf = Get-KsBwConfig
    $it = (Get-KsBwItems (Read-KsBwVault) (Get-KsBwUserKey) $conf).Items[$Name]
    if (-not $it) { return $null }
    $o = [pscustomobject]@{
        Name = $Name; User = (ConvertFrom-KsEncString $it.Cipher.username $it.Key); Site = (ConvertFrom-KsEncString $it.Cipher.uri $it.Key)
        Memo = (ConvertFrom-KsEncString $it.Cipher.notes $it.Key); Password = $null; Target = $script:KsBwPrefix + $Name
    }
    if ($WithPassword) { $o.Password = ConvertFrom-KsEncString $it.Cipher.password $it.Key }
    return $o
}

# 저장(Bitwarden). 같은 이름이면 고친다. 고쳤으면 $true
function Save-KsItem([string]$Name, [string]$User, [string]$Password, [string]$Site, [string]$Memo) {
    if (-not (Test-KsName $Name) -or (Test-KsInternal $Name)) { throw (New-KsBwError "이름 규칙에 맞지 않음: $Name" 1) }
    if (-not $Password) { throw (New-KsBwError '암호가 비어 있어 저장하지 않음' 1) }
    $s = New-KsBwSession
    $updated = Write-KsBwItem $s $Name $User $Password $Site $Memo
    Update-KsBwVault $s
    return $updated
}

# 이름 변경. 새 이름이 있으면 멈춘다
function Rename-KsItem([string]$Old, [string]$New) {
    if (-not (Test-KsName $New) -or (Test-KsInternal $New)) { throw (New-KsBwError "이름 규칙에 맞지 않음: $New" 1) }
    $s = New-KsBwSession
    $it = $s.Items[$Old]
    if (-not $it) { throw (New-KsBwError "없음: keyring/$Old" 44) }
    Assert-KsWritable $it $Old
    if ($s.Items[$New]) { throw (New-KsBwError "이미 있음: $New" 1) }
    $c = Get-KsBwFullCipher $s $it.Cipher.id
    $c['name'] = ConvertTo-KsEncString ($script:KsBwPrefix + $New) $it.Key
    $c['lastKnownRevisionDate'] = $c['revisionDate']
    Send-KsBwCipher $s 'PUT' "/ciphers/$($c['id'])" $c
    Update-KsBwVault $s
}

# 삭제: Bitwarden 휴지통으로 옮긴다(Bitwarden 앱에서 30일 안에 되살릴 수 있음). 없으면 종료 코드 44
function Remove-KsItem([string]$Name) {
    $s = New-KsBwSession
    $it = $s.Items[$Name]
    if (-not $it) { throw (New-KsBwError "없음: keyring/$Name" 44) }
    Assert-KsWritable $it $Name
    $res = Invoke-KsBwApi $s.Conf $s.Urls 'PUT' "/ciphers/$($it.Cipher.id)/delete"
    if ($res.Status -ne 200 -and $res.Status -ne 204) { throw (New-KsBwError "삭제하지 못했습니다 ($(Get-KsBwErrText $res))" 1) }
    Update-KsBwVault $s
    return $true
}

# 2.x 가 자격 증명 관리자에 둔 keyring/ 항목(예전 접두어 aisecrets/ · env/ 포함)을 Bitwarden 으로 복사한다. 원본은 지우지 않는다
function Move-KsFromCredMan([switch]$DryRun) {
    $rows = [ordered]@{}
    if (-not $env:KS_TEST_CRED_DIR) {
        foreach ($prefix in @('keyring/', 'aisecrets/', 'env/')) {
            foreach ($it in @([KsCred2]::List($prefix + '*') | Where-Object { $_ -and $_.Name.StartsWith($prefix) })) {
                $n = $it.Name.Substring($prefix.Length)
                if ($n.Contains('~') -or -not (Test-KsName $n) -or (Test-KsInternal $n) -or $rows.Contains($n)) { continue }
                $rows[$n] = $prefix + $n
            }
        }
    } else {
        # 시험용: KS_TEST_CRED_DIR 의 legacy-<NAME>.json 을 2.x 항목으로 본다
        foreach ($f in @(Get-ChildItem -LiteralPath $env:KS_TEST_CRED_DIR -Filter 'legacy-*.json' -ErrorAction SilentlyContinue)) {
            $rows[$f.BaseName.Substring(7)] = $f.FullName
        }
    }
    if (-not $rows.Count) { return '옮길 예전 항목이 없습니다.' }
    $s = New-KsBwSession
    $moved = 0
    $skipped = 0
    foreach ($n in @($rows.Keys | Sort-Object)) {
        if ($s.Items[$n]) { "건너뜀(Bitwarden 에 이미 있음): $n"; $skipped++; continue }
        if ($DryRun) { "옮길 항목: $n"; continue }
        if ($env:KS_TEST_CRED_DIR) {
            $o = [IO.File]::ReadAllText($rows[$n], [Text.Encoding]::UTF8) | ConvertFrom-Json
            $src = [pscustomobject]@{ User = $o.User; Password = $o.Password; Site = $o.Site; Memo = $o.Memo }
        } else {
            $src = [KsCred2]::Read($rows[$n], $true)
        }
        if (-not $src -or -not $src.Password) { "실패(암호를 읽지 못함): $n"; continue }
        [void](Write-KsBwItem $s $n $src.User $src.Password $src.Site $src.Memo)
        "옮김: $n"
        $moved++
    }
    if (-not $DryRun) { Update-KsBwVault $s; "옮긴 항목 ${moved}개, 건너뛴 항목 ${skipped}개. 자격 증명 관리자의 원본은 그대로 두었습니다." }
    else { "옮길 항목 $($rows.Count - $skipped)개, 건너뛸 항목 ${skipped}개 (아직 옮기지 않았습니다)" }
}

# 상태 줄
function Get-KsBwStatus {
    $c = Read-KsBwConfigFile
    $v = $null
    try { $v = Read-KsBwVault } catch { }
    $unlocked = [bool](Read-KsCred $script:KsBwKeyItem)
    $server = '-'
    if ($c.bitwarden -and $c.bitwarden.server) { $server = $c.bitwarden.server }
    "서버: $server"
    "계정: $(if ($v) { $v.email } else { '-' })"
    "잠금 해제: $(if ($unlocked) { '됨' } else { '안 됨' })"
    "마지막으로 받은 시각: $(if ($v) { $v.fetched } else { '-' })"
}

# 이 기기의 Bitwarden 연결을 끊는다(macOS bw.js disconnect 와 같음): 자격 증명 관리자의 내부 항목, 로컬 사본, 설정의 bitwarden 부분을 지운다.
#   Bitwarden 금고의 항목은 그대로 둔다. 결과 줄
function Invoke-KsBwDisconnect {
    $removed = @()
    foreach ($n in @($script:KsBwApiItem, $script:KsBwKeyItem, $script:KsBwTokenItem)) {
        if (Read-KsCred $n) { Remove-KsCred $n; $removed += "keyring/$n" }
    }
    $script:KsBwToken = $null
    Remove-Item -LiteralPath (Get-KsBwVaultFile) -Force -ErrorAction SilentlyContinue
    $c = Read-KsBwConfigFile
    if ($c.PSObject.Properties['bitwarden']) { $c.PSObject.Properties.Remove('bitwarden') }
    Write-KsBwConfigFile $c
    $list = if ($removed.Count) { $removed -join ', ' } else { '없음' }
    "Bitwarden 연결을 해지했습니다. 지운 내부 항목: $list, 로컬 사본 · 설정"
    'Bitwarden 금고의 항목은 그대로입니다. API 키를 더 쓰지 않으려면 Bitwarden 웹 금고에서 API 키를 교체(Rotate)하십시오.'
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

# 폴더 선택 창(Windows Forms CheckedListBox). keyring 폴더는 늘 포함. 결과 한 줄
function Show-KsBwFolders {
    $ch = Get-KsBwFolderChoices
    if (-not $ch.Names.Count) { return "$($ch.Primary) 폴더 밖의 폴더가 없습니다." }
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $form = New-Object System.Windows.Forms.Form
    $form.Text = 'agent-keyring - 동기화할 Bitwarden 폴더'
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true
    $form.ClientSize = New-Object System.Drawing.Size(460, 360)
    $label = New-Object System.Windows.Forms.Label
    $label.Text = "$($ch.Primary) 폴더는 늘 포함하고 키링으로 저장 · 변경 · 삭제합니다. 다른 폴더는 읽기와 with 에만 쓰고, 이름은 대문자와 _ 로 바꾸며(github.com -> GITHUB_COM) 겹치면 keyring 폴더 · 위쪽 폴더가 우선이고 나머지는 _2, _3 을 붙입니다."
    $label.SetBounds(12, 10, 436, 64)
    $form.Controls.Add($label)
    $list = New-Object System.Windows.Forms.CheckedListBox
    $list.CheckOnClick = $true
    $list.SetBounds(12, 80, 436, 230)
    foreach ($n in $ch.Names) { [void]$list.Items.Add($n, ($ch.Selected -ccontains $n)) }
    $form.Controls.Add($list)
    $ok = New-Object System.Windows.Forms.Button
    $ok.Text = '저장'
    $ok.SetBounds(262, 320, 90, 30)
    $ok.DialogResult = 'OK'
    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = '취소'
    $cancel.SetBounds(358, 320, 90, 30)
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

# 셋업 창(Windows Forms): 서버 주소 · API 키 · 마스터 암호로 잠금을 푼다. 값은 이 프로세스 안에서만 쓴다. 결과 한 줄, 취소하면 $null
function Show-KsBwSetup {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $c = Read-KsBwConfigFile
    $api = Read-KsCred $script:KsBwApiItem
    $server = 'https://vault.bitwarden.com'
    if ($c.bitwarden -and $c.bitwarden.server) { $server = [string]$c.bitwarden.server }
    $clientId = ''
    if ($api) { $clientId = $api.User }
    $info = "API 키: Bitwarden 웹 금고 > 설정 > 보안 > 키 > API 키 보기.`n항목은 금고의 keyring 폴더에서만 읽습니다. 마스터 암호는 저장하지 않습니다."
    while ($true) {
        $form = New-Object System.Windows.Forms.Form
        $form.Text = 'agent-keyring - Bitwarden 저장소'
        $form.StartPosition = 'CenterScreen'
        $form.FormBorderStyle = 'FixedDialog'
        $form.MaximizeBox = $false
        $form.MinimizeBox = $false
        $form.TopMost = $true
        $form.ClientSize = New-Object System.Drawing.Size(460, 250)
        $label = New-Object System.Windows.Forms.Label
        $label.Text = $info
        $label.SetBounds(12, 10, 436, 48)
        $form.Controls.Add($label)
        $fields = @()
        $defs = @(@('서버 주소', $server, $false), @('client_id', $clientId, $false), @('client_secret', '', $true), @('마스터 암호', '', $true))
        for ($i = 0; $i -lt $defs.Count; $i++) {
            $l = New-Object System.Windows.Forms.Label
            $l.Text = $defs[$i][0]
            $l.SetBounds(12, 66 + 32 * $i, 110, 22)
            $t = New-Object System.Windows.Forms.TextBox
            $t.Text = $defs[$i][1]
            $t.UseSystemPasswordChar = $defs[$i][2]
            $t.SetBounds(126, 63 + 32 * $i, 322, 22)
            $form.Controls.Add($l)
            $form.Controls.Add($t)
            $fields += $t
        }
        if ($api) { $fields[2].Text = ''; $form.Text += ' (client_secret 를 비워 두면 저장된 값 사용)' }
        $ok = New-Object System.Windows.Forms.Button
        $ok.Text = '잠금 해제'
        $ok.SetBounds(262, 205, 90, 30)
        $ok.DialogResult = 'OK'
        $cancel = New-Object System.Windows.Forms.Button
        $cancel.Text = '취소'
        $cancel.SetBounds(358, 205, 90, 30)
        $cancel.DialogResult = 'Cancel'
        $form.Controls.Add($ok)
        $form.Controls.Add($cancel)
        if ($api -or (Read-KsCred $script:KsBwKeyItem) -or (Test-Path -LiteralPath (Get-KsBwVaultFile))) {
            # 연결 해지: 확인 창을 한 번 더 띄운다
            $dis = New-Object System.Windows.Forms.Button
            $dis.Text = '연결 해지'
            $dis.SetBounds(12, 205, 90, 30)
            $dis.DialogResult = 'Abort'
            $form.Controls.Add($dis)
        }
        $form.AcceptButton = $ok
        $form.CancelButton = $cancel
        $first = $fields | Where-Object { -not $_.Text } | Select-Object -First 1
        if ($first) { $form.ActiveControl = $first } else { $form.ActiveControl = $fields[3] }
        $answer = $form.ShowDialog()
        $server = $fields[0].Text.Trim()
        $clientId = $fields[1].Text.Trim()
        $secret = $fields[2].Text.Trim()
        $pw = $fields[3].Text
        $form.Dispose()
        if ($answer -eq 'Abort') {
            $sure = [System.Windows.Forms.MessageBox]::Show('이 기기의 API 키 · 사용자 키 · 로컬 사본을 지웁니다. Bitwarden 금고의 항목은 그대로 남습니다.' + "`n" + '해지하면 다시 셋업할 때까지 키링으로 항목을 읽을 수 없습니다.', 'Bitwarden 연결 해지', 'OKCancel', 'Warning')
            if ($sure -eq 'OK') { return ((Invoke-KsBwDisconnect) -join "`n") }
            continue
        }
        if ($answer -ne 'OK') { return $null }
        try {
            Save-KsBwSetup $server $clientId $secret
            $res = Invoke-KsBwUnlock $pw
            # 잠금 해제에 이어 동기화할 폴더를 고른다(다른 폴더가 있을 때만 창이 뜬다)
            $folders = ''
            try { $folders = Show-KsBwFolders } catch { $folders = "폴더 선택을 건너뛰었습니다 ($($_.Exception.Message))" }
            return "$res`n$folders"
        } catch {
            $info = $_.Exception.Message
        } finally {
            $pw = $null
            $secret = $null
        }
    }
}
