# disable-oobe.ps1
# Disables Windows 11 first-run / OOBE setup screens that appear after reboots
# Run as Administrator

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "[ERROR] Run as Administrator" -ForegroundColor Red; exit 1
}

function Set-Reg($path, $name, $value, $type = "DWord") {
    if (-not (Test-Path $path)) { New-Item -Path $path -Force | Out-Null }
    Set-ItemProperty -Path $path -Name $name -Value $value -Type $type -Force
    Write-Host "  [OK] $name = $value" -ForegroundColor Green
}

Write-Host "Disabling Windows 11 OOBE / Welcome Experience screens..." -ForegroundColor Cyan

Write-Host "[1] Privacy Experience (OOBE wizard):" -ForegroundColor White
Set-Reg "HKLM:\SOFTWARE\Policies\Microsoft\Windows\OOBE" "DisablePrivacyExperience" 1

Write-Host "[2] User OOBE (OneDrive/Tips prompts):" -ForegroundColor White
Set-Reg "HKCU:\Software\Microsoft\Windows\CurrentVersion\UserProfileEngagement" "ScoobeSystemSettingEnabled" 0

Write-Host "[3] First logon animation:" -ForegroundColor White
Set-Reg "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" "EnableFirstLogonAnimation" 0

Write-Host "[4] Windows Welcome Experience:" -ForegroundColor White
Set-Reg "HKCU:\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager" "SubscribedContent-310093Enabled" 0

Write-Host "[5] Suggested content and tips:" -ForegroundColor White
Set-Reg "HKCU:\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager" "SubscribedContent-338389Enabled" 0
Set-Reg "HKCU:\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager" "SubscribedContent-338388Enabled" 0
Set-Reg "HKCU:\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager" "SoftLandingEnabled" 0

Write-Host "[6] Mark OOBE as completed:" -ForegroundColor White
Set-Reg "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\OOBE" "SkipUserOOBE" 1
Set-Reg "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\OOBE" "SkipMachineOOBE" 1

Write-Host "[7] Edge first-run / OneDrive prompts:" -ForegroundColor White
Set-Reg "HKLM:\SOFTWARE\Policies\Microsoft\Edge" "HideFirstRunExperience" 1
Set-Reg "HKCU:\Software\Microsoft\OneDrive" "DisablePersonalSync" 1

Write-Host ""
Write-Host "Done. These screens will not appear again." -ForegroundColor Green
