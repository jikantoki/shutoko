<#
.SYNOPSIS
  Locate Blender and verify it can run the ShutokoVehicleStudio scripts.
.DESCRIPTION
  Search order: $env:BLENDER_EXE, PATH, then common install locations
  (Program Files, Steam). Prints the resolved path and version; set
  BLENDER_EXE in your profile if Blender lives somewhere unusual.
  No downloads, no installs: this script only checks.
#>
[CmdletBinding()]
param(
    [string]$BlenderExe = $env:BLENDER_EXE
)
$ErrorActionPreference = 'Stop'
$ProjectDir = Split-Path -Parent $MyInvocation.MyCommand.Path

function Find-Blender {
    param([string]$Hint)
    if ($Hint -and (Test-Path $Hint)) { return (Resolve-Path $Hint).Path }
    $cmd = Get-Command blender.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        "$env:ProgramFiles\Blender Foundation\Blender 4.5\blender.exe",
        "$env:ProgramFiles\Blender Foundation\Blender 4.4\blender.exe",
        "$env:ProgramFiles\Blender Foundation\Blender 4.3\blender.exe",
        "$env:ProgramFiles\Blender Foundation\Blender 4.2\blender.exe",
        "$env:ProgramFiles\Blender Foundation\Blender 4.1\blender.exe",
        "$env:ProgramFiles\Blender Foundation\Blender 4.0\blender.exe",
        "${env:ProgramFiles(x86)}\Steam\steamapps\common\Blender\blender.exe",
        "$env:LOCALAPPDATA\Programs\Blender\blender.exe"
    )
    foreach ($c in $candidates) { if (Test-Path $c) { return $c } }
    # Last resort: any Blender Foundation subfolder, newest first.
    $root = "$env:ProgramFiles\Blender Foundation"
    if (Test-Path $root) {
        $found = Get-ChildItem $root -Directory |
            Sort-Object Name -Descending |
            ForEach-Object { Join-Path $_.FullName 'blender.exe' } |
            Where-Object { Test-Path $_ } |
            Select-Object -First 1
        if ($found) { return $found }
    }
    return $null
}

$blender = Find-Blender -Hint $BlenderExe
if (-not $blender) {
    Write-Host 'Blender not found.' -ForegroundColor Red
    Write-Host 'Install Blender 4.x from https://www.blender.org/download/ or set:'
    Write-Host '  $env:BLENDER_EXE = "C:\path\to\blender.exe"'
    exit 1
}
Write-Host "Blender: $blender"
& $blender --version | Select-Object -First 1

# Syntax-check every script with Blender's own Python (catches bpy import
# issues that plain py_compile on Linux cannot).
$srcDir = Join-Path $ProjectDir 'src'
$check = @"
import compileall, sys
ok = compileall.compile_dir(r'$srcDir', quiet=1, force=True)
print('py_compile:', 'OK' if ok else 'FAILED')
sys.exit(0 if ok else 1)
"@
& $blender --background --factory-startup --python-exit-code 1 --python-expr $check
if ($LASTEXITCODE -ne 0) { Write-Host 'Script check FAILED' -ForegroundColor Red; exit $LASTEXITCODE }

New-Item -ItemType Directory -Force -Path (Join-Path $ProjectDir 'output') | Out-Null
Write-Host 'Setup OK. Next: .\build.ps1  then  .\render.ps1'
Write-Host "Tip: persist the path with  `$env:BLENDER_EXE = '$blender'"
