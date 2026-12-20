$ErrorActionPreference = 'Stop'
$installer = Join-Path $PSScriptRoot '..\Install.ps1'
$errors = $null
$tree = [System.Management.Automation.Language.Parser]::ParseFile($installer, [ref]$null, [ref]$errors)
if ($errors.Count) { throw $errors[0] }
# Import only pure checks, never invoke installation or touch an installed Zalo.
$functions = $tree.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
    $node.Name -in @('Get-AsarPolicy','Test-ArchiveMetadata','Resolve-ZaloVersion')
}, $true)
foreach ($function in $functions) { . ([scriptblock]::Create($function.Extent.Text)) }
function Assert-Equal($Expected, $Actual) {
    if ($Expected -ne $Actual) { throw "Expected $Expected, got $Actual" }
}
$root = Join-Path ([IO.Path]::GetTempPath()) ('zadark-compat-' + [Guid]::NewGuid().ToString('N'))
try {
    foreach ($version in @('31.9.9','31.10.1')) {
        $resources = Join-Path $root "Zalo-$version\resources"
        [void][IO.Directory]::CreateDirectory($resources)
        $file = Join-Path $resources 'app.asar'
        $header = [Text.Encoding]::UTF8.GetBytes('{"files":{}}')
        [IO.File]::WriteAllBytes($file, ([byte[]]::new(12) + [BitConverter]::GetBytes([int]$header.Length) + $header))
    }
    Assert-Equal '31.10.1' (Resolve-ZaloVersion $root '')
    Assert-Equal 'NoResource' (Get-AsarPolicy (Get-Process -Id $PID).Path $file)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $hash = [BitConverter]::ToString($sha.ComputeHash($header)).Replace('-', '') }
    finally { $sha.Dispose() }
    $json = @(
        @{file='resources/other.asar';alg='SHA256';value='unused'}
        @{file='resources/app.asar';alg='SHA256';value=$hash}
    ) | ConvertTo-Json
    Assert-Equal 'Protected' (Test-ArchiveMetadata $json $file)
    Assert-Equal 'Mismatch' (Test-ArchiveMetadata ($json.Replace($hash,'wrong')) $file)
    Assert-Equal 'Mismatch' (Test-ArchiveMetadata $json $resources)
    Assert-Equal 'Unknown' (Test-ArchiveMetadata ($json.Replace('SHA256','unknown')) $file)
    Assert-Equal 'Unknown' (Test-ArchiveMetadata '[]' $file)
    Assert-Equal 'Unknown' (Test-ArchiveMetadata '' $file)
    Write-Host 'Compatibility checks passed.'
} finally {
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
