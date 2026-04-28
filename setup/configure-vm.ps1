# configure-vm.ps1 — Run as Administrator
# Configures the Ubuntu VM created by Quick Create with correct settings

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "[ERROR] Run as Administrator" -ForegroundColor Red; exit 1
}

# Find the Ubuntu VM (Quick Create names it "Ubuntu 22.04 LTS" or similar)
$vm = Get-VM | Where-Object { $_.Name -like "*Ubuntu*" } | Select-Object -First 1
if (-not $vm) {
    Write-Host "[ERROR] No Ubuntu VM found. VMs present:" -ForegroundColor Red
    Get-VM | Select-Object Name, State
    exit 1
}

$VMName = $vm.Name
Write-Host "Found VM: '$VMName' — State: $($vm.State)" -ForegroundColor Cyan

# Must be off to change most settings
if ($vm.State -ne "Off") {
    Write-Host "Stopping VM first..." -ForegroundColor Yellow
    Stop-VM -Name $VMName -Force
    Start-Sleep -Seconds 3
}

# RAM: 8GB max dynamic, 2GB min
Set-VMMemory -VMName $VMName -DynamicMemoryEnabled $true `
    -MinimumBytes 2GB -StartupBytes 4GB -MaximumBytes 8GB

# CPU: 4 virtual cores
Set-VMProcessor -VMName $VMName -Count 4

# CRITICAL: Boot automatically before login, 5 second delay
Set-VM -VMName $VMName `
    -AutomaticStartAction AlwaysStart `
    -AutomaticStartDelay 5 `
    -AutomaticStopAction ShutDown

# No checkpoints (production service)
Set-VM -VMName $VMName -CheckpointType Disabled

# Verify the External switch exists (for LAN access)
$extSwitch = Get-VMSwitch | Where-Object { $_.SwitchType -eq "External" } | Select-Object -First 1
if ($extSwitch) {
    Write-Host "External switch found: '$($extSwitch.Name)' — connecting VM to LAN..." -ForegroundColor Cyan
    Get-VMNetworkAdapter -VMName $VMName | Connect-VMNetworkAdapter -SwitchName $extSwitch.Name
} else {
    Write-Host "[WARN] No external switch found. VM will use default switch (NAT)." -ForegroundColor Yellow
    Write-Host "       The VM will still work but may get a different IP than your LAN." -ForegroundColor Yellow
}

Write-Host ""
Write-Host "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" -ForegroundColor Green
Write-Host " VM Configured: $VMName" -ForegroundColor Green
Get-VM -Name $VMName | Format-List Name, State, AutomaticStartAction, AutomaticStartDelay
Get-VMMemory -VMName $VMName | Format-List Startup, Minimum, Maximum, DynamicMemoryEnabled
Get-VMProcessor -VMName $VMName | Format-List Count
Write-Host ""
Write-Host " You can now start the VM and connect to it." -ForegroundColor White
Write-Host " In Hyper-V Manager: right-click '$VMName' → Start" -ForegroundColor White
Write-Host " Then: right-click → Connect" -ForegroundColor White
Write-Host "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" -ForegroundColor Green
