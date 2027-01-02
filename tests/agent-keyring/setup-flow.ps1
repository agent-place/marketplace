# windows-phone.tests.ps1 가 kc.ps1 을 점 소싱한 뒤 점 소싱한다. 셋업 창 흐름(Invoke-KsSyncSetup)을 가짜 창으로 한 번 돌린다.
#   잠금 탭에서 T_METHOD(hello | pin) 로 [저장]한 뒤 다음 창은 닫기. 창에 보인 실패 사유 · 설정 창 열기 · 폰 등록 창 호출 횟수를 출력한다
$script:n = 0
$script:seen = @()
$ask = {
    param($s, $e)
    $script:n++
    $script:seen += [string]$e.Text
    $lock = @{ use = $true; idle = @{ D = ''; H = ''; M = '15' }; max = @{ D = ''; H = '4'; M = '' }; method = $env:T_METHOD; pin = '13572468'; pin2 = '13572468'; exempt = @() }
    $act = $(if ($script:n -eq 1) { 'save' } else { 'cancel' })
    @{ Tab = 'lock'; Action = $act; Values = @{ bitwarden = $s.Bitwarden.Values; folder = $s.Folder.Values; lock = $lock }; ConfirmShown = $false }
}
$script:opened = 0
$script:regd = 0
$out = Invoke-KsSyncSetup -Ask $ask -ConfirmFolder { $null } -ConfirmBitwarden { $false } -ChooseFolders { '' } -RegisterPhone { $script:regd++; '등록 창 결과 줄' } -OpenHelloSettings { $script:opened++ }
"opened=$($script:opened) regd=$($script:regd) n=$($script:n)"
"seen=$($script:seen -join '|')"
"out=$out"
