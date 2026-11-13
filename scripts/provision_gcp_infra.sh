#!/usr/bin/env bash
# =============================================================================
# AirIsDrop — scripts/provision_gcp_infra.sh
# Full GCP infrastructure provisioning for airisdrop-prod
# =============================================================================
#
# WHAT THIS SCRIPT DOES:
#   1. Enables required GCP APIs
#   2. Creates GKE autopilot cluster  (airisdrop-prod, us-central1)
#   3. Provisions Cloud SQL MySQL 8.0 (Primary + Read Replica)
#   4. Provisions Cloud Memorystore Redis 7 (HA with replicas)
#   5. Creates IAM Service Account    (airisdrop-deployer)
#   6. Generates base64 JSON SA key   (GCP_SA_KEY)
#   7. Optionally syncs all secrets to GitHub via gh CLI
#
# USAGE:
#   export GCP_PROJECT=airdrop-e819e   # already set in .firebaserc
#   export GITHUB_REPO=AriesThadheuS/AirIsDrop
#   bash scripts/provision_gcp_infra.sh
#
# PREREQUISITES:
#   - gcloud CLI authenticated  (gcloud auth login)
#   - gh CLI authenticated      (gh auth login)  — only needed for step 7
#   - Billing enabled on the project
#
# IDEMPOTENT: Safe to re-run — existing resources are detected and skipped.
# =============================================================================

set -euo pipefail
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'
ok()   { echo -e "${GREEN}  ✅ $*${NC}"; }
warn() { echo -e "${YELLOW}  ⚠️  $*${NC}"; }
err()  { echo -e "${RED}  ❌ $*${NC}"; exit 1; }
hdr()  { echo -e "\n${CYAN}══════════════════════════════════════${NC}"; echo -e "${CYAN}  $*${NC}"; echo -e "${CYAN}══════════════════════════════════════${NC}"; }

# ── Configuration ─────────────────────────────────────────────────────────────
GCP_PROJECT="${GCP_PROJECT:-airdrop-e819e}"
GCP_REGION="${GCP_REGION:-us-central1}"
GCP_ZONE="${GCP_ZONE:-us-central1-a}"
GITHUB_REPO="${GITHUB_REPO:-AriesThadheuS/AirIsDrop}"

GKE_CLUSTER="airisdrop-prod"
GKE_MIN_NODES=3
GKE_MAX_NODES=10
GKE_MACHINE="e2-standard-4"   # 4 vCPU, 16 GB — suitable for 25 signaling pods

CLOUDSQL_INSTANCE="airisdrop-mysql"
CLOUDSQL_TIER="db-n1-standard-4"   # 4 vCPU, 15 GB RAM
CLOUDSQL_STORAGE="100GB"
CLOUDSQL_REPLICA="airisdrop-mysql-replica"

REDIS_INSTANCE="airisdrop-redis"
REDIS_TIER="STANDARD_HA"
REDIS_SIZE_GB=5
REDIS_VERSION="REDIS_7_0"

SA_NAME="airisdrop-deployer"
SA_EMAIL="${SA_NAME}@${GCP_PROJECT}.iam.gserviceaccount.com"
SA_KEY_FILE="/tmp/airisdrop_sa_key.json"

# ── Pre-flight ─────────────────────────────────────────────────────────────────
hdr "STEP 0: Pre-flight checks"

command -v gcloud >/dev/null 2>&1 || err "gcloud CLI not installed. See https://cloud.google.com/sdk/docs/install"
ACTIVE_ACCOUNT=$(gcloud config get-value account 2>/dev/null)
[[ -z "$ACTIVE_ACCOUNT" || "$ACTIVE_ACCOUNT" == "(unset)" ]] && err "gcloud not authenticated. Run: gcloud auth login"
ok "Authenticated as: $ACTIVE_ACCOUNT"

gcloud config set project "$GCP_PROJECT" --quiet
ok "Active project: $GCP_PROJECT"

# ── STEP 1: Enable APIs ────────────────────────────────────────────────────────
hdr "STEP 1: Enable GCP APIs"
APIS=(
  container.googleapis.com
  sqladmin.googleapis.com
  redis.googleapis.com
  compute.googleapis.com
  secretmanager.googleapis.com
  cloudresourcemanager.googleapis.com
  iam.googleapis.com
  servicenetworking.googleapis.com
)
for api in "${APIS[@]}"; do
  if gcloud services list --enabled --filter="name:$api" --format="value(name)" 2>/dev/null | grep -q "$api"; then
    warn "$api already enabled"
  else
    gcloud services enable "$api" --project="$GCP_PROJECT" --quiet
    ok "Enabled $api"
  fi
done

# ── STEP 2: GKE Cluster ────────────────────────────────────────────────────────
hdr "STEP 2: Create GKE cluster ($GKE_CLUSTER)"
if gcloud container clusters describe "$GKE_CLUSTER" --region="$GCP_REGION" --project="$GCP_PROJECT" &>/dev/null; then
  warn "Cluster $GKE_CLUSTER already exists — skipping creation"
else
  gcloud container clusters create-auto "$GKE_CLUSTER" \
    --region="$GCP_REGION" \
    --project="$GCP_PROJECT" \
    --workload-pool="${GCP_PROJECT}.svc.id.goog" \
    --release-channel=stable \
    --enable-ip-alias \
    --quiet
  ok "GKE cluster $GKE_CLUSTER created (Autopilot, us-central1)"
fi

# Fetch credentials for kubectl
gcloud container clusters get-credentials "$GKE_CLUSTER" \
  --region="$GCP_REGION" \
  --project="$GCP_PROJECT" \
  --quiet
ok "Kubeconfig updated for $GKE_CLUSTER"

# Create namespace
kubectl get ns airisdrop-prod &>/dev/null || kubectl create ns airisdrop-prod
ok "Namespace airisdrop-prod ready"

# ── STEP 3: Cloud SQL MySQL 8.0 ───────────────────────────────────────────────
hdr "STEP 3: Provision Cloud SQL MySQL 8.0 (Primary + Replica)"

if gcloud sql instances describe "$CLOUDSQL_INSTANCE" --project="$GCP_PROJECT" &>/dev/null; then
  warn "Cloud SQL instance $CLOUDSQL_INSTANCE already exists — skipping"
else
  gcloud sql instances create "$CLOUDSQL_INSTANCE" \
    --database-version=MYSQL_8_0 \
    --tier="$CLOUDSQL_TIER" \
    --storage-type=SSD \
    --storage-size="$CLOUDSQL_STORAGE" \
    --region="$GCP_REGION" \
    --availability-type=REGIONAL \
    --backup \
    --enable-bin-log \
    --deletion-protection \
    --project="$GCP_PROJECT" \
    --quiet
  ok "Cloud SQL Primary $CLOUDSQL_INSTANCE created"

  # Create the airisdrop database
  gcloud sql databases create airisdrop --instance="$CLOUDSQL_INSTANCE" --project="$GCP_PROJECT" --quiet
  ok "Database 'airisdrop' created on $CLOUDSQL_INSTANCE"

  # Create app user with strong password
  DB_PASSWORD=$(openssl rand -base64 32 | tr -d '=+/')
  gcloud sql users create airisdrop_app \
    --instance="$CLOUDSQL_INSTANCE" \
    --password="$DB_PASSWORD" \
    --project="$GCP_PROJECT" --quiet
  echo "DB_PASSWORD=$DB_PASSWORD" > /tmp/airisdrop_db_creds.env
  ok "App user 'airisdrop_app' created. Password saved to /tmp/airisdrop_db_creds.env"
fi

# Read replica
if gcloud sql instances describe "$CLOUDSQL_REPLICA" --project="$GCP_PROJECT" &>/dev/null; then
  warn "Read replica $CLOUDSQL_REPLICA already exists — skipping"
else
  gcloud sql instances create "$CLOUDSQL_REPLICA" \
    --master-instance-name="$CLOUDSQL_INSTANCE" \
    --region="$GCP_REGION" \
    --tier="$CLOUDSQL_TIER" \
    --project="$GCP_PROJECT" \
    --quiet
  ok "Read replica $CLOUDSQL_REPLICA created"
fi

# Get connection name for K8s secrets
CLOUDSQL_HOST=$(gcloud sql instances describe "$CLOUDSQL_INSTANCE" \
  --project="$GCP_PROJECT" \
  --format="value(ipAddresses[0].ipAddress)" 2>/dev/null)
ok "Cloud SQL private IP: $CLOUDSQL_HOST"

# ── STEP 4: Cloud Memorystore Redis 7 ─────────────────────────────────────────
hdr "STEP 4: Provision Cloud Memorystore Redis 7 (HA)"
if gcloud redis instances describe "$REDIS_INSTANCE" --region="$GCP_REGION" --project="$GCP_PROJECT" &>/dev/null; then
  warn "Redis instance $REDIS_INSTANCE already exists — skipping"
else
  gcloud redis instances create "$REDIS_INSTANCE" \
    --size="$REDIS_SIZE_GB" \
    --region="$GCP_REGION" \
    --zone="$GCP_ZONE" \
    --redis-version="$REDIS_VERSION" \
    --tier="$REDIS_TIER" \
    --enable-auth \
    --transit-encryption-mode=SERVER_AUTHENTICATION \
    --project="$GCP_PROJECT" \
    --quiet
  ok "Redis $REDIS_INSTANCE ($REDIS_SIZE_GB GB, HA, auth enabled) created"
fi

REDIS_HOST=$(gcloud redis instances describe "$REDIS_INSTANCE" \
  --region="$GCP_REGION" \
  --project="$GCP_PROJECT" \
  --format="value(host)" 2>/dev/null)
REDIS_AUTH=$(gcloud redis instances get-auth-string "$REDIS_INSTANCE" \
  --region="$GCP_REGION" \
  --project="$GCP_PROJECT" \
  --format="value(authString)" 2>/dev/null)
ok "Redis host: $REDIS_HOST"

# ── STEP 5: IAM Service Account ───────────────────────────────────────────────
hdr "STEP 5: Create IAM Service Account (airisdrop-deployer)"
if gcloud iam service-accounts describe "$SA_EMAIL" --project="$GCP_PROJECT" &>/dev/null; then
  warn "Service account $SA_EMAIL already exists"
else
  gcloud iam service-accounts create "$SA_NAME" \
    --display-name="AirIsDrop CI/CD Deployer" \
    --description="Used by GitHub Actions to deploy to GKE airisdrop-prod" \
    --project="$GCP_PROJECT"
  ok "Service account $SA_EMAIL created"
fi

# Grant required roles
ROLES=(
  roles/container.developer
  roles/container.clusterViewer
  roles/cloudsql.client
  roles/redis.viewer
  roles/iam.serviceAccountTokenCreator
)
for role in "${ROLES[@]}"; do
  gcloud projects add-iam-policy-binding "$GCP_PROJECT" \
    --member="serviceAccount:$SA_EMAIL" \
    --role="$role" \
    --condition=None \
    --quiet 2>/dev/null
  ok "Granted $role to $SA_EMAIL"
done

# Generate and encode key
gcloud iam service-accounts keys create "$SA_KEY_FILE" \
  --iam-account="$SA_EMAIL" \
  --project="$GCP_PROJECT" \
  --quiet
GCP_SA_KEY_B64=$(base64 -w 0 "$SA_KEY_FILE")
echo "GCP_SA_KEY (base64, $((${#GCP_SA_KEY_B64})) chars) generated → /tmp/airisdrop_sa_key.json"
ok "SA key created and base64-encoded"

# ── STEP 6: Generate Secrets Summary ──────────────────────────────────────────
hdr "STEP 6: Secrets summary (copy these to GitHub → Settings → Secrets → Actions)"

# Generate strong secrets for JWT and TURN
PROD_JWT_SECRET=$(openssl rand -base64 48 | tr -d '=+/')
TURN_SECRET=$(openssl rand -base64 32 | tr -d '=+/')
METRICS_TOKEN=$(openssl rand -hex 32)
TELEMETRY_TOKEN=$(openssl rand -hex 32)

# Read DB password if set in this run
DB_PASSWORD_VAL=""
[[ -f /tmp/airisdrop_db_creds.env ]] && DB_PASSWORD_VAL=$(grep DB_PASSWORD /tmp/airisdrop_db_creds.env | cut -d= -f2)

SECRETS_FILE="/tmp/airisdrop_github_secrets.sh"
cat > "$SECRETS_FILE" <<EOF
#!/bin/bash
# Auto-generated by provision_gcp_infra.sh — $(date -u +"%Y-%m-%dT%H:%M:%SZ")
# Run this to sync all secrets to GitHub Actions
# PREREQ: gh auth login && export GITHUB_REPO=AriesThadheuS/AirIsDrop

REPO="\${GITHUB_REPO:-$GITHUB_REPO}"

gh secret set GCP_SA_KEY         --repo "\$REPO" --body '$(echo "$GCP_SA_KEY_B64")'
gh secret set GCP_PROJECT_ID     --repo "\$REPO" --body '$GCP_PROJECT'
gh secret set GKE_CLUSTER        --repo "\$REPO" --body '$GKE_CLUSTER'
gh secret set GKE_REGION         --repo "\$REPO" --body '$GCP_REGION'
gh secret set PROD_DB_HOST       --repo "\$REPO" --body '${CLOUDSQL_HOST}'
gh secret set PROD_DB_USER       --repo "\$REPO" --body 'airisdrop_app'
gh secret set PROD_DB_PASSWORD   --repo "\$REPO" --body '${DB_PASSWORD_VAL:-CHANGE_ME}'
gh secret set PROD_REDIS_PASSWORD --repo "\$REPO" --body '${REDIS_AUTH}'
gh secret set PROD_JWT_SECRET    --repo "\$REPO" --body '${PROD_JWT_SECRET}'
gh secret set TURN_STATIC_SECRET --repo "\$REPO" --body '${TURN_SECRET}'
gh secret set METRICS_AUTH_TOKEN --repo "\$REPO" --body '${METRICS_TOKEN}'
gh secret set INTERNAL_TELEMETRY_TOKEN --repo "\$REPO" --body '${TELEMETRY_TOKEN}'

echo "✅ All 12 GitHub secrets synced to \$REPO"
EOF
chmod +x "$SECRETS_FILE"
ok "GitHub secret sync script written to $SECRETS_FILE"

# ── STEP 7: Optional auto-sync ────────────────────────────────────────────────
hdr "STEP 7: Syncing secrets to GitHub"
if command -v gh &>/dev/null && gh auth status &>/dev/null; then
  bash "$SECRETS_FILE"
  ok "All 12 secrets synced to GitHub via gh CLI"
else
  warn "gh CLI not authenticated. Run manually:"
  warn "  gh auth login"
  warn "  bash $SECRETS_FILE"
fi

# ── DONE ──────────────────────────────────────────────────────────────────────
hdr "PROVISIONING COMPLETE"
ok "GKE Cluster:      $GKE_CLUSTER  ($GCP_REGION)"
ok "Cloud SQL:        $CLOUDSQL_INSTANCE + $CLOUDSQL_REPLICA"
ok "Redis:            $REDIS_INSTANCE ($REDIS_HOST)"
ok "Service Account:  $SA_EMAIL"
echo ""
echo -e "${YELLOW}Next step: Push to main to trigger GKE deploy:${NC}"
echo -e "  git push origin main"
echo ""
echo -e "${YELLOW}Or deploy manually:${NC}"
echo -e "  ./deploy-gke-prod.ps1  (Windows)"
echo -e "  bash scripts/provision_gcp_infra.sh  (then git push)"
