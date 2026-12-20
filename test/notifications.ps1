$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\Zalo-Notifications.ps1"
$dir = Join-Path ([IO.Path]::GetTempPath()) ('zdc-test-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($dir)
try {
    $start = [DateTimeOffset]::UtcNow
    $seen = @{}
    $row = [pscustomobject][ordered]@{
        appId='other'; notificationId='1'; receivedAt=$start.ToString('o'); title='Nhóm A'; body='Mẫu'
    }
    if (Save-ToastSnapshot $row $dir $start $seen) { throw 'Unexpected source' }
    $row.appId = 'com.vng.zalo'
    if (Save-ToastSnapshot $row $dir ($start.AddSeconds(1)) $seen) { throw 'Historical snapshot' }
    if (!(Save-ToastSnapshot $row $dir $start $seen)) { throw 'Not saved' }
    if (Save-ToastSnapshot $row $dir $start $seen) { throw 'Duplicate' }
    if (Save-ToastSnapshot $row $dir $start @{}) { throw 'Duplicate after reload' }
    $row.body = 'Nội dung cập nhật'
    if (!(Save-ToastSnapshot $row $dir $start $seen)) { throw 'Update lost' }
    $row.notificationId = '2'
    if (!(Save-ToastSnapshot $row $dir $start $seen)) { throw 'Different notification lost' }
    $history = Read-ToastHistory $dir
    if ($history.Rows.Count -ne 3 -or 'Mẫu' -notin $history.Rows.body) { throw 'Original missing' }
    $key = Get-ToastKey ($row | ConvertTo-Json -Compress)
    $file = Join-Path $dir "toast-$key.json"
    [IO.File]::WriteAllText($file, '{')
    $failed = $false
    try { Save-ToastSnapshot $row $dir $start @{} } catch { $failed = $true }
    if (!$failed -or [IO.File]::ReadAllText($file) -ne '{') { throw 'Overwrote damaged archive' }
    $history = Read-ToastHistory $dir
    if ($history.Damaged -ne 1 -or $history.Rows.Count -ne 2) { throw 'Damage check failed' }
    if (Get-ChildItem -LiteralPath $dir -Filter '*.tmp') { throw 'Temporary file left behind' }
    Write-Output 'PASS: opt-in cutoff, app filter, deduplication, edits, separate notifications, integrity'
} finally {
    Remove-Item -LiteralPath $dir -Recurse -Force
}

# Exercise the same field extraction as the interactive mode with no Windows access.
$now = [DateTimeOffset]::UtcNow
$visual = [pscustomobject]@{}
$visual | Add-Member ScriptMethod GetBinding {
    param($template)
    if ($template -ne 'ToastGeneric') { throw 'Unexpected template' }
    return $this
}
$visual | Add-Member ScriptMethod GetTextElements {
    @([pscustomobject]@{ Text='Zalo Test' }, [pscustomobject]@{ Text='ZDC TEST 102' })
}
$listener = [pscustomobject]@{ Result=@(
    [pscustomobject]@{ AppInfo=@{ AppUserModelId='other' }; CreationTime=$now; Id=1 }
    [pscustomobject]@{ AppInfo=@{ AppUserModelId='com.vng.zalo' }; CreationTime=$now.AddMinutes(-1); Id=2 }
    [pscustomobject]@{ AppInfo=@{ AppUserModelId='com.vng.zalo' }; CreationTime=$now; Id=3; Notification=@{ Visual=$visual } }
)}
$listener | Add-Member ScriptMethod GetAccessStatus { 'Allowed' }
$listener | Add-Member ScriptMethod GetNotificationsAsync { return $this }
$listener | Add-Member ScriptMethod Wait { return $true }
$fakeTask = [pscustomobject]@{}
$fakeTask | Add-Member ScriptMethod Invoke { param($target,$inputs) return $inputs[0] }
$source = @{ Listener=$listener; AsTask=$fakeTask; Started=$now.AddSeconds(-1); Kind='Toast' }
$events = @(Read-NewZaloToast $source)
if ($events.Count -ne 1 -or $events[0].body -cne 'ZDC TEST 102' -or $events[0].notificationId -ne '3') { throw 'Extraction failed' }
$listener | Add-Member ScriptMethod GetAccessStatus { 'Denied' } -Force
$stopped = $false
try { Read-NewZaloToast $source } catch { $stopped = $true }
if (!$stopped) { throw 'Access revocation ignored' }
Write-Output 'PASS: synthetic notification feed and revoked access'
