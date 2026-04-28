# fix-vm-network.ps1 — Run as Administrator
# Switches the VM from Default Switch (NAT, unreachable) to an External Switch (LAN IP)
# After this, the VM gets a 192.168.1.x IP via DHCP from your router

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "[ERROR] Run as Administrator" -ForegroundColor Red; exit 1
}

$VMName     = (Get-VM | Where-Object { $_.Name -like "*Ubuntu*" } | Select-Object -First 1).Name
$SwitchName = "OpenClawd-LAN"

if (-not $VMName) { Write-Host "[ERROR] No Ubuntu VM found" -ForegroundColor Red; exit 1 }
Write-Host "VM: $VMName" -ForegroundColor Cyan

# Show current state
Write-Host "`nCurrent network config:" -ForegroundColor Yellow
Get-VMNetworkAdapter -VMName $VMName | Format-Table SwitchName, IPAddresses -AutoSize
Get-VMSwitch | Format-Table Name, SwitchType -AutoSize

# Find the active Ethernet adapter
$eth = Get-NetAdapter | Where-Object { $_.Name -eq "Ethernet" -and $_.Status -eq "Up" }
if (-not $eth) {
    $eth = Get-NetAdapter | Where-Object { $_.Status -eq "Up" -and $_.PhysicalMediaType -ne "Unspecified" } | Select-Object -First 1
}
if (-not $eth) { Write-Host "[ERROR] No active physical network adapter found" -ForegroundColor Red; exit 1 }
Write-Host "Physical adapter: $($eth.Name) ($($eth.InterfaceDescription))" -ForegroundColor Cyan

# Create External Switch if it doesn't exist
$existingSwitch = Get-VMSwitch -Name $SwitchName -ErrorAction SilentlyContinue
if (-not $existingSwitch) {
    Write-Host "`nCreating External Virtual Switch '$SwitchName'..." -ForegroundColor Cyan
    Write-Host "  NOTE: Network may briefly drop for ~5 seconds during bridge creation" -ForegroundColor Yellow
    New-VMSwitch -Name $SwitchName -NetAdapterName $eth.Name -AllowManagementOS $true
    Write-Host "[OK] External switch created" -ForegroundColor Green
} else {
    Write-Host "[OK] External switch '$SwitchName' already exists" -ForegroundColor Green
}

# Stop VM to change network adapter
$vmState = (Get-VM -Name $VMName).State
if ($vmState -eq "Running") {
    Write-Host "`nStopping VM to change network..." -ForegroundColor Yellow
    Stop-VM -Name $VMName -Force
    Start-Sleep -Seconds 5
}

# Connect VM to External Switch
Write-Host "Connecting VM to External Switch '$SwitchName'..." -ForegroundColor Cyan
Get-VMNetworkAdapter -VMName $VMName | Connect-VMNetworkAdapter -SwitchName $SwitchName
Write-Host "[OK] VM connected to LAN switch" -ForegroundColor Green

# Start VM back up
Write-Host "Starting VM..." -ForegroundColor Cyan
Start-VM -Name $VMName
Write-Host "Waiting 30 seconds for VM to boot and get DHCP lease..." -ForegroundColor Yellow
Start-Sleep -Seconds 30

# Get the new IP
Write-Host "`nNew network config:" -ForegroundColor Yellow
$adapter = Get-VMNetworkAdapter -VMName $VMName
$newIP = $adapter.IPAddresses | Where-Object { $_ -match "^\d+\.\d+\.\d+\.\d+$" }
Write-Host "VM IP addresses: $($adapter.IPAddresses -join ', ')" -ForegroundColor Cyan

if ($newIP) {
    Write-Host "`n[OK] VM LAN IP: $newIP" -ForegroundColor Green
    
    # Test connectivity
    Write-Host "`nTesting connectivity..." -ForegroundColor Cyan
    try {
        $r = Invoke-RestMethod -Uri "http://${newIP}:3002/health" -TimeoutSec 10
        Write-Host "[OK] OpenClawd health: $($r.status)" -ForegroundColor Green
    } catch {
        Write-Host "[WAIT] Health check failed - service may still be starting. Try:" -ForegroundColor Yellow
        Write-Host "  Invoke-RestMethod -Uri 'http://${newIP}:3002/health'" -ForegroundColor White
    }
    
    # Update port proxy to point to new IP
    Write-Host "`nUpdating port proxy to new VM IP..." -ForegroundColor Cyan
    netsh interface portproxy delete v4tov4 listenport=3002 listenaddress=0.0.0.0 2>$null
    netsh interface portproxy add v4tov4 listenport=3002 listenaddress=0.0.0.0 connectport=3002 connectaddress=$newIP
    Write-Host "[OK] Port proxy updated: 0.0.0.0:3002 -> ${newIP}:3002" -ForegroundColor Green
    
    Write-Host "`n========================================" -ForegroundColor Green
    Write-Host " VM is now on your LAN at: $newIP" -ForegroundColor Green
    Write-Host " Test: ssh clawptimus@$newIP" -ForegroundColor White
    Write-Host " Test: curl http://${newIP}:3002/health" -ForegroundColor White
    Write-Host "========================================" -ForegroundColor Green
} else {
    Write-Host "[WAIT] No IP assigned yet. Wait another 30 seconds and run:" -ForegroundColor Yellow
    Write-Host "  Get-VMNetworkAdapter -VMName '$VMName' | Select-Object IPAddresses" -ForegroundColor White
}
