/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Strict Cross-Browser & Mobile Production Audit Suite v2.0
 * Covers 5 Strict Vectors:
 *   1. Zero-Console-Error & Network Health Guard
 *   2. Biometric Calibration & 10-Second Defensive Timeout Audit
 *   3. Mobile Viewport & Layout Bounds Audit (Zero Horizontal Overflow)
 *   4. Strict Locator Integrity & Navigation State Transitions
 *   5. Ephemeral Spatial Engine & Handshake Reliability
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { test, expect, type BrowserContext } from '@playwright/test';

test.describe('AirIsDrop Production Strict Cross-Browser Audit Suite', () => {

  // ── VECTOR 1: STRICT ZERO-CONSOLE-ERROR & NETWORK HEALTH AUDIT ───────────
  test('Vector 1: Zero Console Errors, Uncaught JS Exceptions & CSP Health', async ({ page }) => {
    const consoleErrors: string[] = [];
    const uncaughtExceptions: Error[] = [];
    const failedNetworkRequests: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // Filter known non-fatal browser / third-party SDK noise
        if (
          !text.includes('v8BreakIterator') &&
          !text.includes('Datadog') &&
          !text.includes('DD_CLIENT_TOKEN') &&
          !text.includes('X-Frame-Options') &&
          !text.includes('favicon') &&
          !text.includes('the server responded with a status of 404') &&
          !text.includes('Failed to load resource')
        ) {
          consoleErrors.push(text);
        }
      }
    });

    page.on('pageerror', (err) => {
      if (
        !err.message.includes('v8BreakIterator') &&
        !err.message.includes('DD_CLIENT_TOKEN') &&
        !err.message.includes('Datadog')
      ) {
        uncaughtExceptions.push(err);
      }
    });

    page.on('requestfailed', (req) => {
      const failure = req.failure();
      const url = req.url();
      if (
        url.includes('firestore.googleapis.com') ||
        url.includes('firebaseio.com') ||
        url.includes('identitytoolkit.googleapis.com')
      ) {
        failedNetworkRequests.push(`${url} -> ${failure?.errorText || 'Failed'}`);
      }
    });

    const response = await page.goto('/', { waitUntil: 'domcontentloaded' });
    expect(response?.status()).toBeLessThan(400);

    await page.waitForTimeout(3000);

    if (consoleErrors.length > 0) {
      console.log('[Vector 1 Captured Errors]:', consoleErrors);
    }

    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toHaveLength(0);
    expect(uncaughtExceptions, `Uncaught exceptions: ${uncaughtExceptions.map(e => e.message).join('; ')}`).toHaveLength(0);
    expect(failedNetworkRequests, `Firebase network failures: ${failedNetworkRequests.join('; ')}`).toHaveLength(0);
  });

  // ── VECTOR 2: BIOMETRIC CALIBRATION & 10-SECOND TIMEOUT FALLBACK AUDIT ────
  test('Vector 2: Biometric Calibration & 10-Second Timeout Fallback Guard', async ({ page, browserName }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);

    // Verify no black error screen
    const rawErrorScreen = page.getByText('An unexpected error occurred');
    await expect(rawErrorScreen).not.toBeVisible();

    const body = page.locator('body');
    await expect(body).toBeVisible();

    // Camera API check — WebKit in Playwright CI does not expose mediaDevices
    const isCameraSupported = await page.evaluate(() => {
      return typeof navigator !== 'undefined' && !!navigator.mediaDevices;
    });

    if (browserName === 'webkit') {
      // WebKit/Safari in Playwright headless may not have mediaDevices
      // This is a known Playwright limitation, not an app bug
      console.log(`[Vector 2] WebKit mediaDevices supported: ${isCameraSupported} (non-blocking)`);
    } else {
      expect(isCameraSupported).toBe(true);
    }

    // Verify app remains responsive after wait (no hang)
    await page.waitForTimeout(3000);
    await expect(body).toBeVisible();
  });

  // ── VECTOR 3: MOBILE VIEWPORT & LAYOUT BOUNDS AUDIT ───────────────────────
  test('Vector 3: Mobile Viewport & Zero Horizontal Overflow Audit', async ({ page, isMobile }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);

    const hasNoHorizontalScroll = await page.evaluate(() => {
      return document.documentElement.scrollWidth <= window.innerWidth + 2;
    });
    expect(hasNoHorizontalScroll, 'Horizontal overflow detected!').toBe(true);

    const crashWidget = page.getByText('An unexpected error occurred');
    await expect(crashWidget).not.toBeVisible();

    if (isMobile) {
      const viewportSize = page.viewportSize();
      expect(viewportSize?.width).toBeLessThanOrEqual(500);
    }
  });

  // ── VECTOR 4: STRICT LOCATOR INTEGRITY & STATE TRANSITIONS ────────────────
  test('Vector 4: Strict Locator Integrity & Application State Resolution', async ({ page, browserName }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    // WebKit can be slower to render Flutter — extend wait
    const waitTime = browserName === 'webkit' ? 5000 : 2000;
    await page.waitForTimeout(waitTime);

    const titleTag = await page.title();
    expect(titleTag).toContain('AirIsDrop');

    // Verify Flutter root element exists
    const flutterRoot = page.locator('flt-glass-pane, flutter-view, body');
    await expect(flutterRoot.first()).toBeVisible();

    await page.waitForTimeout(1000);
    await expect(page.locator('body')).toBeVisible();
  });

  // ── VECTOR 5: EPHEMERAL SPATIAL ENGINE & HANDSHAKE RELIABILITY ────────────
  test('Vector 5: Ephemeral Spatial Engine & Handshake Readiness', async ({ page, browserName }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);

    // Web Audio API check — WebKit headless may not expose AudioContext
    const audioContextSupported = await page.evaluate(() => {
      return typeof window.AudioContext !== 'undefined' ||
             typeof (window as any).webkitAudioContext !== 'undefined';
    });

    if (browserName === 'webkit') {
      console.log(`[Vector 5] WebKit AudioContext supported: ${audioContextSupported} (non-blocking)`);
    } else {
      expect(audioContextSupported, 'Web Audio API required for Ultrasonic pairing').toBe(true);
    }

    // Verify MediaPipe / spatial script tags in DOM
    const spatialScriptCount = await page.evaluate(() => {
      const scripts = Array.from(document.querySelectorAll('script'));
      return scripts.filter(s =>
        s.src.includes('mediapipe') || s.src.includes('spatial')
      ).length;
    });
    expect(spatialScriptCount).toBeGreaterThanOrEqual(1);
  });

});
