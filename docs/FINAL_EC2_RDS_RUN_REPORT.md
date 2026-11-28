# Final EC2 & RDS Execution Summary — AirIsDrop

**Date:** 2026-11-28  
**Host:** Windows (`d:\AirIsDrop`)  
**EC2:** `i-033d6ae34106d8985` | Public IP: `16.179.221.47` | PEM: `C:\Users\Aries\.ssh\airisdrop-backend.pem`  
**RDS:** `database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com` | Port: `3306` | Region: `ap-southeast-2`

---

## 1. AWS CLI & Live Port Status

- **AWS CLI Check (`ap-southeast-2`):** `AWS CLI: not installed` on this Windows host. Cannot automate Security Group or RDS `PubliclyAccessible` updates via CLI.
- **Live TCP Connectivity Probes (4-second timeout):**
  - `16.179.221.47:22` (EC2 SSH): **`[BLOCKED]`**
  - `16.179.221.47:3000` (EC2 Backend API): **`[BLOCKED]`**
  - `database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com:3306` (RDS MySQL): **`[BLOCKED]`**

---

## 2. Automated Fixes & Repo Readiness (Already Committed & Pushed)

All repository, script, and configuration fixes are already pushed to `origin/main` (`01237a3d` and earlier commits):
- `server/ecosystem.config.js`: Fixed stray `},` so PM2 log paths sit inside `apps[0]` (`airisdrop-server`).
- `docs/ec2-setup.sh`: Fixed `pm2 delete airisdrop-server`, creates `server/uploads` and `server/logs`, writes `server/.env` with RDS + generated JWT secrets, runs `init-cloud-db.js`, starts PM2, and checks `http://localhost:3000/api/health`.
- `server/server.js`: Guarded CSP `upgradeInsecureRequests` with `process.env.FORCE_HTTPS === 'true'` so direct HTTP access on port `3000` works without TLS errors.
- `public/js/api-config.js`: Set `window.__AIRISDROP_API_BASE = 'http://16.179.221.47:3000';` and wired into all 6 HTML pages (`hand-registration.html`, `sender.html`, `receiver.html`, `dashboard.html`, `home.html`, `login.html`).

---

## 3. `/api/health`, Security Reminder & Next Action

- **`/api/health` (Live EC2):** **Not reachable** (`16.179.221.47:3000` is `[BLOCKED]`).
- **Required AWS Console Actions (Only Remaining Blocker):**
  1. **EC2 (`i-033d6ae34106d8985`) → Security Group → Inbound rules:**
     - Add `SSH` (TCP `22`) from your IP (or `0.0.0.0/0` temporarily)
     - Add `Custom TCP` (TCP `3000`) from `0.0.0.0/0`
  2. **RDS (`database-1`) → Modify:**
     - Set **Publicly accessible: Yes** → Apply immediately
  3. **RDS (`database-1`) → VPC Security Group → Inbound rules:**
     - Add `MySQL/Aurora` (TCP `3306`) from EC2 Security Group (and your IP if running DB init from Windows)
- **Run Immediately After Saving AWS Console Rules:**
  ```powershell
  ssh -i "C:\Users\Aries\.ssh\airisdrop-backend.pem" -o StrictHostKeyChecking=no ubuntu@16.179.221.47 "curl -fsSL https://raw.githubusercontent.com/AriesThadheuS/AirIsDrop/main/docs/ec2-setup.sh | bash"
  Invoke-RestMethod -Uri "http://16.179.221.47:3000/api/health"
  cd d:\AirIsDrop; firebase deploy --only hosting
  ```
- **Security Reminder:** After verifying setup and testing, restrict any `0.0.0.0/0` inbound rules on Port `22` (SSH) and Port `3306` (RDS) to only your IP / EC2 Security Group.
