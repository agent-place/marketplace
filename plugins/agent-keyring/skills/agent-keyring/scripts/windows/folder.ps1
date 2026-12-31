# agent-keyring 폴더 동기화 (Windows). 인터넷이 닿지 않는 PC 와 사용자가 옮기는 암호화 파일(.keyring)로 항목을 주고받는다.
# 파일 형식과 병합 규칙은 공용 folder.js(macOS bw.js · 리눅스 linux/lib/folder.js 가 씀)를 그대로 옮긴 것이다. 세 OS 가 같은 파일을 읽고 쓰므로 규칙을 바꿀 때는 folder.js 와 함께 바꾼다.
# 파일 = JSON(키 순서 format, v, device {id, name}, written, seq, lock, data). lock = { kdf {alg, t, m, p, salt}, wrap {iv, ct, tag}, keyId }, data = { iv, ct, tag } (이진 값은 base64)
#   무작위 32바이트 폴더 키를 동기화 암호에서 Argon2id(t=3, m=65536 KiB, p=4, 32바이트)로 유도한 키로 감싼다(AES-256-GCM, AAD "agent-keyring-folder-wrap").
#   본문 { items, deleted } 는 폴더 키로 AES-256-GCM(IV 12바이트, 태그 16바이트) 암호화한다. 본문 AAD = UTF-8(JSON.stringify([형식, 판, 기기 ID, 기기 이름, written, seq, keyId]))
# PowerShell 의 ConvertTo-Json · ConvertFrom-Json 은 키 순서 · 이스케이프 · 날짜 변환(PowerShell 7) · 대소문자를 가리지 않는 키가 node 와 달라, 이 파일의 JSON 은 아래 함수로 읽고 쓴다.
#   AAD 와 해시 입력 문자열은 JavaScript JSON.stringify 와 바이트 단위로 같다
# 저장 위치
#   폴더 키: 자격 증명 관리자 keyring/KS_FOLDER_KEY (사용자 이름 = 키 ID, 암호 = 폴더 키 base64)
#   폴더 경로 · 기기 ID · 기기 이름: config.json 의 folder { path, device: { id, name } }. 해지하면 path 만 지운다
#   설정 폴더의 folder\: lock.json(감싼 폴더 키 · salt, 값 없음), self.keyring(이 PC 파일의 사본. 폴더에서 파일이 사라져도 삭제 기록 · 순번을 이음),
#     base\<기기 ID>.json(기기 파일별 병합 기준: 순번 · 항목별 값 해시), last-in(마지막으로 읽은 폴더 파일들의 수정 시각 · 크기. 자동 받기 판정용)
#   설정 폴더의 orig.json: 원래 수정 시각 기록부 { 이름: { mtime, orig, ro } }. 자격 증명 관리자의 수정 시각은 1초 단위라, 동기화가 쓴 같은 초 안에 사용자가 고친 값은 동기화가 쓴 값으로 본다
# 비밀 값과 항목 이름은 폴더 파일에 평문으로 남기지 않고, 결과 줄에도 값을 쓰지 않는다
# 사용: kc.ps1 이 점 소싱한다(. folder.ps1, bw.ps1 다음). 이 파일은 함수만 정의한다
# PowerShell 주의: 줄을 내는 함수는 줄을 하나씩 파이프라인으로 내고(부르는 쪽은 @() 로 받음), 맵 · 목록을 돌려주는 함수는 "return , 값" 으로 돌려준다(부르는 쪽은 @() 없이 받음).
#   이름 맵은 대소문자를 가리는 OrderedDictionary(New-KsMap)이고, 키 목록은 get_Keys() 로 읽는다(키 "Keys" · "Count" 가 속성을 가리지 않게)

$script:KsFolderFormat = 'agent-keyring-folder'
$script:KsFolderVersion = 1
$script:KsFolderKdf = @{ t = 3; m = 65536; p = 4 }
# 파일에서 읽은 KDF 값의 상한(조작한 파일로 오래 멈추거나 메모리가 모자라지 않게)
$script:KsFolderKdfLimit = @{ t = 16; m = 262144; p = 16 }
$script:KsFolderHistMax = 5
$script:KsFolderTombDays = 90
$script:KsFolderMinPass = 12
$script:KsFolderKeyItem = 'KS_FOLDER_KEY'
# 이보다 큰 파일은 키링 파일로 보지 않는다
$script:KsFolderFileMax = 32 * 1024 * 1024
# 읽는 파일 이름: .keyring 으로 끝나고 [A-Za-z0-9._-] 만. "._" 로 시작하는 것(USB 의 macOS 부속 파일)은 뺀다
$script:KsFolderFileRe = '^[A-Za-z0-9._-]+\.keyring\z'
# 병합 기준 파일 이름으로 쓸 수 있는 기기 ID
$script:KsDeviceIdRe = '^[A-Za-z0-9_-]{1,128}\z'
$script:KsUtf8NoBom = New-Object Text.UTF8Encoding($false)
# 본문 복호화용: 잘못된 UTF-8 이면 예외(손상으로 봄)
$script:KsUtf8Strict = New-Object Text.UTF8Encoding($false, $true)
$script:KsInv = [Globalization.CultureInfo]::InvariantCulture

# ── JSON (JavaScript JSON.parse · JSON.stringify 와 같은 결과) ──

# 토큰: 구두점 · 문자열 · 수 · true/false/null. \G 로 빈틈 없이 이어진 토큰만 받는다
$script:KsJsonToken = '\G[ \t\n\r]*(?:([{}\[\]:,])|"((?>[^"\\\x00-\x1f]+|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*)"|(-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)|(true|false|null))'

$script:KsJsonUnescape = [Text.RegularExpressions.MatchEvaluator] {
    param($m)
    $c = $m.Groups[1].Value
    if ($c.Length -gt 1) { return [string][char][Convert]::ToInt32($c.Substring(1), 16) }
    if ($c -ceq 'b') { return [string][char]8 }
    if ($c -ceq 'f') { return [string][char]12 }
    if ($c -ceq 'n') { return "`n" }
    if ($c -ceq 'r') { return "`r" }
    if ($c -ceq 't') { return "`t" }
    return $c
}

# JSON.stringify 가 이스케이프하는 글자: 제어 문자, ", \, 짝이 없는 서로게이트
$script:KsJsonEscapeRe = '[\x00-\x1f"\\]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]'

$script:KsJsonEscape = [Text.RegularExpressions.MatchEvaluator] {
    param($m)
    $c = [int][char]$m.Value
    if ($c -eq 0x22) { return '\"' }
    if ($c -eq 0x5c) { return '\\' }
    if ($c -eq 8) { return '\b' }
    if ($c -eq 12) { return '\f' }
    if ($c -eq 10) { return '\n' }
    if ($c -eq 13) { return '\r' }
    if ($c -eq 9) { return '\t' }
    return '\u' + $c.ToString('x4')
}

# 이름(항목 이름 · 기기 ID · 파일 이름) 키의 사전. 대소문자를 가리고 넣은 순서를 지킨다
function New-KsMap { return , (New-Object Collections.Specialized.OrderedDictionary ([StringComparer]::Ordinal)) }

function New-KsList { return , (New-Object Collections.Generic.List[object]) }

# 사전의 키 목록(배열). 키 "Keys" 가 있어도 속성을 읽는다
function Get-KsKeys($Map) {
    if ($null -eq $Map) { return , @() }
    return , @($Map.get_Keys())
}

# 사전에 키가 있는지. 사전이 아니면 $false
function Test-KsHas($Map, [string]$Key) { return ($Map -is [Collections.IDictionary]) -and $Map.Contains($Key) }

# 문자열을 JSON 문자열로(JSON.stringify 와 같음)
function ConvertTo-KsJsonString([string]$S) {
    return '"' + [regex]::Replace($S, $script:KsJsonEscapeRe, $script:KsJsonEscape) + '"'
}

# 값을 JSON 으로(JSON.stringify(v) 또는 JSON.stringify(v, null, Indent) 와 같은 모양). 객체는 IDictionary(넣은 순서), 배열은 IList
function ConvertTo-KsJsonText($V, [int]$Indent = 0, [string]$Pad = '') {
    if ($null -eq $V) { return 'null' }
    if ($V -is [string] -or $V -is [char]) { return ConvertTo-KsJsonString ([string]$V) }
    if ($V -is [bool]) { if ($V) { return 'true' } else { return 'false' } }
    $inner = $Pad + (' ' * $Indent)
    $sep = ':'
    if ($Indent) { $sep = ': ' }
    if ($V -is [Collections.IDictionary]) {
        $parts = New-Object Collections.Generic.List[string]
        foreach ($k in @($V.get_Keys())) { $parts.Add((ConvertTo-KsJsonString ([string]$k)) + $sep + (ConvertTo-KsJsonText $V[$k] $Indent $inner)) }
        if (-not $parts.Count) { return '{}' }
        if ($Indent) { return "{`n$inner" + ($parts -join ",`n$inner") + "`n$Pad}" }
        return '{' + ($parts -join ',') + '}'
    }
    if ($V -is [Collections.IList]) {
        $parts = New-Object Collections.Generic.List[string]
        foreach ($x in $V) { $parts.Add((ConvertTo-KsJsonText $x $Indent $inner)) }
        if (-not $parts.Count) { return '[]' }
        if ($Indent) { return "[`n$inner" + ($parts -join ",`n$inner") + "`n$Pad]" }
        return '[' + ($parts -join ',') + ']'
    }
    if ($V -is [double] -or $V -is [single] -or $V -is [decimal]) {
        $d = [double]$V
        if ([double]::IsNaN($d) -or [double]::IsInfinity($d)) { return 'null' }
        if ([Math]::Floor($d) -eq $d -and [Math]::Abs($d) -lt 1e21) { return ([decimal]$d).ToString($script:KsInv) }
        return $d.ToString('R', $script:KsInv)
    }
    if ($V -is [ValueType]) { return [string]::Format($script:KsInv, '{0}', $V) }
    return ConvertTo-KsJsonString ([string]$V)
}

# 비교용 JSON: 객체 키를 UTF-16 순서로 정렬(재귀), 공백 없음. node 시험의 canon · bw.js canon 과 같다
function ConvertTo-KsCanon($V) {
    if ($V -is [Collections.IDictionary]) {
        $parts = New-Object Collections.Generic.List[string]
        foreach ($k in (Get-KsSortedNames $V.get_Keys())) { $parts.Add((ConvertTo-KsJsonString $k) + ':' + (ConvertTo-KsCanon $V[$k])) }
        return '{' + ($parts -join ',') + '}'
    }
    if ($V -is [Collections.IList]) {
        $parts = New-Object Collections.Generic.List[string]
        foreach ($x in $V) { $parts.Add((ConvertTo-KsCanon $x)) }
        return '[' + ($parts -join ',') + ']'
    }
    return ConvertTo-KsJsonText $V
}

# JSON 텍스트를 값으로(JSON.parse 와 같은 규칙: 같은 키가 겹치면 뒤의 값). 객체는 OrderedDictionary(키 대소문자 구분), 배열은 List[object], 수는 정수면 long.
#   날짜처럼 보이는 문자열도 문자열 그대로 둔다. 형식이 틀리면 예외
function ConvertFrom-KsJson([string]$Text) {
    $stack = New-Object Collections.Generic.List[object]
    $keys = New-Object Collections.Generic.List[object]
    $root = $null
    # 0 값, 1 값 또는 ], 2 키 또는 }, 3 키, 4 :, 5 , 또는 닫기, 6 끝
    $state = 0
    $pos = 0
    foreach ($m in [regex]::Matches($Text, $script:KsJsonToken)) {
        $pos = $m.Index + $m.Length
        $p = $m.Groups[1].Value
        $v = $null
        $isValue = $true
        if ($m.Groups[2].Success) {
            $s = $m.Groups[2].Value
            if ($s.IndexOf('\') -ge 0) { $s = [regex]::Replace($s, '\\(u[0-9a-fA-F]{4}|.)', $script:KsJsonUnescape) }
            if ($state -eq 2 -or $state -eq 3) { $keys[$keys.Count - 1] = $s; $state = 4; continue }
            $v = $s
        } elseif ($m.Groups[3].Success) {
            $t = $m.Groups[3].Value
            $n = 0L
            if ($t -cmatch '^-?[0-9]+$' -and [long]::TryParse($t, [Globalization.NumberStyles]::AllowLeadingSign, $script:KsInv, [ref]$n)) { $v = $n }
            else { $v = [double]::Parse($t, [Globalization.NumberStyles]::Float, $script:KsInv) }
        } elseif ($m.Groups[4].Success) {
            if ($m.Groups[4].Value -ceq 'true') { $v = $true } elseif ($m.Groups[4].Value -ceq 'false') { $v = $false }
        } elseif ($p -ceq '{') {
            $v = New-Object Collections.Specialized.OrderedDictionary ([StringComparer]::Ordinal)
        } elseif ($p -ceq '[') {
            $v = New-Object Collections.Generic.List[object]
        } else {
            $isValue = $false
        }
        if ($isValue) {
            if ($state -gt 1) { throw 'JSON: 값이 올 자리가 아닙니다' }
            if ($stack.Count) {
                $top = $stack[$stack.Count - 1]
                if ($top -is [Collections.IDictionary]) { $top[[string]$keys[$keys.Count - 1]] = $v } else { $top.Add($v) }
            } else {
                $root = $v
            }
            if ($p -ceq '{') { $stack.Add($v); $keys.Add($null); $state = 2 }
            elseif ($p -ceq '[') { $stack.Add($v); $keys.Add($null); $state = 1 }
            elseif ($stack.Count) { $state = 5 }
            else { $state = 6 }
            continue
        }
        $top = $null
        if ($stack.Count) { $top = $stack[$stack.Count - 1] }
        $isDict = $top -is [Collections.IDictionary]
        if (($p -ceq ']' -and ($state -eq 1 -or $state -eq 5) -and $null -ne $top -and -not $isDict) -or ($p -ceq '}' -and ($state -eq 2 -or $state -eq 5) -and $isDict)) {
            $stack.RemoveAt($stack.Count - 1)
            $keys.RemoveAt($keys.Count - 1)
            if ($stack.Count) { $state = 5 } else { $state = 6 }
        } elseif ($p -ceq ':' -and $state -eq 4) {
            $state = 0
        } elseif ($p -ceq ',' -and $state -eq 5) {
            if ($isDict) { $state = 3 } else { $state = 0 }
        } else {
            throw "JSON: 뜻밖의 '$p'"
        }
    }
    if ($state -ne 6 -or $Text.Substring($pos) -cnotmatch '^[ \t\n\r]*\z') { throw 'JSON 형식이 아닙니다' }
    return , $root
}

# ── 바이트 · 시각 ────────────────────────────────────────────

function Get-KsUtf8Bytes([string]$S) { return , $script:KsUtf8NoBom.GetBytes($S) }

# 표준 base64(채움 포함)이고, Len 을 주면 풀었을 때 그 길이인지
function Test-KsB64($V, [int]$Len = -1) {
    if (-not ($V -is [string]) -or $V -cnotmatch '^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?\z') { return $false }
    return $Len -lt 0 -or [Convert]::FromBase64String($V).Length -eq $Len
}

# JSON 수이고 정수이며 범위 안인지(folder.js isInt)
function Test-KsJsonInt($V, [double]$Lo, [double]$Hi) {
    if (-not ($V -is [long] -or $V -is [int] -or $V -is [double])) { return $false }
    $d = [double]$V
    return (-not [double]::IsNaN($d)) -and [Math]::Floor($d) -eq $d -and $d -ge $Lo -and $d -le $Hi
}

# ISO 시각을 1970년부터의 밀리초로(JavaScript Date.parse). 읽지 못하면 NaN
function Get-KsMs($S) {
    if (-not ($S -is [string])) { return [double]::NaN }
    $t = [DateTimeOffset]::MinValue
    if ([DateTimeOffset]::TryParse($S, $script:KsInv, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$t)) {
        return [double]$t.ToUnixTimeMilliseconds()
    }
    return [double]::NaN
}

# 지금 시각(초 단위 ISO, macOS · 리눅스 nowIso 와 같은 모양)
function Get-KsNowIso { return [DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", $script:KsInv) }

# 시각을 밀리초 ISO 로 맞춘다(Bitwarden 수정 시각의 소수점 자릿수를 다른 OS 의 Date.parse 가 모두 읽게). 읽지 못하면 그대로
function ConvertTo-KsIsoMs($V) {
    $ms = Get-KsMs ([string]$V)
    if ([double]::IsNaN($ms)) { return [string]$V }
    return [DateTimeOffset]::FromUnixTimeMilliseconds([long]$ms).UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", $script:KsInv)
}

function Invoke-KsGcmEncrypt([byte[]]$Key, [byte[]]$Iv, [byte[]]$Aad, [byte[]]$Pt) {
    $tag = $null
    $ct = [KsCose]::GcmEncrypt($Key, $Iv, $Aad, $Pt, [ref]$tag)
    return @{ Ct = $ct; Tag = $tag }
}

# ── 파일 형식(folder.js createKey · openKey · keyId · encode · parse · decode · fileName) ──

# 폴더 동기화 오류. Code: format | badpass | keyid | corrupt | name. Field 는 입력 창이 표시할 칸(path · name · pass · confirm). 종료 코드 1
function New-KsFolderError([string]$Message, [string]$Code, [string]$Field) {
    $e = New-KsBwError $Message 1
    $e.Data['KsFolder'] = $Code
    if ($Field) { $e.Data['KsField'] = $Field }
    return $e
}

# 오류의 폴더 오류 종류(아니면 $null)
function Get-KsFolderErrorCode($ErrorRecord) {
    $ex = $ErrorRecord
    if ($ErrorRecord -is [Management.Automation.ErrorRecord]) { $ex = $ErrorRecord.Exception }
    while ($ex) {
        if ($ex.Data -and $ex.Data.Contains('KsFolder')) { return [string]$ex.Data['KsFolder'] }
        $ex = $ex.InnerException
    }
    return $null
}

# 오류 메시지. 종료 코드를 담은 오류는 그 메시지, 아니면 가장 안쪽 예외의 메시지(.NET 호출의 "Exception calling ..." 을 뺌)
function Get-KsInnerMessage($ErrorRecord) {
    $ex = $ErrorRecord
    if ($ErrorRecord -is [Management.Automation.ErrorRecord]) { $ex = $ErrorRecord.Exception }
    while ($ex.InnerException -and -not ($ex.Data -and $ex.Data.Contains('KsCode'))) { $ex = $ex.InnerException }
    return $ex.Message
}

# 폴더 키의 공개 식별자(HMAC 앞 12바이트). 틀린 키와 손상된 파일을 가르는 데 쓴다
function Get-KsFolderKeyId([byte[]]$Key) {
    $h = Get-KsHmac $Key (Get-KsUtf8Bytes 'agent-keyring-folder-id')
    return [Convert]::ToBase64String($h, 0, 12)
}

# 새 폴더 키를 동기화 암호로 감싼다. @{ Key; Lock }
function New-KsFolderKey([string]$Pass) {
    $key = Get-KsRandom 32
    $salt = Get-KsRandom 16
    $iv = Get-KsRandom 12
    $k = $script:KsFolderKdf
    $kek = [KsArgon2]::Hash((Get-KsUtf8Bytes $Pass), $salt, $k.t, $k.m, $k.p)
    $w = Invoke-KsGcmEncrypt $kek $iv (Get-KsUtf8Bytes 'agent-keyring-folder-wrap') $key
    $lock = [ordered]@{
        kdf = [ordered]@{ alg = 'argon2id'; t = $k.t; m = $k.m; p = $k.p; salt = [Convert]::ToBase64String($salt) }
        wrap = [ordered]@{ iv = [Convert]::ToBase64String($iv); ct = [Convert]::ToBase64String($w.Ct); tag = [Convert]::ToBase64String($w.Tag) }
        keyId = (Get-KsFolderKeyId $key)
    }
    return @{ Key = $key; Lock = $lock }
}

# 동기화 암호로 폴더 키를 푼다(Lock 은 Read-KsFolderHeader 가 확인한 것). 암호가 틀리면 폴더 오류 badpass
function Open-KsFolderKey([string]$Pass, $Lock) {
    $k = $Lock['kdf']
    $w = $Lock['wrap']
    $kek = [KsArgon2]::Hash((Get-KsUtf8Bytes $Pass), [Convert]::FromBase64String($k['salt']), [int]$k['t'], [int]$k['m'], [int]$k['p'])
    $key = $null
    try {
        $key = [KsCose]::GcmDecrypt($kek, [Convert]::FromBase64String($w['iv']), (Get-KsUtf8Bytes 'agent-keyring-folder-wrap'), [Convert]::FromBase64String($w['ct']), [Convert]::FromBase64String($w['tag']))
    } catch {
        throw (New-KsFolderError '동기화 암호가 맞지 않습니다' 'badpass')
    }
    if ($key.Length -ne 32 -or (Get-KsFolderKeyId $key) -cne [string]$Lock['keyId']) { throw (New-KsFolderError '폴더 키가 파일의 키 ID 와 맞지 않습니다' 'corrupt') }
    return , $key
}

# 본문 AAD: UTF-8(JSON.stringify([형식, 판, 기기 ID, 기기 이름, written, seq, keyId]))
function Get-KsFolderBodyAad($H) {
    $parts = New-Object Collections.Generic.List[string]
    foreach ($v in @($script:KsFolderFormat, $script:KsFolderVersion, $H['device']['id'], $H['device']['name'], $H['written'], $H['seq'], $H['lock']['keyId'])) {
        $parts.Add((ConvertTo-KsJsonText $v))
    }
    return , (Get-KsUtf8Bytes ('[' + ($parts -join ',') + ']'))
}

# 읽은 머리말의 모양을 확인한다. 틀리면 폴더 오류 format
function Test-KsFolderHeader($H) {
    $why = $null
    if (-not ($H -is [Collections.IDictionary]) -or -not ($H['format'] -is [string]) -or $H['format'] -cne $script:KsFolderFormat) { $why = 'format' }
    elseif (-not (Test-KsJsonInt $H['v'] $script:KsFolderVersion $script:KsFolderVersion)) { $why = "v $(ConvertTo-KsJsonText $H['v'])" }
    elseif (-not ($H['device'] -is [Collections.IDictionary]) -or -not ($H['device']['id'] -is [string]) -or -not ($H['device']['name'] -is [string])) { $why = 'device' }
    elseif (-not ($H['written'] -is [string])) { $why = 'written' }
    elseif (-not (Test-KsJsonInt $H['seq'] 0 9007199254740991)) { $why = 'seq' }
    else {
        $l = $H['lock']
        if (-not ($l -is [Collections.IDictionary]) -or -not ($l['kdf'] -is [Collections.IDictionary]) -or -not ($l['wrap'] -is [Collections.IDictionary]) -or -not ($l['keyId'] -is [string])) { $why = 'lock' }
        else {
            $k = $l['kdf']
            $lim = $script:KsFolderKdfLimit
            if (-not ($k['alg'] -is [string]) -or $k['alg'] -cne 'argon2id' -or -not (Test-KsJsonInt $k['t'] 1 $lim.t) -or -not (Test-KsJsonInt $k['p'] 1 $lim.p) -or
                -not (Test-KsJsonInt $k['m'] (8 * [double]$k['p']) $lim.m) -or -not (Test-KsB64 $k['salt'])) { $why = 'lock.kdf' }
            elseif (-not (Test-KsB64 $l['wrap']['iv'] 12) -or -not (Test-KsB64 $l['wrap']['ct'] 32) -or -not (Test-KsB64 $l['wrap']['tag'] 16)) { $why = 'lock.wrap' }
            elseif (-not ($H['data'] -is [Collections.IDictionary]) -or -not (Test-KsB64 $H['data']['iv'] 12) -or -not (Test-KsB64 $H['data']['ct']) -or -not (Test-KsB64 $H['data']['tag'] 16)) { $why = 'data' }
        }
    }
    if ($why) { throw (New-KsFolderError "키링 파일 형식이 아닙니다 ($why)" 'format') }
    return $H
}

# 파일 텍스트의 머리말(암호화된 data 포함)을 풀지 않고 읽는다(folder.js parse). 틀리면 폴더 오류 format
function Read-KsFolderHeader([string]$Text) {
    $h = $null
    try { $h = ConvertFrom-KsJson $Text } catch { throw (New-KsFolderError '키링 파일 형식이 아닙니다 (JSON)' 'format') }
    return (Test-KsFolderHeader $h)
}

# 파일 텍스트를 만든다(folder.js encode). O = @{ Key; Lock; Device = { id; name }; Written; Seq; Body = { items, deleted } }
function ConvertTo-KsFolderFile($O) {
    $iv = Get-KsRandom 12
    $dev = [ordered]@{ id = [string]$O.Device['id']; name = [string]$O.Device['name'] }
    $h = @{ device = $dev; written = [string]$O.Written; seq = [long]$O.Seq; lock = $O.Lock }
    $e = Invoke-KsGcmEncrypt $O.Key $iv (Get-KsFolderBodyAad $h) (Get-KsUtf8Bytes (ConvertTo-KsJsonText $O.Body))
    $file = [ordered]@{
        format = $script:KsFolderFormat; v = $script:KsFolderVersion; device = $dev; written = $h.written; seq = $h.seq; lock = $O.Lock
        data = [ordered]@{ iv = [Convert]::ToBase64String($iv); ct = [Convert]::ToBase64String($e.Ct); tag = [Convert]::ToBase64String($e.Tag) }
    }
    return (ConvertTo-KsJsonText $file 2) + "`n"
}

# 파일 텍스트를 폴더 키로 푼다(folder.js decode). @{ Header; Body }. 폴더 오류: format(키링 파일 아님) · keyid(다른 폴더 키) · corrupt(손상 · 변조)
function ConvertFrom-KsFolderFile([string]$Text, [byte[]]$Key) {
    $h = Read-KsFolderHeader $Text
    if ((Get-KsFolderKeyId $Key) -cne $h['lock']['keyId']) { throw (New-KsFolderError '이 파일은 다른 동기화 암호로 만든 것입니다' 'keyid') }
    $body = $null
    try {
        $d = $h['data']
        $plain = [KsCose]::GcmDecrypt($Key, [Convert]::FromBase64String($d['iv']), (Get-KsFolderBodyAad $h), [Convert]::FromBase64String($d['ct']), [Convert]::FromBase64String($d['tag']))
        $body = ConvertFrom-KsJson ($script:KsUtf8Strict.GetString($plain))
    } catch {
        throw (New-KsFolderError '키링 파일이 손상되었거나 변조되었습니다' 'corrupt')
    }
    if (-not (Test-KsFolderBody $body)) { throw (New-KsFolderError '키링 파일 본문 형식이 맞지 않습니다' 'corrupt') }
    return @{ Header = $h; Body = $body }
}

# 사전에 키가 없거나 그 값이 문자열인지(folder.js optStr)
function Test-KsOptStr($Map, [string]$K) { return -not $Map.Contains($K) -or $Map[$K] -is [string] }

# 푼 본문의 모양(folder.js checkBody): items { 이름: { user, pw, site, memo, orig: 문자열(각각 없어도 됨), hist: [{ user, pw, at: 문자열(없어도 됨) }](없어도 됨) } },
#   deleted { 이름: 문자열 }. 맞지 않는 본문은 손상된 파일로 본다(기기 파일 하나가 나머지 병합을 멈추지 않게)
function Test-KsFolderBody($Body) {
    if (-not ($Body -is [Collections.IDictionary]) -or -not ($Body['items'] -is [Collections.IDictionary]) -or -not ($Body['deleted'] -is [Collections.IDictionary])) { return $false }
    foreach ($n in (Get-KsKeys $Body['items'])) {
        $it = $Body['items'][$n]
        if (-not ($it -is [Collections.IDictionary])) { return $false }
        foreach ($k in @('user', 'pw', 'site', 'memo', 'orig')) { if (-not (Test-KsOptStr $it $k)) { return $false } }
        if ($it.Contains('hist')) {
            if (-not ($it['hist'] -is [Collections.IList]) -or $it['hist'] -is [string]) { return $false }
            foreach ($e in $it['hist']) {
                if (-not ($e -is [Collections.IDictionary])) { return $false }
                foreach ($k in @('user', 'pw', 'at')) { if (-not (Test-KsOptStr $e $k)) { return $false } }
            }
        }
    }
    foreach ($n in (Get-KsKeys $Body['deleted'])) { if (-not ($Body['deleted'][$n] -is [string])) { return $false } }
    return $true
}

# 기기 이름을 파일 이름으로: [A-Za-z0-9._-] 밖의 글자는 _(UTF-16 단위마다), 최대 64자, 뒤에 .keyring
function Get-KsFolderFileName([string]$DeviceName) {
    $b = [regex]::Replace($DeviceName, '[^A-Za-z0-9._-]', '_')
    if ($b.Length -gt 64) { $b = $b.Substring(0, 64) }
    if (-not $b) { $b = 'device' }
    return $b + '.keyring'
}

# 결과 줄에 쓸 기기 이름(folder.js label): 제어 문자(C0 · DEL · C1 · U+2028 · U+2029)와 양방향 서식 문자를 빼고 최대 64 코드 포인트, 남는 것이 없으면 "-".
#   풀지 않은 파일의 이름은 확인되지 않은 값이므로 동기화 출력 · last-sync.log 에서 새 줄(위조한 "실패:" 줄)을 시작하지 못하게 한다
function Get-KsFolderLabel($Name) {
    $s = [regex]::Replace([string]$Name, '[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]', '')
    $sb = New-Object Text.StringBuilder
    $count = 0
    for ($i = 0; $i -lt $s.Length -and $count -lt 64; $i++) {
        [void]$sb.Append($s[$i])
        if ([char]::IsHighSurrogate($s[$i]) -and $i + 1 -lt $s.Length -and [char]::IsLowSurrogate($s[$i + 1])) { $i++; [void]$sb.Append($s[$i]) }
        $count++
    }
    if (-not $sb.Length) { return '-' }
    return $sb.ToString()
}

# ── 값 해시 · 병합(folder.js hashKey · valueHash · effectiveOrig · mergeDevice · snapshot) ──
# 입출력 없는 판정. 항목은 사전 { user, pw, site, memo[, orig, hist, mtime] }. 시각은 ISO 문자열을 Get-KsMs 로 비교한다(읽지 못하는 시각은 더 최근이 아님).
# 이름은 UTF-16 순서로 처리해 어느 OS 에서도 같은 줄이 나온다

function Get-KsFolderHashKey([byte[]]$Key) { return , (Get-KsHmac $Key (Get-KsUtf8Bytes 'agent-keyring-folder-base')) }

# 칸 값(JavaScript 의 "it.user || ''")
function Get-KsFv($It, [string]$K) {
    if (-not ($It -is [Collections.IDictionary])) { return '' }
    $v = $It[$K]
    if ($null -eq $v -or ($v -is [bool] -and -not $v)) { return '' }
    return [string]$v
}

# 값 해시 = base64(HMAC(hk, UTF-8(JSON.stringify([user, pw, site, memo]))))
function Get-KsFolderValueHash([byte[]]$Hk, $It) {
    $s = '[' + (ConvertTo-KsJsonString (Get-KsFv $It 'user')) + ',' + (ConvertTo-KsJsonString (Get-KsFv $It 'pw')) + ',' +
        (ConvertTo-KsJsonString (Get-KsFv $It 'site')) + ',' + (ConvertTo-KsJsonString (Get-KsFv $It 'memo')) + ']'
    return [Convert]::ToBase64String((Get-KsHmac $Hk (Get-KsUtf8Bytes $s)))
}

function Get-KsFolderPick($It) { return [ordered]@{ user = (Get-KsFv $It 'user'); pw = (Get-KsFv $It 'pw'); site = (Get-KsFv $It 'site'); memo = (Get-KsFv $It 'memo') } }

# 항목의 원래 수정 시각: 기록부 항목의 mtime 이 항목의 mtime 과 같으면(받은 뒤 고치지 않음) 기록부의 orig, 아니면 항목의 mtime
function Get-KsEffectiveOrig($Item, $Entry) {
    if ($Entry -is [Collections.IDictionary] -and $Entry['mtime'] -is [string] -and $Entry['mtime'] -ceq $Item['mtime']) { return $Entry['orig'] }
    return $Item['mtime']
}

# 이름을 UTF-16 순서로 정렬한 배열
#   (@() 로 감싸지 않는다: PowerShell 7.7 은 @(List[object]) 에서 "Argument types do not match" 예외를 낸다)
function Get-KsSortedNames($Keys) {
    $l = New-Object Collections.Generic.List[string]
    if ($null -ne $Keys) { foreach ($k in $Keys) { $l.Add([string]$k) } }
    $a = $l.ToArray()
    [Array]::Sort($a, [StringComparer]::Ordinal)
    return , $a
}

# 이름 목록을 대소문자를 가리는 집합으로(읽기 전용 사본 이름 등)
function ConvertTo-KsNameSet($Names) {
    $set = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
    if ($null -ne $Names) { foreach ($n in $Names) { if ($null -ne $n) { [void]$set.Add([string]$n) } } }
    return , $set
}

# 기기 파일 하나에서 받을 것을 정한다(folder.js mergeDevice, 판정표는 폴더 동기화 계획 Task 2). 입력은 고치지 않는다.
#   Local: 이름 -> 항목, OrigOf: 이름 -> 원래 수정 시각(Local 의 모든 이름), ReadOnly: 읽기 전용 사본 이름, OwnDeleted: 이 PC 파일의 deleted,
#   Base: { seq, items: { 이름: { h } } } 또는 $null, Dev: { header: { seq }, body: { items } }, Hk: 값 해시 키, Label: 기기 이름,
#   Unreadable: 목록에는 있지만 값을 읽지 못한 이름. 쓰지도 지우지도 않고 기준 항목을 그대로 두며, 기기 파일이나 기준에 그 이름이 있으면 기준 순번을 올리지 않는다
#   결과 { skip, writes: { 이름: { item, orig } }, deletes, hist: { 이름: [{ user, pw, at }] }, base, lines, counts: { down, delLocal, conflict } }
function Merge-KsFolderDevice($Local, $OrigOf, $ReadOnly, $OwnDeleted, $Base, $Dev, [byte[]]$Hk, [string]$Label, $Unreadable) {
    $devSeq = $Dev['header']['seq']
    $devItems = $Dev['body']['items']
    $baseItems = New-KsMap
    if ($null -ne $Base) { $baseItems = $Base['items'] }
    $own = New-KsMap
    if ($OwnDeleted -is [Collections.IDictionary]) { $own = $OwnDeleted }
    $ro = ConvertTo-KsNameSet $ReadOnly
    $held = ConvertTo-KsNameSet $Unreadable
    $out = [ordered]@{
        skip = $null; writes = (New-KsMap); deletes = (New-KsList); hist = (New-KsMap); base = [ordered]@{ seq = $devSeq; items = (New-KsMap) }
        lines = (New-KsList); counts = [ordered]@{ down = 0; delLocal = 0; conflict = 0 }
    }
    if ($null -ne $Base -and $devSeq -le $Base['seq']) {
        if ($devSeq -lt $Base['seq']) { $out['skip'] = 'stale' } else { $out['skip'] = 'same' }
        foreach ($n in (Get-KsKeys $baseItems)) { $out['base']['items'][$n] = [ordered]@{ h = $baseItems[$n]['h'] } }
        $out['base']['seq'] = $Base['seq']
        if ($out['skip'] -ceq 'stale') { $out['lines'].Add("오래된 파일을 건너뛰었습니다: $Label") }
        return $out
    }
    $names = New-Object Collections.Generic.List[string]
    foreach ($n in (Get-KsKeys $devItems)) { $names.Add($n) }
    foreach ($n in (Get-KsKeys $baseItems)) { if (-not $devItems.Contains($n)) { $names.Add($n) } }
    $kept = $false
    foreach ($n in (Get-KsSortedNames $names)) {
        $D = $null
        $B = $null
        $L = $null
        if ($devItems.Contains($n)) { $D = $devItems[$n] }
        if ($baseItems.Contains($n)) { $B = $baseItems[$n] }
        if ($held.Contains($n)) {
            # 값을 읽지 못한 항목: 이번에는 아무것도 정하지 않는다
            if ($null -ne $B) { $out['base']['items'][$n] = [ordered]@{ h = $B['h'] } }
            $kept = $true
            continue
        }
        if ($Local.Contains($n)) { $L = $Local[$n] }
        $hD = $null
        if ($null -ne $D) {
            $hD = Get-KsFolderValueHash $Hk $D
            $out['base']['items'][$n] = [ordered]@{ h = $hD }
        }
        $recv = $false
        $histAdd = $null
        if ($ro.Contains($n)) {
            # Bitwarden 읽기 전용 사본은 폴더에서 바꾸거나 지우지 않는다
            if ($null -ne $D) { $out['lines'].Add("이름이 겹쳐 받지 않았습니다: $n") }
        } elseif ($null -ne $D) {
            if ($null -ne $B -and $hD -ceq [string]$B['h']) {
                # 지난 병합 뒤 기기 항목이 바뀌지 않음
            } elseif ($null -eq $L) {
                if ($null -eq $B) {
                    if (-not ($own.Contains($n) -and (Get-KsMs $own[$n]) -gt (Get-KsMs $D['orig']))) { $recv = $true }
                } else {
                    $recv = $true
                    $out['lines'].Add("이 PC에서 지워졌지만 $Label 에서 바뀐 항목이라 다시 받았습니다: $n")
                }
            } else {
                $hL = Get-KsFolderValueHash $Hk $L
                if ($hL -ceq $hD) {
                    # 양쪽 값이 같음
                } elseif ($null -ne $B -and $hL -ceq [string]$B['h']) {
                    $recv = $true
                } else {
                    $lOrig = $OrigOf[$n]
                    $devWins = (Get-KsMs $D['orig']) -gt (Get-KsMs $lOrig)
                    if ($devWins) {
                        $recv = $true
                        $histAdd = [ordered]@{ user = (Get-KsFv $L 'user'); pw = (Get-KsFv $L 'pw'); at = $D['orig'] }
                    } else {
                        $histAdd = [ordered]@{ user = (Get-KsFv $D 'user'); pw = (Get-KsFv $D 'pw'); at = $lOrig }
                    }
                    if ($null -ne $B) {
                        $out['counts']['conflict']++
                        $who = '이 PC'
                        if ($devWins) { $who = $Label }
                        $out['lines'].Add("충돌: $n 양쪽에서 바뀌어 최근 수정($who)을 남겼습니다")
                    }
                }
            }
        } elseif ($null -ne $L) {
            if ((Get-KsFolderValueHash $Hk $L) -ceq [string]$B['h']) {
                $out['deletes'].Add($n)
                $out['counts']['delLocal']++
            } else {
                $out['lines'].Add("$Label 에서 지워졌지만 이 PC에서 바뀐 항목이라 남겼습니다: $n")
            }
        }
        if ($recv) {
            $out['writes'][$n] = [ordered]@{ item = (Get-KsFolderPick $D); orig = $D['orig'] }
            $out['counts']['down']++
        }
        if ($null -ne $histAdd) {
            if (-not $out['hist'].Contains($n)) { $out['hist'][$n] = New-KsList }
            $out['hist'][$n].Add($histAdd)
        }
        if ($null -ne $D -and $D['hist'] -is [Collections.IList]) {
            foreach ($e in $D['hist']) {
                if (-not $out['hist'].Contains($n)) { $out['hist'][$n] = New-KsList }
                $out['hist'][$n].Add([ordered]@{ user = (Get-KsFv $e 'user'); pw = (Get-KsFv $e 'pw'); at = $(if ($e -is [Collections.IDictionary]) { $e['at'] } else { $null }) })
            }
        }
    }
    if ($kept) { if ($null -ne $Base) { $out['base']['seq'] = $Base['seq'] } else { $out['base']['seq'] = 0 } }
    return $out
}

# 이전 값 기록 정렬: 최근 것 먼저, 같으면 사용자 이름 · 암호(UTF-16 순서). folder.js histCmp
$script:KsHistCmp = [Comparison[object]] {
    param($a, $b)
    $d = (Get-KsMs $b['at']) - (Get-KsMs $a['at'])
    if (-not [double]::IsNaN($d) -and $d -ne 0) { if ($d -gt 0) { return 1 } else { return -1 } }
    $c = [Math]::Sign([string]::CompareOrdinal([string]$a['user'], [string]$b['user']))
    if ($c) { return $c }
    return [Math]::Sign([string]::CompareOrdinal([string]$a['pw'], [string]$b['pw']))
}

# 이 PC 파일에 쓸 본문(folder.js snapshot). Local: 이름 -> 항목, ReadOnly, OrigOf: 이름 -> 원래 수정 시각(Local 의 모든 이름), Prev: 이전 본문 또는 $null, Hist: 밀린 값, Now: ISO,
#   Unreadable: 목록에는 있지만 값을 읽지 못한 이름. 이전 본문의 항목 · 삭제 기록을 그대로 두고 새 삭제 기록을 만들지 않는다
function New-KsFolderSnapshot($Local, $ReadOnly, $OrigOf, $Prev, $Hist, [string]$Now, $Unreadable) {
    $pItems = New-KsMap
    $pDeleted = New-KsMap
    if ($null -ne $Prev) { $pItems = $Prev['items']; $pDeleted = $Prev['deleted'] }
    if ($null -eq $Hist) { $Hist = New-KsMap }
    $ro = ConvertTo-KsNameSet $ReadOnly
    $held = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
    foreach ($n in (ConvertTo-KsNameSet $Unreadable)) { if (-not $Local.Contains($n)) { [void]$held.Add($n) } }
    $all0 = New-Object Collections.Generic.List[string]
    foreach ($n in $Local.get_Keys()) { $all0.Add([string]$n) }
    foreach ($n in $held) { $all0.Add($n) }
    $items = New-KsMap
    foreach ($n in (Get-KsSortedNames $all0)) {
        if ($ro.Contains($n)) { continue }
        if ($held.Contains($n)) {
            if ($pItems.Contains($n) -and $pItems[$n] -is [Collections.IDictionary]) {
                $p = $pItems[$n]
                $ph = New-KsList
                if ($p['hist'] -is [Collections.IList]) { foreach ($e in $p['hist']) { $ph.Add([ordered]@{ user = $e['user']; pw = $e['pw']; at = $e['at'] }) } }
                $items[$n] = [ordered]@{ user = (Get-KsFv $p 'user'); pw = (Get-KsFv $p 'pw'); site = (Get-KsFv $p 'site'); memo = (Get-KsFv $p 'memo'); orig = $p['orig']; hist = $ph }
            }
            continue
        }
        $cur = Get-KsFolderPick $Local[$n]
        $all = New-Object Collections.Generic.List[object]
        if ($pItems.Contains($n) -and $pItems[$n] -is [Collections.IDictionary] -and $pItems[$n]['hist'] -is [Collections.IList]) {
            foreach ($e in $pItems[$n]['hist']) { if ($e -is [Collections.IDictionary]) { $all.Add($e) } }
        }
        if ($Hist.Contains($n)) { foreach ($e in $Hist[$n]) { $all.Add($e) } }
        $all.Sort($script:KsHistCmp)
        $seen = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
        $kept = New-KsList
        foreach ($e in $all) {
            $k = '[' + (ConvertTo-KsJsonText $e['user']) + ',' + (ConvertTo-KsJsonText $e['pw']) + ']'
            if (-not $seen.Contains($k) -and -not ($e['user'] -is [string] -and $e['user'] -ceq $cur['user'] -and $e['pw'] -is [string] -and $e['pw'] -ceq $cur['pw']) -and $kept.Count -lt $script:KsFolderHistMax) {
                [void]$seen.Add($k)
                $kept.Add([ordered]@{ user = $e['user']; pw = $e['pw']; at = $e['at'] })
            }
        }
        $items[$n] = [ordered]@{ user = $cur['user']; pw = $cur['pw']; site = $cur['site']; memo = $cur['memo']; orig = $OrigOf[$n]; hist = $kept }
    }
    $deleted = New-KsMap
    # PowerShell 변수 이름은 대소문자를 가리지 않으므로 $Now 와 다른 이름을 쓴다
    $nowMs = Get-KsMs $Now
    foreach ($n in (Get-KsKeys $pDeleted)) {
        if (-not $Local.Contains($n) -and $nowMs - (Get-KsMs $pDeleted[$n]) -le $script:KsFolderTombDays * 86400000.0) { $deleted[$n] = $pDeleted[$n] }
    }
    foreach ($n in (Get-KsKeys $pItems)) {
        if (-not $Local.Contains($n) -and -not $ro.Contains($n) -and -not $held.Contains($n)) { $deleted[$n] = $Now }
    }
    return [ordered]@{ items = $items; deleted = $deleted }
}

# ── 저장 위치 · 파일 입출력 ─────────────────────────────────

function Get-KsFolderConfDir { return (Join-Path (Get-KsBwConfDir) 'folder') }
function Get-KsFolderSelfFile { return (Join-Path (Get-KsFolderConfDir) 'self.keyring') }
function Get-KsFolderLockFile { return (Join-Path (Get-KsFolderConfDir) 'lock.json') }
function Get-KsFolderSeenFile { return (Join-Path (Get-KsFolderConfDir) 'last-in') }
function Get-KsFolderBaseDir { return (Join-Path (Get-KsFolderConfDir) 'base') }
function Get-KsLedgerFile { return (Join-Path (Get-KsBwConfDir) 'orig.json') }

# 파일 내용(UTF-8). 없거나 읽지 못하면 $null
function Read-KsText([string]$Path) {
    try { if ([IO.File]::Exists($Path)) { return [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) } } catch { }
    return $null
}

# JSON 파일. 없거나 형식이 틀리면 $null
function Read-KsJsonFile([string]$Path) {
    $t = Read-KsText $Path
    if ($null -eq $t) { return $null }
    $v = $null
    try { $v = ConvertFrom-KsJson $t } catch { return $null }
    return , $v
}

# 임시 파일에 쓴 뒤 바꿔 넣는다(동기화 폴더에서 파일이 잠깐이라도 없어 보이지 않게). 폴더가 없으면 만든다
function Write-KsReplaceText([string]$Path, [string]$Text) {
    $tmp = "$Path.$PID.tmp"
    try {
        $dir = [IO.Path]::GetDirectoryName($Path)
        if (-not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
        [IO.File]::WriteAllText($tmp, $Text, $script:KsUtf8NoBom)
        if ([IO.File]::Exists($Path)) {
            # 백업 경로는 [NullString]::Value 로 넘긴다($null 은 빈 문자열로 바뀌어 Replace 가 늘 실패한다).
            #   Replace 를 받지 않는 파일 시스템(일부 네트워크 · USB)이면 덮어쓴다
            try { [IO.File]::Replace($tmp, $Path, [NullString]::Value) } catch { [IO.File]::Copy($tmp, $Path, $true); [IO.File]::Delete($tmp) }
        } else {
            [IO.File]::Move($tmp, $Path)
        }
    } catch {
        try { if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) } } catch { }
        throw (New-KsBwError "파일을 쓰지 못했습니다: $Path ($(Get-KsInnerMessage $_))" 1)
    }
}

function Remove-KsPath([string]$Path) { Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction SilentlyContinue }

# config.json(이 파일의 JSON 함수로 읽음: 문자열을 날짜로 바꾸지 않음). 없으면 빈 사전, 형식이 틀리면 $null
function Read-KsConfJson {
    $f = Join-Path (Get-KsBwConfDir) 'config.json'
    if (-not [IO.File]::Exists($f)) { return (New-KsMap) }
    $c = Read-KsJsonFile $f
    if ($c -is [Collections.IDictionary]) { return $c }
    return $null
}

function Write-KsConfJson($Conf) {
    $dir = Get-KsBwConfDir
    [void](New-Item -ItemType Directory -Force -Path $dir)
    Write-KsReplaceText (Join-Path $dir 'config.json') ((ConvertTo-KsJsonText $Conf 2) + "`n")
}

# 설정의 폴더 부분. @{ Path; Id; Name } (없으면 빈 문자열)
function Get-KsFolderConf {
    $o = @{ Path = ''; Id = ''; Name = '' }
    $c = Read-KsConfJson
    if (-not (Test-KsHas $c 'folder') -or -not ($c['folder'] -is [Collections.IDictionary])) { return $o }
    $f = $c['folder']
    if ($f['path'] -is [string]) { $o.Path = $f['path'] }
    if ($f['device'] -is [Collections.IDictionary]) {
        if ($f['device']['id'] -is [string]) { $o.Id = $f['device']['id'] }
        if ($f['device']['name'] -is [string]) { $o.Name = $f['device']['name'] }
    }
    return $o
}

# 기본 기기 이름: 컴퓨터 이름
function Get-KsHostName {
    if ($env:COMPUTERNAME) { return $env:COMPUTERNAME }
    try { $n = [Environment]::MachineName; if ($n) { return $n } } catch { }
    return 'windows'
}

function Get-KsUserHome {
    if ($env:USERPROFILE) { return $env:USERPROFILE }
    return $HOME
}

# 입력한 폴더 경로를 절대 경로로(환경 변수 · "~" 를 풀고, 상대 경로는 현재 폴더 기준, "." · ".." 정리)
function Resolve-KsFolderPath([string]$Path) {
    $x = [Environment]::ExpandEnvironmentVariables($Path.Trim())
    $h = Get-KsUserHome
    if ($x -eq '~') { $x = $h }
    elseif ($x.StartsWith('~/') -or $x.StartsWith('~\')) { $x = Join-Path $h $x.Substring(2) }
    $cwd = [Environment]::CurrentDirectory
    try { $loc = Get-Location; if ($loc.Provider.Name -eq 'FileSystem') { $cwd = $loc.ProviderPath } } catch { }
    $full = [IO.Path]::GetFullPath([IO.Path]::Combine($cwd, $x))
    $root = [IO.Path]::GetPathRoot($full)
    if ($full.Length -gt $root.Length) { $full = $full.TrimEnd('\', '/') }
    return $full
}

# 시각을 "MM-dd HH:mm"(이 PC 시간대)로. 읽지 못하면 "-"
function Format-KsShortTime($T) {
    try {
        if ($T -is [datetime]) { return $T.ToLocalTime().ToString('MM-dd HH:mm', $script:KsInv) }
        $ms = Get-KsMs $T
        if ([double]::IsNaN($ms)) { return '-' }
        return [DateTimeOffset]::FromUnixTimeMilliseconds([long]$ms).LocalDateTime.ToString('MM-dd HH:mm', $script:KsInv)
    } catch { return '-' }
}

# 폴더의 .keyring 파일 이름(UTF-16 순서). 폴더가 없으면 빈 배열
function Get-KsFolderFileNames([string]$Dir) {
    if (-not [IO.Directory]::Exists($Dir)) { return , @() }
    $names = New-Object Collections.Generic.List[string]
    foreach ($full in [IO.Directory]::GetFiles($Dir)) {
        $n = [IO.Path]::GetFileName($full)
        if ($n -cmatch $script:KsFolderFileRe -and -not $n.StartsWith('._')) { $names.Add($n) }
    }
    return , (Get-KsSortedNames $names)
}

# 폴더의 .keyring 파일들(이름순). 머리말을 읽지 못하면 Header 는 $null
#   @{ File; Full; Text; Header; Mtime(UTC); Stamp = "수정 시각:크기" } 를 하나씩 낸다(부르는 쪽은 @() 로 받음)
function Get-KsFolderScan([string]$Dir) {
    foreach ($file in (Get-KsFolderFileNames $Dir)) {
        $full = Join-Path $Dir $file
        $fi = New-Object IO.FileInfo $full
        if (-not $fi.Exists) { continue }
        $text = ''
        $header = $null
        if ($fi.Length -le $script:KsFolderFileMax) {
            $t = Read-KsText $full
            if ($null -ne $t) { $text = $t }
            try { $header = Read-KsFolderHeader $text } catch { $header = $null }
        }
        @{ File = $file; Full = $full; Text = $text; Header = $header; Mtime = $fi.LastWriteTimeUtc; Stamp = "$($fi.LastWriteTimeUtc.Ticks):$($fi.Length)" }
    }
}

# ── 기록부(orig.json) · 자격 증명 관리자 항목 ────────────────

# 원래 수정 시각 기록부 { 이름: { mtime, orig, ro } }. 값은 두지 않는다
function Read-KsLedger {
    $book = New-KsMap
    $o = Read-KsJsonFile (Get-KsLedgerFile)
    if ($o -is [Collections.IDictionary]) {
        foreach ($n in (Get-KsKeys $o)) { if ($o[$n] -is [Collections.IDictionary]) { $book[$n] = $o[$n] } }
    }
    return , $book
}

function Write-KsLedger($Book) { Write-KsReplaceText (Get-KsLedgerFile) (ConvertTo-KsJsonText $Book) }

# 기록부 항목. Ro 면 읽기 전용 표시를 붙인다
function New-KsLedgerEntry([string]$Mtime, $Orig, [bool]$Ro) {
    $e = New-KsMap
    $e['mtime'] = $Mtime
    $e['orig'] = $Orig
    if ($Ro) { $e['ro'] = $true }
    return , $e
}

# 기록부 항목에 읽기 전용 표시가 있는지
function Test-KsLedgerRo($Book, [string]$Name) { return (Test-KsHas $Book $Name) -and (Test-KsHas $Book[$Name] 'ro') -and $Book[$Name]['ro'] -eq $true }

# 기록부에 읽기 전용 표시를 붙인다(항목이 없으면 자격 증명 관리자의 수정 시각으로 만든다)
function Set-KsLedgerRo($Book, [string]$Name, [string]$Mtime) {
    if (-not ($Book[$Name] -is [Collections.IDictionary])) { $Book[$Name] = New-KsLedgerEntry $Mtime $Mtime $true; return }
    $Book[$Name]['ro'] = $true
}

# 자격 증명 관리자 항목 맵(Get-KsLocalItems)의 항목을 병합 함수가 쓰는 모양으로: { user, pw, site, memo, mtime }
function ConvertTo-KsFolderItem($It) {
    $o = New-KsMap
    $o['user'] = [string]$It.User
    $o['pw'] = [string]$It.Password
    $o['site'] = [string]$It.Site
    $o['memo'] = [string]$It.Memo
    $o['mtime'] = [string]$It.Modified
    return , $o
}

function Get-KsFolderView($Local) {
    $view = New-KsMap
    foreach ($n in (Get-KsKeys $Local)) { $view[$n] = ConvertTo-KsFolderItem $Local[$n] }
    return , $view
}

# 이름 -> 원래 수정 시각(기록부로 구함)
function Get-KsFolderOrigMap($View, $Book) {
    $m = New-KsMap
    foreach ($n in (Get-KsKeys $View)) { $m[$n] = Get-KsEffectiveOrig $View[$n] $Book[$n] }
    return , $m
}

# ── 연결 상태 ───────────────────────────────────────────────

# 연결 상태. 설정의 폴더 경로 · 기기 ID 와 폴더 키가 모두 있을 때만 @{ Path; Device = { id, name }; Key }, 아니면 $null
function Get-KsFolderState {
    $f = Get-KsFolderConf
    if (-not $f.Path -or -not $f.Id) { return $null }
    $c = Read-KsCred $script:KsFolderKeyItem
    if (-not $c -or -not $c.Password) { return $null }
    $key = $null
    try { $key = [Convert]::FromBase64String($c.Password) } catch { return $null }
    if ($key.Length -ne 32) { return $null }
    $name = $f.Name
    if (-not $name) { $name = Get-KsHostName }
    return @{ Path = $f.Path; Device = [ordered]@{ id = $f.Id; name = $name }; Key = $key }
}

# 폴더 설정과 폴더 키 항목이 있는지. 값은 읽지 않으므로 잠겨 있어도 승인 창이 뜨지 않는다(상태 표시 · 새 파일 확인용)
function Test-KsFolderKey {
    $f = Get-KsFolderConf
    return [bool]($f.Path -and $f.Id -and (Read-KsLocal $script:KsFolderKeyItem))
}

# 키링 초기화(lock.ps1 Reset-KsLock)가 부른다. folder\self.keyring 을 지우고, 기기 ID 가 있으면 설정에 folder.resetAt 을 남긴다.
#   표시가 있는 동안 다시 연결한 폴더의 첫 동기화가 이 PC 예전 파일의 항목을 받고 삭제 기록을 만들지 않는다(리눅스 folder.js markReset 과 같음)
function Set-KsFolderReset {
    Remove-KsPath (Get-KsFolderSelfFile)
    $c = Read-KsConfJson
    if ($null -eq $c -or -not ($c['folder'] -is [Collections.IDictionary]) -or -not ($c['folder']['device'] -is [Collections.IDictionary]) -or -not $c['folder']['device']['id']) { return }
    $c['folder']['resetAt'] = Get-KsNowIso
    Write-KsConfJson $c
}

function Test-KsFolderReset {
    $c = Read-KsConfJson
    return [bool]($null -ne $c -and $c['folder'] -is [Collections.IDictionary] -and $c['folder']['resetAt'])
}

# Bitwarden 다른 폴더의 읽기 전용 사본 이름. 폴더 파일에 넣지 않고 폴더에서 받지도 않는다.
#   bitwarden\base.json 의 ro 항목과 기록부의 ro 항목을 합친다. 기록부의 표시는 Bitwarden 이 사본을 받을 때 붙고
#   자격 증명 관리자에서 그 항목이 없어질 때까지 남는다(Bitwarden 해지 · 동기화 중간 실패 · base.json 손상 때도 사본을 내보내지 않기 위함).
#   Local 을 주면 base.json 이 ro 로 표시한 이름 가운데 자격 증명 관리자에 있는 것도 기록부에 표시한다(이 판 전에 받은 사본. 그 뒤 base.json 이 없어져도 내보내지 않음)
function Get-KsReadOnlyNames($Book, $Local) {
    $names = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
    $b = Read-KsJsonFile (Get-KsBwBaseFile)
    if ((Test-KsHas $b 'items') -and $b['items'] -is [Collections.IDictionary]) {
        foreach ($n in (Get-KsKeys $b['items'])) {
            $e = $b['items'][$n]
            if (-not ((Test-KsHas $e 'ro') -and $e['ro'] -eq $true)) { continue }
            [void]$names.Add($n)
            if ($null -ne $Book -and $null -ne $Local -and $Local.Contains($n)) { Set-KsLedgerRo $Book $n ([string]$Local[$n].Modified) }
        }
    }
    if ($null -ne $Book) {
        foreach ($n in (Get-KsKeys $Book)) { if (Test-KsLedgerRo $Book $n) { [void]$names.Add($n) } }
    }
    return , (Get-KsSortedNames $names)
}

# 이 PC 가 마지막으로 쓴 파일: folder\self.keyring 과 폴더의 이 PC 기기 ID 파일 가운데 순번이 가장 큰 것.
#   Seq 는 풀 수 없는 파일(다른 키)까지 포함한 가장 큰 순번이다(다시 연결한 뒤에도 순번이 줄지 않게). @{ Seq; Body; Header }
function Get-KsFolderOwnPrev($St) {
    $texts = New-Object Collections.Generic.List[string]
    $self = Read-KsText (Get-KsFolderSelfFile)
    if ($self) { $texts.Add($self) }
    foreach ($x in @(Get-KsFolderScan $St.Path)) {
        if ($null -ne $x.Header -and $x.Header['device']['id'] -ceq $St.Device['id']) { $texts.Add($x.Text) }
    }
    $out = @{ Seq = 0L; Body = $null; Header = $null }
    foreach ($t in $texts) {
        $h = $null
        try { $h = Read-KsFolderHeader $t } catch { continue }
        if ($h['device']['id'] -cne $St.Device['id']) { continue }
        if ($h['seq'] -gt $out.Seq) { $out.Seq = [long]$h['seq'] }
        if ($null -ne $out.Header -and $h['seq'] -le $out.Header['seq']) { continue }
        try {
            $d = ConvertFrom-KsFolderFile $t $St.Key
            $out.Body = $d.Body
            $out.Header = $d.Header
        } catch {
            # 다른 키 · 손상된 사본은 이전 기록으로 쓰지 않는다
        }
    }
    return $out
}

# 이 PC 파일 머리말에 넣을 감싼 폴더 키. folder\lock.json, 없으면 같은 키 ID 의 파일 머리말에서
function Get-KsFolderLock($St) {
    $kid = Get-KsFolderKeyId $St.Key
    $saved = Read-KsJsonFile (Get-KsFolderLockFile)
    if ($saved -is [Collections.IDictionary] -and $saved['keyId'] -is [string] -and $saved['keyId'] -ceq $kid) { return $saved }
    $texts = New-Object Collections.Generic.List[string]
    $self = Read-KsText (Get-KsFolderSelfFile)
    if ($self) { $texts.Add($self) }
    foreach ($x in @(Get-KsFolderScan $St.Path)) { if ($x.Text) { $texts.Add($x.Text) } }
    foreach ($t in $texts) {
        $h = $null
        try { $h = Read-KsFolderHeader $t } catch { continue }
        if ($h['lock']['keyId'] -ceq $kid) {
            Write-KsReplaceText (Get-KsFolderLockFile) (ConvertTo-KsJsonText $h['lock'])
            return $h['lock']
        }
    }
    throw (New-KsBwError '폴더 키의 감싼 값(folder\lock.json)을 찾지 못했습니다. "kc.ps1 folder-connect" 로 다시 연결하십시오.' 1)
}

# 기기 파일별 병합 기준 { seq, items: { 이름: { h } } }. 없거나 틀리면 $null
function Read-KsFolderBase([string]$Id) {
    $b = Read-KsJsonFile (Join-Path (Get-KsFolderBaseDir) "$Id.json")
    if ($b -is [Collections.IDictionary] -and (Test-KsJsonInt $b['seq'] 0 9007199254740991) -and $b['items'] -is [Collections.IDictionary]) { return $b }
    return $null
}

function Write-KsFolderBase([string]$Id, $B) {
    $o = New-KsMap
    $o['seq'] = $B['seq']
    $o['items'] = $B['items']
    Write-KsReplaceText (Join-Path (Get-KsFolderBaseDir) "$Id.json") (ConvertTo-KsJsonText $o)
}

# 마지막으로 읽은 폴더 파일들의 { 파일 이름: "수정 시각:크기" }
function Read-KsFolderSeen {
    $s = Read-KsJsonFile (Get-KsFolderSeenFile)
    if ($s -is [Collections.IDictionary]) { return $s }
    return (New-KsMap)
}

function Write-KsFolderSeen($Seen) { Write-KsReplaceText (Get-KsFolderSeenFile) (ConvertTo-KsJsonText $Seen) }

# ── 연결 · 해지 ─────────────────────────────────────────────

# 기본 동기화 폴더(%USERPROFILE%\agent-keyring)
function Get-KsFolderDefault { return (Join-Path (Get-KsUserHome) 'agent-keyring') }

# 입력한 폴더 경로(비면 기본 폴더)를 절대 경로로. 경로로 풀 수 없으면 폴더 오류(칸 path)
function Resolve-KsFolderInput($Path) {
    $want = ''
    if ($Path -is [string]) { $want = $Path.Trim() }
    if (-not $want) { $want = Get-KsFolderDefault }
    try { return (Resolve-KsFolderPath $want) }
    catch { throw (New-KsFolderError "폴더 경로가 올바르지 않습니다: $want ($(Get-KsInnerMessage $_))" 'format' 'path') }
}

# 폴더가 없으면 만든다. 같은 경로에 파일이 있거나 만들지 못하면 폴더 오류(칸 path)
function New-KsFolderDir([string]$Dir) {
    if ([IO.File]::Exists($Dir)) { throw (New-KsFolderError "폴더가 아닙니다: $Dir" 'format' 'path') }
    if (-not [IO.Directory]::Exists($Dir)) {
        try { [void][IO.Directory]::CreateDirectory($Dir) }
        catch { throw (New-KsFolderError "폴더를 만들지 못했습니다: $Dir ($(Get-KsInnerMessage $_))" 'format' 'path') }
    }
}

# 폴더를 연결한다. O = 사전 { path, name, pass, confirm }. 폴더가 없으면 만든다(path 가 비면 %USERPROFILE%\agent-keyring).
#   폴더에 .keyring 파일이 없으면 confirm 이 pass 와 같아야 하고 새 폴더 키를 만들며, 있으면 동기화 암호로 풀리는 첫 파일의 키를 쓴다.
#   같은 이름 파일(Windows 는 대소문자를 가리지 않음)이 다른 기기 것이면 폴더 오류 name.
#   기기 ID 는 설정에 있으면 다시 쓰고(해지 뒤 다시 연결해도 같은 파일을 이 PC 것으로 앎), 없으면 새로 만든다. 결과 줄을 낸다
function Connect-KsFolder($O) {
    $pass = ''
    if ($O['pass'] -is [string]) { $pass = $O['pass'] }
    # 글자 수는 유니코드 코드 포인트로 센다(JavaScript Array.from(pass).length 와 같음)
    $count = $pass.Length - [regex]::Matches($pass, '[\ud800-\udbff][\udc00-\udfff]').Count
    if ($count -lt $script:KsFolderMinPass) { throw (New-KsFolderError "동기화 암호는 $($script:KsFolderMinPass)자 이상이어야 합니다" 'badpass' 'pass') }
    $dir = Resolve-KsFolderInput $O['path']
    $name = ''
    if ($O['name'] -is [string]) { $name = $O['name'].Trim() }
    if (-not $name) { $name = Get-KsHostName }
    $c = Read-KsConfJson
    if ($null -eq $c) { throw (New-KsBwError "설정 파일 형식이 틀렸습니다: $(Join-Path (Get-KsBwConfDir) 'config.json')" 1) }
    $old = $c['folder']
    if (-not ($old -is [Collections.IDictionary])) { $old = New-KsMap }
    $id = ''
    if ($old['device'] -is [Collections.IDictionary] -and $old['device']['id'] -is [string]) { $id = $old['device']['id'] }
    if (-not $id) { $id = [guid]::NewGuid().ToString().ToLowerInvariant() }
    New-KsFolderDir $dir
    $files = @(Get-KsFolderScan $dir | Where-Object { $null -ne $_.Header })
    $mine = Get-KsFolderFileName $name
    # Windows 의 파일 이름은 대소문자를 가리지 않으므로 대소문자만 다른 이름도 같은 이름으로 본다
    $same = $null
    foreach ($x in $files) { if ($x.File -eq $mine -and $x.Header['device']['id'] -cne $id) { $same = $x; break } }
    if ($null -ne $same) {
        throw (New-KsFolderError "폴더에 같은 이름의 다른 기기 파일이 있습니다: $mine. 기기 이름을 바꾸십시오." 'name' 'name')
    }
    $key = $null
    $lock = $null
    if (-not $files.Count) {
        if (-not ($O['confirm'] -is [string]) -or $O['confirm'] -cne $pass) { throw (New-KsFolderError '암호 확인이 동기화 암호와 다릅니다' 'badpass' 'confirm') }
        $r = New-KsFolderKey $pass
        $key = $r.Key
        $lock = $r.Lock
    } else {
        # 키가 다른 파일이 섞여 있으면 풀리는 첫 파일의 키를 쓴다(키 ID 마다 한 번만 시도)
        $tried = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
        foreach ($x in $files) {
            $l = $x.Header['lock']
            if (-not $tried.Add([string]$l['keyId'])) { continue }
            try {
                $key = Open-KsFolderKey $pass $l
                $lock = $l
            } catch {
                if (-not (Get-KsFolderErrorCode $_)) { throw }
            }
            if ($null -ne $key) { break }
        }
        if ($null -eq $key) { throw (New-KsFolderError '동기화 암호가 맞지 않습니다' 'badpass' 'pass') }
    }
    $kid = Get-KsFolderKeyId $key
    $prev = $null
    try { $prev = Read-KsCred $script:KsFolderKeyItem } catch { $prev = $null }
    if (-not $prev -or $prev.User -cne $kid) {
        # 다른 폴더 키로 만든 병합 기준은 값 해시가 맞지 않으므로 버린다
        Remove-KsPath (Get-KsFolderBaseDir)
    }
    Write-KsCred $script:KsFolderKeyItem $kid ([Convert]::ToBase64String($key)) 'agent-keyring 내부 항목: 폴더 동기화 키'
    Write-KsReplaceText (Get-KsFolderLockFile) (ConvertTo-KsJsonText $lock)
    $dev = New-KsMap
    $dev['id'] = $id
    $dev['name'] = $name
    $old['path'] = $dir
    $old['device'] = $dev
    $c['folder'] = $old
    Write-KsConfJson $c
    $how = '새 동기화 암호'
    if ($files.Count) { $how = '폴더에 있는 파일의 동기화 암호' }
    "폴더 동기화를 연결했습니다: $dir (기기 이름 $name, $how)"
}

# 폴더 동기화를 해지한다: 폴더 키(keyring/KS_FOLDER_KEY), 병합 기준, 설정의 폴더 경로를 지운다. 기기 ID · 기기 이름, folder\self.keyring, 자격 증명 관리자 항목은 남긴다.
#   -RemoveFile 이면 폴더의 이 PC 파일(기기 ID 가 이 PC 인 <기기 이름>.keyring)도 지운다. 결과 줄을 낸다
function Disconnect-KsFolder([switch]$RemoveFile) {
    $c = Read-KsConfJson
    $f = Get-KsFolderConf
    '폴더 동기화를 해지했습니다. 지운 것: 폴더 키(keyring/KS_FOLDER_KEY), 병합 기준, 설정의 폴더 경로'
    try { Remove-KsCred $script:KsFolderKeyItem } catch { }
    if (Read-KsLocal $script:KsFolderKeyItem) { "실패: keyring/$($script:KsFolderKeyItem) 을 지우지 못했습니다" }
    foreach ($p in @((Get-KsFolderBaseDir), (Get-KsFolderLockFile), (Get-KsFolderSeenFile))) { Remove-KsPath $p }
    $removed = $false
    if ($RemoveFile -and $f.Path -and $f.Id) {
        $file = Get-KsFolderFileName $f.Name
        $full = Join-Path $f.Path $file
        $mine = $false
        try { $mine = (Read-KsFolderHeader (Read-KsText $full))['device']['id'] -ceq $f.Id } catch { $mine = $false }
        if ($mine) {
            try { [IO.File]::Delete($full); $removed = -not [IO.File]::Exists($full) } catch { $removed = $false }
        }
        if ($removed) { "이 PC 파일을 폴더에서 지웠습니다: $file" } else { "폴더에서 이 PC 파일을 찾지 못했습니다: $file" }
    }
    if ((Test-KsHas $c 'folder') -and $c['folder'] -is [Collections.IDictionary]) {
        # 연결된 폴더를 해지하면 초기화 표시도 지운다(초기화는 해지 뒤 표시를 남김). 연결돼 있지 않으면 그대로 둔다
        if ($c['folder']['path']) { $c['folder'].Remove('resetAt') }
        $c['folder'].Remove('path')
        Write-KsConfJson $c
    }
    $other = ''
    if ($removed) { $other = '다른 기기 ' }
    "자격 증명 관리자의 항목과 폴더 안의 ${other}파일은 그대로입니다."
}

# ── 셋업 창용(bw.ps1 Invoke-KsSyncSetup) ────────────────────

# 폴더 칸의 경로에 키링 파일(머리말을 읽을 수 있는 .keyring)이 없으면 $true(폴더가 없거나 경로를 풀 수 없을 때도). 이때 새 동기화 암호라 암호 확인 칸이 필요하다
function Test-KsFolderNeedsConfirm($Path) {
    $dir = $null
    try { $dir = Resolve-KsFolderInput $Path } catch { return $true }
    if (-not [IO.Directory]::Exists($dir)) { return $true }
    foreach ($x in @(Get-KsFolderScan $dir)) { if ($null -ne $x.Header) { return $false } }
    return $true
}

# 연결된 폴더의 경로 · 기기 이름만 바꾼다(셋업 창에서 동기화 암호를 비운 채 저장). 폴더 키 · 기기 ID 는 그대로 쓴다. St = Get-KsFolderState, O = 사전 { path, name }.
#   폴더가 없으면 만든다. 새 폴더에 다른 폴더 키의 파일만 있으면 동기화 암호를 요구한다(폴더 오류 badpass, 칸 pass).
#   같은 이름(대소문자 무시)의 다른 기기 파일이 있으면 폴더 오류 name. 결과 줄을 낸다
function Update-KsFolder($St, $O) {
    $dir = Resolve-KsFolderInput $O['path']
    $name = ''
    if ($O['name'] -is [string]) { $name = $O['name'].Trim() }
    if (-not $name) { $name = Get-KsHostName }
    New-KsFolderDir $dir
    $files = @(Get-KsFolderScan $dir | Where-Object { $null -ne $_.Header })
    $kid = Get-KsFolderKeyId $St.Key
    $ours = $false
    foreach ($x in $files) { if ([string]$x.Header['lock']['keyId'] -ceq $kid) { $ours = $true; break } }
    if ($files.Count -and -not $ours) { throw (New-KsFolderError '폴더의 파일과 동기화 암호가 다릅니다. 동기화 암호를 입력하십시오.' 'badpass' 'pass') }
    $mine = Get-KsFolderFileName $name
    foreach ($x in $files) {
        if ($x.File -eq $mine -and $x.Header['device']['id'] -cne $St.Device['id']) {
            throw (New-KsFolderError "폴더에 같은 이름의 다른 기기 파일이 있습니다: $mine. 기기 이름을 바꾸십시오." 'name' 'name')
        }
    }
    if ($dir -ceq $St.Path -and $name -ceq $St.Device['name']) { '폴더 동기화 설정은 그대로입니다.'; return }
    $c = Read-KsConfJson
    if ($null -eq $c) { throw (New-KsBwError "설정 파일 형식이 틀렸습니다: $(Join-Path (Get-KsBwConfDir) 'config.json')" 1) }
    $f = $c['folder']
    if (-not ($f -is [Collections.IDictionary])) { $f = New-KsMap }
    $dev = New-KsMap
    $dev['id'] = $St.Device['id']
    $dev['name'] = $name
    $f['path'] = $dir
    $f['device'] = $dev
    $c['folder'] = $f
    Write-KsConfJson $c
    "폴더 동기화 설정을 바꿨습니다: $dir (기기 이름 $name)"
}

# 기기 이름을 바꾼 뒤 폴더에 남은 예전 이름의 이 PC 파일을 지운다. 결과 줄(지웠거나 지우지 못했을 때만).
#   지우는 조건: 두 이름의 파일 이름이 다르고(대소문자만 다르면 같은 파일), 새 이름 파일과 예전 이름 파일의 머리말 기기 ID 가 모두 이 PC 이고,
#   새 이름 파일의 순번이 더 클 때(새 이름으로 쓴 뒤. 해지 --remove-file 과 같은 기기 ID 판정)
function Remove-KsFolderOldFile([string]$OldName) {
    $f = Get-KsFolderConf
    if (-not $f.Path -or -not $f.Id -or -not $OldName) { return }
    $newName = $f.Name
    if (-not $newName) { $newName = Get-KsHostName }
    $oldFile = Get-KsFolderFileName $OldName
    $newFile = Get-KsFolderFileName $newName
    if ($oldFile -eq $newFile) { return }
    $oldFull = Join-Path $f.Path $oldFile
    $hOld = $null
    $hNew = $null
    try { $hOld = Read-KsFolderHeader (Read-KsText $oldFull) } catch { return }
    try { $hNew = Read-KsFolderHeader (Read-KsText (Join-Path $f.Path $newFile)) } catch { return }
    if ($hOld['device']['id'] -cne $f.Id -or $hNew['device']['id'] -cne $f.Id -or $hNew['seq'] -le $hOld['seq']) { return }
    try { [IO.File]::Delete($oldFull) } catch { }
    if ([IO.File]::Exists($oldFull)) { "실패: 예전 이름의 이 PC 파일을 폴더에서 지우지 못했습니다: $oldFile" }
    else { "예전 이름의 이 PC 파일을 폴더에서 지웠습니다: $oldFile" }
}

# 셋업 창 폴더 탭의 상태 줄: "MM-dd HH:mm 동기화 / 기기 N대"(마지막 폴더 받기 · 쓰기 시각 = folder\last-in 의 수정 시각, 폴더의 기기 수).
#   연결되지 않았으면 "연결 안 됨", 폴더 키가 없으면 "연결 안 됨 (폴더 키 없음)", 폴더에 접근할 수 없으면 "... / 폴더에 접근할 수 없음"
function Get-KsFolderStatusText {
    $f = Get-KsFolderConf
    if (-not $f.Path) { return '연결 안 됨' }
    if (-not (Test-KsFolderKey)) { return '연결 안 됨 (폴더 키 없음)' }
    $fi = New-Object IO.FileInfo (Get-KsFolderSeenFile)
    $when = '연결됨'
    if ($fi.Exists) { $when = "$(Format-KsShortTime $fi.LastWriteTimeUtc) 동기화" }
    if (-not [IO.Directory]::Exists($f.Path)) { return "$when / 폴더에 접근할 수 없음" }
    $ids = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
    foreach ($x in @(Get-KsFolderScan $f.Path)) { if ($null -ne $x.Header) { [void]$ids.Add([string]$x.Header['device']['id']) } }
    return "$when / 기기 $($ids.Count)대"
}

# ── 받기 · 쓰기 ─────────────────────────────────────────────

# 폴더 받기: 폴더의 다른 기기 파일을 자격 증명 관리자에 반영한다. 이 PC 기기 ID 의 파일은 이름과 관계없이 빼고,
#   같은 기기 ID 의 파일이 여럿이면 순번이 가장 큰 것 하나만 병합한다. 읽지 못한 파일은 줄만 내고 그 기기의 기준을 바꾸지 않는다.
#   쓴 항목은 기록부(Book)에 (쓴 직후 다시 읽은 수정 시각, 원래 수정 시각)으로 남긴다. 쓰거나 지우지 못한 항목이 있으면 그 기기의 기준 순번을 올리지 않아 다음 동기화가 다시 판정한다.
#   이름 규칙(영문 대문자 · 숫자 · _)에 맞지 않거나 내부용(KS_) 이름은 받지 않는다(다른 기기 파일이 내부 항목을 덮어쓰지 못하게)
#   Local: 같은 실행의 자격 증명 관리자 항목 맵(Get-KsLocalItems). 쓰기 · 지우기 결과를 반영한다
#   Unreadable: 목록에는 있지만 값을 읽지 못한 이름. 병합에서 빼고(쓰지도 지우지도 않음) 그 이름의 기준은 그대로 둔다
#   결과 @{ Lines; Counts = @{ Down; DelLocal; Conflict; Fail }; Missing; Items; Hist(밀린 값, Invoke-KsFolderOut 이 씀) }
function Invoke-KsFolderIn($Book, $Local, $St, $Unreadable) {
    $res = @{ Lines = (New-Object Collections.Generic.List[string]); Counts = @{ Down = 0; DelLocal = 0; Conflict = 0; Fail = 0 }; Missing = $false; Items = 0; Hist = (New-KsMap) }
    if (-not [IO.Directory]::Exists($St.Path)) {
        $res.Lines.Add("폴더에 접근할 수 없습니다: $($St.Path)")
        $res.Missing = $true
        return $res
    }
    $hk = Get-KsFolderHashKey $St.Key
    $ro = Get-KsReadOnlyNames $Book $Local
    $own = Get-KsFolderOwnPrev $St
    # 키링 초기화 뒤 첫 동기화: 이 PC 의 예전 파일도 기준 없이 합친다(그 파일에만 있던 항목을 받음). 받지 못했으면 Block 에 까닭을 담아 쓰기를 막는다
    $reset = Test-KsFolderReset
    $res.Block = New-Object Collections.Generic.List[string]
    $res.Merged = New-Object Collections.Generic.List[string]
    $ownDeleted = New-KsMap
    if ($null -ne $own.Body) { $ownDeleted = $own.Body['deleted'] }
    $view = Get-KsFolderView $Local
    $seen = New-KsMap
    $byDev = New-KsMap
    foreach ($x in @(Get-KsFolderScan $St.Path)) {
        $seen[$x.File] = $x.Stamp
        if ($null -eq $x.Header -or $x.Header['device']['id'] -cnotmatch $script:KsDeviceIdRe) {
            $res.Lines.Add("손상된 파일을 건너뛰었습니다: $($x.File)")
            continue
        }
        $id = $x.Header['device']['id']
        if ($id -ceq $St.Device['id'] -and -not $reset) { continue }
        if (-not $byDev.Contains($id) -or $x.Header['seq'] -gt $byDev[$id].Header['seq']) { $byDev[$id] = $x }
    }
    $picked = New-KsMap
    foreach ($id in (Get-KsKeys $byDev)) { $picked[$byDev[$id].File] = $byDev[$id] }
    foreach ($fname in (Get-KsSortedNames $picked.get_Keys())) {
        $x = $picked[$fname]
        $dev = $null
        $mine = $x.Header['device']['id'] -ceq $St.Device['id']
        try { $dev = ConvertFrom-KsFolderFile $x.Text $St.Key }
        catch {
            if ($mine -and (Get-KsFolderErrorCode $_) -ceq 'keyid') {
                $res.Block.Add("이 PC 의 예전 파일 $($x.File) 은 다른 동기화 암호로 만들어져 항목을 되찾지 못했습니다. 그 파일의 동기화 암호로 다시 연결하거나, 그 파일을 폴더 밖으로 옮긴 뒤 다시 동기화하십시오")
            } elseif ($mine) {
                $res.Lines.Add("경고: 이 PC 의 예전 파일 $($x.File) 을 읽지 못해 그 파일의 항목은 되찾지 못했습니다")
                continue
            }
            # 풀지 못한 파일의 기기 이름은 확인되지 않은 값이라 줄바꿈 · 제어 문자를 뺀다(Get-KsFolderLabel)
            if ((Get-KsFolderErrorCode $_) -ceq 'keyid') { $res.Lines.Add("다른 동기화 암호로 만든 파일을 건너뛰었습니다: $(Get-KsFolderLabel $x.Header['device']['name'])") }
            else { $res.Lines.Add("손상된 파일을 건너뛰었습니다: $($x.File)") }
            continue
        }
        $items = New-KsMap
        foreach ($n in (Get-KsKeys $dev.Body['items'])) {
            if ((Test-KsName $n) -and -not (Test-KsInternal $n)) { $items[$n] = $dev.Body['items'][$n] }
        }
        $id = $dev.Header['device']['id']
        $base = $null
        if (-not $mine) { $base = Read-KsFolderBase $id }
        $r = Merge-KsFolderDevice -Local $view -OrigOf (Get-KsFolderOrigMap $view $Book) -ReadOnly $ro -OwnDeleted $ownDeleted -Base $base `
            -Dev @{ header = $dev.Header; body = @{ items = $items } } -Hk $hk -Label (Get-KsFolderLabel $dev.Header['device']['name']) -Unreadable $Unreadable
        $failed = New-Object Collections.Generic.List[string]
        foreach ($n in (Get-KsKeys $r['writes'])) {
            $w = $r['writes'][$n]
            $it = $w['item']
            $chk = $null
            try {
                Write-KsLocal $n $it['user'] $it['pw'] $it['site'] $it['memo']
                $chk = Read-KsLocal $n -WithPassword
            } catch { $chk = $null }
            if ($chk -and [string]$chk.Password -ceq [string]$it['pw']) {
                $Local[$n] = $chk
                $view[$n] = ConvertTo-KsFolderItem $chk
                $Book[$n] = New-KsLedgerEntry ([string]$chk.Modified) $w['orig'] $false
                $res.Counts.Down++
            } else {
                $failed.Add($n)
                $res.Counts.Fail++
            }
        }
        foreach ($n in $r['deletes']) {
            $gone = $false
            try { [void](Remove-KsLocal $n); $gone = -not (Read-KsLocal $n) } catch { $gone = $false }
            if ($gone) {
                $Local.Remove($n)
                $view.Remove($n)
                $Book.Remove($n)
                $res.Counts.DelLocal++
            } else {
                $failed.Add($n)
                $res.Counts.Fail++
            }
        }
        $res.Counts.Conflict += $r['counts']['conflict']
        foreach ($l in $r['lines']) { $res.Lines.Add($l) }
        foreach ($n in $failed) {
            if ($r['writes'].Contains($n)) { $res.Lines.Add("실패: $n 자격 증명 관리자에 쓰지 못했습니다") } else { $res.Lines.Add("실패: $n 자격 증명 관리자에서 지우지 못했습니다") }
            # 반영하지 못한 항목은 예전 기준으로 둬서 다음 동기화가 다시 판정하게 한다
            if ($null -ne $base -and $base['items'].Contains($n)) { $r['base']['items'][$n] = $base['items'][$n] } else { $r['base']['items'].Remove($n) }
        }
        if ($failed.Count) {
            # 순번을 올리면 다음 동기화가 같은 파일을 "변경 없음"으로 건너뛰어 다시 시도하지 않는다. 반영한 항목은 새 해시라 다시 받지 않는다
            if ($null -ne $base) { $r['base']['seq'] = $base['seq'] } else { $r['base']['seq'] = 0 }
            if ($mine) { $res.Block.Add("키링 초기화 뒤 이 PC 의 예전 파일에서 받은 항목을 자격 증명 관리자에 반영하지 못했습니다: $($failed -join ', '). 다시 동기화하십시오") }
        }
        # 이 PC 파일의 기준은 남기지 않는다(다음 동기화부터 이 PC 파일은 다시 받지 않음)
        if ($mine) { $res.Merged.Add($x.File) } else { Write-KsFolderBase $id $r['base'] }
        foreach ($n in (Get-KsKeys $r['hist'])) {
            if (-not $res.Hist.Contains($n)) { $res.Hist[$n] = New-KsList }
            foreach ($e in $r['hist'][$n]) { $res.Hist[$n].Add($e) }
        }
    }
    Write-KsFolderSeen $seen
    $res.Items = $Local.Count
    if ($reset -and $null -ne $Unreadable -and $Unreadable.Count) {
        $res.Block.Add("값을 읽지 못한 항목이 있어 키링 초기화 뒤 첫 쓰기를 하지 않았습니다: $($Unreadable -join ', '). 자격 증명 관리자를 확인한 뒤 다시 동기화하십시오")
    }
    return $res
}

# 폴더의 기기 파일 목록 줄 "  <파일>   MM-dd HH:mm (이 PC)" 을 낸다
function Get-KsFolderFileLines([string]$Path, [string]$DeviceId) {
    $files = @(Get-KsFolderScan $Path)
    $w = 0
    foreach ($x in $files) { if ($x.File.Length -gt $w) { $w = $x.File.Length } }
    foreach ($x in $files) {
        $t = Format-KsShortTime $x.Mtime
        if ($null -ne $x.Header) { $t = Format-KsShortTime $x.Header['written'] }
        $me = ''
        if ($null -ne $x.Header -and $DeviceId -and $x.Header['device']['id'] -ceq $DeviceId) { $me = ' (이 PC)' }
        "  $($x.File.PadRight($w))   $t$me"
    }
}

# 폴더 쓰기: 자격 증명 관리자 상태(읽기 전용 사본 제외)로 이 PC 파일과 folder\self.keyring 을 쓴다(임시 파일 -> 바꿔 넣기).
#   본문이 직전 파일과 같고 폴더에 그 파일이 그대로 있으면 다시 쓰지 않는다. 기록부에서 자격 증명 관리자에 없는 이름은 뺀다
#   Local: 같은 실행의 자격 증명 관리자 항목 맵(폴더 받기 · Bitwarden 결과 반영), Hist: 같은 실행의 폴더 받기가 모은 밀린 값.
#   Unreadable: 목록에는 있지만 값을 읽지 못한 이름. 이 PC 파일의 직전 항목을 그대로 두고 삭제 기록을 만들지 않는다.
#   "폴더 <경로>" 와 기기 파일 목록 줄을 낸다. 폴더에 접근할 수 없으면 아무것도 내지 않는다(폴더 받기가 이미 알림)
#   In: 같은 실행의 폴더 받기 결과(Invoke-KsFolderIn). 키링 초기화 뒤 첫 쓰기에서 이 PC 의 예전 파일을 받았는지 확인하는 데 쓴다
function Invoke-KsFolderOut($Book, $Local, $St, $Hist, $Unreadable, $In) {
    if (-not [IO.Directory]::Exists($St.Path)) { return }
    $reset = Test-KsFolderReset
    if ($reset -and ($null -eq $In -or $In.Block.Count)) {
        # 이 PC 예전 파일을 아직 받지 못했다. 덮어쓰면 그 파일에만 있던 항목을 잃는다
        if ($null -ne $In) { throw (New-KsBwError ($In.Block -join '. ') 1) }
        throw (New-KsBwError '키링 초기화 뒤 이 PC 의 예전 파일에서 아직 받지 못해 쓰지 않았습니다. 다시 동기화하십시오' 1)
    }
    $ro = Get-KsReadOnlyNames $Book $Local
    $own = Get-KsFolderOwnPrev $St
    $now = Get-KsNowIso
    $view = Get-KsFolderView $Local
    # 초기화 뒤 첫 쓰기는 예전 파일을 이전 기록으로 쓰지 않는다(지운 항목을 삭제로 기록하지 않게). 순번은 이어 간다
    $prev = $own.Body
    if ($reset) { $prev = $null }
    $body = New-KsFolderSnapshot -Local $view -ReadOnly $ro -OrigOf (Get-KsFolderOrigMap $view $Book) -Prev $prev -Hist $Hist -Now $now -Unreadable $Unreadable
    # 암호화된 값(ks1:)이 있으면 파일을 쓰지 않는다
    foreach ($n in (Get-KsKeys $body['items'])) {
        Assert-KsPlain $n $body['items'][$n]['pw']
        if ($body['items'][$n]['hist'] -is [Collections.IList]) { foreach ($e in $body['items'][$n]['hist']) { Assert-KsPlain $n $e['pw'] } }
    }
    $held = ConvertTo-KsNameSet $Unreadable
    foreach ($n in (Get-KsKeys $Book)) { if (-not $Local.Contains($n) -and -not $held.Contains($n)) { $Book.Remove($n) } }
    $file = Get-KsFolderFileName $St.Device['name']
    $target = Join-Path $St.Path $file
    $same = $false
    if (-not $reset -and $null -ne $own.Body -and $own.Header['device']['name'] -ceq $St.Device['name'] -and (ConvertTo-KsCanon $own.Body) -ceq (ConvertTo-KsCanon $body)) {
        try {
            $h = Read-KsFolderHeader (Read-KsText $target)
            $same = $h['device']['id'] -ceq $St.Device['id'] -and $h['seq'] -eq $own.Seq
        } catch { $same = $false }
    }
    if ($reset -and [IO.File]::Exists($target) -and $In.Merged -cnotcontains $file) {
        # 합치지 못한(손상 · 크기 초과) 이 PC 의 예전 파일은 덮어쓰기 전에 복사해 둔다
        $keep = Join-Path (Get-KsFolderConfDir) "reset-prev-$([DateTime]::Now.ToString('yyyyMMdd-HHmmss')).keyring"
        [void][IO.Directory]::CreateDirectory((Get-KsFolderConfDir))
        try { [IO.File]::Copy($target, $keep, $false) }
        catch { throw (New-KsBwError "이 PC 의 예전 파일 $file 을 복사해 두지 못해 덮어쓰지 않았습니다 ($(Get-KsInnerMessage $_))" 1) }
        "경고: 합치지 못한 이 PC 의 예전 파일 $file 을 덮어쓰기 전에 $keep 로 복사했습니다"
    }
    if (-not $same) {
        $text = ConvertTo-KsFolderFile @{ Key = $St.Key; Lock = (Get-KsFolderLock $St); Device = $St.Device; Written = $now; Seq = ($own.Seq + 1); Body = $body }
        Write-KsReplaceText $target $text
        Write-KsReplaceText (Get-KsFolderSelfFile) $text
    }
    if ($reset) {
        $c = Read-KsConfJson
        if ($null -ne $c -and $c['folder'] -is [Collections.IDictionary]) { $c['folder'].Remove('resetAt'); Write-KsConfJson $c }
    }
    # 이 PC 가 쓴 파일은 자동 받기 대상이 아니다
    $fi = New-Object IO.FileInfo $target
    if ($fi.Exists) {
        $seen = Read-KsFolderSeen
        $seen[$file] = "$($fi.LastWriteTimeUtc.Ticks):$($fi.Length)"
        Write-KsFolderSeen $seen
    }
    "폴더 $($St.Path)"
    Get-KsFolderFileLines $St.Path $St.Device['id']
}

# 자동 받기용: 폴더에 이 PC 가 아닌 기기의 .keyring 파일 가운데 마지막 폴더 받기 이후 바뀐(새로 생겼거나 수정 시각 · 크기가 다른) 것이 있는지.
#   복사 도구가 원래 수정 시각을 유지해도 알 수 있게 "이후" 가 아니라 "다른지" 로 본다. 폴더가 없거나 폴더 키가 없으면 $false
function Test-KsFolderFresh {
    $f = Get-KsFolderConf
    if (-not $f.Path -or -not $f.Id -or -not [IO.Directory]::Exists($f.Path)) { return $false }
    $seen = Read-KsFolderSeen
    $changed = $false
    foreach ($n in (Get-KsFolderFileNames $f.Path)) {
        $fi = New-Object IO.FileInfo (Join-Path $f.Path $n)
        if (-not $fi.Exists -or ($seen.Contains($n) -and [string]$seen[$n] -ceq "$($fi.LastWriteTimeUtc.Ticks):$($fi.Length)")) { continue }
        $mine = $false
        try { $mine = (Read-KsFolderHeader (Read-KsText $fi.FullName))['device']['id'] -ceq $f.Id } catch { $mine = $false }
        if (-not $mine) { $changed = $true; break }
    }
    # 폴더 키가 없으면 받아도 병합할 수 없다
    return $changed -and (Test-KsFolderKey)
}

# folder-status 출력 줄을 낸다
function Get-KsFolderStatus {
    $f = Get-KsFolderConf
    $st = $false
    if ($f.Path) { $st = Test-KsFolderKey }
    $conn = '안 됨'
    if ($st) { $conn = '됨' } elseif ($f.Path) { $conn = '안 됨 (폴더 키 없음)' }
    $show = { param($v) if ($v) { $v } else { '-' } }
    "폴더: $(& $show $f.Path)"
    "기기 이름: $(& $show $f.Name)"
    "기기 ID: $(& $show $f.Id)"
    "연결: $conn"
    if (-not $f.Path) { return }
    if (-not [IO.Directory]::Exists($f.Path)) {
        "폴더에 접근할 수 없습니다: $($f.Path)"
        return
    }
    $ids = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
    foreach ($x in @(Get-KsFolderScan $f.Path)) { if ($null -ne $x.Header) { [void]$ids.Add([string]$x.Header['device']['id']) } }
    "기기: $($ids.Count)대"
    Get-KsFolderFileLines $f.Path $f.Id
}

# ── 동기화 순서(폴더 받기 -> Bitwarden -> 폴더 쓰기) ────────

# Bitwarden 동기화의 예외를 결과 줄로: 첫 줄이 요약이면(일부 항목 실패) 그대로, 아니면 "실패:" 를 붙인다
function ConvertTo-KsBwFailLines($ErrorRecord) {
    $i = 0
    foreach ($l in ($ErrorRecord.Exception.Message -split "`n")) {
        if ($i -eq 0 -and $l -notmatch '^동기화했습니다') { "실패: $l" } else { $l }
        $i++
    }
}

# 동기화(macOS bw.js cmdSync 와 같은 순서 · 출력). @{ Lines; Code } 를 돌려준다(sync.ps1 이 출력 · last-sync.log 를 맡음).
#   폴더가 연결돼 있지 않으면 Bitwarden 동기화만 한다(예전과 같은 출력 · 종료 코드).
#   폴더가 연결돼 있으면 (1) 폴더 받기 (2) Bitwarden 동기화(연결돼 있으면) (3) 폴더 쓰기 순서로 한다.
#   출력: 요약 줄(Bitwarden 이 있으면 Bitwarden 요약 다음에 "폴더 받기:" 줄), 폴더 받기 줄, Bitwarden 줄, "폴더 <경로>" 와 기기 파일 목록.
#   종료 코드는 Bitwarden 결과를 따른다(오프라인 2 등). 폴더에 접근할 수 없는 것은 경고 줄만 내고, 폴더에서 받은 항목을 쓰지 못하면 1.
#   한 단계의 예외는 "실패:" 줄로 바꾸고 다음 단계를 계속한다. 기록부는 finally 에서 쓴다(중간에 실패한 Bitwarden 동기화가 붙인 ro 표시를 잃지 않게).
#   자격 증명 관리자는 처음에 한 번만 읽고 세 단계가 같은 맵을 고쳐 쓴다. 동기화가 쓴 항목의 수정 시각은 쓴 직후 확인하려고 다시 읽을 때 함께 얻는다.
#   자격 증명 관리자 목록을 읽지 못하면 세 단계를 모두 하지 않는다(빈 목록을 모두 지운 것으로 보지 않게). 목록에는 있지만 값을 읽지 못한 항목은 세 단계 모두 건드리지 않고 실패 줄을 낸다
#   잠겨 있으면(임시 잠금 포함) 아무것도 읽기 전에 승인을 받는다. 받지 못하면 종료 코드 6 의 예외
function Invoke-KsSync {
    Assert-KsReady
    $book = Read-KsLedger
    $before = ConvertTo-KsJsonText $book
    $lines = New-Object Collections.Generic.List[string]
    $code = 0
    $f = Get-KsFolderConf
    if (-not $f.Path) {
        try {
            foreach ($l in @(Invoke-KsBwSync -Book $book)) { $lines.Add($l) }
        } catch {
            foreach ($l in @(ConvertTo-KsBwFailLines $_)) { $lines.Add($l) }
            $code = Get-KsErrorCode $_
        } finally {
            if ((ConvertTo-KsJsonText $book) -cne $before) { Write-KsLedger $book }
        }
        return @{ Lines = $lines.ToArray(); Code = $code }
    }
    $c = Read-KsBwConfigFile
    $bwOn = [bool]($c.bitwarden -and $c.bitwarden.server)
    try {
        $st = $null
        try { $st = Get-KsFolderState } catch { $st = $null }
        $unreadable = New-Object 'Collections.Generic.List[string]'
        $local = $null
        try { $local = Get-KsLocalItems $unreadable }
        catch {
            $lines.Add("실패: 자격 증명 관리자 항목 목록을 읽지 못해 동기화하지 않았습니다 ($(Get-KsInnerMessage $_))")
            return @{ Lines = $lines.ToArray(); Code = 1 }
        }
        $fin = $null
        $finError = $null
        if ($st) {
            try { $fin = Invoke-KsFolderIn $book $local $st $unreadable }
            catch { $finError = Get-KsInnerMessage $_ }
        }
        $bwLines = New-Object Collections.Generic.List[string]
        if ($bwOn) {
            try {
                foreach ($l in @(Invoke-KsBwSync -Book $book -Local $local -Unreadable $unreadable)) { $bwLines.Add($l) }
            } catch {
                foreach ($l in @(ConvertTo-KsBwFailLines $_)) { $bwLines.Add($l) }
                $code = Get-KsErrorCode $_
            }
        }
        if (-not $st) {
            $head = '실패: 폴더 키(keyring/KS_FOLDER_KEY)가 없어 폴더와 동기화하지 못했습니다. "kc.ps1 folder-connect" 로 다시 연결하십시오.'
            if (-not $code) { $code = 1 }
        } elseif ($null -ne $finError) {
            $head = "실패: 폴더에서 받지 못했습니다 ($finError)"
            if (-not $code) { $code = 1 }
        } elseif ($fin.Missing) {
            $head = $fin.Lines[0]
        } else {
            $n = $fin.Counts
            if ($bwOn) { $head = "폴더 받기: 받음 $($n.Down), 지움 $($n.DelLocal), 충돌 $($n.Conflict)" }
            else { $head = "동기화했습니다: 받음 $($n.Down), 자격 증명 관리자에서 지움 $($n.DelLocal), 충돌 $($n.Conflict), 실패 $($n.Fail) (항목 $($fin.Items)개)" }
            if ($n.Fail -and -not $code) { $code = 1 }
        }
        if ($bwLines.Count) { $lines.Add($bwLines[0]) }
        $lines.Add($head)
        if ($unreadable.Count) {
            $lines.Add((Get-KsUnreadableLine $unreadable))
            if (-not $code) { $code = 1 }
        }
        if ($null -ne $fin -and -not $fin.Missing) { foreach ($l in $fin.Lines) { $lines.Add($l) } }
        for ($i = 1; $i -lt $bwLines.Count; $i++) { $lines.Add($bwLines[$i]) }
        if ($st) {
            try {
                $hist = $null
                if ($null -ne $fin) { $hist = $fin.Hist }
                foreach ($l in @(Invoke-KsFolderOut $book $local $st $hist $unreadable $fin)) { $lines.Add($l) }
            } catch {
                $lines.Add("실패: 폴더에 쓰지 못했습니다 ($(Get-KsInnerMessage $_))")
                if (-not $code) { $code = 1 }
            }
        }
    } finally {
        if ((ConvertTo-KsJsonText $book) -cne $before) { Write-KsLedger $book }
    }
    return @{ Lines = $lines.ToArray(); Code = $code }
}
