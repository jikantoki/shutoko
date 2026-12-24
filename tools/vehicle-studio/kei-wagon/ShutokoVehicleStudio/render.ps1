<#
.SYNOPSIS
  Render clay / studio white-black-silver / zebra / wireframe passes,
  photo-match 4 angles and 9 close-ups from the master .blend.
.EXAMPLE
  .\render.ps1                                  # full set, Cycles CPU
  .\render.ps1 -Quick                           # 50% size, framing check
  .\render.ps1 -Engine EEVEE -Passes studio_silver,clay
  .\render.ps1 -Shots PhotoMatch_Side,Closeup_SlidingRail
#>
[CmdletBinding()]
param(
    [string]$BlenderExe = $env:BLENDER_EXE,
    [string]$BlendFile = '',
    [string]$OutputDir = '',
    [string]$Passes = 'clay,studio_white,studio_black,studio_silver,zebra,wireframe',
    [string]$Shots = '',
    [ValidateSet('CYCLES', 'EEVEE')]
    [string]$Engine = 'CYCLES',
    [switch]$Quick
)
$ErrorActionPreference = 'Stop'
$ProjectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $BlendFile) { $BlendFile = Join-Path $ProjectDir 'output\PaletteSW_Body_Master.blend' }
if (-not $OutputDir) { $OutputDir = Join-Path $ProjectDir 'output\renders' }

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
if (-not (Test-Path $BlendFile)) {
    Write-Host "Master blend not found: $BlendFile" -ForegroundColor Red
    Write-Host 'Run .\build.ps1 first (render.py can also build from scratch,'
    Write-Host 'but rendering the saved master is the normal path).'
    exit 1
}
Write-Host "Blender: $blender"
Write-Host "Blend  : $BlendFile"
Write-Host "Output : $OutputDir  Engine: $Engine  Passes: $Passes"

$renderArgs = @('--output-dir', $OutputDir, '--passes', $Passes, '--engine', $Engine)
if ($Shots) { $renderArgs += @('--shots', $Shots) }
if ($Quick) { $renderArgs += '--quick' }

& $blender --background $BlendFile --python-exit-code 1 `
    --python (Join-Path $ProjectDir 'src\render.py') -- @renderArgs
if ($LASTEXITCODE -ne 0) {
    Write-Host "Render FAILED (exit $LASTEXITCODE)" -ForegroundColor Red
    exit $LASTEXITCODE
}
$count = (Get-ChildItem $OutputDir -Filter *.png -ErrorAction SilentlyContinue).Count
Write-Host "Render OK: $count PNGs in $OutputDir" -ForegroundColor Green
