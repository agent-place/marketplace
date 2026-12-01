# agent-keyring 셋업 (Windows). 셋업 창을 띄워 셸 연동과 동기화 방식을 고르고 적용한다. 비밀 값은 받지 않는다.
#   - 설정 파일(비밀 없음): %APPDATA%\agent-keyring\config.json
#   - 셸 연동: PowerShell 프로필($PROFILE)의 표시 블록(>>> agent-keyring >>> ~ <<< agent-keyring <<<)에 로드 줄을 넣거나 뺌.
#     표시 블록 밖에 직접 넣은 로드 줄은 건드리지 않고, 그 줄이 있으면 블록을 또 넣지 않음
#   - 동기화를 켜고 age 가 있으면 이 PC 의 age 키를 만들어 비밀 키는 자격 증명 keyring/KS_AGE_KEY 에, 공개 키는 설정 파일에 둠
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File settings.ps1
#   창 없이 적용만 할 때: -Json '<설정 JSON>'
# 출력: 적용한 설정 요약. 비밀 키는 출력하지 않는다. 취소하면 종료 코드 1
param([string]$Json = '')

. (Join-Path $PSScriptRoot 'kc.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$confDir = Get-KsConfDir
$conf = Join-Path $confDir 'config.json'
$begin = '# >>> agent-keyring >>>'
$end = '# <<< agent-keyring <<<'
# 예전 이름의 표시 블록도 지움
$oldBegin = '# >>> keychain-secrets >>>'
$oldEnd = '# <<< keychain-secrets <<<'
$loader = @'
$ks = @(Get-ChildItem "$HOME\.claude\plugins\cache\*\agent-keyring\*\skills\agent-keyring\scripts\windows\load-env.ps1" -ErrorAction SilentlyContinue |
    Sort-Object { try { [version]$_.Directory.Parent.Parent.Parent.Parent.Name } catch { [version]'0.0' } } -Descending) +
    @(Get-Item "$HOME\.claude\skills\agent-keyring\scripts\windows\load-env.ps1" -ErrorAction SilentlyContinue)
if ($ks) { . $ks[0].FullName }
Remove-Variable ks
'@
# 구글 드라이브 · iCloud Drive 는 둘 다 데스크톱 앱이 동기화하는 로컬 폴더라 '폴더 동기화' 하나로 둔다.
# 예전 설정의 gdrive · icloud 는 folder 로 읽는다
$methods = [ordered]@{ 'none' = '사용 안 함'; 'git' = '비공개 git 저장소'; 'folder' = '폴더 동기화 (구글 드라이브 · iCloud Drive 등)' }
$noCredential = '(인증 없음)'
# 표시 블록이든 직접 넣은 줄이든 로드 줄을 찾는 패턴
$loadLinePattern = '(agent-keyring|keychain-secrets)[\\/].*load-env\.ps1'

$current = if (Test-Path $conf) { Get-Content $conf -Raw -Encoding UTF8 | ConvertFrom-Json } else { [pscustomobject]@{} }
$profilePath = $PROFILE.CurrentUserCurrentHost

# 설정 값 하나를 읽음. 없으면 기본값
function Get-Conf($Object, [string]$Path, $Default) {
    $v = $Object
    foreach ($k in $Path.Split('.')) {
        if ($null -eq $v -or -not ($v.PSObject.Properties.Name -contains $k)) { return $Default }
        $v = $v.$k
    }
    if ($null -eq $v) { return $Default }
    return $v
}

# 구글 드라이브 데스크톱 · iCloud 앱의 동기화 폴더 찾기
function Find-SyncFolders {
    $found = @{ gdrive = ''; icloud = '' }
    foreach ($drive in Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue) {
        foreach ($name in @('My Drive', '내 드라이브')) {
            $p = Join-Path $drive.Root $name
            if (-not $found.gdrive -and (Test-Path $p)) { $found.gdrive = Join-Path $p 'agent-keyring' }
        }
    }
    $icloud = Join-Path $HOME 'iCloudDrive'
    if (Test-Path $icloud) { $found.icloud = Join-Path $icloud 'agent-keyring' }
    return $found
}

# 인증 항목 칸의 값을 저장할 이름으로 바꿈. 비었거나 '(인증 없음)' 이면 빈 문자열,
# 정확히 같은 이름이나 걸러진 항목이 하나뿐이면 그 이름, 아니면 $null
function Resolve-Credential([string]$Value, [string[]]$Names) {
    $v = $Value.Trim()
    if (-not $v -or $v -eq $noCredential) { return '' }
    $exact = @($Names | Where-Object { $_ -ceq $v }) + @($Names | Where-Object { $_ -eq $v })
    if ($exact.Count) { return $exact[0] }
    $hits = @($Names | Where-Object { $_.IndexOf($v, [StringComparison]::OrdinalIgnoreCase) -ge 0 })
    if ($hits.Count -eq 1) { return $hits[0] }
    return $null
}

$hasAge = [bool](Get-Command age-keygen -ErrorAction SilentlyContinue)
$profileText = if (Test-Path $profilePath) { Get-Content $profilePath -Raw -Encoding UTF8 } else { '' }
$hasShell = [bool]($profileText -match $loadLinePattern)

if ($Json) {
    $chosen = $Json | ConvertFrom-Json
} else {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $folders = Find-SyncFolders
    $names = [string[]]@(Get-KsList | Where-Object { -not (Test-KsInternal $_.Name) } | ForEach-Object { $_.Name })
    $currentMethod = Get-Conf $current 'sync.method' 'none'
    if ($currentMethod -in 'gdrive', 'icloud') { $currentMethod = 'folder' }

    $form = New-Object System.Windows.Forms.Form
    $form.Text = 'agent-keyring 셋업'
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true
    $form.AutoSize = $true
    $form.AutoSizeMode = 'GrowAndShrink'
    $form.Padding = New-Object System.Windows.Forms.Padding(12)

    $layout = New-Object System.Windows.Forms.TableLayoutPanel
    $layout.ColumnCount = 3
    $layout.AutoSize = $true
    $layout.Dock = 'Fill'

    # age 가 없을 때만, 동기화를 고르면 보이는 안내
    $ageHint = New-Object System.Windows.Forms.Label
    $ageHint.Text = 'age 가 설치되어 있지 않음. 동기화하려면 winget install FiloSottile.age'
    $ageHint.AutoSize = $true
    $ageHint.ForeColor = [System.Drawing.Color]::DarkRed
    $ageHint.Margin = New-Object System.Windows.Forms.Padding(0, 0, 0, 8)
    $layout.Controls.Add($ageHint, 0, 0)
    $layout.SetColumnSpan($ageHint, 3)

    # Show: 그 동기화 방식에서 보일 행인지
    $rows = New-Object System.Collections.ArrayList
    $row = 1
    function Add-Row([string]$Label, $Control, [scriptblock]$Show, $Extra = $null) {
        $l = New-Object System.Windows.Forms.Label
        $l.Text = $Label
        $l.AutoSize = $true
        $l.Anchor = 'Left'
        $l.Margin = New-Object System.Windows.Forms.Padding(0, 6, 12, 6)
        $layout.Controls.Add($l, 0, $script:row)
        $layout.Controls.Add($Control, 1, $script:row)
        if ($Extra) { $layout.Controls.Add($Extra, 2, $script:row) }
        [void]$rows.Add(@{ Label = $l; Control = $Control; Extra = $Extra; Show = $Show })
        $script:row++
    }

    # 셸 연동: 설정 파일 값이 없어도 프로필에 로드 줄이 이미 있으면 켜진 것으로 보인다
    $shell = New-Object System.Windows.Forms.CheckBox
    $shell.Text = 'PowerShell 프로필에 환경 변수 로드 줄 추가'
    $shell.AutoSize = $true
    $shell.Checked = [bool](Get-Conf $current 'shell' $false) -or $hasShell
    Add-Row '셸 연동' $shell { $true }

    $method = New-Object System.Windows.Forms.ComboBox
    $method.DropDownStyle = 'DropDownList'
    $method.Width = 340
    $methods.Values | ForEach-Object { [void]$method.Items.Add($_) }
    $method.SelectedIndex = [Math]::Max(0, @($methods.Keys).IndexOf($currentMethod))
    Add-Row '동기화 방식' $method { $true }

    $gitUrl = New-Object System.Windows.Forms.TextBox
    $gitUrl.Width = 340
    $gitUrl.Text = Get-Conf $current 'sync.git.url' ''
    Add-Row 'git 저장소' $gitUrl { param($m) $m -eq 'git' }

    $gitBranch = New-Object System.Windows.Forms.TextBox
    $gitBranch.Width = 340
    $gitBranch.Text = Get-Conf $current 'sync.git.branch' 'main'
    Add-Row 'git 브랜치' $gitBranch { param($m) $m -eq 'git' }

    # 인증 항목: 입력하면 이름에 그 글자가 든 항목만 목록에 남김(대소문자 무시)
    $credential = New-Object System.Windows.Forms.ComboBox
    $credential.DropDownStyle = 'DropDown'
    $credential.Width = 340
    $credential.MaxDropDownItems = 12
    if ($names.Count) { $credential.Items.AddRange([object[]]$names) }
    $credential.Text = Get-Conf $current 'sync.git.credential' ''
    $credential.Add_TextUpdate({
        $q = $credential.Text
        $pos = $credential.SelectionStart
        $hits = @($names | Where-Object { $_.IndexOf($q, [StringComparison]::OrdinalIgnoreCase) -ge 0 })
        $credential.BeginUpdate()
        $credential.Items.Clear()
        if ($hits.Count) { $credential.Items.AddRange([object[]]$hits) }
        $credential.EndUpdate()
        $credential.DroppedDown = $hits.Count -gt 0
        # 목록을 다시 채우면 입력한 글자와 커서가 바뀌므로 되돌림. 목록이 열리면 마우스 커서가 숨는 문제도 되돌림
        $credential.Text = $q
        $credential.SelectionStart = $pos
        $credential.SelectionLength = 0
        [System.Windows.Forms.Cursor]::Current = [System.Windows.Forms.Cursors]::Default
    })
    $credentialTip = New-Object System.Windows.Forms.ToolTip
    $credentialTip.SetToolTip($credential, "$noCredential 이면 비움. 입력하면 keyring/ 항목을 걸러 보여 줌")
    Add-Row 'git 인증 항목' $credential { param($m) $m -eq 'git' }

    # 동기화 폴더: 감지한 구글 드라이브 · iCloud 폴더를 목록으로 두고 직접 입력 · 찾기도 됨
    $folder = New-Object System.Windows.Forms.ComboBox
    $folder.DropDownStyle = 'DropDown'
    $folder.Width = 340
    $folderOptions = @($folders.gdrive, $folders.icloud | Where-Object { $_ })
    if ($folderOptions.Count) { $folder.Items.AddRange([object[]]$folderOptions) }
    $savedFolder = Get-Conf $current 'sync.folder' ''
    $folder.Text = $(if ($savedFolder) { $savedFolder } elseif ((Get-Conf $current 'sync.method' '') -eq 'icloud') { $folders.icloud } elseif ($folderOptions.Count) { $folderOptions[0] } else { '' })
    $browse = New-Object System.Windows.Forms.Button
    $browse.Text = '찾기'
    $browse.Add_Click({
        $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
        if ($dialog.ShowDialog() -eq 'OK') { $folder.Text = $dialog.SelectedPath }
    })
    Add-Row '동기화 폴더' $folder { param($m) $m -eq 'folder' } $browse

    $autoPush = New-Object System.Windows.Forms.CheckBox
    $autoPush.Text = '저장 · 이름 변경 · 삭제할 때 자동으로 올림'
    $autoPush.AutoSize = $true
    $autoPush.Checked = [bool](Get-Conf $current 'sync.autoPush' $true)
    Add-Row '자동 동기화' $autoPush { param($m) $m -ne 'none' }

    # 고른 동기화 방식에 맞는 행만 보이게 함. 창은 AutoSize 라 크기가 따라 바뀜
    function Update-Rows {
        $m = @($methods.Keys)[$method.SelectedIndex]
        foreach ($r in $rows) {
            $visible = [bool](& $r.Show $m)
            $r.Label.Visible = $visible
            $r.Control.Visible = $visible
            if ($r.Extra) { $r.Extra.Visible = $visible }
        }
        $ageHint.Visible = ($m -ne 'none') -and -not $hasAge
    }
    $method.Add_SelectedIndexChanged({ Update-Rows })

    $buttons = New-Object System.Windows.Forms.FlowLayoutPanel
    $buttons.FlowDirection = 'RightToLeft'
    $buttons.AutoSize = $true
    $buttons.Dock = 'Fill'
    $save = New-Object System.Windows.Forms.Button
    $save.Text = '저장'
    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = '취소'
    $cancel.DialogResult = 'Cancel'
    $buttons.Controls.Add($save)
    $buttons.Controls.Add($cancel)
    $layout.Controls.Add($buttons, 0, $row)
    $layout.SetColumnSpan($buttons, 3)

    # 인증 항목이 목록에 없는 이름이면 알리고 창을 닫지 않음
    $script:chosenCredential = Get-Conf $current 'sync.git.credential' ''
    $save.Add_Click({
        if (@($methods.Keys)[$method.SelectedIndex] -eq 'git') {
            $resolved = Resolve-Credential $credential.Text $names
            if ($null -eq $resolved) {
                [void][System.Windows.Forms.MessageBox]::Show("git 인증 항목 '$($credential.Text.Trim())' 이(가) 없음. 목록에서 고르거나 비움", 'agent-keyring 셋업')
                return
            }
            $script:chosenCredential = $resolved
        }
        $form.DialogResult = 'OK'
    })

    $form.Controls.Add($layout)
    $form.AcceptButton = $save
    $form.CancelButton = $cancel
    Update-Rows
    $form.Add_Shown({ $form.Activate() })
    if ($form.ShowDialog() -ne 'OK') {
        $form.Dispose()
        '취소됨'
        exit 1
    }
    $selected = @($methods.Keys)[$method.SelectedIndex]
    $folderPath = $folder.Text.Trim()
    if (-not $folderPath -and $folderOptions.Count) { $folderPath = $folderOptions[0] }
    $chosen = [pscustomobject]@{
        version = 1
        shell = $shell.Checked
        sync = [pscustomobject]@{
            method = $selected
            git = [pscustomobject]@{
                url = $gitUrl.Text.Trim()
                branch = $(if ($gitBranch.Text.Trim()) { $gitBranch.Text.Trim() } else { 'main' })
                credential = $script:chosenCredential
            }
            folder = $folderPath
            autoPush = $autoPush.Checked
        }
    }
    $form.Dispose()
}

# 앞 설정에 고른 값을 덮어써 합침 (한 단계 깊이까지)
$merged = [ordered]@{}
foreach ($p in $current.PSObject.Properties) { $merged[$p.Name] = $p.Value }
foreach ($p in $chosen.PSObject.Properties) {
    if ($p.Value -is [pscustomobject] -and $merged[$p.Name] -is [pscustomobject]) {
        $inner = [ordered]@{}
        foreach ($q in $merged[$p.Name].PSObject.Properties) { $inner[$q.Name] = $q.Value }
        foreach ($q in $p.Value.PSObject.Properties) { $inner[$q.Name] = $q.Value }
        $merged[$p.Name] = [pscustomobject]$inner
    } else {
        $merged[$p.Name] = $p.Value
    }
}
$merged = [pscustomobject]$merged

# 셸 연동: 표시 블록을 지우고, 켜져 있고 직접 넣은 로드 줄이 없으면 다시 넣음
if (-not (Test-Path $profilePath)) {
    New-Item -ItemType File -Path $profilePath -Force | Out-Null
}
$text = Get-Content $profilePath -Raw -Encoding UTF8
if ($null -eq $text) { $text = '' }
foreach ($pair in @(@($begin, $end), @($oldBegin, $oldEnd))) {
    $pattern = '(?s)\r?\n?' + [regex]::Escape($pair[0]) + '.*?' + [regex]::Escape($pair[1]) + '\r?\n?'
    $text = [regex]::Replace($text, $pattern, "`r`n")
}
$text = $text.TrimEnd() + "`r`n"
$manualShell = [bool]($text -match $loadLinePattern)
$shellOn = [bool](Get-Conf $merged 'shell' $false)
if ($shellOn -and -not $manualShell) {
    $text += "`r`n$begin`r`n$loader`r`n$end`r`n"
}
[IO.File]::WriteAllText($profilePath, $text, (New-Object Text.UTF8Encoding($true)))

# 동기화를 켰으면 age 키 준비
$method = Get-Conf $merged 'sync.method' 'none'
$ageNote = '필요 없음'
if ($method -ne 'none') {
    if (-not $hasAge) {
        $ageNote = 'age 미설치. winget install FiloSottile.age 후 셋업을 다시 실행'
    } elseif (Get-KsItem 'KS_AGE_KEY') {
        $ageNote = '이 PC 의 키 있음'
    } else {
        $secret = (& age-keygen 2>$null | Where-Object { $_ -like 'AGE-SECRET-KEY-*' } | Select-Object -First 1)
        $pub = ($secret | & age-keygen -y 2>$null)
        Save-KsItem 'KS_AGE_KEY' $env:COMPUTERNAME $secret '' 'agent-keyring 동기화용 age 비밀 키. 환경 변수 · 동기화 대상 아님'
        $secret = $null
        if (Get-KsItem 'KS_AGE_KEY') {
            $merged | Add-Member -NotePropertyName device -NotePropertyValue ([pscustomobject]@{ name = $env:COMPUTERNAME; agePublicKey = "$pub" }) -Force
            $ageNote = "이 PC 의 키 생성 ($pub)"
        } else {
            $ageNote = '키 저장 실패'
        }
    }
}

New-Item -ItemType Directory -Path $confDir -Force | Out-Null
[IO.File]::WriteAllText($conf, ($merged | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding($false)))
"설정 파일: $conf"
$shellNote = if ($manualShell) {
    if ($shellOn) { "켬 ($profilePath 에 직접 넣은 로드 줄 유지)" } else { "$profilePath 에 직접 넣은 로드 줄이 남아 있음. 끄려면 그 줄을 직접 지움" }
} elseif ($shellOn) { "켬 ($profilePath)" } else { '끔' }
"셸 연동: $shellNote"
"동기화 방식: $method"
switch ($method) {
    'git' { "  저장소: $(Get-Conf $merged 'sync.git.url' '') ($(Get-Conf $merged 'sync.git.branch' 'main')), 인증 항목: $(Get-Conf $merged 'sync.git.credential' '')" }
    { $_ -in 'folder', 'gdrive', 'icloud' } { "  폴더: $(Get-Conf $merged 'sync.folder' '')" }
}
"자동 동기화: $(Get-Conf $merged 'sync.autoPush' $true)"
"age 키: $ageNote"
