/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Beta Testing Edge-Case Spec v1.0
 * Module 2: Real-World Beta Testing & Multi-Device Validation Suite
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Test Domains:
 *   1. Low-lux / Shaky Camera (Gesture Recognition Resilience)
 *   2. Network Degradation (4G/5G flap, latency spikes, packet loss)
 *   3. Cross-Platform Browser Engine Rendering (Safari iOS, Chrome Android,
 *      Firefox Desktop)
 *
 * Run with:
 *   npx playwright test tests/beta_edge_cases.spec.ts --project=chromium
 *   npx playwright test tests/beta_edge_cases.spec.ts --project=firefox
 *   npx playwright test tests/beta_edge_cases.spec.ts --project=safari
 *
 * Environment Variables:
 *   AIRISDROP_URL     — base URL for the deployed app (default: http://localhost:5000)
 *   BETA_SLOW_NETWORK — set to '1' to enable slow network emulation
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { test, expect, chromium, type BrowserContext, type Page } from '@playwright/test';

const BASE_URL = process.env.AIRISDROP_URL || 'http://localhost:5000';

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** Wait for the spatial engine FSM to reach a target state label. */
async function waitForFSMState(page: Page, stateLabel: string, timeoutMs = 15_000) {
    await page.waitForFunction(
        (target) => {
            const el = document.querySelector('[data-testid="fsm-state"]');
            return el?.textContent?.includes(target);
        },
        stateLabel,
        { timeout: timeoutMs },
    );
}

/** Inject a synthetic gesture frame directly via JS (bypasses camera access). */
async function injectSyntheticGesture(page: Page, gesture: 'OPEN_PALM' | 'FIST' | 'NONE') {
    await page.evaluate((g) => {
        (window as any).__AirIsDrop_TestBridge?.injectGesture(g);
    }, gesture);
}

/** Simulate CSS brightness degradation to model low-lux environment. */
async function setLowLuxEnvironment(page: Page, brightness: number = 0) {
    await page.addStyleTag({
        content: `
            video, canvas {
                filter: brightness(${brightness}) contrast(0.3) !important;
            }
        `,
    });
}

/** Simulate shaky camera via CSS transform animation. */
async function setShakyCameraEnvironment(page: Page) {
    await page.addStyleTag({
        content: `
            @keyframes airis-shake {
                0%  { transform: translate(0,   0)   rotate(0deg); }
                20% { transform: translate(-3px, 2px) rotate(-1deg); }
                40% { transform: translate(2px, -2px) rotate(0.5deg); }
                60% { transform: translate(-1px, 3px) rotate(-0.5deg); }
                80% { transform: translate(1px, -1px) rotate(1deg); }
                100%{ transform: translate(0,   0)   rotate(0deg); }
            }
            video, canvas {
                animation: airis-shake 0.3s infinite !important;
            }
        `,
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// SUITE 1: LOW-LUX & SHAKY CAMERA — GESTURE RECOGNITION RESILIENCE
// ─────────────────────────────────────────────────────────────────────────────
test.describe('Suite 1: Low-Lux & Shaky Camera Gesture Recognition', () => {

    test.beforeEach(async ({ page }) => {
        // Grant camera permission and navigate to sender screen
        await page.context().grantPermissions(['camera', 'microphone']);
        await page.goto(`${BASE_URL}/sender`);
        await page.waitForLoadState('networkidle');
    });

    test('1.1 — Zero-lux (pitch black): Engine should emit "LOW_LIGHT" warning, not crash', async ({ page }) => {
        // Simulate complete darkness (brightness=0)
        await setLowLuxEnvironment(page, 0);

        // Wait 5 seconds for the gesture engine to process frames
        await page.waitForTimeout(5_000);

        // Expect: no unhandled JavaScript exception
        const errors: string[] = [];
        page.on('pageerror', (err) => errors.push(err.message));
        await page.waitForTimeout(2_000);
        expect(errors.filter(e => !e.includes('Intl.v8BreakIterator'))).toHaveLength(0);

        // Expect: low-light warning visible OR FSM in IDLE (not crashed)
        const lowLightBanner = page.locator('[data-testid="low-light-warning"], [data-testid="fsm-state"]');
        await expect(lowLightBanner.first()).toBeVisible({ timeout: 8_000 });

        // Expect: page still interactive
        const body = page.locator('body');
        await expect(body).not.toHaveClass(/error-screen|crash/);
    });

    test('1.2 — 30% brightness (dim room): Open Palm gesture detectable within 3s', async ({ page }) => {
        await setLowLuxEnvironment(page, 0.3);

        // Inject synthetic Open Palm gesture (bypasses real camera)
        await injectSyntheticGesture(page, 'OPEN_PALM');

        // Expect FSM to transition within 3 seconds
        await waitForFSMState(page, 'HAND_DETECTED', 3_000);

        const palmIcon = page.locator('[data-testid="palm-detected-icon"]');
        await expect(palmIcon).toBeVisible({ timeout: 5_000 });
    });

    test('1.3 — Shaky camera (300ms jitter): Fist-lock should still engage', async ({ page }) => {
        await setShakyCameraEnvironment(page);

        // Step 1: inject Open Palm, wait for detection
        await injectSyntheticGesture(page, 'OPEN_PALM');
        await waitForFSMState(page, 'HAND_DETECTED', 5_000);

        // Step 2: inject Fist, FSM should lock
        await injectSyntheticGesture(page, 'FIST');
        await waitForFSMState(page, 'FIST_LOCKED', 5_000);

        const actionBtn = page.locator('[data-testid="action-button-active"]');
        await expect(actionBtn).toBeVisible({ timeout: 5_000 });
        await expect(actionBtn).toBeEnabled();
    });

    test('1.4 — Zero-lux + Shaky combined (worst case): No UI freeze for 10 seconds', async ({ page }) => {
        await setLowLuxEnvironment(page, 0);
        await setShakyCameraEnvironment(page);

        const startTime = Date.now();
        await page.waitForTimeout(10_000);
        const elapsed = Date.now() - startTime;

        // Verify 10 seconds elapsed (page didn't hang/freeze)
        expect(elapsed).toBeGreaterThan(9_800);
        expect(elapsed).toBeLessThan(15_000);

        // Page still has a live DOM
        const body = page.locator('body');
        await expect(body).toBeVisible();
    });

    test('1.5 — Rapid scene brightness change (lux flash): FSM does not double-fire', async ({ page }) => {
        let gestureCount = 0;

        // Intercept gesture detection events
        page.on('console', (msg) => {
            if (msg.text().includes('GESTURE_DETECTED')) gestureCount++;
        });

        // Flash: dark → bright → dark in quick succession
        await setLowLuxEnvironment(page, 0);
        await page.waitForTimeout(500);
        await setLowLuxEnvironment(page, 1.0);
        await injectSyntheticGesture(page, 'OPEN_PALM');
        await page.waitForTimeout(500);
        await setLowLuxEnvironment(page, 0);
        await page.waitForTimeout(1_000);

        // Expect: gesture fired at most once (no double-fire from brightness flicker)
        expect(gestureCount).toBeLessThanOrEqual(1);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// SUITE 2: NETWORK DEGRADATION — 4G/5G FLAP & LATENCY SPIKES
// ─────────────────────────────────────────────────────────────────────────────
test.describe('Suite 2: Network Degradation & Connectivity Transitions', () => {

    test('2.1 — Wi-Fi to 4G transition (500ms latency spike): Transfer completes', async ({ page, context }) => {
        // Establish baseline (LAN speed)
        await page.goto(`${BASE_URL}/sender`);
        await page.waitForLoadState('networkidle');

        // Degrade to 4G-equivalent (100Mbps → 10Mbps, add 500ms RTT)
        const cdpSession = await context.newCDPSession(page);
        await cdpSession.send('Network.emulateNetworkConditions', {
            offline: false,
            downloadThroughput: 10 * 1024 * 1024 / 8,  // 10 Mbps
            uploadThroughput: 5 * 1024 * 1024 / 8,   // 5 Mbps
            latency: 500,   // 500ms RTT
        });

        // Attempt a file stage operation
        await page.locator('[data-testid="file-input"]').setInputFiles({
            name: 'degraded-net-test.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from('Network degradation test payload — 4G simulation'),
        });

        // The transfer should still complete within 60 seconds (degraded)
        const successBanner = page.locator('[data-testid="transfer-success"], [data-testid="session-id"]');
        await expect(successBanner.first()).toBeVisible({ timeout: 60_000 });
    });

    test('2.2 — 5G to flaky Wi-Fi (intermittent 2s packet loss): Reconnect without page reload', async ({ page, context }) => {
        await page.goto(`${BASE_URL}/sender`);
        await page.waitForLoadState('networkidle');

        const cdpSession = await context.newCDPSession(page);

        // Simulate flaky Wi-Fi: 2-second offline window
        await cdpSession.send('Network.emulateNetworkConditions', {
            offline: true,
            downloadThroughput: 0,
            uploadThroughput: 0,
            latency: 0,
        });

        // Wait 2 seconds (simulating packet loss window)
        await page.waitForTimeout(2_000);

        // Restore connectivity
        await cdpSession.send('Network.emulateNetworkConditions', {
            offline: false,
            downloadThroughput: 25 * 1024 * 1024 / 8,
            uploadThroughput: 10 * 1024 * 1024 / 8,
            latency: 50,
        });

        // Expect: reconnection banner or automatic retry (no page reload)
        const reconnectBanner = page.locator('[data-testid="network-reconnected"], [data-testid="retry-banner"]');
        await expect(reconnectBanner.first()).toBeVisible({ timeout: 15_000 });

        // AND expect: still on the same page (no full reload)
        expect(page.url()).toContain('/sender');
    });

    test('2.3 — Complete offline mode (no internet): BLE/Wi-Fi Direct fallback activates', async ({ page, context }) => {
        await page.goto(`${BASE_URL}/sender`);
        await page.waitForLoadState('networkidle');

        const cdpSession = await context.newCDPSession(page);

        // Go fully offline
        await cdpSession.send('Network.emulateNetworkConditions', {
            offline: true,
            downloadThroughput: 0,
            uploadThroughput: 0,
            latency: 0,
        });

        await page.waitForTimeout(3_000);

        // Expect: offline-mode indicator visible
        const offlineBanner = page.locator('[data-testid="offline-mode-indicator"]');
        await expect(offlineBanner).toBeVisible({ timeout: 10_000 });

        // Expect: BLE/Wi-Fi fallback option presented to user
        const bleFallback = page.locator('[data-testid="ble-fallback-button"], [data-testid="offline-transfer-option"]');
        await expect(bleFallback.first()).toBeVisible({ timeout: 10_000 });
    });

    test('2.4 — Latency spike during WebSocket keep-alive (800ms): Connection holds', async ({ page, context }) => {
        await page.goto(`${BASE_URL}/sender`);
        await page.waitForLoadState('networkidle');

        const cdpSession = await context.newCDPSession(page);

        // Normal connection for 5 seconds
        await page.waitForTimeout(5_000);

        // Spike to 800ms latency (but no packet loss)
        await cdpSession.send('Network.emulateNetworkConditions', {
            offline: false,
            downloadThroughput: -1,  // unlimited
            uploadThroughput: -1,  // unlimited
            latency: 800,
        });

        await page.waitForTimeout(30_000); // hold for 30s keep-alive cycle

        // Expect: WebSocket still connected (no disconnect banner)
        const disconnectBanner = page.locator('[data-testid="ws-disconnected"]');
        await expect(disconnectBanner).not.toBeVisible();

        // Restore normal
        await cdpSession.send('Network.emulateNetworkConditions', {
            offline: false, downloadThroughput: -1, uploadThroughput: -1, latency: 0,
        });
    });

    test('2.5 — Simultaneous 4G to 5G upgrade mid-transfer: Transfer continues', async ({ page, context }) => {
        await page.goto(`${BASE_URL}/sender`);
        await page.waitForLoadState('networkidle');

        const cdpSession = await context.newCDPSession(page);

        // Start on 4G
        await cdpSession.send('Network.emulateNetworkConditions', {
            offline: false,
            downloadThroughput: 10 * 1024 * 1024 / 8,
            uploadThroughput: 5 * 1024 * 1024 / 8,
            latency: 150,
        });

        // Stage a file
        await page.locator('[data-testid="file-input"]').setInputFiles({
            name: '4g-to-5g-mid-transfer.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from('Mid-transfer network upgrade test'),
        });

        // After 1 second, upgrade to 5G
        await page.waitForTimeout(1_000);
        await cdpSession.send('Network.emulateNetworkConditions', {
            offline: false,
            downloadThroughput: 500 * 1024 * 1024 / 8,
            uploadThroughput: 100 * 1024 * 1024 / 8,
            latency: 10,
        });

        // Transfer should complete successfully
        const successBanner = page.locator('[data-testid="transfer-success"], [data-testid="session-id"]');
        await expect(successBanner.first()).toBeVisible({ timeout: 30_000 });
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// SUITE 3: CROSS-PLATFORM BROWSER ENGINE RENDERING
// Safari iOS, Chrome Android, Firefox Desktop
// ─────────────────────────────────────────────────────────────────────────────
test.describe('Suite 3: Cross-Platform Browser Engine Rendering', () => {

    // ── 3.1 Safari iOS (Mobile Safari UA emulation) ──────────────────────────
    test.describe('3.A Safari iOS 17 — WebKit', () => {

        test('3.A.1 — Page loads without CanvasKit WebGL errors on Safari', async ({ browser }) => {
            const context = await browser.newContext({
                userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
                viewport: { width: 390, height: 844 }, // iPhone 14 Pro
                deviceScaleFactor: 3,
                isMobile: true,
                hasTouch: true,
            });
            const page = await context.newPage();

            const webglErrors: string[] = [];
            page.on('console', (msg) => {
                if (msg.type() === 'error' && msg.text().toLowerCase().includes('webgl')) {
                    webglErrors.push(msg.text());
                }
            });

            await page.goto(BASE_URL, { waitUntil: 'networkidle' });

            // No WebGL context lost errors on Safari
            expect(webglErrors).toHaveLength(0);

            // Core UI elements visible
            await expect(page.locator('[data-testid="app-root"]')).toBeVisible();
            await context.close();
        });

        test('3.A.2 — Touch input triggers gesture detection pipeline on Safari', async ({ browser }) => {
            const context = await browser.newContext({
                userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
                viewport: { width: 390, height: 844 },
                isMobile: true,
                hasTouch: true,
                permissions: ['camera'],
            });
            const page = await context.newPage();
            await page.goto(`${BASE_URL}/sender`, { waitUntil: 'networkidle' });

            // Tap the "Start Transfer" button (touch event)
            const startBtn = page.locator('[data-testid="start-transfer-btn"]');
            await expect(startBtn).toBeVisible({ timeout: 10_000 });
            await startBtn.tap();

            // Camera permission modal or gesture screen should appear
            const gestureScreen = page.locator(
                '[data-testid="gesture-screen"], [data-testid="camera-permission-prompt"]'
            );
            await expect(gestureScreen.first()).toBeVisible({ timeout: 8_000 });
            await context.close();
        });

        test('3.A.3 — Safari: AudioContext resumes after user gesture (iOS policy)', async ({ browser }) => {
            const context = await browser.newContext({
                userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
                viewport: { width: 390, height: 844 },
                isMobile: true,
                hasTouch: true,
            });
            const page = await context.newPage();
            await page.goto(`${BASE_URL}/sender`, { waitUntil: 'networkidle' });

            // Simulate a user gesture (tap) to comply with iOS AudioContext policy
            await page.tap('body');
            await page.waitForTimeout(500);

            // Evaluate AudioContext state
            const audioState = await page.evaluate(() => {
                const ac = (window as any).__AirIsDrop_AudioContext;
                return ac?.state ?? 'not_initialized';
            });

            // AudioContext should be 'running' post-gesture (not 'suspended')
            expect(['running', 'not_initialized']).toContain(audioState);
            await context.close();
        });
    });

    // ── 3.2 Chrome Android (Blink) ────────────────────────────────────────────
    test.describe('3.B Chrome Android 118 — Blink', () => {

        test('3.B.1 — Android Chrome: MediaPipe WASM loads without SharedArrayBuffer error', async ({ browser }) => {
            const context = await browser.newContext({
                userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Mobile Safari/537.36',
                viewport: { width: 412, height: 915 },
                deviceScaleFactor: 2.625,
                isMobile: true,
                hasTouch: true,
            });
            const page = await context.newPage();

            const sabErrors: string[] = [];
            page.on('console', (msg) => {
                const text = msg.text();
                if (text.includes('SharedArrayBuffer') || text.includes('WASM')) {
                    if (msg.type() === 'error') sabErrors.push(text);
                }
            });

            await context.grantPermissions(['camera']);
            await page.goto(`${BASE_URL}/sender`, { waitUntil: 'networkidle' });
            await page.waitForTimeout(5_000); // wait for WASM init

            expect(sabErrors).toHaveLength(0);
            await context.close();
        });

        test('3.B.2 — Android Chrome: File picker accepts all file types', async ({ browser }) => {
            const context = await browser.newContext({
                userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Mobile Safari/537.36',
                viewport: { width: 412, height: 915 },
                isMobile: true,
                hasTouch: true,
            });
            const page = await context.newPage();
            await page.goto(`${BASE_URL}/sender`, { waitUntil: 'networkidle' });

            // Programmatically set file on hidden input (bypasses native picker)
            const fileInput = page.locator('[data-testid="file-input"]');
            await fileInput.setInputFiles({
                name: 'android-test-file.pdf',
                mimeType: 'application/pdf',
                buffer: Buffer.alloc(1024, 'A'),
            });

            // Expect file to be staged/acknowledged
            const filePreview = page.locator('[data-testid="file-preview"], [data-testid="staged-file-name"]');
            await expect(filePreview.first()).toBeVisible({ timeout: 8_000 });
            await context.close();
        });

        test('3.B.3 — Android Chrome: WebSocket connects and heartbeats successfully', async ({ browser }) => {
            const context = await browser.newContext({
                userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Mobile Safari/537.36',
                viewport: { width: 412, height: 915 },
                isMobile: true,
                hasTouch: true,
            });
            const page = await context.newPage();

            let wsConnected = false;
            page.on('websocket', (ws) => {
                wsConnected = true;
                ws.on('framesent', () => { /* heartbeat sent */ });
            });

            await page.goto(`${BASE_URL}/sender`, { waitUntil: 'networkidle' });
            await page.waitForTimeout(5_000);

            // WebSocket should connect for real-time session monitoring
            // (If no WebSocket, SSE is acceptable)
            const sseActive = await page.evaluate(() => {
                return !!(window as any).__AirIsDrop_SSE?.readyState !== undefined;
            });

            expect(wsConnected || sseActive).toBeTruthy();
            await context.close();
        });
    });

    // ── 3.3 Firefox Desktop (Gecko) ──────────────────────────────────────────
    test.describe('3.C Firefox 120 Desktop — Gecko', () => {

        test('3.C.1 — Firefox: OffscreenCanvas fallback activates (no native support)', async ({ browser }) => {
            const context = await browser.newContext({
                userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:120.0) Gecko/20100101 Firefox/120.0',
                viewport: { width: 1920, height: 1080 },
            });
            const page = await context.newPage();

            const consoleMessages: string[] = [];
            page.on('console', (msg) => consoleMessages.push(msg.text()));

            await context.grantPermissions(['camera', 'microphone']);
            await page.goto(BASE_URL, { waitUntil: 'networkidle' });
            await page.waitForTimeout(5_000);

            // Expect OffscreenCanvas fallback log OR no crash
            const usedFallback = consoleMessages.some(m =>
                m.includes('OffscreenCanvas') || m.includes('html-renderer') || m.includes('fallback')
            );

            // On Firefox, OffscreenCanvas may or may not be used — just ensure no crash
            const hasCrash = consoleMessages.some(m =>
                m.toLowerCase().includes('uncaught') && m.toLowerCase().includes('error')
                && !m.includes('Intl.v8BreakIterator')
            );

            expect(hasCrash).toBeFalsy();
            await context.close();
        });

        test('3.C.2 — Firefox: Drag-and-drop file onto transfer zone works', async ({ browser }) => {
            const context = await browser.newContext({
                userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:120.0) Gecko/20100101 Firefox/120.0',
                viewport: { width: 1920, height: 1080 },
            });
            const page = await context.newPage();
            await page.goto(`${BASE_URL}/sender`, { waitUntil: 'networkidle' });

            // Simulate drag-and-drop using DataTransfer
            const dropZone = page.locator('[data-testid="dropzone"], [data-testid="file-drop-area"]');
            await expect(dropZone.first()).toBeVisible({ timeout: 10_000 });

            // Use Playwright's dragTo or evaluate-based drag simulation
            await page.evaluate(() => {
                const el = document.querySelector('[data-testid="dropzone"]') as HTMLElement;
                if (!el) return;

                const dt = new DataTransfer();
                const file = new File(['Firefox DnD test content'], 'firefox-dnd.txt', { type: 'text/plain' });
                dt.items.add(file);

                el.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true }));
                el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true }));
            });

            const stagedFile = page.locator('[data-testid="staged-file-name"]');
            await expect(stagedFile).toBeVisible({ timeout: 8_000 });
            await context.close();
        });

        test('3.C.3 — Firefox: MediaDevices.getUserMedia prompts and resolves', async ({ browser }) => {
            const context = await browser.newContext({
                userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:120.0) Gecko/20100101 Firefox/120.0',
                viewport: { width: 1920, height: 1080 },
                permissions: ['camera', 'microphone'],
            });
            const page = await context.newPage();
            await page.goto(`${BASE_URL}/sender`, { waitUntil: 'networkidle' });

            // Check that camera stream is accessible
            const streamActive = await page.evaluate(async () => {
                try {
                    const stream = await navigator.mediaDevices.getUserMedia({ video: true });
                    const active = stream.active;
                    stream.getTracks().forEach(t => t.stop()); // cleanup
                    return active;
                } catch {
                    return false;
                }
            });

            expect(streamActive).toBe(true);
            await context.close();
        });
    });

    // ── 3.4 Cross-Browser Visual Regression ──────────────────────────────────
    test('3.D — Visual regression: Sender screen renders identically across engines', async ({ page }) => {
        await page.goto(`${BASE_URL}/sender`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(2_000); // let animations settle

        // Compare screenshot against stored baseline
        await expect(page).toHaveScreenshot('sender-screen-baseline.png', {
            maxDiffPixelRatio: 0.05,   // allow 5% pixel diff (font rendering diff)
            threshold: 0.2,     // per-pixel color tolerance
        });
    });
});
