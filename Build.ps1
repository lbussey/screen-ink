param([string] $Output = (Join-Path $PSScriptRoot 'ScreenInk.exe'))

$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) {
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
if (-not (Test-Path -LiteralPath $compiler)) { throw 'The .NET Framework C# compiler was not found.' }

$arguments = @(
    '/nologo', '/target:winexe', '/platform:anycpu', '/optimize+', '/warn:4', "/out:$Output"
    '/win32manifest:ScreenInk.manifest', '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', '/r:System.Web.Extensions.dll'
    '/resource:pad.html,pad.html', '/resource:pad.css,pad.css', '/resource:pad.js,pad.js'
    'ScreenInk.cs', 'Overlay.cs', 'PadServer.cs'
)
Push-Location -LiteralPath $PSScriptRoot
try {
    & $compiler @arguments
    if ($LASTEXITCODE -ne 0) { throw "ScreenInk build failed (exit $LASTEXITCODE)." }
}
finally { Pop-Location }
