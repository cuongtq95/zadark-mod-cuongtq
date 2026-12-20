# Windows PowerShell 5.1. Only explicitly started sessions may read new Zalo notifications.
function New-ToastSource {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $listener = [Windows.UI.Notifications.Management.UserNotificationListener,Windows.UI.Notifications,ContentType=WindowsRuntime]::Current
    if ([string]$listener.GetAccessStatus() -ne 'Allowed') {
        throw 'Windows chưa cho phép đọc thông báo. Không thể bắt đầu.'
    }
    $type = [Windows.UI.Notifications.UserNotification,Windows.UI.Notifications,ContentType=WindowsRuntime]
    $list = [System.Collections.Generic.IReadOnlyList`1].MakeGenericType($type)
    $method = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
    return @{
        Listener = $listener
        Kind = [Windows.UI.Notifications.NotificationKinds,Windows.UI.Notifications,ContentType=WindowsRuntime]::Toast
        AsTask = $method.MakeGenericMethod($list)
        Started = [DateTimeOffset]::UtcNow
    }
}

function Read-NewZaloToast($Source, [switch]$SampleOnly) {
    if ([string]$Source.Listener.GetAccessStatus() -ne 'Allowed') { throw 'Quyền đọc thông báo đã bị thu hồi.' }
    $task = $Source.AsTask.Invoke($null, @($Source.Listener.GetNotificationsAsync($Source.Kind)))
    if (!$task.Wait(2500)) { throw 'Windows không phản hồi đúng hạn.' }
    foreach ($item in $task.Result) {
        if ($item.AppInfo.AppUserModelId -ne 'com.vng.zalo') { continue }
        $at = [DateTimeOffset]$item.CreationTime
        if ($at -lt $Source.Started) { continue }
        $binding = $item.Notification.Visual.GetBinding('ToastGeneric')
        if (!$binding) { continue }
        $fields = @($binding.GetTextElements())
        if ($fields.Count -lt 2) { continue }
        if ($SampleOnly) {
            # Never forward real titles, surrounding text, or unrelated messages in diagnostic mode.
            if (!($fields | Select-Object -Skip 1 | Where-Object { $_.Text -match '(^|:\s*)ZDC TEST 102\s*$' })) { continue }
            $title = 'Zalo Test'
            $body = 'ZDC TEST 102'
        } else {
            $title = [string]$fields[0].Text
            $body = ($fields | Select-Object -Skip 1 | ForEach-Object { $_.Text }) -join [Environment]::NewLine
        }
        if ([string]::IsNullOrWhiteSpace($body)) { continue }
        [pscustomobject][ordered]@{
            appId = 'com.vng.zalo'
            notificationId = [string]$item.Id
            receivedAt = $at.ToUniversalTime().ToString('o')
            title = $title
            body = $body
        }
    }
}

function Get-ToastKey([string]$Json) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Json))).Replace('-', '') }
    finally { $sha.Dispose() }
}

function Save-ToastSnapshot($Row, [string]$Directory, [DateTimeOffset]$Started, $Seen) {
    if ($Row.appId -ne 'com.vng.zalo' -or [DateTimeOffset]$Row.receivedAt -lt $Started -or
        [string]::IsNullOrWhiteSpace($Row.body)) { return $false }
    $json = $Row | ConvertTo-Json -Compress
    $key = Get-ToastKey $json
    if ($Seen.ContainsKey($key)) { return $false }
    $file = Join-Path $Directory ("toast-$key.json")
    $utf8 = [Text.UTF8Encoding]::new($false, $true)
    if ([IO.File]::Exists($file)) {
        if ([IO.File]::ReadAllText($file, $utf8) -cne $json) { throw 'Tệp lịch sử bị hỏng. Đã giữ nguyên.' }
        $Seen[$key] = $true
        return $false
    }
    $temp = Join-Path $Directory ([Guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllText($temp, $json, $utf8)
        if ([IO.File]::ReadAllText($temp, $utf8) -cne $json) { throw 'Không xác minh được tệp tạm.' }
        [IO.File]::Move($temp, $file)
        $Seen[$key] = $true
        return $true
    } finally {
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}

function Read-ToastHistory([string]$Directory) {
    $bad = 0
    $rows = foreach ($file in Get-ChildItem -LiteralPath $Directory -File -Filter 'toast-*.json' -ErrorAction Stop) {
        try {
            $json = [IO.File]::ReadAllText($file.FullName)
            if ($file.BaseName -ne ('toast-' + (Get-ToastKey $json))) { throw 'Invalid snapshot' }
            $row = $json | ConvertFrom-Json -ErrorAction Stop
            if ($row.appId -ne 'com.vng.zalo' -or !$row.body) { throw 'Invalid source' }
            $row
        } catch { $bad++ }
    }
    return @{ Rows = @($rows | Sort-Object receivedAt -Descending); Damaged = $bad }
}
