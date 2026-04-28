# Creates the openclawd Hyper-V VM
# Run as Administrator AFTER rebooting from enable-hyperv.ps1
# ISO must be downloaded first to: C:\Dev\Open_Clawd-v2\setup\ubuntu-server.iso

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "[ERROR] Run as Administrator" -ForegroundColor Red; exit 1
}

$VMName     = "openclawd"
$VMPath     = "C:\VMs\openclawd"
$VHDXPath   = "C:\VMs\openclawd\openclawd.vhdx"
$ISOPath    = "C:\Dev\Open_Clawd-v2\setup\ubuntu-server.iso"
$SwitchName = "openclawd-external"
$RAMGB      = 8
$MinRAMGB   = 2
$vCPU       = 4
$DiskGB     = 40

function Log($m) { Write-Host "[vm] $m" -ForegroundColor Cyan }
function Ok($m)  { Write-Host "[OK] $m" -ForegroundColor Green }
function Err($m) { Write-Host "[ERROR] $m" -ForegroundColor Red; exit 1 }

if (-not (Test-Path $ISOPath)) {
    Err "ISO not found at $ISOPath — download it first:`n  Invoke-WebRequest -Uri 'https://releases.ubuntu.com/24.04/ubuntu-24.04.2-live-server-amd64.iso' -OutFile '$ISOPath'"
}

# ── Virtual Switch (External — VM gets real LAN IP via DHCP) ──────────────────
Log "Creating external virtual switch bound to Ethernet..."
$existingSwitch = Get-VMSwitch -Name $SwitchName -ErrorAction SilentlyContinue
if (-not $existingSwitch) {
    $eth = Get-NetAdapter | Where-Object { $_.Name -eq "Ethernet" -and $_.Status -eq "Up" }
    if (-not $eth) { Err "No active Ethernet adapter found. Check network connection." }
    New-VMSwitch -Name $SwitchName -NetAdapterName $eth.Name -AllowManagementOS $true
    Ok "Virtual switch created: $SwitchName"
} else {
    Ok "Virtual switch already exists: $SwitchName"
}

# ── VM Storage ────────────────────────────────────────────────────────────────
Log "Creating VM directory..."
New-Item -ItemType Directory -Path $VMPath -Force | Out-Null

Log "Creating ${DiskGB}GB virtual disk..."
New-VHD -Path $VHDXPath -SizeBytes ($DiskGB * 1GB) -Dynamic -ErrorAction Stop | Out-Null
Ok "VHDX created: $VHDXPath"

# ── Create VM ─────────────────────────────────────────────────────────────────
Log "Creating VM: $VMName..."
$existing = Get-VM -Name $VMName -ErrorAction SilentlyContinue
if ($existing) {
    Write-Host "[WARN] VM '$VMName' already exists. Remove it first if you want a fresh VM:" -ForegroundColor Yellow
    Write-Host "  Stop-VM -Name $VMName -Force; Remove-VM -Name $VMName -Force" -ForegroundColor White
    exit 1
}

New-VM `
    -Name $VMName `
    -Generation 2 `
    -MemoryStartupBytes ($RAMGB * 1GB) `
    -VHDPath $VHDXPath `
    -SwitchName $SwitchName `
    -Path $VMPath

# ── VM Configuration ──────────────────────────────────────────────────────────
Log "Configuring VM..."

# CPU
Set-VMProcessor -VMName $VMName -Count $vCPU

# Dynamic RAM
Set-VMMemory -VMName $VMName `
    -DynamicMemoryEnabled $true `
    -MinimumBytes ($MinRAMGB * 1GB) `
    -StartupBytes ($RAMGB * 1GB) `
    -MaximumBytes ($RAMGB * 1GB)

# Disable Secure Boot (required for Ubuntu)
Set-VMFirmware -VMName $VMName -EnableSecureBoot Off

# Mount Ubuntu ISO
Add-VMDvdDrive -VMName $VMName -Path $ISOPath

# Boot from DVD first (for OS install)
$dvd  = Get-VMDvdDrive -VMName $VMName
$disk = Get-VMHardDiskDrive -VMName $VMName
Set-VMFirmware -VMName $VMName -BootOrder $dvd, $disk

# ── CRITICAL: Automatic Start (pre-login boot) ────────────────────────────────
Log "Setting Automatic Start = AlwaysStart..."
Set-VM -VMName $VMName `
    -AutomaticStartAction AlwaysStart `
    -AutomaticStartDelay 5 `
    -AutomaticStopAction ShutDown

Ok "Automatic Start configured — VM will boot before login screen"

# ── Checkpoints off (production service, not dev) ──────────────────────────
Set-VM -VMName $VMName -CheckpointType Disabled

# ── Summary ───────────────────────────────────────────────────────────────────
Write-Host ""
Write-Host "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" -ForegroundColor Cyan
Write-Host " VM Created: $VMName" -ForegroundColor Green
Get-VM -Name $VMName | Format-List Name, State, AutomaticStartAction, MemoryStartup, ProcessorCount
Write-Host ""
Write-Host " Next step: open Hyper-V Manager and connect to the VM to install Ubuntu" -ForegroundColor White
Write-Host "  virtmgmt.msc" -ForegroundColor White
Write-Host "  → Connect to '$VMName' → Start → follow the Ubuntu installer" -ForegroundColor White
Write-Host "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" -ForegroundColor Cyan
