/**
 * ============================================================
 * AirIsDrop — e2e/osi-and-auth-loop-audit.spec.mjs
 * OSI 7-Layer Protocol Audit + Auth Redirect Loop Regression Tests
 * ============================================================
 *
 * Tests:
 *   L1: Dynamic noise floor calibration method exists in ultrasonic.js
 *   L2: TDMA Data Link frame build/parse methods exist in ultrasonic.js
 *   L3: ICE restart logic + getNetworkLayerMetrics in p2p-encrypted.js
 *   L4: bufferedAmountLowThreshold backpressure in p2p-encrypted.js
 *   L5: Redirect loop circuit breaker in auth.js (airisdrop_nav_hops)
 *       signaling-init.js reads sessionStorage first
 *       No redirect loop on landingpage
 *   L6: AES-GCM additionalData + packBinaryFrame in e2e-crypto.js
 *   L7: OSI Stack Inspector renders 7 layers on landingpage.html
 * ============================================================
 */

import { test, expect } from '@playwright/test';
import fs from 'fs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';

// ── L5: Redirect loop regression ──────────────────────────────────────────

test('L5: No redirect loop on landingpage', async ({ page }) => {
  const urlChanges = [];
  page.on('framenavigated', f => {
    if (f === page.mainFrame()) urlChanges.push(f.url());
  });
  await page.goto(BASE + '/landingpage.html', { waitUntil: 'networkidle', timeout: 20000 });
  await page.waitForTimeout(5000);

  console.log('URL changes observed:', urlChanges);

  // At most 1 redirect (initial load counts as 1); >2 means loop
  expect(urlChanges.length).toBeLessThanOrEqual(2);
});

// ── L7: OSI Stack Inspector renders ───────────────────────────────────────

test('L7: OSI Stack Inspector renders on landingpage', async ({ page }) => {
  await page.goto(BASE + '/landingpage.html', { waitUntil: 'networkidle', timeout: 20000 });

  const osiSection = page.locator('#osi-stack-inspector');
  expect(await osiSection.count()).toBe(1);

  const layers = page.locator('#osi-layers-container > div');
  expect(await layers.count()).toBe(7);

  // Click the first layer and confirm detail panel appears
  await layers.first().click();
  const detail = page.locator('#osi-layer-detail');
  await expect(detail).not.toHaveClass(/hidden/);

  const detailTitle = page.locator('#osi-detail-title');
  await expect(detailTitle).not.toBeEmpty();

  console.log('[L7] OSI inspector rendered with 7 layers ✓');
});

// ── L6: AES-GCM AAD + binary frame ────────────────────────────────────────

test('L6: AES-GCM AAD binding exists in e2e-crypto.js', () => {
  const src = fs.readFileSync('public/js/e2e-crypto.js', 'utf8');
  expect(src).toContain('additionalData');
  expect(src).toContain('packBinaryFrame');
  expect(src).toContain('unpackBinaryFrame');
  expect(src).toContain('chunkIndex');
  expect(src).toContain('sessionId');
  expect(src).toContain('getPresentationLayerMetrics');
  console.log('[L6] AES-GCM AAD + binary frame confirmed ✓');
});

// ── L2: TDMA Data Link Frame ──────────────────────────────────────────────

test('L2: TDMA Data Link Frame exists in ultrasonic.js', () => {
  const src = fs.readFileSync('public/js/ultrasonic.js', 'utf8');
  expect(src).toContain('buildDataLinkFrame');
  expect(src).toContain('parseDataLinkFrame');
  expect(src).toContain('SYNC_BYTE');
  expect(src).toContain('getDataLinkMetrics');
  console.log('[L2] Data Link frame confirmed ✓');
});

// ── L1: Dynamic noise floor calibration ───────────────────────────────────

test('L1: Dynamic noise floor calibration exists in ultrasonic.js', () => {
  const src = fs.readFileSync('public/js/ultrasonic.js', 'utf8');
  expect(src).toContain('calibrateNoiseFloor');
  expect(src).toContain('dynamicNoiseFloor');
  expect(src).toContain('_dynamicSnrThreshold');
  expect(src).toContain('SNR_MIN_DB_DEFAULT');
  expect(src).toContain('getPhysicalLayerMetrics');
  console.log('[L1] Dynamic noise floor calibration confirmed ✓');
});

// ── L5: Circuit breaker in auth.js ────────────────────────────────────────

test('L5: Redirect loop circuit breaker exists in auth.js', () => {
  const src = fs.readFileSync('public/js/auth.js', 'utf8');
  expect(src).toContain('airisdrop_nav_hops');
  expect(src).toContain('airisdrop_nav_ts');
  expect(src).toContain('Redirect loop detected');
  expect(src).toContain('auth-loop-recovery-banner');
  console.log('[L5] Auth redirect circuit breaker confirmed ✓');
});

// ── L5: signaling-init.js reads sessionStorage first ─────────────────────

test('L5: signaling-init.js reads sessionStorage before localStorage', () => {
  const src = fs.readFileSync('public/js/signaling-init.js', 'utf8');
  // The updated line must try sessionStorage first
  expect(src).toContain("sessionStorage.getItem('airisdrop_token')");
  // And it should come before the localStorage fallback on the same expression
  const ssIdx = src.indexOf("sessionStorage.getItem('airisdrop_token')");
  const lsIdx = src.indexOf("localStorage.getItem('airisdrop_token')");
  expect(ssIdx).toBeLessThan(lsIdx);
  console.log('[L5] signaling-init.js sessionStorage-first confirmed ✓');
});

// ── L3: ICE restart logic in p2p-encrypted.js ─────────────────────────────

test('L3: ICE restart logic exists in p2p-encrypted.js', () => {
  const src = fs.readFileSync('public/js/p2p-encrypted.js', 'utf8');
  expect(src).toContain('restartIce');
  expect(src).toContain('_iceRestarting');
  expect(src).toContain('getNetworkLayerMetrics');
  console.log('[L3] ICE restart logic confirmed ✓');
});

// ── L4: DataChannel backpressure ──────────────────────────────────────────

test('L4: DataChannel bufferedAmountLowThreshold backpressure exists', () => {
  const src = fs.readFileSync('public/js/p2p-encrypted.js', 'utf8');
  expect(src).toContain('bufferedAmountLowThreshold');
  expect(src).toContain('onbufferedamountlow');
  expect(src).toContain('_sendPaused');
  expect(src).toContain('_resumeSend');
  console.log('[L4] DataChannel backpressure confirmed ✓');
});

// ── L6: app.v8.js Client-Auth Mode fallback ───────────────────────────────

test('L5: app.v8.js Client-Auth Mode fallback exists', () => {
  const src = fs.readFileSync('public/js/app.v8.js', 'utf8');
  expect(src).toContain('_clientAuthMode');
  expect(src).toContain('Client-Auth Mode');
  console.log('[L5] app.v8.js Client-Auth Mode fallback confirmed ✓');
});
