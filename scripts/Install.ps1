param(
    [string]$ZaloRoot = (Join-Path $env:LOCALAPPDATA 'Programs\Zalo'),
    [string]$Version = '',
    [switch]$CheckOnly,
    [switch]$NoRelaunch,
    [switch]$Uninstall,
    [switch]$RemoveZaDark,
    [switch]$ForceDotNet
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$utf8 = [System.Text.UTF8Encoding]::new($false, $true)
$projectRoot = Split-Path -Parent $PSScriptRoot
$payload = Join-Path $projectRoot 'payload'
$asarPatch = Join-Path $PSScriptRoot 'asar-patch.js'
$bundledZaDarkDir = Join-Path $payload 'zadark'
$bundledZaDarkVersion = '26.4'
$files = @(
    'zadark-compact-preload.js', 'zadark-custom-main.js', 'zadark-custom.css',
    'zadark-custom.js', 'zadark-work-export.js'
)
$fileDescriptions = @{
    'zadark-compact-preload.js' = 'Cầu nối thao tác popup gọn'
    'zadark-custom-main.js'     = 'Xử lý popup thông báo gọn, bộ đệm thu hồi & sao lưu'
    'zadark-custom.css'         = 'Giao diện tab, hộp thu hồi & trình xem ảnh/video'
    'zadark-custom.js'          = 'Bắt tin nhắn nền, xem thu hồi, tab ZaDark & Tiện ích'
    'zadark-work-export.js'     = 'Xuất dữ liệu rà việc'
}
$integrationDescriptions = @{
    'bootstrap.js'                 = 'Nạp tiện ích ở tiến trình chính'
    'pc-dist\index.html'           = 'Tích hợp vào cửa sổ chat chính'
    'pc-dist\popup-viewer.html'    = 'Tích hợp vào cửa sổ xem ảnh/tệp'
    'pc-dist\znotification.html'   = 'Tích hợp vào popup thông báo Zalo'
}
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
    if ($script:ProgressShown) {
        Show-InstallProgress 100 $Status
        Write-Host ''
    } else {
        Write-Host "  [OK] $Status"
    }
    $script:ProgressShown = $false
    $script:ProgressLastWidth = 0
}

function Flush-ProgressLine() {
    if ($script:ProgressShown) {
        Write-Host ''
        $script:ProgressShown = $false
        $script:ProgressLastWidth = 0
    }
}

function Write-StepHeader([int]$Step, [int]$Total, [string]$Message) {
    if ($CheckOnly) { return }
    Flush-ProgressLine
    Write-Host "[$Step/$Total] $Message"
}

function Write-StepItem([string]$Prefix, [string]$Message) {
    if ($CheckOnly) { return }
    Flush-ProgressLine
    Write-Host "  $Prefix $Message"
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

function Resolve-ZaloVersion([string]$Root, [string]$RequestedVersion) {
    if ($RequestedVersion) {
        return $RequestedVersion
    }
    if (!(Test-Path -LiteralPath $Root -PathType Container)) {
        throw "Không tìm thấy thư mục Zalo tại: $Root"
    }
    # Default to the newest installed build. Verify the actual process on launch.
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
    $matched = @()
    foreach ($proc in (Get-Process -Name 'Zalo' -ErrorAction SilentlyContinue)) {
        $procPath = $null
        try { $procPath = $proc.Path } catch {}
        if ($procPath) {
            if ($procPath.StartsWith($normRoot, [StringComparison]::OrdinalIgnoreCase)) {
                $matched += $proc
            }
        }
    }
    return $matched
}

function Stop-ZaloAndWaitForUnlock([string]$Root, [string]$LockTargetPath, [bool]$IsFile) {
    $procs = Get-ZaloProcessesForRoot $Root
    if (!$procs.Count) { return $false }
    Write-StepItem '->' 'Đang đóng Zalo để áp dụng thay đổi...'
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
    return $true
}

function Restore-DirectoryChanges {
    $restoreFailed = $false
    if ($removedZaDarkDir -and (Test-Path -LiteralPath $backupZaDarkDir)) {
        try { Copy-Item -LiteralPath $backupZaDarkDir -Destination $zaDarkDirPath -Recurse -Force } catch { $restoreFailed = $true }
    }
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
}

function Wait-ZaloWindow([string]$Root, [string]$Ver) {
    $target = Join-Path $Root "Zalo-$Ver\Zalo.exe"
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $stable = 0
    $lastId = 0
    while ($timer.Elapsed.TotalSeconds -lt 45) {
        $window = Get-ZaloProcessesForRoot $Root | Where-Object {
            $_.Path -eq $target -and $_.MainWindowHandle -ne 0 -and $_.Responding
        } | Select-Object -First 1
        if (!$window) {
            $stable = 0
        } else {
            if ($lastId -ne $window.Id) { $stable = 0 }
            $lastId = $window.Id
            if ((++$stable) -ge 6) { return $true }
        }
        Start-Sleep -Seconds 1
    }
    return $false
}

function Disable-ZaloAsarIntegrityFuse([string]$ZaloExePath) {
    if (-not (Test-Path -LiteralPath $ZaloExePath -PathType Leaf)) {
        return @{ Status = 'missing'; Path = $ZaloExePath }
    }
    $sentinel = [Text.Encoding]::ASCII.GetBytes('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX')
    $asarFuseIndex = 4
    $fuseDisableByte = [byte]0x30
    $fuseEnableByte = [byte]0x31
    $chunkSize = 1MB
    $overlap = $sentinel.Length - 1
    $buf = [byte[]]::new($chunkSize)
    $tail = [byte[]]::new(0)
    $positions = [System.Collections.Generic.List[long]]::new()

    $fs = [IO.File]::Open($ZaloExePath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
    try {
        $fileSize = $fs.Length
        $filePos = [long]0
        while ($filePos -lt $fileSize) {
            $bytesRead = $fs.Read($buf, 0, $chunkSize)
            if ($bytesRead -le 0) { break }
            $hayLen = $tail.Length + $bytesRead
            $hay = [byte[]]::new($hayLen)
            if ($tail.Length -gt 0) { [Buffer]::BlockCopy($tail, 0, $hay, 0, $tail.Length) }
            [Buffer]::BlockCopy($buf, 0, $hay, $tail.Length, $bytesRead)

            $searchFrom = 0
            $limit = $hayLen - $sentinel.Length
            while ($searchFrom -le $limit) {
                $i = [Array]::IndexOf($hay, $sentinel[0], $searchFrom, ($limit - $searchFrom + 1))
                if ($i -lt 0) { break }
                $matched = $true
                for ($j = 1; $j -lt $sentinel.Length; $j++) {
                    if ($hay[$i + $j] -ne $sentinel[$j]) { $matched = $false; break }
                }
                if ($matched) {
                    $sentinelOffset = $filePos - $tail.Length + $i
                    $hdrPos = $sentinelOffset + $sentinel.Length
                    if (($hdrPos + 2) -le $fileSize) {
                        $savedPos = $fs.Position
                        $hdr = [byte[]]::new(2)
                        [void]$fs.Seek($hdrPos, [IO.SeekOrigin]::Begin)
                        [void]$fs.Read($hdr, 0, 2)
                        [void]$fs.Seek($savedPos, [IO.SeekOrigin]::Begin)
                        $wireLen = [int]$hdr[1]
                        $fusePos = $hdrPos + 2 + $asarFuseIndex
                        if ($wireLen -gt $asarFuseIndex -and $fusePos -lt $fileSize) {
                            $positions.Add($fusePos)
                        }
                    }
                }
                $searchFrom = $i + 1
            }

            $tailLen = [Math]::Min($overlap, $hayLen)
            $tail = [byte[]]::new($tailLen)
            [Buffer]::BlockCopy($hay, $hayLen - $tailLen, $tail, 0, $tailLen)
            $filePos += $bytesRead
        }
    } finally {
        $fs.Dispose()
    }

    if ($positions.Count -eq 0) {
        return @{ Status = 'not_found'; Path = $ZaloExePath }
    }

    $needsUpdate = [System.Collections.Generic.List[long]]::new()
    $rf = [IO.File]::Open($ZaloExePath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
    try {
        foreach ($pos in $positions) {
            [void]$rf.Seek($pos, [IO.SeekOrigin]::Begin)
            $b = $rf.ReadByte()
            if ($b -eq $fuseEnableByte) { $needsUpdate.Add($pos) }
        }
    } finally {
        $rf.Dispose()
    }

    if ($needsUpdate.Count -eq 0) {
        return @{ Status = 'already_disabled'; Path = $ZaloExePath; Positions = $positions.Count }
    }

    $bakPath = "$ZaloExePath.bak"
    if (-not (Test-Path -LiteralPath $bakPath -PathType Leaf)) {
        [IO.File]::Copy($ZaloExePath, $bakPath, $false)
    }

    $wf = [IO.File]::Open($ZaloExePath, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::Read)
    try {
        foreach ($pos in $needsUpdate) {
            [void]$wf.Seek($pos, [IO.SeekOrigin]::Begin)
            $wf.WriteByte($fuseDisableByte)
        }
    } finally {
        $wf.Dispose()
    }

    return @{ Status = 'disabled'; Path = $ZaloExePath; Backup = $bakPath; Count = $needsUpdate.Count }
}

function Start-ZaloApp([string]$Root, [string]$Ver) {
    Start-Sleep -Milliseconds 500
    foreach ($candidate in @(
        (Join-Path $Root 'Zalo.exe'),
        (Join-Path $Root "Zalo-$Ver\Zalo.exe")
    )) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            Start-Process -FilePath $candidate -WorkingDirectory (Split-Path -Parent $candidate) | Out-Null
            return (Wait-ZaloWindow $Root $Ver)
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

    if (!$CheckOnly) {
        Write-Host 'Đang tìm phiên bản Zalo và kiểm tra tệp app.asar...'
    }
    $version = Resolve-ZaloVersion -Root $ZaloRoot -RequestedVersion $Version
    $appPath = Join-Path $ZaloRoot "Zalo-$version\resources\app.asar"
    $isPackedAsar = Test-Path -LiteralPath $appPath -PathType Leaf
    $isDirAsar = Test-Path -LiteralPath $appPath -PathType Container
    if (!$isPackedAsar -and !$isDirAsar) {
        throw "Không tìm thấy app.asar cho Zalo $version. Hãy cài Zalo PC trước rồi chạy lại bộ cài CuongTQ."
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

    # Exact original archives that did not open a window during live tests.
    # Never block removal or assume other builds of the same version are affected.
    if (!$Uninstall -and $isPackedAsar -and (Get-Sha256 $appPath) -cin @(
        'XLvZkbjIcO8itkxgm4E9ln5PRq7imziiGMZgnjQFbWk=',
        'RCE75ipP0eMmq1Lb3bMz1NNe2JflZtWlExjCilkwYcg='
    )) {
        throw "Dừng trước khi sửa tệp. Zalo $version với bản app.asar này không mở được sau khi tích hợp ZaDark 26.4."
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
    $removeZaDarkDir = $false
    $installBundledZaDark = $false

    $modeTitle = if ($Uninstall -and $RemoveZaDark) {
        'GỠ CÀI ĐẶT TẤT CẢ (TIỆN ÍCH CUONGTQ + ZADARK GỐC)'
    } elseif ($Uninstall) {
        'GỠ TIỆN ÍCH CUONGTQ (GIỮ LẠI ZADARK GỐC)'
    } else {
        'CÀI ĐẶT / CẬP NHẬT TIỆN ÍCH CUONGTQ'
    }
    if (!$CheckOnly) {
        Write-Host ''
        Write-Host "=== $modeTitle ==="
        $engineNote = if ($nodeExe) { 'Node.js' } elseif ($isPackedAsar) { '.NET tích hợp' } else { 'Thư mục trực tiếp' }
        Write-StepHeader 1 5 'Kiểm tra môi trường và phiên bản Zalo...'
        $zaDarkLabel = if ($zaDarkVersion) { "ZaDark $zaDarkVersion" } else { 'chưa có ZaDark gốc' }
        Write-StepItem '->' "Zalo $version | $zaDarkLabel | Định dạng: $formatLabel | Xử lý: $engineNote"
    }

    if ($Uninstall) {
        Write-StepHeader 2 5 'Liệt kê các thành phần sẽ được gỡ bỏ...'
        $cleanMain = [regex]::Replace($mainText, '(?m)^[ \t]*require\([''"]\./pc-dist/zadark-custom/zadark-custom-main[''"]\);?\r?\n?', '')
        if ($RemoveZaDark) {
            $cleanMain = [regex]::Replace($cleanMain, '(?m)^[ \t]*require\([''"]\./pc-dist/zadark/js/zadark-main\.min[''"]\);?\r?\n?', '')
        }
        if ($cleanMain -cne $mainText) {
            $textChanges['bootstrap.js'] = $cleanMain
        }
        foreach ($page in @(
            @{ Path = 'pc-dist\index.html'; Text = $indexText },
            @{ Path = 'pc-dist\popup-viewer.html'; Text = $popupViewerText },
            @{ Path = 'pc-dist\znotification.html'; Text = $notificationText }
        )) {
            if (!$page.Text) { continue }
            $updated = Remove-Exact (Remove-Exact $page.Text $css) $script
            if ($RemoveZaDark) {
                $updated = [regex]::Replace($updated, '(?is)[ \t]*<link\b[^>]*\bhref=["'']zadark(?:-custom)?/[^"'']*["''][^>]*>\r?\n?', '')
                $updated = [regex]::Replace($updated, '(?is)[ \t]*<script\b[^>]*\bsrc=["'']zadark(?:-custom)?/[^"'']*["''][^>]*>\s*</script>\r?\n?', '')
                $updated = [regex]::Replace($updated, '\s+data-zadark-(?:version|os)="[^"]*"', '')
                $updated = [regex]::Replace($updated, '<body\b[^>]*>', {
                    param($bm)
                    return [regex]::Replace($bm.Value, '\s*\bclass="([^"]*)"', {
                        param($m)
                        $cls = ($m.Groups[1].Value -split '\s+' | Where-Object { $_ -and $_ -notin @('zadark', 'zadark-pc', 'zadark-win32') }) -join ' '
                        if (!$cls) { return '' }
                        return ' class="' + $cls + '"'
                    })
                }, 1)
            }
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
            $removeZaDarkDir = $RemoveZaDark -and ([bool]$inspectData.hasZadarkMain -or [bool]$zaDarkVersion)
        } else {
            $removeCustomDir = Test-Path -LiteralPath (Join-Path $appPath 'pc-dist\zadark-custom')
            $removeZaDarkDir = $RemoveZaDark -and (Test-Path -LiteralPath (Join-Path $appPath 'pc-dist\zadark'))
        }
        $removeCount = $textChanges.Count + $(if ($removeCustomDir) { 1 } else { 0 }) + $(if ($removeZaDarkDir) { 1 } else { 0 })
        if ($CheckOnly) {
            $zaDarkInfo = if ($zaDarkVersion) { " + ZaDark $zaDarkVersion" } else { '' }
            Write-Host "Phiên bản Zalo: $version$zaDarkInfo (định dạng: $formatLabel)"
            Write-Host "Số mục cần gỡ: $removeCount"
            return
        }
        if ($removeCount -eq 0) {
            Write-StepItem '*' $(if ($RemoveZaDark) { 'Không tìm thấy thành phần Tiện ích CuongTQ hoặc ZaDark nào đang cài.' } else { 'Không tìm thấy thành phần Tiện ích CuongTQ nào đang cài.' })
            Write-Host "Phiên bản Zalo: $version (định dạng: $formatLabel)"
            Write-Host $(if ($RemoveZaDark) { 'Zalo hiện đã ở trạng thái gốc (chưa cài CuongTQ hoặc ZaDark).' } else { 'Zalo hiện chưa cài Tiện ích CuongTQ.' })
            return
        }
        foreach ($rel in $textChanges.Keys) {
            $desc = $integrationDescriptions[$rel]
            if ($desc) { Write-StepItem '-' "Gỡ tích hợp khỏi $rel ($desc)" }
            else { Write-StepItem '-' "Gỡ tích hợp khỏi $rel" }
        }
        if ($removeCustomDir) {
            Write-StepItem '-' 'Xóa thư mục tiện ích pc-dist\zadark-custom\'
        }
        if ($removeZaDarkDir) {
            Write-StepItem '-' 'Xóa thư mục lõi ZaDark pc-dist\zadark\'
            Write-StepItem '*' 'Giữ nguyên dữ liệu sao lưu hội thoại.'
        } else {
            Write-StepItem '*' 'Giữ nguyên lõi ZaDark gốc và dữ liệu sao lưu hội thoại.'
        }
    } else {
        Write-StepHeader 2 5 'So sánh và liệt kê các thành phần cần cài đặt / cập nhật...'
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
                if (!$workingMain.Contains($zaDarkMainReq)) {
                    throw 'Không tìm thấy điểm nạp main trong bootstrap.js để tích hợp lõi ZaDark.'
                }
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
            # Run only in the primary instance, after Zalo's bootstrap checks.
            $anchor = "require('./main-dist/main');"
            if (!$workingMain.Contains($anchor)) { throw 'Không tìm thấy điểm nạp main của Zalo.' }
            $workingMain = $workingMain.Replace($anchor, $require + $newline + '    ' + $anchor)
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
            Write-Host "Kiểm tra cấu trúc, chưa thử khởi động: Zalo $version + $zaDarkNote (định dạng: $formatLabel, xử lý: $engineNote)"
            Write-Host "Số tệp cần cập nhật: $totalUpdateCount"
            return
        }
        if ($totalUpdateCount -eq 0) {
            Write-StepItem '[OK]' 'Tất cả thành phần đã ở phiên bản mới nhất.'
            Write-Host "Kiểm tra cấu trúc, chưa thử khởi động: Zalo $version + ZaDark $zaDarkVersion (định dạng: $formatLabel)"
            Write-Host 'ZaDark CuongTQ đã được cài đúng phiên bản này.'
            return
        }
        if ($installBundledZaDark) {
            $zCount = @($binaryCopies.Keys | Where-Object { $_ -like 'pc-dist\zadark\*' }).Count
            Write-StepItem '+' "Cài kèm lõi ZaDark $zaDarkVersion ($zCount tệp)"
        }
        foreach ($rel in $textChanges.Keys) {
            $desc = $integrationDescriptions[$rel]
            if ($desc) { Write-StepItem '+' "Cập nhật tích hợp: $rel ($desc)" }
            else { Write-StepItem '+' "Cập nhật tích hợp: $rel" }
        }
        foreach ($rel in ($binaryCopies.Keys | Where-Object { $_ -like 'pc-dist\zadark-custom\*' })) {
            $leaf = Split-Path -Leaf $rel
            $desc = $fileDescriptions[$leaf]
            if ($desc) { Write-StepItem '+' "Cài/cập nhật: $leaf ($desc)" }
            else { Write-StepItem '+' "Cài/cập nhật: $rel" }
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
        Write-StepHeader 3 5 'Sao lưu tệp app.asar gốc...'
        $backupAsar = Join-Path $original 'app.asar'
        $originalHash = Get-Sha256 $appPath
        [IO.File]::Copy($appPath, $backupAsar, $true)
        if ((Get-Sha256 $backupAsar) -cne $originalHash) { throw 'Bản sao không khớp. Dừng cài đặt.' }
        Write-StepItem '[OK]' "Đã sao lưu tại: $backupAsar"
        Write-StepHeader 4 5 $(if ($Uninstall) { 'Đóng gói và gỡ bỏ khỏi app.asar...' } else { 'Đóng gói và áp dụng tệp mới vào app.asar...' })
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
        if ($Uninstall -and $removeZaDarkDir) {
            $manifest['pc-dist/zadark'] = $null
        }
        $manifestPath = Join-Path $staging 'manifest.json'
        [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json), $utf8)
        $patchedAsar = Join-Path $staging 'app.asar'
        Show-InstallProgress 10 'Đang đóng gói app.asar...'
        Invoke-AsarPatch -NodeExe $nodeExe -SrcAsarPath $appPath -DstAsarPath $patchedAsar -ManifestPath $manifestPath -OnProgress {
            param([int]$pct, [string]$stage)
            $mapped = 10 + [int][Math]::Round($pct * 0.90)
            $label = if ($stage) { $stage } else { 'Đang đóng gói app.asar...' }
            Show-InstallProgress $mapped $label
        }
        Flush-ProgressLine
        Write-StepItem '[OK]' 'Đã đóng gói và kiểm chứng toàn vẹn app.asar'
        $installedHash = Get-Sha256 $patchedAsar
        if ((Get-Sha256 $appPath) -cne $originalHash) { throw 'Zalo đã cập nhật trong khi cài. Hãy thử lại.' }
        $zaloWasRunning = Stop-ZaloAndWaitForUnlock -Root $ZaloRoot -LockTargetPath $appPath -IsFile $true
        if ($zaloWasRunning) {
            Write-StepItem '[OK]' 'Đã đóng Zalo để áp dụng thay đổi'
        } else {
            Write-StepItem '-' 'Zalo chưa chạy, bỏ qua bước đóng'
        }
        try {
            [IO.File]::Replace($patchedAsar, $appPath, (Join-Path $staging 'app.asar.previous'))
            Write-StepItem '[OK]' $(if ($Uninstall -and $RemoveZaDark) { 'Đã gỡ Tiện ích CuongTQ và ZaDark gốc khỏi app.asar' } elseif ($Uninstall) { 'Đã gỡ Tiện ích CuongTQ khỏi app.asar' } else { 'Đã áp dụng app.asar mới' })
            if (-not $Uninstall) {
                $versionExePath = Join-Path $ZaloRoot "Zalo-$version\Zalo.exe"
                if (Test-Path -LiteralPath $versionExePath -PathType Leaf) {
                    $fuseRes = Disable-ZaloAsarIntegrityFuse -ZaloExePath $versionExePath
                    switch ($fuseRes.Status) {
                        'disabled' {
                            Write-StepItem '[OK]' "Đã tắt kiểm tra ASAR integrity trong Zalo.exe (backup: $($fuseRes.Backup))"
                        }
                        'already_disabled' {
                            Write-StepItem '-' 'ASAR integrity trong Zalo.exe đã được tắt sẵn'
                        }
                        'not_found' {
                            Write-StepItem '-' 'Không tìm thấy Electron fuse wire trong Zalo.exe (bản cũ)'
                        }
                    }
                }
            }
        } catch {
            try {
                [IO.File]::Copy($backupAsar, $appPath, $true)
            } catch {
                throw "Thao tác lỗi và chưa khôi phục được app.asar. Bản sao: $backup"
            }
            throw
        }
    } else {
        Write-StepHeader 3 5 'Sao lưu các tệp sẽ thay đổi...'
        $applied = [System.Collections.Generic.List[string]]::new()
        $newFiles = [System.Collections.Generic.List[string]]::new()
        $allRelatives = @($textChanges.Keys) + @($binaryCopies.Keys)
        $totalSteps = [Math]::Max(1, $allRelatives.Count + $(if ($Uninstall -and $removeCustomDir) { 1 } else { 0 }))
        $idx = 0
        foreach ($relative in $allRelatives) {
            $idx++
            Show-InstallProgress ([int][Math]::Round(($idx / $totalSteps) * 100)) "Đang chuẩn bị tệp ($idx/$totalSteps)..."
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
        $zaDarkDirPath = Join-Path $appPath 'pc-dist\zadark'
        $backupZaDarkDir = Join-Path $original 'pc-dist\zadark'
        if ($Uninstall -and $removeZaDarkDir -and (Test-Path -LiteralPath $zaDarkDirPath)) {
            [void][IO.Directory]::CreateDirectory((Split-Path -Parent $backupZaDarkDir))
            Copy-Item -LiteralPath $zaDarkDirPath -Destination $backupZaDarkDir -Recurse -Force
        }
        [IO.File]::WriteAllLines((Join-Path $backup 'added-files.txt'), $newFiles, $utf8)
        Flush-ProgressLine
        Write-StepItem '[OK]' "Đã sao lưu tại: $backup"

        Write-StepHeader 4 5 $(if ($Uninstall) { 'Gỡ bỏ các tệp khỏi thư mục Zalo...' } else { 'Áp dụng các tệp vào thư mục Zalo...' })
        $zaloWasRunning = Stop-ZaloAndWaitForUnlock -Root $ZaloRoot -LockTargetPath $appPath -IsFile $false
        if ($zaloWasRunning) {
            Write-StepItem '[OK]' 'Đã đóng Zalo để áp dụng thay đổi'
        } else {
            Write-StepItem '-' 'Zalo chưa chạy, bỏ qua bước đóng'
        }
        $removedCustomDir = $false
        $removedZaDarkDir = $false
        try {
            foreach ($relative in $allRelatives) {
                $next = Join-Path $staging $relative
                $target = Join-Path $appPath $relative
                [void][IO.Directory]::CreateDirectory((Split-Path -Parent $target))
                if ($newFiles.Contains($relative)) {
                    [IO.File]::Move($next, $target)
                } else {
                    [IO.File]::Replace($next, $target, "$next.previous")
                }
                $applied.Add($relative)
                Write-StepItem '[OK]' $(if ($Uninstall) { "Đã gỡ tích hợp: $relative" } else { "Đã cập nhật: $relative" })
            }
            if ($Uninstall -and $removeCustomDir -and (Test-Path -LiteralPath $customDirPath)) {
                Remove-Item -LiteralPath $customDirPath -Recurse -Force
                $removedCustomDir = $true
                Write-StepItem '[OK]' 'Đã xóa thư mục pc-dist\zadark-custom\'
            }
            if ($Uninstall -and $removeZaDarkDir -and (Test-Path -LiteralPath $zaDarkDirPath)) {
                Remove-Item -LiteralPath $zaDarkDirPath -Recurse -Force
                $removedZaDarkDir = $true
                Write-StepItem '[OK]' 'Đã xóa thư mục pc-dist\zadark\'
            }
        } catch {
            Restore-DirectoryChanges
            throw
        }
    }

    Write-StepHeader 5 5 'Kiểm tra khởi động Zalo'
    if (!$NoRelaunch) {
        try {
            if (!(Start-ZaloApp $ZaloRoot $version)) { throw "Không thấy cửa sổ Zalo $version phản hồi ổn định." }
            Write-StepItem '[OK]' "Zalo $version đã phản hồi ổn định."
        } catch {
            $reason = $_.Exception.Message
            if (!$isPackedAsar) {
                [void](Stop-ZaloAndWaitForUnlock -Root (Join-Path $ZaloRoot "Zalo-$version") -LockTargetPath $appPath -IsFile $false)
                Restore-DirectoryChanges
                if ($zaloWasRunning -and !(Get-ZaloProcessesForRoot $ZaloRoot)) { [void](Start-ZaloApp $ZaloRoot $version) }
                throw "$reason Đã khôi phục các tệp trong thư mục. Bản sao: $backup"
            }
            if ((Get-Sha256 $backupAsar) -cne $originalHash -or (Get-Sha256 $appPath) -cne $installedHash) {
                throw "$reason Tệp đã thay đổi, không ghi đè. Bản sao: $backup"
            }
            # An update may have started a different client. Never close it on rollback.
            $versionRoot = Join-Path $ZaloRoot "Zalo-$version"
            [void](Stop-ZaloAndWaitForUnlock -Root $versionRoot -LockTargetPath $appPath -IsFile $true)
            $restore = Join-Path $staging 'restore.asar'
            [IO.File]::Copy($backupAsar, $restore)
            if ((Get-Sha256 $restore) -cne $originalHash -or (Get-Sha256 $appPath) -cne $installedHash) {
                throw "Không thể xác minh trước khôi phục. Bản sao: $backup"
            }
            [IO.File]::Replace($restore, $appPath, (Join-Path $staging 'failed.asar'))
            if ((Get-Sha256 $appPath) -cne $originalHash) { throw "Khôi phục không khớp. Bản sao: $backup" }
            Write-StepItem '[OK]' 'Đã tự khôi phục app.asar và kiểm tra SHA-256.'
            if ($zaloWasRunning -and !(Get-ZaloProcessesForRoot $ZaloRoot) -and !(Start-ZaloApp $ZaloRoot $version)) {
                throw "$reason Đã khôi phục tệp gốc nhưng chưa xác nhận cửa sổ. Bản sao: $backup"
            }
            throw "$reason Đã khôi phục phiên bản trước. Bản sao: $backup"
        }
    } else {
        Write-StepItem '-' 'NoRelaunch: bỏ qua kiểm tra khởi động và tự khôi phục.'
    }

    if ($Uninstall) {
        if ($RemoveZaDark) {
            Write-Host "Phiên bản Zalo: $version (đã gỡ cả ZaDark gốc, định dạng: $formatLabel)"
            Write-Host 'Đã gỡ Tiện ích CuongTQ và ZaDark gốc. Dữ liệu sao lưu hội thoại được giữ nguyên.'
        } else {
            $zaDarkInfo = if ($zaDarkVersion) { " (giữ nguyên ZaDark $zaDarkVersion)" } else { '' }
            Write-Host "Phiên bản Zalo: $version$zaDarkInfo (định dạng: $formatLabel)"
            Write-Host 'Đã gỡ Tiện ích CuongTQ. Dữ liệu sao lưu hội thoại được giữ nguyên.'
        }
    } else {
        $bundledNote = if ($installBundledZaDark) { " + cài kèm ZaDark $zaDarkVersion" } else { " + ZaDark $zaDarkVersion" }
        Write-Host "Phiên bản Zalo: $version$bundledNote (định dạng: $formatLabel)"
        Write-Host "Đã cài Tiện ích CuongTQ cho Zalo $version (ZaDark $zaDarkVersion)."
    }
    Write-Host "Bản sao tệp chương trình: $backup"
    if ($NoRelaunch) { return }
    foreach ($pruneRule in @(
        @{ Filter = 'CuongTQ-backup-*'; Keep = 2 },
        @{ Filter = 'CuongTQ-uninstall-backup-*'; Keep = 1 }
    )) {
        try {
            $oldDirs = @(Get-ChildItem -LiteralPath $resources -Directory -Filter $pruneRule.Filter -ErrorAction SilentlyContinue |
                Sort-Object -Property LastWriteTime -Descending |
                Select-Object -Skip $pruneRule.Keep)
            foreach ($oldDir in $oldDirs) {
                Remove-Item -LiteralPath $oldDir.FullName -Recurse -Force -ErrorAction SilentlyContinue
            }
        } catch {}
    }
} catch {
    if ($script:ProgressShown) { Write-Host '' }
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
