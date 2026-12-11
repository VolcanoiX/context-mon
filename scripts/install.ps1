param(
    [switch]$Force
)

$ErrorActionPreference = 'Stop'

$PluginName = 'context-mon'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$PluginsDir = Join-Path $env:USERPROFILE '.gemini\config\plugins'
$TargetPath = Join-Path $PluginsDir $PluginName

# Antigravity on Windows skips Directory Junctions (ReparsePoints) during plugin discovery
# and holds a directory watcher on active plugin folders, so sync files in-place.
$BundleItems = @(
    'plugin.json',
    'hooks.json',
    'config.default.json',
    'README.md',
    'assets',
    'lib',
    'hooks',
    'scripts',
    'skills',
    'sidecars'
)

if (-not (Test-Path $PluginsDir)) {
    New-Item -ItemType Directory -Path $PluginsDir -Force | Out-Null
}

if (Test-Path $TargetPath) {
    $item = Get-Item $TargetPath -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        [System.IO.Directory]::Delete($TargetPath, $false)
        New-Item -ItemType Directory -Path $TargetPath -Force | Out-Null
    }
} else {
    New-Item -ItemType Directory -Path $TargetPath -Force | Out-Null
}

foreach ($rel in $BundleItems) {
    $src = Join-Path $RepoRoot $rel
    $dst = Join-Path $TargetPath $rel
    if (-not (Test-Path $src)) { continue }

    if (Test-Path $src -PathType Container) {
        if (-not (Test-Path $dst)) {
            New-Item -ItemType Directory -Path $dst -Force | Out-Null
        }
        Get-ChildItem -Path $src -Recurse -File | ForEach-Object {
            $relFile = $_.FullName.Substring($src.Length).TrimStart('\', '/')
            $dstFile = Join-Path $dst $relFile
            $dstDir = Split-Path -Path $dstFile -Parent
            if (-not (Test-Path $dstDir)) {
                New-Item -ItemType Directory -Path $dstDir -Force | Out-Null
            }
            Copy-Item -LiteralPath $_.FullName -Destination $dstFile -Force
        }
    } else {
        Copy-Item -LiteralPath $src -Destination $dst -Force
    }
}

Write-Host "Installed $PluginName -> $TargetPath"

# Restart our own running context_panel sidecar process so Antigravity (restart_policy: always)
# immediately spawns a fresh Node instance with updated backend modules.
try {
    $sidecarProcs = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -match 'context_panel' }
    foreach ($p in $sidecarProcs) {
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        Write-Host "Restarted running context_panel sidecar (old PID=$($p.ProcessId))"
    }
} catch {
    # Ignore if process query is restricted in sandbox
}

Write-Host "Antigravity discovers plugins automatically (no restart needed for hooks/skills/sidecars)."
