# Playwright Login Auto-Flow & AWS Deployment Report — AirIsDrop

**Date:** 2026-11-29  
**Workspace:** `d:\AirIsDrop` (Windows)  
**EC2 Target:** `i-033d6ae34106d8985` (Expected IP: `16.179.221.47`, PEM: `C:\Users\Aries\.ssh\airisdrop-backend.pem`, User: `ubuntu`)  
**RDS Target:** `database-1` (`database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com`, Port `3306`, Region `ap-southeast-2`)

---

## 1. Playwright Login Pause -> Automatic Flow Result

- **Script Updated:** `scripts/playwright-aws-audit-edit.mjs`
  - Extended login wait timeout to **600 seconds (10 minutes)** with 30-second progress heartbeats.
  - Added automated RDS `Publicly accessible = Yes` (`Modify` -> `Additional configuration` -> `Apply immediately`) and RDS VPC Security Group TCP `3306` edit steps once authenticated.
- **Execution Output:**
  ```text
  [AWS-AUDIT] Navigating to EC2 Instance i-033d6ae34106d8985...
  [AWS-AUDIT] WAITING_FOR_LOGIN: Please sign in to AWS Console in the open browser window (waiting up to 600s)...
  [AWS-AUDIT] Still waiting for AWS Console sign-in (30s / 600s)...
  ...
  [AWS-AUDIT] Still waiting for AWS Console sign-in (391s / 600s)...
  [AWS-AUDIT] ERROR: Timed out waiting for AWS Console authentication (600s)
  ```
- **Cleanup:** Temporary browser profile `%TEMP%\airisdrop-aws-pw-profile` deleted after exit.
- **Outcome:** Because AWS Console sign-in was not completed in the Playwright browser window within 600s, EC2 (`i-033d6ae34106d8985`), Route Table (`igw-`), Security Groups (`22`, `3000`, `3306`), and RDS `database-1` could not be audited or modified yet.

---

## 2. Codebase, SSH Setup & `/api/health` Status

- **Codebase Readiness (`main` branch):** `docs/ec2-setup.sh`, `server/ecosystem.config.js`, `server/server.js`, `server/scripts/init-cloud-db.js`, and `public/js/api-config.js` (`http://16.179.221.47:3000`) are already fixed and verified.
- **SSH `ec2-setup.sh` & `/api/health`:** Not executed because AWS Console login/firewall edits did not run yet (`22`, `3000`, `3306` remain blocked).

---

## 3. Next Steps, Firebase/HTTPS & Post-Test Hardening

1. **Run Playwright & Sign In Within 600s (or Open Ports Directly in AWS Console):**
   ```powershell
   cd d:\AirIsDrop
   node scripts/playwright-aws-audit-edit.mjs
   ```
   Sign in to AWS Console in the opened Chromium window; the script will immediately audit & edit EC2 (`22`, `3000`), Route Table, and RDS (`database-1`, `3306`).
2. **Then Run EC2 Setup & Health Check:**
   ```powershell
   ssh -i "C:\Users\Aries\.ssh\airisdrop-backend.pem" -o StrictHostKeyChecking=no ubuntu@16.179.221.47 "curl -fsSL https://raw.githubusercontent.com/AriesThadheuS/AirIsDrop/main/docs/ec2-setup.sh | bash"
   Invoke-RestMethod -Uri "http://16.179.221.47:3000/api/health"
   ```
3. **Firebase Hosting (`https://airisdrop.web.app`) vs `http://16.179.221.47:3000`:**
   - Browsers block Mixed Content (`https://` calling `http://` IP) and `firebase.json` CSP `connect-src` expects `https:`/`wss:`. Add HTTPS (Nginx + Certbot / Cloudflare) in front of EC2, update `public/js/api-config.js` to `https://...`, then run `firebase deploy --only hosting`.
4. **Post-Test Security Hardening:**
   - Restrict Port `22` (`0.0.0.0/0` → your IP `/32`), restrict Port `3306` (`0.0.0.0/0` → EC2 Security Group ID), and set RDS `Publicly accessible: No` after testing completes.
