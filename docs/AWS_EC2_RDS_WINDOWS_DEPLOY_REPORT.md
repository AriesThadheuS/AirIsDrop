# AWS EC2 + RDS MySQL Deployment Report — AirIsDrop
**Date:** 2026-11-28  
**Author:** Principal DevOps / Cloud-DB / Full-Stack QA Lead (14+ yrs)  
**Host:** Windows (`d:\AirIsDrop`), PowerShell 7+  
**Target:** AWS EC2 (Ubuntu) + AWS RDS MySQL `database-1` (ap-southeast-2)  
**Strategy:** No Render dependency — Firebase Hosting frontend → EC2 backend → RDS MySQL

---

## 1. Windows PowerShell Commands — Copy-Pasteable Reference

### 1.1 Workspace & Toolchain Verification
```powershell
# Confirm workspace
Get-Item d:\AirIsDrop | Select-Object FullName, LastWriteTime

# Git status
cd d:\AirIsDrop; git log --oneline -5; git status --short

# Node.js version
node --version        # → v22.23.1

# npm version
npm --version

# SSH availability
Get-Command ssh | Select-Object Source
```

### 1.2 RDS Connectivity Check (run AFTER enabling Public Access + SG inbound 3306)
```powershell
Test-NetConnection `
  -ComputerName "database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com" `
  -Port 3306

# Expected after Security Group fix:
# TcpTestSucceeded : True
# RemoteAddress    : <RDS_PUBLIC_IP>
```

> **Current result (2026-11-28):** `TcpTestSucceeded: False`  
> **Root cause:** RDS Security Group does not allow inbound TCP 3306 from external IPs  
> **Fix required (AWS Console — user action):**  
> 1. RDS Console → `database-1` → Connectivity & Security → Modify  
> 2. Set **Publicly accessible: Yes**  
> 3. Add **Inbound rule** on the RDS VPC Security Group: Type=`MySQL/Aurora`, Port=`3306`, Source=`0.0.0.0/0` (or EC2 SG id)

### 1.3 SSH into EC2 (replace placeholders with real values)
```powershell
# Test EC2 port 22 reachability first
Test-NetConnection -ComputerName "<EC2_PUBLIC_IP>" -Port 22

# SSH into EC2
ssh -i "C:\path\to\your-key.pem" ubuntu@<EC2_PUBLIC_IP>
```

### 1.4 EC2 Setup Commands (run via SSH after connecting)
```bash
# --- Run these inside the EC2 SSH session ---

# 1. Install Node.js 22 LTS
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git
node --version   # → v22.x

# 2. Install PM2 globally
sudo npm install -g pm2

# 3. Clone repository
cd /home/ubuntu
git clone https://github.com/AriesThadheuS/AirIsDrop.git
cd AirIsDrop

# 4. Write server/.env  (DO NOT copy your local .env — that points to 127.0.0.1)
cat > server/.env << 'ENVEOF'
NODE_ENV=production
PORT=3000
DB_HOST=database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com
DB_PORT=3306
DB_USER=admin
DB_PASSWORD=<RDS_ADMIN_PASSWORD>
DB_NAME=airisdrop
DB_SSL=true
JWT_SECRET=<run: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))">
JWT_REFRESH_SECRET=<run: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))">
CORS_ORIGIN=https://airisdrop.web.app,https://airdrop-e819e.web.app,http://<EC2_PUBLIC_IP>:3000
UPLOAD_DIR=./uploads/
MAX_FILE_SIZE=1073741824
ENVEOF

# 5. Install backend dependencies
cd /home/ubuntu/AirIsDrop/server
npm install
cd /home/ubuntu/AirIsDrop

# 6. Init DB schema on RDS
node server/scripts/init-cloud-db.js
# Expected: "15/15 OK, 0 Fail" (or matching table count)

# 7. Start backend with PM2
cd /home/ubuntu/AirIsDrop/server
pm2 start ecosystem.config.js --env production
pm2 save
pm2 startup   # follow the printed sudo command

# 8. Verify health endpoint from EC2 itself
curl http://localhost:3000/api/health
# Expected: {"status":"ok","db":"connected as admin@database-1.cls2i6ii4t0s..."}
```

### 1.5 Verify /api/health from Windows (after EC2 port 3000 SG opened)
```powershell
Invoke-RestMethod -Uri "http://<EC2_PUBLIC_IP>:3000/api/health"
# Expected: status=ok, db=connected
```

### 1.6 Point Firebase Frontend at EC2 Backend
```powershell
# Edit public/js/api-config.js — uncomment and set real EC2 IP:
# window.__AIRISDROP_API_BASE = 'http://<EC2_PUBLIC_IP>:3000';

# Deploy frontend to Firebase Hosting
cd d:\AirIsDrop
firebase deploy --only hosting
```

---

## 2. Code & Config Fixes Applied

| File | Change | Commit |
|------|--------|--------|
| `public/js/auth.js` | Replaced hardcoded `airisdrop.onrender.com` with priority chain: `window.__AIRISDROP_API_BASE` → `localStorage` → `<meta>` → `window.location.origin` | `b90da23d` |
| `public/js/app.v8.js` | Same pattern — `BACKEND_URL` now dynamic | `b90da23d` |
| `public/js/signaling-init.js` | Same pattern — `_signalingBase` now dynamic | `b90da23d` |
| `public/js/p2p-encrypted.js` | `API_BASE_P2P` now uses `window.__AIRISDROP_API_BASE` priority chain | `b90da23d` |
| `public/profile.html` | Same pattern — inline `_API()` function | `b90da23d` |
| `firebase.json` | CSP `connect-src` widened: `https: wss: http://localhost:* ws://localhost:*`; `Permissions-Policy`: `camera=(self) microphone=(self)` | `b90da23d` |
| `server/server.js` | Removed `airisdrop.onrender.com` from CSP `connectSrc` | `b90da23d` |
| `server/ecosystem.config.js` | Removed all hardcoded DB credentials & JWT secrets from `env:` block; now reads only `NODE_ENV=production, PORT=3000` — all secrets come from `server/.env` via dotenv | `b90da23d` |
| `public/js/api-config.js` | **NEW** — runtime API base setter; uncomment + set EC2 IP before Firebase deploy | `b90da23d` |
| `public/hand-registration.html` | Added `<script src="js/api-config.js">` as first local script | `pending` |
| `public/sender.html` | Same | `pending` |
| `public/receiver.html` | Same | `pending` |
| `public/dashboard.html` | Same | `pending` |
| `public/home.html` | Same | `pending` |
| `public/login.html` | Same | `pending` |
| `server/scripts/init-cloud-db.js` | Connect without `database:` first, run `CREATE DATABASE IF NOT EXISTS airisdrop`, then `USE airisdrop`, then execute `setup_canonical.sql` | `82a867d6` |
| `sql/setup_canonical.sql` | Added `hand_biometrics` table; fixed `p2p_sessions.receiver_uid`; added `encrypted_sessions.expires_at` / `transferred_at` | `82a867d6` |

### Earlier Bug Fixes (Commits `6fdc510f`, `e9aa7b96`, `a8033989`, `82a867d6`)

| Bug | Fix |
|-----|-----|
| `GET /api/user/hand-biometrics/status` → 404 | Fixed `BIOMETRIC_STATUS_ENDPOINT` to `/api/user/biometric-status` |
| `POST /api/p2p/complete` → 500 | Fixed column names `sender_uid`/`receiver_uid` (was `sender_id`/`receiver_id`) |
| `window.UltrasonicFSK === undefined` | Added `window.UltrasonicFSK = UltrasonicFSK` at EOF of `ultrasonic.js` |
| `window.UltrasonicRadar === undefined` | Added `window.UltrasonicRadar` alias in `ultrasonic-radar-v6.js` |
| `#save-biometrics-btn` disabled silently | Set `saveBtn.disabled = false` before `.click()` in test/enrollment flow |
| `getUserMedia` fallback: no frame loop | Added `requestAnimationFrame` loop (`pumpFrame`) in fallback branch |
| `receiver.html` missing MediaPipe scripts | Added `camera_utils.js` + `hands.js` `<script>` tags to `receiver.html` |
| `open_hand` gesture fires 30fps | Added `_ungrabInProgress` + `_lastGestureCheckAt` (2000ms cooldown) |
| `init-cloud-db.js` fails on fresh RDS | Fixed: connect without `database`, run `CREATE DATABASE IF NOT EXISTS`, then `USE` |
| `ecosystem.config.js` had DB secrets hardcoded | Removed all secrets; only `NODE_ENV=production, PORT=3000` remain |

---

## 3. Database, `/api/health` & File Transfer Results

### 3.1 Local Dev Verification (confirmed ✅)
| Check | Result |
|-------|--------|
| `node server/scripts/init-cloud-db.js` (local MySQL) | `15/15 OK, 0 Fail` |
| `GET http://localhost:3000/api/health` | `{"status":"ok","db":"connected as airisdrop_app@localhost"}` |
| E2E File Transfer (Playwright, fake media) | `✅ DOWNLOAD VERIFIED! Saved bytes: 89 | Expected: 89 | Exact content match: true` |
| Ultrasonic check | `{"hasFSK":true,"hasRadar":true,"fskInitOk":true,"transmitOk":true,"sampleRate":48000}` |
| MediaPipe check | `hasCameraClass: true, hasHandsClass: true, hasHandTracking: true` |
| Biometric Save button | `disabled before enrollmentComplete: true | after: false` ✅ |

### 3.2 AWS RDS / EC2 (pending — blocked by user actions below)

| Check | Result |
|-------|--------|
| `Test-NetConnection` to RDS port 3306 | `TcpTestSucceeded: False` — SG not yet opened |
| EC2 public IP | **Unknown** — user must provide |
| `.pem` key file | **Not found** in `Downloads`, `.ssh`, or `d:\AirIsDrop` — user must specify path |
| `GET http://<EC2>:3000/api/health` | **Pending** EC2 setup |
| AWS RDS schema init | **Pending** RDS SG fix + EC2 setup |

---

## 4. Final Finish Checklist

### 🔴 Mandatory — User Must Do in AWS Console
- [ ] **RDS → Modify → "Publicly accessible: Yes"** (required for external TCP 3306 access)
- [ ] **RDS VPC Security Group → Inbound rule: TCP 3306 from `0.0.0.0/0`** (or EC2 SG)
- [ ] **EC2 Security Group → Inbound rule: TCP 3000 from `0.0.0.0/0`** (for `/api/health` + frontend → backend)
- [ ] **EC2 Security Group → Inbound rule: TCP 22 from your IP** (for SSH)
- [ ] **Provide EC2 Public IPv4 address** (from EC2 Console → Instances → your instance)
- [ ] **Provide `.pem` key file path** (the key pair used when creating the EC2 instance)

### 🟡 After User Provides EC2 IP + .pem Path
- [ ] Run `Test-NetConnection -ComputerName database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com -Port 3306` → expect `True`
- [ ] `ssh -i "C:\path\to\key.pem" ubuntu@<EC2_PUBLIC_IP>`
- [ ] Install Node.js 22 + Git + PM2 on EC2
- [ ] `git clone https://github.com/AriesThadheuS/AirIsDrop.git`
- [ ] Write `server/.env` on EC2 with RDS creds + JWT secrets
- [ ] `node server/scripts/init-cloud-db.js` → expect `15/15 OK`
- [ ] `pm2 start ecosystem.config.js --env production`
- [ ] `curl http://localhost:3000/api/health` from EC2 → expect `{"status":"ok"}`

### 🟢 Frontend Wiring (after EC2 is running)
- [ ] Uncomment `window.__AIRISDROP_API_BASE = 'http://<EC2_PUBLIC_IP>:3000';` in `public/js/api-config.js`
- [ ] `firebase deploy --only hosting`
- [ ] Open `https://airisdrop.web.app` → verify login, biometric, file transfer work end-to-end against EC2

### 🟢 GitHub Push
```powershell
cd d:\AirIsDrop
git push origin main
```

---

## 5. Architecture: API Base Priority Chain

```
Firebase Hosting (airisdrop.web.app)
         │
         ▼
 public/js/api-config.js         ← set window.__AIRISDROP_API_BASE = 'http://<EC2>:3000'
         │ (priority 1)
         ▼
 auth.js / app.v8.js / signaling-init.js / p2p-encrypted.js
         │
         ├─ 1. window.__AIRISDROP_API_BASE  (from api-config.js)
         ├─ 2. localStorage.getItem('airisdrop_api_base')
         ├─ 3. <meta name="airisdrop-api-base" content="...">
         └─ 4. window.location.origin  (same-origin / local dev)
```

---

## 6. server/.env Template (EC2 Only — Never Commit)

```env
NODE_ENV=production
PORT=3000
DB_HOST=database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com
DB_PORT=3306
DB_USER=admin
DB_PASSWORD=<YOUR_RDS_ADMIN_PASSWORD>
DB_NAME=airisdrop
DB_SSL=true
JWT_SECRET=<node -e "console.log(require('crypto').randomBytes(32).toString('hex'))">
JWT_REFRESH_SECRET=<node -e "console.log(require('crypto').randomBytes(32).toString('hex'))">
CORS_ORIGIN=https://airisdrop.web.app,https://airdrop-e819e.web.app,http://<EC2_PUBLIC_IP>:3000
UPLOAD_DIR=./uploads/
MAX_FILE_SIZE=1073741824
```

> [!CAUTION]  
> Never commit `server/.env` to git. The `.gitignore` already excludes it. Never log or echo `DB_PASSWORD` or `JWT_SECRET`.

---

## 7. Git Commit History (This Session)

| Commit | Description |
|--------|-------------|
| `b90da23d` | fix(deploy): remove Render lock-in, same-origin+meta+localStorage API base, open CSP for EC2; add api-config.js |
| `82a867d6` | fix: webcam fallback RAF loop, enrollmentComplete save btn, UltrasonicFSK/Radar exports, open_hand throttle, init-cloud-db CREATE DATABASE first, sql canonical+hand_biometrics |
| `a8033989` | fix: p2p_sessions column names + duplicate onerror |
| `e9aa7b96` | fix: app.v8.js BIOMETRIC_STATUS_ENDPOINT 404 |
| `6fdc510f` | feat: E2E camera+biometric+WebRTC pipeline (26 files) |

---

*Report generated: 2026-11-28 | Workspace: `d:\AirIsDrop` | Branch: `main`*
