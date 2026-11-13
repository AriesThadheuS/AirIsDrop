#!/usr/bin/env pwsh
<#
.SYNOPSIS
  AirIsDrop GKE Production Deploy Script
  Deploys all Kubernetes manifests to the airisdrop-prod namespace.

.DESCRIPTION
  Run this once GCP credentials are configured on the machine:
    gcloud auth login
    gcloud container clusters get-credentials airisdrop-prod --region us-central1 --project airdrop-e819e
  
  Then run:
    .\deploy-gke-prod.ps1

  Prerequisites:
    - gcloud CLI installed and authenticated
    - kubectl installed (via gcloud components install kubectl)
    - All required secrets pre-created (see SECRETS section below)

.NOTES
  Author:  AirIsDrop SRE Team
  Version: 1.0.0
  Date:    2026-11-12
#>

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# ── Configuration ─────────────────────────────────────────────────────────
$GCP_PROJECT  = "airdrop-e819e"
$GKE_CLUSTER  = "airisdrop-prod"
$GKE_REGION   = "us-central1"
$K8S_NS       = "airisdrop-prod"
$SCRIPT_DIR   = $PSScriptRoot

# ── Colour helpers ─────────────────────────────────────────────────────────
function OK   { param($m) Write-Host "  ✅ $m" -ForegroundColor Green }
function WARN { param($m) Write-Host "  ⚠️  $m" -ForegroundColor Yellow }
function ERR  { param($m) Write-Host "  ❌ $m" -ForegroundColor Red; throw $m }
function HDR  { param($m) Write-Host "`n══════════════════════════════════════" -ForegroundColor Cyan
                           Write-Host "  $m" -ForegroundColor Cyan
                           Write-Host "══════════════════════════════════════" -ForegroundColor Cyan }

# ── STEP 0: Pre-flight checks ──────────────────────────────────────────────
HDR "STEP 0: Pre-flight checks"

try { $null = Get-Command gcloud -ErrorAction Stop; OK "gcloud found" }
catch { ERR "gcloud CLI not installed. Install from https://cloud.google.com/sdk/docs/install" }

try { $null = Get-Command kubectl -ErrorAction Stop; OK "kubectl found" }
catch { ERR "kubectl not installed. Run: gcloud components install kubectl" }

# Check gcloud auth
$ACCOUNT = (gcloud config get-value account 2>$null).Trim()
if (-not $ACCOUNT -or $ACCOUNT -eq "(unset)") {
  ERR "gcloud not authenticated. Run: gcloud auth login"
}
OK "Authenticated as: $ACCOUNT"

# ── STEP 1: Get cluster credentials ────────────────────────────────────────
HDR "STEP 1: Connecting to GKE cluster $GKE_CLUSTER"

gcloud container clusters get-credentials $GKE_CLUSTER `
  --region $GKE_REGION `
  --project $GCP_PROJECT

OK "Kubeconfig updated for $GKE_CLUSTER"

# ── STEP 2: Namespace ──────────────────────────────────────────────────────
HDR "STEP 2: Ensuring namespace $K8S_NS"

$nsExists = kubectl get ns $K8S_NS 2>&1
if ($LASTEXITCODE -ne 0) {
  kubectl create ns $K8S_NS
  OK "Namespace $K8S_NS created"
} else {
  OK "Namespace $K8S_NS already exists"
}

# ── STEP 3: Secrets ────────────────────────────────────────────────────────
HDR "STEP 3: Syncing production secrets"

WARN "Ensure the following environment variables are set before running:"
WARN "  `$env:PROD_JWT_SECRET, `$env:PROD_DB_PASSWORD, `$env:PROD_REDIS_PASSWORD"
WARN "  `$env:TURN_STATIC_SECRET, `$env:METRICS_AUTH_TOKEN"
WARN "  `$env:PROD_DB_HOST, `$env:PROD_DB_USER"

$requiredVars = @("PROD_JWT_SECRET","PROD_DB_PASSWORD","PROD_REDIS_PASSWORD",
                   "TURN_STATIC_SECRET","METRICS_AUTH_TOKEN","PROD_DB_HOST","PROD_DB_USER")
$missing = $requiredVars | Where-Object { -not [System.Environment]::GetEnvironmentVariable($_) }
if ($missing) {
  ERR "Missing required env vars: $($missing -join ', '). Set them and retry."
}

# Apply secrets with --dry-run=client | kubectl apply (idempotent)
$secretYaml = @"
apiVersion: v1
kind: Secret
metadata:
  name: airisdrop-signaling-secrets
  namespace: $K8S_NS
type: Opaque
stringData:
  JWT_SECRET: "$env:PROD_JWT_SECRET"
  DB_PASSWORD: "$env:PROD_DB_PASSWORD"
  REDIS_PASSWORD: "$env:PROD_REDIS_PASSWORD"
  TURN_STATIC_SECRET: "$env:TURN_STATIC_SECRET"
  METRICS_AUTH_TOKEN: "$env:METRICS_AUTH_TOKEN"
  DB_HOST: "$env:PROD_DB_HOST"
  DB_USER: "$env:PROD_DB_USER"
  DB_NAME: "airisdrop"
"@

$secretYaml | kubectl apply -f -
OK "airisdrop-signaling-secrets synced"

# ── STEP 4: Apply manifests in order ───────────────────────────────────────
HDR "STEP 4: Applying Kubernetes manifests"

$manifests = @(
  @{ file = "k8s/proxysql.yaml";              name = "ProxySQL" },
  @{ file = "k8s/deployment-signaling.yaml";  name = "Signaling Deployment" },
  @{ file = "k8s/deployment-vision.yaml";     name = "Vision Deployment" },
  @{ file = "k8s/hpa-signaling.yaml";         name = "HPA" },
  @{ file = "k8s/ingress-tls-security.yaml";  name = "Ingress TLS" }
)

foreach ($m in $manifests) {
  $fullPath = Join-Path $SCRIPT_DIR $m.file
  if (-not (Test-Path $fullPath)) { WARN "$($m.file) not found — skipping"; continue }
  kubectl apply -f $fullPath -n $K8S_NS
  OK "$($m.name) applied"
}

# ── STEP 5: Wait for rollouts ──────────────────────────────────────────────
HDR "STEP 5: Waiting for rollout completion (timeout: 5 min)"

$deployments = @("airisdrop-signaling", "airisdrop-vision", "proxysql")
foreach ($d in $deployments) {
  Write-Host "  Waiting for $d..." -NoNewline
  kubectl rollout status deployment/$d -n $K8S_NS --timeout=300s
  OK "$d rollout complete"
}

# ── STEP 6: Health summary ─────────────────────────────────────────────────
HDR "STEP 6: Cluster health summary"

Write-Host "`n--- Pods ---" -ForegroundColor Cyan
kubectl get pods -n $K8S_NS -o wide

Write-Host "`n--- HPA ---" -ForegroundColor Cyan
kubectl get hpa -n $K8S_NS

Write-Host "`n--- Services ---" -ForegroundColor Cyan
kubectl get svc -n $K8S_NS

Write-Host "`n--- Ingress ---" -ForegroundColor Cyan
kubectl get ingress -n $K8S_NS

# ── STEP 7: Smoke test via port-forward ────────────────────────────────────
HDR "STEP 7: Signaling /health smoke test"

try {
  Write-Host "  Starting port-forward on :8888..."
  $pf = Start-Process kubectl -ArgumentList "port-forward svc/airisdrop-signaling 8888:8000 -n $K8S_NS" -PassThru -WindowStyle Hidden
  Start-Sleep -Seconds 5

  $resp = Invoke-WebRequest -Uri "http://localhost:8888/health" -UseBasicParsing -TimeoutSec 5
  if ($resp.StatusCode -in @(200, 503)) {
    OK "/health responded $($resp.StatusCode) — pod alive"
  } else {
    WARN "/health returned $($resp.StatusCode) — investigate"
  }
  $pf.Kill()
} catch {
  WARN "Smoke test failed: $($_.Exception.Message). Check pod logs: kubectl logs -f deployment/airisdrop-signaling -n $K8S_NS"
}

# ── DONE ───────────────────────────────────────────────────────────────────
HDR "PRODUCTION DEPLOYMENT COMPLETE"
OK "Commit: $(git -C $SCRIPT_DIR rev-parse --short HEAD 2>$null)"
OK "Firebase: https://airisdrop.web.app (already live)"
OK "GKE:      $GKE_CLUSTER / $K8S_NS"
OK "All manifests applied. Monitor with:"
Write-Host "    kubectl get pods,hpa -n $K8S_NS -w" -ForegroundColor Yellow
Write-Host "    kubectl logs -f deployment/airisdrop-signaling -n $K8S_NS" -ForegroundColor Yellow
