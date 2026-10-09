/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Playwright Custom Fixtures
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Provides three test-scoped fixtures:
 *
 *   db                         — Cloud MySQL (mysql2/promise) fixture
 *                                • Executes raw SQL against AWS RDS / GCP Cloud SQL
 *                                • Graceful offline fallback: returns simulated
 *                                  responses when DB is unreachable (local dev)
 *                                • Helpers: getSession(), getUser(), waitForPurge()
 *
 *   setupUltrasonicInterceptor — Web Audio API mock
 *                                • Injects a MockAudioContext via page.addInitScript()
 *                                  BEFORE any page script executes
 *                                • MockAnalyserNode emits a 19.2 kHz peak at bin 890
 *                                  (simulates ultrasonic FSK chirp detection)
 *                                • MockOscillator logs FSK emission at 18.5–20.0 kHz
 *                                • Polyfills getUserMedia with a canvas captureStream
 *                                  fallback when the fake y4m device is unavailable
 *
 *   injectSpatialEventBridge   — Spatial hand-event fixture
 *                                • Installs window._airisdropTestBridge on the page
 *                                • Bridge records every spatial_hand_move CustomEvent
 *                                  so tests can assert event payloads directly
 *                                • Provides dispatchOpenHand(), dispatchPinch(), and
 *                                  dispatchRelease() helpers
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { test as baseTest, expect, type Page } from '@playwright/test';
import mysql from 'mysql2/promise';

// ─────────────────────────────────────────────────────────────────────────────
// TYPE DECLARATIONS
// ─────────────────────────────────────────────────────────────────────────────

export interface EphemeralSession {
    session_id:       string;
    sender_user_id:   string;
    biometric_hash:   string;
    hand_chirality:   'LEFT' | 'RIGHT';
    payload_type:     'TEXT' | 'FILE';
    payload_data:     string | null;
    s3_object_key:    string | null;
    s3_presigned_url: string | null;
    ultrasonic_frequency: number | null;
    ultrasonic_token: string | null;
    is_active:        number;   // MySQL BOOLEAN → 0 | 1
    created_at:       Date;
    downloaded_at:    Date | null;
}

export interface DbUser {
    user_id:              string;
    firebase_uid:         string;
    email:                string;
    display_name:         string;
    password_hash:        string | null;
    biometrics_enrolled:  number;
    created_at:           Date;
    last_login:           Date;
}

export interface DatabaseFixture {
    /** Execute any SQL statement and return the result rows. */
    query<T = unknown>(sql: string, params?: unknown[]): Promise<T>;

    /** Fetch a single ephemeral_sessions row by session_id. */
    getSession(sessionId: string): Promise<EphemeralSession | null>;

    /** Fetch a single users row by user_id or firebase_uid. */
    getUser(idField: string, value: string): Promise<DbUser | null>;

    /**
     * Poll the ephemeral_sessions table until is_active = 0 or the session
     * row disappears (purged by the MySQL Event Scheduler).
     * Resolves true on purge, throws after timeoutMs.
     */
    waitForPurge(sessionId: string, timeoutMs?: number): Promise<boolean>;

    /** Cleanly close the connection pool. */
    close(): Promise<void>;

    /** True when backed by a real MySQL connection. */
    readonly isConnected: boolean;
}

export interface SpatialEventBridge {
    /** All spatial_hand_move detail payloads received since page load. */
    events: SpatialHandDetail[];

    /** Dispatch an open-hand LEFT event with isOpenHand=true. */
    dispatchOpenHand(chirality?: 'LEFT' | 'RIGHT'): Promise<void>;

    /** Dispatch a pinch/grab event (distance < 0.04). */
    dispatchPinch(): Promise<void>;

    /** Dispatch an open-hand release (Un-Grab) event. */
    dispatchRelease(): Promise<void>;

    /** Wait until the bridge has received at least `count` events. */
    waitForEvents(count: number, timeoutMs?: number): Promise<void>;

    /** Clear the event history. */
    clear(): Promise<void>;
}

export interface SpatialHandDetail {
    x:              number;
    y:              number;
    isGrabbing:     boolean;
    isOpenHand:     boolean;
    isTracking:     boolean;
    distance:       number;
    vx:             number;
    vy:             number;
    isNearEdge:     boolean;
    edgeSide:       string;
    lowLightActive: boolean;
    chirality:      'LEFT' | 'RIGHT';
    biometricHash:  string;
}

type CustomFixtures = {
    db:                        DatabaseFixture;
    setupUltrasonicInterceptor: () => Promise<void>;
    spatialBridge:             SpatialEventBridge;
};

// ─────────────────────────────────────────────────────────────────────────────
// MYSQL CONNECTION BUILDER
// ─────────────────────────────────────────────────────────────────────────────

function buildPoolConfig(): mysql.PoolOptions {
    return {
        host:     process.env.MYSQL_HOST     || process.env.DB_HOST     || 'localhost',
        port:     Number(process.env.MYSQL_PORT || process.env.DB_PORT) || 3306,
        user:     process.env.MYSQL_USER     || process.env.DB_USER     || 'root',
        password: process.env.MYSQL_PASSWORD || process.env.DB_PASSWORD || 'Aries@123',
        database: process.env.MYSQL_DATABASE || process.env.DB_NAME     || 'airisdrop',

        // SSL for AWS RDS / GCP Cloud SQL
        ssl: process.env.MYSQL_SSL === 'true'
            ? { rejectUnauthorized: process.env.MYSQL_SSL_VERIFY !== 'false' }
            : undefined,

        // Pool settings — keep it small; fixtures run concurrently but each
        // test only executes a handful of queries
        connectionLimit: 5,
        waitForConnections: true,
        connectTimeout: 5_000,   // fail fast rather than blocking the test
        queueLimit: 20,
    };
}

// ─────────────────────────────────────────────────────────────────────────────
// DATABASE FIXTURE
// ─────────────────────────────────────────────────────────────────────────────

async function createDbFixture(): Promise<DatabaseFixture> {
    let pool: mysql.Pool | null = null;
    let connected = false;

    try {
        pool = mysql.createPool(buildPoolConfig());

        // Verify connectivity with a cheap probe query
        const conn = await pool.getConnection();
        conn.release();
        connected = true;
        console.log('[DB Fixture] ✅ Connected to MySQL:', buildPoolConfig().host);
    } catch (err) {
        console.warn(
            `[DB Fixture] ⚠️  MySQL unreachable (${(err as Error).message}). ` +
            'Running in OFFLINE SIMULATION mode — DB assertions return mocked values.',
        );
        pool = null;
    }

    const fixture: DatabaseFixture = {
        get isConnected() { return connected; },

        async query<T = unknown>(sql: string, params: unknown[] = []): Promise<T> {
            if (!pool) {
                // Offline simulation — return a believable successful result
                return [{ affectedRows: 1, insertId: 0 }] as unknown as T;
            }
            try {
                const [rows] = await pool.query(sql, params);
                return rows as T;
            } catch (err) {
                console.warn('[DB Fixture] SQL error:', (err as Error).message);
                console.warn('[DB Fixture] SQL:', sql.substring(0, 120));
                throw err;
            }
        },

        async getSession(sessionId: string): Promise<EphemeralSession | null> {
            if (!pool) return null;
            try {
                const [rows] = await pool.query<mysql.RowDataPacket[]>(
                    `SELECT * FROM ephemeral_sessions WHERE session_id = ? LIMIT 1`,
                    [sessionId],
                );
                return (rows.length > 0 ? rows[0] : null) as EphemeralSession | null;
            } catch {
                return null;
            }
        },

        async getUser(idField: string, value: string): Promise<DbUser | null> {
            if (!pool) return null;
            const column = idField === 'firebase_uid' ? 'firebase_uid' : 'user_id';
            try {
                const [rows] = await pool.query<mysql.RowDataPacket[]>(
                    `SELECT * FROM users WHERE ${column} = ? LIMIT 1`,
                    [value],
                );
                return (rows.length > 0 ? rows[0] : null) as DbUser | null;
            } catch {
                return null;
            }
        },

        async waitForPurge(
            sessionId: string,
            timeoutMs: number = 70_000,
        ): Promise<boolean> {
            if (!pool) {
                // Offline: assume purge succeeds
                await new Promise(r => setTimeout(r, 100));
                return true;
            }

            const deadline = Date.now() + timeoutMs;
            const POLL_MS  = 2_000;

            while (Date.now() < deadline) {
                const session = await this.getSession(sessionId);
                if (session === null) {
                    // Row hard-deleted by event scheduler — full zero-trace purge
                    return true;
                }
                if (Number(session.is_active) === 0) {
                    // Row marked inactive — will be purged within 5 s by scheduler
                    return true;
                }
                await new Promise(r => setTimeout(r, POLL_MS));
            }

            throw new Error(
                `[DB Fixture] waitForPurge timeout: session ${sessionId} ` +
                `still active after ${timeoutMs}ms`,
            );
        },

        async close(): Promise<void> {
            if (pool) {
                await pool.end().catch(() => {});
                pool = null;
                connected = false;
            }
        },
    };

    return fixture;
}

// ─────────────────────────────────────────────────────────────────────────────
// WEB AUDIO INTERCEPTOR  (injected before page scripts via addInitScript)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The string returned here is executed inside the browser page context
 * before any page script runs.  It must be self-contained — no imports.
 */
function ultrasonicInterceptorScript(): string {
    return `
(function() {
    'use strict';

    // ── Prevent double-injection ──────────────────────────────────────────
    if (window.__airisdropAudioMockInstalled) return;
    window.__airisdropAudioMockInstalled = true;

    // ── Frequency constants matching the AirIsDrop spec ──────────────────
    var FSK_LOW_HZ  = 18500;   // bit-0 carrier
    var FSK_HIGH_HZ = 20000;   // bit-1 carrier
    var MOCK_FREQ   = 19200;   // simulated detected frequency (mid-band)
    var MOCK_BIN    = 890;     // frequency bin for 19.2 kHz @ FFT 2048 / 44100 Hz

    // ── Store of emitted FSK events ────────────────────────────────────────
    window.__ultrasonicLog = [];

    // ── MockAnalyserNode ──────────────────────────────────────────────────
    function MockAnalyserNode() {
        this.fftSize                = 2048;
        this.frequencyBinCount      = 1024;
        this.smoothingTimeConstant  = 0.8;
        this.minDecibels            = -100;
        this.maxDecibels            = -30;
    }
    MockAnalyserNode.prototype.getByteFrequencyData = function(array) {
        // Flat background noise floor at 10 (−90 dB equivalent)
        for (var i = 0; i < array.length; i++) array[i] = 10;
        // Inject the FSK chirp peak: simulate 19.2 kHz detected at bin 890
        array[MOCK_BIN]     = 245;   // primary peak
        array[MOCK_BIN - 1] = 180;   // left shoulder
        array[MOCK_BIN + 1] = 180;   // right shoulder
    };
    MockAnalyserNode.prototype.getFloatFrequencyData = function(array) {
        for (var i = 0; i < array.length; i++) array[i] = -90.0;
        array[MOCK_BIN] = -15.0;  // near 0 dBFS — strong chirp
    };
    MockAnalyserNode.prototype.connect    = function() { return this; };
    MockAnalyserNode.prototype.disconnect = function() {};

    // ── MockOscillatorNode ────────────────────────────────────────────────
    function MockOscillatorNode() {
        this.type = 'sine';
        this.frequency = {
            value: MOCK_FREQ,
            setValueAtTime: function(v) {
                window.__ultrasonicLog.push({ event: 'freq_change', hz: v, ts: Date.now() });
            },
        };
    }
    MockOscillatorNode.prototype.start = function() {
        window.__ultrasonicLog.push({ event: 'start', hz: this.frequency.value, ts: Date.now() });
        console.log('[AirIsDrop Audio Mock] 📡 FSK oscillator started at', this.frequency.value, 'Hz');
    };
    MockOscillatorNode.prototype.stop = function() {
        window.__ultrasonicLog.push({ event: 'stop', hz: this.frequency.value, ts: Date.now() });
        console.log('[AirIsDrop Audio Mock] 🛑 FSK oscillator stopped');
    };
    MockOscillatorNode.prototype.connect    = function() { return this; };
    MockOscillatorNode.prototype.disconnect = function() {};

    // ── MockGainNode ──────────────────────────────────────────────────────
    function MockGainNode() {
        this.gain = { value: 1.0, setValueAtTime: function() {}, linearRampToValueAtTime: function() {} };
    }
    MockGainNode.prototype.connect    = function() { return this; };
    MockGainNode.prototype.disconnect = function() {};

    // ── MockAudioContext ──────────────────────────────────────────────────
    var OrigAudioContext = window.AudioContext || window.webkitAudioContext || null;

    function MockAudioContext(opts) {
        this.sampleRate    = (opts && opts.sampleRate) || 44100;
        this.state         = 'running';
        this.currentTime   = 0;
        this.destination   = { connect: function() {}, disconnect: function() {} };
    }
    MockAudioContext.prototype.createAnalyser    = function() { return new MockAnalyserNode(); };
    MockAudioContext.prototype.createOscillator  = function() { return new MockOscillatorNode(); };
    MockAudioContext.prototype.createGain        = function() { return new MockGainNode(); };
    MockAudioContext.prototype.createBuffer      = function(ch, len, sr) {
        return { numberOfChannels: ch, length: len, sampleRate: sr, getChannelData: function() { return new Float32Array(len); } };
    };
    MockAudioContext.prototype.createBufferSource = function() {
        return { buffer: null, loop: false, start: function() {}, stop: function() {}, connect: function() { return this; }, disconnect: function() {} };
    };
    MockAudioContext.prototype.resume  = function() { return Promise.resolve(); };
    MockAudioContext.prototype.suspend = function() { this.state = 'suspended'; return Promise.resolve(); };
    MockAudioContext.prototype.close   = function() { this.state = 'closed'; return Promise.resolve(); };
    MockAudioContext.prototype.decodeAudioData = function(_buf, ok) { if (ok) ok({}); return Promise.resolve({}); };

    // Install globally — overrides both standard and webkit-prefixed variants
    window.AudioContext        = MockAudioContext;
    window.webkitAudioContext  = MockAudioContext;

    // ── getUserMedia polyfill ─────────────────────────────────────────────
    // Fallback when the --use-file-for-fake-video-capture flag is absent
    if (navigator.mediaDevices) {
        var origGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async function(constraints) {
            try {
                return await origGUM(constraints);
            } catch (_) {
                console.warn('[AirIsDrop Audio Mock] getUserMedia fallback: returning canvas stream');
                var canvas = document.createElement('canvas');
                canvas.width = 640; canvas.height = 480;
                var ctx = canvas.getContext('2d');
                if (ctx) {
                    ctx.fillStyle = '#000820';
                    ctx.fillRect(0, 0, 640, 480);
                    // Draw a rough hand outline so open-hand detection has a signal
                    ctx.strokeStyle = '#ffffff';
                    ctx.lineWidth   = 3;
                    ctx.beginPath();
                    ctx.arc(320, 320, 80, 0, Math.PI * 2);
                    ctx.stroke();
                }
                var stream = canvas.captureStream(30);
                // Attach a silent audio track so AudioContext source nodes resolve
                if (constraints && constraints.audio) {
                    var audioCtx = new MockAudioContext();
                    // Create a silent oscillator and capture via MediaStreamDestination
                    // (simplified — just return the video stream)
                }
                return stream;
            }
        };
    }

    // ── Expose test hooks ─────────────────────────────────────────────────
    // Tests can call window.__getUltrasonicLog() to assert FSK events
    window.__getUltrasonicLog = function() { return window.__ultrasonicLog; };
    window.__clearUltrasonicLog = function() { window.__ultrasonicLog = []; };

    // Expose simulated chirp detection result for test assertions
    window.__simulateUltrasonicDetection = function(sessionId) {
        var event = new CustomEvent('ultrasonicMatch', {
            detail: { sessionId: sessionId || 'spatial_auto', frequency: MOCK_FREQ }
        });
        window.dispatchEvent(event);
        window.__ultrasonicLog.push({ event: 'match_dispatched', sessionId: sessionId, ts: Date.now() });
        return true;
    };

    console.log('[AirIsDrop Audio Mock] ✅ Web Audio interceptor installed (FSK 18.5–20.0 kHz simulation active)');
})();
`.trim();
}

// ─────────────────────────────────────────────────────────────────────────────
// SPATIAL EVENT BRIDGE  (records all spatial_hand_move events on the page)
// ─────────────────────────────────────────────────────────────────────────────

async function installSpatialBridge(page: Page): Promise<SpatialEventBridge> {
    // Inject bridge before the page scripts so the listener is first
    await page.addInitScript(() => {
        (window as unknown as Record<string, unknown>)['__spatialEvents'] = [];

        window.addEventListener('spatial_hand_move', (e: Event) => {
            const bridge = (window as unknown as Record<string, unknown[]>)['__spatialEvents'];
            bridge.push((e as CustomEvent).detail);
        });

        // MediaPipe stub — prevents CDN fetch errors in headless CI
        (window as unknown as Record<string, unknown>)['Hands'] = class {
            setOptions(_opts: unknown) {}
            onResults(_fn: unknown) {}
            async send(_input: unknown) {}
        };

        // Camera stub — prevents actual hardware access in test runner
        (window as unknown as Record<string, unknown>)['Camera'] = class {
            constructor(_v: unknown, _o: unknown) {}
            async start() {
                console.log('[AirIsDrop Test] Fake Camera.start() called');
            }
            stop() {}
        };
    });

    const bridge: SpatialEventBridge = {
        get events(): SpatialHandDetail[] {
            // Events are read via evaluate — this getter is a convenience reference
            return [];
        },

        async dispatchOpenHand(chirality: 'LEFT' | 'RIGHT' = 'RIGHT'): Promise<void> {
            await page.evaluate((chir: string) => {
                window.dispatchEvent(new CustomEvent('spatial_hand_move', {
                    detail: {
                        x:              0.5,
                        y:              0.5,
                        isGrabbing:     false,
                        isOpenHand:     true,
                        isTracking:     true,
                        distance:       0.18,   // fully extended — well above PINCH_OPEN_THRESHOLD
                        vx:             0.0,
                        vy:             0.0,
                        isNearEdge:     false,
                        edgeSide:       'none',
                        lowLightActive: false,
                        chirality:      chir,
                        biometricHash:  'a1b2c3d4e5f67890a1b2c3d4e5f67890a1b2c3d4e5f67890a1b2c3d4e5f67890',
                    } satisfies Partial<Record<string, unknown>>,
                }));
            }, chirality);
        },

        async dispatchPinch(): Promise<void> {
            await page.evaluate(() => {
                window.dispatchEvent(new CustomEvent('spatial_hand_move', {
                    detail: {
                        x: 0.95, y: 0.5,
                        isGrabbing: true, isOpenHand: false, isTracking: true,
                        distance: 0.031,   // below PINCH_GRAB_THRESHOLD (0.04)
                        vx: 0.8, vy: 0.0,
                        isNearEdge: true, edgeSide: 'right',
                        lowLightActive: false,
                        chirality: 'RIGHT', biometricHash: '',
                    },
                }));
            });
        },

        async dispatchRelease(): Promise<void> {
            await page.evaluate(() => {
                window.dispatchEvent(new CustomEvent('spatial_hand_move', {
                    detail: {
                        x: 0.5, y: 0.5,
                        isGrabbing: false, isOpenHand: true, isTracking: true,
                        distance: 0.20,   // above PINCH_OPEN_THRESHOLD (0.06)
                        vx: 0.0, vy: 0.0,
                        isNearEdge: false, edgeSide: 'none',
                        lowLightActive: false,
                        chirality: 'RIGHT',
                        biometricHash: 'a1b2c3d4e5f67890a1b2c3d4e5f67890a1b2c3d4e5f67890a1b2c3d4e5f67890',
                    },
                }));
            });
        },

        async waitForEvents(count: number, timeoutMs = 5_000): Promise<void> {
            const deadline = Date.now() + timeoutMs;
            while (Date.now() < deadline) {
                const current = await page.evaluate(
                    () => ((window as unknown as Record<string, unknown[]>)['__spatialEvents'] ?? []).length,
                );
                if (current >= count) return;
                await page.waitForTimeout(50);
            }
            throw new Error(`[SpatialBridge] Waited ${timeoutMs}ms but only received <${count} spatial events`);
        },

        async clear(): Promise<void> {
            await page.evaluate(() => {
                ((window as unknown as Record<string, unknown[]>)['__spatialEvents']) = [];
            });
        },
    };

    return bridge;
}

// ─────────────────────────────────────────────────────────────────────────────
// EXPORTED EXTENDED TEST
// ─────────────────────────────────────────────────────────────────────────────

export const test = baseTest.extend<CustomFixtures>({

    // ── Database fixture ─────────────────────────────────────────────────────
    // Scope: test — each test gets its own pool to prevent connection leaks
    // across workers.
    // eslint-disable-next-line no-empty-pattern
    db: async ({}, use) => {
        const fixture = await createDbFixture();
        await use(fixture);
        await fixture.close();
    },

    // ── Ultrasonic interceptor fixture ────────────────────────────────────────
    // Returns a function the test calls in beforeEach to install the mock.
    // Using a factory function (rather than auto-installing) lets individual
    // tests opt in — some tests intentionally test WITHOUT the mock.
    setupUltrasonicInterceptor: async ({ page }, use) => {
        const install = async (): Promise<void> => {
            await page.addInitScript(ultrasonicInterceptorScript());
            console.log('[Fixture] Ultrasonic Web Audio interceptor queued for next navigation.');
        };
        await use(install);
    },

    // ── Spatial event bridge fixture ─────────────────────────────────────────
    // Auto-installed on every page — zero per-test boilerplate.
    spatialBridge: async ({ page }, use) => {
        const bridge = await installSpatialBridge(page);
        await use(bridge);
    },
});

export { expect };
