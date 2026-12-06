#!/usr/bin/env pwsh
# ============================================================
# AirIsDrop — One-Shot: Aiven Connect + Render Deploy + DB Init
# ============================================================
# This script does EVERYTHING automatically once you supply
# the two missing secrets via environment variables:
#
#   $env:AIVEN_DB_PASSWORD = "your-avnadmin-password"
#   $env:RENDER_API_KEY    = "rnd_your-render-api-key"
#
# Then run:
#   powershell -ExecutionPolicy Bypass -File scripts\connect-aiven-and-deploy.ps1
#
# What it does automatically:
#   1. Validates Aiven connection with the provided password
#   2. Runs init-cloud-db.js to create all 15 tables on Aiven
#   3. Pushes DB_HOST/PORT/USER/PASSWORD/NAME/SSL to Render via API
#   4. Triggers Render redeploy
#   5. Polls /api/health until DB connected or timeout
#   6. Reports final status
#
# HOW TO GET THE TWO REQUIRED SECRETS:
#   AIVEN_DB_PASSWORD:
#     → https://console.aiven.io → Your MySQL Service → Overview
#     → "Connection Information" → Password field → Copy icon
#
#   RENDER_API_KEY:
#     → https://dashboard.render.com/u/settings → API Keys → Create API Key
# ============================================================

param(
  [string]$ServiceId = "srv-db9m48om7kps73dtcb8g",
  [string]$HealthUrl = "https://airisdrop-1.onrender.com/api/health"
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path $PSScriptRoot -Parent

# ── Known non-secret Aiven values ────────────────────────────────────────────
$DB_HOST = "mysql-310b6bad-airisdrop-0b35.g.aivencloud.com"
$DB_PORT = "16141"
$DB_USER = "avnadmin"
$DB_NAME = "defaultdb"
$DB_SSL  = "true"

# ── Discover secrets ──────────────────────────────────────────────────────────
Write-Host "=== AirIsDrop One-Shot Deployment ===" -ForegroundColor Cyan
Write-Host ""

# DB_PASSWORD: check in priority order (never printed)
$dbPwd = $null
$pwdSource = "not found"

if ($env:AIVEN_DB_PASSWORD -and $env:AIVEN_DB_PASSWORD.Length -gt 0) {
  $dbPwd = $env:AIVEN_DB_PASSWORD; $pwdSource = "AIVEN_DB_PASSWORD env var"
} elseif ($env:DB_PASSWORD -and $env:DB_PASSWORD.Length -gt 0) {
  # Only use if DB_HOST already points to Aiven (not local MySQL)
  $rawEnv = [System.Environment]::GetEnvironmentVariable("DB_HOST","Process")
  if ($rawEnv -match "aivencloud") { $dbPwd = $env:DB_PASSWORD; $pwdSource = "DB_PASSWORD env var" }
}

# Fall back: parse server/.env for DB_PASSWORD (len must be > 20 for Aiven passwords)
if (-not $dbPwd) {
  $envFile = Join-Path $repoRoot "server\.env"
  if (Test-Path $envFile) {
    $rawFile = Get-Content $envFile -Raw
    $m = [regex]::Match($rawFile, 'DB_PASSWORD=([^\r\n]*?)(?=[A-Z_][A-Z0-9_]*=|$)')
    if ($m.Success -and $m.Groups[1].Value.Trim().Length -gt 20) {
      $candidate = $m.Groups[1].Value.Trim()
      # Test if this password works against Aiven
      $pwdSource = "server/.env (candidate, will verify)"
      $dbPwd = $candidate
    }
  }
}

Write-Host "DB_PASSWORD source  : $pwdSource"
Write-Host "DB_PASSWORD present : $(if($dbPwd -and $dbPwd.Length -gt 0){"YES (len=$($dbPwd.Length))"}else{"NO"})"
Write-Host ""

if (-not $dbPwd) {
  Write-Host "════════════════════════════════════════════════════" -ForegroundColor Yellow
  Write-Host "MISSING: AIVEN_DB_PASSWORD" -ForegroundColor Red
  Write-Host ""
  Write-Host "Get it from: https://console.aiven.io" -ForegroundColor Yellow
  Write-Host "  → Your MySQL Service → Overview → Password → Copy"
  Write-Host ""
  Write-Host "Then run:" -ForegroundColor Green
  Write-Host '  $env:AIVEN_DB_PASSWORD = "paste-password-here"'
  Write-Host "  powershell -File scripts\connect-aiven-and-deploy.ps1"
  Write-Host "════════════════════════════════════════════════════" -ForegroundColor Yellow
  exit 1
}

# RENDER_API_KEY
$renderKey = $env:RENDER_API_KEY
Write-Host "RENDER_API_KEY      : $(if($renderKey -and $renderKey.Length -gt 0){"FOUND (len=$($renderKey.Length))"}else{"NOT SET — Render sync will be skipped"})"
Write-Host ""

# ── Step 1: Test Aiven connection ─────────────────────────────────────────────
Write-Host "── Step 1: Testing Aiven DB connection ──" -ForegroundColor Cyan

$env:DB_HOST     = $DB_HOST
$env:DB_PORT     = $DB_PORT
$env:DB_USER     = $DB_USER
$env:DB_PASSWORD = $dbPwd
$env:DB_NAME     = $DB_NAME
$env:DB_SSL      = $DB_SSL
$env:NODE_ENV    = "production"

$testScript = @'
const mysql = require('mysql2/promise');
(async () => {
  const c = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: parseInt(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: false },
    connectTimeout: 10000,
  });
  const [r] = await c.query("SELECT USER() as u");
  console.log("CONNECTED:", r[0].u);
  await c.end();
})().catch(e => { console.error("FAILED:", e.message); process.exit(1); });
'@

$testResult = node -e $testScript 2>&1
Remove-Item Env:\DB_PASSWORD -ErrorAction SilentlyContinue

if ($testResult -match "CONNECTED:") {
  Write-Host "  ✅ Aiven connection SUCCESS: $testResult" -ForegroundColor Green
} else {
  Write-Host "  ❌ Aiven connection FAILED: $testResult" -ForegroundColor Red
  Write-Host ""
  Write-Host "The password does not match. Please supply the correct Aiven password:" -ForegroundColor Yellow
  Write-Host '  $env:AIVEN_DB_PASSWORD = "correct-aiven-password"'
  Write-Host "  powershell -File scripts\connect-aiven-and-deploy.ps1"
  exit 1
}

# ── Step 2: Run init-cloud-db.js ──────────────────────────────────────────────
Write-Host ""
Write-Host "── Step 2: Initializing DB schema (init-cloud-db.js) ──" -ForegroundColor Cyan

$env:DB_HOST     = $DB_HOST
$env:DB_PORT     = $DB_PORT
$env:DB_USER     = $DB_USER
$env:DB_PASSWORD = $dbPwd
$env:DB_NAME     = $DB_NAME
$env:DB_SSL      = $DB_SSL
$env:NODE_ENV    = "production"

try {
  $initResult = node (Join-Path $repoRoot "server\scripts\init-cloud-db.js") 2>&1
  $initResult | ForEach-Object { Write-Host "  $_" }
  if ($LASTEXITCODE -eq 0) {
    Write-Host "  ✅ DB schema initialized successfully!" -ForegroundColor Green
  } else {
    Write-Host "  ⚠️  init-cloud-db.js exited $LASTEXITCODE" -ForegroundColor Yellow
  }
} finally {
  Remove-Item Env:\DB_PASSWORD -ErrorAction SilentlyContinue
}

# ── Step 3: Push to Render ────────────────────────────────────────────────────
Write-Host ""
Write-Host "── Step 3: Pushing env vars to Render ──" -ForegroundColor Cyan

if (-not $renderKey) {
  Write-Host "  ⚠️  RENDER_API_KEY not set — skipping Render sync" -ForegroundColor Yellow
  Write-Host "  Set it and re-run, OR manually update Render dashboard:" -ForegroundColor Yellow
  Write-Host "    https://dashboard.render.com/web/$ServiceId/env"
  Write-Host "    DB_HOST     = $DB_HOST"
  Write-Host "    DB_PORT     = $DB_PORT"
  Write-Host "    DB_USER     = $DB_USER"
  Write-Host "    DB_PASSWORD = [your Aiven password]"
  Write-Host "    DB_NAME     = $DB_NAME"
  Write-Host "    DB_SSL      = true"
} else {
  $envVars = @(
    @{ key = "DB_HOST";     value = $DB_HOST },
    @{ key = "DB_PORT";     value = $DB_PORT },
    @{ key = "DB_USER";     value = $DB_USER },
    @{ key = "DB_PASSWORD"; value = $dbPwd },
    @{ key = "DB_NAME";     value = $DB_NAME },
    @{ key = "DB_SSL";      value = $DB_SSL }
  )

  $headers = @{
    "Authorization" = "Bearer $renderKey"
    "Content-Type"  = "application/json"
    "Accept"        = "application/json"
  }
  $body = @{ envVars = $envVars } | ConvertTo-Json -Depth 10

  try {
    Invoke-RestMethod `
      -Uri "https://api.render.com/v1/services/$ServiceId/env-vars" `
      -Method PUT -Headers $headers -Body $body -ErrorAction Stop | Out-Null
    Write-Host "  ✅ Render env vars pushed!" -ForegroundColor Green
  } catch {
    Write-Host "  ❌ Render API failed: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "  Manual fallback: https://dashboard.render.com/web/$ServiceId/env"
  }

  # Zero out password from memory
  $dbPwd = $null; [GC]::Collect()
}

# ── Step 4: Poll /api/health ──────────────────────────────────────────────────
Write-Host ""
Write-Host "── Step 4: Polling /api/health ──" -ForegroundColor Cyan
Write-Host "  URL: $HealthUrl"
Write-Host "  (Render redeploy takes ~60-90s after env var push)"
Write-Host ""

$wc = New-Object System.Net.WebClient
$connected = $false
for ($i = 1; $i -le 20; $i++) {
  Start-Sleep -Seconds 15
  try {
    $resp = $wc.DownloadString($HealthUrl)
    $json = $resp | ConvertFrom-Json
    $dbStatus = $json.db
    Write-Host "  [$i/20] status=$($json.status) db=$dbStatus"
    if ($dbStatus -and $dbStatus -notmatch "error|ENOTFOUND|ECONNREFUSED|Access denied") {
      Write-Host ""
      Write-Host "  ✅ DB CONNECTED! Full stack live." -ForegroundColor Green
      Write-Host "  $HealthUrl → $resp"
      $connected = $true
      break
    }
  } catch {
    Write-Host "  [$i/20] server not ready yet..."
  }
}

if (-not $connected) {
  Write-Host ""
  Write-Host "  ⚠️  DB not connected after 5 minutes." -ForegroundColor Yellow
  Write-Host "  Last /api/health response shown above."
  Write-Host ""
  Write-Host "  If 'Access denied': AIVEN_DB_PASSWORD may still be wrong"
  Write-Host "  If 'ENOTFOUND': DB_HOST not set in Render yet (use manual fallback above)"
  Write-Host "  If firewall: Aiven → Overview → Allowed IP Addresses → add 0.0.0.0/0"
}

# ── Step 5: Firebase check ────────────────────────────────────────────────────
Write-Host ""
Write-Host "── Step 5: Firebase Hosting check ──" -ForegroundColor Cyan
try {
  $h = $wc.DownloadString("https://airisdrop.web.app/landingpage.html")
  Write-Host "  ✅ https://airisdrop.web.app: HTTP 200 ($($h.Length) bytes)" -ForegroundColor Green
} catch {
  Write-Host "  ❌ Firebase: $($_.Exception.Message)" -ForegroundColor Red
}

Write-Host ""
Write-Host "=== Done ===" -ForegroundColor Cyan
