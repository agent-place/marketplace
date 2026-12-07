# agent-keyring 동기화 (Windows). macOS 의 sync.sh + sync.js 와 같은 규칙 · 같은 파일 형식으로 자격 증명 관리자의 keyring/ 항목(옮기기 전 예전 접두어 포함)을 맞춘다.
#   동기화 위치: secrets.json.age(전체 항목, 모든 PC 공개 키로 암호화) · recipients.txt(PC 별 공개 키)
#   git: %APPDATA%\agent-keyring\sync-repo 에 저장소 브랜치를 받아 병합 후 올림. 인증은 셋업에서 고른 방식(gh 로그인 · 토큰 입력(keyring/KS_GIT_TOKEN, git-cred.ps1). 예전 설정의 keyring/ 항목 · 이 PC 의 git 설정도 읽음)
#   folder: 셋업에서 고른 폴더(구글 드라이브 · iCloud Drive 데스크톱 앱이 동기화)에 바로 씀. 예전 값 gdrive · icloud 도 같게 처리
#   병합: 마지막 동기화본(base) 기준 3방향. 한쪽만 바뀌면 그쪽, 양쪽이 다르면 최근 수정 우선(삭제보다 남은 값 우선)
#   base 는 올리기에 성공한 뒤에만 갱신한다. 값 · 비밀 키는 age 의 표준 입력으로만 넘긴다
#   묶음 형식(version 2): rev(쓸 때마다 1 증가) · id(쓸 때마다 새 값) · history(이전 id 목록) · writer · updated · recipients · approved · revoked · items · deleted
#   승인된 PC(approved)의 공개 키로만 암호화한다. 승인 규칙은 trust.ps1 (macOS sync.js 와 같음)
#   base 의 id 가 원격 id 또는 history 에 있으면 이어진 것으로 보고 3방향 병합, 아니면(클라우드 미반영 · 동시 쓰기 · 충돌 사본) 안전 병합
#   base 가 있는데 원격 파일이 없으면 멈춘다(받지 않은 파일을 "전부 삭제됨"으로 읽어 모든 PC 의 항목을 지우지 않게)
#   동기화는 양자 내성 키만 쓴다. X25519 로만 암호화된 예전 형식 원격 파일 · base · 충돌 사본은 버리고 다시 만든다
#   시험용 환경 변수 KS_SYNC_FILTER: 정규식에 맞는 이름만 다룸
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File sync.ps1 [-Approve <키|이름>] [-Remove <키|이름>]
#   -Approve: recipients.txt 에서 승인을 기다리는 새 PC 를 승인 (공개 키 전체 · 앞부분(age1 포함 10자 이상) · 기기 이름)
#   -Remove: PC 승인 취소(recipients.txt 에서도 지움). 둘 다 쉼표로 여럿. 사용자가 PC 정보를 보고 확인한 뒤에만 쓴다
# 동기화할 때 이 PC 의 age 키가 없거나 예전 형식이면 새로 만든다(kc.ps1 Initialize-KsAgeKey). 새 PC 면 공개 키를 올려 승인 대기로 끝난다
# 출력: 항목별 처리 요약(합니다체) 뒤에 끝 안내(trust.ps1 의 승인 대기 · 승인 요청, 마지막 줄은 질문)를 둔다.
#   값은 출력하지 않는다. 같은 내용을 last-sync.log 에 남긴다. 종료 코드: 0 성공(승인 대기 포함), 1 실패
param([string[]]$Approve = @(), [string[]]$Remove = @())
# -File 로 부르면 배열 인자가 "a,b" 한 문자열로 오므로 쉼표로 나눔
$approveSel = @($Approve | ForEach-Object { "$_".Split(',') } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$removeSel = @($Remove | ForEach-Object { "$_".Split(',') } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
. (Join-Path $PSScriptRoot 'kc.ps1')
. (Join-Path $PSScriptRoot 'trust.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

# 결과를 %APPDATA%\agent-keyring\last-sync.log 에 남김(목록 알림 Invoke-KsSyncNotice 가 읽음). 끝에 "== 결과: 종료 코드 N · <UTC 시각> ==" 줄.
# 자기 자신을 한 번 더 실행해 출력을 화면과 기록에 함께 보낸다. 다른 동기화가 진행 중이라 멈춘 때는 남기지 않음
if (-not $env:KS_SYNC_LOGGED) {
    $env:KS_SYNC_LOGGED = '1'
    $logDir = Get-KsConfDir
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
    $childArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath)
    if ($approveSel.Count) { $childArgs += @('-Approve', ($approveSel -join ',')) }
    if ($removeSel.Count) { $childArgs += @('-Remove', ($removeSel -join ',')) }
    $outLines = New-Object Collections.Generic.List[string]
    & powershell.exe @childArgs 2>&1 | ForEach-Object { $line = "$_"; $outLines.Add($line); $line }
    $code = $LASTEXITCODE
    if ($code -ne 0 -and @($outLines | Where-Object { $_ -like '*다른 동기화가 진행 중*' }).Count) { exit $code }
    $outLines.Add("== 결과: 종료 코드 $code · $((Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")) ==")
    $logFile = Join-Path $logDir 'last-sync.log'
    $tmp = "$logFile.$PID"
    [IO.File]::WriteAllLines($tmp, [string[]]$outLines, (New-Object Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $tmp -Destination $logFile -Force
    exit $code
}
# 외부 명령(git)의 stderr 가 오류로 바뀌어 멈추지 않게 Continue 로 두고 종료 코드로 판단
$ErrorActionPreference = 'Continue'
$utf8 = New-Object Text.UTF8Encoding($false)

$confDir = Get-KsConfDir
$confFile = Join-Path $confDir 'config.json'
$baseFile = Join-Path $confDir 'sync-base.age'
$tombstoneDays = 90
$formatVersion = 2
$historyMax = 100
$remoteName = 'secrets.json.age'
# 양자 내성 키(age1pq1…)로 암호화한 파일 헤더의 수신자 종류. age 1.3 기준
$pqStanza = 'mlkem768x25519'

function Stop-Sync([string]$Message) {
    "실패: $Message"
    exit 1
}

if (-not (Test-Path $confFile)) { Stop-Sync '설정 파일이 없습니다. 셋업을 먼저 실행하십시오.' }
$config = Get-Content $confFile -Raw -Encoding UTF8 | ConvertFrom-Json
$method = if ($config.sync) { $config.sync.method } else { 'none' }
if (-not $method -or $method -eq 'none') {
    '동기화가 꺼져 있습니다. 셋업에서 방식을 고르십시오.'
    exit 0
}
if (-not (Test-KsAge)) {
    if (-not (Install-KsAge)) { Stop-Sync '동기화에 age 가 필요합니다 (자동 설치 실패). winget install FiloSottile.age 로 설치한 뒤 다시 동기화하십시오.' }
}
# 이 PC 의 키가 없거나 예전 형식이면 새로 만듦(셋업을 다시 열지 않아도 됨). 새 PC 면 이 동기화에서 공개 키가 올라가 승인 대기가 됨
$ageKey = Initialize-KsAgeKey
if (-not $ageKey.Ok) { Stop-Sync "$(Get-KsDeviceName) 의 동기화 키를 준비하지 못했습니다. $($ageKey.Note)" }
if ($ageKey.Created) { $ageKey.Note }
$filter =if ($env:KS_SYNC_FILTER) { $env:KS_SYNC_FILTER } else { $null }

# 외부 명령 실행. 표준 입력은 BOM 없는 UTF-8 바이트로 넘김
function Invoke-Native([string]$Exe, [string[]]$Arguments, [string]$InputText = $null) {
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = (Get-Command $Exe).Source
    $psi.Arguments = ($Arguments | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $utf8
    $psi.StandardErrorEncoding = $utf8
    # .NET Framework 는 표준 입력 쓰기 도구를 Console.InputEncoding 으로 만들고 시작하자마자 비워(AutoFlush) 그 인코딩의 BOM 을 먼저 보낸다.
    # 콘솔 코드 페이지가 UTF-8(65001)이면 age 입력 앞에 BOM 이 붙어 비밀 키를 읽지 못하거나, 암호문 안 JSON 앞에 BOM 이 들어가 macOS 가 읽지 못함.
    # 프로세스를 시작하는 동안만 BOM 없는 UTF-8 로 바꿈 (콘솔이 없는 숨은 창이면 바꾸지 못해도 그대로 진행)
    $savedInput = $null
    try { $savedInput = [Console]::InputEncoding; [Console]::InputEncoding = $utf8 } catch { }
    try { $p = [Diagnostics.Process]::Start($psi) } finally { if ($savedInput) { try { [Console]::InputEncoding = $savedInput } catch { } } }
    $outTask = $p.StandardOutput.ReadToEndAsync()
    $errTask = $p.StandardError.ReadToEndAsync()
    if ($null -ne $InputText) {
        $bytes = $utf8.GetBytes($InputText)
        $p.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    }
    $p.StandardInput.Close()
    $p.WaitForExit()
    return @{ Out = $outTask.Result; Err = $errTask.Result; Code = $p.ExitCode }
}

function Test-InScope([string]$Name) {
    return (Test-KsName $Name) -and -not (Test-KsInternal $Name) -and (-not $filter -or $Name -match $filter)
}

function ConvertTo-Hash($Object) {
    $h = @{}
    if ($Object) {
        foreach ($p in $Object.PSObject.Properties) { $h[$p.Name] = $p.Value }
    }
    return $h
}

function Read-Bundle([string]$Path, [string]$Identity, [switch]$Soft) {
    if (-not (Test-Path -LiteralPath $Path)) { return @{ items = @{}; deleted = @{}; recipients = @(); approved = $null; revoked = @{}; history = @(); id = $null; rev = 0; writer = ''; updated = '' } }
    $r = Invoke-Native 'age' @('-d', '-i', '-', $Path) ($Identity + "`n")
    if ($r.Code -ne 0) {
        if ($Soft) { return $null }
        Stop-Sync "복호화하지 못했습니다 ($Path): $($r.Err.Trim())"
    }
    $data = $r.Out | ConvertFrom-Json
    $items = @{}
    foreach ($p in $data.items.PSObject.Properties) { $items[$p.Name] = ConvertTo-Hash $p.Value }
    $rev = 0
    if ($data.rev) { $rev = [int]$data.rev }
    # 승인 목록. 없으면(2.1.x 이하가 쓴 파일) $null
    $approved = $null
    if ($null -ne $data.approved) {
        $approved = @{}
        foreach ($p in $data.approved.PSObject.Properties) { $approved[$p.Name] = New-KsApproval $p.Value ([string]$p.Value.approvedAt) ([string]$p.Value.approvedBy) }
    }
    return @{
        items = $items; deleted = (ConvertTo-Hash $data.deleted); recipients = @($data.recipients | Where-Object { $_ })
        approved = $approved; revoked = (ConvertTo-Hash $data.revoked)
        history = @($data.history | Where-Object { $_ }); id = $data.id; rev = $rev; writer = [string]$data.writer; updated = [string]$data.updated
    }
}

# 양자 내성 키로는 읽을 수 없는 예전 형식(X25519 로만 암호화) age 파일이면 $true. 헤더의 수신자 줄('-> <종류> …')만 읽는다
# age 는 양자 내성 수신자와 X25519 수신자를 한 파일에 섞지 않으므로 종류 하나로 가른다
function Test-OldFormat([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    $types = @()
    foreach ($line in [Text.Encoding]::GetEncoding(28591).GetString([IO.File]::ReadAllBytes($Path)).Split("`n")) {
        if ($line.StartsWith('---')) { break }
        if ($line.StartsWith('-> ')) { $types += $line.Split(' ')[1] }
    }
    return [bool]($types.Count -and $types -notcontains $pqStanza)
}

function Write-Bundle([string]$Path, [string[]]$Recipients, [string]$Plain) {
    $ageArgs = @('-e', '-o', $Path)
    foreach ($r in $Recipients) { $ageArgs += @('-r', $r) }
    $r = Invoke-Native 'age' $ageArgs $Plain
    if ($r.Code -ne 0) { Stop-Sync "암호화하지 못했습니다 ($Path): $($r.Err.Trim())" }
}

function Test-Same($A, $B) {
    return $A -and $B -and $A.user -ceq $B.user -and $A.pw -ceq $B.pw -and $A.site -ceq $B.site -and $A.memo -ceq $B.memo
}

# 중복을 빼고 앞에서부터 최대 $historyMax 개
function Get-UniqueIds([object[]]$Ids) {
    $out = New-Object Collections.Generic.List[string]
    foreach ($v in $Ids) {
        if ($v -and -not $out.Contains([string]$v)) { $out.Add([string]$v) }
    }
    return @($out | Select-Object -First $historyMax)
}

# 다른 묶음(충돌 사본)을 $Target 에 합침. 같은 이름은 최근 수정 값, 삭제 표시는 최근 시각. 항목과 삭제 표시가 함께 있으면 더 최근 쪽만 남김
function Merge-Bundle($Target, $Other) {
    foreach ($n in @($Other.items.Keys)) {
        $a = $Target.items[$n]; $b = $Other.items[$n]
        if (-not $a -or (-not (Test-Same $a $b) -and [string]$b.mtime -gt [string]$a.mtime)) { $Target.items[$n] = $b }
    }
    foreach ($n in @($Other.deleted.Keys)) {
        if (-not $Target.deleted.ContainsKey($n) -or [string]$Other.deleted[$n] -gt [string]$Target.deleted[$n]) { $Target.deleted[$n] = $Other.deleted[$n] }
    }
    foreach ($n in @($Target.deleted.Keys)) {
        if ($Target.items.ContainsKey($n)) {
            if ([string]$Target.items[$n].mtime -ge [string]$Target.deleted[$n]) { $Target.deleted.Remove($n) } else { $Target.items.Remove($n) }
        }
    }
    $Target.history = Get-UniqueIds (@($Other.id) + @($Other.history) + @($Target.history))
    $Target.rev = [Math]::Max([int]$Target.rev, [int]$Other.rev)
}

# 동기화 위치(폴더) 하나에 대한 병합. 새 base 는 $NewBase 에 씀
# 반환: @{ Ok = 병합해 base 를 갱신했는지; Log = 처리 요약 줄; Tail = 끝 안내 줄(승인 대기 · 승인 요청. 맨 끝에 출력) }.
#   함수 출력이 반환값에 섞이지 않게 다른 출력은 내지 않음
function Invoke-Merge([string]$Dir, [string]$NewBase) {
    $device = Get-KsDeviceInfo
    $key = Get-KsItem 'KS_AGE_KEY' -WithPassword
    if (-not $key) { Stop-Sync "$($device.name) 의 age 키(keyring/KS_AGE_KEY)가 없습니다. 셋업에서 동기화를 켜면 만들어집니다." }
    $identity = $key.Password.Trim()
    $key.Password = $null
    $pub = (Invoke-Native 'age-keygen' @('-y') ($identity + "`n")).Out.Trim()
    if (-not $pub.StartsWith('age1')) { Stop-Sync 'age 공개 키를 만들지 못했습니다.' }
    # 동기화는 양자 내성 키만 쓴다(age 는 예전 X25519 키와 섞어 암호화하지 않음)
    if (-not $pub.StartsWith('age1pq1')) {
        Stop-Sync "$($device.name) 의 age 키가 예전 형식(X25519)입니다. 동기화는 양자 내성 키만 씁니다. 셋업 창을 열어 저장하면 새 키로 바뀝니다."
    }

    # base 가 있는데 원격 파일이 없으면 멈춤. 받지 않은(또는 지워진) 파일을 "모두 삭제됨"으로 읽어
    # 이 PC 와 다른 PC 의 항목을 전부 지우지 않게 하기 위함
    $remoteFile = Join-Path $Dir $remoteName
    $baseExists = Test-Path -LiteralPath $NewBase
    if ($baseExists -and -not (Test-Path -LiteralPath $remoteFile)) {
        Stop-Sync ("원격 파일($remoteName)이 없습니다. 클라우드 앱이 아직 받지 않았거나 지워졌을 수 있습니다. " +
            '동기화 폴더 · 저장소를 확인한 뒤 다시 실행하십시오. ' +
            "$($device.name) 의 항목으로 처음부터 다시 올리려면 설정 폴더의 sync-base.age 를 지운 뒤 동기화하십시오.")
    }

    # 예전 형식(X25519 로만 암호화) 파일은 양자 내성 키를 쓰는 어느 PC 도 읽을 수 없으므로 버리고 다시 만든다.
    # 원격을 버리면 base 도 함께 버린다. base 만 남기면 빈 원격을 "모두 삭제됨"으로 읽어 이 PC 항목을 지운다.
    # 버린 파일의 항목은 그 파일을 쓴 PC 의 자격 증명에 남아 있어, 그 PC 가 양자 내성 키로 바꾸고 승인받으면 다시 합쳐진다
    $discarded = New-Object Collections.Generic.List[string]
    if (Test-OldFormat $remoteFile) {
        Remove-Item -LiteralPath $remoteFile -Force
        Remove-Item -LiteralPath $NewBase -Force -ErrorAction SilentlyContinue
        $discarded.Add("예전 형식(X25519) 원격 파일을 버렸습니다: $remoteName. " +
            "$($device.name) 의 항목으로 양자 내성 키 암호화 파일을 다시 만듭니다.")
    } elseif (Test-OldFormat $NewBase) {
        Remove-Item -LiteralPath $NewBase -Force
        $discarded.Add('예전 형식(X25519) base 를 버렸습니다. 원격과 처음 동기화하듯 병합합니다.')
    }
    $oldCopies = @(Get-ChildItem -LiteralPath $Dir -File |
        Where-Object { $_.Name -ne $remoteName -and $_.Name -match '^secrets\.json.+\.age$' -and (Test-OldFormat $_.FullName) } |
        Sort-Object Name)
    foreach ($f in $oldCopies) {
        Remove-Item -LiteralPath $f.FullName -Force
        $discarded.Add("예전 형식(X25519) 충돌 사본을 버렸습니다: $($f.Name)")
    }

    $now = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
    $self = [ordered]@{ key = $pub; name = $device.name; os = $device.os; added = $now }

    # 공개 키 목록: recipients.txt 에 이 PC 공개 키가 없으면 기기 이름 · OS · 추가 일시와 함께 추가
    $recipientsFile = Join-Path $Dir 'recipients.txt'
    $recipientsText = if (Test-Path $recipientsFile) { [IO.File]::ReadAllText($recipientsFile, $utf8) } else { '' }
    $entries = Get-KsRecipients $recipientsText
    $log = New-Object Collections.Generic.List[string]
    foreach ($d in $discarded) { $log.Add($d) }
    $addedRecipient = $false
    if (-not @($entries | Where-Object { $_.key -ceq $pub }).Count) {
        $recipientsText = Add-KsRecipientEntry $recipientsText $self
        [IO.File]::WriteAllText($recipientsFile, $recipientsText, $utf8)
        $entries = Get-KsRecipients $recipientsText
        $addedRecipient = $true
    }
    $selfEntry = $entries | Where-Object { $_.key -ceq $pub } | Select-Object -First 1

    $base = Read-Bundle $NewBase $identity
    $remote = Read-Bundle $remoteFile $identity -Soft
    if (-not $remote) {
        # 이 PC 가 승인되기 전에 암호화된 파일. 덮어쓰면 다른 PC 의 항목을 잃으므로 공개 키만 올리고 멈춤
        # 승인 · 거절은 원격 파일을 읽을 수 있는 승인된 PC 에서만 한다
        if ($approveSel.Count -or $removeSel.Count) {
            $log.Add("$(Get-KsWithTopic $device.name) 아직 승인되지 않아 승인 · 거절을 할 수 없습니다. 승인된 PC 에서 하십시오.")
        }
        return @{ Ok = $false; Log = $log; Tail = (Get-KsWaitingTail $selfEntry) }
    }

    # 클라우드 충돌 사본(구글 드라이브 "secrets.json (1).age", iCloud "secrets.json 2.age" 등)을 원격에 합침. 읽을 수 없는 사본은 남겨 둠
    $copies = New-Object Collections.Generic.List[string]
    foreach ($f in @(Get-ChildItem -LiteralPath $Dir -File | Where-Object { $_.Name -ne $remoteName -and $_.Name -match '^secrets\.json.+\.age$' } | Sort-Object Name)) {
        $copy = Read-Bundle $f.FullName $identity -Soft
        if (-not $copy) { $log.Add("충돌 사본을 읽지 못해 남겨 둡니다: $($f.Name)"); continue }
        Merge-Bundle $remote $copy
        Merge-KsTrust $remote $copy
        $copies.Add($f.FullName)
    }

    # 승인 목록. 고르는 값이 틀리면 아무것도 쓰지 않고 멈춤
    $trust = Resolve-KsTrust @{
        Remote = $remote; RemoteExists = (Test-Path -LiteralPath $remoteFile); Entries = $entries; Self = $selfEntry
        Approve = $approveSel; Remove = $removeSel; Now = $now; Writer = $device.name
    }
    if ($trust.Errors.Count) {
        $lines = @($trust.Errors)
        foreach ($e in $trust.Pending) { $lines += "  승인 요청: $(Format-KsDevice $e)" }
        foreach ($k in (Get-KsSortedKeys $trust.Approved)) {
            $a = $trust.Approved[$k]
            $lines += "  승인된 PC: $(Format-KsDevice @{ key = $k; name = $a.name; os = $a.os; added = $a.added })"
        }
        Stop-Sync ($lines -join "`n")
    }
    foreach ($l in $trust.Log) { $log.Add($l) }
    # 양자 내성 키만 받는 PC 로 둔다. 예전 형식(X25519) 키는 승인 목록 · 승인 대기 · recipients.txt 에서 뺌
    $oldKeys = @(@($trust.Approved.Keys) + @($trust.Pending | ForEach-Object { $_.key }) | Where-Object { -not "$_".StartsWith('age1pq1') } | Sort-Object -Unique)
    foreach ($k in $oldKeys) {
        $info = if ($trust.Approved.ContainsKey($k)) { $trust.Approved[$k] } else { $trust.Pending | Where-Object { $_.key -ceq $k } | Select-Object -First 1 }
        [void]$trust.Approved.Remove($k)
        $log.Add("예전 형식(X25519) 키라 승인 목록에서 뺐습니다: $(Format-KsDevice @{ key = $k; name = $info.name; os = $info.os; added = $info.added }). " +
            '그 PC 에서 다시 동기화하면 양자 내성 키로 승인을 다시 요청합니다.')
    }
    $trust.Pending = @($trust.Pending | Where-Object { "$($_.key)".StartsWith('age1pq1') })
    $dropKeys = @($trust.RemovedKeys) + $oldKeys
    if ($dropKeys.Count) {
        [IO.File]::WriteAllText($recipientsFile, (Remove-KsRecipientEntries $recipientsText $dropKeys), $utf8)
    }

    # base 와 원격이 이어져 있는지. base 가 예전 형식(id 없음)이면 확인할 수 없어 이어진 것으로 봄
    $linked = (-not $base.id) -or ($remote.id -eq $base.id) -or ($remote.history -contains $base.id)
    $safe = ($copies.Count -gt 0) -or ((Test-Path -LiteralPath $remoteFile) -and -not $linked)
    if ($safe) {
        $log.Add("안전 병합: 원격 파일이 $(Get-KsWithSubj $device.name) 마지막으로 본 것과 이어지지 않습니다" +
            '(클라우드 미반영 · 동시 쓰기 · 충돌 사본). ' +
            '양쪽 항목을 모두 남기고, 같은 이름은 최근 수정 값을 쓰며, 삭제는 그 뒤에 수정되지 않은 항목에만 반영합니다.')
    }

    $local = @{}
    foreach ($entry in Get-KsList) {
        if (-not (Test-InScope $entry.Name)) { continue }
        $it = Get-KsItem $entry.Name -WithPassword
        if ($it) { $local[$entry.Name] = @{ user = $it.User; pw = $it.Password; site = $it.Site; memo = $it.Memo; mtime = $it.Modified } }
    }

    $result = @{}
    $deleted = @{}
    foreach ($n in $remote.deleted.Keys) { $deleted[$n] = $remote.deleted[$n] }
    $names = @($base.items.Keys) + @($local.Keys) + @($remote.items.Keys) + @($remote.deleted.Keys) | Sort-Object -Unique
    # 원격에 올릴 변화가 있는지
    $dirty = $safe
    foreach ($n in $names) {
        if (-not (Test-InScope $n)) {
            if ($remote.items.ContainsKey($n)) { $result[$n] = $remote.items[$n] }
            continue
        }
        $B = $base.items[$n]; $R = $remote.items[$n]
        $L = $local[$n]
        # 마지막 동기화 뒤 이 PC 에서 고치지 않았으면 원래 수정 시각(base)을 씀. 자격 증명 시각은 받은 시각이라 충돌 판정을 흐림
        if ($L -and $B -and (Test-Same $L $B)) {
            $L = @{ user = $L.user; pw = $L.pw; site = $L.site; memo = $L.memo; mtime = $(if ($B.mtime) { $B.mtime } else { $L.mtime }) }
        }
        if ($safe) {
            $tomb = $remote.deleted[$n]
            if ($L -and $R) {
                $take = if ((Test-Same $L $R) -or [string]$L.mtime -ge [string]$R.mtime) { 'local' } else { 'remote' }
                if (-not (Test-Same $L $R)) { $log.Add("충돌 ${n}: $(if ($take -eq 'local') { "$($device.name) 의" } else { '원격' }) 값을 씁니다 (최근 수정 우선).") }
            } elseif ($L) {
                $take = if ($tomb -and [string]$tomb -gt [string]$L.mtime) { 'delete' } else { 'local' }
            } elseif ($R) {
                $take = 'remote'
            } else {
                $take = 'none'
            }
        } else {
            $localChanged = -not ((Test-Same $L $B) -or (-not $L -and -not $B))
            $remoteChanged = -not ((Test-Same $R $B) -or (-not $R -and -not $B))
            $take = 'local'
            if ($localChanged -and $remoteChanged -and -not (Test-Same $L $R) -and ($L -or $R)) {
                if (-not $L) { $take = 'remote' }
                elseif (-not $R) { $take = 'local' }
                elseif ([string]$L.mtime -ge [string]$R.mtime) { $take = 'local' }
                else { $take = 'remote' }
                $log.Add("충돌 ${n}: $(if ($take -eq 'local') { "$($device.name) 의" } else { '원격' }) 값을 씁니다 (최근 수정 · 삭제보다 남은 값 우선).")
            } elseif (-not $localChanged -and $remoteChanged) {
                $take = 'remote'
            }
            if ($take -eq 'local' -and -not $L) { $take = if ($B -or $R) { 'delete-up' } else { 'none' } }
            elseif ($take -eq 'remote' -and -not $R) { $take = if ($L) { 'delete' } else { 'none' } }
        }

        switch ($take) {
            'local' {
                $result[$n] = $L
                $deleted.Remove($n)
                if (-not (Test-Same $L $R)) { $log.Add("올렸습니다: $n"); $dirty = $true }
            }
            'delete-up' {
                $deleted[$n] = $now
                if ($R) { $log.Add("삭제를 올렸습니다: $n"); $dirty = $true }
            }
            'remote' {
                try {
                    Save-KsItem $n $R.user $R.pw $R.site $R.memo
                    $result[$n] = $R
                    $deleted.Remove($n)
                    $log.Add("받았습니다: $n")
                } catch {
                    $result[$n] = if ($L) { $L } else { $R }
                    $log.Add("받지 못했습니다: $n ($($_.Exception.Message))")
                }
            }
            'delete' {
                [void](Remove-KsItem $n)
                $log.Add("삭제를 받았습니다: $n")
                $deleted[$n] = if ($remote.deleted.ContainsKey($n)) { $remote.deleted[$n] } else { $now }
            }
            default {
                if ($remote.deleted.ContainsKey($n)) { $deleted[$n] = $remote.deleted[$n] }
            }
        }
    }

    $limit = (Get-Date).ToUniversalTime().AddDays(-$tombstoneDays).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
    foreach ($n in @($deleted.Keys)) {
        if ([string]$deleted[$n] -lt $limit -or $result.ContainsKey($n)) { $deleted.Remove($n) }
    }

    # 승인된 PC 의 공개 키로만 암호화
    $sortedRecipients = @(Get-KsSortedKeys $trust.Approved)
    $approved = [ordered]@{}
    foreach ($k in $sortedRecipients) { $approved[$k] = New-KsApproval $trust.Approved[$k] ([string]$trust.Approved[$k].approvedAt) ([string]$trust.Approved[$k].approvedBy) }
    $revoked = [ordered]@{}
    foreach ($k in (Get-KsSortedKeys $trust.Revoked)) { $revoked[$k] = [string]$trust.Revoked[$k] }
    # 받는 PC 나 승인 목록이 바뀌었으면 항목 변화가 없어도 다시 암호화
    $remoteSorted = [string[]]@($remote.recipients)
    [Array]::Sort($remoteSorted, [StringComparer]::Ordinal)
    $trustText = { param($A, $R) (@(Get-KsSortedKeys $A | ForEach-Object { $v = $A[$_]; "$_|$($v.name)|$($v.os)|$($v.added)|$($v.approvedAt)|$($v.approvedBy)" }) + @(Get-KsSortedKeys $R | ForEach-Object { "-$_|$($R[$_])" })) -join "`n" }
    $remoteTrust = if ($null -eq $remote.approved) { $null } else { & $trustText $remote.approved $remote.revoked }
    $recipientsChanged = ($remoteSorted -join ',') -cne ($sortedRecipients -join ',') -or $remoteTrust -cne (& $trustText $approved $revoked)
    $changed = $dirty -or $recipientsChanged -or -not (Test-Path -LiteralPath $remoteFile)
    # 새로 쓰면 rev · id 를 새로 매기고 이전 id 들을 history 에 남김. 쓰지 않으면 원격 것을 그대로 base 에 기록
    if ($changed) {
        $rev = [Math]::Max([int]$remote.rev, [int]$base.rev) + 1
        $id = [guid]::NewGuid().ToString()
        $history = Get-UniqueIds (@($remote.id, $base.id) + @($remote.history) + @($base.history))
        $writer = $device.name
        $updated = $now
    } else {
        $rev = [int]$remote.rev; $id = $remote.id; $history = @($remote.history); $writer = $remote.writer
        $updated = if ($remote.updated) { $remote.updated } else { $now }
    }
    $items = [ordered]@{}
    foreach ($n in ($result.Keys | Sort-Object)) {
        $v = $result[$n]
        $items[$n] = [ordered]@{ user = $v.user; pw = $v.pw; site = $v.site; memo = $v.memo; mtime = $v.mtime }
    }
    $bundle = [ordered]@{
        version = $formatVersion; rev = $rev; id = $id; history = @($history); writer = $writer; updated = $updated
        recipients = @($sortedRecipients); approved = $approved; revoked = $revoked; items = $items; deleted = $deleted
    } | ConvertTo-Json -Depth 5 -Compress
    if ($changed) {
        Write-Bundle $remoteFile $sortedRecipients $bundle
        # 합친 충돌 사본은 원격에 반영됐으므로 지움
        foreach ($f in $copies) {
            Remove-Item -LiteralPath $f
            $log.Add("충돌 사본을 합쳤습니다: $(Split-Path $f -Leaf)")
        }
    }
    Write-Bundle $NewBase @($pub) $bundle
    $bundle = $null
    if ($addedRecipient) { $log.Insert(0, "$($device.name) 의 공개 키를 recipients.txt 에 올렸습니다 ($(Get-KsShortKey $pub)).") }
    $log.Add("승인된 PC: $((@($sortedRecipients | ForEach-Object { Get-KsLabel @{ key = $_; name = $approved[$_].name } })) -join ', ')")
    $log.Add("항목 $($result.Count)개 · 받는 PC $($sortedRecipients.Count)대 · rev $rev")
    # 승인을 기다리는 PC 는 끝 안내로 보여 주고 승인 여부를 묻는다(스스로 승인하지 않음)
    return @{ Ok = $true; Log = $log; Tail = (Get-KsRequestTail $trust.Pending $trust.ApprovedNow) }
}

# 같은 PC 에서 동기화가 겹치지 않게 잠금. 60초 기다려도 안 풀리면 멈춤
New-Item -ItemType Directory -Path $confDir -Force | Out-Null
$lock = $null
for ($i = 0; $i -lt 60 -and -not $lock; $i++) {
    try { $lock = [IO.File]::Open((Join-Path $confDir 'sync.lock'), 'OpenOrCreate', 'ReadWrite', 'None') } catch { Start-Sleep -Seconds 1 }
}
if (-not $lock) { Stop-Sync '다른 동기화가 진행 중입니다. 끝난 뒤 다시 실행하십시오.' }

try {
    $newBase = "$baseFile.new"
    # 끝 안내(승인 대기 · 승인 요청). 올리기에 성공한 뒤 맨 끝에 출력한다(마지막 줄이 질문이 되게)
    $tail = @()
    switch ($method) {
        { $_ -in 'folder', 'gdrive', 'icloud' } {
            $folder = $config.sync.folder
            if (-not $folder) { Stop-Sync '동기화 폴더가 비어 있습니다. 셋업에서 고르십시오.' }
            New-Item -ItemType Directory -Path $folder -Force | Out-Null
            Remove-Item $newBase -ErrorAction SilentlyContinue
            if (Test-Path $baseFile) { Copy-Item $baseFile $newBase }
            $m = Invoke-Merge $folder $newBase
            $m.Log
            $tail = @($m.Tail | Where-Object { $null -ne $_ })
            if ($m.Ok) { Move-Item $newBase $baseFile -Force }
        }
        'git' {
            $url = $config.sync.git.url
            $branch = if ($config.sync.git.branch) { $config.sync.git.branch } else { 'main' }
            $cred = $config.sync.git.credential
            # 인증 방식: gh(GitHub 로그인) · token(셋업에서 입력한 토큰, keyring/KS_GIT_TOKEN).
            #   예전 설정: keyring(사용자가 고른 keyring/ 항목) · system(이 PC 의 git 설정). auth 가 없으면 인증 항목이 있을 때 keyring
            $auth = $config.sync.git.auth
            if (-not $auth) { $auth = if ($cred) { 'keyring' } else { 'system' } }
            if (-not $url) { Stop-Sync 'git 저장소 주소가 비어 있습니다. 셋업에서 고르십시오.' }
            # 공개 저장소면 올리지 않음. 암호문이어도 누구나 받아 가 두고두고 풀어 볼 수 있고, 지워도 기록 · 포크에 남는다
            $publicRepo = Test-KsGitHubPublic $url
            if ($publicRepo) {
                Stop-Sync ("동기화 저장소 $publicRepo 가 공개 저장소입니다. 비공개로 바꾼 뒤 동기화하십시오 " +
                    '(GitHub 저장소 Settings → General → Danger Zone → Change visibility).')
            }
            # 도우미 명령은 git 이 셸로 실행하는 문자열에 들어가므로 이름 · 경로가 규칙에 맞는지 먼저 확인
            $helperCmd = ''
            switch ($auth) {
                { $_ -in 'token', 'keyring', 'gh' } {
                    if ($auth -eq 'token') {
                        $cred = 'KS_GIT_TOKEN'
                        if (-not (Get-KsItem $cred)) { Stop-Sync 'git 토큰이 없습니다. 셋업에서 토큰을 입력하십시오.' }
                    } elseif ($auth -eq 'gh') {
                        # 셋업 창에서 로그인한 계정의 토큰(keyring/KS_GH_TOKEN)만 쓴다. 이 PC 의 gh 로그인은 쓰지 않음.
                        # 동기화(자동 동기화 포함)에서는 로그인 창을 띄우지 않음. 로그인은 셋업 창 · gh-login.ps1 에서
                        $ghHost = Get-KsGitHttpsHost $url
                        if (-not $ghHost) { Stop-Sync "GitHub 로그인(gh) 방식은 https 주소만 씁니다 (예: https://github.com/<계정>/<저장소>.git): $url" }
                        $cred = 'KS_GH_TOKEN'
                        $ghItem = Get-KsItem $cred
                        if (-not $ghItem -or $ghItem.Site -ne "https://$ghHost") { Stop-Sync "GitHub 로그인 필요 ($ghHost). 셋업 창에서 로그인하십시오." }
                    }
                    if (-not $cred) { Stop-Sync 'git 인증 항목이 비어 있습니다. 셋업에서 고르십시오.' }
                    if (-not (Test-KsName $cred)) { Stop-Sync "인증 항목 이름이 규칙에 맞지 않습니다: $cred" }
                    if (-not (Get-KsItem $cred)) { Stop-Sync "인증 항목이 없습니다: keyring/$cred" }
                    if ($PSScriptRoot.Contains("'")) { Stop-Sync "스킬 경로에 ' 가 있어 git 인증 도우미를 등록하지 못했습니다: $PSScriptRoot" }
                    $helper = (Join-Path $PSScriptRoot 'git-cred.ps1') -replace '\\', '/'
                    $helperCmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File '$helper' $cred"
                }
                'system' { }
                default { Stop-Sync "알 수 없는 git 인증 방식입니다: $auth" }
            }
            $repo = Join-Path $confDir 'sync-repo'
            if (-not (Test-Path (Join-Path $repo '.git'))) {
                New-Item -ItemType Directory -Path $repo -Force | Out-Null
                & git -C $repo init -q
                & git -C $repo remote add origin $url
                & git -C $repo config user.name agent-keyring
                & git -C $repo config user.email "agent-keyring@$env:COMPUTERNAME"
            }
            & git -C $repo remote set-url origin $url
            # 인증 도우미와 macOS · Windows 호환 설정(줄바꿈 변환 끔 등)을 .git/config 에 씀
            # (PowerShell 5.1 이 외부 명령 인자의 큰따옴표를 깨뜨리므로 git config 명령을 쓰지 않음)
            Set-KsSyncRepoConfig $repo $helperCmd
            $env:GIT_TERMINAL_PROMPT = '0'
            $done = $false
            for ($attempt = 1; $attempt -le 2 -and -not $done; $attempt++) {
                & git -C $repo ls-remote --exit-code --heads origin $branch *> $null
                if ($LASTEXITCODE -eq 0) {
                    & git -C $repo fetch -q origin $branch
                    if ($LASTEXITCODE -ne 0) { Stop-Sync 'git 저장소에서 받지 못했습니다. 권한 · 네트워크를 확인한 뒤 다시 동기화하십시오.' }
                    & git -C $repo checkout -q -B $branch FETCH_HEAD
                    & git -C $repo reset -q --hard FETCH_HEAD
                } else {
                    & git -C $repo rev-parse --verify -q HEAD *> $null
                    if ($LASTEXITCODE -ne 0) { & git -C $repo checkout -q --orphan $branch }
                }
                Remove-Item $newBase -ErrorAction SilentlyContinue
                if (Test-Path $baseFile) { Copy-Item $baseFile $newBase }
                $m = Invoke-Merge $repo $newBase
                $m.Log
                $tail = @($m.Tail | Where-Object { $null -ne $_ })
                if (-not $m.Ok) {
                    # 아직 읽을 수 없는 원격: 공개 키(recipients.txt)만 올리고 base 는 두지 않음
                    Remove-Item $newBase -ErrorAction SilentlyContinue
                }
                & git -C $repo add -A
                & git -C $repo diff --cached --quiet
                if ($LASTEXITCODE -eq 0) {
                    if (Test-Path $newBase) { Move-Item $newBase $baseFile -Force }
                    $done = $true
                    continue
                }
                & git -C $repo commit -q --no-verify -m "sync: $env:COMPUTERNAME $((Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))"
                & git -C $repo push -q --no-verify origin "HEAD:refs/heads/$branch" 2> $null
                if ($LASTEXITCODE -eq 0) {
                    if (Test-Path $newBase) { Move-Item $newBase $baseFile -Force }
                    $done = $true
                } elseif ($attempt -eq 2) {
                    Stop-Sync 'git 저장소에 올리지 못했습니다. 권한 · 네트워크를 확인한 뒤 다시 동기화하십시오.'
                }
            }
        }
        default { Stop-Sync "알 수 없는 동기화 방식입니다: $method" }
    }
    # 승인 대기면 끝 안내만, 아니면 완료 줄 뒤에 끝 안내(승인 요청 · 승인한 PC 안내)를 붙임. 마지막 줄은 질문
    if ($tail.Count -and "$($tail[0])".StartsWith('동기화 승인 대기 ')) {
        $tail
    } else {
        '동기화를 마쳤습니다.'
        if ($tail.Count) {
            ''
            $tail
        }
    }
} finally {
    $lock.Close()
}
