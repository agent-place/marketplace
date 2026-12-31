# 입력창을 띄워 자격 증명 관리자의 keyring/<NAME> 항목을 저장한다. 같은 이름이 있으면 그 값으로 창을 채우고 덮어쓴다.
# 예전 접두어(aisecrets/ · env/) 항목이 있으면 그 값으로 채우고, 저장한 뒤 지운다(keyring/ 로 옮겨짐). Bitwarden 이 연결돼 있으면 저장 뒤 동기화한다
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File save.ps1 [keyring/NAME] [사용자 이름] [웹사이트] [메모] (aisecrets/NAME · env/NAME 도 받음)
#   인자가 비면 기존 항목 값으로 채움
# 입력창 상단 오른쪽 톱니바퀴 버튼(동기화 설정)을 누르면 셋업 창(키링 동기화, kc.ps1 setup)을 띄운 뒤, 입력하던 제목 · 사용자 이름 · 웹사이트 · 메모로
# 입력창을 다시 연다. 암호는 넘기지 않으므로 다시 입력한다. 셋업 창의 결과 줄(연결 · 첫 동기화 · 해지)은 출력에 남긴다
# 출력: 저장한 제목 · 사용자 이름 · 웹사이트 · 메모와 암호 길이. 암호는 출력하지 않는다. 취소하면 종료 코드 1
param([string]$Title = 'keyring/', [string]$User = '', [string]$Site = '', [string]$Memo = '')

. (Join-Path $PSScriptRoot 'kc.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

# 잠겨 있으면 입력을 받기 전에 승인을 받는다(다 입력한 뒤 저장하지 못하는 일이 없게)
try { Assert-KsReady } catch { Get-KsInnerMessage $_; exit (Get-KsErrorCode $_) }

# 기존 항목이 있으면 비어 있는 제안값을 그 속성으로 채움
$existing = $null
if ($Title.StartsWith('env/')) { $Title = 'keyring/' + $Title.Substring(4) }
if ($Title.StartsWith('aisecrets/')) { $Title = 'keyring/' + $Title.Substring(10) }
if ($Title.StartsWith('keyring/') -and $Title.Length -gt 8) {
    try { $existing = Get-KsItem $Title.Substring(8) } catch { $existing = $null }
}
if ($existing) {
    if (-not $User) { $User = $existing.User }
    if (-not $Site) { $Site = $existing.Site }
    if (-not $Memo) { $Memo = $existing.Memo }
}

# 입력창을 띄우고 결과를 돌려줌. Result 는 OK(저장) · Cancel(취소) · Retry(셋업 버튼)
function Show-SaveForm([string]$Title, [string]$User, [string]$Site, [string]$Memo) {
    $form = New-Object System.Windows.Forms.Form
    $form.Text = Get-KsText '키링에 저장'
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true
    $form.AutoSize = $true
    $form.AutoSizeMode = 'GrowAndShrink'
    $form.Padding = New-Object System.Windows.Forms.Padding(12)

    $layout = New-Object System.Windows.Forms.TableLayoutPanel
    $layout.ColumnCount = 2
    $layout.AutoSize = $true
    $layout.Dock = 'Fill'

    # 상단: 왼쪽 안내, 오른쪽 셋업 버튼
    $header = New-Object System.Windows.Forms.TableLayoutPanel
    $header.ColumnCount = 2
    $header.AutoSize = $true
    $header.Dock = 'Fill'
    $header.Margin = New-Object System.Windows.Forms.Padding(0, 0, 0, 8)
    [void]$header.ColumnStyles.Add((New-Object System.Windows.Forms.ColumnStyle([System.Windows.Forms.SizeType]::Percent, 100)))
    [void]$header.ColumnStyles.Add((New-Object System.Windows.Forms.ColumnStyle([System.Windows.Forms.SizeType]::AutoSize)))
    $hint = New-Object System.Windows.Forms.Label
    $hint.Text = ''
    $hint.AutoSize = $true
    $hint.Anchor = 'Left'
    $setup = New-Object System.Windows.Forms.Button
    $setup.Text = [string][char]0x2699
    $setup.Font = New-Object System.Drawing.Font('Segoe UI Symbol', 11)
    $setup.Size = New-Object System.Drawing.Size(32, 28)
    $setup.Anchor = 'Right'
    $setup.DialogResult = 'Retry'
    $tip = New-Object System.Windows.Forms.ToolTip
    $tip.SetToolTip($setup, (Get-KsText '동기화 설정'))
    $header.Controls.Add($hint, 0, 0)
    $header.Controls.Add($setup, 1, 0)
    $layout.Controls.Add($header, 0, 0)
    $layout.SetColumnSpan($header, 2)

    # 칸의 키는 한글 이름 그대로 두고 보이는 이름만 창 언어로
    $fields = [ordered]@{ '제목' = $Title; '사용자 이름' = $User; '암호' = ''; '웹사이트' = $Site; '메모' = $Memo }
    $names = @{ '제목' = (Get-KsText '제목'); '사용자 이름' = (Get-KsText '사용자 이름'); '암호' = (Get-KsText '암호'); '웹사이트' = (Get-KsText '웹사이트'); '메모' = (Get-KsText '메모') }
    $boxes = @{}
    $row = 1
    foreach ($label in $fields.Keys) {
        $l = New-Object System.Windows.Forms.Label
        $l.Text = $names[$label]
        $l.AutoSize = $true
        $l.Anchor = 'Left'
        $l.Margin = New-Object System.Windows.Forms.Padding(0, 6, 12, 6)
        $t = New-Object System.Windows.Forms.TextBox
        $t.Width = 320
        $t.Text = $fields[$label]
        $layout.Controls.Add($l, 0, $row)
        if ($label -eq '암호') {
            # 암호 칸: 오른쪽 '보기' 로 평문 보기 전환
            $t.UseSystemPasswordChar = $true
            $t.Width = 256
            $cell = New-Object System.Windows.Forms.FlowLayoutPanel
            $cell.AutoSize = $true
            $cell.WrapContents = $false
            $cell.Margin = New-Object System.Windows.Forms.Padding(0)
            $cb = New-Object System.Windows.Forms.CheckBox
            $cb.Text = Get-KsText '보기'
            $cb.AutoSize = $true
            $cb.Tag = $t
            $cb.Margin = New-Object System.Windows.Forms.Padding(8, 4, 0, 0)
            $cb.Add_CheckedChanged({ param($s, $e) $s.Tag.UseSystemPasswordChar = -not $s.Checked })
            $cell.Controls.Add($t)
            $cell.Controls.Add($cb)
            $layout.Controls.Add($cell, 1, $row)
        } else {
            if ($label -eq '메모') {
                # 메모: 긴 글이 보이게 5줄 높이로 줄을 바꿔 보인다(값은 한 줄. Enter 는 저장)
                $t.Multiline = $true
                $t.WordWrap = $true
                $t.AcceptsReturn = $false
                $t.ScrollBars = 'Vertical'
                $t.Height = $t.Font.Height * 5 + 8
                $l.Anchor = 'Top, Left'
            }
            $layout.Controls.Add($t, 1, $row)
        }
        $boxes[$label] = $t
        $row++
    }

    $buttons = New-Object System.Windows.Forms.FlowLayoutPanel
    $buttons.FlowDirection = 'RightToLeft'
    $buttons.AutoSize = $true
    $buttons.Dock = 'Fill'
    $save = New-Object System.Windows.Forms.Button
    $save.Text = Get-KsText '저장'
    $save.DialogResult = 'OK'
    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = Get-KsText '취소'
    $cancel.DialogResult = 'Cancel'
    $buttons.Controls.Add($save)
    $buttons.Controls.Add($cancel)
    $layout.Controls.Add($buttons, 0, $row)
    $layout.SetColumnSpan($buttons, 2)

    # 암호 칸에 토큰을 붙여 넣으면 종류에 맞게 빈 칸(웹사이트 · 메모 · 사용자 이름)을 채우고 위 안내에 알린다(Get-KsSecretHint).
    # 저장을 누를 때 잘못 넣은 값으로 보이면 한 번 멈추고 알린다. 다시 저장을 누르면 그대로 저장한다. 값은 이 창 밖으로 내지 않는다
    $state = @{ Warned = $false; Hint = $hint.Text; Color = $hint.ForeColor }
    $boxes['암호'].Add_TextChanged({
        $h = Get-KsSecretHint $boxes['암호'].Text $boxes['사용자 이름'].Text.Trim() $boxes['웹사이트'].Text.Trim() $boxes['메모'].Text.Trim()
        if ($h.User -cne $boxes['사용자 이름'].Text.Trim()) { $boxes['사용자 이름'].Text = $h.User }
        if ($h.Site -cne $boxes['웹사이트'].Text.Trim()) { $boxes['웹사이트'].Text = $h.Site }
        if ($h.Memo -cne $boxes['메모'].Text.Trim()) { $boxes['메모'].Text = $h.Memo }
        $hint.Text = $(if ($h.Notes) { $h.Notes -join "`n" } else { $state.Hint })
        $hint.ForeColor = $state.Color
        $state.Warned = $false
    })
    $form.Add_FormClosing({
        param($sender, $e)
        if ($form.DialogResult -ne 'OK' -or $state.Warned) { return }
        $h = Get-KsSecretHint $boxes['암호'].Text $boxes['사용자 이름'].Text.Trim() $boxes['웹사이트'].Text.Trim() $boxes['메모'].Text.Trim()
        if ($h.Warnings.Count) {
            $e.Cancel = $true
            $state.Warned = $true
            $hint.Text = (@($h.Warnings) + (Get-KsText '확인한 뒤 다시 저장을 누름')) -join "`n"
            $hint.ForeColor = [System.Drawing.Color]::Firebrick
        }
    })

    $form.Controls.Add($layout)
    $form.AcceptButton = $save
    $form.CancelButton = $cancel
    # 비어 있는 첫 칸에서 시작. 모두 채워져 있으면 암호 칸
    $first = @('제목', '사용자 이름', '암호', '웹사이트', '메모') | Where-Object { -not $boxes[$_].Text } | Select-Object -First 1
    if (-not $first) { $first = '암호' }
    $form.Add_Shown({ $form.Activate(); $boxes[$first].Focus() })

    $result = [string]$form.ShowDialog()
    $out = @{
        Result = $result
        Title = $boxes['제목'].Text.Trim()
        User = $boxes['사용자 이름'].Text.Trim()
        Site = $boxes['웹사이트'].Text.Trim()
        Memo = ($boxes['메모'].Text -replace '[\r\n]+', ' ').Trim()
        Password = $(if ($result -eq 'OK') { $boxes['암호'].Text } else { $null })
    }
    $boxes['암호'].Text = ''
    $form.Dispose()
    return $out
}

while ($true) {
    $r = Show-SaveForm $Title $User $Site $Memo
    if ($r.Result -ne 'Retry') { break }
    # 셋업 버튼: 암호는 버리고 나머지로 셋업 뒤 입력창을 다시 엶. 셋업을 취소해도 입력창으로 돌아옴
    $Title = $(if ($r.Title) { $r.Title } else { 'keyring/' })
    $User = $r.User
    $Site = $r.Site
    $Memo = $r.Memo
    try { $setupOut = Show-KsSyncSetup; if ($setupOut) { $setupOut } } catch { Get-KsInnerMessage $_ }
}
if ($r.Result -ne 'OK') {
    'Cancelled'
    exit 1
}

$title = $r.Title
$user = $r.User
$pw = $r.Password
$site = $r.Site
$memo = $r.Memo
$r.Password = $null

if ($title.StartsWith('env/')) { $title = 'keyring/' + $title.Substring(4) }
if ($title.StartsWith('aisecrets/')) { $title = 'keyring/' + $title.Substring(10) }
if ($title -cnotmatch '^keyring/[A-Z0-9_]+$') {
    $pw = $null
    "제목 규칙에 맞지 않음: $title (keyring/ 뒤 영문 대문자 · 숫자 · _)"
    exit 1
}
$name = $title.Substring(8)
try {
    Save-KsItem $name $user $pw $site $memo
} catch {
    $pw = $null
    "저장 실패: $($_.Exception.Message)"
    exit 1
}
$pw = $null
$saved = Get-KsItem $name -WithPassword
"제목: $title"
"사용자 이름: $($saved.User)"
"웹사이트: $($saved.Site)"
"메모: $($saved.Memo)"
"암호 길이: $($saved.Password.Length)"
$saved.Password = $null
Invoke-KsAutoSync
# 저장됨. kc.ps1 list -Save 가 같은 프로세스에서 부를 때 자동 동기화의 종료 코드가 남지 않게 0 으로 끝냄
exit 0
