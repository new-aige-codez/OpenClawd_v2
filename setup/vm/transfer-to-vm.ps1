# transfer-to-vm.ps1 — Run from regular Windows PowerShell
# Copies project files (without node_modules/dist) to the VM via SCP

$VMUser   = "clawptimus"
$VMIP     = "172.20.99.141"
$SrcDir   = "C:\Dev\Open_Clawd-v2\openclawd-refined"
$TempDir  = "C:\Dev\Open_Clawd-v2\setup\vm\openclawd-src"
$SetupSh  = "C:\Dev\Open_Clawd-v2\setup\vm\vm-setup.sh"

Write-Host "Creating clean copy (no node_modules/dist)..." -ForegroundColor Cyan
if (Test-Path $TempDir) { Remove-Item $TempDir -Recurse -Force }
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

robocopy $SrcDir $TempDir /E /XD "node_modules" "dist" ".git" /XF "*.log" /NFL /NDL /NJH /NJS | Out-Null
Write-Host "Files staged: $TempDir" -ForegroundColor Green

Write-Host "Transferring project to VM ($VMUser@$VMIP)..." -ForegroundColor Cyan
Write-Host "(You may be prompted for the VM password)" -ForegroundColor Yellow
scp -r "$TempDir" "${VMUser}@${VMIP}:/home/${VMUser}/openclawd-src"

Write-Host "Transferring setup script..." -ForegroundColor Cyan
scp "$SetupSh" "${VMUser}@${VMIP}:/home/${VMUser}/vm-setup.sh"

Write-Host ""
Write-Host "Transfer complete. Now SSH into the VM and run the setup:" -ForegroundColor Green
Write-Host "  ssh ${VMUser}@${VMIP}" -ForegroundColor White
Write-Host "  bash ~/vm-setup.sh" -ForegroundColor White
