# Palette SW body v2: final verification renders (Cycles GPU)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$B = 'C:\Program Files\Blender Foundation\Blender 5.3\blender.exe'
$blend = 'output\PaletteSW_Body_Master_v2.blend'
& $B --background $blend --python-exit-code 1 --python src\render_v2.py -- --mode semi_clay --out output\renders_v2 --views overall,photo,closeup --res 1920x1080 --engine CYCLES --samples 64 --gpu
& $B --background $blend --python-exit-code 1 --python src\render_v2.py -- --mode neutral_clay,dark_clay,silver_paint,black_paint,white_paint,zebra,wireframe,normal,panel_id,matcap,ao --out output\renders_v2 --views front_left,side_left,rear_left --res 1920x1080 --engine CYCLES --samples 64 --gpu
