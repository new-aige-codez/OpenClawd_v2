# ─── OpenClawd Service Installer ───────────────────────────────────────────────
# Run this script ONCE as Administrator in PowerShell.
# Right-click PowerShell → "Run as Administrator", then:
#   Set-ExecutionPolicy -Scope Process Bypass
#   C:\Dev\Open_Clawd-v2\install-services.ps1
#
# What it does:
#   1. Installs openclawd-bridge as a Windows Service (WoL UDP relay, SYSTEM account)
#   2. Installs openclawd as a Windows Service (AI server, runs as YOUR user account)
#   3. Adds firewall rules for both ports
#   4. Starts both services
#   5. Verifies health endpoints
# ───────────────────────────────────────────────────────────────────────────────

$ErrorActionPreference = "Continue"

# ── Config ────────────────────────────────────────────────────────────────────
$nssm       = "C:\Users\brewb\AppData\Local\Microsoft\WinGet\Packages\NSSM.NSSM_Microsoft.Winget.Source_8wekyb3d8bbwe\nssm-2.24-101-g897c7ad\win64\nssm.exe"
$NodePath   = (Get-Command node).Source
$BridgeScript = "C:\Dev\Open_Clawd-v2\openclawd-refined\bridge\bridge.mjs"
$AppEntry   = "C:\Dev\Open_Clawd-v2\openclawd-refined\dist\index.js"
$AppDir     = "C:\Dev\Open_Clawd-v2\openclawd-refined"
$LogDir     = "C:\Dev\Open_Clawd-v2\logs"
$WinUser    = "brewb"

function Log($msg) { Write-Host "[install] $msg" -ForegroundColor Cyan }
function Ok($msg)  { Write-Host "[OK] $msg" -ForegroundColor Green }
function Err($msg) { Write-Host "[ERROR] $msg" -ForegroundColor Red }

# ── Verify running as admin ────────────────────────────────────────────────────
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Err "This script must be run as Administrator. Right-click PowerShell → Run as Administrator."
    exit 1
}

# ── Create logs dir ───────────────────────────────────────────────────────────
if (!(Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }
Ok "Logs directory: $LogDir"

# ─────────────────────────────────────────────────────────────────────────────
# SERVICE 1: openclawd-bridge (WoL UDP relay)
# Runs as SYSTEM — only needs network access, no user profile needed.
# ─────────────────────────────────────────────────────────────────────────────
Log "Installing openclawd-bridge service..."

$existingBridge = Get-Service "openclawd-bridge" -ErrorAction SilentlyContinue
if ($existingBridge) {
    Log "Removing existing openclawd-bridge service..."
    & $nssm stop openclawd-bridge confirm 2>&1 | Out-Null
    Start-Sleep -Seconds 1
    & $nssm remove openclawd-bridge confirm 2>&1 | Out-Null
    Start-Sleep -Seconds 2
}

& $nssm install openclawd-bridge $NodePath $BridgeScript
& $nssm set openclawd-bridge AppEnvironmentExtra "BRIDGE_PORT=7755"
& $nssm set openclawd-bridge AppDirectory $AppDir
& $nssm set openclawd-bridge Description "OpenClawd WoL Bridge - UDP magic packet relay for Wake-on-LAN"
& $nssm set openclawd-bridge Start SERVICE_AUTO_START
& $nssm set openclawd-bridge AppStdout "$LogDir\bridge.log"
& $nssm set openclawd-bridge AppStderr "$LogDir\bridge-error.log"
& $nssm set openclawd-bridge AppRotateFiles 1
& $nssm set openclawd-bridge AppRotateBytes 10485760

& $nssm start openclawd-bridge
Start-Sleep -Seconds 3

$bridgeSvc = Get-Service "openclawd-bridge" -ErrorAction SilentlyContinue
if ($bridgeSvc.Status -eq "Running") {
    Ok "openclawd-bridge is running"
} else {
    Err "openclawd-bridge failed to start. Check: Get-Content '$LogDir\bridge-error.log'"
}

# ─────────────────────────────────────────────────────────────────────────────
# SERVICE 2: openclawd (AI agent server)
# Runs as YOUR Windows user account so it can access %APPDATA%\Claude OAuth token.
# ─────────────────────────────────────────────────────────────────────────────
Log ""
Log "Installing openclawd service..."
Log "NOTE: You will be prompted for the password for account: $WinUser"
$cred = Get-Credential -UserName ".\$WinUser" -Message "Enter Windows password for '$WinUser' (needed so the service can access Claude OAuth token in %APPDATA%\Claude)"
$plainPw = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($cred.Password))

$existingApp = Get-Service "openclawd" -ErrorAction SilentlyContinue
if ($existingApp) {
    Log "Removing existing openclawd service..."
    & $nssm stop openclawd confirm 2>&1 | Out-Null
    Start-Sleep -Seconds 1
    & $nssm remove openclawd confirm 2>&1 | Out-Null
    Start-Sleep -Seconds 2
}

& $nssm install openclawd $NodePath $AppEntry
& $nssm set openclawd AppDirectory $AppDir
& $nssm set openclawd AppParameters "--require dotenv/config dist/index.js"
& $nssm set openclawd AppEnvironmentExtra "NODE_ENV=production"
& $nssm set openclawd Description "OpenClawd AI Agent Server"
& $nssm set openclawd Start SERVICE_AUTO_START
& $nssm set openclawd AppStdout "$LogDir\openclawd.log"
& $nssm set openclawd AppStderr "$LogDir\openclawd-error.log"
& $nssm set openclawd AppRotateFiles 1
& $nssm set openclawd AppRotateBytes 52428800

# Set to run as your user account (gives access to %APPDATA%\Claude)
& $nssm set openclawd ObjectName ".\$WinUser" $plainPw

& $nssm start openclawd
Start-Sleep -Seconds 5

$appSvc = Get-Service "openclawd" -ErrorAction SilentlyContinue
if ($appSvc.Status -eq "Running") {
    Ok "openclawd is running"
} else {
    Err "openclawd failed to start. Check: Get-Content '$LogDir\openclawd-error.log'"
}

# ─────────────────────────────────────────────────────────────────────────────
# FIREWALL RULES
# ─────────────────────────────────────────────────────────────────────────────
Log ""
Log "Adding firewall rules..."

# Remove existing rules first (idempotent)
Remove-NetFirewallRule -DisplayName "OpenClawd WoL Bridge" -ErrorAction SilentlyContinue
Remove-NetFirewallRule -DisplayName "OpenClawd Server" -ErrorAction SilentlyContinue

New-NetFirewallRule `
    -DisplayName "OpenClawd WoL Bridge" `
    -Direction Inbound `
    -Protocol TCP `
    -LocalPort 7755 `
    -Action Allow `
    -Profile Any | Out-Null
Ok "Firewall rule added: port 7755 (bridge)"

New-NetFirewallRule `
    -DisplayName "OpenClawd Server" `
    -Direction Inbound `
    -Protocol TCP `
    -LocalPort 3002 `
    -Action Allow `
    -Profile Any | Out-Null
Ok "Firewall rule added: port 3002 (openclawd)"

# ─────────────────────────────────────────────────────────────────────────────
# VERIFY HEALTH
# ─────────────────────────────────────────────────────────────────────────────
Log ""
Log "Verifying health endpoints..."
Start-Sleep -Seconds 3

try {
    $bridge = Invoke-RestMethod -Uri "http://localhost:7755/health" -TimeoutSec 5
    Ok "Bridge health: $($bridge | ConvertTo-Json -Compress)"
} catch {
    Err "Bridge health check failed: $_"
}

try {
    $app = Invoke-RestMethod -Uri "http://localhost:3002/health" -TimeoutSec 10
    Ok "OpenClawd health: $($app | ConvertTo-Json -Compress)"
} catch {
    Err "OpenClawd health check failed (may still be starting): $_"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUMMARY
# ─────────────────────────────────────────────────────────────────────────────
Write-Host ""
Write-Host "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" -ForegroundColor Cyan
Write-Host " Service Status" -ForegroundColor Cyan
Write-Host "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" -ForegroundColor Cyan
Get-Service openclawd-bridge, openclawd | Format-Table Name, Status, StartType -AutoSize
Write-Host ""
Write-Host " Bridge : http://localhost:7755/health" -ForegroundColor White
Write-Host " Server : http://localhost:3002/health" -ForegroundColor White
Write-Host ""
Write-Host " Logs   : $LogDir" -ForegroundColor White
Write-Host " Edit   : nssm edit openclawd-bridge / nssm edit openclawd" -ForegroundColor White
Write-Host "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" -ForegroundColor Cyan
