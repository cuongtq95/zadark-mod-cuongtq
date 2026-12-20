# Manual integration test. Only a fixed synthetic marker can reach the temporary store.
param([ValidateRange(10,300)][int]$Seconds = 180)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\Zalo-Notifications.ps1"
$source = New-ToastSource
$folder = Join-Path ([IO.Path]::GetTempPath()) ('zdc-sample-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($folder)
try {
    $seen = @{}
    $until = $source.Started.AddSeconds($Seconds)
    Write-Output 'READY'
    while ([DateTimeOffset]::UtcNow -lt $until) {
        $items = @(Read-NewZaloToast $source -SampleOnly)
        foreach ($item in $items) {
            if ($item.title -cne 'Zalo Test' -or $item.body -cne 'ZDC TEST 102') { throw 'Invalid sample' }
            if (Save-ToastSnapshot $item $folder $source.Started $seen) {
                Write-Output 'SAMPLE SAVED'
            }
        }
        if (!$items.Count -and $seen.Count) {
            $history = Read-ToastHistory $folder
            if ($history.Rows.Count -ne $seen.Count -or $history.Rows[0].body -cne 'ZDC TEST 102') { throw 'Read failed' }
            Write-Output 'PASS: sample still readable after notification disappeared'
            return
        }
        Start-Sleep -Milliseconds 900
    }
    throw "No complete sample cycle. Saved: $($seen.Count)"
} finally {
    Remove-Item -LiteralPath $folder -Recurse -Force
}
