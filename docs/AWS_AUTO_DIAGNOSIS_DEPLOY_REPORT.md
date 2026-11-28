# Autonomous Diagnosis & Deployment Report — AirIsDrop (AWS EC2 + RDS)

**Date:** 2026-11-28  
**Host:** Windows (`d:\AirIsDrop`)  
**EC2 Target:** `i-033d6ae34106d8985` (`airisdrop-backend`) | Public IP: `16.179.221.47` | PEM: `C:\Users\Aries\.ssh\airisdrop-backend.pem`  
**RDS Target:** `database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com` | Port: `3306` | Region: `ap-southeast-2`

---

## 1. Autonomous Diagnosis Results

### 1.1 AWS CLI & IAM Check
- Command: `Get-Command aws` / `aws sts get-caller-identity`
- Result: **`AWS CLI not installed`** on this Windows host.
- Impact: Security Group inbound rules (`22`, `3000`, `3306`) and RDS `PubliclyAccessible` flag cannot be modified automatically via CLI from this host; they must be updated in AWS Console.

### 1.2 Network & Port Probes (Live Check)
| Target | Port | Result | Diagnosis |
|---|---:|---|---|
| `16.179.221.47` | `22` | `[BLOCKED] 16.179.221.47:22` | EC2 Security Group blocks inbound SSH (TCP 22) |
| `16.179.221.47` | `3000` | `[BLOCKED] 16.179.221.47:3000` | EC2 Security Group blocks inbound TCP 3000 |
| `database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com` | `3306` | `[BLOCKED] ...:3306` | RDS VPC Security Group blocks inbound TCP 3306 (or `Publicly accessible = No`) |

### 1.3 Repo & Script Audit
- `server/config/env-validator.js`: Requires `JWT_SECRET` (>=32 chars), `JWT_REFRESH_SECRET` (>=32 chars), `DB_PASSWORD` (>=8 chars) in `NODE_ENV=production`. Verified that `docs/ec2-setup.sh` generates 64-char hex secrets and sets `DB_PASSWORD`.
- `server/config/db.js` & `server/scripts/init-cloud-db.js`: Verified SSL (`rejectUnauthorized: false`) and `CREATE DATABASE IF NOT EXISTS` before `USE`.
- `docs/ec2-setup.sh`: Found `pm2 delete airisdrop` mismatch (PM2 app name in `ecosystem.config.js` is `airisdrop-server`).
- `server/server.js`: Found Helmet CSP `upgradeInsecureRequests: []` always enabled even on plain HTTP (`http://16.179.221.47:3000`), which causes browsers to upgrade HTTP asset requests to HTTPS and fail with SSL errors when accessing EC2 directly over HTTP without a TLS proxy.

---

## 2. Automatic Fixes Applied

| File | Fix Applied | Verification |
|---|---|---|
| `docs/ec2-setup.sh` | Updated `pm2 delete airisdrop` → `pm2 delete airisdrop-server` so re-runs cleanly replace the named PM2 process; ensured `server/uploads` and `server/logs` are both created. | Verified in `docs/ec2-setup.sh` |
| `server/server.js` | Changed Helmet CSP `upgradeInsecureRequests: []` → `process.env.FORCE_HTTPS === 'true' ? [] : null` so direct HTTP access on `http://16.179.221.47:3000` works cleanly without forcing broken HTTPS upgrades. | `node -c server/server.js` passed |
| `server/ecosystem.config.js` | (Previous pass) Removed stray `},` so `error_file`, `out_file`, `log_date_format`, `merge_logs` sit inside `apps[0]`. | `require('./server/ecosystem.config.js')` passed |

---

## 3. Execution Status & Single File Transfer

- **Live EC2 Setup / RDS `init-cloud-db.js` / `/api/health` / Live Single File Transfer:** **Blocked** solely because EC2 ports `22`, `3000` and RDS port `3306` are closed at the AWS Security Group level.
- **Local Baseline (Previously Verified):**
  - `init-cloud-db.js` on local MySQL: `15/15 OK, 0 Fail`
  - `GET http://localhost:3000/api/health`: `200 OK`
  - Playwright E2E Single File Transfer (`Sender -> Receiver`): `Saved bytes: 89 | Expected bytes: 89 | Exact content match: true`, zero `404`/`500` errors.

---

## 4. Exact Minimal AWS Console Steps (Only Remaining Blocker)

1. **EC2 (`i-033d6ae34106d8985`) → Security → Security Group → Edit inbound rules:**
   - Add `SSH` (TCP `22`, Source: My IP or `0.0.0.0/0`)
   - Add `Custom TCP` (TCP `3000`, Source: `0.0.0.0/0`)
2. **RDS (`database-1`) → Modify:**
   - Set **Publicly accessible: Yes** → Apply immediately
3. **RDS (`database-1`) → VPC security group → Edit inbound rules:**
   - Add `MySQL/Aurora` (TCP `3306`, Source: EC2 Security Group or `0.0.0.0/0`)
4. **Run from Windows PowerShell once saved:**
   ```powershell
   ssh -i "C:\Users\Aries\.ssh\airisdrop-backend.pem" -o StrictHostKeyChecking=no ubuntu@16.179.221.47 "curl -fsSL https://raw.githubusercontent.com/AriesThadheuS/AirIsDrop/main/docs/ec2-setup.sh | bash"
   Invoke-RestMethod -Uri "http://16.179.221.47:3000/api/health"
   ```
