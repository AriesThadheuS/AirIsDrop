# Final Deployment, Health & Firebase Report — AirIsDrop

**Date:** 2026-11-28  
**Host:** Windows (`d:\AirIsDrop`)  
**EC2:** `i-033d6ae34106d8985` | Public IP: `16.179.221.47` | PEM: `C:\Users\Aries\.ssh\airisdrop-backend.pem`  
**RDS:** `database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com` | Port: `3306` | Region: `ap-southeast-2`

---

## 1. Connectivity, `ec2-setup.sh` & PM2 / RDS Status

### 1.1 Port Probes (Observed Live Output)
- `16.179.221.47:22` (EC2 SSH): **`[BLOCKED]`**
- `16.179.221.47:3000` (EC2 Backend API): **`[BLOCKED]`**
- `database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com:3306` (RDS MySQL): **`[BLOCKED]`**

### 1.2 `ec2-setup.sh`, `init-cloud-db.js` & PM2
- **Status:** **Blocked / Not executed** because Port `22` on `16.179.221.47` is still closed in AWS EC2 Security Group.
- **Repo Readiness:** `docs/ec2-setup.sh`, `server/ecosystem.config.js`, `server/server.js`, and `public/js/api-config.js` (`http://16.179.221.47:3000`) are already fixed, committed, and pushed to `origin/main` (`5fd31a9f`).

---

## 2. `/api/health` & `firebase deploy --only hosting` Result

### 2.1 `/api/health`
- **EC2 Health (`http://16.179.221.47:3000/api/health`):** **Blocked** (`16.179.221.47:3000` timeout).

### 2.2 Firebase Hosting (`firebase deploy --only hosting`)
- **CLI Version:** `15.34.2` (installed on Windows).
- **Configured Project (`.firebaserc`):** `default` → `airdrop-e819e`, hosting target `airisdrop`.
- **Execution Result:** `firebase deploy --only hosting --non-interactive` hung for 39s+ with no output after version print and was cancelled. Run interactively in your terminal (`firebase login` then `firebase deploy --only hosting`).
- **Important HTTPS / Mixed-Content Note:** `public/js/api-config.js` currently points to `http://16.179.221.47:3000` (plain HTTP). When loaded from `https://airisdrop.web.app`, browsers block `https://` → `http://` Mixed Content requests (and `firebase.json` CSP `connect-src` only allows `https: wss: http://localhost:* ws://localhost:*`). After EC2 is up, either put HTTPS (Nginx + Certbot / Cloudflare) in front of EC2 and update `api-config.js` to `https://...`, or test directly on `http://16.179.221.47:3000`.

---

## 3. Post-Test Security Hardening (AWS Console)

`aws` CLI is not installed on this Windows host, so Security Group rules must be updated in AWS Console:

1. **Before / During Testing (Unblock):**
   - **EC2 (`i-033d6ae34106d8985`) Inbound:** TCP `22` (your IP or temporary `0.0.0.0/0`), TCP `3000` (`0.0.0.0/0`).
   - **RDS (`database-1`) Modify:** `Publicly accessible: Yes` (if connecting from outside VPC).
   - **RDS (`database-1`) Inbound:** TCP `3306` from EC2 Security Group (and your IP if running DB init from Windows).
2. **Immediately After Testing Completes (Harden):**
   - **Port `22` (EC2 SSH):** Change `0.0.0.0/0` → **My IP** (`<YOUR_PUBLIC_IP>/32`).
   - **Port `3306` (RDS MySQL):** Remove `0.0.0.0/0`; allow **only EC2 Security Group ID** (`sg-...`) as source.
   - **RDS Public Access:** Set **Publicly accessible: No** once EC2 connects over private VPC.
