$ErrorActionPreference='Stop'
. "$PSScriptRoot\..\Selected-Archive.ps1"
$root=Join-Path ([IO.Path]::GetTempPath()) ('selected-'+[guid]::NewGuid().ToString('N'))
try {
    $first=New-SelectedChat $root 'Shop'
    $second=New-SelectedChat $root 'Shop'
    $time=[DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(7)).ToString('dd/MM/yyyy HH:mm')
    [void](Add-SelectedMessage $first 'Đã gửi' '' $true $time '')
    [void](Add-SelectedMessage $second 'Nhóm im lặng' 'An' $false $time '')
    [void](Add-SelectedMessage $first 'Không rõ giờ' '' $false '' '')
    [void](Add-SelectedMessage $first 'Lần ba' 'Châu' $false $time '')
    $chat=Get-SelectedChat $first
    if ($chat.count -ne 3 -or $chat.messages[0].sender -cne 'Tôi' -or $chat.messages[1].timestamp -ne 0) {throw 'Message fields'}
    if ((Get-SelectedChat $second).count -ne 1) {throw 'Same name merged'}
    $cli=Join-Path $PSScriptRoot '..\ra-viec.js'
    node $cli $root '*' 7 $root | Out-Null
    if ($LASTEXITCODE) { throw 'Export failed' }
    $export=Get-ChildItem -LiteralPath $root -Filter 'Ra-viec-*.json'
    $review=[IO.File]::ReadAllText($export.FullName) | ConvertFrom-Json
    $rows=@($review.conversations | ForEach-Object { $_.messages })
    if ($review.conversations.Count -ne 2 -or $rows.Count -ne 3 -or
        @($rows | Where-Object fromMe).Count -ne 1 -or 'Đã gửi' -notin $rows.text -or
        'Nhóm im lặng' -notin $rows.text -or 'Không rõ giờ' -in $rows.text) { throw 'Export direction or date mismatch' }
    $blocked=$false
    try { Resolve-SelectedMedia $first '..\x.mp4' } catch { $blocked=$true }
    if (!$blocked) {throw 'Invalid media key'}
    $fake=Join-Path $root 'wrong.png'
    [IO.File]::WriteAllText($fake,'this is not an image')
    $blocked=$false
    try { Add-SelectedMessage $first '' 'Test' $false '' $fake } catch { $blocked=$true }
    if (!$blocked -or (Get-SelectedChat $first).count -ne 3) {throw 'Invalid attachment'}
    $file=Join-Path $first 'messages.json'
    [IO.File]::WriteAllText($file,'{"messages":')
    $blocked=$false
    try { Add-SelectedMessage $first 'New' '' $true $time '' } catch { $blocked=$true }
    if (!$blocked -or [IO.File]::ReadAllText($file) -cne '{"messages":') {throw 'Corrupt archive overwritten'}
    Write-Output 'PASS: sent, muted sample, separate folders, work review, invalid media, damaged history'
} finally {
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
