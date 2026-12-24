# Palette SW body v2: generate + validate (Blender 5.3, no add-ons)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$B = 'C:\Program Files\Blender Foundation\Blender 5.3\blender.exe'
& $B --background --factory-startup --python-exit-code 1 --python src\build_v2.py
