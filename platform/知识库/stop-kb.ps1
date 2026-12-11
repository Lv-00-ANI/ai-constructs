# Stop Knowledge Base service on port 7788
$conn = Get-NetTCPConnection -LocalPort 7788 -State Listen -ErrorAction SilentlyContinue
if (-not $conn) {
  Write-Host 'Service is not running on port 7788.'
  exit 0
}
foreach ($c in $conn) {
  $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
  if ($p) {
    Write-Host ("Stopping: {0} (PID {1})" -f $p.ProcessName, $p.Id)
    Stop-Process -Id $p.Id -Force
  }
}
Write-Host 'Stopped.'
