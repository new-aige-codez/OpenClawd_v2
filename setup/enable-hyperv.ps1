# Enable Hyper-V and management tools
# Run as Administrator — PC will need to reboot

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "[ERROR] Run as Administrator" -ForegroundColor Red; exit 1
}

Write-Host "Enabling Hyper-V..." -ForegroundColor Cyan
Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V -All -NoRestart
Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V-Tools-All -All -NoRestart

Write-Host ""
Write-Host "Hyper-V enabled. Reboot required." -ForegroundColor Green
Write-Host "Run create-vm.ps1 after rebooting." -ForegroundColor White
$r = Read-Host "Reboot now? (Y/N)"
if ($r -eq 'Y' -or $r -eq 'y') { Restart-Computer -Force }
