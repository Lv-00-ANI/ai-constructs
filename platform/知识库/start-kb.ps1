# Start Knowledge Base local service
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

Write-Host '[1/3] Building index and site...'
node src/cli/main.mjs build | Out-Null

Write-Host '[2/3] Starting HTTP server on 127.0.0.1:7788'
Write-Host '[3/3] Open in browser: http://127.0.0.1:7788/'
Write-Host ''
Write-Host 'Press Ctrl+C to stop.'
Write-Host ''

node src/cli/main.mjs serve --port 7788
