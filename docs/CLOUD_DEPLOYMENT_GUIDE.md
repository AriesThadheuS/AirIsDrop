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
  --set-secrets DB_HOST=db-host:latest,DB_USER=db-user:latest,DB_PASSWORD=db-pass:latest,DB_NAME=db-name:latest,JWT_SECRET=jwt-secret:latest,RAZORPAY_LIVE_KEY_SECRET=razorpay-secret:latest,STRIPE_SECRET_KEY=stripe-key:latest,PAYMENT_WEBHOOK_SECRET=webhook-secret:latest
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
