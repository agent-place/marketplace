# agent-keyring 의 Windows 핵심. 항목은 자격 증명 관리자 keyring/<NAME> 에 두고, Bitwarden 이 연결돼 있으면 금고와 양방향으로 동기화한다(bw.ps1). 추가 설치 없음.
# 사용:
#   . kc.ps1                                 함수만 불러옴 (save.ps1 · sync.ps1 · with-keyring.ps1 · export-env.ps1 · import.ps1 이 사용)
#   . kc.ps1; Invoke-WithKeyring JIRA { ... } 고른 항목 · 칸만(NAME[:칸+칸]) 환경 변수로 넣고 스크립트 블록을 실행한 뒤 바로 지움 (PowerShell 도구용)
#   powershell -File kc.ps1 list             이름 · 사용자 이름 · 웹사이트 · 메모를 탭으로 구분해 출력 (암호 제외)
#                                            알릴 것(업데이트 · 변경 내역)이 있으면 update.ps1 -Notice 의 출력을 덧붙인다 (KS_NOTICE=0 이면 하지 않음)
#                                            동기화 실패 알림은 Invoke-KsSyncNotice
#                                            자동 받기: Bitwarden 이나 동기화 폴더가 연결돼 있으면 목록 전에 Invoke-KsAutoPull list (동기화 폴더에 새 기기 파일이 있거나, Bitwarden 은 마지막 동기화가 하루보다 오래됐으면 동기화하고 15초까지 기다림).
#                                            거른 목록은 이 PC 에서 먼저 찾아, 있으면 기다리지 않고 뒤에서 돌리고(-NoWait),
#                                            없으면 list(하루) · miss(1시간) 주기로 동기화를 기다려 한 번 더 거른다. 결과는 "== 자동 받기 ==" 아래
#                                            메모의 만료일이 지났거나 7일 안이면 [agent-keyring 알림] 만료 줄도 덧붙인다
#   powershell -File kc.ps1 list [-Site 주소] [-Match 단어] [-Any] [-Save keyring/NAME [-SaveUser U] [-SaveSite S] [-SaveMemo M]]
#                                            거른 목록 · 한 번에 찾기. -Save: 맞는 항목이 없으면 같은 프로세스에서 save.ps1 입력창을 띄움
#   powershell -File kc.ps1 list [-Site 주소] [-Query "요청 단어"] [-Match 단어] [-Any] [-Top N]
#                                            순위 목록(macOS · 리눅스 search.js 와 같음). -Site: 호스트가 같거나 하위 · 상위 도메인인 항목만, 주소 근접도 다음 BM25 순.
#                                            -Any: 그 뒤에 "== 주소가 다른 후보 ==" 줄과 요청 단어 · -Match 로만 찾은 항목. 최대 N개(-Query · -Site 를 줄 때 기본 10)
#                                            주소가 맞는 항목(-Site 가 없으면 거른 항목)이 없으면 종료 코드 1(다른 후보는 출력함)
#   powershell -File kc.ps1 get NAME FIELD   속성 하나 출력 (FIELD: user | site | memo). 항목이 없으면 종료 코드 44
#   powershell -File kc.ps1 copy NAME[:PW|USER] [-Clear 초]
#                                            암호(기본) 또는 사용자 이름을 클립보드에 넣고 값은 출력하지 않음(Invoke-KsCopy). -Clear 초 뒤(기본 30, 0 이면 비우지 않음, 최대 600)
#                                            그 사이 다른 것을 복사하지 않았으면 비움. 클립보드 기록 · 클라우드 클립보드 제외. SSH 로 들어온 명령이면 종료 코드 1
#   powershell -File kc.ps1 edit NAME [-EditUser U] [-EditSite S] [-EditMemo M]
#                                            준 칸만 고침. 입력창 없이, 암호는 그대로(빈 문자열은 그 칸을 비움, 사용자 이름은 비울 수 없음).
#                                            바뀐 칸이 없으면 "바뀐 칸 없음", 항목이 없으면 종료 코드 44
#   powershell -File kc.ps1 rename OLD NEW   이름만 변경. 새 이름이 있으면 종료 코드 1
#   powershell -File kc.ps1 delete NAME      삭제. 항목이 없으면 종료 코드 44
#   powershell -File kc.ps1 migrate [-DryRun] 예전 접두어(aisecrets/ · env/) 항목을 keyring/ 로 옮김
#   powershell -File kc.ps1 put              표준 입력(제목 · 사용자 이름 · 웹사이트 · 메모 한 줄씩, 나머지 전부가 암호)으로 저장(시험 · 자동화용)
#                                            edit · rename · delete · migrate · put · save.ps1 · import.ps1 뒤에는 자동 동기화(Bitwarden 이나 동기화 폴더 연결 · autoSync 가 false 가 아닐 때)
#   powershell -File kc.ps1 setup            셋업 창(키링 동기화): Bitwarden 탭(서버 주소 · API 키 · 마스터 암호로 잠금 해제) · 폴더 탭(폴더 · 기기 이름 · 동기화 암호로 연결 뒤 첫 동기화).
#                                            결과 줄(연결 · 첫 동기화 · 해지)을 출력한다. 닫으면 종료 코드 1
#   powershell -File kc.ps1 lock             지금 잠근다. 잠금을 쓰지 않으면 임시 잠금(사용 차단, 값은 암호화하지 않음)을 건다(lock.ps1)
#   powershell -File kc.ps1 unlock           승인 창(Windows Hello · 키링 PIN)을 띄워 잠금이나 임시 잠금을 푼다. SSH 터미널이면 그 터미널에서 PIN 을 받는다. 받지 못하면 6
#                                            SSH 등 창을 띄울 수 없는 곳이고 폰 승인을 등록했으면 폰 승인 링크를 낸다(-Phone 과 같음)
#   powershell -File kc.ps1 unlock -Phone    폰 승인 링크를 출력하고 바로 끝난다(phone.ps1). 결과는 phone wait. 등록하지 않았으면 3, 이미 열려 있거나 잠금을 쓰지 않으면 링크 없이 0
#   powershell -File kc.ps1 phone add [-Replace] [-Page URL]  폰 승인 등록(이 PC 앞에서): 승인 창 뒤 등록 창(QR · 링크). 잠금을 쓰지 않으면 임시 잠금용.
#                                            등록 0, [나중에] · 거부 · 시간 초과 6, 이미 등록됨 3(-Replace 로 다시 등록), SSH 1, 주소 형식 오류 2
#   powershell -File kc.ps1 phone remove     폰 승인 등록 삭제(인증 없음: 보안을 낮추지 않음)
#   powershell -File kc.ps1 phone wait [초]  마지막 폰 요청(해제 · 등록)의 결과를 기다린다. 0 성공, 6 거부 · 시간 초과(표준 오류에 이유), 1 기다리는 요청 없음. 초를 주지 않으면 310초
#   powershell -File kc.ps1 lock-status      잠금 상태 줄(비밀 값 없음). 켜기 · 끄기 · 설정은 셋업 창 잠금 탭(환경 변수 KS_SETUP_TAB=lock 이면 그 탭으로 엶)
#   powershell -File kc.ps1 locale           Windows 표시 언어 이름(예: ko-KR). 창 언어 · 응답 언어 판정에 쓰는 값(AGENT_KEYRING_LANG 은 반영하지 않음)
#   powershell -File kc.ps1 lock-sweep     (내부용) 상주 프로그램이 해제 뒤 한 번 부른다
#   powershell -File kc.ps1 bw-unlock        표준 입력의 Bitwarden 마스터 암호로 금고 잠금 해제(셋업을 마친 뒤 · 시험용)
#   powershell -File kc.ps1 status           서버 · 계정 · 잠금 해제 여부 · 동기화한 항목 수 · 마지막으로 받은 시각
#   powershell -File kc.ps1 disconnect       Bitwarden 연결 해지(내부 항목 · 로컬 사본 · 기준 상태 · 설정을 지움, 자격 증명 관리자 항목과 금고는 그대로)
#   powershell -File kc.ps1 folders [폴더,폴더] 동기화할 폴더 선택 창(keyring 폴더는 기본값, 다른 폴더는 읽기 전용). 이름을 주면 창 없이 그 폴더로
#   powershell -File kc.ps1 folder-connect   표준 입력 JSON {"path", "name", "pass", "confirm"} 으로 동기화 폴더 연결(folder.ps1) 뒤 첫 동기화. 입력이 틀리면 1, JSON 이 아니면 2
#   powershell -File kc.ps1 folder-disconnect [--remove-file]  폴더 동기화 해지(폴더 키 · 병합 기준 · 설정의 폴더 경로를 지움. --remove-file 이면 폴더의 이 PC 파일도)
#   powershell -File kc.ps1 folder-status [--fresh]  폴더 · 기기 · 연결 상태와 기기 파일 목록. --fresh 는 출력 없이 새 기기 파일이 있으면 0, 없으면 1
#   powershell -File kc.ps1 uninstall        플러그인을 지우기 전 정리: 잠금을 쓰면 승인을 받아 끄고(모든 값을 암호화 전 값으로) 상주 프로그램을 끝낸다. 확인 창에서 고르면 동기화 연결 정보 · 설정도 지운다(자격 증명 관리자 항목은 그대로). 취소 · 실패하면 1, 승인을 받지 못하면 6
# 종료 코드: 0 성공, 1 실패, 2 오프라인 · 사용법 오류, 4 Bitwarden 잠금 해제 필요, 5 마스터 암호 틀림, 6 키링이 잠겨 있음(승인을 받지 못함), 44 항목 없음
# -Site · -Match 는 별칭. 이 파일을 점 소싱하면 param 변수가 부른 쪽 변수를 덮으므로(save.ps1 의 $Site 등) 겹치지 않는 이름을 쓴다
param([string]$Command, [string]$Name, [string]$Arg, [switch]$DryRun, [Alias('Site')][string]$ListSite, [Alias('Match')][string]$ListMatch,
    [Alias('Any')][switch]$ListAny, [Alias('Query')][string]$ListQuery, [Alias('Top')][int]$ListTop = 0, [Alias('Save')][string]$SaveTitle, [string]$SaveUser = '', [string]$SaveSite = '', [string]$SaveMemo = '',
    [string]$EditUser, [string]$EditSite, [string]$EditMemo, [Alias('Clear')][int]$CopyClear = 30,
    [Alias('Phone')][switch]$UnlockPhone, [Alias('Replace')][switch]$PhoneReplace, [Alias('Page')][string]$PhonePage)

# 2.0.0 이하의 KsCred(UTF-16 저장)가 같은 세션에 올라와 있어도 섞이지 않게 이름을 바꿈
# 네이티브 코드(ks.cs: 자격 증명 관리자 · HTTPS · Argon2id · Bitwarden v2 암호화).
# 처음 실행할 때 한 번 컴파일해 %LOCALAPPDATA%\agent-keyring\bin\ks-<해시>-ps<버전>.dll 로 두고, 이후에는 그 DLL 을 불러온다
# (실측, PowerShell 7: 매번 메모리에서 컴파일하면 0.5~1.1초, 저장해 둔 DLL 을 불러오면 약 0.3초). ks.cs 가 바뀌면 해시가 달라져 새로 컴파일한다.
# DLL 을 쓰거나 불러올 수 없으면(AppLocker 의 사용자 폴더 DLL 차단 등) 메모리에서 컴파일한다
function Import-KsNative {
    if ('KsCose' -as [type]) { return }
    $code = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'ks.cs'), [Text.Encoding]::UTF8)
    $major = $PSVersionTable.PSVersion.Major
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $digest = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes("$code`n$major")) } finally { $sha.Dispose() }
    $hash = -join ($digest[0..7] | ForEach-Object { $_.ToString('x2') })
    if ($major -ge 6) {
        # PowerShell 6 이상(.NET)은 형식이 여러 어셈블리로 나뉘어 있어 실제 형식의 어셈블리 위치를 참조한다
        $refs = @([Net.Http.HttpClient], [Security.Cryptography.X509Certificates.X509Certificate2], [Security.Cryptography.X509Certificates.X509Chain],
            [Net.Security.SslPolicyErrors], [Net.ServicePointManager], [Net.SecurityProtocolType], [Collections.CollectionBase],
            [Security.Cryptography.Aes], [Security.Cryptography.SHA256], [Security.Cryptography.CryptographicException],
            [Collections.Generic.List[byte]], [Runtime.InteropServices.Marshal], [Uri], [Text.Encoding], [Object], [Numerics.BigInteger]) |
            ForEach-Object { $_.Assembly.Location } | Select-Object -Unique
        # 참조를 지정하면 기본 참조 일부가 빠지므로 컬렉션 · 상호 운용 어셈블리를 이름으로 더한다
        $refs = @($refs) + @('System.Collections', 'System.Runtime.InteropServices', 'System.Security.Cryptography', 'Microsoft.Win32.Primitives', 'System.Text.Encoding.Extensions', 'System.Threading', 'System.Threading.Tasks')
    } else {
        $refs = @('System.Net.Http', 'System.Core', 'System.Numerics')
    }
    $root = $env:LOCALAPPDATA
    if (-not $root) { $root = [IO.Path]::GetTempPath() }
    $dir = Join-Path (Join-Path $root 'agent-keyring') 'bin'
    $dll = Join-Path $dir "ks-$hash-ps$major.dll"
    if (Test-Path -LiteralPath $dll) {
        try { Add-Type -Path $dll; return } catch { }
    }
    try {
        [void](New-Item -ItemType Directory -Force -Path $dir)
        $tmp = Join-Path $dir "ks-$hash-ps$major-$PID.dll"
        Add-Type -IgnoreWarnings -WarningAction SilentlyContinue -ReferencedAssemblies $refs -TypeDefinition $code -OutputAssembly $tmp -OutputType Library -ErrorAction Stop
        Move-Item -LiteralPath $tmp -Destination $dll -Force
        Add-Type -Path $dll
        return
    } catch { }
    Add-Type -IgnoreWarnings -WarningAction SilentlyContinue -ReferencedAssemblies $refs -TypeDefinition $code
}
Import-KsNative

$script:KsPrefix = 'keyring/'

# ── 창 문구 언어(..\i18n\windows.json) ──────────────────────
# 창에 보이는 글만 바꾼다. 표준 출력 줄과 오류 메시지 원문은 한글 그대로 둔다(SKILL.md · 시험이 그 문구로 판단).
# bw.ps1 이 불러올 때 칸 이름 표를 만들므로 bw.ps1 보다 먼저 정의한다

# Windows 표시 언어 이름(예: ko-KR). 사용자 기본 UI 언어(GetUserDefaultUILanguage, 설정 > 시간 및 언어 > Windows 표시 언어)를 쓴다.
#   CurrentUICulture(Get-UICulture) 는 프로세스마다 다를 수 있어 쓰지 않는다(실측: 한국어 Windows 의 powershell.exe 5.1 에서 en-US).
#   네이티브 함수를 부를 수 없을 때만 CurrentUICulture
function Get-KsOsUiCulture {
    $n = ''
    if ('KsWin' -as [type]) { try { $n = [KsWin]::UiLanguage() } catch { $n = '' } }
    if ($n) { return $n }
    return [Globalization.CultureInfo]::CurrentUICulture.Name
}

# 창 언어(ko | en). AGENT_KEYRING_LANG 이 ko · en 이면(대소문자 무시) 그 값, 아니면 Windows 표시 언어 이름으로 판정한다.
#   ko 로 시작하거나 비었거나(불변 문화) C · POSIX · C.* 이면 ko(지금 동작, 시험 환경), 그 밖에는 en. 시험은 문화 이름 · 환경 변수 값을 직접 준다
function Get-KsUiLang([string]$Culture = (Get-KsOsUiCulture), [string]$Override = $env:AGENT_KEYRING_LANG) {
    $o = "$Override".Trim().ToLowerInvariant()
    if ($o -eq 'ko' -or $o -eq 'en') { return $o }
    $c = "$Culture".Trim()
    if (-not $c -or $c -match '^ko([-_.@]|$)' -or $c -match '^(C|POSIX)$' -or $c -match '^C\.') { return 'ko' }
    return 'en'
}

# 번역 목록(UTF-8). strings: 원문 -> 영문(정확히 같을 때), patterns: [정규식, 바꿀 글]. 처음 영문이 필요할 때 한 번 읽는다.
#   파일이 없거나 형식이 틀리면 빈 목록(창은 한글로 보인다)
$script:KsTextCatalog = $null
function Read-KsTextCatalog {
    $strings = New-Object 'Collections.Generic.Dictionary[string,string]' ([StringComparer]::Ordinal)
    $patterns = New-Object Collections.Generic.List[object]
    try {
        $f = [IO.Path]::Combine($PSScriptRoot, '..', 'i18n', 'windows.json')
        $o = [IO.File]::ReadAllText($f, [Text.Encoding]::UTF8) | ConvertFrom-Json
        # ConvertFrom-Json 은 PSCustomObject 를 돌려주므로 속성을 사전으로 옮긴다(PowerShell 5.1 에는 -AsHashtable 이 없음)
        if ($o.strings) { foreach ($p in $o.strings.PSObject.Properties) { $strings[[string]$p.Name] = [string]$p.Value } }
        foreach ($p in @($o.patterns)) {
            if ($null -eq $p -or @($p).Count -lt 2) { continue }
            $patterns.Add(@((New-Object Text.RegularExpressions.Regex ([string]@($p)[0])), [string]@($p)[1]))
        }
    } catch { }
    return @{ Strings = $strings; Patterns = $patterns }
}

# 창 문구. 한글 원문을 받아 ko 면 그대로, en 이면 strings 에서 찾고 없으면 처음 맞는 patterns 로 바꾸며, 그래도 없으면 원문.
#   그 뒤 {0} {1} … 을 뒤의 인자로 바꾼다. 원문은 리터럴 한 개(작은따옴표)로 적는다(.claude/tests/i18n/coverage.js 가 목록과 맞춰 봄).
#   다른 코드에서 온 문장(창에 보이는 오류 · 상태 줄)은 그대로 넣는다(patterns 로 번역)
function Get-KsText([string]$Text) {
    $out = $Text
    if ((Get-KsUiLang) -eq 'en') {
        if ($null -eq $script:KsTextCatalog) { $script:KsTextCatalog = Read-KsTextCatalog }
        $cat = $script:KsTextCatalog
        if ($cat.Strings.ContainsKey($Text)) {
            $out = $cat.Strings[$Text]
        } else {
            foreach ($p in $cat.Patterns) {
                if ($p[0].IsMatch($Text)) { $out = $p[0].Replace($Text, $p[1], 1); break }
            }
        }
    }
    for ($i = 0; $i -lt $args.Count; $i++) { $out = $out.Replace('{' + $i + '}', [string]$args[$i]) }
    return $out
}

# 작업 저장소(자격 증명 관리자)와 Bitwarden 동기화 함수
. (Join-Path $PSScriptRoot 'bw.ps1')
# 폴더 동기화(.keyring 파일)와 동기화 순서(Invoke-KsSync)
. (Join-Path $PSScriptRoot 'folder.ps1')
# 잠금(값 암호화 · 승인 · 상주 프로그램 연결)과 임시 잠금
. (Join-Path $PSScriptRoot 'lock.ps1')
# 폰 승인(폰 패스키 지문으로 잠금 · 임시 잠금 풀기)
. (Join-Path $PSScriptRoot 'phone.ps1')

# 설정 폴더(%APPDATA%\agent-keyring, 시험용 KS_CONF_DIR)
function Get-KsConfDir {
    $dir = Get-KsBwConfDir
    [void](New-Item -ItemType Directory -Force -Path $dir)
    return $dir
}

# ── 항목(자격 증명 관리자, bw.ps1 의 작업 저장소 함수 위) ─────

# 사용자 항목 목록(KS_ 제외). Name · Target · User · Site · Memo · Modified
function Get-KsList([switch]$Legacy) {
    $all = @(Get-KsLocalRows | Where-Object { $_ -and (Test-KsName $_.Name) -and -not (Test-KsInternal $_.Name) } | Sort-Object Name)
    # -Legacy 면 아직 예전 접두어로만 있는 항목만(옮길 대상)
    if ($Legacy) { return @($all | Where-Object { -not $_.Target.StartsWith($script:KsPrefix) }) }
    return $all
}

# 항목 하나. keyring/ 에 없으면 예전 접두어에서 찾는다. 없으면 $null. Target 에 실제 대상 이름이 들어감
function Get-KsItem([string]$Name, [switch]$WithPassword) { return Read-KsLocal $Name -WithPassword:$WithPassword }

# 모든 접두어의 같은 이름을 지운다. 하나라도 지웠으면 $true
function Remove-KsItem([string]$Name) { return Remove-KsLocal $Name }

# 저장. 같은 이름이 있으면 덮어씀 (Windows 는 대상 이름이 같으면 항목이 하나라 사용자 이름을 바꿔도 하나만 남음)
function Save-KsItem([string]$Name, [string]$User, [string]$Password, [string]$Site, [string]$Memo) {
    if (-not (Test-KsName $Name) -or (Test-KsInternal $Name)) { throw "이름 규칙에 맞지 않음: $Name" }
    if (-not $User -or -not $Password) { throw '사용자 이름 · 암호가 비어 있음' }
    if ($Memo.Length -gt 256) { throw "메모가 256자를 넘음 ($($Memo.Length)자)" }
    if ([Text.Encoding]::UTF8.GetByteCount($Site) -gt 256) { throw '웹사이트가 256바이트를 넘음' }
    Write-KsLocal $Name $User $Password $Site $Memo
}

# 이름만 변경. 새 항목 저장을 확인한 뒤에만 기존 항목을 지움
function Rename-KsItem([string]$Old, [string]$New) {
    if (-not (Test-KsName $New) -or (Test-KsInternal $New)) { throw "이름 규칙에 맞지 않음: $New" }
    if (Get-KsItem $New) { throw "이미 있음: $New" }
    $item = $null
    if (-not (Test-KsInternal $Old)) { $item = Get-KsItem $Old -WithPassword }
    if (-not $item) { throw "없음: $Old" }
    try {
        Write-KsLocal $New $item.User $item.Password $item.Site $item.Memo
    } finally {
        $item.Password = $null
    }
    if (-not (Get-KsItem $New)) { throw '새 이름 저장 실패, 기존 항목 유지' }
    [void](Remove-KsItem $Old)
}

# 사용자 이름 · 웹사이트 · 메모 중 준 칸만 고침($Set 의 키: User · Site · Memo). 입력창 없이, 암호는 읽어 같은 값으로 다시 씀(macOS edit.sh 와 같음)
# 예전 접두어 항목이면 keyring/ 로 옮김. 다시 읽어 확인한 뒤 결과(Changed · Moved · User · Site · Memo · PwLength)를 돌려줌
function Edit-KsItem([string]$Name, [hashtable]$Set) {
    $item = $null
    if (-not (Test-KsInternal $Name)) { $item = Get-KsItem $Name -WithPassword }
    if (-not $item) { throw (New-KsBwError "없음: keyring/$Name" 44) }
    $back = $null
    try {
        $old = @{ User = [string]$item.User; Site = [string]$item.Site; Memo = [string]$item.Memo }
        $new = @{}
        foreach ($k in 'User', 'Site', 'Memo') { $new[$k] = if ($Set.ContainsKey($k)) { [string]$Set[$k] } else { $old[$k] } }
        if (-not $new.User) { throw '사용자 이름은 비울 수 없음' }
        if ("$($new.User)$($new.Site)$($new.Memo)" -match '[\r\n]') { throw '사용자 이름 · 웹사이트 · 메모에는 줄바꿈을 넣을 수 없음' }
        if ($new.Memo.Length -gt 256) { throw "메모가 256자를 넘어 고치지 않음 ($($new.Memo.Length)자)" }
        if ([Text.Encoding]::UTF8.GetByteCount($new.Site) -gt 256) { throw '웹사이트가 256바이트를 넘어 고치지 않음' }
        $labels = [ordered]@{ User = '사용자 이름'; Site = '웹사이트'; Memo = '메모' }
        $changed = @($labels.Keys | Where-Object { $new[$_] -cne $old[$_] } | ForEach-Object { $labels[$_] })
        $moved = $item.Target -ne ($script:KsPrefix + $Name)
        $pwLength = ([string]$item.Password).Length
        if ($changed.Count -or $moved) {
            Write-KsLocal $Name $new.User $item.Password $new.Site $new.Memo
            $back = Get-KsItem $Name -WithPassword
            if (-not $back -or $back.Target -ne ($script:KsPrefix + $Name) -or [string]$back.Password -cne [string]$item.Password -or
                [string]$back.User -cne $new.User -or [string]$back.Site -cne $new.Site -or [string]$back.Memo -cne $new.Memo) {
                throw '고치지 못함 (다시 읽은 값이 다름)'
            }
        }
        return [pscustomobject]@{ Changed = $changed; Moved = $moved; From = $item.Target; User = $new.User; Site = $new.Site; Memo = $new.Memo; PwLength = $pwLength }
    } finally {
        $item.Password = $null
        if ($back) { $back.Password = $null }
    }
}

# 예전 접두어(aisecrets/ · env/) 항목을 keyring/ 로 옮김. 새 항목 저장을 확인한 뒤에만 예전 항목을 지움. 마지막 값은 성공 여부
function Move-KsLegacy([switch]$DryRun) {
    $failed = $false
    $list = @(Get-KsList -Legacy)
    if (-not $list.Count) { '옮길 예전 접두어 항목 없음'; return $true }
    foreach ($entry in $list) {
        $old = $entry.Target
        $new = $script:KsPrefix + $entry.Name
        if ($DryRun) { "옮길 대상: $old -> $new (사용자 이름 $($entry.User))"; continue }
        # 잠겨 있으면 여기서 승인을 받는다(받지 못하면 멈춤)
        $item = Read-KsLocal $entry.Name -WithPassword
        if (-not $item) { "건너뜀: $old (읽지 못함)"; $failed = $true; continue }
        $saved = $null
        try {
            # 저장을 확인하면 Write-KsRaw 가 예전 접두어 항목을 지운다
            Write-KsLocal $entry.Name $item.User $item.Password $item.Site $item.Memo
            $saved = Read-KsLocal $entry.Name -WithPassword
            if ($saved -and $saved.Target -ceq $new -and $saved.Password -ceq $item.Password -and $saved.User -ceq $item.User) {
                "옮김: $old -> $new"
            } else {
                "실패: $new 저장을 확인하지 못해 $old 유지"
                $failed = $true
            }
        } finally {
            $item.Password = $null
            if ($saved) { $saved.Password = $null }
        }
    }
    return -not $failed
}

# Bitwarden 이나 동기화 폴더가 연결돼 있고 자동 동기화를 끄지 않았는지(config.json 의 bitwarden.server · folder.path · autoSync)
function Test-KsSyncOn {
    $c = Read-KsBwConfigFile
    return ([bool]($c.bitwarden -and $c.bitwarden.server) -or [bool]($c.folder -and $c.folder.path)) -and $c.autoSync -ne $false
}

# 저장 · 이름 변경 · 삭제 · 옮기기 뒤 자동 동기화. save.ps1 · kc.ps1(rename · delete · migrate · put) · import.ps1 이 부른다
#   "== 자동 동기화 ==" 아래에 sync.ps1 의 결과를 그대로 낸다(결과는 last-sync.log 에도 남음). 같은 프로세스에서 실행해 PowerShell 을 새로 띄우지 않는다.
#   동기화가 실패해도 부른 스크립트의 종료 코드는 바꾸지 않는다
function Invoke-KsAutoSync {
    if (-not (Test-KsSyncOn)) { return }
    '== 자동 동기화 =='
    # 잠겨 있으면 승인 창 없이 건너뛴다
    $before = $env:KS_NO_PROMPT
    $env:KS_NO_PROMPT = '1'
    try { & (Join-Path $PSScriptRoot 'sync.ps1') 2>&1 | ForEach-Object { "$_" } } finally { $env:KS_NO_PROMPT = $before }
    $global:LASTEXITCODE = 0
}

# 표준 입력 전체를 UTF-8 로 읽는다. [Console]::In 은 Windows PowerShell 5.1 에서 콘솔 코드 페이지(한국어 Windows 는 CP949)로 풀어 한글이 깨진다
function Read-KsStdin {
    $r = New-Object IO.StreamReader([Console]::OpenStandardInput(), (New-Object Text.UTF8Encoding($false)))
    try { return $r.ReadToEnd() } finally { $r.Dispose() }
}

# 2.2.0 부터 셸 시작 때 항목을 환경 변수로 올리지 않는다. 비밀 값이 필요한 명령 하나에만, 필요한 항목 · 칸만 읽어 넣는다
# 지정 형식: NAME[:칸+칸] 을 쉼표 · 공백으로 이어 씀. 칸은 USER · PW · URL · MEMO
#   JIRA          → JIRA_USER · JIRA_PW · JIRA_URL (기본. 메모는 명령에 필요 없어 넣지 않음)
#   GITHUB:PW     → GITHUB_PW 만 (토큰만 쓰는 경우)
#   DB:USER+PW    → DB_USER · DB_PW
# PW 를 고르지 않으면 암호는 저장소에서 읽지도 않는다
$script:KsEnvFields = @('USER', 'PW', 'URL', 'MEMO')
$script:KsEnvDefault = @('USER', 'PW', 'URL')

# 지정 목록을 @{ Name; Fields } 로 풂. 이름 규칙에 맞지 않거나 내부용(KS_) · 모르는 칸이면 throw
function Resolve-KsNames([string[]]$Names) {
    $specs = @($Names | ForEach-Object { "$_" -split '[,\s]+' } | Where-Object { $_ })
    if (-not $specs.Count) { throw (New-KsBwError '항목 이름이 필요함 (예: JIRA, GITHUB:PW, JIRA,DB:USER+PW)' 44) }
    $byName = [ordered]@{}
    foreach ($spec in $specs) {
        $parts = $spec.Split(':', 2)
        $n = $parts[0]
        if (-not (Test-KsName $n) -or (Test-KsInternal $n)) { throw (New-KsBwError "쓸 수 없는 이름: $n" 44) }
        $fields = if ($parts.Count -gt 1) { @($parts[1].ToUpperInvariant().Split('+') | Where-Object { $_ }) } else { $script:KsEnvDefault }
        if (-not $fields.Count) { throw (New-KsBwError "칸이 비어 있음: $spec" 44) }
        foreach ($f in $fields) { if ($script:KsEnvFields -notcontains $f) { throw (New-KsBwError "모르는 칸: $f (USER · PW · URL · MEMO)" 44) } }
        if (-not $byName.Contains($n)) { $byName[$n] = New-Object Collections.Generic.List[string] }
        foreach ($f in $fields) { if (-not $byName[$n].Contains($f)) { $byName[$n].Add($f) } }
    }
    return @($byName.Keys | ForEach-Object { [pscustomobject]@{ Name = $_; Fields = @($byName[$_]) } })
}

# 고른 항목 · 칸의 환경 변수 이름 → 값. 없는 항목이 하나라도 있으면 throw. 비어 있는 웹사이트 · 메모는 넣지 않음
function Get-KsEnvPairs([string[]]$Names) {
    $pairs = [ordered]@{}
    foreach ($spec in (Resolve-KsNames $Names)) {
        $n = $spec.Name
        $item = Get-KsItem $n -WithPassword:($spec.Fields -contains 'PW')
        if (-not $item -and $env:KS_NOTICE -ne '0') {
            # 없으면 자동 받기(다른 PC 가 막 올렸을 수 있음) 뒤 한 번 더 찾음. 받기 결과는 표준 오류로(export-env 의 출력은 eval 용)
            $pulled = 0
            try { $pulled = Invoke-KsAutoPull 'miss' -ToError } catch { }
            if ($pulled -eq 3) { $item = Get-KsItem $n -WithPassword:($spec.Fields -contains 'PW') }
        }
        if (-not $item) { throw (New-KsBwError "없음: keyring/$n" 44) }
        foreach ($f in $spec.Fields) {
            $v = switch ($f) { 'USER' { $item.User } 'PW' { $item.Password } 'URL' { $item.Site } 'MEMO' { $item.Memo } }
            if ($f -eq 'PW' -or $f -eq 'USER' -or $v) { $pairs["${n}_$f"] = $v }
        }
        $item.Password = $null
    }
    return $pairs
}

# 고른 항목만 이 프로세스의 환경 변수로 넣고 스크립트 블록을 실행한 뒤, 끝나면(오류여도) 원래 값으로 되돌림
# 하위 프로세스(curl · git 등)는 실행 중에만 값을 물려받는다. 스크립트 블록의 출력은 그대로 나간다
function Invoke-WithKeyring([string[]]$Names, [scriptblock]$ScriptBlock) {
    if (-not $ScriptBlock) { throw '실행할 스크립트 블록이 필요함: Invoke-WithKeyring JIRA { ... }' }
    $pairs = Get-KsEnvPairs $Names
    $saved = @{}
    try {
        foreach ($k in @($pairs.Keys)) {
            $saved[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
            [Environment]::SetEnvironmentVariable($k, $pairs[$k], 'Process')
        }
        $pairs = $null
        & $ScriptBlock
    } finally {
        foreach ($k in @($saved.Keys)) { [Environment]::SetEnvironmentVariable($k, $saved[$k], 'Process') }
    }
}

# 클립보드 순번(GetClipboardSequenceNumber). 클립보드 내용이 바뀔 때마다 커진다
$script:KsClipSeq = '[DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();'

# 항목의 암호(PW, 기본) 또는 사용자 이름(USER)을 클립보드에 넣고, $Clear 초 뒤(0 이면 비우지 않음) 그 사이 다른 것을 복사하지 않았으면 비운다. 값은 출력하지 않는다
#   클립보드 기록(Win+V) · 클라우드 클립보드 · 클립보드 감시 앱 제외 표시를 붙인다
#   (ExcludeClipboardContentFromMonitorProcessing, CanIncludeInClipboardHistory=0, CanUploadToCloudClipboard=0)
#   비우기는 숨은 PowerShell 이 클립보드 순번을 비교해 한다. SSH 로 들어온 명령이면 복사하지 않는다(클립보드가 이 PC 의 것)
#   반환: 종료 코드 0 복사함, 1 실패 · SSH, 2 사용법 오류, 44 없는 항목 · 쓸 수 없는 이름 · 모르는 칸
function Invoke-KsCopy([string]$Spec, [int]$Clear = 30) {
    if (-not $Spec) { [Console]::Error.WriteLine('사용: kc.ps1 copy NAME[:PW|USER] [-Clear 초]'); return 2 }
    if ($Clear -lt 0 -or $Clear -gt 600) { [Console]::Error.WriteLine("-Clear 는 0~600 초: $Clear"); return 2 }
    $parts = $Spec.Split(':', 2)
    $n = $parts[0]
    $field = if ($parts.Count -gt 1) { $parts[1].ToUpperInvariant() } else { 'PW' }
    if (-not (Test-KsName $n) -or (Test-KsInternal $n)) { [Console]::Error.WriteLine("쓸 수 없는 이름: $n"); return 44 }
    if (@('PW', 'USER') -notcontains $field) { [Console]::Error.WriteLine("모르는 칸: $field (PW · USER)"); return 44 }
    if ($env:SSH_CONNECTION -or $env:SSH_TTY) {
        [Console]::Error.WriteLine('SSH 접속에서는 복사하지 않습니다. 클립보드는 이 PC 의 것이라 원격에서 붙여 넣을 수 없습니다')
        return 1
    }
    if ([Threading.Thread]::CurrentThread.GetApartmentState() -ne 'STA') {
        [Console]::Error.WriteLine('클립보드에 넣지 못함: PowerShell 을 STA 로 실행하십시오(powershell.exe 기본값)')
        return 1
    }
    $item = Get-KsItem $n -WithPassword:($field -eq 'PW')
    if (-not $item -and $env:KS_NOTICE -ne '0') {
        $pulled = 0
        try { $pulled = Invoke-KsAutoPull 'miss' -ToError } catch { }
        if ($pulled -eq 3) { $item = Get-KsItem $n -WithPassword:($field -eq 'PW') }
    }
    if (-not $item) { [Console]::Error.WriteLine("없음: keyring/$n"); return 44 }
    $value = if ($field -eq 'PW') { [string]$item.Password } else { [string]$item.User }
    $item.Password = $null
    try {
        Add-Type -AssemblyName System.Windows.Forms
        if (-not ('KsClip.Native' -as [type])) { Add-Type -Namespace KsClip -Name Native -MemberDefinition $script:KsClipSeq }
        $data = New-Object System.Windows.Forms.DataObject
        $data.SetData([System.Windows.Forms.DataFormats]::UnicodeText, $value)
        foreach ($f in 'ExcludeClipboardContentFromMonitorProcessing', 'CanIncludeInClipboardHistory', 'CanUploadToCloudClipboard') {
            $data.SetData($f, (New-Object IO.MemoryStream (, [byte[]](0, 0, 0, 0))))
        }
        # copy=$true: 이 프로세스가 끝나도 남게. 다른 앱이 클립보드를 잡고 있으면 0.1초 간격으로 5번 다시 시도
        [System.Windows.Forms.Clipboard]::SetDataObject($data, $true, 5, 100)
        $seq = [KsClip.Native]::GetClipboardSequenceNumber()
    } catch {
        [Console]::Error.WriteLine("클립보드에 넣지 못함: $($_.Exception.Message)")
        return 1
    } finally {
        $value = $null
        $data = $null
    }
    $label = if ($field -eq 'PW') { '암호를' } else { '사용자 이름을' }
    if (-not $Clear) {
        "keyring/$n 의 $label 클립보드에 복사했습니다. 자동으로 지우지 않습니다."
        return 0
    }
    # 이 명령이 끝나도 남는 숨은 PowerShell 로 비운다(순번이 그대로일 때만). 값은 넘기지 않는다
    $cmd = "Start-Sleep -Seconds $Clear; Add-Type -Namespace KsClip -Name Native -MemberDefinition '$($script:KsClipSeq)'; " +
        "if ([KsClip.Native]::GetClipboardSequenceNumber() -eq $seq) { Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::Clear() }"
    $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd))
    $exe = (Get-Process -Id $PID).Path
    Start-Process $exe -WindowStyle Hidden -ArgumentList '-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $enc | Out-Null
    "keyring/$n 의 $label 클립보드에 복사했습니다. ${Clear}초 뒤 지웁니다."
    return 0
}

# 자동 받기를 지금 시작할지(Invoke-KsAutoPull 의 판정). macOS sync.sh --pull 과 같은 규칙
#   Bitwarden 이나 동기화 폴더가 연결돼 있고 자동 동기화가 켜져 있고, 진행 중인 동기화가 없을 때
#   동기화 폴더에 다른 기기 파일이 새로 들어왔으면(Test-KsFolderFresh, 로컬 파일 확인만) 주기와 관계없이 받는다.
#   새 파일이 없으면 Bitwarden 이 연결된 PC 만 마지막 동기화(또는 받기 시작)가 list 는 KS_PULL_EVERY 분(기본 1440, 하루), miss 는 KS_PULL_MISS 분(기본 60)보다 오래됐을 때 받는다.
#   폴더만 연결된 PC 는 주기 받기를 하지 않는다(받을 것이 폴더 파일뿐이고, 폴더가 없을 때 받기를 시작하지 않기 위함)
function Test-KsPullDue([string]$Mode = 'list') {
    if (-not (Test-KsSyncOn)) { return $false }
    $confDir = Get-KsConfDir
    $lock = Join-Path $confDir 'sync.lock'
    if (Test-Path -LiteralPath $lock) {
        # 진행 중인 동기화가 잠금 파일을 열어 두고 있으면 열리지 않음
        try { ([IO.File]::Open($lock, 'Open', 'ReadWrite', 'None')).Close() } catch { return $false }
    }
    $fresh = $false
    try { $fresh = [bool](Test-KsFolderFresh) } catch { $fresh = $false }
    if ($fresh) { return -not (Test-KsBlocked) }
    $c = Read-KsBwConfigFile
    if (-not ($c.bitwarden -and $c.bitwarden.server)) { return $false }
    $every = 60 * $(if ($Mode -eq 'miss') { if ($env:KS_PULL_MISS) { [int]$env:KS_PULL_MISS } else { 60 } } else { if ($env:KS_PULL_EVERY) { [int]$env:KS_PULL_EVERY } else { 1440 } })
    $limit = (Get-Date).AddSeconds(-$every)
    foreach ($f in @((Join-Path $confDir 'last-sync.log'), (Join-Path $confDir 'last-sync.started'))) {
        if ((Test-Path -LiteralPath $f) -and (Get-Item -LiteralPath $f).LastWriteTime -gt $limit) { return $false }
    }
    # 잠겨 있으면 받지 않는다(승인 창을 띄우지 않고, 시작 기록도 남기지 않아 해제한 뒤 받음)
    return -not (Test-KsBlocked)
}

# 자동 받기. list 는 목록 전, miss 는 찾는 항목이 없을 때(거른 목록이 빔 · with-keyring 의 없는 항목) 부른다
#   Test-KsPullDue 가 참이면 sync.ps1 을 숨은 창으로 띄우고 KS_PULL_WAIT 초(기본 15)까지 기다린다. "== 자동 받기 ==" 아래에 결과를 낸다(-ToError 면 표준 오류로)
#   숨은 창은 부른 쪽의 출력 파이프를 물려받지 않게(Start-Process 리디렉션 없이) 띄우고, 결과는 그 창이 파일에 쓴다
#   -NoWait: 기다리지 않고 뒤에서 받는다(거른 목록에 찾는 항목이 이미 있을 때. 결과는 다음 목록 때 알림)
#   반환: 0 받지 않음(출력 없음) · 3 끝남 · 4 시간 안에 끝나지 않아 뒤에서 계속
function Invoke-KsAutoPull([string]$Mode = 'list', [switch]$ToError, [switch]$NoWait) {
    if (-not (Test-KsPullDue $Mode)) { return 0 }
    $confDir = Get-KsConfDir
    $started = Join-Path $confDir 'last-sync.started'
    [IO.File]::WriteAllText($started, '')
    $out = Join-Path $confDir 'pull.out'
    $done = "$out.done"
    Remove-Item -LiteralPath $out, $done -Force -ErrorAction SilentlyContinue
    $q = { param($s) "'" + ($s -replace "'", "''") + "'" }
    $sync = Join-Path $PSScriptRoot 'sync.ps1'
    # 지금 실행 중인 PowerShell(Windows PowerShell 5.1 · PowerShell 7)로 받기를 띄운다
    $exe = (Get-Process -Id $PID).Path
    $cmd = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; " +
        "`$o = @(& $(& $q $exe) -NoProfile -ExecutionPolicy Bypass -File $(& $q $sync) 2>&1 | ForEach-Object { `"`$_`" }); " +
        "`$code = `$LASTEXITCODE; " +
        "[IO.File]::WriteAllLines($(& $q $out), [string[]]`$o, (New-Object Text.UTF8Encoding(`$false))); " +
        "[IO.File]::WriteAllText($(& $q $done), [string]`$code)"
    $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd))
    $before = $env:KS_NO_PROMPT
    $env:KS_NO_PROMPT = '1'
    try { Start-Process $exe -WindowStyle Hidden -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $enc | Out-Null } finally { $env:KS_NO_PROMPT = $before }
    $wait = if ($NoWait) { 0 } elseif ($env:KS_PULL_WAIT) { [int]$env:KS_PULL_WAIT } else { 15 }
    $deadline = (Get-Date).AddSeconds($wait)
    while (-not (Test-Path -LiteralPath $done) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
    $lines = New-Object Collections.Generic.List[string]
    $lines.Add('== 자동 받기 ==')
    $code = 4
    if (Test-Path -LiteralPath $done) {
        if (Test-Path -LiteralPath $out) { foreach ($l in [IO.File]::ReadAllLines($out, [Text.Encoding]::UTF8)) { $lines.Add($l) } }
        Remove-Item -LiteralPath $out, $done -Force -ErrorAction SilentlyContinue
        $code = 3
    } elseif ($NoWait) {
        $lines.Add('뒤에서 받고 있습니다 (결과는 다음 목록 때 알립니다).')
    } else {
        $lines.Add("${wait}초 안에 끝나지 않아 뒤에서 계속합니다 (결과는 다음 목록 때 알립니다).")
    }
    $w = if ($ToError) { [Console]::Error } else { [Console]::Out }
    foreach ($l in $lines) { $w.WriteLine($l) }
    $w.Flush()
    return $code
}

# 입력창의 암호 칸 값을 살펴 빈 칸에 넣을 제안값과 알릴 점을 돌려준다. 값 자체는 돌려주지 않는다
# 웹사이트 · 메모(· 사용자 이름)는 비어 있을 때만 채운다. macOS prompt.js 의 inspectSecret 과 같은 규칙.
# 종류 · 인증 방식 · 메모 제안값 · 안내 · 경고는 창 언어로 적는다(Get-KsText)
$script:KsTokenKinds = @(
    @{ Re = '^github_pat_'; Kind = (Get-KsText 'GitHub fine-grained 토큰'); Site = 'https://github.com'; Auth = 'Bearer' },
    @{ Re = '^gh[pousr]_'; Kind = (Get-KsText 'GitHub 토큰'); Site = 'https://github.com'; Auth = 'Bearer' },
    @{ Re = '^glpat-'; Kind = (Get-KsText 'GitLab 액세스 토큰'); Site = 'https://gitlab.com'; Auth = 'Bearer' },
    @{ Re = '^xox[abp]-'; Kind = (Get-KsText 'Slack 토큰'); Site = 'https://slack.com'; Auth = 'Bearer' },
    @{ Re = '^sk-ant-'; Kind = (Get-KsText 'Anthropic API 키'); Site = 'https://api.anthropic.com'; Auth = (Get-KsText 'x-api-key 헤더') },
    @{ Re = '^sk-proj-'; Kind = (Get-KsText 'OpenAI API 키'); Site = 'https://api.openai.com'; Auth = 'Bearer' },
    @{ Re = '^ATATT'; Kind = (Get-KsText 'Atlassian API 토큰'); Site = ''; Auth = (Get-KsText 'Basic, 사용자 이름은 Atlassian 이메일') },
    @{ Re = '^npm_'; Kind = (Get-KsText 'npm 액세스 토큰'); Site = 'https://registry.npmjs.org'; Auth = 'Bearer' },
    @{ Re = '^pypi-'; Kind = (Get-KsText 'PyPI API 토큰'); Site = 'https://upload.pypi.org'; Auth = (Get-KsText '사용자 이름 __token__'); User = '__token__' },
    @{ Re = '^eyJ[\w-]*\.[\w-]*\.[\w-]*$'; Kind = (Get-KsText 'JWT 토큰'); Site = ''; Auth = 'Bearer' }
)
function Get-KsSecretHint([string]$Password, [string]$User, [string]$Site, [string]$Memo) {
    $r = [pscustomobject]@{ User = $User; Site = $Site; Memo = $Memo; Notes = @(); Warnings = @() }
    if (-not $Password) { return $r }
    $k = $script:KsTokenKinds | Where-Object { $Password -cmatch $_.Re } | Select-Object -First 1
    if ($k) {
        $filled = @()
        if (-not $Site -and $k.Site) { $r.Site = $k.Site; $filled += (Get-KsText '웹사이트') }
        if (-not $Memo) { $r.Memo = Get-KsText '{0}. 인증: {1}' $k.Kind $k.Auth; $filled += (Get-KsText '메모') }
        if (-not $User -and $k.User) { $r.User = $k.User; $filled += (Get-KsText '사용자 이름') }
        if ($filled) { $r.Notes += Get-KsText '토큰 종류: {0}. {1} 칸을 채웠음' $k.Kind ($filled -join (Get-KsText ' · ')) }
        else { $r.Notes += Get-KsText '토큰 종류: {0}' $k.Kind }
    }
    if ($Password -match '^https?://') { $r.Warnings += Get-KsText '암호 칸에 URL 이 들어 있음' }
    if ($Password -match '^[^@\s]+@[^@\s]+\.[^@\s]+$') { $r.Warnings += Get-KsText '암호 칸에 이메일 주소가 들어 있음' }
    if ($Password -cne $Password.Trim()) { $r.Warnings += Get-KsText '암호 앞뒤에 공백이 있음' }
    if ($User -and $Password -ceq $User) { $r.Warnings += Get-KsText '암호가 사용자 이름과 같음' }
    if ($Password -cmatch '^(AKIA|ASIA)[A-Z0-9]{16}$') { $r.Warnings += Get-KsText 'AWS 액세스 키 ID 로 보임. 키 ID 는 사용자 이름 칸, 비밀 액세스 키는 암호 칸에 넣음' }
    if ($Password -cmatch '-----BEGIN [A-Z0-9 ]+-----') { $r.Warnings += Get-KsText '키 · 인증서로 보임. 줄바꿈이 사라졌을 수 있으므로 base64 한 줄로 바꿔 저장' }
    return $r
}

# 메모의 "만료: YYYY-MM-DD"(영문 메모는 "Expires: YYYY-MM-DD") 가 지났거나 7일 안에 오는 항목. 목록 끝에 [agent-keyring 알림] 줄로 붙인다
# macOS kc.js 의 expiryNotes 와 같은 규칙. $Today 는 시험용
function Get-KsExpiryNotes($Items, [datetime]$Today = (Get-Date).Date) {
    foreach ($it in @($Items | Sort-Object Name)) {
        if ("$($it.Memo)" -notmatch '(?:만료|expires?)\s*[:：]?\s*(\d{4})-(\d{2})-(\d{2})') { continue }
        try { $d = New-Object DateTime ([int]$Matches[1]), ([int]$Matches[2]), ([int]$Matches[3]) } catch { continue }  # 없는 날짜(2월 30일 등)는 건너뜀
        $left = [int][Math]::Round(($d - $Today).TotalDays)
        $ymd = $d.ToString('yyyy-MM-dd')
        if ($left -lt 0) { "[agent-keyring 알림] 만료 지남: $($it.Name) ($ymd). 새 값으로 저장하거나 지우기를 권함" }
        elseif ($left -le 7) { "[agent-keyring 알림] 만료 임박: $($it.Name) ($ymd, ${left}일 남음)" }
    }
}

# 웹사이트 값(URL · 호스트 · jdbc:mysql://host:port/db 등)에서 호스트만 소문자로 꺼낸다. macOS kc.js 의 siteHost 와 같은 규칙
function Get-KsSiteHost([string]$Site) {
    $s = "$Site".Trim().ToLowerInvariant()
    $i = $s.IndexOf('://')
    if ($i -ge 0) { $s = $s.Substring($i + 3) }
    $s = ($s -split '[/?#]', 2)[0]
    $s = $s.Substring($s.LastIndexOf('@') + 1)
    return ($s -replace ':\d*$', '' -replace '^\[|\]$', '' -replace '\.$', '')
}

# 목록 검색. macOS · 리눅스 search.js 와 같은 규칙
#   토큰: 영문 · 숫자는 단어, 그 밖의 글자(한글 등)는 두 글자씩. 영문 3자 이상 질의 단어는 그 단어로 시작하는 단어에도 맞음(jenk -> jenkins)
#   칸 가중치: 이름 3, 웹사이트 호스트 2, 웹사이트 전체 1, 사용자 이름 1, 메모 1. BM25 k1 1.2, b 0.75
#   -Site: 호스트가 같거나 하위 · 상위 도메인인 항목만 주소가 맞는 묶음에 든다(호스트가 다르면 단어가 겹쳐도 들지 않음).
#     순서: 호스트(같음 · 도메인) · 포트(같음 · 모름 · 다름) · 경로(주소 경로가 항목 경로로 시작 · 항목 경로 없음 · 다름) 등급, 요청 단어 · 주소 토큰 BM25, 이름
#   -Any 와 -Site: 요청 단어 · -Match 로만 찾은 항목을 "주소가 다른 후보" 로 따로 돌려준다(주소 토큰은 쓰지 않음)
$script:KsSearchUrlStop = @('http', 'https', 'www', 'com', 'net', 'org', 'co', 'kr', 'jp', 'io', 'html', 'htm', 'php')

function Get-KsSearchTokens([string]$Text) {
    $out = New-Object Collections.Generic.List[string]
    $s = "$Text".Normalize([Text.NormalizationForm]::FormC).ToLowerInvariant()
    foreach ($m in [regex]::Matches($s, '[a-z0-9]+|(?:(?![\x00-\x7f])[\p{L}\p{N}])+')) {
        $w = $m.Value
        if ($w -cmatch '^[a-z0-9]') { $out.Add($w); continue }
        $chars = New-Object Collections.Generic.List[string]
        for ($i = 0; $i -lt $w.Length; $i++) {
            if ([char]::IsHighSurrogate($w[$i]) -and $i + 1 -lt $w.Length) { $chars.Add($w.Substring($i, 2)); $i++ } else { $chars.Add([string]$w[$i]) }
        }
        if ($chars.Count -eq 1) { $out.Add($w) } else { for ($k = 0; $k + 1 -lt $chars.Count; $k++) { $out.Add($chars[$k] + $chars[$k + 1]) } }
    }
    return $out.ToArray()
}

function Get-KsSearchDoc($It) {
    $tf = New-Object 'Collections.Generic.Dictionary[string,double]' ([StringComparer]::Ordinal)
    $len = 0.0
    $fields = @(
        @{ Text = $It.Name; W = 3 }, @{ Text = (Get-KsSiteHost $It.Site); W = 2 }, @{ Text = $It.Site; W = 1 },
        @{ Text = $It.User; W = 1 }, @{ Text = $It.Memo; W = 1 })
    foreach ($f in $fields) {
        foreach ($t in @(Get-KsSearchTokens $f.Text)) {
            if (-not $t) { continue }
            $v = 0.0
            [void]$tf.TryGetValue($t, [ref]$v)
            $tf[$t] = $v + $f.W
            $len += $f.W
        }
    }
    return @{ Tf = $tf; Len = $len }
}

function Get-KsSearchFreq($Doc, [string]$Q) {
    if (-not ($Q.Length -ge 3 -and $Q -cmatch '^[a-z0-9]+$')) {
        $v = 0.0
        if ($Doc.Tf.TryGetValue($Q, [ref]$v)) { return $v }
        return 0.0
    }
    $f = 0.0
    foreach ($kv in $Doc.Tf.GetEnumerator()) { if ($kv.Key.StartsWith($Q, [StringComparison]::Ordinal)) { $f += $kv.Value } }
    return $f
}

# 이름 -> 서수(ordinal) 순위. 정렬의 마지막 기준을 JavaScript 의 문자열 비교와 맞춘다(Sort-Object 는 문화권 비교)
function Get-KsNameRank($Items) {
    $names = [string[]]@($Items | ForEach-Object { [string]$_.Name } | Select-Object -Unique)
    [Array]::Sort($names, [StringComparer]::Ordinal)
    $rank = @{}
    for ($i = 0; $i -lt $names.Count; $i++) { $rank[$names[$i]] = $i }
    return $rank
}

# 항목마다 BM25 점수(맞는 단어가 없으면 0). $Tokens 는 질의 토큰
function Get-KsSearchScores($Items, [string[]]$Tokens) {
    $list = @($Items)
    $qs = @(@($Tokens) | Where-Object { $_ } | Select-Object -Unique)
    if (-not $qs.Count -or -not $list.Count) { return , @($list | ForEach-Object { 0.0 }) }
    $docs = @($list | ForEach-Object { Get-KsSearchDoc $_ })
    $sum = 0.0
    foreach ($d in $docs) { $sum += $d.Len }
    $avg = $sum / $docs.Count
    if (-not $avg) { $avg = 1.0 }
    $n = $docs.Count
    $idf = @{}
    foreach ($q in $qs) {
        $df = @($docs | Where-Object { (Get-KsSearchFreq $_ $q) -gt 0 }).Count
        $idf[$q] = [Math]::Log(1 + ($n - $df + 0.5) / ($df + 0.5))
    }
    $scores = New-Object 'double[]' $n
    for ($i = 0; $i -lt $n; $i++) {
        $score = 0.0
        foreach ($q in $qs) {
            $f = Get-KsSearchFreq $docs[$i] $q
            if ($f -gt 0) { $score += $idf[$q] * ($f * 2.2) / ($f + 1.2 * (0.25 + 0.75 * $docs[$i].Len / $avg)) }
        }
        $scores[$i] = $score
    }
    return , $scores
}

# 질의에 맞는 항목을 점수 순으로(같으면 이름 순). 맞는 단어가 없는 항목은 뺀다. @{ Item; Score }
function Get-KsRanked($Items, [string]$Query) {
    $list = @($Items | Where-Object { $_ })
    $scores = Get-KsSearchScores $list (Get-KsSearchTokens $Query)
    $rank = Get-KsNameRank $list
    $rows = for ($i = 0; $i -lt $list.Count; $i++) { if ($scores[$i] -gt 0) { [pscustomobject]@{ Item = $list[$i]; Score = $scores[$i]; R = $rank[[string]$list[$i].Name] } } }
    @($rows) | Where-Object { $_ } | Sort-Object @{ Expression = 'Score'; Descending = $true }, R | ForEach-Object { @{ Item = $_.Item; Score = $_.Score } }
}

# 웹사이트 값의 호스트 · 포트 · 경로. 포트는 https 443 · http 80, 그 밖에 적지 않았으면 ''
function Get-KsSearchUrl([string]$Value) {
    $s = "$Value".Trim().ToLowerInvariant()
    $scheme = ''
    $i = $s.IndexOf('://')
    if ($i -ge 0) { $scheme = $s.Substring(0, $i); $s = $s.Substring($i + 3) }
    $cut = $s.IndexOfAny([char[]]'/?#')
    $auth = if ($cut -ge 0) { $s.Substring(0, $cut) } else { $s }
    $rest = if ($cut -ge 0) { $s.Substring($cut) } else { '' }
    $auth = $auth.Substring($auth.LastIndexOf('@') + 1)
    $port = ''
    $pm = [regex]::Match($auth, ':(\d+)$')
    if ($pm.Success) { $port = $pm.Groups[1].Value; $auth = $auth.Substring(0, $pm.Index) } else { $auth = $auth -replace ':$', '' }
    $h = $auth -replace '^\[|\]$', '' -replace '\.$', ''
    if (-not $port) { $port = if ($scheme -ceq 'https') { '443' } elseif ($scheme -ceq 'http') { '80' } else { '' } }
    $p = ($rest -split '[?#]', 2)[0] -replace '/+$', ''
    return @{ Host = $h; Port = $port; Path = $p }
}

# 주소 근접 등급(작을수록 가까움). 호스트가 맞지 않으면 -1
function Get-KsSearchTier($Target, [string]$ItemSite) {
    $u = Get-KsSearchUrl $ItemSite
    if (-not $Target.Host -or -not $u.Host) { return -1 }
    $sub = { param($a, $b) $a.EndsWith(".$b", [StringComparison]::Ordinal) -and $b.Contains('.') }
    if ($Target.Host -ceq $u.Host) { $hr = 0 }
    elseif ((& $sub $Target.Host $u.Host) -or (& $sub $u.Host $Target.Host)) { $hr = 1 }
    else { return -1 }
    $pr = if ($Target.Port -and $u.Port) { if ($Target.Port -ceq $u.Port) { 0 } else { 2 } } else { 1 }
    $wr = if (-not $u.Path) { 1 } elseif ($Target.Path -ceq $u.Path -or $Target.Path.StartsWith("$($u.Path)/", [StringComparison]::Ordinal)) { 0 } else { 2 }
    return $hr * 9 + $pr * 3 + $wr
}

# 이름 · 사용자 이름 · 웹사이트 · 메모에 든 글자(대소문자 무시). -Match 와 같은 규칙
function Test-KsSearchMatch($It, [string]$Word) {
    $w = $Word.ToLowerInvariant()
    foreach ($f in @($It.Name, $It.User, $It.Site, $It.Memo)) { if ("$f".ToLowerInvariant().Contains($w)) { return $true } }
    return $false
}

# 거른 목록. @{ Main = 주소가 맞는 항목(-Site 가 없으면 거른 항목); Others = 주소가 다른 후보(-Site 와 -Any 일 때만) }
function Get-KsSearchList($All, [string]$Site, [string]$Match, [string]$Query, [switch]$Any, [int]$Top = 0) {
    $items = @($All | Where-Object { $_ })
    $rank = Get-KsNameRank $items
    if (-not $Site) {
        $pool = @($items | Where-Object { -not $Match -or (Test-KsSearchMatch $_ $Match) })
        $main = if ($Query) { @(Get-KsRanked $pool $Query | ForEach-Object { $_.Item }) } else { @($pool | Sort-Object @{ Expression = { $rank[[string]$_.Name] } }) }
        if ($Top) { $main = @($main | Select-Object -First $Top) }
        return @{ Main = $main; Others = @() }
    }
    $target = Get-KsSearchUrl $Site
    $pool = if ($Any) { $items } else { @($items | Where-Object { -not $Match -or (Test-KsSearchMatch $_ $Match) }) }
    $urlTokens = @(Get-KsSearchTokens "$($target.Host) $($target.Path) $($target.Port)" | Where-Object { $script:KsSearchUrlStop -cnotcontains $_ })
    $scores = Get-KsSearchScores $pool (@(Get-KsSearchTokens $Query) + $urlTokens)
    $hits = for ($i = 0; $i -lt $pool.Count; $i++) {
        $tier = Get-KsSearchTier $target $pool[$i].Site
        if ($tier -ge 0) { [pscustomobject]@{ It = $pool[$i]; Tier = $tier; Score = $scores[$i]; R = $rank[[string]$pool[$i].Name] } }
    }
    $main = @(@($hits) | Where-Object { $_ } | Sort-Object Tier, @{ Expression = 'Score'; Descending = $true }, R | ForEach-Object { $_.It })
    $others = @()
    if ($Any -and ($Query -or $Match)) {
        $rest = @($pool | Where-Object { $main -notcontains $_ })
        $qs = if ($Query) { Get-KsSearchScores $rest (Get-KsSearchTokens $Query) } else { , @($rest | ForEach-Object { 0.0 }) }
        $cand = for ($i = 0; $i -lt $rest.Count; $i++) {
            if ($qs[$i] -gt 0 -or ($Match -and (Test-KsSearchMatch $rest[$i] $Match))) { [pscustomobject]@{ It = $rest[$i]; Score = $qs[$i]; R = $rank[[string]$rest[$i].Name] } }
        }
        $others = @(@($cand) | Where-Object { $_ } | Sort-Object @{ Expression = 'Score'; Descending = $true }, R | ForEach-Object { $_.It })
    }
    if ($Top) {
        $main = @($main | Select-Object -First $Top)
        $others = @($others | Select-Object -First ([Math]::Max(0, $Top - $main.Count)))
    }
    return @{ Main = $main; Others = $others }
}

# 마지막 동기화가 실패했으면 알림 줄(macOS sync.sh --notice 와 같음). 까닭은 마지막 "실패:" 줄(폴더 목록 줄이 뒤에 붙으므로), 없으면 마지막 줄
function Invoke-KsSyncNotice {
    $log = Join-Path (Get-KsConfDir) 'last-sync.log'
    if (-not (Test-Path -LiteralPath $log)) { return }
    $lines = @([IO.File]::ReadAllLines($log, [Text.Encoding]::UTF8))
    if ($lines.Count -and $lines[-1] -match '^== 결과: 종료 코드 (\d+) · (\S+) ==$' -and [int]$Matches[1] -ne 0) {
        $when = $Matches[2]
        $body = @($lines | Select-Object -First ($lines.Count - 1))
        $reason = $body | Where-Object { "$_".StartsWith('실패: ') } | Select-Object -Last 1
        if (-not $reason) { $reason = @($body | Where-Object { "$_".Trim() }) | Select-Object -Last 1 }
        $c = Read-KsBwConfigFile
        $what = if ($c.bitwarden -and $c.bitwarden.server) { 'Bitwarden 과' } else { '폴더와' }
        "[agent-keyring 알림] $what 동기화하지 못했습니다 ($when): $("$reason" -replace '^실패: ', '')"
    }
}

if (-not $Command) {
    return
}

[Console]::OutputEncoding = [Text.Encoding]::UTF8
switch ($Command) {
    'list' {
        if (-not $ListMatch -and $Name) { $ListMatch = $Name }
        $filtered = [bool]($ListSite -or $ListMatch -or $ListQuery)
        $notice = $env:KS_NOTICE -ne '0'
        # 거른 목록: 주소가 맞는 항목($items)과 주소가 다른 후보($script:KsOthers, -Site 와 -Any 를 줄 때만)
        $script:KsOthers = @()
        $topN = if ($ListTop) { $ListTop } elseif ($ListQuery -or $ListSite) { 10 } else { 0 }
        $read = {
            if (-not $filtered) { return @(Get-KsList) }
            $r = Get-KsSearchList @(Get-KsList) $ListSite $ListMatch $ListQuery -Any:$ListAny -Top $topN
            $script:KsOthers = @($r.Others)
            @($r.Main)
        }
        $pulled = 0
        $items = @()
        if ($filtered) {
            # 거른 목록은 이 PC 에서 먼저 찾는다. 있으면 받기(하루 주기)를 기다리지 않고 뒤에서 돌린다
            $items = & $read
            if ($notice -and $items.Count) { try { $pulled = Invoke-KsAutoPull 'list' -NoWait } catch { } }
            # 없으면 받기를 기다려 한 번 더 거름. 하루 주기가 안 됐으면 1시간 주기(miss)로
            if ($notice -and -not $items.Count) {
                try { $pulled = Invoke-KsAutoPull 'list' } catch { }
                if (-not $pulled) { try { $pulled = Invoke-KsAutoPull 'miss' } catch { } }
                if ($pulled -eq 3) { $items = & $read }
            }
        } else {
            # 자동 받기: 다른 PC 가 올린 항목을 목록 전에 받음
            if ($notice) { try { $pulled = Invoke-KsAutoPull 'list' } catch { } }
            $items = & $read
        }
        # 잠금 제외 항목은 다섯째 칸에 표시한다
        $free = @()
        try { $free = @(Get-KsLockExempt (Read-KsLockConf)) } catch { }
        $items | ForEach-Object { "$($_.Name)`t$($_.User)`t$($_.Site)`t$($_.Memo)$(if ($free -ccontains $_.Name) { "`t잠금 제외" })" }
        if ($script:KsOthers.Count) {
            '== 주소가 다른 후보 =='
            $script:KsOthers | ForEach-Object { "$($_.Name)`t$($_.User)`t$($_.Site)`t$($_.Memo)" }
        }
        # 알릴 것(업데이트 · 변경 내역 · 만료일)이 있으면 덧붙임. 네트워크를 기다리지 않고, 없으면 아무것도 내지 않는다
        # 방금 받았으면 그 결과에 동기화 알림이 들어 있으므로 Invoke-KsSyncNotice 는 건너뜀
        if ($notice) {
            try { & (Join-Path $PSScriptRoot 'update.ps1') -Notice } catch { }
            if (-not $pulled) { try { Invoke-KsSyncNotice } catch { } }
            Get-KsExpiryNotes (@($items) + @($script:KsOthers))
        }
        if ($filtered -and -not $items.Count) {
            # -Save: 찾는 항목이 없으면 같은 프로세스에서 저장 입력창을 띄움(PowerShell 을 새로 띄우지 않음). 종료 코드는 save.ps1 의 것(0 저장 · 1 취소)
            if ($SaveTitle) {
                '== 찾는 항목이 없어 저장 창을 띄움 =='
                & (Join-Path $PSScriptRoot 'save.ps1') $SaveTitle $SaveUser $SaveSite $SaveMemo
                exit $LASTEXITCODE
            }
            exit 1
        }
    }
    'get' {
        $item = $null
        if (-not (Test-KsInternal "$Name")) { $item = Get-KsItem $Name }
        if (-not $item) { exit 44 }
        switch ($Arg) {
            'user' { $item.User }
            'site' { $item.Site }
            'memo' { $item.Memo }
            default { Write-Error 'FIELD: user | site | memo'; exit 2 }
        }
    }
    'edit' {
        $set = @{}
        if ($PSBoundParameters.ContainsKey('EditUser')) { $set.User = $EditUser }
        if ($PSBoundParameters.ContainsKey('EditSite')) { $set.Site = $EditSite }
        if ($PSBoundParameters.ContainsKey('EditMemo')) { $set.Memo = $EditMemo }
        if (-not $Name -or -not $set.Count) { Write-Output '사용: kc.ps1 edit NAME [-EditUser U] [-EditSite S] [-EditMemo M]'; exit 2 }
        $n = $Name
        if ($n.StartsWith('keyring/')) { $n = $n.Substring(8) }
        try { $r = Edit-KsItem $n $set } catch { Write-Output $_.Exception.Message; exit (Get-KsErrorCode $_) }
        if (-not $r.Changed.Count -and -not $r.Moved) { "바뀐 칸 없음: keyring/$n"; exit 0 }
        if ($r.Changed.Count) { "고친 칸: $($r.Changed -join ' · ')" }
        if ($r.Moved) { "옮김: $($r.From) -> keyring/$n" }
        "제목: keyring/$n"
        "사용자 이름: $($r.User)"
        "웹사이트: $($r.Site)"
        "메모: $($r.Memo)"
        "암호 길이: $($r.PwLength) (그대로)"
        Invoke-KsAutoSync
    }
    'rename' {
        try {
            Rename-KsItem $Name $Arg
        } catch {
            Write-Output $_.Exception.Message
            exit $(if ((Get-KsErrorCode $_) -eq 6) { 6 } else { 1 })
        }
        "변경됨: keyring/$Name -> keyring/$Arg"
        Invoke-KsAutoSync
    }
    'copy' {
        # 함수의 출력 중 문자열은 결과 줄, 정수는 종료 코드
        $code = 0
        try { Invoke-KsCopy $Name $CopyClear | ForEach-Object { if ($_ -is [int]) { $code = $_ } else { $_ } } }
        catch { [Console]::Error.WriteLine((Get-KsInnerMessage $_)); $code = Get-KsErrorCode $_ }
        exit $code
    }
    'delete' {
        if ((Test-KsInternal "$Name") -or -not (Get-KsItem $Name)) { exit 44 }
        [void](Remove-KsItem $Name)
        "삭제됨: keyring/$Name"
        Invoke-KsAutoSync
    }
    'migrate' {
        try { $results = @(Move-KsLegacy -DryRun:$DryRun) } catch { Write-Output (Get-KsInnerMessage $_); exit (Get-KsErrorCode $_) }
        $ok = $results[-1]
        $results[0..($results.Count - 2)] | Where-Object { $_ -is [string] }
        if (-not $DryRun -and $ok -is [bool] -and $ok) { Invoke-KsAutoSync }
        if (-not ($ok -is [bool] -and $ok)) { exit 1 }
    }
    'setup' {
        try { $r = Show-KsSyncSetup } catch { Write-Output (Get-KsInnerMessage $_); exit (Get-KsErrorCode $_) }
        if (-not $r) { '취소됨'; exit 1 }
        $r
    }
    'lock' { try { Lock-KsNow } catch { [Console]::Error.WriteLine((Get-KsInnerMessage $_)); exit (Get-KsErrorCode $_) } }
    'unlock' {
        if ($Name -or $args.Count) { [Console]::Error.WriteLine('사용: kc.ps1 unlock [-Phone]'); exit 2 }
        try { if ($UnlockPhone) { Invoke-KsPhoneUnlock } else { Invoke-KsUnlockCommand } } catch { [Console]::Error.WriteLine((Get-KsInnerMessage $_)); exit (Get-KsErrorCode $_) }
    }
    'phone' {
        $usage = '사용: kc.ps1 phone add [-Replace] [-Page URL] | phone remove | phone wait [초]'
        $rest = @(@($Arg) + @($args) | Where-Object { $_ })
        if ($Name -ceq 'wait' -and ($rest.Count -eq 0 -or ($rest.Count -eq 1 -and $rest[0] -cmatch '^[0-9]{1,5}$')) -and -not $PhoneReplace -and -not $PhonePage) {
            $r = Wait-KsPhoneResult $(if ($rest.Count) { [int]$rest[0] } else { -1 })
            if ($r.Code -eq 0) { $r.Msg } else { [Console]::Error.WriteLine($r.Msg) }
            exit $r.Code
        }
        if ($Name -ceq 'remove' -and -not $rest.Count -and -not $PhoneReplace -and -not $PhonePage) {
            try { if (Remove-KsPhoneReg) { '폰 승인 등록을 지웠습니다' } else { '폰 승인이 등록돼 있지 않습니다' } } catch { [Console]::Error.WriteLine((Get-KsInnerMessage $_)); exit 1 }
            exit 0
        }
        if ($Name -ceq 'add' -and -not $rest.Count) {
            try { $r = Invoke-KsPhoneAdd ([bool]$PhoneReplace) $PhonePage } catch { Write-Output (Get-KsInnerMessage $_); exit 1 }
            $r.Lines
            exit $r.Code
        }
        Write-Output $usage
        exit 2
    }
    'lock-status' { try { Get-KsLockStatus } catch { [Console]::Error.WriteLine((Get-KsInnerMessage $_)); exit (Get-KsErrorCode $_) } }
    'locale' { Get-KsOsUiCulture }
    'lock-sweep' { try { Invoke-KsLockSweep } catch { Write-Output (Get-KsInnerMessage $_); exit (Get-KsErrorCode $_) } }
    'bw-unlock' {
        try { Invoke-KsBwUnlock ((Read-KsStdin) -replace '\r?\n$', '') } catch { [Console]::Error.WriteLine($_.Exception.Message); exit (Get-KsErrorCode $_) }
    }
    'put' {
        $text = Read-KsStdin
        $parts = $text -split "`n"
        $title = "$($parts[0])".Trim()
        $n = $title
        if ($title.StartsWith('keyring/')) { $n = $title.Substring(8) }
        $pwText = ''
        if ($parts.Count -gt 4) { $pwText = ($parts[4..($parts.Count - 1)] -join "`n") }
        try {
            Save-KsItem $n "$($parts[1])".Trim() $pwText "$($parts[2])".Trim() "$($parts[3])".Trim()
        } catch { $pwText = $null; [Console]::Error.WriteLine($_.Exception.Message); exit $(if ((Get-KsErrorCode $_) -eq 6) { 6 } else { 1 }) }
        "제목: keyring/$n"
        "암호 길이: $($pwText.Length)"
        $pwText = $null
        Invoke-KsAutoSync
    }
    'status' { Get-KsBwStatus }
    'disconnect' { Invoke-KsBwDisconnect }
    'folders' {
        # 인자 없으면 선택 창. -Arg 'A,B' 면 창 없이 그 폴더로(빈 문자열이면 keyring 만)
        try {
            if ($PSBoundParameters.ContainsKey('Arg') -or $PSBoundParameters.ContainsKey('Name')) {
                $spec = if ($PSBoundParameters.ContainsKey('Arg')) { $Arg } else { $Name }
                $ch = Get-KsBwFolderChoices
                $want = @("$spec".Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                $missing = @($want | Where-Object { $ch.Names -cnotcontains $_ })
                if ($missing.Count) { Write-Output "금고에 없는 폴더: $($missing -join ', ')"; exit 1 }
                Set-KsBwFolders $ch $want
            } else { Show-KsBwFolders }
        } catch { Write-Output $_.Exception.Message; exit (Get-KsErrorCode $_) }
    }
    'folder-connect' {
        $o = $null
        try { $o = ConvertFrom-KsJson (Read-KsStdin) } catch { $o = $null }
        if (-not ($o -is [Collections.IDictionary]) -or $Name -or $args.Count) { '표준 입력에 JSON {"path", "name", "pass", "confirm"} 을 넣으십시오.'; exit 2 }
        try {
            Connect-KsFolder $o
        } catch {
            if (Get-KsFolderErrorCode $_) { Write-Output $_.Exception.Message; exit 1 }
            Write-Output (Get-KsInnerMessage $_)
            exit (Get-KsErrorCode $_)
        } finally {
            $o = $null
        }
        # 첫 동기화. sync.ps1 이 잠금 · last-sync.log 를 맡는다
        & (Join-Path $PSScriptRoot 'sync.ps1') 2>&1 | ForEach-Object { "$_" }
        exit 0
    }
    'folder-disconnect' {
        $rest = @(@($Name) + @($args) | Where-Object { $_ })
        if ($rest.Count -gt 1 -or ($rest.Count -and $rest[0] -cne '--remove-file')) { Write-Output '사용: kc.ps1 folder-disconnect [--remove-file]'; exit 2 }
        Disconnect-KsFolder -RemoveFile:($rest.Count -eq 1)
    }
    'uninstall' {
        try { $r = Invoke-KsUninstall { Show-KsUninstallConfirm } } catch { Write-Output (Get-KsInnerMessage $_); exit 1 }
        $r.Lines
        exit $r.Code
    }
    'folder-status' {
        $rest = @(@($Name) + @($args) | Where-Object { $_ })
        if ($rest.Count -eq 1 -and $rest[0] -ceq '--fresh') {
            $fresh = $false
            try { $fresh = [bool](Test-KsFolderFresh) } catch { $fresh = $false }
            if ($fresh) { exit 0 } else { exit 1 }
        }
        if ($rest.Count) { Write-Output '사용: kc.ps1 folder-status [--fresh]'; exit 2 }
        Get-KsFolderStatus
    }
    default {
        Write-Error '사용: kc.ps1 list [-Query 요청 [-Top N]] [-Site 주소] [-Match 단어] [-Any] [-Save keyring/NAME -SaveUser U -SaveSite S -SaveMemo M] | get NAME user|site|memo | copy NAME[:PW|USER] [-Clear 초] | edit NAME [-EditUser U] [-EditSite S] [-EditMemo M] | rename OLD NEW | delete NAME | migrate [-DryRun] | put | setup | lock | unlock [-Phone] | phone add [-Replace] | phone remove | phone wait [초] | lock-status | locale | bw-unlock | status | disconnect | folders [폴더,폴더] | folder-connect | folder-disconnect [--remove-file] | folder-status [--fresh] | uninstall'
        exit 2
    }
}
