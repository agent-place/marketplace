// agent-keyring 의 Windows 네이티브 코드(C# 5, Windows PowerShell 5.1 의 .NET Framework 4.8 과 PowerShell 7 의 .NET 에서 모두 컴파일).
// kc.ps1 이 처음 실행할 때 한 번 컴파일해 %LOCALAPPDATA%\agent-keyring\bin\ks-<이 파일의 해시>-ps<버전>.dll 로 두고 이후에는 불러온다.
//   KsCred2   자격 증명 관리자(advapi32)       KsHttp   HTTPS(HttpClient 재사용)
//   KsArgon2  Argon2id(RFC 9106)               KsCose   Bitwarden v2 암호화(COSE, XAES-256-GCM, GCM 직접 구현)
//   KsLock    잠금(ks1:) 값 암호화 · HKDF      KsWin    Windows Hello 창을 앞으로
using System;
using System.Collections.Generic;
using System.Net.Http;
using System.Net.Security;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Security.Cryptography;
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
    // CredEnumerate 가 "일치하는 항목 없음"으로 실패할 때의 오류
    private const int ERROR_NOT_FOUND = 1168;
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
            // 항목이 없을 때만 빈 목록. 그 밖의 실패(SSH 키 로그온 세션의 1312 등)를 빈 목록으로 보면
            // 동기화가 모든 항목을 지운 것으로 판정하므로 예외로 알린다
            int error = Marshal.GetLastWin32Error();
            if (error == ERROR_NOT_FOUND)
            {
                return items;
            }
            throw new System.ComponentModel.Win32Exception(error);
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

// HTTPS 요청. 한 프로세스 안에서 HttpClient 하나를 재사용한다(TLS 연결을 다시 맺지 않음).
// 인증서 검증 콜백을 C# 에 두는 것은 PowerShell 스크립트 블록 콜백이 다른 스레드에서 실행되지 못하기 때문이다
public static class KsHttp
{
    private static HttpClient client;
    private static X509Certificate2 extraCa;

    public static void Init(string caPath)
    {
        if (client != null) return;
        // Windows PowerShell 5.1(.NET Framework)의 HttpClient 는 이 설정을 따른다. .NET(PowerShell 7)에서는 쓰이지 않아 경고를 끈다
#pragma warning disable SYSLIB0014
        try { ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12 | (SecurityProtocolType)12288; }
        catch { ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12; }
#pragma warning restore SYSLIB0014
        var handler = new HttpClientHandler();
        handler.UseCookies = false;
        if (!string.IsNullOrEmpty(caPath))
        {
#pragma warning disable SYSLIB0057
            extraCa = new X509Certificate2(caPath);
#pragma warning restore SYSLIB0057
            handler.ServerCertificateCustomValidationCallback = Validate;
        }
        client = new HttpClient(handler);
        client.Timeout = TimeSpan.FromSeconds(20);
    }

    // 시험 서버용: 이름이 맞고, 지정한 인증서로 끝나는 체인이면 받음
    private static bool Validate(HttpRequestMessage req, X509Certificate2 cert, X509Chain chain, SslPolicyErrors errors)
    {
        if (errors == SslPolicyErrors.None) return true;
        if ((errors & SslPolicyErrors.RemoteCertificateNameMismatch) != 0) return false;
        var c = new X509Chain();
        c.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck;
        c.ChainPolicy.VerificationFlags = X509VerificationFlags.AllowUnknownCertificateAuthority;
        c.ChainPolicy.ExtraStore.Add(extraCa);
        if (!c.Build(cert)) return false;
        var root = c.ChainElements[c.ChainElements.Count - 1].Certificate;
        return root.Thumbprint == extraCa.Thumbprint;
    }

    // 상태 코드를 돌려주고 본문은 text 로. 연결하지 못하면 -1 과 이유
    public static int Send(string method, string url, string[] headers, string body, string contentType, out string text)
    {
        try
        {
            var req = new HttpRequestMessage(new HttpMethod(method), url);
            for (int i = 0; i + 1 < headers.Length; i += 2) req.Headers.TryAddWithoutValidation(headers[i], headers[i + 1]);
            // PowerShell 은 $null 을 string 인자로 넘기면 "" 로 바꾼다. 빈 본문을 붙이면 .NET Framework 가 GET 에서
            // "이 verb-type으로 content-body를 보낼 수 없습니다" 를 낸다. 그래서 빈 문자열도 본문 없음으로 본다
            if (!string.IsNullOrEmpty(body))
            {
                req.Content = new StringContent(body, Encoding.UTF8);
                req.Content.Headers.Remove("Content-Type");
                req.Content.Headers.TryAddWithoutValidation("Content-Type", contentType);
            }
            var res = client.SendAsync(req).GetAwaiter().GetResult();
            text = res.Content.ReadAsStringAsync().GetAwaiter().GetResult();
            return (int)res.StatusCode;
        }
        catch (Exception e)
        {
            var inner = e;
            while (inner.InnerException != null) inner = inner.InnerException;
            text = inner.Message;
            return -1;
        }
    }
}

// Argon2id (RFC 9106, version 0x13). Same results as scripts/argon2.js. Used once per unlock (master password -> master key)
public static class KsArgon2
{
    private static readonly ulong[] IV = {
        0x6a09e667f3bcc908UL, 0xbb67ae8584caa73bUL, 0x3c6ef372fe94f82bUL, 0xa54ff53a5f1d36f1UL,
        0x510e527fade682d1UL, 0x9b05688c2b3e6c1fUL, 0x1f83d9abfb41bd6bUL, 0x5be0cd19137e2179UL };
    private static readonly byte[] SIGMA = {
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3,
        11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4, 7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8,
        9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13, 2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9,
        12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11, 13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10,
        6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5, 10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0,
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3 };

    private static ulong Rotr(ulong x, int n) { return (x >> n) | (x << (64 - n)); }

    private static ulong ReadU64(byte[] b, int o)
    {
        ulong v = 0;
        for (int i = 7; i >= 0; i--) v = (v << 8) | b[o + i];
        return v;
    }

    private static void WriteU64(ulong v, byte[] b, int o)
    {
        for (int i = 0; i < 8; i++) { b[o + i] = (byte)v; v >>= 8; }
    }

    private static void B2G(ulong[] v, ulong[] m, int a, int b, int c, int d, int x, int y)
    {
        v[a] = v[a] + v[b] + m[x]; v[d] = Rotr(v[d] ^ v[a], 32);
        v[c] = v[c] + v[d]; v[b] = Rotr(v[b] ^ v[c], 24);
        v[a] = v[a] + v[b] + m[y]; v[d] = Rotr(v[d] ^ v[a], 16);
        v[c] = v[c] + v[d]; v[b] = Rotr(v[b] ^ v[c], 63);
    }

    /// <summary>BLAKE2b without key, output 1..64 bytes</summary>
    public static byte[] Blake2b(byte[] input, int outLen)
    {
        ulong[] h = (ulong[])IV.Clone();
        h[0] ^= 0x01010000UL ^ (ulong)outLen;
        ulong[] m = new ulong[16];
        ulong[] v = new ulong[16];
        int blocks = Math.Max(1, (input.Length + 127) / 128);
        byte[] block = new byte[128];
        for (int bi = 0; bi < blocks; bi++)
        {
            bool last = bi == blocks - 1;
            Array.Clear(block, 0, 128);
            int n = Math.Min(128, input.Length - bi * 128);
            if (n > 0) Buffer.BlockCopy(input, bi * 128, block, 0, n);
            for (int i = 0; i < 16; i++) m[i] = ReadU64(block, i * 8);
            ulong t = last ? (ulong)input.Length : (ulong)((bi + 1) * 128);
            for (int i = 0; i < 8; i++) { v[i] = h[i]; v[i + 8] = IV[i]; }
            v[12] ^= t;
            if (last) v[14] = ~v[14];
            for (int r = 0; r < 12; r++)
            {
                int s = r * 16;
                B2G(v, m, 0, 4, 8, 12, SIGMA[s], SIGMA[s + 1]);
                B2G(v, m, 1, 5, 9, 13, SIGMA[s + 2], SIGMA[s + 3]);
                B2G(v, m, 2, 6, 10, 14, SIGMA[s + 4], SIGMA[s + 5]);
                B2G(v, m, 3, 7, 11, 15, SIGMA[s + 6], SIGMA[s + 7]);
                B2G(v, m, 0, 5, 10, 15, SIGMA[s + 8], SIGMA[s + 9]);
                B2G(v, m, 1, 6, 11, 12, SIGMA[s + 10], SIGMA[s + 11]);
                B2G(v, m, 2, 7, 8, 13, SIGMA[s + 12], SIGMA[s + 13]);
                B2G(v, m, 3, 4, 9, 14, SIGMA[s + 14], SIGMA[s + 15]);
            }
            for (int i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
        }
        byte[] hb = new byte[64];
        for (int i = 0; i < 8; i++) WriteU64(h[i], hb, i * 8);
        byte[] outb = new byte[outLen];
        Buffer.BlockCopy(hb, 0, outb, 0, outLen);
        return outb;
    }

    private static byte[] Le32(int n) { return new byte[] { (byte)n, (byte)(n >> 8), (byte)(n >> 16), (byte)(n >> 24) }; }

    private static byte[] Concat(params byte[][] parts)
    {
        int len = 0;
        foreach (byte[] p in parts) len += p.Length;
        byte[] o = new byte[len];
        int off = 0;
        foreach (byte[] p in parts) { Buffer.BlockCopy(p, 0, o, off, p.Length); off += p.Length; }
        return o;
    }

    private static byte[] Hprime(byte[] input, int outLen)
    {
        byte[] x = Concat(Le32(outLen), input);
        if (outLen <= 64) return Blake2b(x, outLen);
        byte[] o = new byte[outLen];
        int r = (outLen + 31) / 32 - 2;
        byte[] vi = Blake2b(x, 64);
        Buffer.BlockCopy(vi, 0, o, 0, 32);
        for (int i = 1; i < r; i++) { vi = Blake2b(vi, 64); Buffer.BlockCopy(vi, 0, o, i * 32, 32); }
        byte[] lastPart = Blake2b(vi, outLen - 32 * r);
        Buffer.BlockCopy(lastPart, 0, o, r * 32, lastPart.Length);
        return o;
    }

    private static ulong Mul2(ulong a, ulong b) { return 2 * (a & 0xffffffffUL) * (b & 0xffffffffUL); }

    private static void GB(ulong[] v, int a, int b, int c, int d)
    {
        v[a] = v[a] + v[b] + Mul2(v[a], v[b]); v[d] = Rotr(v[d] ^ v[a], 32);
        v[c] = v[c] + v[d] + Mul2(v[c], v[d]); v[b] = Rotr(v[b] ^ v[c], 24);
        v[a] = v[a] + v[b] + Mul2(v[a], v[b]); v[d] = Rotr(v[d] ^ v[a], 16);
        v[c] = v[c] + v[d] + Mul2(v[c], v[d]); v[b] = Rotr(v[b] ^ v[c], 63);
    }

    private static readonly int[][] ROWS = BuildRows();
    private static readonly int[][] COLS = BuildCols();

    private static int[][] BuildRows()
    {
        int[][] r = new int[8][];
        for (int i = 0; i < 8; i++) { r[i] = new int[16]; for (int j = 0; j < 16; j++) r[i][j] = 16 * i + j; }
        return r;
    }

    private static int[][] BuildCols()
    {
        int[][] c = new int[8][];
        for (int i = 0; i < 8; i++)
        {
            c[i] = new int[16];
            for (int j = 0; j < 8; j++) { c[i][2 * j] = 2 * i + 16 * j; c[i][2 * j + 1] = 2 * i + 16 * j + 1; }
        }
        return c;
    }

    private static void P(ulong[] z, int[] idx, ulong[] v)
    {
        for (int i = 0; i < 16; i++) v[i] = z[idx[i]];
        GB(v, 0, 4, 8, 12); GB(v, 1, 5, 9, 13); GB(v, 2, 6, 10, 14); GB(v, 3, 7, 11, 15);
        GB(v, 0, 5, 10, 15); GB(v, 1, 6, 11, 12); GB(v, 2, 7, 8, 13); GB(v, 3, 4, 9, 14);
        for (int i = 0; i < 16; i++) z[idx[i]] = v[i];
    }

    // out = (withXor ? out ^ : ) P(X ^ Y) ^ (X ^ Y). Blocks are 128 words at offsets in mem (or separate arrays)
    private static void Fill(ulong[] xa, int xo, ulong[] ya, int yo, ulong[] oa, int oo, bool withXor, ulong[] r, ulong[] z, ulong[] v)
    {
        for (int i = 0; i < 128; i++) { r[i] = xa[xo + i] ^ ya[yo + i]; z[i] = r[i]; }
        for (int i = 0; i < 8; i++) P(z, ROWS[i], v);
        for (int i = 0; i < 8; i++) P(z, COLS[i], v);
        if (withXor) { for (int i = 0; i < 128; i++) oa[oo + i] ^= z[i] ^ r[i]; }
        else { for (int i = 0; i < 128; i++) oa[oo + i] = z[i] ^ r[i]; }
    }

    /// <summary>Argon2id. m in KiB, output 32 bytes (or tagLength)</summary>
    public static byte[] Hash(byte[] password, byte[] salt, int t, int m, int p)
    {
        return HashFull(password, salt, t, m, p, 32, new byte[0], new byte[0]);
    }

    public static byte[] HashFull(byte[] password, byte[] salt, int t, int m, int p, int tagLength, byte[] secret, byte[] ad)
    {
        int mPrime = 4 * p * (m / (4 * p));
        int q = mPrime / p;
        int seg = q / 4;
        byte[] h0 = Blake2b(Concat(Le32(p), Le32(tagLength), Le32(m), Le32(t), Le32(0x13), Le32(2),
            Le32(password.Length), password, Le32(salt.Length), salt, Le32(secret.Length), secret, Le32(ad.Length), ad), 64);
        ulong[] mem = new ulong[(long)mPrime * 128];
        for (int l = 0; l < p; l++)
        {
            for (int j = 0; j < 2; j++)
            {
                byte[] b = Hprime(Concat(h0, Le32(j), Le32(l)), 1024);
                int off = (l * q + j) * 128;
                for (int i = 0; i < 128; i++) mem[off + i] = ReadU64(b, i * 8);
            }
        }
        ulong[] r = new ulong[128], z = new ulong[128], v = new ulong[16];
        ulong[] zero = new ulong[128], input = new ulong[128], address = new ulong[128], tmp = new ulong[128];
        for (int pass = 0; pass < t; pass++)
        {
            for (int s = 0; s < 4; s++)
            {
                for (int l = 0; l < p; l++)
                {
                    bool dataIndependent = pass == 0 && s < 2;
                    int start = 0;
                    if (dataIndependent)
                    {
                        Array.Clear(input, 0, 128);
                        input[0] = (ulong)pass; input[1] = (ulong)l; input[2] = (ulong)s; input[3] = (ulong)mPrime;
                        input[4] = (ulong)t; input[5] = 2;
                    }
                    if (pass == 0 && s == 0)
                    {
                        start = 2;
                        if (dataIndependent) NextAddresses(input, zero, tmp, address, r, z, v);
                    }
                    int cur = l * q + s * seg + start;
                    int prev = cur % q == 0 ? cur + q - 1 : cur - 1;
                    for (int i = start; i < seg; i++, cur++, prev++)
                    {
                        if (cur % q == 1) prev = cur - 1;
                        ulong rand;
                        if (dataIndependent)
                        {
                            if (i % 128 == 0) NextAddresses(input, zero, tmp, address, r, z, v);
                            rand = address[i % 128];
                        }
                        else rand = mem[(long)prev * 128];
                        uint j1 = (uint)rand;
                        uint j2 = (uint)(rand >> 32);
                        int refLane = pass == 0 && s == 0 ? l : (int)(j2 % (uint)p);
                        bool sameLane = refLane == l;
                        long area;
                        if (pass == 0)
                        {
                            if (s == 0) area = i - 1;
                            else if (sameLane) area = s * seg + i - 1;
                            else area = s * seg + (i == 0 ? -1 : 0);
                        }
                        else if (sameLane) area = q - seg + i - 1;
                        else area = q - seg + (i == 0 ? -1 : 0);
                        ulong x = ((ulong)j1 * j1) >> 32;
                        ulong y = ((ulong)area * x) >> 32;
                        long rel = area - 1 - (long)y;
                        long startPos = pass != 0 && s != 3 ? (long)(s + 1) * seg : 0;
                        long refIndex = (startPos + rel) % q;
                        Fill(mem, prev * 128, mem, (int)((refLane * q + refIndex) * 128), mem, cur * 128, pass != 0, r, z, v);
                    }
                }
            }
        }
        ulong[] c = new ulong[128];
        Array.Copy(mem, (q - 1) * 128, c, 0, 128);
        for (int l = 1; l < p; l++) for (int i = 0; i < 128; i++) c[i] ^= mem[(l * q + q - 1) * 128 + i];
        byte[] cb = new byte[1024];
        for (int i = 0; i < 128; i++) WriteU64(c[i], cb, i * 8);
        return Hprime(cb, tagLength);
    }

    private static void NextAddresses(ulong[] input, ulong[] zero, ulong[] tmp, ulong[] address, ulong[] r, ulong[] z, ulong[] v)
    {
        input[6]++;
        Fill(zero, 0, input, 0, tmp, 0, false, r, z, v);
        Fill(zero, 0, tmp, 0, address, 0, false, r, z, v);
    }
}

/// <summary>Bitwarden key: Kind "legacy" (64-byte AES-CBC-HMAC, Raw) or "xaes" (v2 COSE key: K 32 bytes, Kid)</summary>
public sealed class KsKey
{
    public string Kind;
    public byte[] Raw;
    public byte[] K;
    public byte[] Kid;
}

/// <summary>CBOR map keeping insertion order (COSE headers)</summary>
public sealed class KsCborMap
{
    public readonly List<KeyValuePair<object, object>> Items = new List<KeyValuePair<object, object>>();
    public void Add(object k, object v) { Items.Add(new KeyValuePair<object, object>(k, v)); }
    public object Get(object k)
    {
        foreach (KeyValuePair<object, object> kv in Items) if (Equals(kv.Key, k)) return kv.Value;
        return null;
    }
}

/// <summary>
/// Bitwarden v2 encryption (EncString type 7 = COSE_Encrypt0), same rules as scripts/cose.js:
/// XAES-256-GCM (alg -70010, C2SP), protected {1 alg, 3 content type, 4 kid}, unprotected {5 iv 24 bytes},
/// AAD = Enc_structure("Encrypt0", protected, empty), utf8-padded content padded to a multiple of 32.
/// GCM is implemented here on AES-ECB because .NET Framework 4.8 has no AesGcm.
/// </summary>
public static class KsCose
{
    private const long ALG_XAES = -70010;
    private const long ALG_XCHACHA = -70000;
    private const string CT_UTF8 = "application/x.bitwarden.utf8-padded";
    private const string CT_LEGACY = "application/x.bitwarden.legacy-key";
    private const long COAP_COSE_KEY = 101;

    // ── AES / GCM ──────────────────────────────────────────
    private static ICryptoTransform Ecb(byte[] key)
    {
        Aes aes = Aes.Create();
        aes.Mode = CipherMode.ECB;
        aes.Padding = PaddingMode.None;
        aes.Key = key;
        return aes.CreateEncryptor();
    }

    private static byte[] Block(ICryptoTransform e, byte[] b)
    {
        byte[] o = new byte[16];
        e.TransformBlock(b, 0, 16, o, 0);
        return o;
    }

    // x = x * h in GF(2^128) (GCM bit order)
    private static void GfMul(byte[] x, byte[] h)
    {
        byte[] z = new byte[16];
        byte[] v = (byte[])h.Clone();
        for (int i = 0; i < 128; i++)
        {
            if (((x[i >> 3] >> (7 - (i & 7))) & 1) != 0) for (int k = 0; k < 16; k++) z[k] ^= v[k];
            bool lsb = (v[15] & 1) != 0;
            for (int k = 15; k > 0; k--) v[k] = (byte)((v[k] >> 1) | (v[k - 1] << 7));
            v[0] >>= 1;
            if (lsb) v[0] ^= 0xe1;
        }
        Buffer.BlockCopy(z, 0, x, 0, 16);
    }

    private static void GhashUpdate(byte[] y, byte[] h, byte[] data)
    {
        for (int off = 0; off < data.Length; off += 16)
        {
            int n = Math.Min(16, data.Length - off);
            for (int i = 0; i < n; i++) y[i] ^= data[off + i];
            GfMul(y, h);
        }
    }

    private static byte[] Ghash(byte[] h, byte[] aad, byte[] c)
    {
        byte[] y = new byte[16];
        GhashUpdate(y, h, aad);
        GhashUpdate(y, h, c);
        byte[] lens = new byte[16];
        ulong a = (ulong)aad.Length * 8, cl = (ulong)c.Length * 8;
        for (int i = 0; i < 8; i++) { lens[7 - i] = (byte)(a >> (8 * i)); lens[15 - i] = (byte)(cl >> (8 * i)); }
        for (int i = 0; i < 16; i++) y[i] ^= lens[i];
        GfMul(y, h);
        return y;
    }

    private static void Inc32(byte[] ctr)
    {
        for (int i = 15; i >= 12; i--) { if (++ctr[i] != 0) break; }
    }

    private static byte[] Ctr(ICryptoTransform e, byte[] j0, byte[] data)
    {
        byte[] ctr = (byte[])j0.Clone();
        byte[] o = new byte[data.Length];
        for (int off = 0; off < data.Length; off += 16)
        {
            Inc32(ctr);
            byte[] ks = Block(e, ctr);
            int n = Math.Min(16, data.Length - off);
            for (int i = 0; i < n; i++) o[off + i] = (byte)(data[off + i] ^ ks[i]);
        }
        return o;
    }

    private static byte[] J0(byte[] iv12)
    {
        byte[] j0 = new byte[16];
        Buffer.BlockCopy(iv12, 0, j0, 0, 12);
        j0[15] = 1;
        return j0;
    }

    public static byte[] GcmEncrypt(byte[] key, byte[] iv12, byte[] aad, byte[] pt, out byte[] tag)
    {
        using (ICryptoTransform e = Ecb(key))
        {
            byte[] h = Block(e, new byte[16]);
            byte[] j0 = J0(iv12);
            byte[] ct = Ctr(e, j0, pt);
            byte[] s = Ghash(h, aad, ct);
            byte[] ej = Block(e, j0);
            tag = new byte[16];
            for (int i = 0; i < 16; i++) tag[i] = (byte)(s[i] ^ ej[i]);
            return ct;
        }
    }

    public static byte[] GcmDecrypt(byte[] key, byte[] iv12, byte[] aad, byte[] ct, byte[] tag)
    {
        using (ICryptoTransform e = Ecb(key))
        {
            byte[] h = Block(e, new byte[16]);
            byte[] j0 = J0(iv12);
            byte[] s = Ghash(h, aad, ct);
            byte[] ej = Block(e, j0);
            int d = tag.Length == 16 ? 0 : 1;
            for (int i = 0; i < 16 && i < tag.Length; i++) d |= (s[i] ^ ej[i]) ^ tag[i];
            if (d != 0) throw new CryptographicException("암호문 검증(AES-GCM)에 실패했습니다");
            return Ctr(e, j0, ct);
        }
    }

    // XAES-256-GCM key/iv derivation (C2SP)
    public static void XaesDerive(byte[] key, byte[] nonce, out byte[] dk, out byte[] iv)
    {
        using (ICryptoTransform e = Ecb(key))
        {
            byte[] l = Block(e, new byte[16]);
            byte[] k1 = new byte[16];
            int carry = 0;
            for (int i = 15; i >= 0; i--) { k1[i] = (byte)((l[i] << 1) | carry); carry = l[i] >> 7; }
            if ((l[0] & 0x80) != 0) k1[15] ^= 0x87;
            dk = new byte[32];
            for (int n = 1; n <= 2; n++)
            {
                byte[] m = new byte[16];
                m[0] = 0; m[1] = (byte)n; m[2] = 0x58; m[3] = 0;
                Buffer.BlockCopy(nonce, 0, m, 4, 12);
                for (int i = 0; i < 16; i++) m[i] ^= k1[i];
                Buffer.BlockCopy(Block(e, m), 0, dk, (n - 1) * 16, 16);
            }
            iv = new byte[12];
            Buffer.BlockCopy(nonce, 12, iv, 0, 12);
        }
    }

    // ── CBOR subset ────────────────────────────────────────
    public static object CborDecode(byte[] b)
    {
        int pos = 0;
        object v = CborItem(b, ref pos);
        if (pos != b.Length) throw new FormatException("COSE(CBOR) 형식 오류");
        return v;
    }

    private static ulong CborLen(byte[] b, ref int pos, int info)
    {
        if (info < 24) return (ulong)info;
        int n = info == 24 ? 1 : info == 25 ? 2 : info == 26 ? 4 : info == 27 ? 8 : 0;
        if (n == 0 || pos + n > b.Length) throw new FormatException("COSE(CBOR) 형식 오류");
        ulong v = 0;
        for (int i = 0; i < n; i++) v = (v << 8) | b[pos++];
        return v;
    }

    private static object CborItem(byte[] b, ref int pos)
    {
        if (pos >= b.Length) throw new FormatException("COSE(CBOR) 형식 오류");
        int ib = b[pos++];
        int major = ib >> 5;
        ulong len = CborLen(b, ref pos, ib & 31);
        switch (major)
        {
            case 0: return (long)len;
            case 1: return -1 - (long)len;
            case 2:
            case 3:
                if (pos + (long)len > b.Length) throw new FormatException("COSE(CBOR) 형식 오류");
                byte[] s = new byte[len];
                Buffer.BlockCopy(b, pos, s, 0, (int)len);
                pos += (int)len;
                if (major == 2) return s;
                return new UTF8Encoding(false, true).GetString(s);
            case 4:
                List<object> a = new List<object>();
                for (ulong i = 0; i < len; i++) a.Add(CborItem(b, ref pos));
                return a;
            case 5:
                KsCborMap m = new KsCborMap();
                for (ulong i = 0; i < len; i++) { object k = CborItem(b, ref pos); m.Add(k, CborItem(b, ref pos)); }
                return m;
            case 6: return CborItem(b, ref pos);
        }
        throw new FormatException("COSE(CBOR) 형식 오류");
    }

    private static void CborHead(List<byte> o, int major, ulong n)
    {
        if (n < 24) o.Add((byte)((major << 5) | (int)n));
        else if (n < 0x100) { o.Add((byte)((major << 5) | 24)); o.Add((byte)n); }
        else if (n < 0x10000) { o.Add((byte)((major << 5) | 25)); o.Add((byte)(n >> 8)); o.Add((byte)n); }
        else { o.Add((byte)((major << 5) | 26)); o.Add((byte)(n >> 24)); o.Add((byte)(n >> 16)); o.Add((byte)(n >> 8)); o.Add((byte)n); }
    }

    private static void CborEnc(List<byte> o, object v)
    {
        if (v is long) { long n = (long)v; if (n >= 0) CborHead(o, 0, (ulong)n); else CborHead(o, 1, (ulong)(-1 - n)); return; }
        if (v is int) { CborEnc(o, (long)(int)v); return; }
        byte[] bs = v as byte[];
        if (bs != null) { CborHead(o, 2, (ulong)bs.Length); o.AddRange(bs); return; }
        string str = v as string;
        if (str != null) { byte[] u = Encoding.UTF8.GetBytes(str); CborHead(o, 3, (ulong)u.Length); o.AddRange(u); return; }
        List<object> a = v as List<object>;
        if (a != null) { CborHead(o, 4, (ulong)a.Count); foreach (object x in a) CborEnc(o, x); return; }
        KsCborMap m = v as KsCborMap;
        if (m != null) { CborHead(o, 5, (ulong)m.Items.Count); foreach (KeyValuePair<object, object> kv in m.Items) { CborEnc(o, kv.Key); CborEnc(o, kv.Value); } return; }
        throw new ArgumentException("CBOR 로 쓸 수 없는 값");
    }

    public static byte[] CborEncode(object v) { List<byte> o = new List<byte>(); CborEnc(o, v); return o.ToArray(); }

    // ── padding ────────────────────────────────────────────
    public static byte[] Pad(byte[] b, int minLength)
    {
        int n = Math.Max(1, minLength - b.Length);
        if (n > 255) throw new ArgumentException("덧붙임 길이 초과");
        byte[] o = new byte[Math.Max(minLength, b.Length + 1)];
        Buffer.BlockCopy(b, 0, o, 0, b.Length);
        for (int i = b.Length; i < o.Length; i++) o[i] = (byte)n;
        return o;
    }

    public static byte[] Unpad(byte[] b)
    {
        int n = b.Length > 0 ? b[b.Length - 1] : 0;
        if (n == 0 || n > b.Length) throw new FormatException("덧붙임 형식 오류");
        byte[] o = new byte[b.Length - n];
        Buffer.BlockCopy(b, 0, o, 0, o.Length);
        return o;
    }

    // ── keys ───────────────────────────────────────────────
    public static KsKey ParseKeyBytes(byte[] b)
    {
        if (b.Length == 64) { KsKey k = new KsKey(); k.Kind = "legacy"; k.Raw = b; return k; }
        if (b.Length > 64) return ParseCoseKey(Unpad(b));
        throw new FormatException("지원하지 않는 키 길이입니다 (" + b.Length + ")");
    }

    public static KsKey ParseCoseKey(byte[] b)
    {
        KsCborMap m = CborDecode(b) as KsCborMap;
        if (m == null || !Equals(m.Get(1L), 4L)) throw new FormatException("COSE 키 형식이 아닙니다");
        object alg = m.Get(3L);
        if (Equals(alg, ALG_XAES))
        {
            byte[] k = m.Get(-1L) as byte[];
            byte[] kid = m.Get(2L) as byte[];
            if (k == null || k.Length != 32 || kid == null) throw new FormatException("XAES-256-GCM 키 형식 오류");
            KsKey key = new KsKey(); key.Kind = "xaes"; key.K = k; key.Kid = kid;
            return key;
        }
        if (Equals(alg, ALG_XCHACHA)) throw new NotSupportedException("XChaCha20-Poly1305 키(Bitwarden v2)는 아직 지원하지 않습니다");
        throw new NotSupportedException("지원하지 않는 키 알고리즘입니다 (" + alg + ")");
    }

    private static byte[] EncStructure(byte[] prot)
    {
        List<object> a = new List<object>();
        a.Add("Encrypt0"); a.Add(prot); a.Add(new byte[0]);
        return CborEncode(a);
    }

    private static bool SameBytes(byte[] a, byte[] b)
    {
        if (a == null || b == null || a.Length != b.Length) return false;
        int d = 0;
        for (int i = 0; i < a.Length; i++) d |= a[i] ^ b[i];
        return d == 0;
    }

    /// <summary>"7.&lt;base64&gt;" decrypt. format: utf8 | cose-key | legacy-key | other content type</summary>
    public static byte[] Decrypt(string enc, KsKey key, out string format)
    {
        if (key == null || key.Kind != "xaes") throw new ArgumentException("형식 7 암호문에 맞지 않는 키입니다");
        List<object> msg = CborDecode(Convert.FromBase64String(enc.Substring(2))) as List<object>;
        if (msg == null || msg.Count != 3 || !(msg[0] is byte[]) || !(msg[2] is byte[])) throw new FormatException("COSE_Encrypt0 형식이 아닙니다");
        byte[] protBytes = (byte[])msg[0];
        KsCborMap prot = protBytes.Length > 0 ? CborDecode(protBytes) as KsCborMap : new KsCborMap();
        KsCborMap unprot = msg[1] as KsCborMap ?? new KsCborMap();
        object alg = prot.Get(1L);
        if (!Equals(alg, ALG_XAES)) throw new NotSupportedException("지원하지 않는 암호화 알고리즘입니다 (" + alg + ")");
        if (!SameBytes(prot.Get(4L) as byte[], key.Kid)) throw new CryptographicException("암호문의 키 ID 가 맞지 않습니다");
        byte[] nonce = unprot.Get(5L) as byte[];
        byte[] body = (byte[])msg[2];
        if (nonce == null || nonce.Length != 24 || body.Length < 16) throw new FormatException("COSE_Encrypt0 형식이 아닙니다");
        byte[] dk, iv;
        XaesDerive(key.K, nonce, out dk, out iv);
        byte[] ct = new byte[body.Length - 16], tag = new byte[16];
        Buffer.BlockCopy(body, 0, ct, 0, ct.Length);
        Buffer.BlockCopy(body, ct.Length, tag, 0, 16);
        byte[] plain = GcmDecrypt(dk, iv, EncStructure(protBytes), ct, tag);
        object ctype = prot.Get(3L);
        if (Equals(ctype, CT_UTF8)) { format = "utf8"; return Unpad(plain); }
        if (Equals(ctype, COAP_COSE_KEY)) { format = "cose-key"; return plain; }
        if (Equals(ctype, CT_LEGACY)) { format = "legacy-key"; return plain; }
        format = ctype == null ? "" : ctype.ToString();
        return plain;
    }

    private static string Encrypt(byte[] plain, KsKey key, object contentType)
    {
        KsCborMap prot = new KsCborMap();
        prot.Add(1L, ALG_XAES); prot.Add(3L, contentType); prot.Add(4L, key.Kid);
        byte[] protBytes = CborEncode(prot);
        byte[] nonce = new byte[24];
        using (RandomNumberGenerator rng = RandomNumberGenerator.Create()) rng.GetBytes(nonce);
        byte[] dk, iv, tag;
        XaesDerive(key.K, nonce, out dk, out iv);
        byte[] ct = GcmEncrypt(dk, iv, EncStructure(protBytes), plain, out tag);
        KsCborMap unprot = new KsCborMap();
        unprot.Add(5L, nonce);
        byte[] body = new byte[ct.Length + 16];
        Buffer.BlockCopy(ct, 0, body, 0, ct.Length);
        Buffer.BlockCopy(tag, 0, body, ct.Length, 16);
        List<object> msg = new List<object>();
        msg.Add(protBytes); msg.Add(unprot); msg.Add(body);
        return "7." + Convert.ToBase64String(CborEncode(msg));
    }

    /// <summary>Text as type 7 (utf8-padded)</summary>
    public static string EncryptText(string text, KsKey key)
    {
        byte[] b = Encoding.UTF8.GetBytes(text);
        return Encrypt(Pad(b, 32 * (1 + b.Length / 32)), key, CT_UTF8);
    }

    /// <summary>64-byte AES-CBC-HMAC key wrapped as type 7 (legacy-key)</summary>
    public static string WrapLegacyKey(byte[] raw, KsKey key) { return Encrypt(raw, key, CT_LEGACY); }
}

/// <summary>
/// 잠금(ks1:) 암호 기능. 리눅스 linux/lib/vault.js 와 같은 형식:
/// ks1: + base64(nonce 12 | 암호문 | 태그 16), AES-256-GCM, 추가 인증 데이터 = "agent-keyring/ks1" NUL 이름 NUL 사용자 NUL 웹사이트
/// </summary>
public static class KsLock
{
    public const string Head = "ks1:";

    private static byte[] Rand(int n)
    {
        byte[] b = new byte[n];
        using (RandomNumberGenerator r = RandomNumberGenerator.Create()) r.GetBytes(b);
        return b;
    }

    private static byte[] Aad(string name, string user, string site)
    {
        return Encoding.UTF8.GetBytes("agent-keyring/ks1\0" + name + "\0" + (user ?? "") + "\0" + (site ?? ""));
    }

    public static bool IsSealed(string s) { return s != null && s.StartsWith(Head, StringComparison.Ordinal); }

    public static string Seal(byte[] mk, string name, string user, string site, string pw)
    {
        byte[] plain = Encoding.UTF8.GetBytes(pw ?? "");
        try { return Head + Convert.ToBase64String(EncryptBytes(mk, Aad(name, user, site), plain)); }
        finally { Array.Clear(plain, 0, plain.Length); }
    }

    /// <summary>키 · 이름 · 사용자 · 웹사이트 중 하나라도 다르거나 값이 바뀌었으면 null</summary>
    public static string Open(byte[] mk, string name, string user, string site, string s)
    {
        if (!IsSealed(s)) return null;
        byte[] b;
        try { b = Convert.FromBase64String(s.Substring(Head.Length)); } catch (FormatException) { return null; }
        byte[] plain = DecryptBytes(mk, Aad(name, user, site), b);
        if (plain == null) return null;
        try { return Encoding.UTF8.GetString(plain); } finally { Array.Clear(plain, 0, plain.Length); }
    }

    /// <summary>nonce 12 | 암호문 | 태그 16</summary>
    public static byte[] EncryptBytes(byte[] key, byte[] aad, byte[] plain)
    {
        byte[] nonce = Rand(12), tag;
        byte[] ct = KsCose.GcmEncrypt(key, nonce, aad, plain, out tag);
        byte[] o = new byte[28 + ct.Length];
        Buffer.BlockCopy(nonce, 0, o, 0, 12);
        Buffer.BlockCopy(ct, 0, o, 12, ct.Length);
        Buffer.BlockCopy(tag, 0, o, 12 + ct.Length, 16);
        return o;
    }

    /// <summary>검증에 실패하면 null</summary>
    public static byte[] DecryptBytes(byte[] key, byte[] aad, byte[] b)
    {
        if (b == null || b.Length < 28) return null;
        byte[] nonce = new byte[12], tag = new byte[16], ct = new byte[b.Length - 28];
        Buffer.BlockCopy(b, 0, nonce, 0, 12);
        Buffer.BlockCopy(b, 12, ct, 0, ct.Length);
        Buffer.BlockCopy(b, 12 + ct.Length, tag, 0, 16);
        try { return KsCose.GcmDecrypt(key, nonce, aad, ct, tag); } catch (CryptographicException) { return null; }
    }

    /// <summary>HKDF-SHA256(소금 없음), 32바이트</summary>
    public static byte[] Hkdf(byte[] ikm, string info)
    {
        byte[] prk, i = Encoding.UTF8.GetBytes(info), t = new byte[i.Length + 1];
        using (HMACSHA256 h = new HMACSHA256(new byte[32])) prk = h.ComputeHash(ikm);
        Buffer.BlockCopy(i, 0, t, 0, i.Length);
        t[i.Length] = 1;
        using (HMACSHA256 h = new HMACSHA256(prk)) return h.ComputeHash(t);
    }

    /// <summary>HKDF-SHA256(소금 있음, 빈 소금은 0 32바이트와 같음), 32바이트. 폰 응답 키(소금 = 요청 ID)에 쓴다</summary>
    public static byte[] Hkdf(byte[] ikm, byte[] salt, string info)
    {
        byte[] prk, i = Encoding.UTF8.GetBytes(info), t = new byte[i.Length + 1];
        using (HMACSHA256 h = new HMACSHA256(salt != null && salt.Length > 0 ? salt : new byte[32])) prk = h.ComputeHash(ikm);
        Buffer.BlockCopy(i, 0, t, 0, i.Length);
        t[i.Length] = 1;
        try { using (HMACSHA256 h = new HMACSHA256(prk)) return h.ComputeHash(t); }
        finally { Array.Clear(prk, 0, prk.Length); }
    }

    /// <summary>AES-256-GCM 암호문(끝 16바이트가 태그)을 푼다. 검증에 실패하면 null</summary>
    public static byte[] GcmOpen(byte[] key, byte[] iv12, byte[] aad, byte[] ctTag)
    {
        if (key == null || key.Length != 32 || iv12 == null || iv12.Length != 12 || ctTag == null || ctTag.Length < 16) return null;
        byte[] ct = new byte[ctTag.Length - 16], tag = new byte[16];
        Buffer.BlockCopy(ctTag, 0, ct, 0, ct.Length);
        Buffer.BlockCopy(ctTag, ct.Length, tag, 0, 16);
        try { return KsCose.GcmDecrypt(key, iv12, aad ?? new byte[0], ct, tag); } catch (CryptographicException) { return null; }
    }
}

/// <summary>
/// 폰 승인의 일회용 키 교환(ECDH P-256). 승인 페이지(docs/keyring/crypto.js, WebCrypto)와 macOS · 리눅스와 같다.
/// .NET Framework 4.8 에는 원시 공유 비밀을 내는 ECDH API 가 없어 System.Numerics.BigInteger 로 직접 계산한다(요청마다 한 번, 수십 ms).
/// 비밀 키는 32바이트 빅 엔디언, 공개 키는 압축하지 않은 65바이트(04 | X | Y)
/// </summary>
public static class KsP256
{
    private static readonly System.Numerics.BigInteger P = Hex("FFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF");
    private static readonly System.Numerics.BigInteger N = Hex("FFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551");
    private static readonly System.Numerics.BigInteger B = Hex("5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B");
    private static readonly System.Numerics.BigInteger Gx = Hex("6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296");
    private static readonly System.Numerics.BigInteger Gy = Hex("4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5");

    private static System.Numerics.BigInteger Hex(string h) { return System.Numerics.BigInteger.Parse("0" + h, System.Globalization.NumberStyles.HexNumber); }

    private static System.Numerics.BigInteger FromBytes(byte[] b, int off, int len)
    {
        byte[] le = new byte[len + 1];
        for (int i = 0; i < len; i++) le[i] = b[off + len - 1 - i];
        try { return new System.Numerics.BigInteger(le); } finally { Array.Clear(le, 0, le.Length); }
    }

    private static byte[] ToBytes(System.Numerics.BigInteger v)
    {
        byte[] le = v.ToByteArray();
        byte[] o = new byte[32];
        for (int i = 0; i < 32 && i < le.Length; i++) o[31 - i] = le[i];
        Array.Clear(le, 0, le.Length);
        return o;
    }

    private static System.Numerics.BigInteger Mod(System.Numerics.BigInteger a) { a %= P; return a.Sign < 0 ? a + P : a; }
    private static System.Numerics.BigInteger Inv(System.Numerics.BigInteger a) { return System.Numerics.BigInteger.ModPow(Mod(a), P - 2, P); }

    // 아핀 좌표 점 더하기 · 두 배. 무한원점은 inf = true
    private static void Add(ref System.Numerics.BigInteger x1, ref System.Numerics.BigInteger y1, ref bool inf1, System.Numerics.BigInteger x2, System.Numerics.BigInteger y2, bool inf2)
    {
        if (inf2) return;
        if (inf1) { x1 = x2; y1 = y2; inf1 = false; return; }
        System.Numerics.BigInteger l;
        if (x1 == x2)
        {
            if (Mod(y1 + y2).IsZero) { inf1 = true; return; }
            l = Mod((3 * x1 * x1 - 3) * Inv(2 * y1));
        }
        else l = Mod((y2 - y1) * Inv(x2 - x1));
        System.Numerics.BigInteger x3 = Mod(l * l - x1 - x2);
        y1 = Mod(l * (x1 - x3) - y1);
        x1 = x3;
    }

    private static void Mul(System.Numerics.BigInteger k, System.Numerics.BigInteger px, System.Numerics.BigInteger py, out System.Numerics.BigInteger rx, out System.Numerics.BigInteger ry, out bool rinf)
    {
        rx = 0; ry = 0; rinf = true;
        System.Numerics.BigInteger ax = px, ay = py;
        bool ainf = false;
        while (!k.IsZero)
        {
            if (!k.IsEven) Add(ref rx, ref ry, ref rinf, ax, ay, ainf);
            System.Numerics.BigInteger dx = ax, dy = ay;
            Add(ref ax, ref ay, ref ainf, dx, dy, ainf);
            k >>= 1;
        }
    }

    private static bool OnCurve(System.Numerics.BigInteger x, System.Numerics.BigInteger y)
    {
        if (x.Sign < 0 || x >= P || y.Sign < 0 || y >= P) return false;
        return Mod(y * y) == Mod(x * x * x - 3 * x + B);
    }

    /// <summary>새 일회용 키. d: 비밀 키 32바이트, pub: 공개 키 65바이트</summary>
    public static void NewKey(out byte[] d, out byte[] pub)
    {
        using (RandomNumberGenerator r = RandomNumberGenerator.Create())
        {
            while (true)
            {
                byte[] b = new byte[32];
                r.GetBytes(b);
                System.Numerics.BigInteger k = FromBytes(b, 0, 32);
                if (k.Sign > 0 && k < N) { d = b; pub = Public(d); return; }
                Array.Clear(b, 0, b.Length);
            }
        }
    }

    /// <summary>비밀 키의 공개 키(65바이트). 비밀 키가 범위를 벗어나면 예외</summary>
    public static byte[] Public(byte[] d)
    {
        if (d == null || d.Length != 32) throw new CryptographicException("P-256 비밀 키 길이 오류");
        System.Numerics.BigInteger k = FromBytes(d, 0, 32), x, y;
        bool inf;
        if (k.Sign <= 0 || k >= N) throw new CryptographicException("P-256 비밀 키 범위 오류");
        Mul(k, Gx, Gy, out x, out y, out inf);
        byte[] o = new byte[65];
        o[0] = 4;
        Buffer.BlockCopy(ToBytes(x), 0, o, 1, 32);
        Buffer.BlockCopy(ToBytes(y), 0, o, 33, 32);
        return o;
    }

    /// <summary>공유 비밀(X 좌표 32바이트, WebCrypto deriveBits 256 과 같음). 상대 공개 키가 곡선 위의 점이 아니면 null</summary>
    public static byte[] Shared(byte[] d, byte[] peer)
    {
        if (d == null || d.Length != 32 || peer == null || peer.Length != 65 || peer[0] != 4) return null;
        System.Numerics.BigInteger px = FromBytes(peer, 1, 32), py = FromBytes(peer, 33, 32);
        if (!OnCurve(px, py)) return null;
        System.Numerics.BigInteger k = FromBytes(d, 0, 32), x, y;
        bool inf;
        if (k.Sign <= 0 || k >= N) return null;
        Mul(k, px, py, out x, out y, out inf);
        if (inf) return null;
        return ToBytes(x);
    }
}

/// <summary>
/// 폰 승인 중계(Piping Server) 받기. 받는 쪽 연결은 보내는 쪽이 올 때까지 기다리고, 중계가 얼마 뒤 끊으면 부르는 쪽이 다시 건다
/// </summary>
public static class KsRelay
{
    private static HttpClient client;

    /// <summary>GET 한 번. 200 이고 본문이 1 ~ max 바이트면 본문, 아니면(시간 초과 · 연결 실패 포함) null</summary>
    public static byte[] Get(string url, int timeoutSec, int max)
    {
        if (client == null)
        {
#pragma warning disable SYSLIB0014
            try { ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12 | (SecurityProtocolType)12288; }
            catch { ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12; }
#pragma warning restore SYSLIB0014
            var handler = new HttpClientHandler();
            handler.UseCookies = false;
            client = new HttpClient(handler);
            client.Timeout = System.Threading.Timeout.InfiniteTimeSpan;
        }
        using (var cts = new System.Threading.CancellationTokenSource(TimeSpan.FromSeconds(Math.Max(1, timeoutSec))))
        {
            try
            {
                var res = client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, cts.Token).GetAwaiter().GetResult();
                if ((int)res.StatusCode != 200) return null;
                var s = res.Content.ReadAsStreamAsync().GetAwaiter().GetResult();
                var ms = new System.IO.MemoryStream();
                byte[] buf = new byte[8192];
                while (true)
                {
                    var t = s.ReadAsync(buf, 0, buf.Length, cts.Token);
                    int n = t.GetAwaiter().GetResult();
                    if (n <= 0) break;
                    ms.Write(buf, 0, n);
                    if (ms.Length > max) return null;
                }
                return ms.Length > 0 ? ms.ToArray() : null;
            }
            catch (Exception) { return null; }
        }
    }
}

/// <summary>
/// QR 코드(바이트 방식, 오류 정정 L, 버전 1 ~ 20). 폰 승인 링크를 셋업 창 · 등록 창에 그리는 데 쓴다.
/// Project Nayuki 의 QR 코드 생성기(MIT) 순서를 따른다. 마스크는 벌점이 가장 낮은 것
/// </summary>
public static class KsQr
{
    private static readonly int[] EccPerBlock = { -1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28 };
    private static readonly int[] NumBlocks = { -1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8 };

    private static int RawModules(int ver)
    {
        int r = (16 * ver + 128) * ver + 64;
        if (ver >= 2)
        {
            int na = ver / 7 + 2;
            r -= (25 * na - 10) * na - 55;
            if (ver >= 7) r -= 36;
        }
        return r;
    }

    private static int DataCodewords(int ver) { return RawModules(ver) / 8 - EccPerBlock[ver] * NumBlocks[ver]; }

    private static int RsMul(int x, int y)
    {
        int z = 0;
        for (int i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >> 7) * 0x11D); z ^= ((y >> i) & 1) * x; }
        return z;
    }

    private static byte[] RsDivisor(int degree)
    {
        byte[] r = new byte[degree];
        r[degree - 1] = 1;
        int root = 1;
        for (int i = 0; i < degree; i++)
        {
            for (int j = 0; j < r.Length; j++)
            {
                r[j] = (byte)RsMul(r[j], root);
                if (j + 1 < r.Length) r[j] ^= r[j + 1];
            }
            root = RsMul(root, 2);
        }
        return r;
    }

    private static byte[] RsRemainder(byte[] data, byte[] div)
    {
        byte[] r = new byte[div.Length];
        foreach (byte b in data)
        {
            int f = (b ^ r[0]) & 0xFF;
            Buffer.BlockCopy(r, 1, r, 0, r.Length - 1);
            r[r.Length - 1] = 0;
            for (int i = 0; i < r.Length; i++) r[i] ^= (byte)RsMul(div[i], f);
        }
        return r;
    }

    private static int[] AlignPositions(int ver)
    {
        if (ver == 1) return new int[0];
        int na = ver / 7 + 2;
        int step = (ver * 4 + na * 2 + 1) / (na * 2 - 2) * 2;
        int[] r = new int[na];
        r[0] = 6;
        for (int i = na - 1, pos = ver * 4 + 10; i >= 1; i--, pos -= step) r[i] = pos;
        return r;
    }

    private sealed class Grid
    {
        public int Size;
        public bool[,] M;
        public bool[,] F;
        public Grid(int size) { Size = size; M = new bool[size, size]; F = new bool[size, size]; }
        public void Set(int x, int y, bool dark) { M[y, x] = dark; F[y, x] = true; }
    }

    private static void Finder(Grid g, int x, int y)
    {
        for (int dy = -4; dy <= 4; dy++)
            for (int dx = -4; dx <= 4; dx++)
            {
                int d = Math.Max(Math.Abs(dx), Math.Abs(dy)), xx = x + dx, yy = y + dy;
                if (xx >= 0 && xx < g.Size && yy >= 0 && yy < g.Size) g.Set(xx, yy, d != 2 && d != 4);
            }
    }

    private static void Format(Grid g, int mask)
    {
        int data = (1 << 3) | mask; // 오류 정정 L 의 형식 비트는 01
        int rem = data;
        for (int i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
        int bits = ((data << 10) | rem) ^ 0x5412;
        int s = g.Size;
        for (int i = 0; i <= 5; i++) g.Set(8, i, ((bits >> i) & 1) != 0);
        g.Set(8, 7, ((bits >> 6) & 1) != 0);
        g.Set(8, 8, ((bits >> 7) & 1) != 0);
        g.Set(7, 8, ((bits >> 8) & 1) != 0);
        for (int i = 9; i < 15; i++) g.Set(14 - i, 8, ((bits >> i) & 1) != 0);
        for (int i = 0; i < 8; i++) g.Set(s - 1 - i, 8, ((bits >> i) & 1) != 0);
        for (int i = 8; i < 15; i++) g.Set(8, s - 15 + i, ((bits >> i) & 1) != 0);
        g.Set(8, s - 8, true);
    }

    private static Grid Base(int ver)
    {
        Grid g = new Grid(ver * 4 + 17);
        int s = g.Size;
        for (int i = 0; i < s; i++) { g.Set(6, i, i % 2 == 0); g.Set(i, 6, i % 2 == 0); }
        Finder(g, 3, 3);
        Finder(g, s - 4, 3);
        Finder(g, 3, s - 4);
        int[] ap = AlignPositions(ver);
        for (int i = 0; i < ap.Length; i++)
            for (int j = 0; j < ap.Length; j++)
            {
                if ((i == 0 && j == 0) || (i == 0 && j == ap.Length - 1) || (i == ap.Length - 1 && j == 0)) continue;
                for (int dy = -2; dy <= 2; dy++)
                    for (int dx = -2; dx <= 2; dx++) g.Set(ap[i] + dx, ap[j] + dy, Math.Max(Math.Abs(dx), Math.Abs(dy)) != 1);
            }
        Format(g, 0);
        if (ver >= 7)
        {
            int rem = ver;
            for (int i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1F25);
            long bits = ((long)ver << 12) | (long)rem;
            for (int i = 0; i < 18; i++)
            {
                bool bit = ((bits >> i) & 1) != 0;
                int a = s - 11 + i % 3, b = i / 3;
                g.Set(a, b, bit);
                g.Set(b, a, bit);
            }
        }
        return g;
    }

    private static bool MaskBit(int m, int x, int y)
    {
        switch (m)
        {
            case 0: return (x + y) % 2 == 0;
            case 1: return y % 2 == 0;
            case 2: return x % 3 == 0;
            case 3: return (x + y) % 3 == 0;
            case 4: return (x / 3 + y / 2) % 2 == 0;
            case 5: return x * y % 2 + x * y % 3 == 0;
            case 6: return (x * y % 2 + x * y % 3) % 2 == 0;
            default: return ((x + y) % 2 + x * y % 3) % 2 == 0;
        }
    }

    // 벌점(간이): 같은 색 5칸 이상 줄, 2x2 같은 색, 어두운 칸 비율
    private static int Penalty(bool[,] m, int s)
    {
        int p = 0, dark = 0;
        for (int y = 0; y < s; y++)
        {
            for (int pass = 0; pass < 2; pass++)
            {
                int run = 1;
                for (int x = 1; x < s; x++)
                {
                    bool a = pass == 0 ? m[y, x] : m[x, y], b = pass == 0 ? m[y, x - 1] : m[x - 1, y];
                    if (a == b) { run++; if (run == 5) p += 3; else if (run > 5) p++; }
                    else run = 1;
                }
            }
            for (int x = 0; x < s; x++)
            {
                if (m[y, x]) dark++;
                if (x + 1 < s && y + 1 < s && m[y, x] == m[y, x + 1] && m[y, x] == m[y + 1, x] && m[y, x] == m[y + 1, x + 1]) p += 3;
            }
        }
        int total = s * s;
        int k = (Math.Abs(dark * 20 - total * 10) + total - 1) / total - 1;
        if (k > 0) p += k * 10;
        return p;
    }

    /// <summary>모듈 표(true = 어두운 칸, [행, 열]). 버전 20 에 들어가지 않으면 null</summary>
    public static bool[,] Encode(string text)
    {
        byte[] data = Encoding.UTF8.GetBytes(text ?? "");
        int ver = 1;
        for (; ver <= 20; ver++)
        {
            int bits = 4 + (ver < 10 ? 8 : 16) + data.Length * 8;
            if (bits <= DataCodewords(ver) * 8) break;
        }
        if (ver > 20) return null;
        int cap = DataCodewords(ver);
        List<bool> bb = new List<bool>();
        Action<int, int> put = delegate(int v, int n) { for (int i = n - 1; i >= 0; i--) bb.Add(((v >> i) & 1) != 0); };
        put(4, 4);
        put(data.Length, ver < 10 ? 8 : 16);
        foreach (byte b in data) put(b, 8);
        put(0, Math.Min(4, cap * 8 - bb.Count));
        put(0, (8 - bb.Count % 8) % 8);
        for (int pad = 0xEC; bb.Count < cap * 8; pad ^= 0xEC ^ 0x11) put(pad, 8);
        byte[] dc = new byte[cap];
        for (int i = 0; i < bb.Count; i++) if (bb[i]) dc[i >> 3] |= (byte)(0x80 >> (i & 7));

        int nb = NumBlocks[ver], ecl = EccPerBlock[ver], raw = RawModules(ver) / 8;
        int nShort = nb - raw % nb, shortLen = raw / nb;
        byte[] div = RsDivisor(ecl);
        byte[][] blocks = new byte[nb][];
        for (int i = 0, k = 0; i < nb; i++)
        {
            int len = shortLen - ecl + (i < nShort ? 0 : 1);
            byte[] dat = new byte[len];
            Buffer.BlockCopy(dc, k, dat, 0, len);
            k += len;
            byte[] blk = new byte[shortLen + 1];
            Buffer.BlockCopy(dat, 0, blk, 0, len);
            byte[] ecc = RsRemainder(dat, div);
            Buffer.BlockCopy(ecc, 0, blk, blk.Length - ecl, ecl);
            blocks[i] = blk;
        }
        byte[] all = new byte[raw];
        for (int i = 0, k = 0; i < blocks[0].Length; i++)
            for (int j = 0; j < nb; j++)
                if (i != shortLen - ecl || j >= nShort) all[k++] = blocks[j][i];

        Grid g = Base(ver);
        int s = g.Size, bit = 0;
        for (int right = s - 1; right >= 1; right -= 2)
        {
            if (right == 6) right = 5;
            for (int vert = 0; vert < s; vert++)
                for (int j = 0; j < 2; j++)
                {
                    int x = right - j;
                    bool up = ((right + 1) & 2) == 0;
                    int y = up ? s - 1 - vert : vert;
                    if (!g.F[y, x] && bit < all.Length * 8) { g.M[y, x] = ((all[bit >> 3] >> (7 - (bit & 7))) & 1) != 0; bit++; }
                }
        }
        bool[,] best = null;
        int bestP = int.MaxValue;
        for (int m = 0; m < 8; m++)
        {
            Grid t = new Grid(s);
            Array.Copy(g.M, t.M, g.M.Length);
            Array.Copy(g.F, t.F, g.F.Length);
            for (int y = 0; y < s; y++)
                for (int x = 0; x < s; x++)
                    if (!t.F[y, x] && MaskBit(m, x, y)) t.M[y, x] = !t.M[y, x];
            Format(t, m);
            int p = Penalty(t.M, s);
            if (p < bestP) { bestP = p; best = t.M; }
        }
        return best;
    }
}

/// <summary>
/// Windows Hello 창을 앞으로 가져오기. 상주 프로그램은 화면에 창이 없어 Hello 창이 다른 창 뒤에 뜰 수 있다.
/// </summary>
public static class KsWin
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] private static extern bool DestroyIcon(IntPtr h);

    /// <summary>창을 찾아 앞에 두었으면(이미 앞이면) true</summary>
    public static bool FocusHello()
    {
        IntPtr h = FindWindow("Credential Dialog Xaml Host", null);
        if (h == IntPtr.Zero) return false;
        if (GetForegroundWindow() == h) return true;
        // Windows 는 배경 프로그램의 창 전환을 막는다. Alt 를 한 번 눌렀다 떼면 허용된다
        keybd_event(0x12, 0, 0, UIntPtr.Zero);
        keybd_event(0x12, 0, 2, UIntPtr.Zero);
        SetForegroundWindow(h);
        return GetForegroundWindow() == h;
    }

    public static void FreeIcon(IntPtr h) { try { DestroyIcon(h); } catch (Exception) { } }

    [DllImport("kernel32.dll")] private static extern ushort GetUserDefaultUILanguage();
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern int LCIDToLocaleName(uint lcid, StringBuilder name, int size, uint flags);

    /// <summary>
    /// 사용자의 Windows 표시 언어 이름(예: ko-KR). 알 수 없으면 빈 문자열.
    /// CurrentUICulture · GetUserPreferredUILanguages 는 프로세스마다 다를 수 있다
    /// (실측: 한국어 Windows 의 powershell.exe 5.1 에서 en-US, pwsh 7 에서는 ko-KR). GetUserDefaultUILanguage 는 둘 다 ko-KR
    /// </summary>
    public static string UiLanguage()
    {
        try
        {
            ushort id = GetUserDefaultUILanguage();
            if (id == 0) return "";
            StringBuilder b = new StringBuilder(85);
            return LCIDToLocaleName(id, b, b.Capacity, 0) > 0 ? b.ToString() : "";
        }
        catch (Exception) { return ""; }
    }
}
