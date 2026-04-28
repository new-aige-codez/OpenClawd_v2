# setup-portproxy.ps1 — Run as Administrator
# Forwards port 3002 on Windows host to the Hyper-V VM (172.20.99.141:3002)
# This lets the Pi reach OpenClawd via the ThinkStation's existing IPs

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "[ERROR] Run as Administrator" -ForegroundColor Red; exit 1
}

$VMip       = "172.20.99.141"
$ProxyPort  = "3002"

Write-Host "Setting up port forwarding: *:3002 -> VM $VMip :3002" -ForegroundColor Cyan

# Remove any existing rule for this port
netsh interface portproxy delete v4tov4 listenport=$ProxyPort listenaddress=0.0.0.0 2>$null

# Add port proxy
netsh interface portproxy add v4tov4 `
    listenport=$ProxyPort `
    listenaddress=0.0.0.0 `
    connectport=$ProxyPort `
    connectaddress=$VMip

Write-Host "Port proxy set." -ForegroundColor Green

# Ensure firewall allows inbound 3002 
netsh advfirewall firewall delete rule name="OpenClawd-3002" 2>$null
netsh advfirewall firewall add rule `
    name="OpenClawd-3002" `
    dir=in action=allow protocol=TCP localport=$ProxyPort

Write-Host "Firewall rule set." -ForegroundColor Green

# Show current proxy rules
Write-Host ""
Write-Host "Active port proxy rules:" -ForegroundColor White
netsh interface portproxy show v4tov4
