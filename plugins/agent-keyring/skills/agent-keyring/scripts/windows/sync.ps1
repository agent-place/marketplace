# agent-keyring 받기 (Windows). Bitwarden 금고를 받아 로컬 사본(%APPDATA%\agent-keyring\bitwarden\vault.json)을 바꾼다. macOS sync.sh 와 같은 규칙.
# 3.0.0 부터 키링 자체 동기화(age · git · 폴더 · PC 승인)는 없다. 기기 간 동기화는 Bitwarden 이 한다
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File sync.ps1
#   결과를 화면과 last-sync.log 에 남기고 끝에 "== 결과: 종료 코드 N · <UTC 시각> ==" 줄을 붙인다(목록 알림 Invoke-KsSyncNotice 가 읽음)
# 종료 코드: 0 성공, 1 실패, 2 오프라인 · 사용법 오류, 4 잠금 해제 필요
if ($args.Count) {
    "모르는 인자입니다: $($args[0]) (3.0.0 부터 PC 승인 · 동기화 방식 설정은 없습니다)"
    exit 2
}
. (Join-Path $PSScriptRoot 'kc.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$confDir = Get-KsConfDir
$lock = Join-Path $confDir 'sync.lock'
# 같은 PC 에서 받기가 겹치지 않게 잠금 파일을 열어 둔다. 60초 기다려도 안 열리면 멈춤
$fs = $null
for ($i = 0; $i -lt 60 -and -not $fs; $i++) {
    try { $fs = [IO.File]::Open($lock, 'OpenOrCreate', 'ReadWrite', 'None') } catch { Start-Sleep -Seconds 1 }
}
if (-not $fs) { "다른 받기가 진행 중입니다 ($lock). 끝난 뒤 다시 실행하십시오."; exit 1 }
$lines = New-Object Collections.Generic.List[string]
$code = 0
try {
    foreach ($l in @(Invoke-KsBwPull)) { $l; $lines.Add($l) }
} catch {
    $m = "실패: $($_.Exception.Message)"
    $m
    $lines.Add($m)
    $code = Get-KsErrorCode $_
} finally {
    $fs.Close()
    Remove-Item -LiteralPath $lock -Force -ErrorAction SilentlyContinue
}
$lines.Add("== 결과: 종료 코드 $code · $((Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')) ==")
[IO.File]::WriteAllLines((Join-Path $confDir 'last-sync.log'), [string[]]$lines, (New-Object Text.UTF8Encoding($false)))
exit $code
