param([switch]$CheckOnly,[string]$TestMedia,[string]$TestInbox)
$ErrorActionPreference='Stop'
. "$PSScriptRoot\Selected-Archive.ps1"
Add-Type -AssemblyName PresentationFramework, System.Windows.Forms
[xml]$markup=@"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" Title="Lưu chọn lọc • CuongTQ" Height="785" Width="535" MinWidth="470" MinHeight="560" FontFamily="Segoe UI" FontSize="14" Background="#F4F7FA" Foreground="#163349">
 <Window.Resources>
  <Style TargetType="Button"><Setter Property="Padding" Value="10,6"/><Setter Property="Margin" Value="0,0,6,0"/><Setter Property="Background" Value="White"/><Setter Property="BorderBrush" Value="#BBCDD5"/></Style>
  <Style TargetType="TextBox"><Setter Property="Padding" Value="6,5"/><Setter Property="BorderBrush" Value="#BBCDD5"/></Style>
 </Window.Resources>
 <DockPanel Margin="16">
  <StackPanel DockPanel.Dock="Top">
   <DockPanel><CheckBox DockPanel.Dock="Right" VerticalAlignment="Center" Name="Pin" Content="Ghim trên cùng"/><TextBlock Text="Lưu chọn lọc" FontSize="24" FontWeight="SemiBold"/></DockPanel>
   <TextBlock Text="Dán tin từ Zalo hoặc chọn tệp đã tải. Bản lưu không mã hóa." Margin="0,4,0,10" TextWrapping="Wrap"/>
   <DockPanel><Button Name="Folder" Content="Mở kho"/><ComboBox Name="Chats" DisplayMemberPath="Label" VerticalContentAlignment="Center"/></DockPanel>
   <TextBlock Name="Path" Text="Chọn thư mục riêng trên máy" TextWrapping="Wrap" FontSize="12" Margin="0,4,0,6"/>
   <DockPanel><Button DockPanel.Dock="Right" Name="Create" Content="Tạo hội thoại"/><TextBox Name="ChatName" ToolTip="Tên hội thoại mới" Margin="0,0,6,0"/></DockPanel>
   <TextBlock Text="Người gửi và giờ gửi (giờ Việt Nam, dd/MM/yyyy HH:mm)" Margin="0,10,0,4"/>
   <DockPanel><CheckBox Name="Mine" Content="Tôi gửi" VerticalAlignment="Center" Margin="0,0,8,0"/><TextBox Name="Sent" DockPanel.Dock="Right" Width="165" ToolTip="Bỏ trống nếu không rõ giờ. Tin thiếu giờ không nằm trong kỳ rà việc."/><TextBox Name="Sender" Margin="0,0,6,0"/></DockPanel>
   <TextBox Name="Text" Height="68" AcceptsReturn="True" TextWrapping="Wrap" VerticalScrollBarVisibility="Auto" Margin="0,8,0,6" ToolTip="Dán nội dung tin nhắn tại đây"/>
   <DockPanel><Button Name="Attach" Content="Ảnh / video"/><Button Name="Clear" Content="Bỏ tệp"/><Button Name="Save" Content="Lưu vào hội thoại" Background="#075E79" Foreground="White"/></DockPanel>
   <TextBlock Name="FileLabel" TextTrimming="CharacterEllipsis" Margin="0,3,0,3"/>
   <TextBlock Name="Status" Foreground="#075E79" TextWrapping="Wrap" Margin="0,0,0,6" Text="Mỗi hội thoại có mã riêng, kể cả khi trùng tên."/>
  </StackPanel>
  <Grid DockPanel.Dock="Bottom" Height="165" Margin="0,8,0,0" Background="#102735">
   <Image Name="Photo" Stretch="Uniform"/>
   <MediaElement Name="Movie" LoadedBehavior="Manual" UnloadedBehavior="Close" Stretch="Uniform"/>
   <Button Name="Replay" Content="Phát lại" HorizontalAlignment="Right" VerticalAlignment="Bottom" Visibility="Collapsed"/>
  </Grid>
  <TextBox Name="Details" DockPanel.Dock="Bottom" Height="52" Margin="0,6,0,0" IsReadOnly="True" TextWrapping="Wrap" VerticalScrollBarVisibility="Auto"/>
  <ListBox Name="History" DisplayMemberPath="Label" ScrollViewer.HorizontalScrollBarVisibility="Disabled"/>
 </DockPanel>
</Window>
"@
$win=[Windows.Markup.XamlReader]::Load([Xml.XmlNodeReader]::new($markup))
$ui=@{}
foreach($n in 'Pin','Folder','Path','Chats','Create','ChatName','Mine','Sender','Sent','Text','Attach','Clear','Save','FileLabel','Status','History','Details','Photo','Movie','Replay'){
    $ui[$n]=$win.FindName($n)
    if (!$ui[$n]) { throw "Missing $n" }
}
$state=@{Root=''; Folder=''; Source=''; Played=$false; Failed=$false}
function Reset-Preview {
    $ui.Movie.Close()
    $ui.Movie.Source=$null
    $ui.Photo.Source=$null
    $ui.Replay.Visibility='Collapsed'
    $ui.Details.Text=''
}
function Open-Media($file) {
    if ($file.EndsWith('.mp4')) {
        $ui.Movie.Source=[Uri]::new($file)
        $ui.Replay.Visibility='Visible'
        $ui.Movie.Play()
    } else {
        $image=[Windows.Media.Imaging.BitmapImage]::new()
        $image.BeginInit()
        $image.CacheOption='OnLoad'
        $image.UriSource=[Uri]::new($file)
        $image.EndInit()
        $ui.Photo.Source=$image
    }
}
function Load-Items {
    Reset-Preview
    $ui.History.ItemsSource=$null
    if (!$state.Folder) { return }
    $chat=Get-SelectedChat $state.Folder
    $ui.History.ItemsSource=@(foreach ($row in ($chat.messages | Sort-Object savedAt -Descending)) {
        $date=if ($row.timestamp -and !$row.time) { [DateTimeOffset]::FromUnixTimeMilliseconds([long]$row.timestamp).ToOffset([TimeSpan]::FromHours(7)).ToString('dd/MM/yyyy HH:mm') } elseif ($row.time) { $row.time } else { 'Chưa rõ giờ' }
        [pscustomobject]@{Label="$date  ·  $($row.sender)  ·  " + ($row.content -replace '\s+',' '); Row=$row}
    })
}
function Load-Chats([string]$Selected) {
    $state.Folder=''
    $ui.Chats.ItemsSource=$null
    Load-Items
    $bad=0
    $ui.Chats.ItemsSource=@(foreach ($dir in Get-ChildItem -LiteralPath $state.Root -Directory | Where-Object { $_.Name -match '^(auto|manual)-[0-9a-f]{32}$' }) {
        try {
            $folder=Join-Path $dir.FullName 'messages'
            $chat=Get-SelectedChat $folder
            [pscustomobject]@{Label=$chat.conversation+' · '+($dir.Name.Split('-')[1].Substring(0,8)); Folder=$folder}
        } catch { $bad++ }
    })
    if ($Selected) { $ui.Chats.SelectedItem=$ui.Chats.Items | Where-Object Folder -eq $Selected | Select-Object -First 1 }
    $ui.Status.Text="Chọn đúng mã hội thoại trước khi lưu. Kho lỗi: $bad"
}
$ui.Pin.Add_Click({$win.Topmost=[bool]$ui.Pin.IsChecked})
$ui.Mine.Add_Click({$ui.Sender.IsEnabled=!$ui.Mine.IsChecked})
$ui.Folder.Add_Click({
    $picker=[Windows.Forms.FolderBrowserDialog]::new()
    $picker.Description='Chọn thư mục cha để lưu và đọc các hội thoại. Tránh thư mục đồng bộ.'
    try {
        if ($picker.ShowDialog() -eq 'OK') {
            $state.Root=$picker.SelectedPath
            $ui.Path.Text=$state.Root
            Load-Chats ''
        }
    } catch { $ui.Status.Text=$_.Exception.Message } finally { $picker.Dispose() }
})
$ui.Create.Add_Click({
    try {
        if (!$state.Root) { throw 'Hãy mở kho trước.' }
        $folder=New-SelectedChat $state.Root $ui.ChatName.Text
        $ui.ChatName.Clear()
        Load-Chats $folder
    } catch { $ui.Status.Text=$_.Exception.Message }
})
$ui.Chats.Add_SelectionChanged({
    try {
        $state.Folder=$ui.Chats.SelectedItem.Folder
        $auto=$state.Folder -like '*\auto-*\messages'
        $ui.Save.IsEnabled=!$auto
        if ($auto) { $ui.Status.Text='Kho tự động chỉ đọc. Mở lại kho để cập nhật danh sách.' }
        Load-Items
    }
    catch { $state.Folder=''; $ui.Status.Text=$_.Exception.Message }
})
$ui.Attach.Add_Click({
    $picker=[Microsoft.Win32.OpenFileDialog]::new()
    $picker.Filter='Ảnh và video|*.png;*.jpg;*.jpeg;*.mp4'
    if ($picker.ShowDialog($win)) { $state.Source=$picker.FileName; $ui.FileLabel.Text=$picker.SafeFileName }
})
$ui.Clear.Add_Click({$state.Source='';$ui.FileLabel.Text=''})
$ui.Save.Add_Click({
    try {
        if (!$state.Folder) { throw 'Chọn hoặc tạo hội thoại trước.' }
        $row=Add-SelectedMessage $state.Folder $ui.Text.Text $ui.Sender.Text ([bool]$ui.Mine.IsChecked) $ui.Sent.Text $state.Source
        $state.Source=''
        $ui.FileLabel.Text=''
        $ui.Text.Clear()
        $ui.Sent.Clear()
        $ui.Sender.Clear()
        $ui.Mine.IsChecked=$false
        $ui.Sender.IsEnabled=$true
        Load-Items
        $ui.Status.Text=if ($row.timestamp) { 'Đã lưu vào ' + $ui.Chats.SelectedItem.Label } else { 'Đã lưu. Tin thiếu giờ không nằm trong kỳ rà việc.' }
    } catch { $ui.Status.Text=$_.Exception.Message }
})
$ui.History.Add_SelectionChanged({
    Reset-Preview
    $row=$ui.History.SelectedItem.Row
    if (!$row) {return}
    $ui.Details.Text=$row.content
    if ($row.mediaKey) {
        try { Open-Media (Resolve-SelectedMedia $state.Folder $row.mediaKey) }
        catch { $ui.Status.Text=$_.Exception.Message }
    }
})
$ui.Movie.Add_MediaOpened({$state.Played=$true})
$ui.Movie.Add_MediaFailed({$state.Failed=$true;$ui.Status.Text='Windows không phát được video này.'})
$ui.Replay.Add_Click({$ui.Movie.Position=[TimeSpan]::Zero;$ui.Movie.Play()})
$win.Add_Closed({Reset-Preview})
if ($CheckOnly) {
    if ($TestInbox) {
        $win.ShowInTaskbar=$false
        $win.ShowActivated=$false
        $win.Opacity=0
        $ui.Movie.IsMuted=$true
        $win.Show()
        $state.Root=(Resolve-Path $TestInbox).Path
        Load-Chats ''
        if ($ui.Chats.Items.Count -ne 1) {throw 'Expected one sample archive'}
        $ui.Chats.SelectedIndex=0
        if ($ui.Save.IsEnabled -or $ui.History.Items.Count -ne 2) {throw 'Auto archive not read-only or missing rows'}
        $imageOK=$false
        $videoOK=$false
        foreach ($i in 0,1) {
            $ui.History.SelectedIndex=$i
            if ($ui.History.SelectedItem.Row.type -eq 'image') {
                $imageOK=$ui.Photo.Source.PixelWidth -gt 0
            } else {
                $limit=[DateTime]::UtcNow.AddSeconds(10)
                while ([DateTime]::UtcNow -lt $limit -and !$state.Failed -and $ui.Movie.Position.TotalMilliseconds -lt 300) {
                    [Windows.Forms.Application]::DoEvents()
                    Start-Sleep -Milliseconds 50
                }
                $videoOK=$state.Played -and $ui.Movie.Position.TotalMilliseconds -ge 300
            }
        }
        if (!$imageOK -or !$videoOK) { throw 'Archived media test failed' }
        Write-Output 'PASS: read-only automatic archive, displayed PNG and played MP4 after source removed'
    }
    if ($TestMedia) {
        $win.ShowInTaskbar=$false
        $win.ShowActivated=$false
        $win.Opacity=0
        $ui.Movie.IsMuted=$true
        $win.Show()
        $state.Root=(Resolve-Path $TestMedia).Path
        $ui.ChatName.Text='Shop'
        $ui.Create.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
        if (!$state.Folder) {throw $ui.Status.Text}
        foreach ($ext in 'png','mp4') {
            $src=Join-Path $state.Root "demo.$ext"
            $copy=Join-Path $state.Root ([guid]::NewGuid().ToString('N') + '.' + $ext)
            [IO.File]::Copy($src,$copy)
            $state.Source=$copy
            $ui.Mine.IsChecked=($ext -eq 'png')
            $ui.Sent.Text=[DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(7)).ToString('dd/MM/yyyy HH:mm')
            $ui.Save.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
            if ($state.Source) {throw $ui.Status.Text}
            [IO.File]::Delete($copy)
            $ui.History.SelectedIndex=0
            if ($ext -eq 'png' -and $ui.Photo.Source.PixelWidth -lt 1) {throw 'Image failed'}
            if ($ext -eq 'mp4') {
                $until=[DateTime]::UtcNow.AddSeconds(10)
                while ([DateTime]::UtcNow -lt $until -and !$state.Failed -and (!$state.Played -or $ui.Movie.Position.TotalMilliseconds -lt 150)) {
                    [Windows.Forms.Application]::DoEvents()
                    Start-Sleep -Milliseconds 50
                }
                if (!$state.Played -or $ui.Movie.Position.TotalMilliseconds -lt 150) {throw "Playback failed. Opened=$($state.Played) Failed=$($state.Failed) Source=$($ui.Movie.Source) Position=$($ui.Movie.Position)"}
                Write-Output "PASS: PNG and MP4 playback $($ui.Movie.Position.TotalMilliseconds) ms"
            }
        }
    }
    $win.Close()
    Write-Output 'PASS: archive window'
    return
}
[void]$win.ShowDialog()
