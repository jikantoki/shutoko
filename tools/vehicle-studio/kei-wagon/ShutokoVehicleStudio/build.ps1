<#
.SYNOPSIS
  Regenerate the Palette SW body prototype (master/evaluated/GLB/JSON).
.EXAMPLE
  .\build.ps1
  .\build.ps1 -OutputDir D:\Shutoko\vehicle-output
  .\build.ps1 -KeepExisting   # abort if a master already exists
.NOTES
  Existing outputs are checkpoint-copied to output\checkpoints\<timestamp>\
  by build.py before anything is overwritten, so manual edits survive.
#>
[CmdletBinding()]
param(
    [string]$BlenderExe = $env:BLENDER_EXE,
    [string]$OutputDir = '',
    [switch]$KeepExisting
)
$ErrorActionPreference = 'Stop'
$ProjectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $OutputDir) { $OutputDir = Join-Path $ProjectDir 'output' }

# Reuse setup.ps1's discovery by dot-sourcing its function is fragile across
# versions; keep a small local resolver instead.
function Find-Blender {
    param([string]$Hint)
    if ($Hint -and (Test-Path $Hint)) { return (Resolve-Path $Hint).Path }
    $cmd = Get-Command blender.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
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
    Write-Host 'Blender not found. Run .\setup.ps1 first.' -ForegroundColor Red
    exit 1
}
Write-Host "Blender: $blender"
Write-Host "Output : $OutputDir"

$buildArgs = @('--output-dir', $OutputDir)
if ($KeepExisting) { $buildArgs += '--keep-existing' }

& $blender --background --factory-startup --python-exit-code 1 `
    --python (Join-Path $ProjectDir 'src\build.py') -- @buildArgs
if ($LASTEXITCODE -ne 0) {
    Write-Host "Build FAILED (exit $LASTEXITCODE)" -ForegroundColor Red
    exit $LASTEXITCODE
}
Write-Host 'Build OK:' -ForegroundColor Green
Get-ChildItem $OutputDir -File |
    Select-Object Name, @{n='KB'; e={[math]::Round($_.Length/1KB)}} |
    Format-Table -AutoSize
