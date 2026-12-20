param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\Zalo-Notifications.ps1"
Add-Type -AssemblyName PresentationFramework, System.Windows.Forms
[xml]$markup = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
 Title="Nhật ký Zalo • CuongTQ 1.0.2 Preview" Width="870" Height="660" MinWidth="750" MinHeight="520"
 WindowStartupLocation="CenterScreen" FontFamily="Segoe UI" FontSize="14" Background="#F3F6FA" Foreground="#172D44">
 <Window.Resources>
  <Style TargetType="Button">
   <Setter Property="Padding" Value="15,8"/><Setter Property="Margin" Value="0,0,8,0"/>
   <Setter Property="Background" Value="White"/><Setter Property="BorderBrush" Value="#BED0DC"/>
   <Setter Property="Cursor" Value="Hand"/>
  </Style>
 </Window.Resources>
 <DockPanel Margin="24">
  <StackPanel DockPanel.Dock="Top">
   <TextBlock Text="Nhật ký thông báo Zalo" FontSize="26" FontWeight="SemiBold"/>
   <TextBlock TextWrapping="Wrap" Margin="0,7,0,14" Foreground="#41586D"
    Text="Chỉ lưu tiêu đề và nội dung thông báo Windows nhận sau khi bấm Bắt đầu. Tin có thể bị rút gọn, ẩn hoặc không có thông báo. Bản đã lưu vẫn còn khi tin bị thu hồi."/>
   <StackPanel Orientation="Horizontal">
    <Button Name="Choose" Content="Chọn thư mục"/>
    <Button Name="Start" Content="Bắt đầu" Background="#075E79" Foreground="White" IsEnabled="False"/>
    <Button Name="Stop" Content="Dừng" IsEnabled="False"/>
    <Button Name="Reload" Content="Đọc lại" IsEnabled="False"/>
    <Button Name="Selected" Content="Lưu chọn lọc" ToolTip="Tin gửi đi, nhóm tắt thông báo và tệp đã tải"/>
   </StackPanel>
   <TextBlock Name="Folder" Margin="0,10,0,0" TextWrapping="Wrap" Text="Chưa chọn nơi lưu. Tệp JSON không mã hóa. Tránh thư mục chia sẻ hoặc đồng bộ."/>
   <TextBlock Name="Status" Margin="0,6,0,15" Foreground="#075E79" FontWeight="SemiBold" TextWrapping="Wrap" Text="Đang tắt • Đóng cửa sổ để kết thúc phiên."/>
   <TextBlock Text="Tìm trong tiêu đề hoặc nội dung đã lưu" Margin="0,0,0,5"/>
   <TextBox Name="Search" Padding="9,6" Margin="0,0,0,10"/>
  </StackPanel>
  <TextBlock DockPanel.Dock="Bottom" TextWrapping="Wrap" Foreground="#52677D" Margin="0,10,0,0"
   Text="Mỗi dòng là một thông báo, không xác nhận tin đã bị thu hồi. Các nhóm trùng tên không được gộp."/>
  <TextBox DockPanel.Dock="Bottom" Name="Detail" IsReadOnly="True" TextWrapping="Wrap" VerticalScrollBarVisibility="Auto" Height="104" Margin="0,10,0,0" Padding="10"/>
  <ListView Name="History" SelectionMode="Single" ScrollViewer.HorizontalScrollBarVisibility="Auto">
   <ListView.View><GridView>
    <GridViewColumn Header="Lúc nhận" Width="150" DisplayMemberBinding="{Binding Time}"/>
    <GridViewColumn Header="Tiêu đề" Width="200" DisplayMemberBinding="{Binding Title}"/>
    <GridViewColumn Header="Nội dung thông báo" Width="385" DisplayMemberBinding="{Binding Body}"/>
   </GridView></ListView.View>
  </ListView>
 </DockPanel>
</Window>
"@
$window = [Windows.Markup.XamlReader]::Load([Xml.XmlNodeReader]::new($markup))
$ui = @{}
foreach ($name in 'Choose','Start','Stop','Reload','Selected','Folder','Status','Search','History','Detail') {
    $ui[$name] = $window.FindName($name)
    if (!$ui[$name]) { throw "Thiếu thành phần $name" }
}
$state = @{ Directory=''; Source=$null; Seen=@{}; Rows=@(); Bad=0 }
$timer = [Windows.Threading.DispatcherTimer]::new()
$timer.Interval = [TimeSpan]::FromSeconds(1)
function Refresh-List {
    $search = $ui.Search.Text.Trim()
    $ui.History.ItemsSource = @($state.Rows | Where-Object {
        !$search -or $_.Title.IndexOf($search, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
        $_.Body.IndexOf($search, [StringComparison]::OrdinalIgnoreCase) -ge 0
    })
    $ui.Detail.Text = ''
}
function Format-Item($item) {
    [pscustomobject]@{
        Time = ([DateTimeOffset]$item.receivedAt).LocalDateTime.ToString('dd/MM/yyyy HH:mm:ss')
        Title = [string]$item.title
        Body = [string]$item.body
    }
}
function Show-Status {
    $mode = if ($state.Source) { 'Đang lưu • Giữ cửa sổ mở' } else { 'Đang tắt' }
    $ui.Status.Text = "$mode   |   $($state.Rows.Count) thông báo   |   $($state.Bad) tệp lỗi"
}
function Load-History {
    $data = Read-ToastHistory $state.Directory
    $state.Rows = @($data.Rows | ForEach-Object { Format-Item $_ })
    $state.Bad = $data.Damaged
    Refresh-List
    Show-Status
}
function Stop-Session {
    $timer.Stop()
    $state.Source = $null
    $state.Seen = @{}
    $ui.Choose.IsEnabled = $true
    $ui.Stop.IsEnabled = $false
    $ui.Start.IsEnabled = [bool]$state.Directory
    Show-Status
}
$ui.Selected.Add_Click({
    $scriptPath=Join-Path $PSScriptRoot 'Luu-Chon-Loc.ps1'
    if (!(Test-Path -LiteralPath $scriptPath -PathType Leaf)) { $ui.Status.Text='Thiếu Luu-Chon-Loc.ps1'; return }
    Start-Process -FilePath "$PSHOME\powershell.exe" -WindowStyle Hidden -ArgumentList @('-NoProfile','-STA','-ExecutionPolicy','Bypass','-File',('"'+$scriptPath+'"'))
})
$ui.Choose.Add_Click({
    $picker = [System.Windows.Forms.FolderBrowserDialog]::new()
    $picker.Description = 'Chọn nơi lưu cục bộ. Công cụ sẽ tạo thư mục con ZaloNotifications.'
    try {
        if ($picker.ShowDialog() -ne 'OK') { return }
        $dir = Join-Path $picker.SelectedPath 'ZaloNotifications'
        [void][IO.Directory]::CreateDirectory($dir)
        $state.Directory = $dir
        $ui.Folder.Text = $dir
        $state.Rows = @()
        Refresh-List
        $ui.Start.IsEnabled = $true
        $ui.Reload.IsEnabled = $true
        Load-History
    } catch { $ui.Status.Text = 'Không mở được thư mục. Hãy kiểm tra quyền truy cập.' }
    finally { $picker.Dispose() }
})
$ui.Start.Add_Click({
    if (!$state.Directory -or $state.Source) { return }
    $message = "Lưu thông báo Zalo mới ở dạng văn bản tại " + $state.Directory +
        [Environment]::NewLine + "Người có quyền đọc thư mục có thể xem nội dung, kể cả sau khi tin bị thu hồi. Bắt đầu lưu?"
    if ([Windows.MessageBox]::Show($window, $message, 'Xác nhận nơi lưu', 'YesNo', 'Warning', 'No') -ne 'Yes') { return }
    try {
        $state.Source = New-ToastSource
        $ui.Start.IsEnabled = $false
        $ui.Choose.IsEnabled = $false
        $ui.Stop.IsEnabled = $true
        $timer.Start()
        Show-Status
    } catch { Stop-Session; $ui.Status.Text = $_.Exception.Message }
})
$timer.Add_Tick({
    if (!$state.Source) { return }
    try {
        foreach ($item in (Read-NewZaloToast $state.Source)) {
            if (Save-ToastSnapshot $item $state.Directory $state.Source.Started $state.Seen) {
                $state.Rows = @((Format-Item $item)) + $state.Rows
                Refresh-List
                Show-Status
            }
        }
    } catch {
        Stop-Session
        $ui.Status.Text = 'Đã dừng. ' + $_.Exception.Message
    }
})
$ui.Stop.Add_Click({ Stop-Session })
$window.Add_Closed({ Stop-Session })
$ui.Reload.Add_Click({ try { Load-History } catch { $ui.Status.Text = 'Không đọc được kho đã chọn.' } })
$ui.Search.Add_TextChanged({ Refresh-List })
$ui.History.Add_SelectionChanged({
    $row = $ui.History.SelectedItem
    if ($row) { $ui.Detail.Text = $row.Time + '   ' + $row.Title + [Environment]::NewLine + $row.Body }
})
if ($CheckOnly) {
    if ($timer.IsEnabled -or $ui.Start.IsEnabled -or $state.Source) { throw 'Unexpected active session' }
    $state.Rows = @((Format-Item ([pscustomobject]@{receivedAt=[DateTimeOffset]::UtcNow;title='Zalo Test';body='ZDC TEST 102'})))
    $ui.Search.Text = 'TEST 102'
    if ($ui.History.Items.Count -ne 1) { throw 'Search failed' }
    $ui.History.SelectedIndex = 0
    if (!$ui.Detail.Text.Contains('ZDC TEST 102')) { throw 'Detail failed' }
    $ui.Search.Text = 'not found'
    if ($ui.History.Items.Count) { throw 'Filter failed' }
    $window.Close()
    Write-Output 'PASS: window, opt-in, search, preview, stop'
    return
}
[void]$window.ShowDialog()
