# 키체인 스킬의 Windows 핵심. 자격 증명 관리자(일반 자격 증명)의 keyring/<NAME> 항목을 다룬다. 추가 설치 없음.
#   예전 접두어 aisecrets/ (1.3.0) · env/ (1.2.0 이하) 항목도 함께 읽는다(옮기기 전 호환). 같은 이름이 여럿이면 keyring/ · aisecrets/ · env/ 순으로 쓴다
#   제목 keyring/<NAME> = 대상 이름, 사용자 이름 = 사용자 이름, 암호 = 자격 증명 값(UTF-16),
#   웹사이트 = 속성 "url"(UTF-8, 256바이트 이하), 메모 = 설명(256자 이하)
# 사용:
#   . kc.ps1                                 함수만 불러옴 (load-env.ps1 · save.ps1 · with-env.ps1 이 사용)
#   powershell -File kc.ps1 list             이름 · 사용자 이름 · 웹사이트 · 메모를 탭으로 구분해 출력 (암호 제외)
#   powershell -File kc.ps1 get NAME FIELD   속성 하나 출력 (FIELD: user | site | memo). 항목이 없으면 종료 코드 44
#   powershell -File kc.ps1 rename OLD NEW   이름만 변경. 새 이름이 있으면 종료 코드 1
#   powershell -File kc.ps1 delete NAME      삭제(예전 접두어에 남은 같은 이름도). 항목이 없으면 종료 코드 44
#   powershell -File kc.ps1 migrate [-DryRun] 예전 접두어 항목을 keyring/ 로 옮김. 옮기지 못한 항목이 있으면 종료 코드 1
param([string]$Command, [string]$Name, [string]$Arg, [switch]$DryRun)

if (-not ('KsCred' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class KsCred
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct CREDENTIAL
    {
        public int Flags;
        public int Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public int CredentialBlobSize;
        public IntPtr CredentialBlob;
        public int Persist;
        public int AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct CREDENTIAL_ATTRIBUTE
    {
        public string Keyword;
        public int Flags;
        public int ValueSize;
        public IntPtr Value;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWrite(ref CREDENTIAL credential, int flags);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredRead(string target, int type, int flags, out IntPtr credential);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredDelete(string target, int type, int flags);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredEnumerate(string filter, int flags, out int count, out IntPtr credentials);

    [DllImport("advapi32.dll")]
    private static extern void CredFree(IntPtr buffer);

    private const int CRED_TYPE_GENERIC = 1;
    private const int CRED_PERSIST_LOCAL_MACHINE = 2;
    private const string URL_KEYWORD = "url";

    public class Item
    {
        public string Name;
        public string User;
        public string Site;
        public string Memo;
        public string Password;
        public string Modified;
    }

    private static Item FromPointer(IntPtr pointer, bool withPassword)
    {
        CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(pointer, typeof(CREDENTIAL));
        Item item = new Item();
        item.Name = c.TargetName;
        item.User = c.UserName ?? "";
        item.Memo = c.Comment ?? "";
        item.Site = "";
        long written = ((long)c.LastWritten.dwHighDateTime << 32) | (uint)c.LastWritten.dwLowDateTime;
        item.Modified = DateTime.FromFileTimeUtc(written).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");
        int size = Marshal.SizeOf(typeof(CREDENTIAL_ATTRIBUTE));
        for (int i = 0; i < c.AttributeCount; i++)
        {
            IntPtr at = new IntPtr(c.Attributes.ToInt64() + (long)i * size);
            CREDENTIAL_ATTRIBUTE a = (CREDENTIAL_ATTRIBUTE)Marshal.PtrToStructure(at, typeof(CREDENTIAL_ATTRIBUTE));
            if (a.Keyword == URL_KEYWORD && a.ValueSize > 0)
            {
                byte[] value = new byte[a.ValueSize];
                Marshal.Copy(a.Value, value, 0, a.ValueSize);
                item.Site = Encoding.UTF8.GetString(value);
            }
        }
        if (withPassword && c.CredentialBlobSize > 0)
        {
            byte[] blob = new byte[c.CredentialBlobSize];
            Marshal.Copy(c.CredentialBlob, blob, 0, c.CredentialBlobSize);
            item.Password = Encoding.Unicode.GetString(blob);
            Array.Clear(blob, 0, blob.Length);
        }
        return item;
    }

    public static List<Item> List(string filter)
    {
        List<Item> items = new List<Item>();
        int count;
        IntPtr pointers;
        if (!CredEnumerate(filter, 0, out count, out pointers))
        {
            return items;
        }
        try
        {
            for (int i = 0; i < count; i++)
            {
                IntPtr p = Marshal.ReadIntPtr(pointers, i * IntPtr.Size);
                CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
                if (c.Type == CRED_TYPE_GENERIC)
                {
                    items.Add(FromPointer(p, false));
                }
            }
        }
        finally
        {
            CredFree(pointers);
        }
        return items;
    }

    public static Item Read(string target, bool withPassword)
    {
        IntPtr pointer;
        if (!CredRead(target, CRED_TYPE_GENERIC, 0, out pointer))
        {
            return null;
        }
        try
        {
            return FromPointer(pointer, withPassword);
        }
        finally
        {
            CredFree(pointer);
        }
    }

    public static void Write(string target, string user, string password, string site, string memo)
    {
        byte[] secret = Encoding.Unicode.GetBytes(password);
        IntPtr blob = Marshal.AllocHGlobal(Math.Max(secret.Length, 1));
        IntPtr attribute = IntPtr.Zero;
        IntPtr value = IntPtr.Zero;
        try
        {
            Marshal.Copy(secret, 0, blob, secret.Length);
            CREDENTIAL c = new CREDENTIAL();
            c.Type = CRED_TYPE_GENERIC;
            c.TargetName = target;
            c.UserName = user;
            c.Comment = string.IsNullOrEmpty(memo) ? null : memo;
            c.Persist = CRED_PERSIST_LOCAL_MACHINE;
            c.CredentialBlobSize = secret.Length;
            c.CredentialBlob = blob;
            if (!string.IsNullOrEmpty(site))
            {
                byte[] bytes = Encoding.UTF8.GetBytes(site);
                value = Marshal.AllocHGlobal(bytes.Length);
                Marshal.Copy(bytes, 0, value, bytes.Length);
                CREDENTIAL_ATTRIBUTE a = new CREDENTIAL_ATTRIBUTE();
                a.Keyword = URL_KEYWORD;
                a.ValueSize = bytes.Length;
                a.Value = value;
                attribute = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(CREDENTIAL_ATTRIBUTE)));
                Marshal.StructureToPtr(a, attribute, false);
                c.AttributeCount = 1;
                c.Attributes = attribute;
            }
            if (!CredWrite(ref c, 0))
            {
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            }
        }
        finally
        {
            Marshal.Copy(new byte[secret.Length], 0, blob, secret.Length);
            Array.Clear(secret, 0, secret.Length);
            Marshal.FreeHGlobal(blob);
            if (attribute != IntPtr.Zero)
            {
                Marshal.DestroyStructure(attribute, typeof(CREDENTIAL_ATTRIBUTE));
                Marshal.FreeHGlobal(attribute);
            }
            if (value != IntPtr.Zero)
            {
                Marshal.FreeHGlobal(value);
            }
        }
    }

    public static bool Delete(string target)
    {
        return CredDelete(target, CRED_TYPE_GENERIC, 0);
    }
}
'@
}

$script:KsPrefix = 'keyring/'
# 예전 접두어. 읽기만 하고, 그 항목을 고쳐 쓰거나 지울 때 함께 정리한다
$script:KsLegacyPrefixes = @('aisecrets/', 'env/')

# 설정 폴더(%APPDATA%\agent-keyring). 예전 이름(keychain-secrets) 폴더만 있으면 새 이름으로 옮김 (설정 · 동기화 기준 파일 유지)
function Get-KsConfDir {
    $dir = Join-Path $env:APPDATA 'agent-keyring'
    $old = Join-Path $env:APPDATA 'keychain-secrets'
    if (-not (Test-Path $dir) -and (Test-Path $old)) { Move-Item $old $dir }
    return $dir
}

# 이름 규칙: 영문 대문자 · 숫자 · _
function Test-KsName([string]$Name) {
    return $Name -cmatch '^[A-Z0-9_]+$'
}

# KS_ 로 시작하는 이름은 스킬 내부용(동기화 키 등). 환경 변수 · 동기화 대상이 아님
function Test-KsInternal([string]$Name) {
    return $Name.StartsWith('KS_')
}

# 항목 목록. 각 항목의 Name 은 접두어를 뗀 이름, Target 은 실제 대상 이름. 같은 이름이 여럿이면 앞 접두어 것만 남김
# -Legacy 면 아직 예전 접두어로만 있는 항목만(옮길 대상)
function Get-KsList([switch]$Legacy) {
    $seen = @{}
    $all = @()
    foreach ($prefix in @($script:KsPrefix) + $script:KsLegacyPrefixes) {
        foreach ($it in @([KsCred]::List($prefix + '*') | Where-Object { $_.Name.StartsWith($prefix) })) {
            $n = $it.Name.Substring($prefix.Length)
            if ($seen.ContainsKey($n)) { continue }
            $seen[$n] = $true
            $it.Name = $n
            $it | Add-Member -NotePropertyName Target -NotePropertyValue ($prefix + $n) -Force
            $all += $it
        }
    }
    if ($Legacy) { return $all | Where-Object { -not $_.Target.StartsWith($script:KsPrefix) } | Sort-Object Name }
    return $all | Sort-Object Name
}

# 항목 하나. keyring/ 에 없으면 예전 접두어에서 찾음. 없으면 $null. Target 에 실제 대상 이름이 들어감
function Get-KsItem([string]$Name, [switch]$WithPassword) {
    foreach ($prefix in @($script:KsPrefix) + $script:KsLegacyPrefixes) {
        $item = [KsCred]::Read($prefix + $Name, [bool]$WithPassword)
        if ($item) {
            $item.Name = $Name
            $item | Add-Member -NotePropertyName Target -NotePropertyValue ($prefix + $Name) -Force
            return $item
        }
    }
    return $null
}

# 모든 접두어의 같은 이름을 지움. 하나라도 지웠으면 $true
function Remove-KsItem([string]$Name) {
    $any = $false
    foreach ($prefix in @($script:KsPrefix) + $script:KsLegacyPrefixes) {
        if ([KsCred]::Delete($prefix + $Name)) { $any = $true }
    }
    return $any
}

# 저장. 같은 이름이 있으면 덮어씀 (Windows 는 대상 이름이 같으면 항목이 하나라 사용자 이름을 바꿔도 하나만 남음)
function Save-KsItem([string]$Name, [string]$User, [string]$Password, [string]$Site, [string]$Memo) {
    if (-not (Test-KsName $Name)) { throw "이름 규칙에 맞지 않음: $Name" }
    if (-not $User -or -not $Password) { throw '사용자 이름 · 암호가 비어 있음' }
    if ($Memo.Length -gt 256) { throw "메모가 256자를 넘음 ($($Memo.Length)자)" }
    if ([Text.Encoding]::UTF8.GetByteCount($Site) -gt 256) { throw '웹사이트가 256바이트를 넘음' }
    [KsCred]::Write($script:KsPrefix + $Name, $User, $Password, $Site, $Memo)
    # 예전 접두어에 같은 이름이 남아 있으면 지움 (keyring/ 로 옮겨짐)
    if ([KsCred]::Read($script:KsPrefix + $Name, $false)) {
        foreach ($prefix in $script:KsLegacyPrefixes) { [void][KsCred]::Delete($prefix + $Name) }
    }
}

# 이름만 변경. 새 항목 저장을 확인한 뒤에만 기존 항목을 지움
function Rename-KsItem([string]$Old, [string]$New) {
    if (-not (Test-KsName $New)) { throw "이름 규칙에 맞지 않음: $New" }
    if (Get-KsItem $New) { throw "이미 있음: $New" }
    $item = Get-KsItem $Old -WithPassword
    if (-not $item) { throw "없음: $Old" }
    try {
        [KsCred]::Write($script:KsPrefix + $New, $item.User, $item.Password, $item.Site, $item.Memo)
    } finally {
        $item.Password = $null
    }
    if (-not [KsCred]::Read($script:KsPrefix + $New, $false)) { throw '새 이름 저장 실패, 기존 항목 유지' }
    [void](Remove-KsItem $Old)
}

# 예전 접두어(aisecrets/ · env/) 항목을 keyring/ 로 옮김. 새 항목 저장을 확인한 뒤에만 예전 항목을 지움
function Move-KsLegacy([switch]$DryRun) {
    $failed = $false
    $list = @(Get-KsList -Legacy)
    if (-not $list.Count) { '옮길 예전 접두어 항목 없음'; return $true }
    foreach ($entry in $list) {
        $old = $entry.Target
        $new = $script:KsPrefix + $entry.Name
        if ($DryRun) { "옮길 대상: $old -> $new (사용자 이름 $($entry.User))"; continue }
        $item = [KsCred]::Read($old, $true)
        if (-not $item) { "건너뜀: $old (읽지 못함)"; $failed = $true; continue }
        try {
            [KsCred]::Write($new, $item.User, $item.Password, $item.Site, $item.Memo)
            $saved = [KsCred]::Read($new, $true)
            if ($saved -and $saved.Password -eq $item.Password -and $saved.User -eq $item.User) {
                [void][KsCred]::Delete($old)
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

# keyring/ 항목(옮기기 전 예전 접두어 포함)을 모두 현재 프로세스의 환경 변수로 등록 (<NAME>_USER · _PW · _URL · _MEMO)
function Import-KsEnv {
    foreach ($entry in Get-KsList) {
        if (-not (Test-KsName $entry.Name) -or (Test-KsInternal $entry.Name)) { continue }
        $item = Get-KsItem $entry.Name -WithPassword
        if (-not $item) { continue }
        [Environment]::SetEnvironmentVariable("$($entry.Name)_USER", $item.User, 'Process')
        [Environment]::SetEnvironmentVariable("$($entry.Name)_PW", $item.Password, 'Process')
        if ($item.Site) { [Environment]::SetEnvironmentVariable("$($entry.Name)_URL", $item.Site, 'Process') }
        if ($item.Memo) { [Environment]::SetEnvironmentVariable("$($entry.Name)_MEMO", $item.Memo, 'Process') }
        $item.Password = $null
    }
}

# 셋업에서 자동 동기화를 켰으면 sync.ps1 을 숨은 창으로 실행. 결과는 %APPDATA%\agent-keyring\last-sync.log
function Invoke-KsAutoSync {
    $confFile = Join-Path (Get-KsConfDir) 'config.json'
    if (-not (Test-Path $confFile)) { return }
    $c = Get-Content $confFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $c.sync -or -not $c.sync.method -or $c.sync.method -eq 'none' -or $c.sync.autoPush -eq $false) { return }
    $log = Join-Path (Get-KsConfDir) 'last-sync.log'
    Start-Process powershell.exe -WindowStyle Hidden -RedirectStandardOutput $log `
        -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + (Join-Path $PSScriptRoot 'sync.ps1') + '"')
    '자동 동기화 시작 (결과: last-sync.log)'
}

if (-not $Command) {
    return
}

[Console]::OutputEncoding = [Text.Encoding]::UTF8
switch ($Command) {
    'list' {
        Get-KsList | ForEach-Object { "$($_.Name)`t$($_.User)`t$($_.Site)`t$($_.Memo)" }
    }
    'get' {
        $item = Get-KsItem $Name
        if (-not $item) { exit 44 }
        switch ($Arg) {
            'user' { $item.User }
            'site' { $item.Site }
            'memo' { $item.Memo }
            default { Write-Error 'FIELD: user | site | memo'; exit 2 }
        }
    }
    'rename' {
        try {
            Rename-KsItem $Name $Arg
            "변경됨: $Name -> keyring/$Arg"
            Invoke-KsAutoSync
        } catch {
            Write-Output $_.Exception.Message
            exit 1
        }
    }
    'delete' {
        if (-not (Get-KsItem $Name)) { exit 44 }
        [void](Remove-KsItem $Name)
        "삭제됨: keyring/$Name"
        Invoke-KsAutoSync
    }
    'migrate' {
        $results = @(Move-KsLegacy -DryRun:$DryRun)
        $ok = $results[-1]
        $results[0..($results.Count - 2)] | Where-Object { $_ -is [string] }
        if (-not $DryRun -and $ok -is [bool] -and $ok) { Invoke-KsAutoSync }
        if (-not ($ok -is [bool] -and $ok)) { exit 1 }
    }
    default {
        Write-Error '사용: kc.ps1 list | get NAME user|site|memo | rename OLD NEW | delete NAME | migrate [-DryRun]'
        exit 2
    }
}
