# keychain-secrets 셋업 (Windows). 셋업 창을 띄워 셸 연동과 동기화 방식을 고르고 적용한다. 비밀 값은 받지 않는다.
#   - 설정 파일(비밀 없음): %APPDATA%\keychain-secrets\config.json
#   - 셸 연동: PowerShell 프로필($PROFILE)의 표시 블록(>>> keychain-secrets >>> ~ <<< keychain-secrets <<<)에 로드 줄을 넣거나 뺌
#   - 동기화를 켜고 age 가 있으면 이 PC 의 age 키를 만들어 비밀 키는 자격 증명 env/KS_AGE_KEY 에, 공개 키는 설정 파일에 둠
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File setup.ps1
#   창 없이 적용만 할 때: -Json '<설정 JSON>'
# 출력: 적용한 설정 요약. 비밀 키는 출력하지 않는다. 취소하면 종료 코드 1
param([string]$Json = '')

. (Join-Path $PSScriptRoot 'kc.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$confDir = Join-Path $env:APPDATA 'keychain-secrets'
$conf = Join-Path $confDir 'config.json'
$begin = '# >>> keychain-secrets >>>'
$end = '# <<< keychain-secrets <<<'
$loader = @'
$ks = @(Get-ChildItem "$HOME\.claude\plugins\cache\*\keychain-secrets\*\skills\keychain-secrets\scripts\windows\load-env.ps1" -ErrorAction SilentlyContinue |
    Sort-Object { try { [version]$_.Directory.Parent.Parent.Parent.Parent.Name } catch { [version]'0.0' } } -Descending) +
    @(Get-Item "$HOME\.claude\skills\keychain-secrets\scripts\windows\load-env.ps1" -ErrorAction SilentlyContinue)
if ($ks) { . $ks[0].FullName }
Remove-Variable ks
'@
$methods = [ordered]@{ 'none' = '사용 안 함'; 'git' = '비공개 git 저장소'; 'gdrive' = '구글 드라이브 폴더'; 'icloud' = 'iCloud Drive 폴더' }

$current = if (Test-Path $conf) { Get-Content $conf -Raw -Encoding UTF8 | ConvertFrom-Json } else { [pscustomobject]@{} }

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
            if (-not $found.gdrive -and (Test-Path $p)) { $found.gdrive = Join-Path $p 'keychain-secrets' }
        }
    }
    $icloud = Join-Path $HOME 'iCloudDrive'
    if (Test-Path $icloud) { $found.icloud = Join-Path $icloud 'keychain-secrets' }
    return $found
}

$hasAge = [bool](Get-Command age-keygen -ErrorAction SilentlyContinue)

if ($Json) {
    $chosen = $Json | ConvertFrom-Json
} else {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $folders = Find-SyncFolders
    $names = @(Get-KsList | Where-Object { -not (Test-KsInternal $_.Name) } | ForEach-Object { $_.Name })

    $form = New-Object System.Windows.Forms.Form
    $form.Text = 'keychain-secrets 셋업'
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

    $hint = New-Object System.Windows.Forms.Label
    $hint.Text = "비밀 값은 여기서 받지 않는다. git 토큰은 미리 저장한 env/ 항목을 고른다.`nage: " + $(if ($hasAge) { '설치됨' } else { '미설치 (동기화하려면 winget install FiloSottile.age)' })
    $hint.AutoSize = $true
    $hint.Margin = New-Object System.Windows.Forms.Padding(0, 0, 0, 8)
    $layout.Controls.Add($hint, 0, 0)
    $layout.SetColumnSpan($hint, 3)

    $row = 1
    function Add-Row([string]$Label, $Control, $Extra = $null) {
        $l = New-Object System.Windows.Forms.Label
        $l.Text = $Label
        $l.AutoSize = $true
        $l.Anchor = 'Left'
        $l.Margin = New-Object System.Windows.Forms.Padding(0, 6, 12, 6)
        $layout.Controls.Add($l, 0, $script:row)
        $layout.Controls.Add($Control, 1, $script:row)
        if ($Extra) { $layout.Controls.Add($Extra, 2, $script:row) }
        $script:row++
    }

    $shell = New-Object System.Windows.Forms.CheckBox
    $shell.Text = 'PowerShell 프로필에 환경 변수 로드 줄 추가'
    $shell.AutoSize = $true
    $shell.Checked = [bool](Get-Conf $current 'shell' $false)
    Add-Row '셸 연동' $shell

    $method = New-Object System.Windows.Forms.ComboBox
    $method.DropDownStyle = 'DropDownList'
    $method.Width = 320
    $methods.Values | ForEach-Object { [void]$method.Items.Add($_) }
    $method.SelectedIndex = [Math]::Max(0, @($methods.Keys).IndexOf((Get-Conf $current 'sync.method' 'none')))
    Add-Row '동기화 방식' $method

    $gitUrl = New-Object System.Windows.Forms.TextBox
    $gitUrl.Width = 320
    $gitUrl.Text = Get-Conf $current 'sync.git.url' ''
    Add-Row 'git 저장소' $gitUrl

    $gitBranch = New-Object System.Windows.Forms.TextBox
    $gitBranch.Width = 320
    $gitBranch.Text = Get-Conf $current 'sync.git.branch' 'main'
    Add-Row 'git 브랜치' $gitBranch

    $credential = New-Object System.Windows.Forms.ComboBox
    $credential.DropDownStyle = 'DropDownList'
    $credential.Width = 320
    $credentialNames = @('(인증 없음)') + $names
    $credentialNames | ForEach-Object { [void]$credential.Items.Add($_) }
    $credential.SelectedIndex = [Math]::Max(0, $credentialNames.IndexOf((Get-Conf $current 'sync.git.credential' '')))
    Add-Row 'git 인증 항목' $credential

    $folder = New-Object System.Windows.Forms.TextBox
    $folder.Width = 320
    $folder.Text = Get-Conf $current 'sync.folder' ''
    $browse = New-Object System.Windows.Forms.Button
    $browse.Text = '찾기'
    $browse.Add_Click({
        $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
        if ($dialog.ShowDialog() -eq 'OK') { $folder.Text = $dialog.SelectedPath }
    })
    Add-Row '동기화 폴더' $folder $browse
    $method.Add_SelectedIndexChanged({
        $key = @($methods.Keys)[$method.SelectedIndex]
        if (-not $folder.Text -and $key -eq 'gdrive') { $folder.Text = $folders.gdrive }
        if (-not $folder.Text -and $key -eq 'icloud') { $folder.Text = $folders.icloud }
    })

    $autoPush = New-Object System.Windows.Forms.CheckBox
    $autoPush.Text = '저장 · 이름 변경 · 삭제할 때 자동으로 올림'
    $autoPush.AutoSize = $true
    $autoPush.Checked = [bool](Get-Conf $current 'sync.autoPush' $true)
    Add-Row '자동 동기화' $autoPush

    $buttons = New-Object System.Windows.Forms.FlowLayoutPanel
    $buttons.FlowDirection = 'RightToLeft'
    $buttons.AutoSize = $true
    $buttons.Dock = 'Fill'
    $save = New-Object System.Windows.Forms.Button
    $save.Text = '저장'
    $save.DialogResult = 'OK'
    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = '취소'
    $cancel.DialogResult = 'Cancel'
    $buttons.Controls.Add($save)
    $buttons.Controls.Add($cancel)
    $layout.Controls.Add($buttons, 0, $row)
    $layout.SetColumnSpan($buttons, 3)

    $form.Controls.Add($layout)
    $form.AcceptButton = $save
    $form.CancelButton = $cancel
    $form.Add_Shown({ $form.Activate() })
    if ($form.ShowDialog() -ne 'OK') {
        $form.Dispose()
        '취소됨'
        exit 1
    }
    $selected = @($methods.Keys)[$method.SelectedIndex]
    $folderPath = $folder.Text.Trim()
    if (-not $folderPath -and $selected -eq 'gdrive') { $folderPath = $folders.gdrive }
    if (-not $folderPath -and $selected -eq 'icloud') { $folderPath = $folders.icloud }
    $chosen = [pscustomobject]@{
        version = 1
        shell = $shell.Checked
        sync = [pscustomobject]@{
            method = $selected
            git = [pscustomobject]@{
                url = $gitUrl.Text.Trim()
                branch = $(if ($gitBranch.Text.Trim()) { $gitBranch.Text.Trim() } else { 'main' })
                credential = $(if ($credential.SelectedIndex -gt 0) { $credentialNames[$credential.SelectedIndex] } else { '' })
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

# 셸 연동: 표시 블록을 지우고, 켜져 있으면 다시 넣음
$profilePath = $PROFILE.CurrentUserCurrentHost
if (-not (Test-Path $profilePath)) {
    New-Item -ItemType File -Path $profilePath -Force | Out-Null
}
$text = Get-Content $profilePath -Raw -Encoding UTF8
if ($null -eq $text) { $text = '' }
$pattern = '(?s)\r?\n?' + [regex]::Escape($begin) + '.*?' + [regex]::Escape($end) + '\r?\n?'
$text = [regex]::Replace($text, $pattern, "`r`n").TrimEnd() + "`r`n"
$shellOn = [bool](Get-Conf $merged 'shell' $false)
if ($shellOn) {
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
        Save-KsItem 'KS_AGE_KEY' $env:COMPUTERNAME $secret '' 'keychain-secrets 동기화용 age 비밀 키. 환경 변수 · 동기화 대상 아님'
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
"셸 연동: $(if ($shellOn) { "켬 ($profilePath)" } else { '끔' })"
"동기화 방식: $method"
switch ($method) {
    'git' { "  저장소: $(Get-Conf $merged 'sync.git.url' '') ($(Get-Conf $merged 'sync.git.branch' 'main')), 인증 항목: $(Get-Conf $merged 'sync.git.credential' '')" }
    { $_ -in 'gdrive', 'icloud' } { "  폴더: $(Get-Conf $merged 'sync.folder' '')" }
}
"자동 동기화: $(Get-Conf $merged 'sync.autoPush' $true)"
"age 키: $ageNote"
