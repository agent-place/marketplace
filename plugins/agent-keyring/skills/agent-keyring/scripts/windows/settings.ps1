# agent-keyring 셋업 (Windows). 셋업 창을 띄워 동기화 방식을 고르고 적용한다. 비밀 값은 받지 않는다.
#   - 설정 파일(비밀 없음): %APPDATA%\agent-keyring\config.json
#   - 2.2.0 부터 셸 연동(셸 시작 때 모든 항목을 환경 변수로 올림)이 없다. 2.1.x 이하가 PowerShell 프로필($PROFILE)에 넣은
#     표시 블록(>>> agent-keyring >>> ~ <<< agent-keyring <<<)이 있으면 지운다. 표시 블록 밖에 직접 넣은 로드 줄은 건드리지 않고 알린다
#   - git 인증: gh(GitHub 로그인, 브라우저 OAuth) · keyring(토큰이 든 keyring/ 항목) · system(이 PC 의 git 설정).
#     gh 를 고르면 gh 가 없을 때 winget 으로 설치하고, 로그인돼 있지 않으면 PowerShell 창에서 로그인을 진행(gh-login.ps1)
#   - 동기화를 켜면 age 가 없을 때 winget 으로 설치하고, 이 PC 의 age 키를 만들어 비밀 키는 자격 증명 keyring/KS_AGE_KEY 에, 공개 키는 설정 파일에 둠
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File settings.ps1
#   설정은 셋업 창에서만 바꾼다. 예전의 창 없는 경로(-Json)는 에이전트가 속으면 사용자 확인 없이
#   동기화 위치를 바꿔 비밀 값이 새 나갈 수 있어 없앴다
#   프로필을 고치기 전에 <프로필>.bak-agent-keyring 에 백업한다
# 출력: 적용한 설정 요약. 비밀 키는 출력하지 않는다. 취소하면 종료 코드 1

. (Join-Path $PSScriptRoot 'kc.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$confDir = Get-KsConfDir
$conf = Join-Path $confDir 'config.json'
$begin = '# >>> agent-keyring >>>'
$end = '# <<< agent-keyring <<<'
# 예전 이름의 표시 블록도 지움
$oldBegin = '# >>> keychain-secrets >>>'
$oldEnd = '# <<< keychain-secrets <<<'
# 구글 드라이브 · iCloud Drive 는 둘 다 데스크톱 앱이 동기화하는 로컬 폴더라 '폴더 동기화' 하나로 둔다.
# 예전 설정의 gdrive · icloud 는 folder 로 읽는다
$methods = [ordered]@{ 'none' = '사용 안 함'; 'git' = '비공개 git 저장소'; 'folder' = '폴더 동기화 (구글 드라이브 · iCloud Drive 등)' }
$auths = [ordered]@{ 'gh' = 'GitHub 로그인 (gh · 브라우저에서 승인)'; 'keyring' = 'keyring/ 항목의 토큰'; 'system' = '이 PC 의 git 설정 그대로' }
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

$hasAge = Test-KsAge

if ($true) {   # 셋업 창 (새 범위를 만들지 않으려고 & { } 대신 씀)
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
    $ageHint.Text = 'age 가 설치되어 있지 않음. 저장하면 winget 으로 자동 설치'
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

    # git 인증 방식. 예전 설정(auth 없음): 인증 항목이 있으면 keyring, 저장소만 있으면 system(이전 동작 유지), 처음이면 gh
    $savedCred = Get-Conf $current 'sync.git.credential' ''
    $currentAuth = Get-Conf $current 'sync.git.auth' $(if ($savedCred) { 'keyring' } elseif (Get-Conf $current 'sync.git.url' '') { 'system' } else { 'gh' })
    $auth = New-Object System.Windows.Forms.ComboBox
    $auth.DropDownStyle = 'DropDownList'
    $auth.Width = 340
    $auths.Values | ForEach-Object { [void]$auth.Items.Add($_) }
    $auth.SelectedIndex = [Math]::Max(0, @($auths.Keys).IndexOf($currentAuth))
    Add-Row 'git 인증' $auth { param($m) $m -eq 'git' }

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
    $credentialTip.SetToolTip($credential, "토큰이 든 항목. 입력하면 keyring/ 항목을 걸러 보여 줌")
    Add-Row 'git 인증 항목' $credential { param($m) $m -eq 'git' -and @($auths.Keys)[$auth.SelectedIndex] -eq 'keyring' }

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
    $auth.Add_SelectedIndexChanged({ Update-Rows })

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
        if (@($methods.Keys)[$method.SelectedIndex] -eq 'git' -and @($auths.Keys)[$auth.SelectedIndex] -eq 'keyring') {
            $resolved = Resolve-Credential $credential.Text $names
            if ($null -eq $resolved) {
                [void][System.Windows.Forms.MessageBox]::Show("git 인증 항목 '$($credential.Text.Trim())' 이(가) 없음. 목록에서 고름", 'agent-keyring 셋업')
                return
            }
            if (-not $resolved) {
                [void][System.Windows.Forms.MessageBox]::Show('git 인증 항목을 고름 (토큰이 든 keyring/ 항목)', 'agent-keyring 셋업')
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
        sync = [pscustomobject]@{
            method = $selected
            git = [pscustomobject]@{
                url = $gitUrl.Text.Trim()
                branch = $(if ($gitBranch.Text.Trim()) { $gitBranch.Text.Trim() } else { 'main' })
                auth = @($auths.Keys)[$auth.SelectedIndex]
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
# 2.1.x 이하의 셸 연동 설정 값은 더 쓰지 않음
$merged.Remove('shell')
$merged = [pscustomobject]$merged

# 2.1.x 이하가 넣은 셸 연동 표시 블록을 지움. Windows PowerShell 5.1 · PowerShell 7 프로필 모두 보고, 바뀐 파일만 다시 씀(원래 BOM 유지)
$docs = [Environment]::GetFolderPath('MyDocuments')
$profiles = @($profilePath,
    (Join-Path $docs 'WindowsPowerShell\Microsoft.PowerShell_profile.ps1'),
    (Join-Path $docs 'PowerShell\Microsoft.PowerShell_profile.ps1')) | Select-Object -Unique
$removedFrom = New-Object Collections.Generic.List[string]
$manualIn = New-Object Collections.Generic.List[string]
foreach ($pf in $profiles) {
    if (-not (Test-Path -LiteralPath $pf)) { continue }
    $bytes = [IO.File]::ReadAllBytes($pf)
    $bom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
    $text = [IO.File]::ReadAllText($pf, [Text.Encoding]::UTF8)
    $new = $text
    foreach ($pair in @(@($begin, $end), @($oldBegin, $oldEnd))) {
        $pattern = '(?s)\r?\n?' + [regex]::Escape($pair[0]) + '.*?' + [regex]::Escape($pair[1]) + '\r?\n?'
        $new = [regex]::Replace($new, $pattern, "`r`n")
    }
    if ($new -ne $text) {
        Copy-Item -LiteralPath $pf -Destination ($pf + '.bak-agent-keyring') -Force
        [IO.File]::WriteAllText($pf, $new.TrimEnd() + "`r`n", (New-Object Text.UTF8Encoding($bom)))
        $removedFrom.Add($pf)
    }
    if ($new -match $loadLinePattern) { $manualIn.Add($pf) }
}

# 동기화를 켰으면 age 준비(없으면 winget 으로 설치)와 이 PC 의 age 키
$method = Get-Conf $merged 'sync.method' 'none'
$ageNote = '필요 없음'
if ($method -ne 'none') {
    $ageInstalled = $false
    if (-not $hasAge) {
        'age 가 없어 winget 으로 설치 중...'
        $hasAge = Install-KsAge
        $ageInstalled = $hasAge
    }
    if (-not $hasAge) {
        $ageNote = 'age 자동 설치 실패. winget install FiloSottile.age 로 직접 설치한 뒤 셋업을 다시 실행'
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
    if ($ageInstalled) { $ageNote = "age 설치함. $ageNote" }
}

New-Item -ItemType Directory -Path $confDir -Force | Out-Null
[IO.File]::WriteAllText($conf, ($merged | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding($false)))

# git 인증이 GitHub 로그인(gh)이면 gh 를 준비하고, 로그인돼 있지 않으면 PowerShell 창에서 로그인(브라우저 OAuth)
$gitAuth = Get-Conf $merged 'sync.git.auth' $(if (Get-Conf $merged 'sync.git.credential' '') { 'keyring' } else { 'system' })
$ghNote = ''
if ($method -eq 'git' -and $gitAuth -eq 'gh') {
    $ghHost = Get-KsGitHttpsHost (Get-Conf $merged 'sync.git.url' '')
    if ($ghHost) {
        $ghOut = @(& (Join-Path $PSScriptRoot 'gh-login.ps1') -GitHost $ghHost)
        $ghOut | Where-Object { $_ -notlike 'gh=*' }
        $ghNote = $ghOut | Where-Object { $_ -like 'gh=*' } | Select-Object -Last 1
    } else {
        $ghNote = '저장소 주소가 https 가 아님. GitHub 로그인(gh) 방식은 https://github.com/<계정>/<저장소>.git 형식만 씀'
    }
}
"설정 파일: $conf"
foreach ($pf in $removedFrom) { "셸 연동 블록 지움: $pf (2.2.0 부터 비밀 값은 필요한 명령에만 넣음)" }
foreach ($pf in $manualIn) { "직접 넣은 로드 줄이 남아 있음: $pf (2.2.0 부터 아무것도 하지 않으니 지워도 됨)" }
"동기화 방식: $method"
switch ($method) {
    'git' {
        "  저장소: $(Get-Conf $merged 'sync.git.url' '') ($(Get-Conf $merged 'sync.git.branch' 'main'))"
        switch ($gitAuth) {
            'gh' { "  인증: GitHub 로그인 (gh) — $(if ($ghNote) { $ghNote } else { '확인 안 됨' })" }
            'keyring' { "  인증: keyring/ 항목 $(Get-Conf $merged 'sync.git.credential' '')" }
            default { '  인증: 이 PC 의 git 설정' }
        }
    }
    { $_ -in 'folder', 'gdrive', 'icloud' } { "  폴더: $(Get-Conf $merged 'sync.folder' '')" }
}
"자동 동기화: $(Get-Conf $merged 'sync.autoPush' $true)"
"age 키: $ageNote"
