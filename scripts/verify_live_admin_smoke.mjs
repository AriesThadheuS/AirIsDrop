#!/usr/bin/env node
'use strict';

/**
 * AirIsDrop — Live Admin & Health Smoke Verification Script
 * Usage:
 *   node scripts/verify_live_admin_smoke.mjs
 *   ADMIN_DEBUG_TOKEN=<token> node scripts/verify_live_admin_smoke.mjs
 *
 * Security: Never prints or logs tokens, passwords, or secrets.
 */

const FRONTEND_URL = process.env.AIRISDROP_FRONTEND_URL || 'https://airisdrop.web.app';
const BACKEND_URL = process.env.AIRISDROP_BACKEND_URL || 'https://airisdrop-1.onrender.com';

async function check(label, fn) {
  try {
    const detail = await fn();
    console.log(`PASS  ${label}: ${detail}`);
    return true;
  } catch (err) {
    console.error(`FAIL  ${label}: ${err.message}`);
    return false;
  }
}

async function main() {
  let ok = true;

  ok = (await check('Backend /api/health', async () => {
    const res = await fetch(`${BACKEND_URL}/api/health`);
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    if (body.status !== 'ok') throw new Error(`Unexpected status: ${body.status}`);
    return `HTTP 200 (status=ok)`;
  })) && ok;

  ok = (await check('Frontend /admin page', async () => {
    const res = await fetch(`${FRONTEND_URL}/admin`);
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    if (html.includes('cdn.tailwindcss.com')) throw new Error('Runtime cdn.tailwindcss.com detected');
    if (!html.includes('tailwind-compiled.css')) throw new Error('Missing tailwind-compiled.css');
    return 'HTTP 200 (compiled CSS, zero Tailwind CDN)';
  })) && ok;

  ok = (await check('Unauthenticated /api/admin/audit/backend blocked', async () => {
    const res = await fetch(`${BACKEND_URL}/api/admin/audit/backend`);
    if (res.status !== 401 && res.status !== 403) {
      throw new Error(`Expected 401/403, got HTTP ${res.status}`);
    }
    return `HTTP ${res.status} (RBAC enforced)`;
  })) && ok;

  const debugToken = (process.env.ADMIN_DEBUG_TOKEN || '').trim();
  if (debugToken) {
    ok = (await check('Authenticated /api/admin/audit/backend (debug token)', async () => {
      const res = await fetch(`${BACKEND_URL}/api/admin/audit/backend`, {
        headers: { 'X-Admin-Debug-Token': debugToken },
      });
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      return `HTTP 200 (dbConnected=${Boolean(body.database?.connected)})`;
    })) && ok;
  } else {
    console.log('SKIP  Authenticated /api/admin/audit/backend (set ADMIN_DEBUG_TOKEN to enable)');
  }

  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
