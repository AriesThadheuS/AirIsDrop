# ============================================================
# AirIsDrop — Render.com Environment Variable Sync Helper
# ============================================================
# Usage: powershell -ExecutionPolicy Bypass -File scripts/render-env-sync.ps1
#
# Prerequisites:
#   1. Set $env:RENDER_API_KEY before running, e.g.:
#      $env:RENDER_API_KEY = "rnd_xxxxxxxxxxxxxxxxxx"
#   2. The service ID is in Render dashboard URL:
#      https://dashboard.render.com/web/srv-XXXXXXXX
#
# This script reads server/.env and pushes non-secret env vars.
# SECRETS (DB_PASSWORD, JWT_SECRET, JWT_REFRESH_SECRET) are intentionally
# NOT read from .env — you must provide them interactively or set them
# manually in Render dashboard for security.
# ============================================================

param(
  [string]$ServiceId = "srv-db9m48om7kps73dtcb8g"  # Update with your Render service ID
)

$RENDER_API_KEY = $env:RENDER_API_KEY
if (-not $RENDER_API_KEY) {
  Write-Host "ERROR: RENDER_API_KEY environment variable not set." -ForegroundColor Red
  Write-Host "Set it with: `$env:RENDER_API_KEY = 'rnd_your_api_key_here'"
  Write-Host ""
  Write-Host "To get your API key: https://dashboard.render.com/u/settings → API Keys"
  exit 1
}

Write-Host "=== AirIsDrop Render Environment Sync ===" -ForegroundColor Cyan
Write-Host "Service ID: $ServiceId"
Write-Host ""

# Non-secret env vars to push (read from render.yaml defaults)
$envVars = @(
  @{ key = "NODE_ENV";      value = "production" },
  @{ key = "CORS_ORIGIN";   value = "https://airisdrop.web.app,https://airdrop-e819e.web.app,https://airisdrop.firebaseapp.com" },
  @{ key = "DB_SSL";        value = "true" }
)

# Prompt for secrets securely
Write-Host "Enter Aiven MySQL credentials (these will be sent directly to Render, not saved locally):" -ForegroundColor Yellow
$dbHost     = Read-Host "DB_HOST (e.g., mysql-xxx.aivencloud.com)"
$dbPort     = Read-Host "DB_PORT (e.g., 12345)"
$dbUser     = Read-Host "DB_USER (e.g., avnadmin)"
$dbPassword = Read-Host "DB_PASSWORD" -AsSecureString
$dbName     = Read-Host "DB_NAME (e.g., defaultdb)"
$jwtSecret  = Read-Host "JWT_SECRET" -AsSecureString
$jwtRefresh = Read-Host "JWT_REFRESH_SECRET" -AsSecureString

# Convert SecureString to plain (only in memory, never written to disk)
$dbPasswordPlain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($dbPassword))
$jwtSecretPlain  = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($jwtSecret))
$jwtRefreshPlain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($jwtRefresh))

$envVars += @(
  @{ key = "DB_HOST";           value = $dbHost },
  @{ key = "DB_PORT";           value = $dbPort },
  @{ key = "DB_USER";           value = $dbUser },
  @{ key = "DB_PASSWORD";       value = $dbPasswordPlain },
  @{ key = "DB_NAME";           value = $dbName },
  @{ key = "JWT_SECRET";        value = $jwtSecretPlain },
  @{ key = "JWT_REFRESH_SECRET";value = $jwtRefreshPlain }
)

Write-Host ""
Write-Host "Pushing $($envVars.Count) environment variables to Render..." -ForegroundColor Cyan

$headers = @{
  "Authorization" = "Bearer $RENDER_API_KEY"
  "Content-Type"  = "application/json"
}

$body = @{ envVars = $envVars } | ConvertTo-Json -Depth 10

try {
  $response = Invoke-RestMethod `
    -Uri     "https://api.render.com/v1/services/$ServiceId/env-vars" `
    -Method  PUT `
    -Headers $headers `
    -Body    $body `
    -ErrorAction Stop

  Write-Host "✅ Environment variables synced successfully!" -ForegroundColor Green
  Write-Host "Render will automatically redeploy the service."
  Write-Host ""
  Write-Host "Verify after ~2 minutes:"
  Write-Host "  curl https://airisdrop-1.onrender.com/api/health"
} catch {
  Write-Host "❌ API call failed: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host ""
  Write-Host "Manual fallback — paste these in Render Dashboard → Environment:" -ForegroundColor Yellow
  $envVars | ForEach-Object {
    if ($_.key -in @("DB_PASSWORD","JWT_SECRET","JWT_REFRESH_SECRET")) {
      Write-Host "  $($_.key) = [ENTER MANUALLY]"
    } else {
      Write-Host "  $($_.key) = $($_.value)"
    }
  }
}

# Zero out secrets in memory
$dbPasswordPlain = $null; $jwtSecretPlain = $null; $jwtRefreshPlain = $null
[GC]::Collect()
