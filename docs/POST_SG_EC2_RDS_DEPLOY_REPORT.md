# Post-SG EC2 + RDS Deployment & Verification Report — AirIsDrop

**Date:** 2026-11-28  
**Host:** Windows (`d:\AirIsDrop`), PowerShell  
**EC2:** `i-033d6ae34106d8985` (`airisdrop-backend`) | Public IP: `16.179.221.47` | PEM: `C:\Users\Aries\.ssh\airisdrop-backend.pem`  
**RDS:** `database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com` | Port: `3306` | Region: `ap-southeast-2`

---

## 1. Windows PowerShell & SSH / EC2 Command Results

### 1.1 Port Connectivity Checks
| Target | Port | Command / Probe | Real Result |
|---|---:|---|---|
| `16.179.221.47` | `22` | `Test-NetConnection` / 5s `TcpClient` probe | **BLOCKED / TIMEOUT** (`TcpTestSucceeded: False`) |
| `16.179.221.47` | `3000` | 5s `TcpClient` probe | **BLOCKED / TIMEOUT** |
| `database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com` | `3306` | `Test-NetConnection` / 5s `TcpClient` probe | **BLOCKED / TIMEOUT** (`TcpTestSucceeded: False`) |

### 1.2 SSH & `ec2-setup.sh` Execution Status
- **SSH Command Tested:**
  ```powershell
  ssh -i "C:\Users\Aries\.ssh\airisdrop-backend.pem" -o StrictHostKeyChecking=no -o ConnectTimeout=10 ubuntu@16.179.221.47 "echo SSH_OK"
  ```
- **Real Output:** `ssh: connect to host 16.179.221.47 port 22: Connection timed out`
- **PEM Key Status:** Copied to `C:\Users\Aries\.ssh\airisdrop-backend.pem` and permissions locked (`icacls /inheritance:r /grant:r "Aries:R"`) — ready to use.
- **Blocked Steps (Cannot execute until AWS Security Groups are opened):**
  - Remote Node.js 22 / Git / PM2 installation
  - Remote `git clone` & `server/.env` creation
  - Remote `node server/scripts/init-cloud-db.js`
  - Remote `pm2 start ecosystem.config.js --env production` & `pm2 save`

---

## 2. RDS `init-cloud-db.js` & `/api/health` Status

### 2.1 AWS RDS (`database-1`)
- **Live RDS Result:** Blocked at network level (`3306` timeout). `init-cloud-db.js` could not connect to RDS from Windows or via EC2 yet.
- **Pre-flight Code Verification:**
  - `server/scripts/init-cloud-db.js` connects without `database` first, creates `airisdrop` if missing, selects `USE airisdrop`, and executes `sql/setup_canonical.sql` (12 `CREATE TABLE IF NOT EXISTS` statements including `users`, `hand_biometrics`, `p2p_sessions`, `encrypted_sessions`).
  - `server/config/db.js` enables SSL (`rejectUnauthorized: false`) when `DB_SSL=true` or `NODE_ENV=production`.
- **Local MySQL Baseline (Previously Verified):** `node server/scripts/init-cloud-db.js` passed against local MySQL (`15/15 OK, 0 Fail`).

### 2.2 `/api/health` Endpoint
- **EC2 External Check (`http://16.179.221.47:3000/api/health`):** Blocked (`16.179.221.47:3000` timeout).
- **Local Dev Baseline (Previously Verified):** `GET http://localhost:3000/api/health` returned `200 OK` (`{"status":"ok","db":"connected as airisdrop_app@localhost"}`).

---

## 3. Code & Config Fixes Applied (This Pass)

| File | Bug Found & Fixed | Verification |
|---|---|---|
| `server/ecosystem.config.js` | Extra stray `},` at line 35 placed `error_file`, `out_file`, `log_date_format`, and `merge_logs` outside the app object (PM2 syntax error / ignored log config). Removed stray brace. | `node -e "const c = require('./server/ecosystem.config.js'); ..."` → `ecosystem valid, app: airisdrop-server error_file: logs/pm2-error.log` |
| `docs/ec2-setup.sh` | Step `[6/8]` only created `server/uploads`, not `server/logs` for PM2 log files. Updated to create both `server/uploads` and `server/logs`. | Inspected file |
| `public/js/api-config.js` | Already configured with `window.__AIRISDROP_API_BASE = 'http://16.179.221.47:3000';` and wired into `hand-registration.html`, `sender.html`, `receiver.html`, `dashboard.html`, `home.html`, `login.html`. | Inspected file |

---

## 4. Single File Transfer & Remaining Manual/Hardware Items

### 4.1 Single File Transfer Verification
- **Live EC2 + RDS Transfer:** **Not run** (blocked because EC2 ports `22`/`3000` and RDS port `3306` are not reachable yet).
- **Local Dev E2E Baseline (Previously Verified with Playwright fake-media):** Single file transfer from Sender to Receiver passed (`Saved bytes: 89 | Expected bytes: 89 | Exact content match: true`, zero `404`/`500` errors).

### 4.2 Remaining Manual / External Steps (Required in AWS Console & Local CLI)
1. **AWS EC2 Console (`i-033d6ae34106d8985` → Security Group → Inbound rules):**
   - Add `SSH` (TCP `22`) from your IP (or `0.0.0.0/0` temporarily)
   - Add `Custom TCP` (TCP `3000`) from `0.0.0.0/0`
2. **AWS RDS Console (`database-1`):**
   - Modify → Connectivity → **Publicly accessible: Yes** (if connecting from outside VPC or Windows)
   - VPC Security Group → Inbound rules → Add `MySQL/Aurora` (TCP `3306`) from EC2 Security Group (and your IP if running `init-cloud-db.js` from Windows)
3. **Run One-Shot EC2 Setup (after SG rules are saved):**
   ```powershell
   ssh -i "C:\Users\Aries\.ssh\airisdrop-backend.pem" -o StrictHostKeyChecking=no ubuntu@16.179.221.47 "curl -fsSL https://raw.githubusercontent.com/AriesThadheuS/AirIsDrop/main/docs/ec2-setup.sh | bash"
   ```
4. **Verify External Health from Windows PowerShell:**
   ```powershell
   Invoke-RestMethod -Uri "http://16.179.221.47:3000/api/health"
   ```
5. **Deploy Firebase Hosting Frontend:**
   ```powershell
   cd d:\AirIsDrop
   firebase deploy --only hosting
   ```
6. **Hardware / Security Hardening:**
   - Test physical webcam/MediaPipe and two-device speaker/microphone ultrasonic pairing on real devices over HTTPS (or localhost).
   - Restrict EC2 port `22` and RDS port `3306` away from `0.0.0.0/0` after verification.
