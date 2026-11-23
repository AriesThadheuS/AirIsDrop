# AirIsDrop Cloud Deployment Guide

## Stack
- Frontend: Firebase Hosting (airisdrop.web.app)
- API Backend: Google Cloud Run (airisdrop-api service)
- Database: Cloud SQL (MySQL 8)

## Step 1 - Deploy Backend to Cloud Run

`ash
# Build container
gcloud builds submit ./server --tag gcr.io/airdrop-e819e/airisdrop-api:latest

# Deploy
gcloud run deploy airisdrop-api \
  --image gcr.io/airdrop-e819e/airisdrop-api:latest \
  --platform managed --region us-central1 \
  --allow-unauthenticated --port 8080 \
  --min-instances 0 --max-instances 10 --memory 512Mi \
  --set-env-vars PORT=8080,NODE_ENV=production,CORS_ORIGIN=https://airisdrop.web.app \
  --set-secrets DB_HOST=db-host:latest,DB_USER=db-user:latest,DB_PASSWORD=db-pass:latest,DB_NAME=db-name:latest,JWT_SECRET=airisdrop-jwt-secret:latest,JWT_REFRESH_SECRET=airisdrop-jwt-refresh-secret:latest,RAZORPAY_LIVE_KEY_SECRET=airisdrop-razorpay-secret:latest,STRIPE_SECRET_KEY=airisdrop-stripe-key:latest,PAYMENT_WEBHOOK_SECRET=airisdrop-webhook-secret:latest
`

## Step 2 - Deploy Frontend to Firebase Hosting

`ash
firebase deploy --only hosting --project airdrop-e819e
`

firebase.json routes /api/** and /ws/** to the airisdrop-api Cloud Run service.

## Step 3 - Apply Database Schema

`ash
# Apply canonical schema to Cloud SQL
cloud_sql_proxy -instances=airdrop-e819e:us-central1:airisdrop-db=tcp:3306 &
mysql -h 127.0.0.1 -u airisdrop_app -p airisdrop < sql/setup_canonical.sql
`

## Required Production Environment Variables

| Variable | Purpose |
|----------|---------|
| PORT | Express listen port (Cloud Run sets automatically, default 8080) |
| NODE_ENV | production |
| DB_HOST | Cloud SQL private IP |
| DB_USER | Database user |
| DB_PASSWORD | Database password |
| DB_NAME | airisdrop |
| JWT_SECRET | JWT signing secret (min 32 chars) |
| JWT_REFRESH_SECRET | Refresh token secret |
| RAZORPAY_LIVE_KEY | Razorpay API key (rzp_live_...) |
| RAZORPAY_LIVE_KEY_SECRET | Razorpay HMAC secret |
| STRIPE_LIVE_KEY | Stripe secret key (sk_live_...) |
| STRIPE_SECRET_KEY | Same as STRIPE_LIVE_KEY |
| STRIPE_LIVE_KEY_SECRET | Stripe webhook secret (whsec_...) |
| PAYMENT_WEBHOOK_SECRET | Generic webhook HMAC secret |
| CORS_ORIGIN | https://airisdrop.web.app |

## Step 4 - Verify

`ash
# Health check through Firebase Hosting proxy
curl https://airisdrop.web.app/api/health

# Security audit test against production
node server/security-audit-test.js
`

## CI/CD (GitHub Actions)

Required GitHub Secrets:
- GCP_SA_KEY: Service account JSON for Cloud Run + GCR
- FIREBASE_TOKEN: firebase login:ci token
- MYSQL_ROOT_PASSWORD / MYSQL_PASSWORD: test DB credentials

*Guide: AirIsDrop v10, November 2026*

## GCP Secret Manager — All Required Secrets

Run these once to provision all secrets before the first Cloud Run deploy:

```bash
# JWT signing secrets (generated during security hardening — 8aff0b4d)
echo -n "99878149e570c43a92036eaa17671b83dffa666cf64fd9966774dc77cd913c50" | \
  gcloud secrets create airisdrop-jwt-secret --data-file=- --project=airdrop-e819e

echo -n "f4a9c2e8b1d7063a5c8e2f94b0d17a63e8c4f1a2b9d0e5c7a3f6b8d2e1c4a9f0" | \
  gcloud secrets create airisdrop-jwt-refresh-secret --data-file=- --project=airdrop-e819e

# Database credentials (replace with your Cloud SQL values)
echo -n "CLOUD_SQL_HOST_IP" | \
  gcloud secrets create airisdrop-db-host --data-file=- --project=airdrop-e819e

echo -n "airisdrop_app" | \
  gcloud secrets create airisdrop-db-user --data-file=- --project=airdrop-e819e

echo -n "YOUR_STRONG_DB_PASSWORD" | \
  gcloud secrets create airisdrop-db-password --data-file=- --project=airdrop-e819e

echo -n "airisdrop_db" | \
  gcloud secrets create airisdrop-db-name --data-file=- --project=airdrop-e819e

# Payment webhook secrets (replace with live values from dashboards)
echo -n "YOUR_RAZORPAY_LIVE_KEY_SECRET" | \
  gcloud secrets create airisdrop-razorpay-secret --data-file=- --project=airdrop-e819e

echo -n "sk_live_..." | \
  gcloud secrets create airisdrop-stripe-key --data-file=- --project=airdrop-e819e

echo -n "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2" | \
  gcloud secrets create airisdrop-webhook-secret --data-file=- --project=airdrop-e819e
```

> **To update an existing secret** (e.g. rotate `JWT_REFRESH_SECRET`):
> ```bash
> echo -n "NEW_SECRET_VALUE" | \
>   gcloud secrets versions add airisdrop-jwt-refresh-secret \
>     --data-file=- --project=airdrop-e819e
> ```

## Required Environment Variables Table

| Secret Manager Name | Env Var | Purpose | Min Length |
|---------------------|---------|---------|------------|
| `airisdrop-jwt-secret` | `JWT_SECRET` | Access token signing | 32 chars |
| `airisdrop-jwt-refresh-secret` | `JWT_REFRESH_SECRET` | Refresh token signing | 32 chars |
| `airisdrop-db-host` | `DB_HOST` | Cloud SQL private IP | — |
| `airisdrop-db-user` | `DB_USER` | MySQL username | — |
| `airisdrop-db-password` | `DB_PASSWORD` | MySQL password | 8 chars |
| `airisdrop-db-name` | `DB_NAME` | Database name | — |
| `airisdrop-razorpay-secret` | `RAZORPAY_LIVE_KEY_SECRET` | Razorpay HMAC | — |
| `airisdrop-stripe-key` | `STRIPE_SECRET_KEY` | Stripe API key | — |
| `airisdrop-webhook-secret` | `PAYMENT_WEBHOOK_SECRET` | Webhook HMAC | 32 chars |

> The `server/config/env-validator.js` will crash the server at boot
> (`process.exit(1)`) in production if `JWT_SECRET`, `JWT_REFRESH_SECRET`,
> or `DB_PASSWORD` are missing, shorter than the minimum, or contain
> placeholder substrings like `change-in-production`.
