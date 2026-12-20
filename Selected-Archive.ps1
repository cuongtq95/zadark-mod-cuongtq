# A user-selected archive is independent of the Zalo account and private application files.
function New-SelectedChat([string]$Root, [string]$Name) {
    if (!$Name.Trim()) { throw 'Nhập tên hội thoại.' }
    $id = [guid]::NewGuid().ToString('N')
    $folder = Join-Path $Root "manual-$id\messages"
    [void][IO.Directory]::CreateDirectory($folder)
    $chat = [pscustomobject]@{conversation=$Name.Trim(); conversationId="manual-$id"; count=0; messages=@()}
    Write-SelectedChat $folder $chat
    return $folder
}

function Get-SelectedChat([string]$Folder) {
    $file = Join-Path $Folder 'messages.json'
    $chat = [IO.File]::ReadAllText($file, [Text.UTF8Encoding]::new($false,$true)) | ConvertFrom-Json -ErrorAction Stop
    $id = Split-Path (Split-Path $Folder -Parent) -Leaf
    if ($id -notmatch '^(manual|auto)-[0-9a-f]{32}$' -or $chat.conversationId -cne $id -or
        !$chat.conversation -or $chat.messages -isnot [array] -or $chat.count -ne $chat.messages.Count) {
        throw 'Kho không hợp lệ hoặc sai mã hội thoại. Đã giữ nguyên tệp.'
    }
    foreach ($row in $chat.messages) {
        if (!$row.id -or !$row.content) { throw 'Dữ liệu không đầy đủ. Đã dừng lưu.' }
    }
    return $chat
}

function Write-SelectedChat($Folder, $Chat) {
    $file = Join-Path $Folder 'messages.json'
    $tmp = Join-Path $Folder ([guid]::NewGuid().ToString('N') + '.tmp')
    $utf8 = [Text.UTF8Encoding]::new($false,$true)
    try {
        $json = $Chat | ConvertTo-Json -Depth 12 -Compress
        [IO.File]::WriteAllText($tmp, $json, $utf8)
        $check = [IO.File]::ReadAllText($tmp, $utf8)
        if ($check -cne $json -or ($check | ConvertFrom-Json).count -ne $Chat.count) { throw 'Lỗi kiểm tra tệp tạm.' }
        if ([IO.File]::Exists($file)) { [IO.File]::Replace($tmp,$file,"$file.previous") }
        else { [IO.File]::Move($tmp,$file) }
    } finally { if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) } }
}

function Copy-SelectedMedia([string]$Folder, [string]$Source) {
    $ext = [IO.Path]::GetExtension($Source).ToLowerInvariant()
    if ($ext -notin '.jpg','.jpeg','.png','.mp4') { throw 'Chỉ hỗ trợ JPG, PNG và MP4.' }
    $dir = Join-Path $Folder 'media'
    [void][IO.Directory]::CreateDirectory($dir)
    $tmp = Join-Path $dir ([guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::Copy($Source,$tmp,$false)
        $stream = [IO.File]::OpenRead($tmp)
        try {
            $header = [byte[]]::new(12)
            if ($stream.Read($header,0,12) -lt 12) { throw 'Tệp quá ngắn.' }
            $hex = [BitConverter]::ToString($header)
            if (($ext -eq '.png' -and !$hex.StartsWith('89-50-4E-47-0D-0A-1A-0A')) -or
                ($ext -in '.jpg','.jpeg' -and !$hex.StartsWith('FF-D8-FF')) -or
                ($ext -eq '.mp4' -and [Text.Encoding]::ASCII.GetString($header,4,4) -ne 'ftyp')) {
                throw 'Nội dung không khớp loại tệp.'
            }
        } finally { $stream.Dispose() }
        $hash = (Get-FileHash -LiteralPath $tmp -Algorithm SHA256).Hash
        if ($hash -ne (Get-FileHash -LiteralPath $Source -Algorithm SHA256).Hash) { throw 'Tệp nguồn thay đổi khi đang sao chép.' }
        $target = Join-Path $dir "$hash$ext"
        if ([IO.File]::Exists($target)) {
            if ((Get-FileHash -LiteralPath $target).Hash -ne $hash) { throw 'Bản lưu không khớp. Đã giữ nguyên.' }
        } else { [IO.File]::Move($tmp,$target) }
        return "$hash$ext"
    } finally { if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) } }
}

function Resolve-SelectedMedia([string]$Folder,[string]$Key) {
    if ($Key -cnotmatch '^[A-F0-9]{64}\.(jpg|jpeg|png|mp4)\z') { throw 'Mã tệp không hợp lệ.' }
    $file = Join-Path $Folder "media\$Key"
    if (![IO.File]::Exists($file) -or (Get-FileHash -LiteralPath $file).Hash -cne $Key.Substring(0,64)) {
        throw 'Bản lưu không còn hoặc bị hỏng.'
    }
    return $file
}

function Add-SelectedMessage([string]$Folder, [string]$Text, [string]$Sender, [bool]$Mine, [string]$SentTime, [string]$Source) {
    if (!$Text.Trim() -and !$Source) { throw 'Dán nội dung hoặc chọn tệp cần lưu.' }
    $timestamp = 0
    if ($SentTime.Trim()) {
        $date = [DateTime]::ParseExact($SentTime.Trim(),'dd/MM/yyyy HH:mm',[Globalization.CultureInfo]::InvariantCulture)
        $timestamp = [DateTimeOffset]::new($date,[TimeSpan]::FromHours(7)).ToUnixTimeMilliseconds()
    }
    if ((Split-Path (Split-Path $Folder -Parent) -Leaf) -like 'auto-*') { throw 'Kho tự động chỉ dùng để xem.' }
    $lock = [IO.File]::Open((Join-Path $Folder 'write.lock'),'OpenOrCreate','Write','None')
    try {

        $chat = Get-SelectedChat $Folder
        $media = ''
        $type = 'text'
        if ($Source) {
            $media = Copy-SelectedMedia $Folder $Source
            $type = if ($media.EndsWith('.mp4')) { 'video' } else { 'image' }
            if (!$Text.Trim()) { $Text = "[$type] " + [IO.Path]::GetFileName($Source) }
        }
        $senderName = if ($Mine) { 'Tôi' } elseif (!$Sender.Trim() -or $Sender.Trim() -eq 'Tôi') { 'Chưa rõ người gửi' } else { $Sender.Trim() }
        $row = [pscustomobject]@{
            id=[guid]::NewGuid().ToString('N'); content=$Text; type=$type; sender=$senderName
            timestamp=$timestamp; time=$SentTime.Trim(); savedAt=[DateTimeOffset]::UtcNow.ToString('o')
            mediaKey=$media; source='manual'; fromMe=$Mine
        }
        $chat.messages = @($chat.messages) + @($row)
        $chat.count = $chat.messages.Count
        Write-SelectedChat $Folder $chat
        return $row
    } finally { $lock.Dispose() }
}
