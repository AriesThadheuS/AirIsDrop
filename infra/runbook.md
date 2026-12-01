# AirIsDrop — Infrastructure & Deployment Runbook

**Last updated:** December 2026  
**Architecture:** Firebase Hosting (frontend) → Render.com (Node.js API) → Aiven MySQL

---

## Table of Contents

1. [Prerequisites](#1-prerequisites)
2. [Secret Setup (One-Time)](#2-secret-setup-one-time)
3. [Terraform — Render Environment Setup](#3-terraform--render-environment-setup)
4. [Ansible — DB Init & Health Verification](#4-ansible--db-init--health-verification)
5. [GitHub Actions CI/CD — Automated Pipeline](#5-github-actions-cicd--automated-pipeline)
6. [Manual Firebase Deploy](#6-manual-firebase-deploy)
7. [Playwright E2E Verification](#7-playwright-e2e-verification)
8. [Verification Checklist](#8-verification-checklist)
9. [Troubleshooting](#9-troubleshooting)

---

## 1. Prerequisites

Install these tools locally (CI/CD environments auto-install them):

```bash
# Node.js 22+
node --version   # ≥ v22.0.0

# Terraform 1.6+
terraform --version   # ≥ 1.6.0

# Ansible 2.14+
pip3 install ansible
ansible --version   # ≥ 2.14

# Firebase CLI
npm install -g firebase-tools
firebase --version   # ≥ 13.0.0

# Playwright (for E2E tests)
npx playwright install chromium --with-deps
```

---

## 2. Secret Setup (One-Time)

### 2a. GitHub Secrets (required for CI/CD)

Go to: **GitHub → Settings → Secrets and variables → Actions → New repository secret**

| Secret Name | Description | How to Get |
|-------------|-------------|-----------|
| `FIREBASE_SERVICE_ACCOUNT` | Firebase service account JSON | Firebase Console → Project Settings → Service Accounts → Generate new private key |
| `DB_HOST` | Aiven MySQL hostname | Aiven Console → Your MySQL → Overview → Host |
| `DB_PORT` | Aiven MySQL port | Aiven Console → Your MySQL → Overview → Port |
| `DB_USER` | Aiven MySQL username | Aiven Console → Your MySQL → Overview → User |
| `DB_PASSWORD` | Aiven MySQL password | Aiven Console → Your MySQL → Overview → Password |
| `DB_NAME` | Database name | Usually `defaultdb` on Aiven |
| `TF_VAR_render_api_key` | Render API key | Render Dashboard → Account Settings → API Keys |
| `TF_VAR_render_owner_id` | Render owner ID | Render Dashboard URL contains the owner ID |
| `TF_VAR_jwt_secret` | JWT signing secret (64 hex chars) | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `TF_VAR_jwt_refresh_secret` | JWT refresh secret | Same as above, generate separately |
| `TF_VAR_firebase_service_account_base64` | Base64 service account | `base64 -i path/to/serviceAccount.json` |

> **NEVER** paste secret values directly in chat, code comments, or workflow YAML values.

### 2b. Local Development Setup

```bash
# Copy the example files
cp infra/terraform/terraform.tfvars.example infra/terraform/terraform.tfvars
cp infra/ansible/inventory.ini.example infra/ansible/inventory.ini

# Edit terraform.tfvars — fill in real values
# NEVER commit terraform.tfvars

# Set environment variables for Ansible
export DB_HOST="mysql-xxx.aivencloud.com"
export DB_PORT="12345"
export DB_USER="avnadmin"
export DB_PASSWORD="$(read -s -p 'DB Password: ' p && echo $p)"
export DB_NAME="defaultdb"
```

---

## 3. Terraform — Render Environment Setup

Terraform manages Render service configuration and injects all environment variables.

### 3a. Initialize

```bash
cd infra/terraform

# Option A: Local state (simple, no S3 needed)
# Edit providers.tf — replace `backend "s3"` block with `backend "local" {}`

# Option B: S3 remote state (recommended for teams)
terraform init \
  -backend-config="bucket=YOUR_S3_BUCKET" \
  -backend-config="key=airisdrop/prod/terraform.tfstate" \
  -backend-config="region=us-east-1" \
  -backend-config="access_key=$AWS_ACCESS_KEY_ID" \
  -backend-config="secret_key=$AWS_SECRET_ACCESS_KEY"
```

### 3b. Validate (no credentials needed)

```bash
cd infra/terraform
terraform validate
# Expected: Success! The configuration is valid.
```

### 3c. Plan (inspect changes without applying)

```bash
cd infra/terraform
terraform plan -var-file=terraform.tfvars
# Review output — ensure no unintended resource destruction
# Sensitive values are masked in plan output
```

### 3d. Apply (push env vars to Render)

```bash
cd infra/terraform
terraform apply -var-file=terraform.tfvars
# Type 'yes' to confirm
# This sets all DB credentials, JWT secrets, and Firebase config in Render
# Render will auto-redeploy the service after env vars change
```

### 3e. Verify outputs

```bash
cd infra/terraform
terraform output render_service_url
terraform output render_health_url
# Sensitive outputs (deploy_hook) require: terraform output -json
```

---

## 4. Ansible — DB Init & Health Verification

### 4a. Syntax check (no credentials needed, no-op)

```bash
cd d:/AirIsDrop   # or your repo root

ansible-playbook infra/ansible/site.yml --syntax-check
# Expected: playbook: infra/ansible/site.yml
```

### 4b. Dry run (checks but makes no changes)

```bash
ansible-playbook infra/ansible/site.yml \
  -i "localhost," \
  -e "db_host=$DB_HOST" \
  -e "db_port=$DB_PORT" \
  -e "db_user=$DB_USER" \
  -e "db_password=$DB_PASSWORD" \
  -e "db_name=$DB_NAME" \
  --check --diff
# --check skips actual DB connections but validates playbook logic
```

### 4c. Full run — env validate + DB init + health check

```bash
# FIRST TIME: initialize DB schema (creates all 11 tables)
ansible-playbook infra/ansible/site.yml \
  -i "localhost," \
  -e "render_base_url=https://airisdrop-1.onrender.com" \
  -e "db_host=$DB_HOST" \
  -e "db_port=$DB_PORT" \
  -e "db_user=$DB_USER" \
  -e "db_password=$DB_PASSWORD" \
  -e "db_name=$DB_NAME" \
  -v
```

### 4d. Health check only (skip DB init)

```bash
# Subsequent runs: skip DB init (already initialized)
ansible-playbook infra/ansible/site.yml \
  -i "localhost," \
  -e "render_base_url=https://airisdrop-1.onrender.com" \
  -e "db_host=$DB_HOST" \
  -e "db_port=$DB_PORT" \
  -e "db_user=$DB_USER" \
  -e "db_password=$DB_PASSWORD" \
  -e "db_name=$DB_NAME" \
  --tags health \
  -v
```

---

## 5. GitHub Actions CI/CD — Automated Pipeline

### Automatic (every push to `main`)

The pipeline runs automatically on every push to `main`:
1. Lint & syntax checks
2. Firebase Hosting deploy
3. Render health check verification
4. Ansible smoke test (if DB secrets are set in GitHub Secrets)

```bash
# Trigger by pushing to main
git push origin main

# Monitor at:
# https://github.com/AriesThadheus/AirIsDrop/actions/workflows/deploy-production.yml
```

### Manual Dispatch (with options)

```bash
# Using GitHub CLI
gh workflow run deploy-production.yml \
  --field skip_terraform=true \
  --field skip_db_init=false \
  --field run_playwright=true

# Or via GitHub UI:
# Actions → AirIsDrop — Production Deploy + Verify → Run workflow
```

---

## 6. Manual Firebase Deploy

```bash
# Authenticate (one-time)
firebase login

# Deploy hosting only
firebase deploy --only hosting --project airdrop-e819e

# Verify live
curl -s -o /dev/null -w "%{http_code}" https://airisdrop.web.app/landingpage.html
# Expected: 200
```

---

## 7. Playwright E2E Verification

```bash
# Install Playwright browsers (first time)
npx playwright install chromium --with-deps

# Run Step 1: Durability + Auth + Transfer
npx playwright test e2e/step1-durability-auth-transfer.spec.ts \
  --project=chromium \
  --reporter=line

# Run Auth & Buttons audit
npx playwright test e2e/e2e-auth-buttons-audit.spec.ts \
  --project=chromium \
  --reporter=line

# Run against live Firebase (default BASE_URL in playwright.config.ts)
BASE_URL=https://airisdrop.web.app \
  npx playwright test e2e/ --project=chromium --reporter=line

# Expected: all tests PASS (8/8 step1, 23/23 auth-buttons)
```

---

## 8. Verification Checklist

Run these in order after a fresh deploy:

```bash
# Step 1: Backend health
curl https://airisdrop-1.onrender.com/api/health
# Expected: {"status":"ok","db":"connected as avnadmin@..."}
# If db contains "error": run terraform apply to push DB credentials

# Step 2: Firebase Hosting
curl -s -o /dev/null -w "%{http_code}" https://airisdrop.web.app/landingpage.html
# Expected: 200

# Step 3: Security headers on Firebase Hosting
curl -sI https://airisdrop.web.app/landingpage.html | grep -E "X-Frame|X-Content-Type|CSP|Strict-Trans"
# Expected: all 4 headers present

# Step 4: Backend syntax
cd server && node --check server.js && echo "✅"

# Step 5: Terraform validate
cd infra/terraform && terraform validate

# Step 6: Ansible syntax
ansible-playbook infra/ansible/site.yml --syntax-check

# Step 7: Playwright (requires Firebase and Render to be live)
npx playwright test e2e/step1-durability-auth-transfer.spec.ts --project=chromium
npx playwright test e2e/e2e-auth-buttons-audit.spec.ts --project=chromium
```

---

## 9. Troubleshooting

### DB `ENOTFOUND` / `getaddrinfo` Error

**Symptom:** `/api/health` returns `{"db":"error: getaddrinfo ENOTFOUND xxx"}`

**Root cause:** `DB_HOST` is set to wrong hostname in Render environment variables.

**Fix:**
```bash
# 1. Verify the correct hostname from Aiven Console
# 2. Update terraform.tfvars with correct DB_HOST
# 3. Apply to push to Render
cd infra/terraform && terraform apply -var-file=terraform.tfvars
# 4. Trigger a Render redeploy (happens automatically after env var change)
# 5. Verify: curl https://airisdrop-1.onrender.com/api/health
```

### Firebase Admin SDK Not Initialized

**Symptom:** Server logs show "Running without Admin SDK. Token verification will fail in production."

**Root cause:** `FIREBASE_SERVICE_ACCOUNT_BASE64` not set in Render.

**Fix:**
```bash
# Generate base64-encoded service account
base64 -i path/to/serviceAccount.json > /tmp/fb_b64.txt
# Add to terraform.tfvars:
# firebase_service_account_base64 = "$(cat /tmp/fb_b64.txt)"
# Then: terraform apply -var-file=terraform.tfvars
rm /tmp/fb_b64.txt  # Clean up immediately
```

### Token Revocation Not Working (Redis Not Connected)

**Symptom:** Logout doesn't truly invalidate tokens; revoked tokens still accepted.

**Fix (with Aiven Redis):**
```bash
# Add Redis credentials to terraform.tfvars:
# redis_host = "redis-xxx.aivencloud.com"
# redis_port = "12345"
# terraform apply -var-file=terraform.tfvars
```

### Render Cold Start Delay (50s)

**Symptom:** First request after 15+ min inactivity takes 50s.

**Fix options:**
- **Free plan:** Accept the cold start. The `deploy-production.yml` workflow retries health check 10× with 15s delays.
- **Starter plan:** Upgrade from free to starter to disable sleep.
- **Keep-alive:** Add a cron job that pings `/api/health` every 10 minutes.

```bash
# Optional: add keep-alive cron to GitHub Actions
# .github/workflows/keep-alive.yml (every 10 minutes)
# - run: curl https://airisdrop-1.onrender.com/api/health
```

### `window.login is not a function` Red Alert

**Root cause:** This was fixed in commit `6f71d78d`.  
`firebase.json` `**/*.@(css|js)` header was `Content-Type: application/octet-stream` — fixed to `text/javascript; charset=utf-8`.

**Verify fix is deployed:**
```bash
curl -sI "https://airisdrop.web.app/js/auth.js" | grep Content-Type
# Expected: Content-Type: text/javascript; charset=utf-8
```

---

## Appendix: Secret Flow Diagram

```
┌─────────────────────────────────────────────────────────┐
│                    Secret Sources                        │
│                                                         │
│  GitHub Secrets ──────────────────────────────────────► │
│  (TF_VAR_*, DB_*, FIREBASE_SERVICE_ACCOUNT)             │
│                              │                           │
│  terraform.tfvars (local,    │                           │
│  gitignored) ────────────────┤                           │
│                              ▼                           │
│              ┌──────────────────────────┐               │
│              │   Terraform Apply        │               │
│              │   (render_env_var)       │               │
│              └──────────────┬───────────┘               │
│                             │                           │
│                             ▼                           │
│              ┌──────────────────────────┐               │
│              │   Render Environment     │               │
│              │   Variables (encrypted)  │               │
│              └──────────────┬───────────┘               │
│                             │                           │
│                             ▼                           │
│              ┌──────────────────────────┐               │
│              │  server.js: dotenv loads │               │
│              │  server/.env (local dev) │               │
│              │  or Render injects env   │               │
│              └──────────────┬───────────┘               │
│                             │                           │
│                      ┌──────┴───────┐                  │
│                      ▼              ▼                  │
│               db.js (MySQL)  firebaseAdmin.js          │
│               verifyToken.js rateLimiter.js            │
└─────────────────────────────────────────────────────────┘
```

---

*Runbook version: v1.0 | AirIsDrop Infrastructure*
