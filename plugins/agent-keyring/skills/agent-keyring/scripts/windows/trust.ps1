# agent-keyring 새 PC 승인 규칙 (Windows). sync.ps1 이 불러온다.
# macOS sync.js 의 같은 일을 하는 함수(cleanInfo · parseRecipients · resolveTrust 등)와 같은 규칙이다(같은 시험 벡터로 확인).
#   recipients.txt 의 공개 키는 바로 받는 사람이 되지 않는다. 동기화 파일의 approved(승인 목록)에 든 키로만 암호화한다.
#   새 PC 는 recipients.txt 에 "# name: <기기 이름> | os: <OS> | added: <UTC 시각>" 줄과 공개 키 줄을 올리고 승인을 기다린다.
#   이미 승인된 PC 에서 사용자가 그 정보를 보고 승인(-Approve)하면 다음 동기화부터 새 PC 도 읽는다. -Remove 는 승인 취소.

# 정보 칸 값 정리: 구분 문자(| #) · 줄바꿈을 공백으로, 80자까지
function ConvertTo-KsCleanInfo([string]$Value) {
    $v = (([string]$Value) -replace '[|#\r\n\t]', ' ' -replace '\s+', ' ').Trim()
    if ($v.Length -gt 80) { $v = $v.Substring(0, 80) }
    return $v
}

# 주석 줄 내용을 {name, os, added} 로. 예전 형식("# <호스트>")은 이름으로 읽음
function ConvertFrom-KsRecipientInfo([string]$Text) {
    $r = [ordered]@{ name = ''; os = ''; added = '' }
    if ($Text -cnotmatch '^name:') { $r.name = ConvertTo-KsCleanInfo $Text; return $r }
    foreach ($part in $Text.Split('|')) {
        if ($part.Trim() -cmatch '^(name|os|added):\s*(.*)$') { $r[$Matches[1]] = ConvertTo-KsCleanInfo $Matches[2] }
    }
    return $r
}

# recipients.txt 를 [{key, name, os, added}] 로. 키 줄 바로 앞의 주석 줄이 그 키의 정보. 같은 키는 처음 것만
function Get-KsRecipients([string]$Text) {
    $out = New-Object Collections.Generic.List[object]
    $info = $null
    foreach ($raw in (([string]$Text) -split "`r?`n")) {
        $line = $raw.Trim()
        if ($line.StartsWith('#')) {
            $info = ConvertFrom-KsRecipientInfo $line.Substring(1).Trim()
        } elseif ($line -cmatch '^age1[0-9a-z]+$') {
            if (-not @($out | Where-Object { $_.key -ceq $line }).Count) {
                $e = [ordered]@{ key = $line; name = ''; os = ''; added = '' }
                if ($info) { $e.name = $info.name; $e.os = $info.os; $e.added = $info.added }
                $out.Add($e)
            }
            $info = $null
        } else {
            $info = $null
        }
    }
    return , $out.ToArray()
}

# recipients.txt 에 붙일 항목 두 줄
function Format-KsRecipientEntry($Entry) {
    return "# name: $(ConvertTo-KsCleanInfo $Entry.name) | os: $(ConvertTo-KsCleanInfo $Entry.os) | added: $(ConvertTo-KsCleanInfo $Entry.added)`n$($Entry.key)`n"
}

# recipients.txt 끝에 항목을 붙인 글
function Add-KsRecipientEntry([string]$Text, $Entry) {
    $t = ([string]$Text).TrimEnd()
    return $(if ($t) { $t + "`n" } else { '' }) + (Format-KsRecipientEntry $Entry)
}

# recipients.txt 에서 Keys 의 키 줄과 바로 앞 주석 줄을 지운 글
function Remove-KsRecipientEntries([string]$Text, [string[]]$Keys) {
    $out = New-Object Collections.Generic.List[string]
    foreach ($raw in (([string]$Text) -split "`r?`n")) {
        if (@($Keys) -ccontains $raw.Trim()) {
            if ($out.Count -and $out[$out.Count - 1].Trim().StartsWith('#')) { $out.RemoveAt($out.Count - 1) }
            continue
        }
        $out.Add($raw)
    }
    $t = ($out -join "`n").TrimEnd()
    if ($t) { return $t + "`n" }
    return ''
}

# 사람이 읽는 PC 설명
function Format-KsDevice($Entry) {
    $n = if ($Entry.name) { $Entry.name } else { '(이름 없음)' }
    $o = if ($Entry.os) { $Entry.os } else { 'OS 모름' }
    $a = if ($Entry.added) { $Entry.added } else { '모름' }
    return "$n · $o · 추가 $a · 키 $($Entry.key)"
}

# 후보에서 고른 것 하나. 공개 키 전체, 공개 키 앞부분(age1 포함 10자 이상), 기기 이름(대소문자 무시) 중 하나로 고른다
# 반환: @{ Entry = 고른 후보 } 또는 @{ Error = 이유 }
function Select-KsDevice([object[]]$Candidates, [string]$Selector) {
    $s = ([string]$Selector).Trim()
    if (-not $s) { return @{ Error = '빈 값' } }
    $hits = @($Candidates | Where-Object { $_.key -ceq $s })
    if (-not $hits.Count -and $s.StartsWith('age1') -and $s.Length -ge 10) {
        $hits = @($Candidates | Where-Object { $_.key.StartsWith($s, [StringComparison]::Ordinal) })
    }
    if (-not $hits.Count) {
        $low = $s.ToLowerInvariant()
        $hits = @($Candidates | Where-Object { $_.name -and $_.name.ToLowerInvariant() -ceq $low })
    }
    if (-not $hits.Count) { return @{ Error = '맞는 PC 없음' } }
    if ($hits.Count -gt 1) {
        $short = ($hits | ForEach-Object { $_.key.Substring(0, [Math]::Min(16, $_.key.Length)) }) -join ', '
        return @{ Error = "여러 PC 가 맞음 ($short). 공개 키 앞부분을 더 길게" }
    }
    return @{ Entry = $hits[0] }
}

# 키 목록을 서수(ordinal) 순서로. sync.js 의 sort() 와 같은 순서. 배열로 받으려면 @(...) 로 감싼다
function Get-KsSortedKeys($Map) {
    [string[]]$keys = @($Map.Keys)
    [Array]::Sort($keys, [StringComparer]::Ordinal)
    return $keys
}

# 승인 기록 하나 (sync.js 와 같은 칸 순서)
function New-KsApproval($Info, [string]$At, [string]$By) {
    return [ordered]@{ name = [string]$Info.name; os = [string]$Info.os; added = [string]$Info.added; approvedAt = $At; approvedBy = $By }
}

# 승인 목록을 정한다 (파일을 읽고 쓰지 않음)
# $O: Remote(읽은 원격 묶음. approved · revoked · recipients), RemoteExists, Entries(Get-KsRecipients 결과),
#     Self(@{key; name; os; added}), Approve · Remove(고르는 값 목록), Now(UTC 시각), Writer(이 PC 이름)
# 반환: @{ Approved; Revoked; Pending; RemovedKeys; Errors; Log }
function Resolve-KsTrust($O) {
    $approved = @{}
    $revoked = @{}
    $errors = New-Object Collections.Generic.List[string]
    $log = New-Object Collections.Generic.List[string]
    $entries = @($O.Entries)
    $infoOf = {
        param($k)
        $e = $entries | Where-Object { $_.key -ceq $k } | Select-Object -First 1
        if ($e) { return $e }
        if ($k -ceq $O.Self.key) { return $O.Self }
        return @{ key = $k; name = ''; os = ''; added = '' }
    }
    $remote = $O.Remote
    if ($remote -and $null -ne $remote.approved) {
        foreach ($k in @($remote.approved.Keys)) { $approved[$k] = $remote.approved[$k] }
        if ($remote.revoked) { foreach ($k in @($remote.revoked.Keys)) { $revoked[$k] = $remote.revoked[$k] } }
    } elseif ($O.RemoteExists) {
        # 승인 목록이 없는 이전 형식(2.1.x 이하가 쓴 파일): 그때 받는 사람이던 PC 를 승인된 것으로 봄
        $keys = @($remote.recipients | Where-Object { "$_" -cmatch '^age1' })
        foreach ($k in $keys) { $approved[$k] = New-KsApproval (& $infoOf $k) $O.Now '이전 버전 파일' }
        if ($keys.Count) { $log.Add("승인 목록이 없는 이전 형식 파일: 지금 받는 PC $($keys.Count)대를 승인된 것으로 봄") }
    }
    # 이 PC 는 원격 파일을 읽을 수 있으므로(또는 첫 PC) 승인된 것으로 둠
    if (-not $approved.ContainsKey($O.Self.key)) {
        $approved[$O.Self.key] = New-KsApproval (& $infoOf $O.Self.key) $O.Now $O.Writer
        $revoked.Remove($O.Self.key)
        if ($O.RemoteExists -and $remote -and $null -ne $remote.approved) { $log.Add('이 PC 를 승인 목록에 넣음 (원격 파일을 읽을 수 있음)') }
    }
    foreach ($sel in @($O.Approve)) {
        $pending = @($entries | Where-Object { -not $approved.ContainsKey($_.key) })
        $m = Select-KsDevice $pending $sel
        if ($m.Error) { $errors.Add("승인 ${sel}: $($m.Error)"); continue }
        $approved[$m.Entry.key] = New-KsApproval (& $infoOf $m.Entry.key) $O.Now $O.Writer
        $revoked.Remove($m.Entry.key)
        $log.Add("승인함: $(Format-KsDevice $m.Entry)")
    }
    $removedKeys = New-Object Collections.Generic.List[string]
    foreach ($sel in @($O.Remove)) {
        $cands = @(Get-KsSortedKeys $approved | ForEach-Object {
                $a = $approved[$_]
                @{ key = $_; name = [string]$a.name; os = [string]$a.os; added = [string]$a.added }
            }) + @($entries | Where-Object { -not $approved.ContainsKey($_.key) -and -not $removedKeys.Contains($_.key) })
        $m = Select-KsDevice $cands $sel
        if ($m.Error) { $errors.Add("승인 취소 ${sel}: $($m.Error)"); continue }
        if ($m.Entry.key -ceq $O.Self.key) { $errors.Add("승인 취소 ${sel}: 이 PC 는 뺄 수 없음. 다른 PC 에서 뺀다"); continue }
        $approved.Remove($m.Entry.key)
        $revoked[$m.Entry.key] = $O.Now
        $removedKeys.Add($m.Entry.key)
        $i = & $infoOf $m.Entry.key
        $d = @{ key = $m.Entry.key; name = $(if ($m.Entry.name) { $m.Entry.name } else { $i.name }); os = $(if ($m.Entry.os) { $m.Entry.os } else { $i.os }); added = $(if ($m.Entry.added) { $m.Entry.added } else { $i.added }) }
        $log.Add("승인 취소: $(Format-KsDevice $d)")
    }
    $pendingOut = @($entries | Where-Object { -not $approved.ContainsKey($_.key) -and -not $removedKeys.Contains($_.key) } | ForEach-Object {
            [ordered]@{ key = $_.key; name = $_.name; os = $_.os; added = $_.added; revoked = $revoked.ContainsKey($_.key) }
        })
    return @{ Approved = $approved; Revoked = $revoked; Pending = $pendingOut; RemovedKeys = @($removedKeys); Errors = @($errors); Log = @($log) }
}

# 두 묶음의 승인 목록을 합침(충돌 사본). 같은 키는 승인 · 취소 중 최근 것
function Merge-KsTrust($Target, $Other) {
    if ($null -eq $Other.approved -and $null -eq $Target.approved) { return }
    if ($null -eq $Target.approved) {
        $Target.approved = @{}
        foreach ($k in @($Target.recipients)) { if ($k) { $Target.approved[$k] = New-KsApproval @{} '' '이전 버전 파일' } }
    }
    if ($null -eq $Target.revoked) { $Target.revoked = @{} }
    $oa = @{}
    if ($null -ne $Other.approved) { foreach ($k in @($Other.approved.Keys)) { $oa[$k] = $Other.approved[$k] } }
    else { foreach ($k in @($Other.recipients)) { if ($k) { $oa[$k] = New-KsApproval @{} '' '이전 버전 파일' } } }
    foreach ($k in @($oa.Keys)) {
        $a = $Target.approved[$k]
        if (-not $a -or [string]$oa[$k].approvedAt -cgt [string]$a.approvedAt) { $Target.approved[$k] = $oa[$k] }
    }
    if ($Other.revoked) {
        foreach ($k in @($Other.revoked.Keys)) {
            if (-not $Target.revoked.ContainsKey($k) -or [string]$Other.revoked[$k] -cgt [string]$Target.revoked[$k]) { $Target.revoked[$k] = $Other.revoked[$k] }
        }
    }
    foreach ($k in @($Target.revoked.Keys)) {
        if ($Target.approved.ContainsKey($k)) {
            if ([string]$Target.approved[$k].approvedAt -cgt [string]$Target.revoked[$k]) { $Target.revoked.Remove($k) } else { $Target.approved.Remove($k) }
        }
    }
}

# 이 PC 의 기기 이름 · OS
function Get-KsDeviceInfo {
    $os = ''
    try { $os = (Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).Caption -replace '^Microsoft\s+', '' } catch { $os = 'Windows' }
    if (-not $os) { $os = 'Windows' }
    return @{ name = (ConvertTo-KsCleanInfo $env:COMPUTERNAME); os = (ConvertTo-KsCleanInfo $os) }
}
