/**
 * ============================================================
 * AirIsDrop — Auth & P2P Route Smoke Tests
 * ============================================================
 * Tests executed against the live local server (port 3000).
 *
 * Covers:
 *   A. Health endpoint reachable
 *   B. GET /api/p2p/session/:id — 401 without token (CRITICAL FIX 1A)
 *   C. GET /api/p2p/session/:id — 401 with malformed token
 *   D. GET /api/p2p/session/:id — 401 with expired/invalid JWT
 *   E. POST /api/p2p/session/create — 400 missing session_id
 *   F. POST /api/p2p/session/create — 400 missing encryption_key
 *   G. POST /api/p2p/session/create — 200 success (key goes to Redis, NULL in MySQL)
 *   H. POST /api/p2p/stage — 200 with encryption_key (delegates to create logic)
 *   I. POST /api/p2p/stage — 200 legacy unencrypted (backward compat warning)
 *   J. POST /api/p2p/complete — 400 missing session_id
 *   K. POST /api/p2p/fail — 400 missing session_id
 *   L. Rate limiter still active on /api/auth/login (10 req/15 min)
 * ============================================================
 */

'use strict';

const http  = require('http');
const https = require('https');

const BASE = 'http://127.0.0.1:3000';
let   passed = 0;
let   failed = 0;
const results = [];

// ── HTTP helper ────────────────────────────────────────────────────────────

function request(method, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const url     = new URL(BASE + path);
    const payload = body ? JSON.stringify(body) : null;
    const opts    = {
      hostname: url.hostname,
      port:     url.port || 80,
      path:     url.pathname + url.search,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers,
      },
    };
    const req = http.request(opts, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => {
        let json;
        try { json = JSON.parse(data); } catch { json = { raw: data }; }
        resolve({ status: res.statusCode, body: json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// ── Assertion helpers ──────────────────────────────────────────────────────

function assert(label, condition, detail = '') {
  if (condition) {
    passed++;
    results.push({ ok: true,  label });
    console.log(`  ✅  ${label}`);
  } else {
    failed++;
    results.push({ ok: false, label, detail });
    console.error(`  ❌  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

// ── Test runner ────────────────────────────────────────────────────────────

async function run() {
  console.log('\n══════════════════════════════════════════════════════');
  console.log('  AirIsDrop Auth & P2P Security Smoke Tests');
  console.log('  Target:', BASE);
  console.log('══════════════════════════════════════════════════════\n');

  const testSessionId = `smoke-${Date.now()}`;

  // ── A. Health ─────────────────────────────────────────────────────────────
  console.log('A. Health endpoint');
  {
    const r = await request('GET', '/health');
    assert('A1 — /health returns 200', r.status === 200, `got ${r.status}`);
    assert('A2 — status = ok',         r.body.status === 'ok', `got: ${r.body.status}`);
    assert('A3 — db connected',        r.body.db && r.body.db.startsWith('connected'), `got: ${r.body.db}`);
  }

  // ── B. GET /api/p2p/session/:id — no token (CRITICAL FIX 1A) ─────────────
  console.log('\nB. GET /session/:id without any Authorization header');
  {
    const r = await request('GET', `/api/p2p/session/${testSessionId}`);
    assert('B1 — returns 401 (not 200)',    r.status === 401, `got ${r.status}`);
    assert('B2 — error field present',      !!r.body.error,   `body: ${JSON.stringify(r.body)}`);
    assert('B3 — no encryption_key leaked', !r.body.encryption_key && !(r.body.session?.encryption_key),
      `key leaked: ${JSON.stringify(r.body)}`);
  }

  // ── C. GET /api/p2p/session/:id — malformed Bearer token ─────────────────
  console.log('\nC. GET /session/:id with malformed Authorization header');
  {
    const r = await request('GET', `/api/p2p/session/${testSessionId}`, null, {
      Authorization: 'NotABearerToken xyz',
    });
    assert('C1 — returns 401', r.status === 401, `got ${r.status}`);
  }

  // ── D. GET /api/p2p/session/:id — invalid/expired JWT ────────────────────
  console.log('\nD. GET /session/:id with invalid JWT');
  {
    const fakeJWT = 'eyJhbGciOiJIUzI1NiJ9.eyJpZCI6InRlc3QifQ.INVALIDSIGNATURE';
    const r = await request('GET', `/api/p2p/session/${testSessionId}`, null, {
      Authorization: `Bearer ${fakeJWT}`,
    });
    assert('D1 — returns 401 for invalid JWT', r.status === 401, `got ${r.status}`);
    assert('D2 — no session data returned',    !r.body.session, `body: ${JSON.stringify(r.body)}`);
  }

  // ── E. POST /session/create — missing session_id ──────────────────────────
  console.log('\nE. POST /session/create — missing session_id');
  {
    const r = await request('POST', '/api/p2p/session/create', {
      encryption_key: 'abc123',
    });
    assert('E1 — returns 400', r.status === 400, `got ${r.status}`);
    assert('E2 — error mentions session_id', r.body.error?.includes('session_id'), `error: ${r.body.error}`);
  }

  // ── F. POST /session/create — missing encryption_key ─────────────────────
  console.log('\nF. POST /session/create — missing encryption_key');
  {
    const r = await request('POST', '/api/p2p/session/create', {
      session_id: testSessionId,
    });
    assert('F1 — returns 400', r.status === 400, `got ${r.status}`);
    assert('F2 — error mentions encryption_key', r.body.error?.includes('encryption_key'), `error: ${r.body.error}`);
  }

  // ── G. POST /session/create — valid encrypted session ────────────────────
  console.log('\nG. POST /session/create — valid encrypted session');
  {
    const r = await request('POST', '/api/p2p/session/create', {
      session_id:     testSessionId,
      sender_uid:     'smoke-test-uid',
      encryption_key: 'U2FsdGVkX1+SMOKE_TEST_KEY_BASE64==',
      file_metadata:  { name: 'smoke.txt', size: 1024 },
    });
    assert('G1 — returns 200',            r.status === 200, `got ${r.status}`);
    assert('G2 — success: true',          r.body.success === true, `body: ${JSON.stringify(r.body)}`);
    assert('G3 — encrypted: true',        r.body.encrypted === true, `body: ${r.body.encrypted}`);
    assert('G4 — session_id echoed back', r.body.session_id === testSessionId, `got: ${r.body.session_id}`);
    assert('G5 — expires_at present',     !!r.body.expires_at, `body: ${JSON.stringify(r.body)}`);
    // The response MUST NOT echo the encryption key back
    assert('G6 — encryption_key NOT in response body', !r.body.encryption_key,
      `key leaked in response: ${r.body.encryption_key}`);
  }

  // Wait for session to propagate
  await new Promise(r => setTimeout(r, 200));

  // ── H. GET /session/:id — unauthenticated even after session created ───────
  console.log('\nH. GET /session/:id — still 401 with no token (even for existing session)');
  {
    const r = await request('GET', `/api/p2p/session/${testSessionId}`);
    assert('H1 — returns 401 (auth wall holds)', r.status === 401, `got ${r.status}`);
    assert('H2 — encryption_key not leaked',     !r.body.encryption_key && !(r.body.session?.encryption_key),
      'KEY LEAKED — critical failure');
  }

  // ── I. POST /stage — encrypted path (delegates to _createOrUpdateSession) ─
  console.log('\nI. POST /stage — encrypted session (backward compat)');
  {
    const stageId = `smoke-stage-${Date.now()}`;
    const r = await request('POST', '/api/p2p/stage', {
      session_id:     stageId,
      encryption_key: 'STAGE_TEST_KEY_BASE64==',
      payload_meta:   { name: 'stage.bin', size: 512 },
    });
    assert('I1 — returns 200',     r.status === 200, `got ${r.status}`);
    assert('I2 — success: true',   r.body.success === true, `body: ${JSON.stringify(r.body)}`);
    assert('I3 — no crash (router.handle fix)', r.status !== 500, `got 500 — router.handle bug not fixed`);
  }

  // ── J. POST /stage — legacy unencrypted (deprecated path) ────────────────
  console.log('\nJ. POST /stage — legacy unencrypted (backward compat)');
  {
    const legacyId = `smoke-legacy-${Date.now()}`;
    const r = await request('POST', '/api/p2p/stage', {
      session_id: legacyId,
      sender_id:  'legacy-sender',
      // No encryption_key — triggers the deprecated path
    });
    assert('J1 — returns 200',                r.status === 200,         `got ${r.status}`);
    assert('J2 — success: true',              r.body.success === true,  `body: ${JSON.stringify(r.body)}`);
    assert('J3 — deprecated flag present',    r.body.deprecated === true, `body: ${JSON.stringify(r.body)}`);
    assert('J4 — no crash (was router.handle bug)', r.status !== 500,   `got 500 — router.handle bug remains`);
  }

  // ── K. POST /complete — missing session_id ────────────────────────────────
  console.log('\nK. POST /complete — missing session_id');
  {
    const r = await request('POST', '/api/p2p/complete', {});
    assert('K1 — returns 400', r.status === 400, `got ${r.status}`);
  }

  // ── L. POST /fail — missing session_id ────────────────────────────────────
  console.log('\nL. POST /fail — missing session_id');
  {
    const r = await request('POST', '/api/p2p/fail', {});
    assert('L1 — returns 400', r.status === 400, `got ${r.status}`);
  }

  // ── M. POST /complete — valid session_id (cleans up Redis) ────────────────
  console.log('\nM. POST /complete — valid session (Redis cleanup)');
  {
    const r = await request('POST', '/api/p2p/complete', {
      session_id: testSessionId,
      checksum:   'sha256-smoke-test-checksum',
    });
    assert('M1 — returns 200',      r.status === 200,        `got ${r.status}`);
    assert('M2 — success: true',    r.body.success === true, `body: ${JSON.stringify(r.body)}`);
  }

  // ── N. Rate limiter still active on /api/auth/* ───────────────────────────
  console.log('\nN. Rate limiter on /api/auth/login (should block at req 11)');
  {
    let lastStatus = 0;
    for (let i = 0; i < 11; i++) {
      const r = await request('POST', '/api/auth/login', {
        email: 'smoke@test.invalid',
        password: 'wrong',
      });
      lastStatus = r.status;
      // First 10 should be 400/401 (invalid creds), 11th should be 429
      if (r.status === 429) {
        assert(`N1 — rate limit blocks at request ${i + 1}`, true);
        break;
      }
    }
    assert('N2 — last response was 429 (rate limited)', lastStatus === 429, `got ${lastStatus}`);
  }

  // ── Summary ────────────────────────────────────────────────────────────────
  const total = passed + failed;
  console.log('\n══════════════════════════════════════════════════════');
  console.log(`  SMOKE TEST RESULTS: ${passed}/${total} passed`);
  if (failed > 0) {
    console.log(`  ❌ FAILURES (${failed}):`);
    results.filter(r => !r.ok).forEach(r => {
      console.log(`     • ${r.label}${r.detail ? ` — ${r.detail}` : ''}`);
    });
  } else {
    console.log('  ✅ All security assertions PASSED');
  }
  console.log('══════════════════════════════════════════════════════\n');

  // Exit code 1 if any assertion failed (useful for CI)
  process.exitCode = failed > 0 ? 1 : 0;
}

run().catch((err) => {
  console.error('\n💥 Smoke test runner crashed:', err.message);
  process.exitCode = 1;
});
