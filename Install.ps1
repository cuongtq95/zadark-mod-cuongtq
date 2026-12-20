param(
    [string]$ZaloRoot = (Join-Path $env:LOCALAPPDATA 'Programs\Zalo'),
    [string]$Version = '',
    [switch]$CheckOnly,
    [switch]$NoRelaunch,
    [switch]$Uninstall,
    [switch]$ForceDotNet
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$utf8 = [System.Text.UTF8Encoding]::new($false, $true)
$payload = Join-Path $PSScriptRoot 'payload'
$asarPatch = Join-Path $PSScriptRoot 'asar-patch.js'
$bundledZaDarkDir = Join-Path $payload 'zadark'
$bundledZaDarkVersion = '26.4'
$files = @(
    'zadark-compact-preload.js', 'zadark-custom-main.js', 'zadark-custom.css',
    'zadark-custom.js', 'zadark-work-export.js'
)
$script:ProgressShown = $false
$script:ProgressLastWidth = 0

function Show-InstallProgress([int]$Percent, [string]$Status) {
    if ($CheckOnly) { return }
    $pct = [Math]::Max(0, [Math]::Min(100, $Percent))
    $width = 24
    $filled = [int][Math]::Floor(($pct / 100.0) * $width)
    $empty = $width - $filled
    $bar = ('█' * $filled) + ('░' * $empty)
    $line = "[$bar] $($pct.ToString().PadLeft(3))% | $Status"
    $padLen = [Math]::Max(76, $script:ProgressLastWidth)
    if ($line.Length -lt $padLen) {
        $line = $line.PadRight($padLen, ' ')
    } else {
        $script:ProgressLastWidth = $line.Length
    }
    Write-Host -NoNewline "`r$line"
    $script:ProgressShown = $true
}

function Complete-InstallProgress([string]$Status = 'Hoàn tất cài đặt!') {
    if ($CheckOnly) { return }
    Show-InstallProgress 100 $Status
    Write-Host ''
    $script:ProgressShown = $false
    $script:ProgressLastWidth = 0
}

function Insert-Once([string]$Text, [string]$Marker, [string]$Insertion) {
    $first = $Text.IndexOf($Marker, [StringComparison]::Ordinal)
    if ($first -lt 0 -or $first -ne $Text.LastIndexOf($Marker, [StringComparison]::Ordinal)) {
        throw "Không nhận diện được điểm tích hợp trong tệp: $Marker"
    }
    return $Text.Insert($first, $Insertion)
}

function Remove-Exact([string]$Text, [string]$Needle) {
    if (!$Text -or !$Needle) { return $Text }
    return $Text.Replace($Needle, '')
}

function Add-HtmlAttrIfMissing([string]$Html, [string]$TagName, [string]$AttrName, [string]$AttrValue) {
    $pattern = "<$TagName\b([^>]*)>"
    $re = [regex]::new($pattern, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
    return $re.Replace($Html, {
        param($m)
        $attrs = $m.Groups[1].Value
        if ($attrs -match "\b$([regex]::Escape($AttrName))\s*=") {
            return $m.Value
        }
        return "<$TagName$attrs $AttrName=""$AttrValue"">"
    }, 1)
}

function Add-BodyClasses([string]$Html, [string[]]$Classes) {
    $re = [regex]::new('<body\b([^>]*)>', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
    return $re.Replace($Html, {
        param($m)
        $attrs = $m.Groups[1].Value
        if ($attrs -match '\bclass\s*=\s*"([^"]*)"') {
            $existing = $Matches[1]
            $tokens = @($existing -split '\s+' | Where-Object { $_ })
            foreach ($cls in $Classes) {
                if ($tokens -notcontains $cls) { $tokens += $cls }
            }
            $newClassAttr = 'class="' + ($tokens -join ' ') + '"'
            $updatedAttrs = [regex]::Replace($attrs, '\bclass\s*=\s*"[^"]*"', $newClassAttr, 1)
            return "<body$updatedAttrs>"
        }
        $joined = ($Classes -join ' ')
        return "<body$attrs class=""$joined"">"
    }, 1)
}

function Add-CspDirectiveSource([string]$Html, [string]$Directive, [string]$Source) {
    $re = [regex]::new('(<meta\b[^>]*http-equiv\s*=\s*"Content-Security-Policy"[^>]*content\s*=\s*")([^"]*)(")', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
    return $re.Replace($Html, {
        param($m)
        $prefix = $m.Groups[1].Value
        $csp = $m.Groups[2].Value
        $suffix = $m.Groups[3].Value
        $dirPattern = "(?i)(\b$([regex]::Escape($Directive))\s+[^;]*)"
        $updatedCsp = [regex]::Replace($csp, $dirPattern, {
            param($dm)
            $val = $dm.Groups[1].Value
            if ($val.IndexOf($Source, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
                return $val
            }
            return ($val.TrimEnd() + ' ' + $Source)
        }, 1)
        return $prefix + $updatedCsp + $suffix
    }, 1)
}

function Append-TagsBeforeMarker([string]$Html, [string]$Marker, [string[]]$Tags) {
    $toInsert = ''
    foreach ($tag in $Tags) {
        if (!$Html.Contains($tag)) {
            $toInsert += $tag
        }
    }
    if ($toInsert) {
        return Insert-Once $Html $Marker $toInsert
    }
    return $Html
}

function Get-Sha256([string]$Path) {
    $hasher = [System.Security.Cryptography.SHA256]::Create()
    $stream = $null
    try {
        $stream = [IO.File]::OpenRead($Path)
        return [Convert]::ToBase64String($hasher.ComputeHash($stream))
    } finally {
        if ($null -ne $stream) { $stream.Dispose() }
        $hasher.Dispose()
    }
}

function Get-AsarPolicy([string]$ExePath, [string]$Archive) {
    if (!(Test-Path -LiteralPath $ExePath -PathType Leaf)) {
        throw "Thiếu tệp chương trình để kiểm tra tương thích: $ExePath"
    }
    if (!('ZdcResourceReader' -as [type])) {
        Add-Type -TypeDefinition @"
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class ZdcResourceReader {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr LoadLibraryEx(string file, IntPtr reserved, uint flags);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr FindResource(IntPtr module, string name, string type);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern uint SizeofResource(IntPtr module, IntPtr resource);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern IntPtr LoadResource(IntPtr module, IntPtr resource);
    [DllImport("kernel32.dll")]
    static extern IntPtr LockResource(IntPtr resource);
    [DllImport("kernel32.dll")]
    static extern bool FreeLibrary(IntPtr module);

    public static string Read(string file) {
        // LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE: never run application code.
        IntPtr module = LoadLibraryEx(file, IntPtr.Zero, 0x22);
        if (module == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        try {
            IntPtr info = FindResource(module, "ElectronAsar", "Integrity");
            if (info == IntPtr.Zero) {
                int error = Marshal.GetLastWin32Error();
                if (error == 1813 || error == 1814) return null;
                throw new Win32Exception(error);
            }
            uint size = SizeofResource(module, info);
            if (size == 0 || size > 1048576) throw new InvalidOperationException("Invalid integrity resource.");
            IntPtr data = LockResource(LoadResource(module, info));
            if (data == IntPtr.Zero) throw new InvalidOperationException("Cannot read integrity resource.");
            byte[] bytes = new byte[size];
            Marshal.Copy(data, bytes, 0, bytes.Length);
            return Encoding.UTF8.GetString(bytes).TrimEnd('\0');
        } finally { FreeLibrary(module); }
    }
}
"@
    }
    $raw = [ZdcResourceReader]::Read($ExePath)
    if ($null -eq $raw) { return 'NoResource' }
    return Test-ArchiveMetadata $raw $Archive
}

function Test-ArchiveMetadata([string]$Raw, [string]$Archive) {
    if ([string]::IsNullOrWhiteSpace($Raw)) { return 'Unknown' }
    if (!(Test-Path -LiteralPath $Archive -PathType Leaf)) { return 'Mismatch' }
    $metadata = $Raw | ConvertFrom-Json
    $entries = @($metadata | Where-Object { ([string]$_.file).Replace('/', '\') -ieq 'resources\app.asar' })
    if ($entries.Count -ne 1 -or $entries[0].alg -ne 'SHA256') { return 'Unknown' }
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($Archive))
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $reader.BaseStream.Position = 12
        $length = $reader.ReadUInt32()
        if (!$length -or $length -gt 67108864) { return 'Unknown' }
        $header = $reader.ReadBytes($length)
        if ($header.Length -ne $length) { return 'Mismatch' }
        $actual = [BitConverter]::ToString($sha.ComputeHash($header)).Replace('-', '')
        if ($actual -ne $entries[0].value) { return 'Mismatch' }
        return 'Protected'
    } finally {
        $reader.Dispose()
        $sha.Dispose()
    }
}

function Assert-SetupTarget([string]$ExePath, [string]$Archive, [string]$ExpectedExeHash) {
    if ((Get-Sha256 $ExePath) -ne $ExpectedExeHash -or (Get-AsarPolicy $ExePath $Archive) -ne 'NoResource') {
        throw 'Zalo đã thay đổi trong khi chuẩn bị. Hãy kiểm tra lại trước khi cài.'
    }
}

function Resolve-ZaloVersion([string]$Root, [string]$RequestedVersion) {
    if ($RequestedVersion) {
        return $RequestedVersion
    }
    if (!(Test-Path -LiteralPath $Root -PathType Container)) {
        throw "Không tìm thấy thư mục Zalo tại: $Root"
    }
    $candidates = @()
    foreach ($dir in (Get-ChildItem -LiteralPath $Root -Directory -ErrorAction SilentlyContinue)) {
        if ($dir.Name -match '^Zalo-(\d+(?:\.\d+)+)$') {
            $asar = Join-Path $dir.FullName 'resources\app.asar'
            if (Test-Path -LiteralPath $asar) {
                $candidates += [PSCustomObject]@{
                    VersionString = $Matches[1]
                    ParsedVersion = [version]::Parse($Matches[1])
                }
            }
        }
    }
    if (!$candidates.Count) {
        throw "Không tìm thấy phiên bản Zalo nào trong: $Root"
    }
    return ($candidates | Sort-Object -Property ParsedVersion -Descending | Select-Object -First 1).VersionString
}

function Resolve-NodeExe {
    if ($ForceDotNet) { return $null }
    $cmd = Get-Command 'node.exe' -ErrorAction SilentlyContinue
    if (!$cmd) {
        $cmd = Get-Command 'node' -ErrorAction SilentlyContinue
    }
    if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source -PathType Leaf)) {
        return $cmd.Source
    }
    $fallback = Join-Path $env:ProgramFiles 'nodejs\node.exe'
    if (Test-Path -LiteralPath $fallback -PathType Leaf) {
        return $fallback
    }
    return $null
}

function Initialize-DotNetAsarEngine {
    if ('ZdcAsarPatcher' -as [type]) { return }
    $csharp = @'
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

public static class ZdcAsarPatcher
{
    private const int BlockSize = 4 * 1024 * 1024;
    private const int CopyBufSize = 4 * 1024 * 1024;

    private sealed class HeaderInfo
    {
        public Dictionary<string, object> Tree;
        public long DataOffset;
    }

    private sealed class ReplacementInfo
    {
        public byte[] Bytes;
        public string Sha256Hex;
    }

    private sealed class WriteOp
    {
        public bool IsBuffer;
        public byte[] BufferData;
        public long OldOffset;
        public long Size;
    }

    private static JavaScriptSerializer CreateSerializer()
    {
        JavaScriptSerializer js = new JavaScriptSerializer();
        js.MaxJsonLength = int.MaxValue;
        js.RecursionLimit = 200;
        return js;
    }

    private static uint ReadUInt32LE(byte[] buf, int offset)
    {
        return (uint)(buf[offset] | (buf[offset + 1] << 8) | (buf[offset + 2] << 16) | (buf[offset + 3] << 24));
    }

    private static void WriteUInt32LE(byte[] buf, int offset, uint val)
    {
        buf[offset] = (byte)(val & 0xFF);
        buf[offset + 1] = (byte)((val >> 8) & 0xFF);
        buf[offset + 2] = (byte)((val >> 16) & 0xFF);
        buf[offset + 3] = (byte)((val >> 24) & 0xFF);
    }

    private static void ReadExact(FileStream fs, byte[] buf, int offset, int count, long position)
    {
        fs.Seek(position, SeekOrigin.Begin);
        int total = 0;
        while (total < count)
        {
            int n = fs.Read(buf, offset + total, count - total);
            if (n <= 0) throw new EndOfStreamException("Khong doc du byte tu app.asar.");
            total += n;
        }
    }

    private static HeaderInfo ReadAsarHeader(FileStream fs)
    {
        byte[] pre = new byte[16];
        ReadExact(fs, pre, 0, 16, 0);
        uint u0 = ReadUInt32LE(pre, 0);
        uint u1 = ReadUInt32LE(pre, 4);
        uint u2 = ReadUInt32LE(pre, 8);
        uint jsonLen = ReadUInt32LE(pre, 12);
        if (u0 != 4 || jsonLen == 0 || u1 < 8 + jsonLen || u2 < 4 + jsonLen)
        {
            throw new InvalidDataException("ASAR Pickle header khong hop le.");
        }
        byte[] jsonBytes = new byte[jsonLen];
        ReadExact(fs, jsonBytes, 0, (int)jsonLen, 16);
        string jsonText = Encoding.UTF8.GetString(jsonBytes);
        JavaScriptSerializer js = CreateSerializer();
        Dictionary<string, object> tree = js.Deserialize<Dictionary<string, object>>(jsonText);
        HeaderInfo info = new HeaderInfo();
        info.Tree = tree;
        info.DataOffset = 8L + u1;
        return info;
    }

    private static Dictionary<string, object> GetEntry(Dictionary<string, object> tree, string posixPath)
    {
        if (tree == null || string.IsNullOrEmpty(posixPath)) return null;
        string[] parts = posixPath.Split(new char[] { '/' }, StringSplitOptions.RemoveEmptyEntries);
        Dictionary<string, object> cur = tree;
        for (int i = 0; i < parts.Length; i++)
        {
            object filesObj;
            if (!cur.TryGetValue("files", out filesObj)) return null;
            Dictionary<string, object> filesMap = filesObj as Dictionary<string, object>;
            if (filesMap == null) return null;
            object nextObj;
            if (!filesMap.TryGetValue(parts[i], out nextObj)) return null;
            Dictionary<string, object> nextMap = nextObj as Dictionary<string, object>;
            if (nextMap == null) return null;
            cur = nextMap;
        }
        return cur;
    }

    private static byte[] ReadEntryBuffer(FileStream fs, long dataOffset, Dictionary<string, object> entry)
    {
        if (entry == null) return null;
        object unpackedObj;
        if (entry.TryGetValue("unpacked", out unpackedObj) && unpackedObj is bool && (bool)unpackedObj) return null;
        if (entry.ContainsKey("link")) return null;
        object offObj;
        object sizeObj;
        if (!entry.TryGetValue("offset", out offObj) || !entry.TryGetValue("size", out sizeObj)) return null;
        long offset = Convert.ToInt64(offObj, CultureInfo.InvariantCulture);
        int size = Convert.ToInt32(sizeObj, CultureInfo.InvariantCulture);
        byte[] buf = new byte[size];
        if (size > 0) ReadExact(fs, buf, 0, size, dataOffset + offset);
        return buf;
    }

    private static string BytesToHex(byte[] hash)
    {
        StringBuilder sb = new StringBuilder(hash.Length * 2);
        for (int i = 0; i < hash.Length; i++) sb.Append(hash[i].ToString("x2", CultureInfo.InvariantCulture));
        return sb.ToString();
    }

    private static Dictionary<string, object> ComputeIntegrity(byte[] data)
    {
        using (SHA256 sha = SHA256.Create())
        {
            string fullHash = BytesToHex(sha.ComputeHash(data));
            List<string> blocks = new List<string>();
            if (data.Length == 0)
            {
                blocks.Add(fullHash);
            }
            else
            {
                for (int off = 0; off < data.Length; off += BlockSize)
                {
                    int len = Math.Min(BlockSize, data.Length - off);
                    blocks.Add(BytesToHex(sha.ComputeHash(data, off, len)));
                }
            }
            Dictionary<string, object> integrity = new Dictionary<string, object>();
            integrity["algorithm"] = "SHA256";
            integrity["hash"] = fullHash;
            integrity["blockSize"] = BlockSize;
            integrity["blocks"] = blocks.ToArray();
            return integrity;
        }
    }

    public static string Inspect(string asarPath, string[] customFiles)
    {
        using (FileStream fs = new FileStream(asarPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
        {
            HeaderInfo header = ReadAsarHeader(fs);
            Func<string, string> readText = delegate(string rel)
            {
                byte[] b = ReadEntryBuffer(fs, header.DataOffset, GetEntry(header.Tree, rel));
                return b != null ? Encoding.UTF8.GetString(b) : null;
            };

            Dictionary<string, object> customHashes = new Dictionary<string, object>();
            using (SHA256 sha = SHA256.Create())
            {
                foreach (string file in customFiles)
                {
                    string rel = "pc-dist/zadark-custom/" + file;
                    byte[] b = ReadEntryBuffer(fs, header.DataOffset, GetEntry(header.Tree, rel));
                    customHashes[rel] = b != null ? Convert.ToBase64String(sha.ComputeHash(b)) : null;
                }
            }

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["packageJson"] = readText("package.json");
            result["bootstrapJs"] = readText("bootstrap.js");
            result["indexHtml"] = readText("pc-dist/index.html");
            result["popupViewerHtml"] = readText("pc-dist/popup-viewer.html");
            result["znotificationHtml"] = readText("pc-dist/znotification.html");
            result["hasZadarkMain"] = ReadEntryBuffer(fs, header.DataOffset, GetEntry(header.Tree, "pc-dist/zadark/js/zadark-main.min.js")) != null;
            result["hasCustomDir"] = GetEntry(header.Tree, "pc-dist/zadark-custom") != null;
            result["customHashes"] = customHashes;
            return CreateSerializer().Serialize(result);
        }
    }

    private static void EnsureAndSetFile(Dictionary<string, object> tree, string posixPath, byte[] data)
    {
        string[] parts = posixPath.Split(new char[] { '/' }, StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0) throw new ArgumentException("Duong dan khong hop le: " + posixPath);
        Dictionary<string, object> cur = tree;
        for (int i = 0; i < parts.Length - 1; i++)
        {
            string seg = parts[i];
            object filesObj;
            Dictionary<string, object> filesMap;
            if (!cur.TryGetValue("files", out filesObj) || (filesMap = filesObj as Dictionary<string, object>) == null)
            {
                filesMap = new Dictionary<string, object>();
                cur["files"] = filesMap;
            }
            object nextObj;
            Dictionary<string, object> nextMap;
            if (!filesMap.TryGetValue(seg, out nextObj))
            {
                nextMap = new Dictionary<string, object>();
                nextMap["files"] = new Dictionary<string, object>();
                filesMap[seg] = nextMap;
            }
            else
            {
                nextMap = nextObj as Dictionary<string, object>;
                if (nextMap == null || !nextMap.ContainsKey("files"))
                {
                    throw new InvalidOperationException("Nut cha khong phai thu muc: " + posixPath);
                }
            }
            cur = nextMap;
        }
        string leaf = parts[parts.Length - 1];
        object rootFilesObj;
        Dictionary<string, object> rootFiles;
        if (!cur.TryGetValue("files", out rootFilesObj) || (rootFiles = rootFilesObj as Dictionary<string, object>) == null)
        {
            rootFiles = new Dictionary<string, object>();
            cur["files"] = rootFiles;
        }
        bool isExec = false;
        object prevObj;
        if (rootFiles.TryGetValue(leaf, out prevObj))
        {
            Dictionary<string, object> prevMap = prevObj as Dictionary<string, object>;
            object execObj;
            if (prevMap != null && prevMap.TryGetValue("executable", out execObj) && execObj is bool && (bool)execObj)
            {
                isExec = true;
            }
        }
        Dictionary<string, object> nextEntry = new Dictionary<string, object>();
        if (isExec) nextEntry["executable"] = true;
        nextEntry["size"] = data.Length;
        nextEntry["offset"] = "0";
        nextEntry["integrity"] = ComputeIntegrity(data);
        rootFiles[leaf] = nextEntry;
    }

    private static void RemoveEntry(Dictionary<string, object> tree, string posixPath)
    {
        string[] parts = posixPath.Split(new char[] { '/' }, StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0) return;
        Dictionary<string, object> cur = tree;
        for (int i = 0; i < parts.Length - 1; i++)
        {
            object filesObj;
            if (!cur.TryGetValue("files", out filesObj)) return;
            Dictionary<string, object> filesMap = filesObj as Dictionary<string, object>;
            object nextObj;
            if (filesMap == null || !filesMap.TryGetValue(parts[i], out nextObj)) return;
            cur = nextObj as Dictionary<string, object>;
            if (cur == null) return;
        }
        object leafFilesObj;
        if (cur.TryGetValue("files", out leafFilesObj))
        {
            Dictionary<string, object> leafFiles = leafFilesObj as Dictionary<string, object>;
            if (leafFiles != null) leafFiles.Remove(parts[parts.Length - 1]);
        }
    }

    private static void WalkTree(
        Dictionary<string, object> node,
        string prefix,
        Dictionary<string, ReplacementInfo> replacements,
        List<WriteOp> ops,
        ref long nextOffset)
    {
        object filesObj;
        if (!node.TryGetValue("files", out filesObj)) return;
        Dictionary<string, object> filesMap = filesObj as Dictionary<string, object>;
        if (filesMap == null) return;
        List<string> keys = new List<string>(filesMap.Keys);
        foreach (string name in keys)
        {
            Dictionary<string, object> child = filesMap[name] as Dictionary<string, object>;
            if (child == null) continue;
            string rel = string.IsNullOrEmpty(prefix) ? name : prefix + "/" + name;
            if (child.ContainsKey("files"))
            {
                WalkTree(child, rel, replacements, ops, ref nextOffset);
            }
            else
            {
                object unpackedObj;
                if ((child.TryGetValue("unpacked", out unpackedObj) && unpackedObj is bool && (bool)unpackedObj) || child.ContainsKey("link"))
                {
                    continue;
                }
                ReplacementInfo rep;
                if (replacements.TryGetValue(rel, out rep))
                {
                    child["offset"] = nextOffset.ToString(CultureInfo.InvariantCulture);
                    child["size"] = rep.Bytes.Length;
                    WriteOp op = new WriteOp();
                    op.IsBuffer = true;
                    op.BufferData = rep.Bytes;
                    ops.Add(op);
                    nextOffset += rep.Bytes.Length;
                }
                else
                {
                    long oldOff = Convert.ToInt64(child["offset"], CultureInfo.InvariantCulture);
                    long size = Convert.ToInt64(child["size"], CultureInfo.InvariantCulture);
                    child["offset"] = nextOffset.ToString(CultureInfo.InvariantCulture);
                    if (size > 0)
                    {
                        WriteOp last = ops.Count > 0 ? ops[ops.Count - 1] : null;
                        if (last != null && !last.IsBuffer && (last.OldOffset + last.Size) == oldOff)
                        {
                            last.Size += size;
                        }
                        else
                        {
                            WriteOp op = new WriteOp();
                            op.IsBuffer = false;
                            op.OldOffset = oldOff;
                            op.Size = size;
                            ops.Add(op);
                        }
                    }
                    nextOffset += size;
                }
            }
        }
    }

    public static void Patch(string srcAsarPath, string dstAsarPath, string manifestJsonPath, Action<int, string> onProgress)
    {
        int lastPct = -1;
        Action<int, string> report = delegate(int pct, string stage)
        {
            if (onProgress == null) return;
            int clamped = Math.Max(0, Math.Min(100, pct));
            if (clamped == lastPct && clamped != 100) return;
            lastPct = clamped;
            onProgress(clamped, stage);
        };

        JavaScriptSerializer js = CreateSerializer();
        string manifestText = File.ReadAllText(manifestJsonPath, Encoding.UTF8);
        Dictionary<string, object> manifest = js.Deserialize<Dictionary<string, object>>(manifestText);
        Dictionary<string, ReplacementInfo> replacements = new Dictionary<string, ReplacementInfo>(StringComparer.Ordinal);
        List<string> removals = new List<string>();

        using (SHA256 sha = SHA256.Create())
        {
            foreach (KeyValuePair<string, object> kv in manifest)
            {
                string normRel = kv.Key.Replace('\\', '/').TrimStart('/');
                if (kv.Value == null)
                {
                    removals.Add(normRel);
                }
                else
                {
                    byte[] data = File.ReadAllBytes(Convert.ToString(kv.Value, CultureInfo.InvariantCulture));
                    ReplacementInfo ri = new ReplacementInfo();
                    ri.Bytes = data;
                    ri.Sha256Hex = BytesToHex(sha.ComputeHash(data));
                    replacements[normRel] = ri;
                }
            }
        }

        using (FileStream srcFs = new FileStream(srcAsarPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
        {
            HeaderInfo orig = ReadAsarHeader(srcFs);
            report(0, "Đang đọc cấu trúc app.asar...");
            Dictionary<string, object> newTree = orig.Tree;

            foreach (string rem in removals) RemoveEntry(newTree, rem);
            foreach (KeyValuePair<string, ReplacementInfo> kv in replacements) EnsureAndSetFile(newTree, kv.Key, kv.Value.Bytes);

            long nextOffset = 0;
            List<WriteOp> ops = new List<WriteOp>();
            WalkTree(newTree, "", replacements, ops, ref nextOffset);

            byte[] jsonBytes = Encoding.UTF8.GetBytes(js.Serialize(newTree));
            int padLen = (4 - (jsonBytes.Length % 4)) % 4;
            uint u0 = 4;
            uint u1 = (uint)(8 + jsonBytes.Length + padLen);
            uint u2 = (uint)(4 + jsonBytes.Length + padLen);
            long newDataOffset = 8L + u1;

            byte[] headerPre = new byte[16];
            WriteUInt32LE(headerPre, 0, u0);
            WriteUInt32LE(headerPre, 4, u1);
            WriteUInt32LE(headerPre, 8, u2);
            WriteUInt32LE(headerPre, 12, (uint)jsonBytes.Length);

            long expectedTotal = newDataOffset + nextOffset;
            string dstDir = Path.GetDirectoryName(dstAsarPath);
            if (!string.IsNullOrEmpty(dstDir)) Directory.CreateDirectory(dstDir);

            using (FileStream dstFs = new FileStream(dstAsarPath, FileMode.Create, FileAccess.ReadWrite, FileShare.None))
            {
                dstFs.Write(headerPre, 0, headerPre.Length);
                dstFs.Write(jsonBytes, 0, jsonBytes.Length);
                if (padLen > 0)
                {
                    byte[] pad = new byte[padLen];
                    dstFs.Write(pad, 0, padLen);
                }
                long writePos = headerPre.Length + jsonBytes.Length + padLen;
                if (writePos != newDataOffset)
                {
                    throw new InvalidOperationException("Sai lech newDataOffset.");
                }
                report((int)Math.Min(92L, (writePos * 92L) / Math.Max(1L, expectedTotal)), "Đang đóng gói app.asar...");

                byte[] copyBuf = new byte[CopyBufSize];
                foreach (WriteOp op in ops)
                {
                    if (op.IsBuffer)
                    {
                        if (op.BufferData.Length > 0)
                        {
                            dstFs.Write(op.BufferData, 0, op.BufferData.Length);
                            writePos += op.BufferData.Length;
                        }
                        report((int)Math.Min(92L, (writePos * 92L) / Math.Max(1L, expectedTotal)), "Đang đóng gói app.asar...");
                    }
                    else
                    {
                        long remaining = op.Size;
                        long srcPos = orig.DataOffset + op.OldOffset;
                        while (remaining > 0)
                        {
                            int chunk = (int)Math.Min(remaining, CopyBufSize);
                            ReadExact(srcFs, copyBuf, 0, chunk, srcPos);
                            dstFs.Write(copyBuf, 0, chunk);
                            srcPos += chunk;
                            writePos += chunk;
                            remaining -= chunk;
                            report((int)Math.Min(92L, (writePos * 92L) / Math.Max(1L, expectedTotal)), "Đang đóng gói app.asar...");
                        }
                    }
                }
                dstFs.Flush();
                if (dstFs.Length != expectedTotal)
                {
                    throw new InvalidOperationException("Kich thuoc tep ASAR khong khop sau khi ghi.");
                }

                report(95, "Đang kiểm chứng toàn vẹn app.asar...");
                HeaderInfo verifyHeader = ReadAsarHeader(dstFs);
                using (SHA256 sha = SHA256.Create())
                {
                    foreach (KeyValuePair<string, ReplacementInfo> kv in replacements)
                    {
                        Dictionary<string, object> entry = GetEntry(verifyHeader.Tree, kv.Key);
                        byte[] actual = ReadEntryBuffer(dstFs, verifyHeader.DataOffset, entry);
                        if (actual == null) throw new InvalidOperationException("Thieu tep sau dong goi: " + kv.Key);
                        string actualHex = BytesToHex(sha.ComputeHash(actual));
                        if (!string.Equals(actualHex, kv.Value.Sha256Hex, StringComparison.Ordinal))
                        {
                            throw new InvalidOperationException("Hash khong khop sau dong goi: " + kv.Key);
                        }
                    }
                }
                foreach (string rem in removals)
                {
                    if (GetEntry(verifyHeader.Tree, rem) != null)
                    {
                        throw new InvalidOperationException("Chua go duoc muc khoi ASAR: " + rem);
                    }
                }
                report(100, "Đóng gói app.asar hoàn tất");
            }
        }
    }
}
'@
    Add-Type -TypeDefinition $csharp -ReferencedAssemblies 'System.Web.Extensions' -ErrorAction Stop
}

function Get-ZaloProcessesForRoot([string]$Root) {
    $normRoot = ([IO.Path]::GetFullPath($Root)).TrimEnd('\') + '\'
    $defaultRoot = ([IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Programs\Zalo'))).TrimEnd('\') + '\'
    $isDefaultRoot = [string]::Equals($normRoot, $defaultRoot, [StringComparison]::OrdinalIgnoreCase)
    $matched = @()
    foreach ($proc in (Get-Process -Name 'Zalo*' -ErrorAction SilentlyContinue)) {
        $procPath = $null
        try { $procPath = $proc.Path } catch {}
        if ($procPath) {
            if ($procPath.StartsWith($normRoot, [StringComparison]::OrdinalIgnoreCase)) {
                $matched += $proc
            }
        } elseif ($isDefaultRoot) {
            $matched += $proc
        }
    }
    return $matched
}

function Stop-ZaloAndWaitForUnlock([string]$Root, [string]$LockTargetPath, [bool]$IsFile) {
    $procs = Get-ZaloProcessesForRoot $Root
    if (!$procs.Count) { return $false }
    Show-InstallProgress 92 'Đang đóng tạm Zalo để áp dụng cập nhật...'
    foreach ($proc in $procs) {
        try { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue } catch {}
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(8)
    while ([DateTime]::UtcNow -lt $deadline) {
        if (!(Get-ZaloProcessesForRoot $Root).Count) { break }
        Start-Sleep -Milliseconds 200
    }
    if ((Get-ZaloProcessesForRoot $Root).Count) {
        throw 'Không thể đóng tự động Zalo đang chạy. Hãy thoát Zalo rồi thử lại.'
    }
    if ($IsFile -and (Test-Path -LiteralPath $LockTargetPath -PathType Leaf)) {
        $unlocked = $false
        for ($i = 0; $i -lt 15; $i++) {
            try {
                $fs = [IO.File]::Open($LockTargetPath, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
                $fs.Dispose()
                $unlocked = $true
                break
            } catch {
                Start-Sleep -Milliseconds 200
            }
        }
        if (!$unlocked) {
            throw 'Tệp app.asar vẫn đang bị tiến trình khác giữ khóa.'
        }
    }
    $normRoot = ([IO.Path]::GetFullPath($Root)).TrimEnd('\') + '\'
    $defaultRoot = ([IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Programs\Zalo'))).TrimEnd('\') + '\'
    if ([string]::Equals($normRoot, $defaultRoot, [StringComparison]::OrdinalIgnoreCase)) {
        $cookieDb = Join-Path $env:APPDATA 'ZaloData\Partitions\zalo\Network\Cookies'
        if (Test-Path -LiteralPath $cookieDb -PathType Leaf) {
            for ($i = 0; $i -lt 15; $i++) {
                try {
                    $cfs = [IO.File]::Open($cookieDb, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
                    $cfs.Dispose()
                    break
                } catch {
                    Start-Sleep -Milliseconds 200
                }
            }
        }
    }
    return $true
}

function Start-ZaloApp([string]$Root, [string]$Ver) {
    Start-Sleep -Milliseconds 300
    foreach ($candidate in @(
        (Join-Path $Root 'Zalo.exe'),
        (Join-Path $Root "Zalo-$Ver\Zalo.exe")
    )) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            Start-Process -FilePath $candidate -WorkingDirectory (Split-Path -Parent $candidate) | Out-Null
            return $true
        }
    }
    return $false
}

function Invoke-AsarHelper([string]$NodeExe, [string[]]$HelperArgs, [scriptblock]$OnProgress = $null) {
    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $NodeExe
    $escaped = $HelperArgs | ForEach-Object {
        if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
    }
    $psi.Arguments = ($escaped -join ' ')
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

    $proc = [System.Diagnostics.Process]::Start($psi)
    try {
        $stderrTask = $proc.StandardError.ReadToEndAsync()
        $stdout = ''
        if ($null -ne $OnProgress) {
            $lines = [System.Collections.Generic.List[string]]::new()
            while ($null -ne ($line = $proc.StandardOutput.ReadLine())) {
                if ($line -match '^PROGRESS:(\d+)(?::(.*))?$') {
                    & $OnProgress ([int]$Matches[1]) $Matches[2]
                } else {
                    $lines.Add($line)
                }
            }
            $stdout = $lines -join "`n"
        } else {
            $stdout = $proc.StandardOutput.ReadToEnd()
        }
        $proc.WaitForExit()
        $stderr = $stderrTask.GetAwaiter().GetResult()
        if ($proc.ExitCode -ne 0) {
            $detail = if ($stderr) { $stderr.Trim() } else { "Mã lỗi $($proc.ExitCode)" }
            throw "Lỗi xử lý app.asar: $detail"
        }
        return $stdout
    } finally {
        $proc.Dispose()
    }
}

function Invoke-AsarInspect([string]$NodeExe, [string]$AsarPath) {
    if ($NodeExe -and (Test-Path -LiteralPath $asarPatch -PathType Leaf)) {
        return (Invoke-AsarHelper -NodeExe $NodeExe -HelperArgs @($asarPatch, 'inspect', $AsarPath)) | ConvertFrom-Json
    }
    Initialize-DotNetAsarEngine
    $json = [ZdcAsarPatcher]::Inspect($AsarPath, $files)
    return $json | ConvertFrom-Json
}

function Invoke-AsarPatch([string]$NodeExe, [string]$SrcAsarPath, [string]$DstAsarPath, [string]$ManifestPath, [scriptblock]$OnProgress = $null) {
    if ($NodeExe -and (Test-Path -LiteralPath $asarPatch -PathType Leaf)) {
        [void](Invoke-AsarHelper -NodeExe $NodeExe -HelperArgs @($asarPatch, 'patch', $SrcAsarPath, $DstAsarPath, $ManifestPath, '--progress') -OnProgress $OnProgress)
        return
    }
    Initialize-DotNetAsarEngine
    $cb = [Action[int, string]]{
        param([int]$pct, [string]$stage)
        if ($null -ne $OnProgress) {
            & $OnProgress $pct $stage
        }
    }
    [ZdcAsarPatcher]::Patch($SrcAsarPath, $DstAsarPath, $ManifestPath, $cb)
}

$mutex = [System.Threading.Mutex]::new($false, 'Local\ZaDarkCustomCuongTQSetup')
$locked = $false
try {
    try { $locked = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { throw 'Đang có một bộ cài CuongTQ khác chạy.' }

    Show-InstallProgress 5 'Đang tìm phiên bản Zalo...'
    $version = Resolve-ZaloVersion -Root $ZaloRoot -RequestedVersion $Version
    $appPath = Join-Path $ZaloRoot "Zalo-$version\resources\app.asar"
    $isPackedAsar = Test-Path -LiteralPath $appPath -PathType Leaf
    $isDirAsar = Test-Path -LiteralPath $appPath -PathType Container
    if (!$isPackedAsar -and !$isDirAsar) {
        throw "Không tìm thấy app.asar cho Zalo $version. Hãy cài Zalo PC trước rồi chạy lại bộ cài CuongTQ."
    }

    Show-InstallProgress 15 $(if ($Uninstall) { 'Đang kiểm tra gói đã cài...' } else { 'Đang kiểm tra tương thích Zalo & ZaDark...' })
    $exePath = Join-Path $ZaloRoot "Zalo-$version\Zalo.exe"
    $exeHash = Get-Sha256 $exePath
    $policy = Get-AsarPolicy $exePath $appPath
    if ($policy -eq 'Protected') {
        Write-Host "Zalo $version | ASAR Integrity | SHA-256 khớp với Zalo.exe."
        Write-Host 'Giữ nguyên Zalo. Mở Nhat-Ky-Zalo.cmd để lưu thông báo, Luu-Chon-Loc.cmd để lưu tin và tệp đã chọn, Ra-Viec-CuongTQ.cmd để xuất kho.'
        if ($CheckOnly) { Write-Host 'Chế độ độc lập. Không hỗ trợ tích hợp trực tiếp.' }
        exit 2
    }
    if ($policy -ne 'NoResource') {
        throw "Zalo $version | Không xác minh được gói ứng dụng ($policy). Dừng trước khi thay đổi tệp. Kiểm tra lại bản gốc từ Zalo."
    }
    $nodeExe = $null
    $inspectData = $null
    $popupViewerText = ''
    if ($isPackedAsar) {
        $nodeExe = Resolve-NodeExe
        $inspectData = Invoke-AsarInspect -NodeExe $nodeExe -AsarPath $appPath
        if (!$inspectData.packageJson -or !$inspectData.bootstrapJs -or !$inspectData.indexHtml -or !$inspectData.znotificationHtml) {
            throw 'Không đọc được đầy đủ tệp lõi trong app.asar.'
        }
        $metadata = $inspectData.packageJson | ConvertFrom-Json
        $mainText = $inspectData.bootstrapJs
        $indexText = $inspectData.indexHtml
        $popupViewerText = if ($inspectData.popupViewerHtml) { [string]$inspectData.popupViewerHtml } else { '' }
        $notificationText = $inspectData.znotificationHtml
        $hasZadarkMain = [bool]$inspectData.hasZadarkMain
    } else {
        $metadata = [IO.File]::ReadAllText((Join-Path $appPath 'package.json')) | ConvertFrom-Json
        $main = Join-Path $appPath 'bootstrap.js'
        $index = Join-Path $appPath 'pc-dist\index.html'
        $popupViewer = Join-Path $appPath 'pc-dist\popup-viewer.html'
        $notification = Join-Path $appPath 'pc-dist\znotification.html'
        $mainText = [IO.File]::ReadAllText($main, $utf8)
        $indexText = [IO.File]::ReadAllText($index, $utf8)
        $popupViewerText = if (Test-Path -LiteralPath $popupViewer -PathType Leaf) { [IO.File]::ReadAllText($popupViewer, $utf8) } else { '' }
        $notificationText = [IO.File]::ReadAllText($notification, $utf8)
        $hasZadarkMain = Test-Path -LiteralPath (Join-Path $appPath 'pc-dist\zadark\js\zadark-main.min.js') -PathType Leaf
    }

    if ($metadata.name -ne 'Zalo' -or $metadata.version -ne $version -or $metadata.main -ne 'bootstrap.js') {
        throw 'Thông tin phiên bản hoặc tệp khởi động Zalo không khớp.'
    }

    $zaDarkVersion = if ($indexText -match 'data-zadark-version="([^"]+)"') { $Matches[1] } else { '' }
    $hasFullZaDark = (
        ![string]::IsNullOrEmpty($zaDarkVersion) -and
        $mainText.Contains("require('./pc-dist/zadark/js/zadark-main.min')") -and
        $notificationText.Contains('zadark/js/zadark-znotification.min.js') -and
        $hasZadarkMain
    )

    $require = "require('./pc-dist/zadark-custom/zadark-custom-main');"
    $css = '<link rel="stylesheet" href="zadark-custom/zadark-custom.css">'
    $script = '<script src="zadark-custom/zadark-custom.js"></script>'
    $formatLabel = if ($isPackedAsar) { 'tệp app.asar' } else { 'thư mục app.asar' }

    $textChanges = [ordered]@{}
    $binaryCopies = [ordered]@{}
    $removeCustomDir = $false
    $installBundledZaDark = $false

    if ($Uninstall) {
        Show-InstallProgress 25 'Đang quét thành phần cần gỡ...'
        $cleanMain = [regex]::Replace($mainText, '(?m)^[ \t]*require\([''"]\./pc-dist/zadark-custom/zadark-custom-main[''"]\);?\r?\n?', '')
        if ($cleanMain -cne $mainText) {
            $textChanges['bootstrap.js'] = $cleanMain
        }
        foreach ($page in @(
            @{ Path = 'pc-dist\index.html'; Text = $indexText },
            @{ Path = 'pc-dist\znotification.html'; Text = $notificationText }
        )) {
            $updated = Remove-Exact (Remove-Exact $page.Text $css) $script
            if ($updated -cne $page.Text) { $textChanges[$page.Path] = $updated }
        }
        if ($isPackedAsar) {
            $hasAnyCustomHash = $false
            if ($inspectData.customHashes) {
                foreach ($prop in $inspectData.customHashes.PSObject.Properties) {
                    if (![string]::IsNullOrEmpty($prop.Value)) { $hasAnyCustomHash = $true; break }
                }
            }
            $removeCustomDir = [bool]$inspectData.hasCustomDir -or $hasAnyCustomHash
        } else {
            $removeCustomDir = Test-Path -LiteralPath (Join-Path $appPath 'pc-dist\zadark-custom')
        }
        $removeCount = $textChanges.Count + $(if ($removeCustomDir) { 1 } else { 0 })
        if ($CheckOnly) {
            $zaDarkInfo = if ($zaDarkVersion) { " + ZaDark $zaDarkVersion" } else { '' }
            Write-Host "Phiên bản Zalo: $version$zaDarkInfo (định dạng: $formatLabel)"
            Write-Host "Số mục cần gỡ: $removeCount"
            return
        }
        if ($removeCount -eq 0) {
            Complete-InstallProgress 'Không tìm thấy Tiện ích CuongTQ cần gỡ.'
            Write-Host "Phiên bản Zalo: $version (định dạng: $formatLabel)"
            Write-Host 'Zalo hiện chưa cài Tiện ích CuongTQ.'
            return
        }
    } else {
        Show-InstallProgress 25 'Đang so sánh tệp cần cập nhật...'
        $workingMain = $mainText
        $workingIndex = $indexText
        $workingPopupViewer = $popupViewerText
        $workingNotification = $notificationText

        if (!$hasFullZaDark) {
            if (!(Test-Path -LiteralPath (Join-Path $bundledZaDarkDir 'js\zadark-main.min.js') -PathType Leaf)) {
                throw "Zalo $version chưa có ZaDark gốc và thiếu thư mục payload\zadark để cài kèm."
            }
            $installBundledZaDark = $true
            if (!$zaDarkVersion) { $zaDarkVersion = $bundledZaDarkVersion }

            $zaDarkMainReq = "require('./pc-dist/zadark/js/zadark-main.min');"
            if (!$workingMain.Contains($zaDarkMainReq)) {
                $workingMain = [regex]::Replace(
                    $workingMain,
                    '([ \t]*require\([''"]\./main-dist/main[''"]\);?)',
                    {
                        param($m)
                        $nl = if ($workingMain.Contains("`r`n")) { "`r`n" } else { "`n" }
                        $indent = ''
                        if ($m.Groups[1].Value -match '^([ \t]*)') { $indent = $Matches[1] }
                        return $m.Groups[1].Value + $nl + $indent + $zaDarkMainReq
                    },
                    1
                )
            }

            $workingIndex = Add-HtmlAttrIfMissing $workingIndex 'html' 'data-zadark-version' $bundledZaDarkVersion
            $workingIndex = Add-HtmlAttrIfMissing $workingIndex 'html' 'data-zadark-os' 'Windows'
            $workingIndex = Add-CspDirectiveSource $workingIndex 'style-src' 'https://fonts.googleapis.com'
            $workingIndex = Add-CspDirectiveSource $workingIndex 'connect-src' 'https://api.zadark.com'
            $workingIndex = Add-BodyClasses $workingIndex @('zadark', 'zadark-pc', 'zadark-win32')
            $workingIndex = Append-TagsBeforeMarker $workingIndex '</head>' @(
                '<link rel="stylesheet" href="zadark/css/zadark-fonts.min.css">',
                '<link rel="stylesheet" href="zadark/css/zadark.min.css">',
                '<link rel="stylesheet" href="zadark/css/zadark-popup.min.css">'
            )
            $workingIndex = Append-TagsBeforeMarker $workingIndex '</body>' @(
                '<script src="zadark/libs/zadark-jquery.min.js"></script>',
                '<script src="zadark/libs/zadark-popper.min.js"></script>',
                '<script src="zadark/libs/zadark-tippy.min.js"></script>',
                '<script src="zadark/libs/zadark-hotkeys-js.min.js"></script>',
                '<script src="zadark/libs/zadark-toastify.min.js"></script>',
                '<script src="zadark/libs/zadark-webfont.min.js"></script>',
                '<script src="zadark/libs/zadark-introjs.min.js"></script>',
                '<script src="zadark/libs/zadark-localforage.min.js"></script>',
                '<script src="zadark/js/zadark-shared.min.js"></script>',
                '<script src="zadark/js/zadark-translate.min.js"></script>',
                '<script src="zadark/js/zadark-zconv.min.js"></script>',
                '<script src="zadark/js/zadark-reaction.min.js"></script>',
                '<script src="zadark/js/zadark.min.js"></script>'
            )

            if ($workingPopupViewer) {
                $workingPopupViewer = Add-CspDirectiveSource $workingPopupViewer 'style-src' 'https://fonts.googleapis.com'
                $workingPopupViewer = Add-CspDirectiveSource $workingPopupViewer 'connect-src' 'https://api.zadark.com'
                $workingPopupViewer = Add-BodyClasses $workingPopupViewer @('zadark', 'zadark-pc', 'zadark-win32')
                $workingPopupViewer = Append-TagsBeforeMarker $workingPopupViewer '</body>' @(
                    '<script src="zadark/js/zadark-popup-viewer.min.js"></script>'
                )
            }

            $workingNotification = Add-BodyClasses $workingNotification @('zadark', 'zadark-pc', 'zadark-win32')
            $workingNotification = Append-TagsBeforeMarker $workingNotification '</head>' @(
                '<link rel="stylesheet" href="zadark/css/zadark-znotification.min.css">'
            )
            $workingNotification = Append-TagsBeforeMarker $workingNotification '</body>' @(
                '<script src="zadark/libs/zadark-webfont.min.js"></script>',
                '<script src="zadark/js/zadark-znotification.min.js"></script>'
            )

            $normZaDarkRoot = ([IO.Path]::GetFullPath($bundledZaDarkDir)).TrimEnd('\') + '\'
            foreach ($zFile in (Get-ChildItem -LiteralPath $bundledZaDarkDir -File -Recurse)) {
                $relUnderZaDark = $zFile.FullName.Substring($normZaDarkRoot.Length)
                $relInAsar = Join-Path 'pc-dist\zadark' $relUnderZaDark
                $binaryCopies[$relInAsar] = $zFile.FullName
            }
        }

        if (!$workingMain.Contains($require)) {
            $newline = if ($workingMain.Contains("`r`n")) { "`r`n" } else { "`n" }
            $workingMain = $require + $newline + $workingMain
        }
        if ($workingMain -cne $mainText) {
            $textChanges['bootstrap.js'] = $workingMain
        }

        $workingIndex = Append-TagsBeforeMarker $workingIndex '</head>' @($css)
        $workingIndex = Append-TagsBeforeMarker $workingIndex '</body>' @($script)
        if ($workingIndex -cne $indexText) {
            $textChanges['pc-dist\index.html'] = $workingIndex
        }

        if ($workingPopupViewer -and ($workingPopupViewer -cne $popupViewerText)) {
            $textChanges['pc-dist\popup-viewer.html'] = $workingPopupViewer
        }

        $workingNotification = Append-TagsBeforeMarker $workingNotification '</head>' @($css)
        $workingNotification = Append-TagsBeforeMarker $workingNotification '</body>' @($script)
        if ($workingNotification -cne $notificationText) {
            $textChanges['pc-dist\znotification.html'] = $workingNotification
        }

        foreach ($file in $files) {
            $source = Join-Path $payload $file
            $relative = "pc-dist\zadark-custom\$file"
            $hash = Get-Sha256 $source
            if ($isPackedAsar) {
                $posix = $relative -replace '\\', '/'
                $existingHash = $inspectData.customHashes.$posix
                if ([string]::IsNullOrEmpty($existingHash) -or $existingHash -cne $hash) {
                    $binaryCopies[$relative] = $source
                }
            } else {
                $target = Join-Path $appPath $relative
                if (!(Test-Path -LiteralPath $target -PathType Leaf) -or
                    (Get-Sha256 $target) -cne $hash) {
                    $binaryCopies[$relative] = $source
                }
            }
        }

        $totalUpdateCount = $textChanges.Count + $binaryCopies.Count
        if ($CheckOnly) {
            $zaDarkNote = if ($installBundledZaDark) { "ZaDark $zaDarkVersion (cài kèm tự động)" } else { "ZaDark $zaDarkVersion" }
            $engineNote = if ($nodeExe) { 'Node.js' } elseif ($isPackedAsar) { '.NET tích hợp' } else { 'Thư mục trực tiếp' }
            Write-Host "Tương thích: Zalo $version + $zaDarkNote (định dạng: $formatLabel, xử lý: $engineNote)"
            Write-Host "Số tệp cần cập nhật: $totalUpdateCount"
            return
        }
        if ($totalUpdateCount -eq 0) {
            Complete-InstallProgress 'Đã cài đúng phiên bản mới nhất!'
            Write-Host "Tương thích: Zalo $version + ZaDark $zaDarkVersion (định dạng: $formatLabel)"
            Write-Host 'ZaDark CuongTQ đã được cài đúng phiên bản này.'
            return
        }
    }

    $resources = Split-Path -Parent $appPath
    $backupPrefix = if ($Uninstall) { 'CuongTQ-uninstall-backup-' } else { 'CuongTQ-backup-' }
    $backup = Join-Path $resources ($backupPrefix + [DateTime]::Now.ToString('yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N').Substring(0,8))
    $staging = Join-Path $backup 'staging'
    $original = Join-Path $backup 'original'
    [void][IO.Directory]::CreateDirectory($staging)
    [void][IO.Directory]::CreateDirectory($original)
    $zaloWasRunning = $false

    if ($isPackedAsar) {
        Show-InstallProgress 32 'Đang sao lưu app.asar gốc...'
        $backupAsar = Join-Path $original 'app.asar'
        [IO.File]::Copy($appPath, $backupAsar, $true)
        Show-InstallProgress 48 $(if ($Uninstall) { 'Đang chuẩn bị gói gỡ cài đặt...' } else { 'Đang chuẩn bị tệp cập nhật...' })
        $manifest = [ordered]@{}
        $stagingFiles = Join-Path $staging 'files'
        foreach ($relative in $textChanges.Keys) {
            $posix = $relative -replace '\\', '/'
            $stagedFile = Join-Path $stagingFiles $relative
            [void][IO.Directory]::CreateDirectory((Split-Path -Parent $stagedFile))
            [IO.File]::WriteAllText($stagedFile, $textChanges[$relative], $utf8)
            $manifest[$posix] = $stagedFile
        }
        foreach ($relative in $binaryCopies.Keys) {
            $posix = $relative -replace '\\', '/'
            $manifest[$posix] = $binaryCopies[$relative]
        }
        if ($Uninstall -and $removeCustomDir) {
            $manifest['pc-dist/zadark-custom'] = $null
        }
        $manifestPath = Join-Path $staging 'manifest.json'
        [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json), $utf8)
        $patchedAsar = Join-Path $staging 'app.asar'
        Show-InstallProgress 52 'Đang đóng gói app.asar...'
        Invoke-AsarPatch -NodeExe $nodeExe -SrcAsarPath $appPath -DstAsarPath $patchedAsar -ManifestPath $manifestPath -OnProgress {
            param([int]$pct, [string]$stage)
            $mapped = 52 + [int][Math]::Round($pct * 0.38)
            $label = if ($stage) { $stage } else { 'Đang đóng gói app.asar...' }
            Show-InstallProgress $mapped $label
        }
        Assert-SetupTarget $exePath $appPath $exeHash
        $zaloWasRunning = Stop-ZaloAndWaitForUnlock -Root $ZaloRoot -LockTargetPath $appPath -IsFile $true
        Show-InstallProgress 95 'Đang áp dụng app.asar mới...'
        try {
            [IO.File]::Replace($patchedAsar, $appPath, (Join-Path $staging 'app.asar.previous'))
        } catch {
            try {
                [IO.File]::Copy($backupAsar, $appPath, $true)
            } catch {
                throw "Thao tác lỗi và chưa khôi phục được app.asar. Bản sao: $backup"
            }
            throw
        }
    } else {
        $applied = [System.Collections.Generic.List[string]]::new()
        $newFiles = [System.Collections.Generic.List[string]]::new()
        $allRelatives = @($textChanges.Keys) + @($binaryCopies.Keys)
        $totalSteps = [Math]::Max(1, $allRelatives.Count + $(if ($Uninstall -and $removeCustomDir) { 1 } else { 0 }))
        $idx = 0
        foreach ($relative in $allRelatives) {
            $idx++
            Show-InstallProgress (35 + [int][Math]::Round(($idx / $totalSteps) * 30)) "Đang chuẩn bị tệp ($idx/$totalSteps)..."
            $target = Join-Path $appPath $relative
            $next = Join-Path $staging $relative
            $previous = Join-Path $original $relative
            [void][IO.Directory]::CreateDirectory((Split-Path -Parent $next))
            if ([IO.File]::Exists($target)) {
                [void][IO.Directory]::CreateDirectory((Split-Path -Parent $previous))
                [IO.File]::Copy($target, $previous)
            } else {
                $newFiles.Add($relative)
            }
            if ($textChanges.Contains($relative)) {
                [IO.File]::WriteAllText($next, $textChanges[$relative], $utf8)
            } else {
                [IO.File]::Copy($binaryCopies[$relative], $next)
            }
        }
        $customDirPath = Join-Path $appPath 'pc-dist\zadark-custom'
        $backupCustomDir = Join-Path $original 'pc-dist\zadark-custom'
        if ($Uninstall -and $removeCustomDir -and (Test-Path -LiteralPath $customDirPath)) {
            [void][IO.Directory]::CreateDirectory((Split-Path -Parent $backupCustomDir))
            Copy-Item -LiteralPath $customDirPath -Destination $backupCustomDir -Recurse -Force
        }
        [IO.File]::WriteAllLines((Join-Path $backup 'added-files.txt'), $newFiles, $utf8)

        Assert-SetupTarget $exePath $appPath $exeHash
        $zaloWasRunning = Stop-ZaloAndWaitForUnlock -Root $ZaloRoot -LockTargetPath $appPath -IsFile $false
        $removedCustomDir = $false
        try {
            $applyIdx = 0
            foreach ($relative in $allRelatives) {
                $applyIdx++
                Show-InstallProgress (70 + [int][Math]::Round(($applyIdx / $totalSteps) * 25)) "Đang cập nhật tệp ($applyIdx/$totalSteps)..."
                $next = Join-Path $staging $relative
                $target = Join-Path $appPath $relative
                [void][IO.Directory]::CreateDirectory((Split-Path -Parent $target))
                if ($newFiles.Contains($relative)) {
                    [IO.File]::Move($next, $target)
                } else {
                    [IO.File]::Replace($next, $target, "$next.previous")
                }
                $applied.Add($relative)
            }
            if ($Uninstall -and $removeCustomDir -and (Test-Path -LiteralPath $customDirPath)) {
                Show-InstallProgress 94 'Đang xóa thư mục Tiện ích CuongTQ...'
                Remove-Item -LiteralPath $customDirPath -Recurse -Force
                $removedCustomDir = $true
            }
        } catch {
            $restoreFailed = $false
            if ($removedCustomDir -and (Test-Path -LiteralPath $backupCustomDir)) {
                try { Copy-Item -LiteralPath $backupCustomDir -Destination $customDirPath -Recurse -Force } catch { $restoreFailed = $true }
            }
            for ($i = $applied.Count - 1; $i -ge 0; $i--) {
                $relative = $applied[$i]
                $target = Join-Path $appPath $relative
                try {
                    if ($newFiles.Contains($relative)) { [IO.File]::Delete($target) }
                    else { [IO.File]::Copy((Join-Path $original $relative), $target, $true) }
                } catch { $restoreFailed = $true }
            }
            if ($restoreFailed) { throw "Thao tác lỗi và chưa khôi phục đủ tệp. Bản sao: $backup" }
            throw
        }
    }

    $relaunched = $false
    if ($zaloWasRunning -and !$NoRelaunch) {
        Show-InstallProgress 98 'Đang khởi động lại Zalo...'
        $relaunched = Start-ZaloApp $ZaloRoot $version
    }

    if ($Uninstall) {
        Complete-InstallProgress 'Hoàn tất gỡ cài đặt!'
        $zaDarkInfo = if ($zaDarkVersion) { " (giữ nguyên ZaDark $zaDarkVersion)" } else { '' }
        Write-Host "Phiên bản Zalo: $version$zaDarkInfo (định dạng: $formatLabel)"
        if ($relaunched) {
            Write-Host 'Đã gỡ Tiện ích CuongTQ và tự mở lại Zalo. Dữ liệu sao lưu hội thoại được giữ nguyên.'
        } else {
            Write-Host 'Đã gỡ Tiện ích CuongTQ. Dữ liệu sao lưu hội thoại được giữ nguyên.'
        }
    } else {
        Complete-InstallProgress 'Hoàn tất cài đặt!'
        $bundledNote = if ($installBundledZaDark) { " + cài kèm ZaDark $zaDarkVersion" } else { " + ZaDark $zaDarkVersion" }
        Write-Host "Tương thích: Zalo $version$bundledNote (định dạng: $formatLabel)"
        if ($relaunched) {
            Write-Host "Đã cài Tiện ích CuongTQ cho Zalo $version (ZaDark $zaDarkVersion) và tự mở lại Zalo."
        } else {
            Write-Host "Đã cài Tiện ích CuongTQ cho Zalo $version (ZaDark $zaDarkVersion). Bạn có thể mở lại Zalo."
        }
    }
    Write-Host "Bản sao tệp chương trình: $backup"
} catch {
    if ($script:ProgressShown) { Write-Host '' }
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
