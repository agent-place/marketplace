# agent-keyring 셋업 (Windows). 셋업 창을 띄워 동기화 방식을 고르고 적용한다. 받는 비밀 값은 git 동기화 토큰 하나뿐이다(입력칸은 가림).
#   - 설정 파일(비밀 없음): %APPDATA%\agent-keyring\config.json
#   - 2.2.0 부터 셸 연동(셸 시작 때 모든 항목을 환경 변수로 올림)이 없다. 2.1.x 이하가 PowerShell 프로필($PROFILE)에 넣은
#     셸 연동 코드가 남아 있으면 프로필은 고치지 않고 clean-shell.ps1 -Check 결과로 알리기만 한다(지우기 · 백업 여부는 사용자에게 물어 clean-shell.ps1 로)
#   - git 인증: gh(GitHub 로그인, 브라우저 OAuth) · token(토큰 입력. 아무 git 호스트).
#     gh 를 고르면 창에 GitHub 계정 행(로그인 상태 · 로그인 버튼)이 나온다. 로그인 버튼은 gh-login.ps1 을 창 없이 실행해
#     gh 가 없으면 winget 으로 자동 설치하고, 새 PowerShell 창에서 gh auth login --web 을 진행한다.
#     이 PC 의 gh 로그인은 쓰지 않는다. 창에서 로그인한 계정의 토큰만 자격 증명 keyring/KS_GH_TOKEN 에 두고 동기화에 쓴다.
#     로그인돼 있으면 버튼이 '다시 로그인'(계정 바꾸기)이 된다.
#     저장할 때 아직 로그인돼 있지 않으면 같은 로그인을 한 번 더 진행한다(로그인 버튼을 이미 눌렀으면 확인만)
#     토큰은 자격 증명 keyring/KS_GIT_TOKEN(내부 항목, 동기화 · 환경 변수 대상 아님)에 저장한다
#     예전 설정의 keyring(사용자가 고른 keyring/ 항목) · system(이 PC 의 git 설정)은 토큰을 새로 넣지 않으면 그대로 둔다
#   - 창의 '동기화' 버튼: 저장한 뒤 바로 동기화(sync.ps1)하고 그 결과도 출력
#   - 동기화를 켜면 age 가 없을 때 winget 으로 자동 설치하고, 이 PC 의 age 키(양자 내성. age 1.3 이상, 낮으면 winget 으로 업그레이드)를 만들어
#     비밀 키는 자격 증명 keyring/KS_AGE_KEY 에, 공개 키는 설정 파일에 둠. 예전 형식(X25519) 키가 있으면 새 키로 바꿈
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File settings.ps1
#   설정은 셋업 창에서만 바꾼다. 예전의 창 없는 경로(-Json)는 에이전트가 속으면 사용자 확인 없이
#   동기화 위치를 바꿔 비밀 값이 새 나갈 수 있어 없앴다
# 출력: 적용한 설정 요약(동기화 버튼이면 그 뒤에 동기화 결과). 비밀 키 · 토큰은 출력하지 않는다. 취소하면 종료 코드 1

. (Join-Path $PSScriptRoot 'kc.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$confDir = Get-KsConfDir
$conf = Join-Path $confDir 'config.json'
# 구글 드라이브 · iCloud Drive 는 둘 다 데스크톱 앱이 동기화하는 로컬 폴더라 '폴더 동기화' 하나로 둔다.
# 예전 설정의 gdrive · icloud 는 folder 로 읽는다
$methods = [ordered]@{ 'none' = '사용 안 함'; 'git' = '비공개 git 저장소'; 'folder' = '폴더 동기화 (구글 드라이브 · iCloud Drive 등)' }
$auths = [ordered]@{ 'gh' = 'GitHub 로그인 (브라우저에서 승인)'; 'token' = '토큰 입력 (GitHub · GitLab · 사내 git 등)' }
# 토큰을 쓸 때 사용자 이름을 비워 두면 쓰는 값. GitHub · GitLab 은 토큰만 맞으면 됨
$defaultTokenUser = 'oauth2'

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
            if (-not $found.gdrive -and (Test-Path $p)) { $found.gdrive = Join-Path $p 'agent-keyring' }
        }
    }
    $icloud = Join-Path $HOME 'iCloudDrive'
    if (Test-Path $icloud) { $found.icloud = Join-Path $icloud 'agent-keyring' }
    return $found
}

$hasAge = Test-KsAge

if ($true) {   # 셋업 창 (새 범위를 만들지 않으려고 & { } 대신 씀)
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $folders = Find-SyncFolders
    # 이미 저장된 git 토큰이 있으면 '저장됨' 으로 보이고 사용자 이름을 채움 (토큰 값은 읽지 않음)
    $tokenItem = Get-KsItem 'KS_GIT_TOKEN'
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

    # Show: 그 동기화 방식에서 보일 행인지
    $rows = New-Object System.Collections.ArrayList
    $row = 0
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
    # 예전 방식(keyring · system)은 창에서 '토큰 입력' 으로 보이고, 토큰을 새로 넣지 않으면 그대로 둔다
    $savedCred = Get-Conf $current 'sync.git.credential' ''
    $savedAuth = Get-Conf $current 'sync.git.auth' $(if ($savedCred) { 'keyring' } elseif (Get-Conf $current 'sync.git.url' '') { 'system' } else { 'gh' })
    $legacyAuth = if ($savedAuth -in 'keyring', 'system') { $savedAuth } else { '' }
    $currentAuth = if ($savedAuth -eq 'gh') { 'gh' } else { 'token' }
    $auth = New-Object System.Windows.Forms.ComboBox
    $auth.DropDownStyle = 'DropDownList'
    $auth.Width = 340
    $auths.Values | ForEach-Object { [void]$auth.Items.Add($_) }
    $auth.SelectedIndex = [Math]::Max(0, @($auths.Keys).IndexOf($currentAuth))
    Add-Row 'git 인증' $auth { param($m) $m -eq 'git' }

    # 토큰 입력: 사용자 이름 · 토큰(가림). 저장된 토큰이 있으면 비워 둬도 그대로 씀
    $tokenUser = New-Object System.Windows.Forms.TextBox
    $tokenUser.Width = 340
    $tokenUser.Text = $(if ($tokenItem) { $tokenItem.User } else { '' })
    $tip = New-Object System.Windows.Forms.ToolTip
    $tip.SetToolTip($tokenUser, "호스트 사용자 이름. 비우면 $defaultTokenUser (GitHub · GitLab 은 아무 값)")
    Add-Row '사용자 이름' $tokenUser { param($m) $m -eq 'git' -and @($auths.Keys)[$auth.SelectedIndex] -eq 'token' }
    $token = New-Object System.Windows.Forms.TextBox
    $token.Width = 340
    $token.UseSystemPasswordChar = $true
    $tokenHint = New-Object System.Windows.Forms.Label
    $tokenHint.AutoSize = $true
    $tokenHint.Anchor = 'Left'
    $tokenHint.ForeColor = [System.Drawing.Color]::Gray
    $tokenHint.Text = $(if ($tokenItem) { '저장됨 · 바꿀 때만 입력' } elseif ($legacyAuth -eq 'keyring') { "지금은 keyring/$savedCred 사용 · 바꿀 때만 입력" } else { '저장소 읽기 · 쓰기 권한의 액세스 토큰' })
    Add-Row '토큰' $token { param($m) $m -eq 'git' -and @($auths.Keys)[$auth.SelectedIndex] -eq 'token' } $tokenHint

    # GitHub 로그인: 로그인 상태와 로그인 버튼. gh-login.ps1 을 창 없는 프로세스로 돌리고 타이머로 끝났는지 봐서 창이 멈추지 않게 함
    $ghStatus = New-Object System.Windows.Forms.Label
    $ghStatus.AutoSize = $true
    $ghStatus.Anchor = 'Left'
    $ghLogin = New-Object System.Windows.Forms.Button
    $ghLogin.Text = '로그인'
    $ghLogin.AutoSize = $true
    Add-Row 'GitHub 계정' $ghStatus { param($m) $m -eq 'git' -and @($auths.Keys)[$auth.SelectedIndex] -eq 'gh' } $ghLogin
    $script:ghProc = $null
    $script:ghOutFile = Join-Path ([IO.Path]::GetTempPath()) "agent-keyring-gh-$PID.txt"
    $script:ghCheckedUrl = $null
    $script:loginStarted = $false
    $script:ghLoggedIn = $false
    $ghTimer = New-Object System.Windows.Forms.Timer
    $ghTimer.Interval = 500
    # 로그인할 호스트. 저장소 주소가 비어 있으면 github.com, https 가 아니면 $null
    function Get-GhHost {
        $u = $gitUrl.Text.Trim()
        if (-not $u) { return 'github.com' }
        return (Get-KsGitHttpsHost $u)
    }
    function Start-GhLogin([bool]$CheckOnly) {
        if ($script:ghProc -and -not $script:ghProc.HasExited) { return }
        $script:ghCheckedUrl = $gitUrl.Text.Trim()
        $h = Get-GhHost
        if (-not $h) {
            $ghStatus.Text = 'https 저장소 주소에서만 씀'
            $ghLogin.Enabled = $false
            return
        }
        $ghLogin.Enabled = $false
        $ghStatus.Text = $(if ($CheckOnly) { '확인 중...' } else { '로그인 진행 중 (열린 창에서 승인)' })
        $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + (Join-Path $PSScriptRoot 'gh-login.ps1') + '"'), '-GitHost', $h)
        if ($CheckOnly) { $argList += '-Check' }
        else {
            # 이미 로그인돼 있으면 계정을 바꾸는 새 로그인
            if ($script:ghLoggedIn) { $argList += '-Relogin' }
            $script:loginStarted = $true
            # 로그인 창이 셋업 창 뒤에 가려지지 않게
            $form.TopMost = $false
        }
        try {
            $script:ghProc = Start-Process powershell.exe -ArgumentList $argList -WindowStyle Hidden -PassThru -RedirectStandardOutput $script:ghOutFile -ErrorAction Stop
            $ghTimer.Start()
        } catch {
            $ghStatus.Text = '실행 실패'
            $ghLogin.Enabled = $true
        }
    }
    $ghTimer.Add_Tick({
        if (-not $script:ghProc -or -not $script:ghProc.HasExited) { return }
        $ghTimer.Stop()
        $out = @(Get-Content $script:ghOutFile -Encoding UTF8 -ErrorAction SilentlyContinue)
        Remove-Item $script:ghOutFile -Force -ErrorAction SilentlyContinue
        $last = $out | Where-Object { $_ -like 'gh=*' } | Select-Object -Last 1
        $ghLogin.Enabled = $true
        $script:ghLoggedIn = $last -like 'gh=ok*'
        $ghLogin.Text = $(if ($script:ghLoggedIn) { '다시 로그인' } else { '로그인' })
        switch -Wildcard ($last) {
            'gh=ok*' { $ghStatus.Text = "로그인됨 ($($last -replace '^gh=ok user=', ''))" }
            'gh=login-needed' { $ghStatus.Text = '로그인 필요' }
            'gh=missing' { $ghStatus.Text = $(if ($script:loginStarted) { 'gh 설치 실패' } else { '로그인 필요' }) }
            'gh=timeout' { $ghStatus.Text = '시간 안에 로그인하지 못함' }
            default {
                $msg = $out | Where-Object { $_ -and $_ -notlike 'gh=*' } | Select-Object -Last 1
                $ghStatus.Text = $(if ($msg) { "실패: $msg" } else { '로그인 실패' })
            }
        }
    })
    $ghLogin.Add_Click({ Start-GhLogin $false })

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
        # GitHub 계정 행이 보이고 저장소 주소가 바뀌었으면 로그인 상태를 다시 확인
        if ($m -eq 'git' -and @($auths.Keys)[$auth.SelectedIndex] -eq 'gh' -and $script:ghCheckedUrl -ne $gitUrl.Text.Trim()) { Start-GhLogin $true }
    }
    $method.Add_SelectedIndexChanged({ Update-Rows })
    $auth.Add_SelectedIndexChanged({ Update-Rows })
    $gitUrl.Add_Leave({ Update-Rows })

    $buttons = New-Object System.Windows.Forms.FlowLayoutPanel
    $buttons.FlowDirection = 'RightToLeft'
    $buttons.AutoSize = $true
    $buttons.Dock = 'Fill'
    $save = New-Object System.Windows.Forms.Button
    $save.Text = '저장'
    $syncNow = New-Object System.Windows.Forms.Button
    $syncNow.Text = '동기화'
    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = '취소'
    $cancel.DialogResult = 'Cancel'
    # 왼쪽부터 동기화 · 저장 · 취소 (오른쪽부터 채움)
    $buttons.Controls.Add($cancel)
    $buttons.Controls.Add($save)
    $buttons.Controls.Add($syncNow)
    $layout.Controls.Add($buttons, 0, $row)
    $layout.SetColumnSpan($buttons, 3)

    # 입력이 모자라면 알리고 창을 닫지 않음. 저장 · 동기화 버튼이 함께 씀
    $script:chosenAuth = ''
    $script:chosenCredential = ''
    $script:runSync = $false
    $confirm = {
        param([bool]$RunSync)
        $m = @($methods.Keys)[$method.SelectedIndex]
        $a = @($auths.Keys)[$auth.SelectedIndex]
        $cred = ''
        if ($RunSync -and $m -eq 'none') {
            [void][System.Windows.Forms.MessageBox]::Show('동기화 방식을 고른 뒤 동기화', 'agent-keyring 셋업')
            return
        }
        if ($m -eq 'git' -and $a -eq 'token') {
            if ($token.Text -match "[`r`n]" -or $tokenUser.Text -match "[`r`n]") {
                [void][System.Windows.Forms.MessageBox]::Show('토큰 · 사용자 이름에는 줄바꿈을 넣을 수 없음', 'agent-keyring 셋업')
                return
            }
            if (-not $token.Text -and -not $tokenItem) {
                if (-not $legacyAuth) {
                    [void][System.Windows.Forms.MessageBox]::Show('토큰을 입력 (저장소 읽기 · 쓰기 권한의 액세스 토큰)', 'agent-keyring 셋업')
                    return
                }
                # 토큰을 넣지 않았고 예전 방식(keyring · system)이면 그대로 둠
                $a = $legacyAuth
                $cred = $savedCred
            }
        }
        $script:chosenAuth = $a
        $script:chosenCredential = $cred
        $script:runSync = $RunSync
        $form.DialogResult = 'OK'
    }
    $save.Add_Click({ & $confirm $false })
    $syncNow.Add_Click({ & $confirm $true })

    $form.Controls.Add($layout)
    $form.AcceptButton = $save
    $form.CancelButton = $cancel
    Update-Rows
    $form.Add_Shown({ $form.Activate() })
    # 창을 닫을 때 남은 로그인 확인 프로세스를 멈춤 (이미 연 로그인 창은 사용자가 마치거나 닫음)
    $form.Add_FormClosed({
        $ghTimer.Stop()
        if ($script:ghProc -and -not $script:ghProc.HasExited) { try { $script:ghProc.Kill() } catch { } }
        Remove-Item $script:ghOutFile -Force -ErrorAction SilentlyContinue
    })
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
                auth = $script:chosenAuth
                credential = $script:chosenCredential
            }
            folder = $folderPath
            autoPush = $autoPush.Checked
        }
    }
    # 토큰 입력칸 값은 변수로만 넘기고 창과 함께 지움
    $newToken = $token.Text
    $newTokenUser = $(if ($tokenUser.Text.Trim()) { $tokenUser.Text.Trim() } else { $defaultTokenUser })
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

# 2.1.x 이하가 프로필에 남긴 셸 연동 코드는 고치지 않고 알리기만 함 (지우기 · 백업 여부는 사용자가 정해 clean-shell.ps1 로)
$shellCheck = @(& (Join-Path $PSScriptRoot 'clean-shell.ps1') -Check)

# 동기화를 켰으면 age 준비(없으면 winget 으로 자동 설치)와 이 PC 의 age 키
$method = Get-Conf $merged 'sync.method' 'none'
$ageNote = '필요 없음'
if ($method -ne 'none') {
    $ageInstalled = $false
    if (-not $hasAge) {
        $hasAge = Install-KsAge
        $ageInstalled = $hasAge
    }
    if (-not $hasAge) {
        $ageNote = 'age 가 없음 (자동 설치 실패). winget install FiloSottile.age 로 설치한 뒤 셋업을 다시 실행'
    } else {
        # 동기화 age 키는 양자 내성 키(ML-KEM-768 + X25519, age 1.3 이상)만 쓴다. age 는 양자 내성 키와 예전 X25519 키를
        # 한 파일에 섞어 암호화하지 않으므로, 이 PC 에 예전 형식 키가 있으면 새 키로 바꾼다
        $oldKey = Get-KsItem 'KS_AGE_KEY' -WithPassword
        $oldPq = $oldKey -and "$($oldKey.Password)".Trim() -like 'AGE-SECRET-KEY-PQ-*'
        $replaced = $oldKey -and -not $oldPq
        $oldKey = $null
        if ($oldPq) {
            $ageNote = '이 PC 의 키 있음'
        } else {
            # 공개 키는 생성 출력의 '# public key:' 줄에서 읽는다(PowerShell 5.1 파이프는 BOM 을 붙여 age-keygen -y 가 못 읽음)
            $keyOut = @(& age-keygen 2>$null)
            if (-not ($keyOut -like 'AGE-SECRET-KEY-PQ-*')) {
                # age 1.2 이하는 양자 내성 키를 만들지 못함. winget 으로 올린 뒤 다시 만듦
                Write-Host 'age 가 양자 내성 키를 지원하지 않아 winget 으로 업그레이드 (winget upgrade FiloSottile.age)'
                & winget upgrade --id FiloSottile.age --exact --silent --accept-source-agreements --accept-package-agreements --disable-interactivity *> $null
                [void](Test-KsAge)
                $keyOut = @(& age-keygen 2>$null)
            }
            $secret = $keyOut | Where-Object { $_ -like 'AGE-SECRET-KEY-PQ-*' } | Select-Object -First 1
            $pub = ($keyOut | Where-Object { $_ -like '# public key: *' } | Select-Object -First 1) -replace '^# public key: ', ''
            $keyOut = $null
            if (-not $secret -or -not $pub.StartsWith('age1pq1')) {
                $ageNote = 'age 1.3 이상이 필요함 (양자 내성 키). winget upgrade FiloSottile.age 로 올린 뒤 셋업을 다시 실행'
            } else {
                Save-KsItem 'KS_AGE_KEY' $env:COMPUTERNAME $secret '' 'agent-keyring 동기화용 age 비밀 키(양자 내성). 환경 변수 · 동기화 대상 아님'
                $secret = $null
                if ((Get-KsItem 'KS_AGE_KEY' -WithPassword).Password -like 'AGE-SECRET-KEY-PQ-*') {
                    $merged | Add-Member -NotePropertyName device -NotePropertyValue ([pscustomobject]@{ name = $env:COMPUTERNAME; agePublicKey = "$pub" }) -Force
                    $ageNote = "이 PC 의 양자 내성 키 $(if ($replaced) { '로 바꿈 (예전 형식 키 버림)' } else { '생성' }) ($($pub.Substring(0, 16))…)"
                    # 마지막 동기화본(sync-base.age)은 예전 키로 암호화돼 더 읽을 수 없으므로 지움
                    if ($replaced) { Remove-Item -LiteralPath (Join-Path $confDir 'sync-base.age') -Force -ErrorAction SilentlyContinue }
                } else {
                    $ageNote = '키 저장 실패'
                }
            }
            $secret = $null
        }
    }
    if ($ageInstalled) { $ageNote = "age 설치함. $ageNote" }
}

New-Item -ItemType Directory -Path $confDir -Force | Out-Null
[IO.File]::WriteAllText($conf, ($merged | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding($false)))

$gitAuth = Get-Conf $merged 'sync.git.auth' $(if (Get-Conf $merged 'sync.git.credential' '') { 'keyring' } else { 'system' })

# 토큰 입력: 새 토큰이면 저장, 토큰은 그대로인데 사용자 이름만 바꿨으면 다시 저장 (값은 출력하지 않음)
$tokenNote = ''
if ($method -eq 'git' -and $gitAuth -eq 'token') {
    $tokenSite = Get-Conf $merged 'sync.git.url' ''
    if ([Text.Encoding]::UTF8.GetByteCount($tokenSite) -gt 256) { $tokenSite = '' }
    $tokenMemo = 'agent-keyring git 동기화 토큰. 환경 변수 · 동기화 대상 아님'
    try {
        if ($newToken) {
            Save-KsItem 'KS_GIT_TOKEN' $newTokenUser $newToken $tokenSite $tokenMemo
            $tokenNote = '새 토큰 저장함'
        } elseif ($tokenItem -and $tokenItem.User -cne $newTokenUser) {
            $old = Get-KsItem 'KS_GIT_TOKEN' -WithPassword
            Save-KsItem 'KS_GIT_TOKEN' $newTokenUser $old.Password $tokenSite $tokenMemo
            $old = $null
            $tokenNote = '저장된 토큰 사용 · 사용자 이름 바꿈'
        } else {
            $tokenNote = '저장된 토큰 사용'
        }
    } catch {
        $tokenNote = "토큰 저장 실패: $($_.Exception.Message)"
    }
}
$newToken = $null

# git 인증이 GitHub 로그인(gh)이면 gh 를 준비하고, 로그인돼 있지 않으면 PowerShell 창에서 로그인(브라우저 OAuth).
# 창에서 로그인 버튼을 이미 눌렀으면 로그인 창이 또 뜨지 않게 확인만 함
$ghNote = ''
if ($method -eq 'git' -and $gitAuth -eq 'gh') {
    $ghHost = Get-KsGitHttpsHost (Get-Conf $merged 'sync.git.url' '')
    if ($ghHost) {
        $ghOut = @(& (Join-Path $PSScriptRoot 'gh-login.ps1') -GitHost $ghHost -Check:$script:loginStarted)
        $ghOut | Where-Object { $_ -notlike 'gh=*' }
        $ghNote = $ghOut | Where-Object { $_ -like 'gh=*' } | Select-Object -Last 1
    } else {
        $ghNote = '저장소 주소가 https 가 아님. GitHub 로그인(gh) 방식은 https://github.com/<계정>/<저장소>.git 형식만 씀'
    }
}
"설정 파일: $conf"
if ($shellCheck.Count -and $shellCheck[0] -ne 'shell=clean') {
    $shellCheck | Select-Object -Skip 1
}
"동기화 방식: $method"
switch ($method) {
    'git' {
        "  저장소: $(Get-Conf $merged 'sync.git.url' '') ($(Get-Conf $merged 'sync.git.branch' 'main'))"
        $publicRepo = Test-KsGitHubPublic (Get-Conf $merged 'sync.git.url' '')
        if ($publicRepo) { "  경고: $publicRepo 는 공개 저장소임. 비공개로 바꾸기 전에는 동기화가 멈춘다" }
        switch ($gitAuth) {
            'gh' { "  인증: GitHub 로그인 (gh) — $(if ($ghNote) { $ghNote } else { '확인 안 됨' })" }
            'token' { "  인증: 토큰 (keyring/KS_GIT_TOKEN, 사용자 이름 $newTokenUser) — $tokenNote" }
            'keyring' { "  인증: keyring/ 항목 $(Get-Conf $merged 'sync.git.credential' '') (예전 방식. 셋업에서 토큰을 입력하면 바뀜)" }
            default { '  인증: 이 PC 의 git 설정 (예전 방식. 셋업에서 GitHub 로그인 또는 토큰 입력으로 바꾸기를 권함)' }
        }
    }
    { $_ -in 'folder', 'gdrive', 'icloud' } { "  폴더: $(Get-Conf $merged 'sync.folder' '')" }
}
"자동 동기화: $(Get-Conf $merged 'sync.autoPush' $true)"
"age 키: $ageNote"

# 창에서 '동기화' 를 눌렀으면 저장한 설정으로 바로 동기화
if ($script:runSync) {
    '== 동기화 =='
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'sync.ps1') 2>&1 | ForEach-Object { "$_" }
    exit $LASTEXITCODE
}
