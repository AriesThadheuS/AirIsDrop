/**
 * ═════════════════════════════════════════════════════════════════════════════
 * AirIsDrop — k6 Load, Stress & Self-Healing Test Suite
 * PILLAR 5: 10,000 VU Baseline → 20,000 VU Stress → Self-Healing Recovery
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * Scenarios (select with --env SCENARIO=<name>):
 *   baseline  — 10 000 VU ramp, 2 min hold, 1 min ramp-down   (DEFAULT)
 *   stress    — 20 000 VU spike beyond normal capacity
 *   soak      — 2 000 VU sustained for 30 min (endurance)
 *   spike     — 0 → 15 000 VU in 30 s (thundering-herd)
 *   recovery  — baseline → pause → burst → verify self-healing
 *
 * SLA thresholds (all scenarios must pass):
 *   http_req_duration p(95) < 2 000 ms
 *   http_req_failed           < 1 %
 *   http_req_duration p(99) < 5 000 ms   (stress only: 10 %)
 *
 * Environment variables:
 *   API_URL   — backend base URL (default http://localhost:5000)
 *   APP_URL   — Flutter SPA URL  (default http://localhost:8080)
 *   SCENARIO  — one of: baseline | stress | soak | spike | recovery
 *
 * Usage:
 *   k6 run k6/load_test.js                           # baseline (100 VU for CI)
 *   k6 run k6/load_test.js --env SCENARIO=stress
 *   k6 run k6/load_test.js --vus 100 --duration 30s  # quick smoke test
 * ═════════════════════════════════════════════════════════════════════════════
 */

import http    from 'k6/http';
import { check, group, sleep } from 'k6';
import { Counter, Rate, Trend, Gauge } from 'k6/metrics';
import { randomString, randomIntBetween } from 'https://jslib.k6.io/k6-utils/1.4.0/index.js';
import exec    from 'k6/execution';

// ─────────────────────────────────────────────────────────────────────────────
// ENVIRONMENT
// ─────────────────────────────────────────────────────────────────────────────
const API_URL  = __ENV.API_URL  || 'http://localhost:5000';
const APP_URL  = __ENV.APP_URL  || 'http://localhost:8080';
const SCENARIO = __ENV.SCENARIO || 'baseline';

// ─────────────────────────────────────────────────────────────────────────────
// CUSTOM METRICS
// ─────────────────────────────────────────────────────────────────────────────
const spatialPingLatency   = new Trend('spatial_ping_latency_ms',  true);
const acousticVerifyRate   = new Rate('acoustic_verify_success');
const sessionCleanupErrors = new Counter('session_cleanup_errors');
const activeSessionGauge   = new Gauge('active_sessions_estimate');
const stageUploadLatency   = new Trend('stage_upload_latency_ms',  true);
const downloadLatency      = new Trend('download_latency_ms',      true);
const rateLimitHits        = new Counter('rate_limit_hits_429');
const selfHealingRecovered = new Counter('self_healing_recovered');

// ─────────────────────────────────────────────────────────────────────────────
// SCENARIO DEFINITIONS
// ─────────────────────────────────────────────────────────────────────────────

const SCENARIOS = {

    // ── Baseline: 10 000 VU — verifies 2 s SLA ────────────────────────────
    baseline: {
        executor:  'ramping-vus',
        startVUs:  0,
        stages: [
            { duration: '2m',  target: 2_000  },  // warm-up ramp
            { duration: '2m',  target: 10_000 },  // target load
            { duration: '3m',  target: 10_000 },  // hold at peak
            { duration: '1m',  target: 0      },  // ramp-down
        ],
        gracefulRampDown: '30s',
    },

    // ── Stress: 20 000 VU — beyond normal capacity ────────────────────────
    stress: {
        executor:  'ramping-vus',
        startVUs:  0,
        stages: [
            { duration: '2m',  target: 10_000 },
            { duration: '2m',  target: 20_000 },  // stress ceiling
            { duration: '3m',  target: 20_000 },  // hold under stress
            { duration: '2m',  target: 10_000 },  // gradual scale-back
            { duration: '1m',  target: 0      },
        ],
        gracefulRampDown: '30s',
    },

    // ── Soak: 2 000 VU for 30 min — endurance / memory leak detection ─────
    soak: {
        executor:  'ramping-vus',
        startVUs:  0,
        stages: [
            { duration: '2m',  target: 2_000  },
            { duration: '30m', target: 2_000  },
            { duration: '2m',  target: 0      },
        ],
        gracefulRampDown: '30s',
    },

    // ── Spike: 0 → 15 000 VU in 30 s — thundering herd ───────────────────
    spike: {
        executor:  'ramping-vus',
        startVUs:  0,
        stages: [
            { duration: '30s', target: 15_000 },  // instant spike
            { duration: '1m',  target: 15_000 },  // sustain
            { duration: '30s', target: 0      },  // drop
        ],
        gracefulRampDown: '30s',
    },

    // ── Recovery: baseline → abrupt stop → burst → verify self-healing ────
    recovery: {
        executor:  'ramping-vus',
        startVUs:  0,
        stages: [
            { duration: '1m',  target: 5_000  },  // build load
            { duration: '30s', target: 0      },  // sudden drop (simulate crash)
            { duration: '15s', target: 0      },  // pause (recovery window)
            { duration: '30s', target: 10_000 },  // burst back (self-healing test)
            { duration: '1m',  target: 10_000 },  // verify stable at 10k
            { duration: '30s', target: 0      },
        ],
        gracefulRampDown: '30s',
    },
};

// ─────────────────────────────────────────────────────────────────────────────
// SLA THRESHOLDS
// ─────────────────────────────────────────────────────────────────────────────
const baseThresholds = {
    // Primary SLA: 95th percentile under 2 s
    'http_req_duration':              ['p(95)<2000'],
    // 99th percentile under 5 s
    'http_req_duration{group:spatial_ping}':  ['p(95)<2000', 'p(99)<5000'],
    'http_req_duration{group:health}':        ['p(95)<500'],
    'http_req_duration{group:nearby}':        ['p(95)<2000'],
    'http_req_duration{group:acoustic}':      ['p(95)<2000'],
    'http_req_duration{group:cleanup}':       ['p(95)<2000'],
    // Error rate under 1%
    'http_req_failed':               ['rate<0.01'],
    // Custom metrics
    'spatial_ping_latency_ms':       ['p(95)<2000'],
    'acoustic_verify_success':       ['rate>0.95'],
    'stage_upload_latency_ms':       ['p(95)<3000'],
    'download_latency_ms':           ['p(95)<5000'],
};

const stressThresholds = Object.assign({}, baseThresholds, {
    // Under stress: allow higher error rate and latency
    'http_req_failed':     ['rate<0.10'],
    'http_req_duration':   ['p(95)<5000', 'p(99)<10000'],
});

// ─────────────────────────────────────────────────────────────────────────────
// OPTIONS EXPORT
// ─────────────────────────────────────────────────────────────────────────────
export const options = {
    scenarios: {
        [SCENARIO]: SCENARIOS[SCENARIO] || SCENARIOS.baseline,
    },
    thresholds: SCENARIO === 'stress' ? stressThresholds : baseThresholds,

    // Connection settings for high concurrency
    batch:          20,   // max parallel HTTP requests per VU
    batchPerHost:   10,
    discardResponseBodies: false, // keep bodies for assertion
    insecureSkipTLSVerify: true,  // CI may not have valid TLS cert

    // Tags for Grafana / InfluxDB dashboard
    tags: {
        environment: __ENV.ENV || 'ci',
        scenario:    SCENARIO,
        version:     '3.0',
    },
};

// ─────────────────────────────────────────────────────────────────────────────
// SHARED HEADERS
// ─────────────────────────────────────────────────────────────────────────────
const JSON_HEADERS = {
    'Content-Type': 'application/json',
    'Accept':       'application/json',
};

// ─────────────────────────────────────────────────────────────────────────────
// UTILITY: generate a valid AIR-<timestamp> session ID
// ─────────────────────────────────────────────────────────────────────────────
function newSessionId() {
    // Offset by VU index to avoid collisions across VUs
    return `AIR-${Date.now()}${exec.vu.idInTest}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// UTILITY: validate unified response schema
// { status: "success"|"error", code, data|message, timestamp }
// ─────────────────────────────────────────────────────────────────────────────
function validateSchema(res, expectedCode = 200) {
    try {
        const body = JSON.parse(res.body);
        return (
            (body.status === 'success' || body.status === 'error') &&
            typeof body.code      === 'number' &&
            typeof body.timestamp === 'string'
        );
    } catch {
        return false;
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// SETUP — runs once before all VUs
// ─────────────────────────────────────────────────────────────────────────────
export function setup() {
    // Verify server is reachable before unleashing load
    const health = http.get(`${API_URL}/health`);
    if (health.status !== 200) {
        console.warn(`[k6 Setup] ⚠️  Server health check failed (${health.status}). Tests may fail.`);
    } else {
        console.log(`[k6 Setup] ✅ Server reachable. Scenario: ${SCENARIO}`);
    }
    return { apiUrl: API_URL, appUrl: APP_URL, startTime: Date.now() };
}

// ─────────────────────────────────────────────────────────────────────────────
// TEARDOWN — runs once after all VUs complete
// ─────────────────────────────────────────────────────────────────────────────
export function teardown(data) {
    const elapsed = (Date.now() - data.startTime) / 1000;
    console.log(`[k6 Teardown] Scenario "${SCENARIO}" completed in ${elapsed.toFixed(1)}s`);
}

// ─────────────────────────────────────────────────────────────────────────────
// MAIN VU FUNCTION
// ─────────────────────────────────────────────────────────────────────────────
export default function (data) {
    const { apiUrl } = data;

    // Each VU picks a random weighted scenario mix that mirrors real traffic:
    //   40% — health + nearby-sessions  (passive polling)
    //   30% — spatial_ping (acoustic verify)
    //   15% — stage upload + download + cleanup (full transfer)
    //   10% — security edge cases (rate-limit, auth)
    //    5% — chaos / self-healing probes
    const roll = Math.random();

    if      (roll < 0.40) { scenarioHealthAndPolling(apiUrl);   }
    else if (roll < 0.70) { scenarioSpatialPing(apiUrl);        }
    else if (roll < 0.85) { scenarioFullTransfer(apiUrl);       }
    else if (roll < 0.95) { scenarioSecurityEdgeCases(apiUrl);  }
    else                  { scenarioChaosProbe(apiUrl);         }

    // Realistic think-time between requests (50–500 ms)
    sleep(randomIntBetween(0.05, 0.5));
}

// ─────────────────────────────────────────────────────────────────────────────
// SCENARIO 1 — Health Check + Proximity Polling (40% of traffic)
// ─────────────────────────────────────────────────────────────────────────────
function scenarioHealthAndPolling(apiUrl) {
    group('health', () => {
        const res = http.get(`${apiUrl}/health`, { tags: { group: 'health' } });
        check(res, {
            'health 200':         r => r.status === 200,
            'health schema ok':   r => validateSchema(r),
            'health has uptime':  r => {
                try { return JSON.parse(r.body).data?.uptime > 0; } catch { return false; }
            },
        });
    });

    sleep(randomIntBetween(0.1, 0.3));

    group('nearby', () => {
        const lat = (Math.random() * 180 - 90).toFixed(6);
        const lon = (Math.random() * 360 - 180).toFixed(6);
        const res = http.get(`${apiUrl}/api/nearby-sessions?lat=${lat}&lon=${lon}`, {
            tags:    { group: 'nearby' },
            headers: JSON_HEADERS,
        });

        check(res, {
            'nearby 200 or 429':    r => [200, 429].includes(r.status),
            'nearby schema ok':     r => validateSchema(r),
            'nearby has sessions':  r => {
                if (r.status === 429) { rateLimitHits.add(1); return true; }
                try {
                    const b = JSON.parse(r.body);
                    return Array.isArray(b.data?.sessions);
                } catch { return false; }
            },
        });
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// SCENARIO 2 — Spatial Signaling Ping (30% of traffic)
// Simulates the hot path: acoustic verify → session status poll.
// This is the core "10 000 concurrent spatial pings" scenario.
// ─────────────────────────────────────────────────────────────────────────────
function scenarioSpatialPing(apiUrl) {
    const sessionId = newSessionId();

    group('spatial_ping', () => {
        // 2a. Acoustic verification (FSK chirp match)
        const hmacToken = generateFakeHmacToken(sessionId);
        const t0 = Date.now();

        const verifyRes = http.post(
            `${apiUrl}/api/verify-acoustic-session`,
            JSON.stringify({ sessionId, hmacToken, receiverLat: 12.9716, receiverLon: 77.5946 }),
            { headers: JSON_HEADERS, tags: { group: 'spatial_ping' } },
        );

        spatialPingLatency.add(Date.now() - t0);

        const verifyOk = check(verifyRes, {
            'acoustic 200 or 429':      r => [200, 429].includes(r.status),
            'acoustic schema valid':    r => validateSchema(r),
            'acoustic no 5xx':          r => r.status < 500,
        });

        acousticVerifyRate.add(verifyOk && verifyRes.status === 200);
        if (verifyRes.status === 429) rateLimitHits.add(1);

        sleep(randomIntBetween(0.05, 0.15));

        // 2b. Session status poll (receiver checking for available payload)
        const statusRes = http.get(
            `${apiUrl}/api/session/status/${sessionId}`,
            { headers: JSON_HEADERS, tags: { group: 'spatial_ping' } },
        );

        check(statusRes, {
            'status 200 or 404 or 429': r => [200, 404, 429].includes(r.status),
            'status schema valid':      r => validateSchema(r),
            'status no 5xx':            r => r.status < 500,
        });

        activeSessionGauge.add(statusRes.status === 200 ? 1 : 0);
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// SCENARIO 3 — Full Transfer: Stage → Nearby → Download → Cleanup (15%)
// Exercises the complete E2EE file transfer pipeline under load.
// ─────────────────────────────────────────────────────────────────────────────
function scenarioFullTransfer(apiUrl) {
    const sessionId = newSessionId();

    group('full_transfer', () => {
        // 3a. Stage upload (multipart — use raw bytes here since k6 can't run Firebase auth)
        // In production, Authorization: Bearer <idToken> is required.
        // In load testing we expect 401 (no real token) — test measures server capacity.
        const t0 = http.post(
            `${apiUrl}/api/stage`,
            {
                sessionId,
                subject:      'k6 Load Test Payload',
                fileName:     'load_test.txt',
                fileSizeBytes: '1024',
                file:         http.file(new Uint8Array(1024).fill(65), 'load_test.txt', 'application/octet-stream'),
            },
            {
                headers: { Authorization: 'Bearer k6-load-test-token' },
                tags:    { group: 'stage' },
            },
        );

        stageUploadLatency.add(t0.timings.duration);

        check(t0, {
            'stage 200 or 401 (no real token)': r => [200, 401, 429].includes(r.status),
            'stage no 500':                     r => r.status !== 500,
            'stage schema valid':               r => validateSchema(r),
        });

        sleep(0.05);

        // 3b. Download (expect 404 since no real session was created without auth)
        const t1Start = Date.now();
        const dlRes = http.post(
            `${apiUrl}/api/download-direct`,
            JSON.stringify({ sessionId }),
            { headers: JSON_HEADERS, tags: { group: 'download' } },
        );

        downloadLatency.add(Date.now() - t1Start);

        check(dlRes, {
            'download 200 or 404 or 401': r => [200, 400, 401, 404, 429].includes(r.status),
            'download no 500':            r => r.status !== 500,
        });

        sleep(0.05);

        // 3c. Cleanup (fire-and-forget — always send regardless of prior steps)
        const cleanupRes = http.post(
            `${apiUrl}/api/session/cleanup`,
            JSON.stringify({ sessionId }),
            { headers: JSON_HEADERS, tags: { group: 'cleanup' } },
        );

        const cleanupOk = check(cleanupRes, {
            'cleanup 200 or 400/404':    r => [200, 400, 404, 429].includes(r.status),
            'cleanup no 500':            r => r.status !== 500,
            'cleanup schema valid':      r => validateSchema(r),
        });

        if (!cleanupOk) sessionCleanupErrors.add(1);
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// SCENARIO 4 — Security Edge Cases (10%)
// Validates that security defences hold under load.
// ─────────────────────────────────────────────────────────────────────────────
function scenarioSecurityEdgeCases(apiUrl) {
    group('security', () => {
        // 4a. SQLi attempt — must be rejected (400/401/422), never 200
        const sqliRes = http.post(
            `${apiUrl}/api/stage`,
            JSON.stringify({ sessionId: "' OR 1=1 --", fileName: 'evil.txt', fileSizeBytes: 1 }),
            { headers: JSON_HEADERS, tags: { group: 'security_sqli' } },
        );
        check(sqliRes, {
            'sqli rejected (not 200)': r => r.status !== 200 && r.status !== 500,
        });

        sleep(0.02);

        // 4b. Expired / forged JWT → must return 401
        const fakeJwt = 'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1aWQtZXhwaXJlZCIsImV4cCI6MTAwMDAwMDAwMH0.fakesig';
        const authRes = http.post(
            `${apiUrl}/api/session/invalidate`,
            JSON.stringify({ sessionId: 'AIR-1' }),
            {
                headers: Object.assign({}, JSON_HEADERS, { Authorization: `Bearer ${fakeJwt}` }),
                tags:    { group: 'security_jwt' },
            },
        );
        check(authRes, {
            'expired jwt returns 401': r => r.status === 401,
        });

        sleep(0.02);

        // 4c. Missing Authorization → 401
        const noAuthRes = http.post(
            `${apiUrl}/api/auth/logout`,
            '{}',
            { headers: JSON_HEADERS, tags: { group: 'security_noauth' } },
        );
        check(noAuthRes, {
            'no auth returns 401': r => r.status === 401,
        });
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// SCENARIO 5 — Chaos / Self-Healing Probe (5%)
// Hammers the rate-limit ceiling, then verifies the server recovers.
// ─────────────────────────────────────────────────────────────────────────────
function scenarioChaosProbe(apiUrl) {
    group('chaos', () => {
        // Fire 15 rapid acoustic-verify calls — rate limiter should trigger at 11th
        const batchRequests = [];
        for (let i = 0; i < 15; i++) {
            batchRequests.push({
                method: 'POST',
                url:    `${apiUrl}/api/verify-acoustic-session`,
                body:   JSON.stringify({ sessionId: newSessionId(), hmacToken: 'chaos-token' }),
                params: { headers: JSON_HEADERS, tags: { group: 'chaos' } },
            });
        }

        const responses = http.batch(batchRequests);
        const got429    = responses.some(r => r.status === 429);

        check(responses[0], {
            'chaos: first request ok': r => r.status < 500,
        });

        if (got429) {
            rateLimitHits.add(1);

            // After rate-limit, wait 1s and retry one request — server must recover
            sleep(1.0);
            const recoveryRes = http.get(`${apiUrl}/health`, { tags: { group: 'chaos_recovery' } });
            const recovered   = check(recoveryRes, {
                'self-healing: health ok after rate-limit': r => r.status === 200,
            });
            if (recovered) selfHealingRecovered.add(1);
        }
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// UTILITY: Generate a plausible-format HMAC token (not cryptographically valid)
// Real tokens are HMAC-SHA256 truncated to 16 chars.
// ─────────────────────────────────────────────────────────────────────────────
function generateFakeHmacToken(sessionId) {
    // Deterministic-ish 16-char hex based on sessionId hash
    let hash = 0;
    for (let i = 0; i < sessionId.length; i++) {
        hash = ((hash << 5) - hash + sessionId.charCodeAt(i)) | 0;
    }
    const hex = Math.abs(hash).toString(16).padStart(8, '0');
    return (hex + hex).slice(0, 16);
}

// ─────────────────────────────────────────────────────────────────────────────
// SUMMARY OUTPUT (printed by k6 after all VUs complete)
// ─────────────────────────────────────────────────────────────────────────────
export function handleSummary(data) {
    const pass  = Object.values(data.metrics)
        .filter(m => m.thresholds)
        .every(m => Object.values(m.thresholds).every(t => !t.ok === false));

    const report = {
        scenario:              SCENARIO,
        total_requests:        data.metrics.http_reqs?.values?.count ?? 0,
        failed_requests:       data.metrics.http_req_failed?.values?.passes ?? 0,
        p95_latency_ms:        data.metrics.http_req_duration?.values?.['p(95)'] ?? 0,
        p99_latency_ms:        data.metrics.http_req_duration?.values?.['p(99)'] ?? 0,
        acoustic_success_rate: data.metrics.acoustic_verify_success?.values?.rate ?? 0,
        rate_limit_hits:       data.metrics.rate_limit_hits_429?.values?.count ?? 0,
        self_healing_recovered: data.metrics.self_healing_recovered?.values?.count ?? 0,
        session_cleanup_errors: data.metrics.session_cleanup_errors?.values?.count ?? 0,
        sla_passed:            pass,
    };

    console.log('\n═══ AirIsDrop k6 Load Test Summary ════════════════════════════════');
    console.log(JSON.stringify(report, null, 2));
    console.log(`SLA Status: ${pass ? '✅ PASSED' : '❌ FAILED'}`);
    console.log('═══════════════════════════════════════════════════════════════════\n');

    return {
        'k6/load_test_summary.json': JSON.stringify(report, null, 2),
        stdout: JSON.stringify(report, null, 2),
    };
}
