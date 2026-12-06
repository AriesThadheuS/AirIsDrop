#!/usr/bin/env pwsh
# ============================================================
# AirIsDrop — Render DB Environment Setup via API
# ============================================================
# Sets DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME, DB_SSL
# on the Render service using the Render API — no dashboard clicks.
#
# Usage:
#   $env:RENDER_API_KEY = "rnd_xxxxxxxxxxxxxxxxxxxx"
#   powershell -ExecutionPolicy Bypass -File scripts\render-db-setup.ps1
#
# Prerequisites:
#   - Aiven MySQL service created at https://console.aiven.io
#   - Render API key from https://dashboard.render.com/u/settings → API Keys
#   - Service ID from Render dashboard URL (srv-xxxxxxxxx)
# ============================================================

param(
  [string]$ServiceId = "srv-db9m48om7kps73dtcb8g"  # Update with actual Render service ID
)

$RENDER_API_KEY = $env:RENDER_API_KEY
if (-not $RENDER_API_KEY) {
  Write-Host "ERROR: Set `$env:RENDER_API_KEY first" -ForegroundColor Red
  Write-Host "  Get from: https://dashboard.render.com/u/settings -> API Keys"
  exit 1
}

Write-Host "=== AirIsDrop Render DB Setup ===" -ForegroundColor Cyan
Write-Host "Service ID: $ServiceId"

# Read DB values from server/.env (they point to local MySQL right now)
# We'll prompt for Aiven values instead
Write-Host ""
Write-Host "Enter your Aiven MySQL credentials:" -ForegroundColor Yellow
Write-Host "(Get from: https://console.aiven.io → Your MySQL Service → Overview)"
$dbHost = Read-Host "  DB_HOST (e.g. mysql-xxxx.aivencloud.com)"
$dbPort = Read-Host "  DB_PORT (e.g. 12345)"
$dbUser = Read-Host "  DB_USER (e.g. avnadmin)"
$dbPass = Read-Host "  DB_PASSWORD" -AsSecureString
$dbName = Read-Host "  DB_NAME (e.g. defaultdb)"

$dbPassPlain = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
  [Runtime.InteropServices.Marshal]::SecureStringToBSTR($dbPass))

# Build env vars payload
$envVars = @(
  @{ key = "DB_HOST";     value = $dbHost },
  @{ key = "DB_PORT";     value = $dbPort },
  @{ key = "DB_USER";     value = $dbUser },
  @{ key = "DB_PASSWORD"; value = $dbPassPlain },
  @{ key = "DB_NAME";     value = $dbName },
  @{ key = "DB_SSL";      value = "true" }
)

Write-Host ""
Write-Host "Pushing $($envVars.Count) env vars to Render service $ServiceId ..." -ForegroundColor Cyan

$headers = @{
  "Authorization" = "Bearer $RENDER_API_KEY"
  "Content-Type"  = "application/json"
  "Accept"        = "application/json"
}

$body = @{ envVars = $envVars } | ConvertTo-Json -Depth 10

try {
  $response = Invoke-RestMethod `
    -Uri     "https://api.render.com/v1/services/$ServiceId/env-vars" `
    -Method  PUT `
    -Headers $headers `
    -Body    $body `
    -ErrorAction Stop

  Write-Host "✅ Env vars pushed successfully!" -ForegroundColor Green
  Write-Host "Render will auto-redeploy. Wait ~60s then check:"
  Write-Host "  curl https://airisdrop-1.onrender.com/api/health"
  Write-Host "  Expected: {`"status`":`"ok`",`"db`":`"connected as avnadmin@...`"}"

} catch {
  Write-Host "❌ API call failed: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host ""
  Write-Host "Manual fallback — paste these in Render Dashboard → Environment:" -ForegroundColor Yellow
  Write-Host "  DB_HOST     = $dbHost"
  Write-Host "  DB_PORT     = $dbPort"
  Write-Host "  DB_USER     = $dbUser"
  Write-Host "  DB_PASSWORD = [set securely]"
  Write-Host "  DB_NAME     = $dbName"
  Write-Host "  DB_SSL      = true"
}

# Zero out secret from memory
$dbPassPlain = $null; [GC]::Collect()

Write-Host ""
Write-Host "=== Next steps after Render redeploys ===" -ForegroundColor Cyan
Write-Host "1. Wait ~60s for Render to redeploy"
Write-Host "2. Run DB init against Aiven:"
Write-Host "   `$env:DB_HOST='$dbHost'; `$env:DB_PORT='$dbPort'"
Write-Host "   `$env:DB_USER='$dbUser'; `$env:DB_NAME='$dbName'"
Write-Host "   `$env:DB_SSL='true'; `$env:NODE_ENV='production'"
Write-Host "   node server/scripts/init-cloud-db.js"
Write-Host "3. Check health: https://airisdrop-1.onrender.com/api/health"
