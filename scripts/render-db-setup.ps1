#!/usr/bin/env pwsh
# ============================================================
# AirIsDrop — Render DB Environment Setup via API
# ============================================================
# Sets DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME, DB_SSL=true
# on the Render service using the Render API — no dashboard clicks.
#
# Usage:
#   $env:RENDER_API_KEY = "rnd_xxxxxxxxxxxxxxxxxxxx"
#   powershell -ExecutionPolicy Bypass -File scripts\render-db-setup.ps1
#
# OR pass params directly (non-interactive, for CI):
#   powershell -File scripts\render-db-setup.ps1 `
#     -DbHost "mysql-xxx.aivencloud.com" -DbPort "12345" `
#     -DbUser "avnadmin" -DbName "defaultdb"
#   # DB_PASSWORD must be in $env:AIVEN_DB_PASSWORD (never CLI arg)
#
# Prerequisites:
#   - Aiven MySQL service: https://console.aiven.io
#     → Your Service → Overview tab → Connection Information
#   - Render API key: https://dashboard.render.com/u/settings → API Keys
#   - Render service ID from URL: dashboard.render.com/web/srv-XXXXXXXXXX
# ============================================================

param(
  [string]$ServiceId  = "srv-db9m48om7kps73dtcb8g",
  [string]$DbHost     = "",
  [string]$DbPort     = "",
  [string]$DbUser     = "",
  [string]$DbName     = "",
  [string]$HealthUrl  = "https://airisdrop-1.onrender.com/api/health"
)

$ErrorActionPreference = "Stop"

# ── Auth check ────────────────────────────────────────────────────────────────
$RENDER_API_KEY = $env:RENDER_API_KEY
if (-not $RENDER_API_KEY) {
  Write-Host "ERROR: RENDER_API_KEY not set" -ForegroundColor Red
  Write-Host "  Set it: `$env:RENDER_API_KEY = 'rnd_your_api_key'"
  Write-Host "  Get from: https://dashboard.render.com/u/settings -> API Keys"
  exit 1
}

Write-Host "=== AirIsDrop Render DB Setup ===" -ForegroundColor Cyan
Write-Host "  Service: $ServiceId"
Write-Host "  Health:  $HealthUrl"
Write-Host ""

# ── Gather Aiven credentials ──────────────────────────────────────────────────
if (-not $DbHost) {
  Write-Host "Enter Aiven MySQL credentials" -ForegroundColor Yellow
  Write-Host "(Get from: https://console.aiven.io → Your Service → Overview)"
  Write-Host ""
  $DbHost = Read-Host "  DB_HOST  (format: mysql-xxx-yyy.aivencloud.com)"
  $DbPort = Read-Host "  DB_PORT  (5-digit number, e.g. 12345)"
  $DbUser = Read-Host "  DB_USER  (usually: avnadmin)"
  $DbName = Read-Host "  DB_NAME  (usually: defaultdb)"
}

# Validate hostname format
if ($DbHost -match "^[0-9a-f]{32}$" -or $DbHost -eq "127.0.0.1" -or $DbHost -eq "localhost") {
  Write-Host "ERROR: DB_HOST '$DbHost' is not a valid Aiven hostname." -ForegroundColor Red
  Write-Host "  Expected format: mysql-<name>-<project>.<region>.aivencloud.com"
  Write-Host "  Get it from: https://console.aiven.io → Your MySQL → Overview → Host"
  exit 1
}

if ($DbHost -notmatch "aivencloud\.com") {
  Write-Host "WARNING: DB_HOST does not look like an Aiven hostname." -ForegroundColor Yellow
  Write-Host "  Got: $DbHost"
  Write-Host "  Expected: something like mysql-xxx.aivencloud.com"
  $confirm = Read-Host "  Continue anyway? (y/N)"
  if ($confirm -ne "y" -and $confirm -ne "Y") { exit 1 }
}

# Get password securely
$dbPass = $env:AIVEN_DB_PASSWORD
if (-not $dbPass) {
  $dbPassSecure = Read-Host "  DB_PASSWORD" -AsSecureString
  $dbPass = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
    [Runtime.InteropServices.Marshal]::SecureStringToBSTR($dbPassSecure))
}

if (-not $dbPass -or $dbPass.Length -lt 8) {
  Write-Host "ERROR: DB_PASSWORD is missing or too short." -ForegroundColor Red
  exit 1
}

# ── Build payload ─────────────────────────────────────────────────────────────
$envVars = @(
  @{ key = "DB_HOST";     value = $DbHost },
  @{ key = "DB_PORT";     value = $DbPort },
  @{ key = "DB_USER";     value = $DbUser },
  @{ key = "DB_PASSWORD"; value = $dbPass },
  @{ key = "DB_NAME";     value = $DbName },
  @{ key = "DB_SSL";      value = "true" }
)
# Zero out plain password from local variable immediately
$dbPass = $null; [GC]::Collect()

Write-Host ""
Write-Host "Pushing $($envVars.Count) env vars to Render..." -ForegroundColor Cyan
Write-Host "  DB_HOST  = $DbHost"
Write-Host "  DB_PORT  = $DbPort"
Write-Host "  DB_USER  = $DbUser"
Write-Host "  DB_NAME  = $DbName"
Write-Host "  DB_SSL   = true"
Write-Host "  DB_PASSWORD = [REDACTED]"

# ── Push to Render API ────────────────────────────────────────────────────────
$headers = @{
  "Authorization" = "Bearer $RENDER_API_KEY"
  "Content-Type"  = "application/json"
  "Accept"        = "application/json"
}
$body = @{ envVars = $envVars } | ConvertTo-Json -Depth 10

try {
  Invoke-RestMethod `
    -Uri     "https://api.render.com/v1/services/$ServiceId/env-vars" `
    -Method  PUT `
    -Headers $headers `
    -Body    $body `
    -ErrorAction Stop | Out-Null

  Write-Host ""
  Write-Host "✅ Env vars pushed to Render!" -ForegroundColor Green
  Write-Host "   Render will auto-redeploy (~60-90s to build + start)."

} catch {
  Write-Host "❌ Render API call failed: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host ""
  Write-Host "Manual fallback — paste these in Render Dashboard → Environment:" -ForegroundColor Yellow
  Write-Host "  https://dashboard.render.com/web/$ServiceId/env"
  Write-Host "  DB_HOST     = $DbHost"
  Write-Host "  DB_PORT     = $DbPort"
  Write-Host "  DB_USER     = $DbUser"
  Write-Host "  DB_PASSWORD = [set securely in dashboard]"
  Write-Host "  DB_NAME     = $DbName"
  Write-Host "  DB_SSL      = true"
  exit 1
}

# ── Poll /api/health until DB connected or timeout ───────────────────────────
Write-Host ""
Write-Host "Polling $HealthUrl for DB connectivity..." -ForegroundColor Cyan
Write-Host "  (Render redeploy takes ~60-90s — will retry up to 15 times)"

$wc = New-Object System.Net.WebClient
$connected = $false
for ($i = 1; $i -le 15; $i++) {
  Start-Sleep -Seconds 15
  try {
    $resp = $wc.DownloadString($HealthUrl)
    $json = $resp | ConvertFrom-Json
    Write-Host "  Attempt $i/15: status=$($json.status) db=$($json.db)"
    if ($json.db -and $json.db -notmatch "error|ENOTFOUND|ECONNREFUSED") {
      Write-Host ""
      Write-Host "✅ DB CONNECTED!" -ForegroundColor Green
      Write-Host "   $HealthUrl → $resp"
      $connected = $true
      break
    }
  } catch {
    Write-Host "  Attempt $i/15: server not ready yet..."
  }
}

if (-not $connected) {
  Write-Host ""
  Write-Host "⚠️  DB not connected after 15 attempts (225s)." -ForegroundColor Yellow
  Write-Host "   Possible issues:"
  Write-Host "   1. Aiven firewall — add Render's IP or allow 0.0.0.0/0 in Aiven"
  Write-Host "      https://console.aiven.io → Your Service → Overview → Allowed IP Addresses"
  Write-Host "   2. Wrong DB_HOST — verify exact hostname from Aiven Overview tab"
  Write-Host "   3. Wrong DB_PORT — Aiven uses a custom port (not 3306)"
  Write-Host "   4. DB_SSL must be true for Aiven"
}

# ── Run init-cloud-db.js locally if Aiven reachable from this machine ─────────
Write-Host ""
$runInit = Read-Host "Run node server/scripts/init-cloud-db.js to initialize tables? (y/N)"
if ($runInit -eq "y" -or $runInit -eq "Y") {
  Write-Host "Running init-cloud-db.js..." -ForegroundColor Cyan
  $env:DB_HOST = $DbHost; $env:DB_PORT = $DbPort; $env:DB_USER = $DbUser
  $env:AIVEN_DB_PASSWORD_TMP = $env:AIVEN_DB_PASSWORD  # Use env var, not prompting again
  $env:DB_NAME = $DbName; $env:DB_SSL = "true"; $env:NODE_ENV = "production"
  try {
    node (Join-Path $PSScriptRoot "..\server\scripts\init-cloud-db.js") 2>&1 |
      Select-Object -Last 10
  } finally {
    Remove-Item Env:\DB_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:\AIVEN_DB_PASSWORD_TMP -ErrorAction SilentlyContinue
  }
}

Write-Host ""
Write-Host "=== Done ===" -ForegroundColor Cyan
Write-Host "Next: Check https://airisdrop.web.app and $HealthUrl"
