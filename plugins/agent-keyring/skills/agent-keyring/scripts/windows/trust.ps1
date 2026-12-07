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

# 출력에 쓰는 공개 키 앞부분(16자). -Approve · -Remove 에 그대로 넣어 고를 수 있다(… 제외)
function Get-KsShortKey([string]$Key) {
    return $Key.Substring(0, [Math]::Min(16, $Key.Length)) + '…'
}

# 끝 글자에 받침이 있는지(조사 을/를 · 이/가 고르기). 한글은 정확하고, 숫자는 읽는 소리로, 영문은 l · m · n · ng 로 끝나면 받침으로 본다
function Test-KsFinal([string]$Word) {
    if (-not ($Word -cmatch '([\uAC00-\uD7A3A-Za-z0-9]+)[^\uAC00-\uD7A3A-Za-z0-9]*$')) { return $false }
    $w = $Matches[1]
    $c = [int][char]$w[$w.Length - 1]
    if ($c -ge 0xAC00 -and $c -le 0xD7A3) { return (($c - 0xAC00) % 28) -ne 0 }
    if ($w -cmatch '[0-9]$') { return '013678'.IndexOf($w[$w.Length - 1]) -ge 0 }
    return $w -match '(l|m|n|ng)$'
}

# 단어 뒤에 한 칸 띄우고 목적격 조사(을/를)를 붙임. 예: "ROG 를"
function Get-KsWithObj([string]$Word) { return "$Word $(if (Test-KsFinal $Word) { '을' } else { '를' })" }

# 단어 뒤에 한 칸 띄우고 주격 조사(이/가)를 붙임
function Get-KsWithSubj([string]$Word) { return "$Word $(if (Test-KsFinal $Word) { '이' } else { '가' })" }

# 단어 뒤에 한 칸 띄우고 보조사(은/는)를 붙임
function Get-KsWithTopic([string]$Word) { return "$Word $(if (Test-KsFinal $Word) { '은' } else { '는' })" }

# UTC ISO 시각을 이 PC 의 현지 시각 "YYYY-MM-DD HH:MM UTC±HH:MM" 으로. 읽을 수 없으면 원래 값
#   Windows 는 시간대 약칭(KST 등)을 주지 않아 UTC 와의 시차로 적는다(sync.js 는 약칭)
function Get-KsLocalTime([string]$Iso) {
    $d = [DateTimeOffset]::MinValue
    $inv = [Globalization.CultureInfo]::InvariantCulture
    if (-not $Iso -or -not [DateTimeOffset]::TryParse($Iso, $inv, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$d)) {
        if ($Iso) { return $Iso }
        return '모름'
    }
    $l = $d.ToLocalTime()
    $sign = if ($l.Offset -lt [TimeSpan]::Zero) { '-' } else { '+' }
    return $l.ToString('yyyy-MM-dd HH:mm', $inv) + " UTC$sign" + $l.Offset.Duration().ToString('hh\:mm')
}

# 사람이 읽는 PC 설명 한 줄: 기기 이름 · OS · 요청 시각 · 키 앞부분
function Format-KsDevice($Entry) {
    $n = if ($Entry.name) { $Entry.name } else { '(이름 없음)' }
    $o = if ($Entry.os) { $Entry.os } else { 'OS 모름' }
    return "$n · $o · 요청 $(Get-KsLocalTime $Entry.added) · 키 $(Get-KsShortKey $Entry.key)"
}

# 문장에 쓰는 PC 이름. 이름이 없으면 키 앞부분
function Get-KsLabel($Entry) {
    if ($Entry.name) { return [string]$Entry.name }
    return Get-KsShortKey $Entry.key
}

# 이 PC 가 승인을 기다릴 때의 끝 안내 줄. 마지막 줄은 에이전트가 사용자에게 물을 질문이다
#   $Self: recipients.txt 의 이 PC 항목. "동기화 승인 대기 1건" 제목 · 기기 줄 · 빈 줄 · 질문
function Get-KsWaitingTail($Self) {
    return , @('동기화 승인 대기 1건', "  $(Format-KsDevice $Self)", '', "$(Get-KsLabel $Self) 에서 다시 동기화하시겠습니까?")
}

# 승인된 PC 의 끝 안내 줄. 이번에 승인한 PC 가 할 일, 그 뒤 승인 요청 목록과 질문(요청이 있을 때). 없으면 빈 배열
#   $Pending: 승인을 기다리는 PC(@{key; name; os; added; revoked}), $ApprovedNow: 이번에 승인한 PC
#   요청이 1건이면 승인 여부를, 2건 이상이면 번호를 묻는다
function Get-KsRequestTail([object[]]$Pending, [object[]]$ApprovedNow) {
    $out = New-Object Collections.Generic.List[string]
    $p = @($Pending | Where-Object { $_ })
    $done = @($ApprovedNow | Where-Object { $_ })
    if ($done.Count) {
        $out.Add((@($done | ForEach-Object { Get-KsLabel $_ }) -join ', ') + ' 에서 다시 "키링 동기화해줘" 하면 항목을 받습니다.')
    }
    if (-not $p.Count) { return , $out.ToArray() }
    if ($out.Count) { $out.Add('') }
    $many = $p.Count -gt 1
    $out.Add("동기화 승인 요청 $($p.Count)건")
    for ($i = 0; $i -lt $p.Count; $i++) {
        $num = if ($many) { "$($i + 1). " } else { '' }
        $out.Add("  $num$(Format-KsDevice $p[$i])")
        if ($p[$i].revoked) { $out.Add($(if ($many) { '     ' } else { '  ' }) + '주의: 전에 승인을 취소한 PC 입니다.') }
    }
    $out.Add('')
    $out.Add('승인하면 요청하는 PC 에 키링을 동기화합니다.')
    if ($many) {
        $out.Add('승인할 번호를 고르십시오 (예: 1 · 1,2 · 전체). 거절하려면 번호 뒤에 "거절" 을 붙입니다 (예: 2 거절).')
        $out.Add('고르지 않은 요청은 대기 상태로 남습니다.')
    } else {
        $out.Add("$(Get-KsWithObj (Get-KsLabel $p[0])) 승인하시겠습니까? (승인 / 거절 / 나중에)")
    }
    return , $out.ToArray()
}

# 후보에서 고른 것 하나. 공개 키 전체, 공개 키 앞부분(age1 포함 10자 이상), 기기 이름(대소문자 무시) 중 하나로 고른다
# 반환: @{ Entry = 고른 후보 } 또는 @{ Error = 이유 }
function Select-KsDevice([object[]]$Candidates, [string]$Selector) {
    $s = ([string]$Selector).Trim()
    if (-not $s) { return @{ Error = '고르는 값이 비어 있습니다.' } }
    $hits = @($Candidates | Where-Object { $_.key -ceq $s })
    if (-not $hits.Count -and $s.StartsWith('age1') -and $s.Length -ge 10) {
        $hits = @($Candidates | Where-Object { $_.key.StartsWith($s, [StringComparison]::Ordinal) })
    }
    if (-not $hits.Count) {
        $low = $s.ToLowerInvariant()
        $hits = @($Candidates | Where-Object { $_.name -and $_.name.ToLowerInvariant() -ceq $low })
    }
    if (-not $hits.Count) { return @{ Error = '맞는 PC 가 없습니다.' } }
    if ($hits.Count -gt 1) {
        $short = ($hits | ForEach-Object { $_.key.Substring(0, [Math]::Min(16, $_.key.Length)) }) -join ', '
        return @{ Error = "여러 PC 가 맞습니다 ($short). 공개 키 앞부분을 더 길게 주십시오." }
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
# 반환: @{ Approved; Revoked; Pending; RemovedKeys; ApprovedNow; Errors; Log }. ApprovedNow: 이번에 승인한 PC(끝 안내에 씀)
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
        if ($keys.Count) { $log.Add("승인 목록이 없는 이전 형식 파일입니다. 지금 받는 PC $($keys.Count)대를 승인된 것으로 봅니다.") }
    }
    # 이 PC 는 원격 파일을 읽을 수 있으므로(또는 첫 PC) 승인된 것으로 둠
    if (-not $approved.ContainsKey($O.Self.key)) {
        $approved[$O.Self.key] = New-KsApproval (& $infoOf $O.Self.key) $O.Now $O.Writer
        $revoked.Remove($O.Self.key)
        if ($O.RemoteExists -and $remote -and $null -ne $remote.approved) { $log.Add("$(Get-KsWithObj $O.Writer) 승인 목록에 넣었습니다 (원격 파일을 읽을 수 있음).") }
    }
    $approvedNow = New-Object Collections.Generic.List[object]
    foreach ($sel in @($O.Approve)) {
        $pending = @($entries | Where-Object { -not $approved.ContainsKey($_.key) })
        $m = Select-KsDevice $pending $sel
        if ($m.Error) { $errors.Add("승인하지 못했습니다 (${sel}): $($m.Error)"); continue }
        $approved[$m.Entry.key] = New-KsApproval (& $infoOf $m.Entry.key) $O.Now $O.Writer
        $revoked.Remove($m.Entry.key)
        $approvedNow.Add($m.Entry)
        $log.Add("$(Get-KsWithObj (Get-KsLabel $m.Entry)) 승인했습니다.")
    }
    $removedKeys = New-Object Collections.Generic.List[string]
    foreach ($sel in @($O.Remove)) {
        $cands = @(Get-KsSortedKeys $approved | ForEach-Object {
                $a = $approved[$_]
                @{ key = $_; name = [string]$a.name; os = [string]$a.os; added = [string]$a.added }
            }) + @($entries | Where-Object { -not $approved.ContainsKey($_.key) -and -not $removedKeys.Contains($_.key) })
        $m = Select-KsDevice $cands $sel
        if ($m.Error) { $errors.Add("거절하거나 승인을 취소하지 못했습니다 (${sel}): $($m.Error)"); continue }
        if ($m.Entry.key -ceq $O.Self.key) {
            $errors.Add("거절하거나 승인을 취소하지 못했습니다 (${sel}): $(Get-KsWithTopic $O.Writer) 자기 자신을 뺄 수 없습니다. 다른 PC 에서 빼십시오.")
            continue
        }
        # 승인 대기 중이던 PC 면 거절, 승인된 PC 면 승인 취소
        $wasApproved = $approved.ContainsKey($m.Entry.key)
        $approved.Remove($m.Entry.key)
        $revoked[$m.Entry.key] = $O.Now
        $removedKeys.Add($m.Entry.key)
        $i = & $infoOf $m.Entry.key
        $name = Get-KsLabel @{ key = $m.Entry.key; name = $(if ($m.Entry.name) { $m.Entry.name } else { $i.name }) }
        if ($wasApproved) { $log.Add("$name 의 승인을 취소했습니다. 다음 동기화부터 항목을 받지 못합니다.") }
        else { $log.Add("$name 의 승인 요청을 거절하고 요청 목록에서 지웠습니다.") }
    }
    $pendingOut = @($entries | Where-Object { -not $approved.ContainsKey($_.key) -and -not $removedKeys.Contains($_.key) } | ForEach-Object {
            [ordered]@{ key = $_.key; name = $_.name; os = $_.os; added = $_.added; revoked = $revoked.ContainsKey($_.key) }
        })
    return @{ Approved = $approved; Revoked = $revoked; Pending = $pendingOut; RemovedKeys = @($removedKeys); ApprovedNow = @($approvedNow); Errors = @($errors); Log = @($log) }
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
