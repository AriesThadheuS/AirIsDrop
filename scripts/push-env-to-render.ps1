# ============================================================
# AirIsDrop — Non-interactive Render env push
# ============================================================
# Reads secrets from environment variables — never hardcodes them.
#
# Usage:
#   $env:RENDER_API_KEY     = "rnd_xxxx"      # from dashboard.render.com/u/settings
#   $env:AIVEN_DB_PASSWORD  = "your-aiven-avnadmin-password"  # from console.aiven.io
#   powershell -ExecutionPolicy Bypass -File scripts\push-env-to-render.ps1
# ============================================================

$SERVICE_ID = "srv-db9m48om7kps73dtcb8g"
$API_KEY    = $env:RENDER_API_KEY
$DB_PASS    = $env:AIVEN_DB_PASSWORD

if (-not $API_KEY) {
  Write-Host "ERROR: Set `$env:RENDER_API_KEY first" -ForegroundColor Red
  Write-Host "Get from: https://dashboard.render.com/u/settings -> API Keys"
  exit 1
}

if (-not $DB_PASS) {
  Write-Host "WARNING: AIVEN_DB_PASSWORD not set - DB_PASSWORD will NOT be updated on Render" -ForegroundColor Yellow
}

# Build env vars — no secrets hardcoded
$envVars = @(
  @{ key = "DB_HOST";        value = "mysql-310b6bad-airisdrop-0b35.g.aivencloud.com" },
  @{ key = "DB_PORT";        value = "16141" },
  @{ key = "DB_USER";        value = "avnadmin" },
  @{ key = "DB_NAME";        value = "defaultdb" },
  @{ key = "DB_SSL";         value = "true" },
  @{ key = "NODE_ENV";       value = "production" },
  @{ key = "REDIS_ENABLED";  value = "false" },
  @{ key = "CORS_ORIGIN";    value = "https://airisdrop.web.app,https://airdrop-e819e.web.app" }
)

# Add password only if provided — avoids overwriting with empty value
if ($DB_PASS) {
  $envVars += @{ key = "DB_PASSWORD"; value = $DB_PASS }
  Write-Host "DB_PASSWORD will be pushed (length=$($DB_PASS.Length))"
}

Write-Host "Pushing $($envVars.Count) env vars to Render service $SERVICE_ID ..." -ForegroundColor Cyan

$headers = @{
  "Authorization" = "Bearer $API_KEY"
  "Content-Type"  = "application/json"
}

$body = @{ envVars = $envVars } | ConvertTo-Json -Depth 10

try {
  $resp = Invoke-RestMethod `
    -Uri     "https://api.render.com/v1/services/$SERVICE_ID/env-vars" `
    -Method  PUT `
    -Headers $headers `
    -Body    $body `
    -ErrorAction Stop

  Write-Host "OK: Env vars synced to Render" -ForegroundColor Green
  Write-Host "Triggering redeploy..."

  $deployResp = Invoke-RestMethod `
    -Uri     "https://api.render.com/v1/services/$SERVICE_ID/deploys" `
    -Method  POST `
    -Headers $headers `
    -Body    '{"clearCache":false}' `
    -ErrorAction Stop

  Write-Host "OK: Redeploy triggered" -ForegroundColor Green
  Write-Host "Check health in ~2 min: https://airisdrop-1.onrender.com/api/health"

} catch {
  $statusCode = $_.Exception.Response.StatusCode.value__
  Write-Host "FAIL (HTTP $statusCode): $($_.Exception.Message)" -ForegroundColor Red
  if ($statusCode -eq 401) { Write-Host "401: API key is wrong or expired" }
  if ($statusCode -eq 404) { Write-Host "404: Service ID mismatch" }
  exit 1
}
