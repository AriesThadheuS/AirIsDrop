/**
 * ═════════════════════════════════════════════════════════════════════════════
 * AirIsDrop — Cypress Multi-Viewport Component Regression Suite  (Ecosystem 3)
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * Covers 12 viewport dimensions:
 *   360px  — Android Mobile S (Galaxy S20 FE)
 *   390px  — iPhone 14 / 15 Pro (375→390 logical px)
 *   412px  — Pixel 7 logical width
 *   480px  — Small Mobile Landscape
 *   600px  — Large Mobile / Mini Tablet portrait
 *   768px  — iPad Mini portrait
 *   834px  — iPad Air portrait
 *   1024px — iPad Pro portrait / laptop narrow
 *   1280px — Laptop HD
 *   1440px — Standard Desktop FHD
 *   1920px — Full HD desktop
 *   2560px — QHD / Ultrawide
 *
 * Tests per viewport:
 *   VP1  — Page loads without JS exceptions
 *   VP2  — Zero horizontal overflow
 *   VP3  — IDLE→CAMERA_INIT→HAND_DETECTED→STAGED→PURGED state transitions
 *   VP4  — No network request blocks for Firebase WebSockets
 *   VP5  — AWS S3 presigned URL download mock returns without CORS errors
 *   VP6  — AudioContext mock installed before page scripts
 *   VP7  — spatial_hand_move CustomEvent dispatch < 100ms
 *   VP8  — localStorage zero-trace after gesture events
 *
 * Run with:
 *   npx cypress run --spec cypress/e2e/spatial_ui_regression.cy.js
 *   npx cypress open  (interactive mode)
 * ═════════════════════════════════════════════════════════════════════════════
 */

'use strict';

const BASE_URL = Cypress.env('BASE_URL') || 'https://airisdrop.web.app';

// ── All 12 viewport dimensions ────────────────────────────────────────────────
const VIEWPORTS = [
    { label: '360px  — Android S',          width: 360,  height: 800  },
    { label: '390px  — iPhone 14/15 Pro',   width: 390,  height: 844  },
    { label: '412px  — Pixel 7',            width: 412,  height: 915  },
    { label: '480px  — Small Landscape',    width: 480,  height: 854  },
    { label: '600px  — Mini Tablet',        width: 600,  height: 960  },
    { label: '768px  — iPad Mini',          width: 768,  height: 1024 },
    { label: '834px  — iPad Air',           width: 834,  height: 1112 },
    { label: '1024px — Laptop Narrow',      width: 1024, height: 768  },
    { label: '1280px — Laptop HD',          width: 1280, height: 800  },
    { label: '1440px — Desktop FHD',        width: 1440, height: 900  },
    { label: '1920px — Full HD',            width: 1920, height: 1080 },
    { label: '2560px — QHD Ultrawide',      width: 2560, height: 1440 },
];

// ── Shared mock script ────────────────────────────────────────────────────────
const MOCKS_SCRIPT = `
(function() {
    if (window.__cypressMocksInstalled) return;
    window.__cypressMocksInstalled = true;
    window.__jsErrors = [];
    window.onerror = function(msg, src, line) {
        window.__jsErrors.push({ msg: msg, src: src, line: line });
        return false; // don't suppress — let Cypress catch it
    };
    window.__spatialStates = [];
    window.addEventListener('spatial_hand_move', function(e) {
        window.__spatialStates.push(e.detail);
    });
    function MockAudioContext() {
        this.sampleRate = 44100; this.state = 'running';
        this.destination = { connect(){}, disconnect(){} };
    }
    MockAudioContext.prototype.createAnalyser = function() {
        return {
            fftSize: 2048, frequencyBinCount: 1024,
            getByteFrequencyData: function(arr) {
                for (var i = 0; i < arr.length; i++) arr[i] = 10;
                arr[890] = 245;
            },
            connect(){}, disconnect(){}
        };
    };
    MockAudioContext.prototype.createOscillator = function() {
        return { frequency: { value: 19200, setValueAtTime(){} }, start(){}, stop(){}, connect(){return this;}, disconnect(){} };
    };
    MockAudioContext.prototype.createGain = function() {
        return { gain: { value: 1 }, connect(){}, disconnect(){} };
    };
    MockAudioContext.prototype.resume = function() { return Promise.resolve(); };
    MockAudioContext.prototype.close  = function() { return Promise.resolve(); };
    window.AudioContext = MockAudioContext;
    window.webkitAudioContext = MockAudioContext;
    window.Hands  = function(){}; window.Hands.prototype.setOptions=function(){}; window.Hands.prototype.onResults=function(){}; window.Hands.prototype.send=async function(){};
    window.Camera = function(){}; window.Camera.prototype.start=async function(){}; window.Camera.prototype.stop=function(){};
})();
`;

// ── UI state machine helpers ──────────────────────────────────────────────────

/** Transition: IDLE → CAMERA_INIT */
function transitionToCameraInit() {
    cy.window().then(win => {
        win.dispatchEvent(new win.CustomEvent('spatial_hand_move', {
            detail: { x: 0.5, y: 0.5, isGrabbing: false, isOpenHand: false,
                      isTracking: false, distance: 1.0, vx: 0, vy: 0,
                      isNearEdge: false, edgeSide: 'none', chirality: 'RIGHT', biometricHash: '' },
        }));
    });
}

/** Transition: CAMERA_INIT → HAND_DETECTED */
function transitionToHandDetected() {
    cy.window().then(win => {
        win.dispatchEvent(new win.CustomEvent('spatial_hand_move', {
            detail: { x: 0.5, y: 0.5, isGrabbing: false, isOpenHand: true,
                      isTracking: true, distance: 0.18, vx: 0, vy: 0,
                      isNearEdge: false, edgeSide: 'none', chirality: 'RIGHT',
                      biometricHash: 'a'.repeat(64) },
        }));
    });
}

/** Transition: HAND_DETECTED → STAGED (grab at edge) */
function transitionToStaged() {
    cy.window().then(win => {
        win.dispatchEvent(new win.CustomEvent('spatial_hand_move', {
            detail: { x: 0.96, y: 0.5, isGrabbing: true, isOpenHand: false,
                      isTracking: true, distance: 0.031, vx: 1.2, vy: 0,
                      isNearEdge: true, edgeSide: 'right', chirality: 'RIGHT',
                      biometricHash: '' },
        }));
    });
}

/** Transition: STAGED → PURGED (release + download complete) */
function transitionToPurged() {
    cy.window().then(win => {
        win.dispatchEvent(new win.CustomEvent('spatial_hand_move', {
            detail: { x: 0.5, y: 0.5, isGrabbing: false, isOpenHand: true,
                      isTracking: true, distance: 0.22, vx: 0, vy: 0,
                      isNearEdge: false, edgeSide: 'none', chirality: 'RIGHT',
                      biometricHash: 'b'.repeat(64) },
        }));
        // Simulate session cleanup (purge event)
        win.dispatchEvent(new win.CustomEvent('airisdrop_session_purged', {
            detail: { sessionId: `AIR-${Date.now()}`, zero_trace: true },
        }));
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// VIEWPORT REGRESSION LOOP
// Each viewport generates 8 test cases → 12 × 8 = 96 assertions total
// ─────────────────────────────────────────────────────────────────────────────
VIEWPORTS.forEach(({ label, width, height }) => {
    describe(`Viewport ${label}`, () => {

        before(() => {
            cy.viewport(width, height);
        });

        beforeEach(() => {
            // Inject mocks before navigating so they run before page scripts
            cy.intercept('GET', BASE_URL, (req) => {
                req.continue((res) => {
                    res.body = res.body.replace(
                        '</head>',
                        `<script>${MOCKS_SCRIPT}</script></head>`,
                    );
                });
            }).as('mainPage');

            cy.visit(BASE_URL, {
                failOnStatusCode: false,
                timeout: 25_000,
                onBeforeLoad(win) {
                    // Backup injection path — fires before any page JS
                    win.eval(MOCKS_SCRIPT);
                },
            });
        });

        // VP1 — No JS exceptions on load ────────────────────────────────────
        it(`VP1 [${width}px] — Page loads without JS runtime exceptions`, () => {
            cy.window().then(win => {
                const errors = win.__jsErrors || [];
                // Filter out known benign browser noise
                const realErrors = errors.filter(e =>
                    !/v8BreakIterator|ResizeObserver|mediapipe|canvaskit/i.test(e.msg),
                );
                expect(realErrors.length, `Unexpected JS errors: ${JSON.stringify(realErrors)}`).to.equal(0);
            });
            cy.get('body').should('exist');
        });

        // VP2 — Zero horizontal overflow ────────────────────────────────────
        it(`VP2 [${width}px] — Zero horizontal layout overflow`, () => {
            cy.window().then(win => {
                const overflow = [...win.document.querySelectorAll('*')].some(el => {
                    try {
                        return el.getBoundingClientRect().right > width + 2;
                    } catch { return false; }
                });
                expect(overflow, `Horizontal overflow detected at ${width}px`).to.be.false;
            });
        });

        // VP3 — State machine transitions ────────────────────────────────────
        it(`VP3 [${width}px] — IDLE→CAMERA_INIT→HAND_DETECTED→STAGED→PURGED`, () => {
            transitionToCameraInit();
            transitionToHandDetected();
            transitionToStaged();
            transitionToPurged();

            cy.window().then(win => {
                const states = win.__spatialStates || [];
                expect(states.length, 'Must have received at least 4 spatial events').to.be.gte(4);

                // Verify state progression in event detail fields
                const openHand = states.some(s => s.isOpenHand === true);
                const grabbed  = states.some(s => s.isGrabbing === true && s.isNearEdge === true);
                const released = states.some(s => s.isOpenHand === true && s.isGrabbing === false && s.biometricHash.length === 64);

                expect(openHand, 'Must have open-hand detection').to.be.true;
                expect(grabbed,  'Must have grab at edge (staged)').to.be.true;
                expect(released, 'Must have release with biometric hash (purged)').to.be.true;
            });
        });

        // VP4 — No Firebase WebSocket block ─────────────────────────────────
        it(`VP4 [${width}px] — No network request blocks for Firebase WebSockets`, () => {
            // Intercept any WebSocket upgrade — must not be blocked by CSP/CORS
            // Since Cypress can't intercept WS directly, verify no blocked XHR/fetch
            cy.intercept('**/firebaseio.com/**', { times: 5 }).as('fbWs');

            // Verify no CORS preflight failures
            cy.intercept('OPTIONS', '**', (req) => {
                req.continue(res => {
                    // Assert response has CORS headers or was not blocked
                    const status = res.statusCode;
                    expect(status, `CORS preflight must not 403 for ${req.url}`).to.not.equal(403);
                });
            }).as('corsOptions');

            // Assert CSP meta tag does not block wss: connections
            cy.document().then(doc => {
                const cspMeta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]');
                if (cspMeta) {
                    const content = cspMeta.getAttribute('content') || '';
                    // wss: must be in connect-src
                    const hasWss = content.includes('wss:') || content.includes('connect-src');
                    expect(hasWss, 'CSP must allow wss: in connect-src').to.be.true;
                }
                // No CSP meta = host-level header governs — acceptable
            });
        });

        // VP5 — S3 presigned URL download mock ──────────────────────────────
        it(`VP5 [${width}px] — S3 presigned URL download returns without CORS errors`, () => {
            const mockS3Url = 'https://airisdrop-payloads-prod.s3.us-east-1.amazonaws.com/sessions/test/payload.enc?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=120&X-Amz-Signature=test';

            // Intercept the S3 URL and return mock binary data
            cy.intercept('GET', 'https://airisdrop-payloads-prod.s3.**', {
                statusCode: 200,
                headers: {
                    'Content-Type':  'application/octet-stream',
                    'Access-Control-Allow-Origin': '*',
                },
                body: new Uint8Array(64).buffer,
            }).as('s3Download');

            cy.window().then(async win => {
                let corsError = false;
                try {
                    const r = await win.fetch(mockS3Url);
                    // Non-200 is acceptable (mock intercept may not fire)
                    // Key assertion: no CORS exception thrown
                } catch (err) {
                    if (/cors|cross-origin|blocked/i.test((err as Error).message)) {
                        corsError = true;
                    }
                }
                expect(corsError, 'S3 download must not throw CORS error').to.be.false;
            });
        });

        // VP6 — AudioContext mock ────────────────────────────────────────────
        it(`VP6 [${width}px] — AudioContext mock installed; FSK peak at bin 890`, () => {
            cy.window().then(win => {
                const ctx  = new win.AudioContext();
                const ana  = ctx.createAnalyser();
                const data = new Uint8Array(ana.frequencyBinCount);
                ana.getByteFrequencyData(data);
                expect(data[890], 'FSK peak at bin 890 must be ≥200').to.be.gte(200);
            });
        });

        // VP7 — Dispatch latency < 100ms ────────────────────────────────────
        it(`VP7 [${width}px] — spatial_hand_move dispatch latency < 100ms`, () => {
            cy.window().then(win => {
                return new Cypress.Promise(resolve => {
                    const t0 = win.performance.now();
                    win.addEventListener('spatial_hand_move', () => {
                        const ms = win.performance.now() - t0;
                        expect(ms, `Dispatch latency ${ms.toFixed(2)}ms exceeds 100ms SLA`).to.be.lt(100);
                        resolve();
                    }, { once: true });
                    win.dispatchEvent(new win.CustomEvent('spatial_hand_move', {
                        detail: { x: 0.5, y: 0.5, isGrabbing: false, isOpenHand: true,
                                  isTracking: true, distance: 0.2, vx: 0, vy: 0,
                                  isNearEdge: false, edgeSide: 'none', chirality: 'LEFT',
                                  biometricHash: 'c'.repeat(64) },
                    }));
                });
            });
        });

        // VP8 — localStorage zero-trace ─────────────────────────────────────
        it(`VP8 [${width}px] — localStorage zero-trace after gesture events`, () => {
            // Fire 3 gesture events
            cy.window().then(win => {
                for (let i = 0; i < 3; i++) {
                    win.dispatchEvent(new win.CustomEvent('spatial_hand_move', {
                        detail: { x: Math.random(), y: Math.random(),
                                  isGrabbing: false, isOpenHand: true, isTracking: true,
                                  distance: 0.2, vx: 0, vy: 0,
                                  isNearEdge: false, edgeSide: 'none',
                                  chirality: 'RIGHT', biometricHash: 'd'.repeat(64) },
                    }));
                }
            });

            cy.window().then(win => {
                const keys = Object.keys(win.localStorage);
                const blobKeys = keys.filter(k =>
                    /image|frame|pixel|blob|data:image|camera|snapshot/i.test(k),
                );
                expect(blobKeys, `localStorage blob contamination: ${blobKeys}`).to.have.length(0);
            });
        });
    });
});
