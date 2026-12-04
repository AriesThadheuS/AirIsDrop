#!/usr/bin/env pwsh
# ============================================================
# AirIsDrop — gh auth login + GitHub Secrets Setup Helper
# ============================================================
# Run this ONCE from a NEW PowerShell window (after user PATH refresh):
#   powershell -ExecutionPolicy Bypass -File scripts\gh-auth-and-secrets.ps1
#
# SECURITY: This script reads secrets from server/.env and sets them
# as GitHub repository secrets via gh CLI. The values are passed
# directly to gh — they are NEVER written to disk or displayed.
# ============================================================

$ErrorActionPreference = "Stop"

# ── Path setup ───────────────────────────────────────────────────────────────
$ghBin = "$env:USERPROFILE\gh-cli\bin\gh.exe"
if (-not (Test-Path $ghBin)) { $ghBin = (Get-Command gh -ErrorAction SilentlyContinue)?.Source }
if (-not $ghBin) { Write-Error "gh CLI not found. Run: Invoke-WebRequest to download it."; exit 1 }
Write-Host "Using gh: $ghBin"

# ── Step 1: Authenticate ─────────────────────────────────────────────────────
Write-Host "`n=== Step 1: gh auth login (opens browser) ===" -ForegroundColor Cyan
& $ghBin auth status 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) {
  Write-Host "Not logged in. Starting browser auth..."
  & $ghBin auth login --hostname github.com --git-protocol https --web
} else {
  Write-Host "Already authenticated."
}
& $ghBin auth status 2>&1 | Select-Object -First 3

# ── Step 2: Read secrets from server/.env ────────────────────────────────────
Write-Host "`n=== Step 2: Reading secrets from server/.env ===" -ForegroundColor Cyan
$envFile = Join-Path $PSScriptRoot "..\server\.env"
if (-not (Test-Path $envFile)) { Write-Error "server/.env not found at $envFile"; exit 1 }

$e = @{}
Get-Content $envFile | Where-Object { $_ -match '^\s*[A-Z_]+=' -and $_ -notmatch '^#' } |
  ForEach-Object { $p = $_ -split '=',2; $e[$p[0].Trim()] = $p[1].Trim() }

$REPO = "AriesThadheus/AirIsDrop"

# ── Step 3: Set GitHub secrets ───────────────────────────────────────────────
Write-Host "`n=== Step 3: Setting GitHub secrets (values never displayed) ===" -ForegroundColor Cyan

function Set-GhSecret($name, $value) {
  if ([string]::IsNullOrWhiteSpace($value)) { Write-Host "  SKIP (empty): $name"; return }
  $value | & $ghBin secret set $name --repo $REPO
  Write-Host "  SET: $name"
}

# DB secrets (from server/.env)
Set-GhSecret "DB_HOST"     $e["DB_HOST"]
Set-GhSecret "DB_PORT"     ($e["DB_PORT"] ?? "3306")
Set-GhSecret "DB_USER"     $e["DB_USER"]
Set-GhSecret "DB_PASSWORD" $e["DB_PASSWORD"]
Set-GhSecret "DB_NAME"     ($e["DB_NAME"] ?? "airisdrop")

# JWT secrets
Set-GhSecret "TF_VAR_jwt_secret"         $e["JWT_SECRET"]
Set-GhSecret "TF_VAR_jwt_refresh_secret" $e["JWT_REFRESH_SECRET"]

# Remaining manual secrets — prompt user for missing values
Write-Host "`n=== Remaining secrets requiring manual input ===" -ForegroundColor Yellow

# FIREBASE_SERVICE_ACCOUNT
Write-Host "FIREBASE_SERVICE_ACCOUNT: Path to your Firebase service account JSON file"
$fbPath = Read-Host "  Enter path (or press Enter to skip)"
if ($fbPath -and (Test-Path $fbPath)) {
  $fbJson = Get-Content $fbPath -Raw
  $fbJson | & $ghBin secret set "FIREBASE_SERVICE_ACCOUNT" --repo $REPO
  Write-Host "  SET: FIREBASE_SERVICE_ACCOUNT"
  # Also set base64 version for Terraform
  $fbB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($fbJson))
  $fbB64 | & $ghBin secret set "TF_VAR_firebase_service_account_base64" --repo $REPO
  Write-Host "  SET: TF_VAR_firebase_service_account_base64"
} else { Write-Host "  SKIPPED: FIREBASE_SERVICE_ACCOUNT" }

# Render API key
Write-Host "`nTF_VAR_render_api_key: Get from https://dashboard.render.com/u/settings → API Keys"
$renderKey = Read-Host "  Enter Render API key (or press Enter to skip)" -AsSecureString
$renderKeyPlain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($renderKey))
if ($renderKeyPlain) {
  $renderKeyPlain | & $ghBin secret set "TF_VAR_render_api_key" --repo $REPO
  Write-Host "  SET: TF_VAR_render_api_key"
} else { Write-Host "  SKIPPED: TF_VAR_render_api_key" }
$renderKeyPlain = $null; [GC]::Collect()

# ── Step 4: Verify ───────────────────────────────────────────────────────────
Write-Host "`n=== Step 4: GitHub secrets now set ===" -ForegroundColor Cyan
& $ghBin secret list --repo $REPO

Write-Host "`n=== Step 5: Recent workflow runs ===" -ForegroundColor Cyan
& $ghBin run list --repo $REPO --limit 5

Write-Host "`n✅ Done. Push to main to trigger the pipeline." -ForegroundColor Green
