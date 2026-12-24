# AirIsDrop — MySQL TLS Hardening Guidance

**Status:** Deferred to dedicated database hardening sprint  
**Risk Level:** Medium (MITM window on Aiven connection if cert validation skipped)  
**Priority:** Implement after Phase 3

## Background

Currently, all MySQL pools in `server/config/db.js` use:
```javascript
ssl: { rejectUnauthorized: false }
```

This allows encrypted connections to MySQL but **does not validate the server certificate**, creating a window for MITM attacks if the network is compromised.

## Recommended Changes

### 1. Update `.env.production` (Render secret)

Add the following environment variables:

```bash
# Enable strict TLS certificate validation
DB_SSL_REJECT_UNAUTHORIZED=true

# Optional: provide CA bundle path for custom CA (Aiven may require this)
# DB_SSL_CA=/path/to/ca-bundle.crt
```

### 2. Modify `server/config/db.js`

Add at the top of the env validation section:

```javascript
// P1-4: TLS hardening
const dbSSLRejectUnauth = getOptionalEnv('DB_SSL_REJECT_UNAUTHORIZED', 'true') === 'true';
const dbSSLCAPath = getOptionalEnv('DB_SSL_CA', null);
```

Then update each pool creation to use:

```javascript
...(useSSL ? {
  ssl: {
    rejectUnauthorized: dbSSLRejectUnauth,
    ...(dbSSLCAPath ? { ca: [require('fs').readFileSync(dbSSLCAPath, 'utf8')] } : {}),
  }
} : {}),
```

### 3. Test on Render

After deploying:

```bash
# SSH to Render backend
render ssh -d srv-dc6fr497lnhs73f1e7hg

# Test connection with strict validation
mysql -h <AIVEN_HOST> -u <USER> -p<PASS> -e "SELECT 1;"
```

If connection fails with "CERTIFICATE_VERIFY_FAILED", Aiven requires a CA bundle:

```bash
# Download Aiven CA bundle
curl https://aiven.io/static/https/ca.pem > /etc/aiven-ca.pem

# Update Render secret: DB_SSL_CA=/etc/aiven-ca.pem
```

### 4. Verify in Production

```bash
curl https://airisdrop-1.onrender.com/api/health
# Should return 200 + { database: "connected", ... }
```

## Why This Matters

- **Without validation:** Network attacker can intercept MySQL traffic and potentially steal data, inject commands, or poison queries
- **With validation:** Only Aiven's real certificate is trusted; forged certs are rejected
- **Cost:** ~30 min implementation + testing; no breaking changes

## Implementation Timeline

**Phase 3 (this sprint):** Document + pre-stage env variables  
**Phase 4 (next sprint):** Deploy with testing on staging DB  
**Production rollout:** After 48 h staging validation

---

*This is a standard security best practice for all cloud-hosted databases.*
