# 입력창을 띄워 자격 증명 관리자의 env/<NAME> 항목을 저장한다. 같은 이름이 있으면 그 값으로 창을 채우고 덮어쓴다.
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File save.ps1 [env/NAME] [사용자 이름] [웹사이트] [메모]
#   인자가 비면 기존 항목 값으로 채움
# 출력: 저장한 제목 · 사용자 이름 · 웹사이트 · 메모와 암호 길이. 암호는 출력하지 않는다. 취소하면 종료 코드 1
param([string]$Title = 'env/', [string]$User = '', [string]$Site = '', [string]$Memo = '')

. (Join-Path $PSScriptRoot 'kc.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

# 기존 항목이 있으면 비어 있는 제안값을 그 속성으로 채움
$existing = $null
if ($Title.StartsWith('env/') -and $Title.Length -gt 4) {
    $existing = Get-KsItem $Title.Substring(4)
}
if ($existing) {
    if (-not $User) { $User = $existing.User }
    if (-not $Site) { $Site = $existing.Site }
    if (-not $Memo) { $Memo = $existing.Memo }
}

$form = New-Object System.Windows.Forms.Form
$form.Text = '키체인 저장'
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

$hint = New-Object System.Windows.Forms.Label
$hint.Text = '제목은 env/ 로 시작 (env/ 뒤는 영문 대문자 · 숫자 · _)'
$hint.AutoSize = $true
$hint.Margin = New-Object System.Windows.Forms.Padding(0, 0, 0, 8)
$layout.Controls.Add($hint, 0, 0)
$layout.SetColumnSpan($hint, 2)

$fields = [ordered]@{ '제목' = $Title; '사용자 이름' = $User; '암호' = ''; '웹사이트' = $Site; '메모' = $Memo }
$boxes = @{}
$row = 1
foreach ($label in $fields.Keys) {
    $l = New-Object System.Windows.Forms.Label
    $l.Text = $label
    $l.AutoSize = $true
    $l.Anchor = 'Left'
    $l.Margin = New-Object System.Windows.Forms.Padding(0, 6, 12, 6)
    $t = New-Object System.Windows.Forms.TextBox
    $t.Width = 320
    $t.Text = $fields[$label]
    if ($label -eq '암호') { $t.UseSystemPasswordChar = $true }
    $layout.Controls.Add($l, 0, $row)
    $layout.Controls.Add($t, 1, $row)
    $boxes[$label] = $t
    $row++
}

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
$layout.SetColumnSpan($buttons, 2)

$form.Controls.Add($layout)
$form.AcceptButton = $save
$form.CancelButton = $cancel
# 비어 있는 첫 칸에서 시작. 모두 채워져 있으면 암호 칸
$first = @('제목', '사용자 이름', '암호', '웹사이트', '메모') | Where-Object { -not $boxes[$_].Text } | Select-Object -First 1
if (-not $first) { $first = '암호' }
$form.Add_Shown({ $form.Activate(); $boxes[$first].Focus() })

if ($form.ShowDialog() -ne 'OK') {
    $form.Dispose()
    'Cancelled'
    exit 1
}

$title = $boxes['제목'].Text.Trim()
$user = $boxes['사용자 이름'].Text.Trim()
$pw = $boxes['암호'].Text
$site = $boxes['웹사이트'].Text.Trim()
$memo = ($boxes['메모'].Text -replace '[\r\n]+', ' ').Trim()
$boxes['암호'].Text = ''
$form.Dispose()

if ($title -cnotmatch '^env/[A-Z0-9_]+$') {
    $pw = $null
    "제목 규칙에 맞지 않음: $title (env/ 뒤 영문 대문자 · 숫자 · _)"
    exit 1
}
$name = $title.Substring(4)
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
