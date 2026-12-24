<#
.SYNOPSIS
  shutoko 自動ゲームQA（Windows用の入口）。中身は tools/qa/r3/run.mjs と compare.mjs。
.EXAMPLE
  .\tools\qa\run.ps1
.EXAMPLE
  .\tools\qa\run.ps1 --preset performance --gpu hardware
.EXAMPLE
  .\tools\qa\run.ps1 compare --base origin/main --head current
#>
# 引数は加工せず Node へ渡す（param() を書くと -- から始まる引数を PowerShell が解釈してしまう）
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$previous = [Console]::OutputEncoding
$code = 3
Push-Location $root
try {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host '環境の不足: Node.js が見つかりません。22.18 以上を https://nodejs.org/ から入れてください'
  } else {
    $forward = @($args)
    $script = 'tools/qa/r3/run.mjs'
    if ($forward.Count -gt 0 -and $forward[0] -eq 'compare') {
      $script = 'tools/qa/r3/compare.mjs'
      $forward = @($forward | Select-Object -Skip 1)
    }
    # PowerShell 5.1 は、ネイティブコマンドの標準エラーを例外にすることがある
    $ErrorActionPreference = 'Continue'
    & node $script @forward
    $code = $LASTEXITCODE
  }
} finally {
  [Console]::OutputEncoding = $previous
  Pop-Location
}
exit $code
