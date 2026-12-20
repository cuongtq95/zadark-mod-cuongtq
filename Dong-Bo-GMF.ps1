param([switch]$CheckOnly)
$ErrorActionPreference='Stop'
$client=Join-Path $PSScriptRoot 'gmf-sync.js'
$node=(Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
& $node --check $client
if ($LASTEXITCODE -ne 0 -or [int](& $node -p 'parseInt(process.versions.node)') -lt 22) {
    throw 'Cần Node.js 22 trở lên.'
}
if ($CheckOnly) { Write-Output 'PASS: GMF launcher, no token requested'; return }
Write-Host 'Đồng bộ nhóm GMF được phép quản lý. Không đọc nhóm cá nhân. Không gửi tin.'
$root=(Read-Host 'Thư mục kho đích đã có').Trim().Trim('"')
if (!(Test-Path -LiteralPath $root -PathType Container)) { throw 'Thư mục không hợp lệ.' }
$root=(Get-Item -LiteralPath $root).FullName
$groups=(Read-Host 'ID nhóm GMF, phân cách bằng dấu phẩy').Replace(' ','')
if ($groups -notmatch '^[A-Za-z0-9_-]{1,128}(,[A-Za-z0-9_-]{1,128})*$') { throw 'Mã nhóm không hợp lệ.' }
Write-Host "Đọc tin và ảnh của các nhóm $groups mỗi phút. Kho không mã hóa: $root"
if ((Read-Host 'Nhập LUU để đồng ý') -cne 'LUU') { return }
$secret=Read-Host 'Access token OA cho phiên này (nhập tại máy, không gửi qua chat)' -AsSecureString
try {
    $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    try {
        [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) | & $node $client $root $groups
        $code=$LASTEXITCODE
    } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
} finally { $secret.Dispose() }
exit $code
