# keychain-secrets 동기화 (Windows). macOS 의 sync.sh + sync.js 와 같은 규칙 · 같은 파일 형식으로 자격 증명 관리자의 aisecrets/ 항목(옮기기 전 env/ 포함)을 맞춘다.
#   동기화 위치: secrets.json.age(전체 항목, 모든 PC 공개 키로 암호화) · recipients.txt(PC 별 공개 키)
#   git: %APPDATA%\keychain-secrets\sync-repo 에 저장소 브랜치를 받아 병합 후 올림. 토큰은 셋업에서 고른 aisecrets/ 항목(git-cred.ps1)
#   folder: 셋업에서 고른 폴더(구글 드라이브 · iCloud Drive 데스크톱 앱이 동기화)에 바로 씀. 예전 값 gdrive · icloud 도 같게 처리
#   병합: 마지막 동기화본(base) 기준 3방향. 한쪽만 바뀌면 그쪽, 양쪽이 다르면 최근 수정 우선(삭제보다 남은 값 우선)
#   base 는 올리기에 성공한 뒤에만 갱신한다. 값 · 비밀 키는 age 의 표준 입력으로만 넘긴다
#   시험용 환경 변수 KS_SYNC_FILTER: 정규식에 맞는 이름만 다룸
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File sync.ps1
# 출력: 항목별 처리 요약. 값은 출력하지 않는다. 종료 코드: 0 성공, 1 실패
. (Join-Path $PSScriptRoot 'kc.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
# 외부 명령(git)의 stderr 가 오류로 바뀌어 멈추지 않게 Continue 로 두고 종료 코드로 판단
$ErrorActionPreference = 'Continue'
$utf8 = New-Object Text.UTF8Encoding($false)

$confDir = Join-Path $env:APPDATA 'keychain-secrets'
$confFile = Join-Path $confDir 'config.json'
$baseFile = Join-Path $confDir 'sync-base.age'
$tombstoneDays = 90

function Stop-Sync([string]$Message) {
    "실패: $Message"
    exit 1
}

if (-not (Test-Path $confFile)) { Stop-Sync '설정 파일 없음. 셋업을 먼저 실행' }
$config = Get-Content $confFile -Raw -Encoding UTF8 | ConvertFrom-Json
$method = if ($config.sync) { $config.sync.method } else { 'none' }
if (-not $method -or $method -eq 'none') {
    '동기화 꺼짐. 셋업에서 방식을 고름'
    exit 0
}
$filter = if ($env:KS_SYNC_FILTER) { $env:KS_SYNC_FILTER } else { $null }

# 외부 명령 실행. 표준 입력은 BOM 없는 UTF-8 바이트로 넘김
function Invoke-Native([string]$Exe, [string[]]$Arguments, [string]$InputText = $null) {
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = (Get-Command $Exe).Source
    $psi.Arguments = ($Arguments | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $utf8
    $psi.StandardErrorEncoding = $utf8
    $p = [Diagnostics.Process]::Start($psi)
    $outTask = $p.StandardOutput.ReadToEndAsync()
    $errTask = $p.StandardError.ReadToEndAsync()
    if ($null -ne $InputText) {
        $bytes = $utf8.GetBytes($InputText)
        $p.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    }
    $p.StandardInput.Close()
    $p.WaitForExit()
    return @{ Out = $outTask.Result; Err = $errTask.Result; Code = $p.ExitCode }
}

function Test-InScope([string]$Name) {
    return (Test-KsName $Name) -and -not (Test-KsInternal $Name) -and (-not $filter -or $Name -match $filter)
}

function ConvertTo-Hash($Object) {
    $h = @{}
    if ($Object) {
        foreach ($p in $Object.PSObject.Properties) { $h[$p.Name] = $p.Value }
    }
    return $h
}

function Read-Bundle([string]$Path, [string]$Identity, [switch]$Soft) {
    if (-not (Test-Path $Path)) { return @{ items = @{}; deleted = @{}; recipients = @() } }
    $r = Invoke-Native 'age' @('-d', '-i', '-', $Path) ($Identity + "`n")
    if ($r.Code -ne 0) {
        if ($Soft) { return $null }
        Stop-Sync "$Path 복호화 실패: $($r.Err.Trim())"
    }
    $data = $r.Out | ConvertFrom-Json
    $items = @{}
    foreach ($p in $data.items.PSObject.Properties) { $items[$p.Name] = ConvertTo-Hash $p.Value }
    return @{ items = $items; deleted = (ConvertTo-Hash $data.deleted); recipients = @($data.recipients) }
}

function Write-Bundle([string]$Path, [string[]]$Recipients, [string]$Plain) {
    $ageArgs = @('-e', '-o', $Path)
    foreach ($r in $Recipients) { $ageArgs += @('-r', $r) }
    $r = Invoke-Native 'age' $ageArgs $Plain
    if ($r.Code -ne 0) { Stop-Sync "$Path 암호화 실패: $($r.Err.Trim())" }
}

function Test-Same($A, $B) {
    return $A -and $B -and $A.user -ceq $B.user -and $A.pw -ceq $B.pw -and $A.site -ceq $B.site -and $A.memo -ceq $B.memo
}

# 동기화 위치(폴더) 하나에 대한 병합. 새 base 는 $NewBase 에 씀
# 반환: @{ Ok = 병합해 base 를 갱신했는지; Log = 처리 요약 줄 }. 함수 출력이 반환값에 섞이지 않게 다른 출력은 내지 않음
function Invoke-Merge([string]$Dir, [string]$NewBase) {
    $key = Get-KsItem 'KS_AGE_KEY' -WithPassword
    if (-not $key) { Stop-Sync '이 PC 의 age 키(aisecrets/KS_AGE_KEY)가 없음. 셋업에서 동기화를 켜면 만들어짐' }
    $identity = $key.Password.Trim()
    $key.Password = $null
    $pub = (Invoke-Native 'age-keygen' @('-y') ($identity + "`n")).Out.Trim()
    if (-not $pub.StartsWith('age1')) { Stop-Sync 'age 공개 키를 만들지 못함' }

    $recipientsFile = Join-Path $Dir 'recipients.txt'
    $recipientsText = if (Test-Path $recipientsFile) { [IO.File]::ReadAllText($recipientsFile, $utf8) } else { '' }
    $recipients = @($recipientsText -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_.StartsWith('age1') })
    $log = New-Object Collections.Generic.List[string]
    $addedRecipient = $false
    if ($recipients -notcontains $pub) {
        $prefix = if ($recipientsText) { $recipientsText.TrimEnd() + "`n" } else { '' }
        [IO.File]::WriteAllText($recipientsFile, $prefix + "# $env:COMPUTERNAME`n$pub`n", $utf8)
        $recipients += $pub
        $addedRecipient = $true
        $log.Add("이 PC 공개 키를 recipients.txt 에 추가 ($pub)")
    }

    $remoteFile = Join-Path $Dir 'secrets.json.age'
    $base = Read-Bundle $NewBase $identity
    $remote = Read-Bundle $remoteFile $identity -Soft
    if (-not $remote) {
        # 이 PC 가 받는 사람에 들기 전에 암호화된 파일. 덮어쓰면 다른 PC 의 항목을 잃으므로 공개 키만 올리고 멈춤
        if (-not $addedRecipient) { $log.Add('이 PC 공개 키는 이미 recipients.txt 에 있음') }
        $log.Add('원격 항목을 아직 읽을 수 없음. 다른 PC 에서 동기화하면 이 PC 도 읽도록 다시 암호화되니, 그 뒤 다시 동기화')
        return @{ Ok = $false; Log = $log }
    }

    $local = @{}
    foreach ($entry in Get-KsList) {
        if (-not (Test-InScope $entry.Name)) { continue }
        $it = Get-KsItem $entry.Name -WithPassword
        if ($it) { $local[$entry.Name] = @{ user = $it.User; pw = $it.Password; site = $it.Site; memo = $it.Memo; mtime = $it.Modified } }
    }

    $now = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
    $result = @{}
    $deleted = @{}
    foreach ($n in $remote.deleted.Keys) { $deleted[$n] = $remote.deleted[$n] }
    $names = @($base.items.Keys) + @($local.Keys) + @($remote.items.Keys) + @($remote.deleted.Keys) | Sort-Object -Unique
    $pushed = $false
    foreach ($n in $names) {
        if (-not (Test-InScope $n)) {
            if ($remote.items.ContainsKey($n)) { $result[$n] = $remote.items[$n] }
            continue
        }
        $B = $base.items[$n]; $L = $local[$n]; $R = $remote.items[$n]
        $localChanged = -not ((Test-Same $L $B) -or (-not $L -and -not $B))
        $remoteChanged = -not ((Test-Same $R $B) -or (-not $R -and -not $B))
        $take = 'local'
        if ($localChanged -and $remoteChanged -and -not (Test-Same $L $R)) {
            if (-not $L) { $take = 'remote' }
            elseif (-not $R) { $take = 'local' }
            elseif ([string]$L.mtime -ge [string]$R.mtime) { $take = 'local' }
            else { $take = 'remote' }
            $log.Add("충돌 ${n}: $(if ($take -eq 'local') { '이 PC' } else { '원격' }) 값 사용 (최근 수정 · 삭제보다 남은 값 우선)")
        } elseif (-not $localChanged -and $remoteChanged) {
            $take = 'remote'
        }

        if ($take -eq 'local') {
            if ($L) {
                $result[$n] = $L
                $deleted.Remove($n)
                if ($localChanged -and -not (Test-Same $L $R)) { $log.Add("올림 $n"); $pushed = $true }
            } elseif ($B -or $R) {
                $deleted[$n] = $now
                if ($R) { $log.Add("삭제 올림 $n"); $pushed = $true }
            }
        } elseif ($R) {
            try {
                Save-KsItem $n $R.user $R.pw $R.site $R.memo
                $result[$n] = $R
                $deleted.Remove($n)
                $log.Add("받음 $n")
            } catch {
                $result[$n] = if ($L) { $L } else { $R }
                $log.Add("받기 실패 $n ($($_.Exception.Message))")
            }
        } else {
            if ($L) {
                [void](Remove-KsItem $n)
                $log.Add("삭제 받음 $n")
            }
            $deleted[$n] = if ($remote.deleted.ContainsKey($n)) { $remote.deleted[$n] } else { $now }
        }
    }

    $limit = (Get-Date).ToUniversalTime().AddDays(-$tombstoneDays).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
    foreach ($n in @($deleted.Keys)) {
        if ([string]$deleted[$n] -lt $limit -or $result.ContainsKey($n)) { $deleted.Remove($n) }
    }

    $sortedRecipients = @($recipients | Sort-Object)
    $items = [ordered]@{}
    foreach ($n in ($result.Keys | Sort-Object)) {
        $v = $result[$n]
        $items[$n] = [ordered]@{ user = $v.user; pw = $v.pw; site = $v.site; memo = $v.memo; mtime = $v.mtime }
    }
    $bundle = [ordered]@{ version = 1; updated = $now; recipients = $sortedRecipients; items = $items; deleted = $deleted } |
        ConvertTo-Json -Depth 5 -Compress
    $recipientsChanged = ((@($remote.recipients) | Sort-Object) -join ',') -ne ($sortedRecipients -join ',')
    if ($pushed -or $addedRecipient -or $recipientsChanged -or -not (Test-Path $remoteFile)) {
        Write-Bundle $remoteFile $recipients $bundle
    }
    Write-Bundle $NewBase @($pub) $bundle
    $bundle = $null
    $log.Add("항목 $($result.Count)개, 받는 PC $($recipients.Count)대")
    return @{ Ok = $true; Log = $log }
}

# 같은 PC 에서 동기화가 겹치지 않게 잠금. 60초 기다려도 안 풀리면 멈춤
New-Item -ItemType Directory -Path $confDir -Force | Out-Null
$lock = $null
for ($i = 0; $i -lt 60 -and -not $lock; $i++) {
    try { $lock = [IO.File]::Open((Join-Path $confDir 'sync.lock'), 'OpenOrCreate', 'ReadWrite', 'None') } catch { Start-Sleep -Seconds 1 }
}
if (-not $lock) { Stop-Sync '다른 동기화가 진행 중. 끝난 뒤 다시 실행' }

try {
    $newBase = "$baseFile.new"
    switch ($method) {
        { $_ -in 'folder', 'gdrive', 'icloud' } {
            $folder = $config.sync.folder
            if (-not $folder) { Stop-Sync '동기화 폴더가 비어 있음. 셋업에서 고름' }
            New-Item -ItemType Directory -Path $folder -Force | Out-Null
            Remove-Item $newBase -ErrorAction SilentlyContinue
            if (Test-Path $baseFile) { Copy-Item $baseFile $newBase }
            $m = Invoke-Merge $folder $newBase
            $m.Log
            if ($m.Ok) { Move-Item $newBase $baseFile -Force }
        }
        'git' {
            $url = $config.sync.git.url
            $branch = if ($config.sync.git.branch) { $config.sync.git.branch } else { 'main' }
            $cred = $config.sync.git.credential
            if (-not $url) { Stop-Sync 'git 저장소 주소가 비어 있음. 셋업에서 고름' }
            $repo = Join-Path $confDir 'sync-repo'
            if (-not (Test-Path (Join-Path $repo '.git'))) {
                New-Item -ItemType Directory -Path $repo -Force | Out-Null
                & git -C $repo init -q
                & git -C $repo remote add origin $url
                & git -C $repo config user.name keychain-secrets
                & git -C $repo config user.email "keychain-secrets@$env:COMPUTERNAME"
            }
            & git -C $repo remote set-url origin $url
            # 토큰 도우미는 .git/config 에 직접 씀 (PowerShell 5.1 이 외부 명령 인자의 큰따옴표를 깨뜨리므로 git config 명령을 쓰지 않음)
            $gitConfig = Join-Path $repo '.git\config'
            $text = [IO.File]::ReadAllText($gitConfig, $utf8) -replace '(?ms)^\[credential\].*?(?=^\[|\z)', ''
            if ($cred) {
                $helper = (Join-Path $PSScriptRoot 'git-cred.ps1') -replace '\\', '/'
                $text = $text.TrimEnd() + "`n[credential]`n`thelper =`n`thelper = `"!powershell.exe -NoProfile -ExecutionPolicy Bypass -File '$helper' $cred`"`n"
            }
            [IO.File]::WriteAllText($gitConfig, $text, $utf8)
            $env:GIT_TERMINAL_PROMPT = '0'
            $done = $false
            for ($attempt = 1; $attempt -le 2 -and -not $done; $attempt++) {
                & git -C $repo ls-remote --exit-code --heads origin $branch *> $null
                if ($LASTEXITCODE -eq 0) {
                    & git -C $repo fetch -q origin $branch
                    if ($LASTEXITCODE -ne 0) { Stop-Sync 'git 받기 실패' }
                    & git -C $repo checkout -q -B $branch FETCH_HEAD
                    & git -C $repo reset -q --hard FETCH_HEAD
                } else {
                    & git -C $repo rev-parse --verify -q HEAD *> $null
                    if ($LASTEXITCODE -ne 0) { & git -C $repo checkout -q --orphan $branch }
                }
                Remove-Item $newBase -ErrorAction SilentlyContinue
                if (Test-Path $baseFile) { Copy-Item $baseFile $newBase }
                $m = Invoke-Merge $repo $newBase
                $m.Log
                if (-not $m.Ok) {
                    # 아직 읽을 수 없는 원격: 공개 키(recipients.txt)만 올리고 base 는 두지 않음
                    Remove-Item $newBase -ErrorAction SilentlyContinue
                }
                & git -C $repo add -A
                & git -C $repo diff --cached --quiet
                if ($LASTEXITCODE -eq 0) {
                    if (Test-Path $newBase) { Move-Item $newBase $baseFile -Force }
                    $done = $true
                    continue
                }
                & git -C $repo commit -q -m "sync: $env:COMPUTERNAME $((Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))"
                & git -C $repo push -q origin "HEAD:refs/heads/$branch" 2> $null
                if ($LASTEXITCODE -eq 0) {
                    if (Test-Path $newBase) { Move-Item $newBase $baseFile -Force }
                    $done = $true
                } elseif ($attempt -eq 2) {
                    Stop-Sync 'git 올리기 실패. 권한 · 네트워크 확인 후 다시 동기화'
                }
            }
        }
        default { Stop-Sync "알 수 없는 동기화 방식: $method" }
    }
    '동기화 완료'
} finally {
    $lock.Close()
}
