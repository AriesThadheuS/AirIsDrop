<#
.SYNOPSIS
  Syncs required AirIsDrop production environment variables to Render via REST API
  without hardcoding or printing secrets.

.USAGE
  $env:RENDER_API_KEY = "<your-render-api-key>"   # optional; script will prompt if unset
  .\scripts\sync-render-env.ps1 -ServiceId "srv-dc6fr497lnhs73f1e7hg" -DbHost "<mysql-host>" -DbUser "<mysql-user>"
#>
param(
  [string]$ServiceId = "srv-dc6fr497lnhs73f1e7hg",
  [string]$DbHost    = "database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com",
  [string]$DbPort    = "3306",
  [string]$DbUser    = "admin",
  [string]$DbName    = "airisdrop",
  [string]$DbSsl     = "true",
  [string]$CorsOrigin = "https://airisdrop.web.app,https://airdrop-e819e.web.app,https://airisdrop.firebaseapp.com,https://airdrop-e819e.firebaseapp.com,https://airisdrop-1.onrender.com"
)

$ErrorActionPreference = "Stop"

$apiKey = $env:RENDER_API_KEY
if ([string]::IsNullOrWhiteSpace($apiKey)) {
  $secKey = Read-Host "Enter Render API Key (from dashboard.render.com/u/settings#api-keys)" -AsSecureString
  $apiKey = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secKey))
}
if ([string]::IsNullOrWhiteSpace($apiKey)) { throw "Render API key is required." }

$secDbPass = Read-Host "Enter DB_PASSWORD for $DbUser@$DbHost" -AsSecureString
$dbPass = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secDbPass))
if ([string]::IsNullOrWhiteSpace($dbPass)) { throw "DB_PASSWORD is required." }

$jwtSecret = node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
$jwtRefresh = node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

$headers = @{
  "Authorization" = "Bearer $apiKey"
  "Content-Type"  = "application/json"
  "Accept"        = "application/json"
}

$envVars = @(
  @{ key = "NODE_ENV";           value = "production" },
  @{ key = "DB_HOST";            value = $DbHost },
  @{ key = "DB_PORT";            value = $DbPort },
  @{ key = "DB_USER";            value = $DbUser },
  @{ key = "DB_PASSWORD";        value = $dbPass },
  @{ key = "DB_NAME";            value = $DbName },
  @{ key = "DB_SSL";             value = $DbSsl },
  @{ key = "JWT_SECRET";         value = $jwtSecret },
  @{ key = "JWT_REFRESH_SECRET"; value = $jwtRefresh },
  @{ key = "CORS_ORIGIN";        value = $CorsOrigin }
)

Write-Host "Updating environment variables on Render service $ServiceId..."
$body = $envVars | ConvertTo-Json -Depth 3
Invoke-RestMethod -Method Put -Uri "https://api.render.com/v1/services/$ServiceId/env-vars" -Headers $headers -Body $body | Out-Null
Write-Host "Environment variables updated. Triggering deploy..."

$deploy = Invoke-RestMethod -Method Post -Uri "https://api.render.com/v1/services/$ServiceId/deploys" -Headers $headers -Body "{}"
Write-Host "Deploy triggered: $($deploy.id) (status: $($deploy.status))"
Write-Host "Check health once Live: Invoke-RestMethod -Uri 'https://airisdrop-1.onrender.com/api/health'"
