# Playwright AWS Console Audit & Deployment Report — AirIsDrop

**Date:** 2026-11-28  
**Workspace:** `d:\AirIsDrop` (Windows)  
**EC2 Target:** `i-033d6ae34106d8985` (Expected IP: `16.179.221.47`, PEM: `C:\Users\Aries\.ssh\airisdrop-backend.pem`)  
**RDS Target:** `database-1` (`database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com`, Port `3306`, Region `ap-southeast-2`)

---

## 1. Playwright AWS Console Audit & Automated Edits Result

### 1.1 Browser Subagent (`chrome_devtools` MCP)
- **Status:** Unavailable in this session (`chrome_devtools` MCP server not loaded / Chrome remote debugging not enabled).

### 1.2 Playwright Script (`scripts/playwright-aws-audit-edit.mjs`)
- **Command Run:** `node scripts/playwright-aws-audit-edit.mjs` (headed Chromium, persistent temp profile)
- **Real Output:**
  ```text
  [AWS-AUDIT] Navigating to EC2 Instance i-033d6ae34106d8985...
  [AWS-AUDIT] WAITING_FOR_LOGIN: Please sign in to AWS Console in the open browser window (up to 180s)...
  [AWS-AUDIT] ERROR: Timed out waiting for AWS Console authentication
  ```
- **Cleanup:** Temporary browser profile (`%TEMP%\airisdrop-aws-pw-profile`) removed after timeout.
- **Outcome:** Because AWS Console requires interactive sign-in / MFA and no authenticated session was completed within 180s (and `aws` CLI is not installed), EC2 instance state, Public IPv4, Subnet Route Table (`igw-`), EC2 Security Group (`22`, `3000`), and RDS `database-1` (`Publicly accessible`, SG `3306`) could **not** be audited or edited automatically yet.

---

## 2. Connectivity, `ec2-setup.sh` & `/api/health` Status

- **TCP Ports (`16.179.221.47:22`, `16.179.221.47:3000`, `RDS:3306`):** All remain `[BLOCKED]` from prior live probes.
- **SSH `ec2-setup.sh` & `/api/health`:** Blocked until AWS Console sign-in completes and Security Group / Route Table / RDS rules are saved.

---

## 3. How to Complete Automatically in 1 Step (Interactive Playwright or AWS Console)

### Option A — Re-run Playwright Script & Sign In When Window Opens
```powershell
cd d:\AirIsDrop
node scripts/playwright-aws-audit-edit.mjs
```
When the Chromium window opens at `signin.aws.amazon.com`, complete your AWS sign-in / MFA within 180s; the script will automatically audit & edit EC2 (`22`, `3000`), Subnet Route Table, and RDS (`database-1`).

### Option B — Then Run EC2 Setup & Health Check
```powershell
ssh -i "C:\Users\Aries\.ssh\airisdrop-backend.pem" -o StrictHostKeyChecking=no ubuntu@<EC2_IP> "curl -fsSL https://raw.githubusercontent.com/AriesThadheuS/AirIsDrop/main/docs/ec2-setup.sh | bash"
Invoke-RestMethod -Uri "http://<EC2_IP>:3000/api/health"
```

---

## 4. Firebase Hosting HTTPS Note & Post-Test Hardening

1. **Firebase Hosting (`https://airisdrop.web.app`) vs `http://<EC2_IP>:3000`:**
   - Browsers block Mixed Content (`https://` page calling `http://` IP) and `firebase.json` CSP `connect-src` allows `https: wss: http://localhost:* ws://localhost:*`.
   - Put HTTPS (Nginx + Certbot / Cloudflare / ALB) in front of EC2, update `public/js/api-config.js` to `https://...`, and then run `firebase deploy --only hosting`.
2. **Post-Test Security Hardening (After Verification):**
   - **Port `22` (EC2 SSH):** Change `0.0.0.0/0` → your IP (`/32`).
   - **Port `3306` (RDS MySQL):** Remove `0.0.0.0/0` → allow only EC2 Security Group ID (`sg-...`).
   - **RDS `database-1`:** Set `Publicly accessible: No` once EC2 connects internally over VPC.
