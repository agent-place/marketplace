# 키체인 스킬의 Windows 핵심. 자격 증명 관리자(일반 자격 증명)의 keyring/<NAME> 항목을 다룬다. 추가 설치 없음.
#   예전 접두어 aisecrets/ (1.3.0) · env/ (1.2.0 이하) 항목도 함께 읽는다(옮기기 전 호환). 같은 이름이 여럿이면 keyring/ · aisecrets/ · env/ 순으로 쓴다
#   제목 keyring/<NAME> = 대상 이름, 사용자 이름 = 사용자 이름, 암호 = 자격 증명 값(UTF-8, 속성 "enc"=utf8. 2.0.0 이하로 저장한 값은 표시 없이 UTF-16),
#   암호가 자격 증명 값 한도(2,560바이트)를 넘으면 keyring/<NAME>~2 · ~3 … 에 나눠 담는다(조각이 꽉 찼을 때만 다음 조각을 찾음),
#   웹사이트 = 속성 "url"(UTF-8, 256바이트 이하), 메모 = 설명(256자 이하)
# 사용:
#   . kc.ps1                                 함수만 불러옴 (save.ps1 · sync.ps1 · with-keyring.ps1 · export-env.ps1 이 사용)
#   . kc.ps1; Invoke-WithKeyring JIRA { ... } 고른 항목 · 칸만(NAME[:칸+칸]) 환경 변수로 넣고 스크립트 블록을 실행한 뒤 바로 지움 (PowerShell 도구용)
#   powershell -File kc.ps1 list             이름 · 사용자 이름 · 웹사이트 · 메모를 탭으로 구분해 출력 (암호 제외)
#                                            알릴 것(업데이트 · 변경 내역)이 있으면 update.ps1 -Notice 의 출력을 덧붙인다 (KS_NOTICE=0 이면 하지 않음)
#                                            동기화 결과(실패 · 승인 대기 · 승인 요청) 알림은 Invoke-KsSyncNotice
#                                            자동 받기: 목록 전에 Invoke-KsAutoPull list (마지막 동기화가 하루보다 오래됐으면 받고 15초까지 기다림).
#                                            거른 목록은 이 PC 에서 먼저 찾아, 있으면 받기를 기다리지 않고 뒤에서 돌리고(-NoWait),
#                                            없으면 list(하루) · miss(1시간) 주기로 받기를 기다려 한 번 더 거른다. 결과는 "== 자동 받기 ==" 아래
#                                            메모의 만료일이 지났거나 7일 안이면 [agent-keyring 알림] 만료 줄도 덧붙인다
#   powershell -File kc.ps1 list [-Site 주소] [-Match 단어]
#                                            거른 목록. -Site: 웹사이트 호스트가 같거나 한쪽이 다른 쪽의 하위 도메인,
#                                            -Match: 이름 · 사용자 이름 · 웹사이트 · 메모에 든 글자(대소문자 무시). 맞는 항목이 없으면 종료 코드 1
#                                            (list 단어 = list -Match 단어. 만료 알림은 거른 항목만)
#   powershell -File kc.ps1 list -Site 주소 -Match 단어 -Any [-Save keyring/NAME [-SaveUser U] [-SaveSite S] [-SaveMemo M]]
#                                            한 번에 찾기. -Any: 웹사이트나 글자 중 하나만 맞아도 됨.
#                                            -Save: 맞는 항목이 없으면 같은 프로세스에서 save.ps1 입력창을 띄움(종료 코드 0 저장 · 1 취소)
#   powershell -File kc.ps1 get NAME FIELD   속성 하나 출력 (FIELD: user | site | memo). 항목이 없으면 종료 코드 44
#   powershell -File kc.ps1 rename OLD NEW   이름만 변경. 새 이름이 있으면 종료 코드 1
#   powershell -File kc.ps1 delete NAME      삭제(예전 접두어에 남은 같은 이름도). 항목이 없으면 종료 코드 44
#   powershell -File kc.ps1 migrate [-DryRun] 예전 접두어 항목을 keyring/ 로 옮김. 옮기지 못한 항목이 있으면 종료 코드 1
# -Site · -Match 는 별칭. 이 파일을 점 소싱하면 param 변수가 부른 쪽 변수를 덮으므로(save.ps1 의 $Site 등) 겹치지 않는 이름을 쓴다
param([string]$Command, [string]$Name, [string]$Arg, [switch]$DryRun, [Alias('Site')][string]$ListSite, [Alias('Match')][string]$ListMatch,
    [Alias('Any')][switch]$ListAny, [Alias('Save')][string]$SaveTitle, [string]$SaveUser = '', [string]$SaveSite = '', [string]$SaveMemo = '')

# 2.0.0 이하의 KsCred(UTF-16 저장)가 같은 세션에 올라와 있어도 섞이지 않게 이름을 바꿈
if (-not ('KsCred2' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class KsCred2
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
    // CRED_MAX_CREDENTIAL_BLOB_SIZE (5 * 512). 넘는 값은 <대상>~2 · ~3 … 에 나눠 담음
    private const int MAX_BLOB = 2560;
    private const string URL_KEYWORD = "url";
    // 암호 인코딩 표시. 2.0.0 이하는 표시 없이 UTF-16 으로 저장했음
    private const string ENC_KEYWORD = "enc";
    private const string ENC_UTF8 = "utf8";
    private const string PART_SEPARATOR = "~";

    public class Item
    {
        public string Name;
        public string User;
        public string Site;
        public string Memo;
        public string Password;
        public string Modified;
    }

    private class Raw
    {
        public Item Item;
        public byte[] Blob;
        public bool Utf8;
    }

    private static Raw FromPointer(IntPtr pointer, bool withPassword)
    {
        CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(pointer, typeof(CREDENTIAL));
        Raw raw = new Raw();
        Item item = new Item();
        raw.Item = item;
        raw.Blob = new byte[0];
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
            if (a.ValueSize <= 0)
            {
                continue;
            }
            byte[] value = new byte[a.ValueSize];
            Marshal.Copy(a.Value, value, 0, a.ValueSize);
            if (a.Keyword == URL_KEYWORD)
            {
                item.Site = Encoding.UTF8.GetString(value);
            }
            else if (a.Keyword == ENC_KEYWORD)
            {
                raw.Utf8 = Encoding.ASCII.GetString(value) == ENC_UTF8;
            }
        }
        if (withPassword && c.CredentialBlobSize > 0)
        {
            raw.Blob = new byte[c.CredentialBlobSize];
            Marshal.Copy(c.CredentialBlob, raw.Blob, 0, c.CredentialBlobSize);
        }
        return raw;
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
                    items.Add(FromPointer(p, false).Item);
                }
            }
        }
        finally
        {
            CredFree(pointers);
        }
        return items;
    }

    private static Raw ReadRaw(string target, bool withPassword)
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

    public static Item Read(string target, bool withPassword)
    {
        Raw first = ReadRaw(target, withPassword);
        if (first == null)
        {
            return null;
        }
        if (!withPassword)
        {
            return first.Item;
        }
        if (!first.Utf8)
        {
            // 2.0.0 이하로 저장한 값
            first.Item.Password = Encoding.Unicode.GetString(first.Blob);
            Array.Clear(first.Blob, 0, first.Blob.Length);
            return first.Item;
        }
        // 조각이 꽉 찼을 때만 다음 조각을 이어 읽음
        List<byte[]> parts = new List<byte[]>();
        parts.Add(first.Blob);
        byte[] last = first.Blob;
        for (int i = 2; last.Length == MAX_BLOB; i++)
        {
            Raw part = ReadRaw(target + PART_SEPARATOR + i, true);
            if (part == null)
            {
                break;
            }
            parts.Add(part.Blob);
            last = part.Blob;
        }
        int total = 0;
        foreach (byte[] b in parts)
        {
            total += b.Length;
        }
        byte[] all = new byte[total];
        int offset = 0;
        foreach (byte[] b in parts)
        {
            Buffer.BlockCopy(b, 0, all, offset, b.Length);
            offset += b.Length;
            Array.Clear(b, 0, b.Length);
        }
        // 조각 경계에서 잘린 다중 바이트 글자도 합친 뒤에 풀어 깨지지 않음
        first.Item.Password = Encoding.UTF8.GetString(all);
        Array.Clear(all, 0, all.Length);
        return first.Item;
    }

    public static void Write(string target, string user, string password, string site, string memo)
    {
        byte[] secret = Encoding.UTF8.GetBytes(password);
        try
        {
            DeleteParts(target);
            int first = Math.Min(secret.Length, MAX_BLOB);
            WriteOne(target, user, secret, 0, first, site, memo);
            int i = 2;
            for (int offset = first; offset < secret.Length; offset += MAX_BLOB, i++)
            {
                WriteOne(target + PART_SEPARATOR + i, user, secret, offset, Math.Min(MAX_BLOB, secret.Length - offset), null, null);
            }
        }
        finally
        {
            Array.Clear(secret, 0, secret.Length);
        }
    }

    private static void WriteOne(string target, string user, byte[] data, int offset, int count, string site, string memo)
    {
        IntPtr blob = Marshal.AllocHGlobal(Math.Max(count, 1));
        int attrSize = Marshal.SizeOf(typeof(CREDENTIAL_ATTRIBUTE));
        List<string> keywords = new List<string>();
        List<byte[]> values = new List<byte[]>();
        keywords.Add(ENC_KEYWORD);
        values.Add(Encoding.ASCII.GetBytes(ENC_UTF8));
        if (!string.IsNullOrEmpty(site))
        {
            keywords.Add(URL_KEYWORD);
            values.Add(Encoding.UTF8.GetBytes(site));
        }
        IntPtr attributes = Marshal.AllocHGlobal(attrSize * keywords.Count);
        List<IntPtr> valuePointers = new List<IntPtr>();
        int written = 0;
        try
        {
            Marshal.Copy(data, offset, blob, count);
            for (int i = 0; i < keywords.Count; i++)
            {
                IntPtr value = Marshal.AllocHGlobal(Math.Max(values[i].Length, 1));
                valuePointers.Add(value);
                Marshal.Copy(values[i], 0, value, values[i].Length);
                CREDENTIAL_ATTRIBUTE a = new CREDENTIAL_ATTRIBUTE();
                a.Keyword = keywords[i];
                a.ValueSize = values[i].Length;
                a.Value = value;
                Marshal.StructureToPtr(a, new IntPtr(attributes.ToInt64() + (long)i * attrSize), false);
                written++;
            }
            CREDENTIAL c = new CREDENTIAL();
            c.Type = CRED_TYPE_GENERIC;
            c.TargetName = target;
            c.UserName = user;
            c.Comment = string.IsNullOrEmpty(memo) ? null : memo;
            c.Persist = CRED_PERSIST_LOCAL_MACHINE;
            c.CredentialBlobSize = count;
            c.CredentialBlob = blob;
            c.AttributeCount = keywords.Count;
            c.Attributes = attributes;
            if (!CredWrite(ref c, 0))
            {
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            }
        }
        finally
        {
            Marshal.Copy(new byte[count], 0, blob, count);
            Marshal.FreeHGlobal(blob);
            for (int i = 0; i < written; i++)
            {
                Marshal.DestroyStructure(new IntPtr(attributes.ToInt64() + (long)i * attrSize), typeof(CREDENTIAL_ATTRIBUTE));
            }
            Marshal.FreeHGlobal(attributes);
            foreach (IntPtr v in valuePointers)
            {
                Marshal.FreeHGlobal(v);
            }
        }
    }

    // <대상>~2 · ~3 … 조각을 모두 지움
    private static void DeleteParts(string target)
    {
        for (int i = 2; CredDelete(target + PART_SEPARATOR + i, CRED_TYPE_GENERIC, 0); i++)
        {
        }
    }

    // 본 항목과 조각을 지움. 본 항목을 지웠으면 true
    public static bool Delete(string target)
    {
        bool deleted = CredDelete(target, CRED_TYPE_GENERIC, 0);
        DeleteParts(target);
        return deleted;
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
        foreach ($it in @([KsCred2]::List($prefix + '*') | Where-Object { $_.Name.StartsWith($prefix) })) {
            $n = $it.Name.Substring($prefix.Length)
            # 나눠 저장한 조각(<NAME>~2 …)은 본 항목에 딸린 것이라 목록에 넣지 않음
            if ($n.Contains('~')) { continue }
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
        $item = [KsCred2]::Read($prefix + $Name, [bool]$WithPassword)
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
        if ([KsCred2]::Delete($prefix + $Name)) { $any = $true }
    }
    return $any
}

# 저장. 같은 이름이 있으면 덮어씀 (Windows 는 대상 이름이 같으면 항목이 하나라 사용자 이름을 바꿔도 하나만 남음)
function Save-KsItem([string]$Name, [string]$User, [string]$Password, [string]$Site, [string]$Memo) {
    if (-not (Test-KsName $Name)) { throw "이름 규칙에 맞지 않음: $Name" }
    if (-not $User -or -not $Password) { throw '사용자 이름 · 암호가 비어 있음' }
    if ($Memo.Length -gt 256) { throw "메모가 256자를 넘음 ($($Memo.Length)자)" }
    if ([Text.Encoding]::UTF8.GetByteCount($Site) -gt 256) { throw '웹사이트가 256바이트를 넘음' }
    [KsCred2]::Write($script:KsPrefix + $Name, $User, $Password, $Site, $Memo)
    # 예전 접두어에 같은 이름이 남아 있으면 지움 (keyring/ 로 옮겨짐)
    if ([KsCred2]::Read($script:KsPrefix + $Name, $false)) {
        foreach ($prefix in $script:KsLegacyPrefixes) { [void][KsCred2]::Delete($prefix + $Name) }
    }
}

# 이름만 변경. 새 항목 저장을 확인한 뒤에만 기존 항목을 지움
function Rename-KsItem([string]$Old, [string]$New) {
    if (-not (Test-KsName $New)) { throw "이름 규칙에 맞지 않음: $New" }
    if (Get-KsItem $New) { throw "이미 있음: $New" }
    $item = Get-KsItem $Old -WithPassword
    if (-not $item) { throw "없음: $Old" }
    try {
        [KsCred2]::Write($script:KsPrefix + $New, $item.User, $item.Password, $item.Site, $item.Memo)
    } finally {
        $item.Password = $null
    }
    if (-not [KsCred2]::Read($script:KsPrefix + $New, $false)) { throw '새 이름 저장 실패, 기존 항목 유지' }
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
        $item = [KsCred2]::Read($old, $true)
        if (-not $item) { "건너뜀: $old (읽지 못함)"; $failed = $true; continue }
        try {
            [KsCred2]::Write($new, $item.User, $item.Password, $item.Site, $item.Memo)
            $saved = [KsCred2]::Read($new, $true)
            if ($saved -and $saved.Password -eq $item.Password -and $saved.User -eq $item.User) {
                [void][KsCred2]::Delete($old)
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
    if (-not $specs.Count) { throw '항목 이름이 필요함 (예: JIRA, GITHUB:PW, JIRA,DB:USER+PW)' }
    $byName = [ordered]@{}
    foreach ($spec in $specs) {
        $parts = $spec.Split(':', 2)
        $n = $parts[0]
        if (-not (Test-KsName $n) -or (Test-KsInternal $n)) { throw "쓸 수 없는 이름: $n" }
        $fields = if ($parts.Count -gt 1) { @($parts[1].ToUpperInvariant().Split('+') | Where-Object { $_ }) } else { $script:KsEnvDefault }
        if (-not $fields.Count) { throw "칸이 비어 있음: $spec" }
        foreach ($f in $fields) { if ($script:KsEnvFields -notcontains $f) { throw "모르는 칸: $f (USER · PW · URL · MEMO)" } }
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
        if (-not $item) { throw "없음: keyring/$n" }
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

# 명령이 모두 있는지. winget 이 방금 설치해 이 프로세스의 PATH 에 아직 없으면 레지스트리의 PATH 를 다시 읽음
function Test-KsCommands([string[]]$Names) {
    $has = { -not @($Names | Where-Object { -not (Get-Command $_ -CommandType Application -ErrorAction SilentlyContinue) }).Count }
    if (& $has) { return $true }
    $env:Path = (@([Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User'), $env:Path) |
        Where-Object { $_ }) -join ';'
    return (& $has)
}

# winget 으로 자동 설치. 명령이 이미 있거나 설치했으면 $true, winget 없음 · 실패면 $false.
#   진행 안내는 호스트 화면에만 쓴다(Write-Host). 함수 출력에 섞으면 결과 값이 배열이 됨
function Install-KsWinget([string]$Id, [string[]]$Names, [string]$Label) {
    if (Test-KsCommands $Names) { return $true }
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { return $false }
    Write-Host "$Label 가 없어 winget 으로 설치합니다 (winget install $Id)."
    & winget install --id $Id --exact --silent --accept-source-agreements --accept-package-agreements --disable-interactivity *> $null
    return (Test-KsCommands $Names)
}

function Test-KsAge { Test-KsCommands @('age', 'age-keygen') }
function Install-KsAge { Install-KsWinget 'FiloSottile.age' @('age', 'age-keygen') 'age' }

# gh(GitHub CLI) 경로. 없으면 $null. 시험용 환경 변수 KS_GH 에 실행 파일 경로를 주면 그것을 씀
function Get-KsGh {
    if ($env:KS_GH) { return $env:KS_GH }
    if (-not (Test-KsCommands @('gh'))) { return $null }
    return (Get-Command gh -CommandType Application | Select-Object -First 1).Source
}
function Install-KsGh {
    if (Get-KsGh) { return $true }
    return (Install-KsWinget 'GitHub.cli' @('gh') 'gh (GitHub CLI)')
}

# https git 주소의 호스트. https 가 아니면 $null (gh 로그인 방식은 https 로만 인증)
function Get-KsGitHttpsHost([string]$Url) {
    if ($Url -match '^https://([^/@]+@)?([A-Za-z0-9.-]+(:[0-9]+)?)/') { return $Matches[2] }
    return $null
}

# GitHub 저장소 주소가 누구나 볼 수 있는 공개 저장소면 <계정>/<저장소> 를 돌려줌.
# 비공개 · 없음 · GitHub 아님 · 확인 못 함이면 $null. 로그인 없이 GitHub API 로 본다(로그인 없이 200 이 오면 공개).
# 시험용 KS_GITHUB_API 로 API 주소를 바꿀 수 있다
function Test-KsGitHubPublic([string]$Url) {
    if ($Url -notmatch '^(https://([^/@]+@)?github\.com/|git@github\.com:|ssh://git@github\.com/)([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)') { return $null }
    $full = "$($Matches[3])/$($Matches[4] -replace '\.git$', '')"
    $api = if ($env:KS_GITHUB_API) { $env:KS_GITHUB_API } else { 'https://api.github.com' }
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 -Headers @{ Accept = 'application/vnd.github+json'; 'User-Agent' = 'agent-keyring' } "$api/repos/$full"
        if ($r.StatusCode -eq 200) { return $full }
    } catch { }
    return $null
}

# 동기화 저장소(sync-repo)의 .git/config 에 인증 도우미와 macOS · Windows 호환 설정을 씀.
#   PowerShell 5.1 이 외부 명령 인자의 큰따옴표를 깨뜨리므로 git config 명령 대신 파일을 직접 고침.
#   $Helper: git 이 셸로 실행할 도우미 명령('!' 뒤). 비우면 이 PC 의 git 설정(전역 도우미)을 그대로 씀
#   호환 설정: 줄바꿈 변환 끔(암호문 손상 방지) · 실행 권한 비트 무시 · 한글 파일 이름 그대로 · 커밋 서명 끔(백그라운드에서 서명 창 · 실패 방지)
function Set-KsSyncRepoConfig([string]$Repo, [string]$Helper) {
    $utf8 = New-Object Text.UTF8Encoding($false)
    $gitConfig = Join-Path $Repo '.git\config'
    $text = [IO.File]::ReadAllText($gitConfig, $utf8) -replace '(?ms)^\[(credential|agent-keyring-compat)\].*?(?=^\[|\z)', ''
    # 앞서 이 함수가 넣은 core · commit 키를 지운 뒤 다시 넣음 (git 은 같은 키가 여러 번 있으면 마지막 값을 씀)
    $text = $text -replace '(?m)^\t(autocrlf|eol|safecrlf|filemode|quotepath|precomposeunicode|gpgsign) = .*\r?\n', ''
    $text = $text.TrimEnd() + "`n[core]`n`tautocrlf = false`n`teol = lf`n`tsafecrlf = false`n`tfilemode = false`n`tquotepath = false`n`tprecomposeunicode = true`n[commit]`n`tgpgsign = false`n"
    if ($Helper) {
        $escaped = $Helper.Replace('\', '\\').Replace('"', '\"')
        $text += "[credential]`n`thelper =`n`thelper = `"!$escaped`"`n"
    }
    [IO.File]::WriteAllText($gitConfig, $text, $utf8)
}

# 셋업에서 자동 동기화를 켰으면 sync.ps1 을 실행하고 끝날 때까지 기다린다. save.ps1 · kc.ps1(rename · delete · migrate) · import.ps1 이 부른다
#   출력은 "== 자동 동기화 ==" 아래에 동기화 결과(실패 줄 · 끝 안내의 승인 대기 · 승인 요청 포함)를 그대로 낸다. 에이전트는 references/sync.md 의 출력 규칙을 따른다
#   결과는 sync.ps1 이 last-sync.log 에도 남긴다. 동기화가 실패해도 부른 스크립트의 종료 코드는 바꾸지 않는다
function Invoke-KsAutoSync {
    $confFile = Join-Path (Get-KsConfDir) 'config.json'
    if (-not (Test-Path $confFile)) { return }
    $c = Get-Content $confFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $c.sync -or -not $c.sync.method -or $c.sync.method -eq 'none' -or $c.sync.autoPush -eq $false) { return }
    '== 자동 동기화 =='
    # sync.ps1 은 UTF-8 로 출력하므로 그 출력을 UTF-8 로 읽음
    try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'sync.ps1') 2>&1 | ForEach-Object { "$_" }
    $global:LASTEXITCODE = 0
}

# 자동 받기. macOS sync.sh --pull 과 같은 규칙. list 는 목록 전, miss 는 찾는 항목이 없을 때(거른 목록이 빔 · with-keyring 의 없는 항목) 부른다
#   자동 동기화가 켜져 있고, 진행 중인 동기화가 없고, 마지막 동기화(또는 받기 시작)가 list 는 KS_PULL_EVERY 분(기본 1440, 하루), miss 는 KS_PULL_MISS 분(기본 60)보다
#   오래됐으면 sync.ps1 을 숨은 창으로 띄우고 KS_PULL_WAIT 초(기본 15)까지 기다린다. "== 자동 받기 ==" 아래에 결과를 낸다(-ToError 면 표준 오류로)
#   숨은 창은 부른 쪽의 출력 파이프를 물려받지 않게(Start-Process 리디렉션 없이) 띄우고, 결과는 그 창이 파일에 쓴다
#   -NoWait: 기다리지 않고 뒤에서 받는다(거른 목록에 찾는 항목이 이미 있을 때. 결과는 다음 목록 때 알림)
#   반환: 0 받지 않음(출력 없음) · 3 끝남 · 4 시간 안에 끝나지 않아 뒤에서 계속
function Invoke-KsAutoPull([string]$Mode = 'list', [switch]$ToError, [switch]$NoWait) {
    $confDir = Get-KsConfDir
    $confFile = Join-Path $confDir 'config.json'
    if (-not (Test-Path -LiteralPath $confFile)) { return 0 }
    try { $c = Get-Content -LiteralPath $confFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { return 0 }
    if (-not $c.sync -or -not $c.sync.method -or $c.sync.method -eq 'none' -or $c.sync.autoPush -eq $false) { return 0 }
    $lock = Join-Path $confDir 'sync.lock'
    if (Test-Path -LiteralPath $lock) {
        # 진행 중인 동기화가 잠금 파일을 열어 두고 있으면 열리지 않음
        try { ([IO.File]::Open($lock, 'Open', 'ReadWrite', 'None')).Close() } catch { return 0 }
    }
    $every = 60 * $(if ($Mode -eq 'miss') { if ($env:KS_PULL_MISS) { [int]$env:KS_PULL_MISS } else { 60 } } else { if ($env:KS_PULL_EVERY) { [int]$env:KS_PULL_EVERY } else { 1440 } })
    $log = Join-Path $confDir 'last-sync.log'
    $started = Join-Path $confDir 'last-sync.started'
    $limit = (Get-Date).AddSeconds(-$every)
    foreach ($f in @($log, $started)) {
        if ((Test-Path -LiteralPath $f) -and (Get-Item -LiteralPath $f).LastWriteTime -gt $limit) { return 0 }
    }
    [IO.File]::WriteAllText($started, '')
    $out = Join-Path $confDir 'pull.out'
    $done = "$out.done"
    Remove-Item -LiteralPath $out, $done -Force -ErrorAction SilentlyContinue
    $q = { param($s) "'" + ($s -replace "'", "''") + "'" }
    $sync = Join-Path $PSScriptRoot 'sync.ps1'
    $cmd = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; " +
        "`$o = @(& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $(& $q $sync) 2>&1 | ForEach-Object { `"`$_`" }); " +
        "`$code = `$LASTEXITCODE; " +
        "[IO.File]::WriteAllLines($(& $q $out), [string[]]`$o, (New-Object Text.UTF8Encoding(`$false))); " +
        "[IO.File]::WriteAllText($(& $q $done), [string]`$code)"
    $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd))
    Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $enc | Out-Null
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

# 목록(list)이 부른다. macOS sync.sh --notice 와 같은 규칙. 동기화는 시작하지 않는다
#   마지막 동기화 결과(last-sync.log 끝의 "== 결과: 종료 코드 N · <UTC 시각> ==")에서 알릴 것을 [agent-keyring 알림] 줄로 낸다:
#   실패(종료 코드가 0 이 아님. "실패:" 줄, 없으면 마지막 줄) · 이 PC 의 승인 대기 · 다른 PC 의 승인 요청
#   승인 대기 · 승인 요청은 끝 안내의 제목 줄("동기화 승인 대기 N건" · "동기화 승인 요청 N건") 다음에 오는 들여쓴 기기 줄을 낸다
#   (번호 · 주의 줄 제외. 들여쓰지 않은 줄이 나오면 끝남). 2.3.x 이하가 남긴 기록 형식(승인 대기(이 PC): · 승인 대기:)도 읽음
function Invoke-KsSyncNotice {
    $confDir = Get-KsConfDir
    $confFile = Join-Path $confDir 'config.json'
    if (-not (Test-Path -LiteralPath $confFile)) { return }
    try { $c = Get-Content -LiteralPath $confFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { return }
    if (-not $c.sync -or -not $c.sync.method -or $c.sync.method -eq 'none') { return }
    $log = Join-Path $confDir 'last-sync.log'
    if (Test-Path -LiteralPath $log) {
        $lines = @([IO.File]::ReadAllLines($log, [Text.Encoding]::UTF8))
        if ($lines.Count -and $lines[-1] -match '^== 결과: 종료 코드 (\d+) · (\S+) ==$') {
            $code = [int]$Matches[1]
            $when = $Matches[2]
            $body = @($lines | Select-Object -First ($lines.Count - 1))
            $reason = ''
            $waitNote = '[agent-keyring 알림] 동기화 승인 대기 중입니다. 승인된 PC 에서 승인한 뒤 다시 동기화하면 항목을 받습니다'
            $reqNote = '[agent-keyring 알림] 동기화 승인 요청이 있습니다. "키링 동기화해줘" 로 확인하십시오'
            $mode = ''
            foreach ($l in $body) {
                if ($l -cmatch '^동기화 승인 대기 .*건$') {
                    $mode = 'wait'
                } elseif ($l -cmatch '^동기화 승인 요청 .*건$') {
                    $mode = 'req'
                } elseif ($l.StartsWith('  ')) {
                    $d = $l.TrimStart() -creplace '^[0-9]+\. ', ''
                    if ($d.StartsWith('주의:')) { continue }
                    if ($mode -eq 'wait') { "$waitNote ($d)" }
                    elseif ($mode -eq 'req') { "$reqNote ($d)" }
                } elseif ($l.StartsWith('승인 대기(이 PC): ')) {
                    "$waitNote ($($l.Substring($l.IndexOf(': ') + 2)))"
                } elseif ($l.StartsWith('승인 대기: ')) {
                    "$reqNote ($($l.Substring($l.IndexOf(': ') + 2)))"
                } elseif ($l.StartsWith('실패: ')) {
                    $mode = ''
                    $reason = $l.Substring(4)
                } else {
                    $mode = ''
                }
            }
            if ($code -ne 0) {
                if (-not $reason) { $reason = @($body | Where-Object { "$_".Trim() }) | Select-Object -Last 1 }
                "[agent-keyring 알림] 동기화하지 못했습니다 ($when): $reason"
            }
        }
    }
}

# 이 PC 의 기기 이름. 동기화 엔진이 recipients.txt 에 쓰는 이름(trust.ps1 Get-KsDeviceInfo)과 같은 값. 메시지에서 "이 PC" 대신 씀
#   (Windows 컴퓨터 이름에는 | # 공백이 들어가지 않아 정보 칸 정리를 거치지 않아도 같음)
function Get-KsDeviceName { return $env:COMPUTERNAME }

# 이 PC 의 동기화 age 키(양자 내성)를 준비한다. settings.ps1 · sync.ps1 이 부른다(age 가 있을 때). macOS deps.zsh 의 ks_ensure_age_key 와 같은 규칙
#   키가 있으면 그대로, 없으면 만들고, 예전 형식(X25519) 키면 새 키로 바꾼다(예전 키로 암호화된 sync-base.age 도 지움)
#   age 는 양자 내성 키와 예전 X25519 키를 한 파일에 섞어 암호화하지 않으므로 동기화는 양자 내성 키만 쓴다
#   반환: Ok(준비됨) · Created(만들거나 바꿈) · Pub(새 공개 키) · Note(알릴 내용, 합니다체). 비밀 키는 출력하지 않는다
function Initialize-KsAgeKey {
    $device = Get-KsDeviceName
    $oldKey = Get-KsItem 'KS_AGE_KEY' -WithPassword
    $oldPq = [bool]($oldKey -and "$($oldKey.Password)".Trim() -like 'AGE-SECRET-KEY-PQ-*')
    $replaced = [bool]($oldKey -and -not $oldPq)
    $oldKey = $null
    if ($oldPq) { return [pscustomobject]@{ Ok = $true; Created = $false; Pub = ''; Note = "$device 의 동기화 키가 있습니다." } }
    # 공개 키는 생성 출력의 '# public key:' 줄에서 읽는다(PowerShell 5.1 파이프는 BOM 을 붙여 age-keygen -y 가 못 읽음)
    # age-keygen 은 -pq 없이는 X25519 키를 만든다(age 1.3 도 같음). -pq 를 모르는 1.2 이하는 빈 출력
    $keyOut = @(& age-keygen -pq 2>$null)
    if (-not ($keyOut -like 'AGE-SECRET-KEY-PQ-*')) {
        # age 1.2 이하는 양자 내성 키를 만들지 못함. winget 으로 올린 뒤 다시 만듦
        Write-Host 'age 가 양자 내성 키를 지원하지 않아 winget 으로 업그레이드합니다 (winget upgrade FiloSottile.age).'
        & winget upgrade --id FiloSottile.age --exact --silent --accept-source-agreements --accept-package-agreements --disable-interactivity *> $null
        [void](Test-KsAge)
        $keyOut = @(& age-keygen -pq 2>$null)
    }
    $secret = $keyOut | Where-Object { $_ -like 'AGE-SECRET-KEY-PQ-*' } | Select-Object -First 1
    $pub = "$(($keyOut | Where-Object { $_ -like '# public key: *' } | Select-Object -First 1) -replace '^# public key: ', '')"
    $keyOut = $null
    if (-not $secret -or -not $pub.StartsWith('age1pq1')) {
        $note = 'age 1.3 이상이 필요합니다 (양자 내성 키). winget upgrade FiloSottile.age 로 올린 뒤 다시 실행하십시오.'
        return [pscustomobject]@{ Ok = $false; Created = $false; Pub = ''; Note = $note }
    }
    Save-KsItem 'KS_AGE_KEY' $env:COMPUTERNAME $secret '' 'agent-keyring 동기화용 age 비밀 키(양자 내성). 환경 변수 · 동기화 대상 아님'
    $saved = (Get-KsItem 'KS_AGE_KEY' -WithPassword).Password -ceq $secret
    $secret = $null
    if (-not $saved) { return [pscustomobject]@{ Ok = $false; Created = $false; Pub = ''; Note = '키를 자격 증명 관리자에 저장하지 못했습니다.' } }
    if ($replaced) {
        # 마지막 동기화본(sync-base.age)은 예전 키로 암호화돼 더 읽을 수 없으므로 지움
        Remove-Item -LiteralPath (Join-Path (Get-KsConfDir) 'sync-base.age') -Force -ErrorAction SilentlyContinue
    }
    $short = $pub.Substring(0, 16)
    $note = if ($replaced) {
        "$device 의 동기화 키를 양자 내성 키로 바꿨습니다. 예전 형식 키는 버렸습니다 (${short}…)."
    } else {
        "$device 의 양자 내성 동기화 키를 만들었습니다 (${short}…)."
    }
    return [pscustomobject]@{ Ok = $true; Created = $true; Pub = $pub; Note = $note }
}

# 입력창의 암호 칸 값을 살펴 빈 칸에 넣을 제안값과 알릴 점을 돌려준다. 값 자체는 돌려주지 않는다
# 웹사이트 · 메모(· 사용자 이름)는 비어 있을 때만 채운다. macOS prompt.js 의 inspectSecret 과 같은 규칙
$script:KsTokenKinds = @(
    @{ Re = '^github_pat_'; Kind = 'GitHub fine-grained 토큰'; Site = 'https://github.com'; Auth = 'Bearer' },
    @{ Re = '^gh[pousr]_'; Kind = 'GitHub 토큰'; Site = 'https://github.com'; Auth = 'Bearer' },
    @{ Re = '^glpat-'; Kind = 'GitLab 액세스 토큰'; Site = 'https://gitlab.com'; Auth = 'Bearer' },
    @{ Re = '^xox[abp]-'; Kind = 'Slack 토큰'; Site = 'https://slack.com'; Auth = 'Bearer' },
    @{ Re = '^sk-ant-'; Kind = 'Anthropic API 키'; Site = 'https://api.anthropic.com'; Auth = 'x-api-key 헤더' },
    @{ Re = '^sk-proj-'; Kind = 'OpenAI API 키'; Site = 'https://api.openai.com'; Auth = 'Bearer' },
    @{ Re = '^ATATT'; Kind = 'Atlassian API 토큰'; Site = ''; Auth = 'Basic, 사용자 이름은 Atlassian 이메일' },
    @{ Re = '^npm_'; Kind = 'npm 액세스 토큰'; Site = 'https://registry.npmjs.org'; Auth = 'Bearer' },
    @{ Re = '^pypi-'; Kind = 'PyPI API 토큰'; Site = 'https://upload.pypi.org'; Auth = '사용자 이름 __token__'; User = '__token__' },
    @{ Re = '^eyJ[\w-]*\.[\w-]*\.[\w-]*$'; Kind = 'JWT 토큰'; Site = ''; Auth = 'Bearer' }
)
function Get-KsSecretHint([string]$Password, [string]$User, [string]$Site, [string]$Memo) {
    $r = [pscustomobject]@{ User = $User; Site = $Site; Memo = $Memo; Notes = @(); Warnings = @() }
    if (-not $Password) { return $r }
    $k = $script:KsTokenKinds | Where-Object { $Password -cmatch $_.Re } | Select-Object -First 1
    if ($k) {
        $filled = @()
        if (-not $Site -and $k.Site) { $r.Site = $k.Site; $filled += '웹사이트' }
        if (-not $Memo) { $r.Memo = "$($k.Kind). 인증: $($k.Auth)"; $filled += '메모' }
        if (-not $User -and $k.User) { $r.User = $k.User; $filled += '사용자 이름' }
        $r.Notes += "토큰 종류: $($k.Kind)$(if ($filled) { '. ' + ($filled -join ' · ') + ' 칸을 채웠음' })"
    }
    if ($Password -match '^https?://') { $r.Warnings += '암호 칸에 URL 이 들어 있음' }
    if ($Password -match '^[^@\s]+@[^@\s]+\.[^@\s]+$') { $r.Warnings += '암호 칸에 이메일 주소가 들어 있음' }
    if ($Password -cne $Password.Trim()) { $r.Warnings += '암호 앞뒤에 공백이 있음' }
    if ($User -and $Password -ceq $User) { $r.Warnings += '암호가 사용자 이름과 같음' }
    if ($Password -cmatch '^(AKIA|ASIA)[A-Z0-9]{16}$') { $r.Warnings += 'AWS 액세스 키 ID 로 보임. 키 ID 는 사용자 이름 칸, 비밀 액세스 키는 암호 칸에 넣음' }
    if ($Password -cmatch '-----BEGIN [A-Z0-9 ]+-----') { $r.Warnings += '키 · 인증서로 보임. 줄바꿈이 사라졌을 수 있으므로 base64 한 줄로 바꿔 저장' }
    return $r
}

# 메모의 "만료: YYYY-MM-DD" 가 지났거나 7일 안에 오는 항목. 목록 끝에 [agent-keyring 알림] 줄로 붙인다
# macOS kc.js 의 expiryNotes 와 같은 규칙. $Today 는 시험용
function Get-KsExpiryNotes($Items, [datetime]$Today = (Get-Date).Date) {
    foreach ($it in @($Items | Sort-Object Name)) {
        if ("$($it.Memo)" -notmatch '만료\s*[:：]?\s*(\d{4})-(\d{2})-(\d{2})') { continue }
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

# 목록 거르기. macOS kc.js 의 listMatches 와 같은 규칙
#   $Site: 호스트가 같거나 한쪽이 다른 쪽의 하위 도메인(짧은 쪽에 점이 있을 때만. "net" 같은 최상위 도메인만으로는 맞지 않음)
#   $Match: 이름 · 사용자 이름 · 웹사이트 · 메모 중 하나에 든 글자(대소문자 무시). 둘 다 주면 둘 다 맞아야 함
#   $Any: 둘 다 주었을 때 하나만 맞아도 됨(웹사이트로도 이름으로도 한 번에 찾기)
function Test-KsListMatch($Item, [string]$Site, [string]$Match, [switch]$Any) {
    if ($Any -and $Site -and $Match) {
        return (Test-KsListMatch $Item $Site '') -or (Test-KsListMatch $Item '' $Match)
    }
    if ($Site) {
        $q = Get-KsSiteHost $Site
        $h = Get-KsSiteHost $Item.Site
        if (-not $q -or -not $h) { return $false }
        $sub = { param($a, $b) $a.EndsWith(".$b", [StringComparison]::Ordinal) -and $b.Contains('.') }
        if (-not ($q -ceq $h -or (& $sub $q $h) -or (& $sub $h $q))) { return $false }
    }
    if ($Match) {
        $w = $Match.ToLowerInvariant()
        $hit = $false
        foreach ($f in @($Item.Name, $Item.User, $Item.Site, $Item.Memo)) {
            if ("$f".ToLowerInvariant().Contains($w)) { $hit = $true; break }
        }
        if (-not $hit) { return $false }
    }
    return $true
}

if (-not $Command) {
    return
}

[Console]::OutputEncoding = [Text.Encoding]::UTF8
switch ($Command) {
    'list' {
        if (-not $ListMatch -and $Name) { $ListMatch = $Name }
        $filtered = [bool]($ListSite -or $ListMatch)
        $notice = $env:KS_NOTICE -ne '0'
        $read = { @(Get-KsList | Where-Object { -not $filtered -or (Test-KsListMatch $_ $ListSite $ListMatch -Any:$ListAny) }) }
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
        $items | ForEach-Object { "$($_.Name)`t$($_.User)`t$($_.Site)`t$($_.Memo)" }
        # 알릴 것(업데이트 · 변경 내역 · 만료일)이 있으면 덧붙임. 네트워크를 기다리지 않고, 없으면 아무것도 내지 않는다
        # 방금 받았으면 그 결과에 동기화 알림이 들어 있으므로 Invoke-KsSyncNotice 는 건너뜀
        if ($notice) {
            try { & (Join-Path $PSScriptRoot 'update.ps1') -Notice } catch { }
            if (-not $pulled) { try { Invoke-KsSyncNotice } catch { } }
            Get-KsExpiryNotes $items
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
        Write-Error '사용: kc.ps1 list [-Site 주소] [-Match 단어] [-Any] [-Save keyring/NAME -SaveUser U -SaveSite S -SaveMemo M] | get NAME user|site|memo | rename OLD NEW | delete NAME | migrate [-DryRun]'
        exit 2
    }
}
