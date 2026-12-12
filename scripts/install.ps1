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
    'docs',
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

# Clean up obsolete files removed during modular split
$ObsoleteFiles = @(
    'sidecars\context_panel\styles.css'
)
foreach ($ob in $ObsoleteFiles) {
    $obPath = Join-Path $TargetPath $ob
    if (Test-Path $obPath) {
        Remove-Item -LiteralPath $obPath -Force -ErrorAction SilentlyContinue
    }
}

Write-Host "Installed $PluginName -> $TargetPath"

# Restart our own running context_panel sidecar process so Antigravity (restart_policy: always)
# immediately spawns a fresh process with updated backend modules.
# Note: Antigravity runs sidecars via agy-node.cmd -> Antigravity.exe (not node.exe),
# so main.mjs writes its PID into .sidecar.pid for reliable targeting.
try {
    $stoppedPids = New-Object System.Collections.Generic.HashSet[int]
    $pidFile = Join-Path $TargetPath 'sidecars\context_panel\.sidecar.pid'
    if (Test-Path $pidFile) {
        $rawPid = (Get-Content -LiteralPath $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
        $parsedPid = 0
        if ($rawPid -and [int]::TryParse($rawPid.Trim(), [ref]$parsedPid) -and $parsedPid -gt 0) {
            $proc = Get-Process -Id $parsedPid -ErrorAction SilentlyContinue
            if ($proc) {
                Stop-Process -Id $parsedPid -Force -ErrorAction SilentlyContinue
                [void]$stoppedPids.Add($parsedPid)
                Write-Host "Restarted running context_panel sidecar via PID file (old PID=$parsedPid)"
            }
        }
    }

    $sidecarProcs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object {
            $_.CommandLine -and
            $_.CommandLine -match 'context_panel' -and
            $_.ProcessId -ne $PID -and
            -not $stoppedPids.Contains([int]$_.ProcessId)
        }
    foreach ($p in $sidecarProcs) {
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        Write-Host "Restarted running context_panel sidecar (old PID=$($p.ProcessId))"
    }
} catch {
    # Ignore if process query is restricted in sandbox
}

Write-Host "Antigravity discovers plugins automatically (no restart needed for hooks/skills/sidecars)."
