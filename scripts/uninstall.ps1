$ErrorActionPreference = 'Stop'

$PluginName = 'context-mon'
$TargetPath = Join-Path $env:USERPROFILE ".gemini\config\plugins\$PluginName"

if (-not (Test-Path $TargetPath)) {
    Write-Host "Plugin is not installed at: $TargetPath"
    exit 0
}

$item = Get-Item $TargetPath -Force
if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    # Remove junction link only; source repository remains untouched
    [System.IO.Directory]::Delete($TargetPath, $false)
    Write-Host "Removed plugin junction: $TargetPath (source repository untouched)"
} else {
    Remove-Item -LiteralPath $TargetPath -Recurse -Force
    Write-Host "Removed plugin copy: $TargetPath"
}
