# Open Knowledge Base in browser; start the service first if needed
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

$conn = Get-NetTCPConnection -LocalPort 7788 -State Listen -ErrorAction SilentlyContinue
if (-not $conn) {
  Write-Host 'Service not running, starting...'
  Start-Process powershell -ArgumentList '-NoExit','-ExecutionPolicy','Bypass','-File',(Join-Path $root 'start-kb.ps1') -WindowStyle Minimized
  Start-Sleep -Seconds 5
}
Start-Process 'http://127.0.0.1:7788/'
