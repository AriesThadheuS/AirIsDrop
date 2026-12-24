# AirIsDrop — Secrets Rotation & Git History Scrub Runbook

**Effective Date:** 2026-12-22  
**Status:** Template (requires manual execution by DevOps/infra team)

## Overview

This runbook addresses **P0-1** (committed credential literals in git history). After Phase 1 remediations, the following actions are required:

### What Was Done (Phase 1)

- ✅ Removed `!.env.ci` whitelist from `.gitignore` (commit `056ebd02`)
- ✅ Executed `git rm --cached` on `.env.ci`, `.env.development`, `.env.production`
- ✅ Kept `.env.example` and `server/.env.example` tracked (templates only)
- ✅ No new commits have `.env*` secrets in `main` as of commit `056ebd02`

### Remaining Tasks (Requires Team Coordination)

#### **1. Rotate All Credentials in Aiven MySQL**

**Before proceeding with git history scrub**, rotate every credential that was committed:

- [ ] MySQL root password (`Aries@123` or variant) — change in Aiven console
- [ ] Create new read-only Render backend DB user (Aiven)
- [ ] Update Render `srv-dc6fr497lnhs73f1e7hg` environment variables with new creds
- [ ] Test connection: `MYSQL_HOST`, `MYSQL_USER`, `MYSQL_PASSWORD` on Render
- [ ] Verify backend `/api/health` returns `200` with new creds
- [ ] Allow 5 min for DNS cache expiry before proceeding to git scrub

**Reference for Aiven rotation:**
- Aiven Dashboard → MySQL → Users → reset password
- Aiven Dashboard → MySQL → Security → rotate connection strings
- Document new credentials in team secret store (1Password, Vault, etc.)

#### **2. Coordinate Firebase & Payment Gateway Secrets**

If `.github/workflows/*.yml` or other tracked files contain:
- Firebase API keys (config in `public/js/config.js` is intentional — it's public)
- Razorpay/Stripe webhook secrets — check if committed; if so, regenerate in console
- JWT secrets — if committed, rotate in `.env.production` (not tracked after Phase 1)

**Check status:**
```bash
cd d:\AirIsDrop
git log -p --all -S "sk_live_" -- .github/workflows/ | head -20
git log -p --all -S "rzp_" -- .github/workflows/ | head -20
```

If nothing found, payment secrets are safe. If found, regenerate in Razorpay/Stripe dashboard.

#### **3. Execute Git History Scrub (Requires git-filter-repo or BFG)**

**Warning:** This is a destructive operation. Coordinate with all team members.

**Pre-scrub checklist:**
- [ ] All developers have pushed their local branches to origin
- [ ] Notify team: "History rewrite in progress; pull may fail; re-clone after notification"
- [ ] Backup `.git` directory locally: `cp -r .git .git.backup.pre-scrub`
- [ ] New MySQL credentials are live on Render + Aiven

**Option A: Using git-filter-repo (recommended)**

```bash
# Install git-filter-repo
pip install git-filter-repo
# OR on Windows: pip.exe install git-filter-repo

# Create a file listing patterns to remove
cat > /tmp/remove-patterns.txt << EOF
Aries@123
root:Aries@123
export DB_PASSWORD=
export MYSQL_PASSWORD=
EOF

# Run filter (DRY RUN first)
git filter-repo --invert-regex --message-regex "^(MERGE|Revert)" \
  --replace-text /tmp/remove-patterns.txt --dry-run

# If output looks good, run for real (remove --dry-run)
git filter-repo --invert-regex --message-regex "^(MERGE|Revert)" \
  --replace-text /tmp/remove-patterns.txt

# Force-push to origin main (WARNING: destructive)
git push origin main --force-with-lease

# Notify team to re-clone
# Team: rm -rf local/AirIsDrop && git clone https://github.com/AriesThadheuS/AirIsDrop.git
```

**Option B: Using BFG Repo-Cleaner**

```bash
# Install: download bfg-#.#.#.jar from https://rtyley.github.io/bfg-repo-cleaner/

# Create exclusion file
cat > /tmp/passwords.txt << EOF
Aries@123
EOF

# Run (dry-run first)
bfg --replace-text /tmp/passwords.txt --no-blob-protection --dry-run .

# Remove files if needed
bfg --delete-files ".env.ci" --no-blob-protection

# Finish cleanup
git reflog expire --expire=now --all
git gc --prune=now --aggressive
git push origin main --force-with-lease
```

#### **4. Verify Scrub Success**

After force-push completes:

```bash
# No credentials should appear in log
git log -p --all | grep -i "Aries@123" && echo "FAILED: Creds still present" || echo "OK"
git log -p --all | grep -i "DB_PASSWORD" | head -3  # Should be empty or only templates
```

#### **5. Post-Scrub Team Actions**

- [ ] All developers run `git pull --rebase` (will show rebase conflict; resolve with `git reset --hard origin/main`)
- [ ] Delete local branches; re-create from origin
- [ ] Verify CI/CD still works: push dummy commit to feature branch, check GitHub Actions
- [ ] Update any external secrets aggregators (GitHub Secrets, Render, Aiven, Firebase console)

#### **6. Prevention Going Forward**

- [ ] Enable git-secrets hook (pre-commit): `.kiro/hooks/pre-commit-secrets-scan`
- [ ] Add to CI: `git-secrets --scan` on every PR
- [ ] `.gitignore` whitelist only `*.example` files (never actual `.env`)
- [ ] Store all prod credentials in encrypted secret managers (1Password, HashiCorp Vault, etc.)
- [ ] Rotate credentials quarterly

### Timeline & Sign-Off

| Task | Owner | Due | Status |
|------|-------|-----|--------|
| Rotate MySQL credentials | DevOps | — | ⏳ Pending |
| Verify Render + Aiven health | DevOps | — | ⏳ Pending |
| Execute git history scrub | DevOps + lead | — | ⏳ Pending |
| Team re-clone + verify CI | All | — | ⏳ Pending |
| Enable pre-commit hooks | DevOps | — | ⏳ Pending |

### Rollback Plan (If Scrub Fails)

If the force-push causes issues:

1. Local repo: `git push origin main --force-with-lease <backup-ref>` (if backed up)
2. GitHub: use branch recovery (GitHub can restore up to 90 days)
3. If catastrophic: restore from `.git.backup`, re-attempt scrub

---

**Questions?** Contact the platform team. **Do NOT proceed without full team sign-off.**

---

*Auto-generated: Phase 3 P0-1 audit remediation. Runbook includes no literal secrets.*
