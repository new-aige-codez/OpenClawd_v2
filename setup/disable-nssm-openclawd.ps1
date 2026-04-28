# disable-nssm-openclawd.ps1
# Run AFTER the Hyper-V VM is confirmed working
# Disables the old native Windows openclawd service
# Bridge service (openclawd-bridge) is untouched

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "[ERROR] Run as Administrator" -ForegroundColor Red; exit 1
}

$nssm = "C:\Users\brewb\AppData\Local\Microsoft\WinGet\Packages\NSSM.NSSM_Microsoft.Winget.Source_8wekyb3d8bbwe\nssm-2.24-101-g897c7ad\win64\nssm.exe"

Write-Host "Stopping and disabling native Windows openclawd service..." -ForegroundColor Cyan
& $nssm stop openclawd confirm 2>&1 | Out-Null
& $nssm set openclawd Start SERVICE_DISABLED 2>&1 | Out-Null

Write-Host "Verifying bridge service still running..." -ForegroundColor Cyan
$bridge = Get-Service "openclawd-bridge" -ErrorAction SilentlyContinue
Write-Host "Bridge status: $($bridge.Status)" -ForegroundColor $(if ($bridge.Status -eq "Running") {"Green"} else {"Red"})

Write-Host ""
Get-Service openclawd, openclawd-bridge -ErrorAction SilentlyContinue | Format-Table Name, Status, StartType -AutoSize
