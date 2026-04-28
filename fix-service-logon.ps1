$nssm    = "C:\Users\brewb\AppData\Local\Microsoft\WinGet\Packages\NSSM.NSSM_Microsoft.Winget.Source_8wekyb3d8bbwe\nssm-2.24-101-g897c7ad\win64\nssm.exe"
$NodeExe = (Get-Command node).Source
$AppDir  = "C:\Dev\Open_Clawd-v2\openclawd-refined"
$Entry   = "dist\server.js"
$EnvFile = "C:\Dev\Open_Clawd-v2\openclawd-refined\.env"

Write-Host "Stopping openclawd..." -ForegroundColor Cyan
& $nssm stop openclawd confirm 2>&1 | Out-Null
Start-Sleep -Seconds 3

# Set Application to node.exe (a real .exe NSSM can launch)
& $nssm set openclawd Application $NodeExe
& $nssm set openclawd AppParameters $Entry
& $nssm set openclawd AppDirectory $AppDir
& $nssm set openclawd ObjectName LocalSystem

# Read .env and build the env string for NSSM
# NSSM AppEnvironmentExtra format: each KEY=VALUE as separate args
$envVars = @(
    "APPDATA=C:\Users\brewb\AppData\Roaming",
    "USERPROFILE=C:\Users\brewb",
    "LOCALAPPDATA=C:\Users\brewb\AppData\Local",
    "HOME=C:\Users\brewb"
)
Get-Content $EnvFile | Where-Object { $_ -match "^\s*[^#\s]" -and $_ -match "=" } | ForEach-Object {
    $line = $_.Trim()
    if ($line -ne "") { $envVars += $line }
}

Write-Host "Injecting $($envVars.Count) environment variables..." -ForegroundColor Cyan
& $nssm set openclawd AppEnvironmentExtra $envVars

Write-Host "Starting openclawd..." -ForegroundColor Cyan
& $nssm start openclawd
Start-Sleep -Seconds 8

$svc = Get-Service "openclawd" -ErrorAction SilentlyContinue
Write-Host "Status: $($svc.Status)" -ForegroundColor $(if ($svc.Status -eq "Running") {"Green"} else {"Red"})

Get-Service openclawd, openclawd-bridge | Format-Table Name, Status, StartType -AutoSize

Write-Host "--- openclawd.log (last 40 lines) ---" -ForegroundColor Yellow
Get-Content "C:\Dev\Open_Clawd-v2\logs\openclawd.log" -Tail 40 -ErrorAction SilentlyContinue
Write-Host "--- openclawd-error.log (last 40 lines) ---" -ForegroundColor Yellow
Get-Content "C:\Dev\Open_Clawd-v2\logs\openclawd-error.log" -Tail 40 -ErrorAction SilentlyContinue

if ($svc.Status -eq "Running") {
    try {
        $h = Invoke-RestMethod -Uri "http://localhost:3002/health" -TimeoutSec 10
        Write-Host "Health OK: $($h | ConvertTo-Json -Compress)" -ForegroundColor Green
    } catch {
        Write-Host "Health not yet responding (normal if still initialising)" -ForegroundColor Yellow
    }
}
