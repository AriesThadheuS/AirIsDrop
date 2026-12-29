'use strict';

/**
 * AirIsDrop — CI/CD Pipeline Verification Script
 * Checks:
 *   1. Firebase Hosting CSP header & compiled CSS hygiene (zero cdn.tailwindcss.com)
 *   2. Required production env-var presence (never prints values)
 *   3. Live /health/ready probe for MySQL, Redis, Staging & Vault readiness
 */

const fs = require('fs');
const path = require('path');

function validateCspAndStaticAssets(rootDir = path.resolve(__dirname, '../..')) {
  const errors = [];
  const firebasePath = path.join(rootDir, 'firebase.json');
  const firebaseRaw = fs.readFileSync(firebasePath, 'utf8');
  const firebaseCfg = JSON.parse(firebaseRaw);

  const hosting = Array.isArray(firebaseCfg.hosting) ? firebaseCfg.hosting[0] : firebaseCfg.hosting;
  const globalHeaders = (hosting?.headers || []).find((h) => h.source === '**')?.headers || [];
  const cspEntry = globalHeaders.find((h) => String(h.key).toLowerCase() === 'content-security-policy');

  if (!cspEntry || !cspEntry.value) {
    errors.push('firebase.json is missing global Content-Security-Policy header.');
  } else {
    const csp = cspEntry.value;
    if (/cdn\.tailwindcss\.com/i.test(csp)) {
      errors.push('firebase.json CSP still allows cdn.tailwindcss.com.');
    }
    if (!/frame-ancestors\s+'none'/i.test(csp)) {
      errors.push("firebase.json CSP missing frame-ancestors 'none'.");
    }
    if (!/object-src\s+'none'/i.test(csp)) {
      errors.push("firebase.json CSP missing object-src 'none'.");
    }
    if (!/report-uri\s+https:\/\/airisdrop-1\.onrender\.com\/api\/telemetry\/csp-report/i.test(csp)) {
      errors.push('firebase.json CSP missing report-uri telemetry endpoint.');
    }
  }

  const publicDir = path.join(rootDir, 'public');
  const htmlFiles = fs.readdirSync(publicDir).filter((f) => f.endsWith('.html'));
  for (const file of htmlFiles) {
    const content = fs.readFileSync(path.join(publicDir, file), 'utf8');
    if (/cdn\.tailwindcss\.com/i.test(content)) {
      errors.push(`public/${file} contains forbidden runtime cdn.tailwindcss.com reference.`);
    }
  }

  return { ok: errors.length === 0, errors, htmlChecked: htmlFiles.length };
}

function checkRequiredEnvVars(env = process.env) {
  const checks = [
    { name: 'JWT_SECRET', set: Boolean(String(env.JWT_SECRET || '').trim()), required: true },
    { name: 'GEMINI_KEY_VAULT_SECRET', set: Boolean(String(env.GEMINI_KEY_VAULT_SECRET || env.ADMIN_VAULT_KEY || '').trim()), required: true },
    { name: 'DB_HOST', set: Boolean(String(env.DB_HOST || '').trim()), required: true },
    { name: 'DB_NAME', set: Boolean(String(env.DB_NAME || '').trim()), required: true },
    {
      name: 'STAGING_OBJECT_STORE',
      set: Boolean(String(env.STAGING_S3_BUCKET || env.STAGING_GCS_BUCKET || '').trim()),
      required: true,
    },
    {
      name: 'REDIS_SIGNALING',
      set: env.REDIS_ENABLED === 'true' && Boolean(String(env.REDIS_URL || env.REDIS_HOST || '').trim()),
      required: true,
    },
  ];
  const missing = checks.filter((c) => c.required && !c.set).map((c) => c.name);
  return { ok: missing.length === 0, checks, missing };
}

async function probeReadinessEndpoint(baseUrl, fetchImpl = global.fetch) {
  const url = `${String(baseUrl || '').replace(/\/+$/, '')}/health/ready`;
  const resp = await fetchImpl(url);
  const data = await resp.json().catch(() => ({}));
  const deps = data.dependencies || {};
  const issues = [];
  if (!data.ready || deps.mysql?.status !== 'UP') issues.push(`mysql=${deps.mysql?.status || 'UNKNOWN'}`);
  if (deps.geminiPool?.vaultKeyConfigured !== true) issues.push(`vault=${deps.geminiPool?.vaultStatus || 'UNCONFIGURED'}`);
  if (deps.redis?.status !== 'UP') issues.push(`redis=${deps.redis?.status || 'UNKNOWN'}`);
  if (deps.staging?.durable !== true) issues.push(`staging=${deps.staging?.status || 'UNKNOWN'}`);

  return {
    ok: resp.ok && issues.length === 0,
    httpStatus: resp.status,
    ready: Boolean(data.ready),
    issues,
    dependencies: deps,
  };
}

function validatePackageConsistency(rootDir = path.resolve(__dirname, '../..')) {
  const errors = [];
  const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const serverPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'server', 'package.json'), 'utf8'));
  const renderYaml = fs.readFileSync(path.join(rootDir, 'render.yaml'), 'utf8');

  if (!/rootDir:\s*server/.test(renderYaml)) {
    errors.push('render.yaml must specify rootDir: server.');
  }

  const rootDeps = rootPkg.dependencies || {};
  const serverDeps = serverPkg.dependencies || {};
  if (serverDeps['airisdrop-backend']) {
    errors.push('server/package.json must not contain circular self-dependency "airisdrop-backend".');
  }
  for (const [pkg, ver] of Object.entries(serverDeps)) {
    if (rootDeps[pkg] && rootDeps[pkg] !== ver) {
      errors.push(`Dependency drift for "${pkg}": root=${rootDeps[pkg]} vs server=${ver}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

async function main() {
  const args = process.argv.slice(2);
  const strictEnv = args.includes('--strict-env');
  const strictInfra = args.includes('--strict-infra');
  const checkEnv = args.includes('--check-env') || strictEnv;
  const probeIdx = args.indexOf('--probe-url');
  const probeUrl = probeIdx >= 0 ? args[probeIdx + 1] : '';

  const cspRes = validateCspAndStaticAssets();
  console.log(`[CI] CSP & Static HTML check: ok=${cspRes.ok} htmlChecked=${cspRes.htmlChecked}`);
  if (!cspRes.ok) {
    cspRes.errors.forEach((e) => console.error(`  FAIL: ${e}`));
    process.exit(1);
  }

  const pkgRes = validatePackageConsistency();
  console.log(`[CI] Package & Render rootDir consistency check: ok=${pkgRes.ok}`);
  if (!pkgRes.ok) {
    pkgRes.errors.forEach((e) => console.error(`  FAIL: ${e}`));
    process.exit(1);
  }

  if (checkEnv) {
    const envRes = checkRequiredEnvVars();
    envRes.checks.forEach((c) => console.log(`[CI] ENV ${c.name}: ${c.set ? 'SET' : 'MISSING'}`));
    if (strictEnv && !envRes.ok) {
      console.error(`[CI] Missing required env vars: ${envRes.missing.join(', ')}`);
      process.exit(1);
    }
  }

  if (probeUrl) {
    const probeRes = await probeReadinessEndpoint(probeUrl);
    console.log(`[CI] Readiness probe ${probeUrl}/health/ready: HTTP=${probeRes.httpStatus} ready=${probeRes.ready}`);
    if (probeRes.issues.length > 0) {
      console.warn(`[CI] Readiness warnings/drift: ${probeRes.issues.join(', ')}`);
    }
    if (strictInfra && !probeRes.ok) {
      process.exit(1);
    }
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[CI] Verification failed:', err.message);
    process.exit(1);
  });
}

module.exports = {
  validateCspAndStaticAssets,
  validatePackageConsistency,
  checkRequiredEnvVars,
  probeReadinessEndpoint,
};
