# Antigravity / Kiro AWS EC2 & RDS Run Report — AirIsDrop

**Date:** 2026-11-28  
**Workspace:** `d:\AirIsDrop` (Windows)  
**EC2:** `i-033d6ae34106d8985` | Public IP: `16.179.221.47` | PEM: `C:\Users\Aries\.ssh\airisdrop-backend.pem` | User: `ubuntu`  
**RDS:** `database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com` | Port: `3306` | Region: `ap-southeast-2`  
**Firebase Hosting:** Project `airdrop-e819e`, Target `airisdrop`

---

## 1. Workspace, AWS CLI & Connectivity Audit

- **AWS CLI (`ap-southeast-2`):** `AWS CLI: not installed` on this Windows host. Cannot query or modify EC2/RDS Security Groups or `PubliclyAccessible` via CLI.
- **TCP Connectivity Probes (Observed Live Output):**
  - `16.179.221.47:22` (EC2 SSH): **`[BLOCKED]`**
  - `16.179.221.47:3000` (EC2 Backend API): **`[BLOCKED]`**
  - `database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com:3306` (RDS MySQL): **`[BLOCKED]`**
- **Workspace Config Audit (`d:\AirIsDrop`):**
  - `docs/ec2-setup.sh`: Validated — uses `pm2 delete airisdrop-server`, creates `server/uploads` & `server/logs`, writes `server/.env` with RDS + generated JWT secrets, runs `node server/scripts/init-cloud-db.js`, starts PM2 (`ecosystem.config.js`), and curls `http://localhost:3000/api/health`.
  - `server/ecosystem.config.js`: Validated (`node -e "require('./server/ecosystem.config.js')"` passed).
  - `server/server.js`: Validated (`node -c server/server.js` passed; CSP `upgradeInsecureRequests` guarded by `FORCE_HTTPS === 'true'`).
  - `public/js/api-config.js`: Set to `window.__AIRISDROP_API_BASE = 'http://16.179.221.47:3000';` and wired into all 6 HTML pages.

---

## 2. Automated EC2 Setup, RDS Init & `/api/health`

- **SSH `ec2-setup.sh`:** **Not executed** because `16.179.221.47:22` is `[BLOCKED]` (`Connection timed out`).
- **RDS `init-cloud-db.js`:** **Not executed** against RDS because `3306` is `[BLOCKED]` (previously passed `15/15 OK` on local MySQL).
- **`http://16.179.221.47:3000/api/health`:** **Not reachable** (`16.179.221.47:3000` is `[BLOCKED]`).

---

## 3. Firebase Hosting, HTTPS Note & Security Hardening

- **HTTPS / Mixed Content Note:** `public/js/api-config.js` uses `http://16.179.221.47:3000` (plain HTTP). Loading `https://airisdrop.web.app` (HTTPS) against an `http://` IP will be blocked by browser Mixed Content policy and `firebase.json` CSP (`connect-src 'self' https: wss: http://localhost:* ws://localhost:*`). Put HTTPS (Nginx + Certbot / Cloudflare / ALB) in front of EC2 and update `api-config.js` to `https://...` before production Firebase Hosting traffic, or test directly on `http://16.179.221.47:3000`.
- **Exact AWS Console Steps Required (Only Blocker):**
  1. **EC2 (`i-033d6ae34106d8985`) → Running & IP Check:** Verify instance is Running and Public IPv4 is `16.179.221.47`. Verify subnet Route Table has `0.0.0.0/0 -> igw-...`.
  2. **EC2 Security Group → Inbound rules:** Add `SSH` (TCP `22`) and `Custom TCP` (TCP `3000`).
  3. **RDS (`database-1`) → Modify:** Set `Publicly accessible: Yes` (`Apply immediately`), and in **VPC Security Group → Inbound rules** add `MySQL/Aurora` (TCP `3306`).
- **Commands to Run Immediately After Unblocking:**
  ```powershell
  ssh -i "C:\Users\Aries\.ssh\airisdrop-backend.pem" -o StrictHostKeyChecking=no ubuntu@16.179.221.47 "curl -fsSL https://raw.githubusercontent.com/AriesThadheuS/AirIsDrop/main/docs/ec2-setup.sh | bash"
  Invoke-RestMethod -Uri "http://16.179.221.47:3000/api/health"
  ```
- **Post-Test Security Hardening:** After testing passes, remove `0.0.0.0/0` from Port `22` (restrict to your IP `/32`) and Port `3306` (restrict to the EC2 Security Group ID and set RDS `Publicly accessible: No`).
