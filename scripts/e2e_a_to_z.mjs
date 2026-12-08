/**
 * AirIsDrop — Full A-to-Z Playwright E2E Test Suite (Sender <-> Receiver)
 * -----------------------------------------------------------------------
 * Exercises:
 *   1. Live Signup & App Page DOM Inspection (2 isolated browser contexts)
 *   2. Form Validation + Distinct Sender/Receiver Signup & Auth/Session Verification
 *   3. Camera Permissions, Fake Media Stream, Biometric Consent, Enrollment & Verification
 *   4. Sender -> Receiver Encrypted P2P File/Image Transfer & Integrity Verification
 *   5. Console, Network, and Screenshot Artifact Capture (with secret/token redaction)
 *
 * Usage:
 *   node scripts/e2e_a_to_z.mjs [--base-url=https://airisdrop.web.app] [--route-fix]
 */

import http from 'http';
import { chromium } from 'playwright';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const args = process.argv.slice(2);
const baseUrlArg = args.find((a) => a.startsWith('--base-url='));
const USE_LOCAL = args.includes('--local');
let BASE_URL = (baseUrlArg ? baseUrlArg.split('=')[1] : 'https://airisdrop.web.app').replace(/\/+$/, '');
const APPLY_ROUTE_FIX = args.includes('--route-fix');
const LIVE_BACKEND = 'https://airisdrop.onrender.com';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function startLocalStaticServer(publicDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      let filePath = path.join(publicDir, reqPath === '/' ? 'landingpage.html' : reqPath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        if (fs.existsSync(filePath + '.html')) filePath += '.html';
        else filePath = path.join(publicDir, 'landingpage.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

const DEFAULT_TEST_IMAGE =
  'C:/Users/Aries/.gemini/antigravity/brain/83596d9e-ace0-414e-9a0a-bb74956e070a/.user_uploaded/media_1796626441267_1ca5bb6e.jpg';

const ARTIFACT_DIR = path.resolve('test-results/e2e-a-to-z');
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

function redact(str) {
  if (!str) return '';
  return String(str)
    .replace(/Bearer\s+[A-Za-z0-9\-_.]+/gi, 'Bearer [REDACTED]')
    .replace(/"(token|password|encryptionKey|idToken)"\s*:\s*"[^"]*"/gi, '"$1":"[REDACTED]"');
}

function makeSyntheticLandmarks(seedOffset = 0, closedFist = false) {
  // 21 MediaPipe hand landmarks (wrist=0, thumb=1..4, index=5..8, middle=9..12, ring=13..16, pinky=17..20)
  const base = [];
  for (let i = 0; i < 21; i++) {
    const fingerIdx = Math.floor((i - 1) / 4);
    const jointIdx = (i - 1) % 4;
    if (i === 0) {
      base.push({ x: 0.5 + seedOffset * 0.01, y: 0.85, z: 0 });
    } else {
      const spreadX = (fingerIdx - 2) * 0.08;
      const tipY = closedFist ? 0.62 + jointIdx * 0.02 : 0.72 - jointIdx * 0.12;
      base.push({
        x: 0.5 + spreadX + seedOffset * 0.005 + jointIdx * 0.002,
        y: tipY + seedOffset * 0.003,
        z: -0.02 * jointIdx,
      });
    }
  }
  return base;
}

function attachListeners(page, label, logs) {
  page.on('console', (msg) => {
    const type = msg.type();
    if (type === 'error' || type === 'warning') {
      logs.console.push(`[${label}][${type}] ${redact(msg.text())}`);
    }
  });
  page.on('pageerror', (err) => {
    logs.pageErrors.push(`[${label}] ${redact(err.message)}`);
  });
  page.on('requestfailed', (req) => {
    logs.networkErrors.push(`[${label}][FAILED] ${req.method()} ${req.url()} -> ${req.failure()?.errorText || 'unknown'}`);
  });
  page.on('response', async (res) => {
    const status = res.status();
    if (status >= 400) {
      let detail = '';
      if (status >= 500) {
        try {
          detail = ' :: ' + redact((await res.text()).slice(0, 200));
        } catch (_) {}
      }
      logs.networkErrors.push(`[${label}][HTTP ${status}] ${res.request().method()} ${res.url()}${detail}`);
    }
  });
}

async function applyApiRouteFix(context) {
  if (!APPLY_ROUTE_FIX) return;
  const localOverrides = {
    '/js/api-config.js': path.resolve('public/js/api-config.js'),
    '/js/app.v8.js': path.resolve('public/js/app.v8.js'),
    '/js/hand_tracking.js': path.resolve('public/js/hand_tracking.js'),
    '/js/plan-badge-display.js': path.resolve('public/js/plan-badge-display.js'),
    '/sender.html': path.resolve('public/sender.html'),
    '/sender': path.resolve('public/sender.html'),
    '/signup.html': path.resolve('public/signup.html'),
    '/signup': path.resolve('public/signup.html'),
  };
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('https://airisdrop-1.onrender.com')) {
      const fixedUrl = url.replace('https://airisdrop-1.onrender.com', LIVE_BACKEND);
      return route.continue({ url: fixedUrl });
    }
    if (url.startsWith(`${BASE_URL}/api/`)) {
      const fixedUrl = url.replace(BASE_URL, LIVE_BACKEND);
      return route.continue({ url: fixedUrl });
    }
    if (url.startsWith(BASE_URL)) {
      const reqPath = url.slice(BASE_URL.length).split('?')[0];
      if (localOverrides[reqPath] && fs.existsSync(localOverrides[reqPath])) {
        const contentType = reqPath.endsWith('.js')
          ? 'application/javascript; charset=utf-8'
          : 'text/html; charset=utf-8';
        return route.fulfill({
          status: 200,
          contentType,
          body: fs.readFileSync(localOverrides[reqPath]),
        });
      }
    }
    return route.continue();
  });
}

async function inspectSignupDom(page) {
  return page.evaluate(() => {
    const form = document.querySelector('#signup-form');
    const inputs = Array.from(document.querySelectorAll('#signup-form input')).map((el) => ({
      id: el.id,
      name: el.name,
      type: el.type,
      required: el.required,
      placeholder: el.placeholder,
    }));
    const labels = Array.from(document.querySelectorAll('#signup-form label')).map((el) => el.textContent.trim());
    const buttons = Array.from(document.querySelectorAll('#signup-form button')).map((el) => ({
      id: el.id,
      type: el.type,
      text: el.innerText.trim(),
    }));
    return { hasForm: !!form, inputs, labels, buttons };
  });
}

async function signupUser(page, label, user, testValidation, logs) {
  await page.goto(`${BASE_URL}/signup.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('#signup-form', { timeout: 15000 });

  if (testValidation) {
    // 1. Empty submit
    await page.click('#btn-signup');
    const emptyErr = await page.locator('#signup-error-text').textContent();
    logs.steps.push(`[${label}] Empty form validation: "${emptyErr?.trim()}"`);

    // 2. Mismatched passwords
    await page.fill('#signup-username', user.username);
    await page.fill('#signup-email', user.email);
    await page.fill('#signup-password', user.password);
    await page.fill('#signup-confirm', 'DifferentPass!99');
    await page.click('#btn-signup');
    const mismatchErr = await page.locator('#signup-error-text').textContent();
    logs.steps.push(`[${label}] Password mismatch validation: "${mismatchErr?.trim()}"`);
  }

  // Valid signup
  await page.fill('#signup-username', user.username);
  await page.fill('#signup-email', user.email);
  await page.fill('#signup-password', user.password);
  await page.fill('#signup-confirm', user.password);

  // Wait for Firebase SDK to initialize if present
  await page.waitForFunction(() => !!window.firebaseAuth, { timeout: 15000 }).catch(() => {});
  await page.screenshot({ path: path.join(ARTIFACT_DIR, `${label}-signup-filled.png`) });

  const [navResult] = await Promise.all([
    page.waitForURL(/dashboard\.html|sender\.html/, { timeout: 35000 }).catch(() => 'timeout'),
    page.click('#btn-signup'),
  ]);

  const errVisible = await page.locator('#signup-error').isVisible().catch(() => false);
  const errText = errVisible ? await page.locator('#signup-error-text').textContent() : '';

  const sessionState = await page.evaluate(() => ({
    url: window.location.href,
    hasToken: !!(sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token')),
    hasUser: !!(sessionStorage.getItem('airisdrop_user') || localStorage.getItem('airisdrop_user')),
  }));

  logs.steps.push(
    `[${label}] Signup result -> nav=${navResult === undefined ? 'ok' : navResult}, url=${sessionState.url}, hasToken=${sessionState.hasToken}, err="${errText?.trim()}"`
  );
  await page.screenshot({ path: path.join(ARTIFACT_DIR, `${label}-post-signup.png`) });
  return sessionState;
}

async function enrollBiometrics(page, label, seedOffset, logs) {
  await page.goto(`${BASE_URL}/hand-registration.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('#btn-camera-mode', { timeout: 15000 });

  // Click Live Camera mode -> triggers Biometric Consent Modal
  await page.click('#btn-camera-mode');
  const modalVisible = await page.locator('#biometric-consent-modal').isVisible().catch(() => false);
  logs.steps.push(`[${label}] Biometric consent modal visible: ${modalVisible}`);

  if (modalVisible) {
    // Verify button is disabled before checkbox
    const btnDisabledBefore = await page.locator('#biometric-consent-accept').isDisabled();
    await page.check('#biometric-consent-checkbox');
    const btnDisabledAfter = await page.locator('#biometric-consent-accept').isDisabled();
    logs.steps.push(`[${label}] Consent accept disabled before=${btnDisabledBefore}, after=${btnDisabledAfter}`);
    await page.click('#biometric-consent-accept');
  }

  // Wait for camera container & video stream
  await page.waitForSelector('#camera-container:not(.hidden)', { timeout: 15000 });
  await page.waitForTimeout(2000);

  const cameraState = await page.evaluate(() => {
    const video = document.getElementById('bio-video');
    const stream = video?.srcObject;
    const tracks = stream ? stream.getVideoTracks().map((t) => ({ label: t.label, readyState: t.readyState })) : [];
    return {
      hasVideoEl: !!video,
      hasStream: !!stream,
      tracks,
      hasHandTracking: !!window.HandTracking,
    };
  });
  logs.steps.push(`[${label}] Camera state: ${JSON.stringify(cameraState)}`);
  await page.screenshot({ path: path.join(ARTIFACT_DIR, `${label}-camera-active.png`) });

  // Inject deterministic unique hand landmarks (Open Hand + Closed Fist), verify match/mismatch, and save
  const openLandmarks = makeSyntheticLandmarks(seedOffset, false);
  const closedLandmarks = makeSyntheticLandmarks(seedOffset, true);
  const wrongLandmarks = makeSyntheticLandmarks(seedOffset + 40, true);

  const enrollResult = await page.evaluate(async ({ openL, closedL, wrongL }) => {
    try {
      if (window.HandTracking) {
        window.HandTracking.startEnrollment();
        window.HandTracking.setEnrolledLandmarks(openL, closedL);
        const matchCheck = window.HandTracking.verifyGesture('open_hand', openL);
        const mismatchCheck = window.HandTracking.verifyGesture('open_hand', wrongL);
        const res = await window.HandTracking.saveBiometrics();
        return {
          ok: true,
          uniqueId: res?.uniqueId || sessionStorage.getItem('airisdrop_biometric_id'),
          matchCheck,
          mismatchCheck,
        };
      }
      return { ok: false, error: 'window.HandTracking missing' };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }, { openL: openLandmarks, closedL: closedLandmarks, wrongL: wrongLandmarks });

  logs.steps.push(`[${label}] Biometric save result: ${JSON.stringify(enrollResult)}`);
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(ARTIFACT_DIR, `${label}-biometrics-saved.png`) });
  return { enrollResult, openLandmarks, closedLandmarks };
}

async function main() {
  let localServer = null;
  if (USE_LOCAL) {
    localServer = await startLocalStaticServer(path.resolve('public'));
    BASE_URL = localServer.url;
  }
  const ts = Date.now();
  const senderUser = {
    username: `qa_sender_${ts}`,
    email: `qa_sender_${ts}@airisdrop-test.example`,
    password: `QaPass!${ts}A`,
  };
  const receiverUser = {
    username: `qa_receiver_${ts}`,
    email: `qa_receiver_${ts}@airisdrop-test.example`,
    password: `QaPass!${ts}B`,
  };

  const logs = {
    baseUrl: BASE_URL,
    applyRouteFix: APPLY_ROUTE_FIX,
    steps: [],
    console: [],
    pageErrors: [],
    networkErrors: [],
  };

  // Prepare test image
  let testImagePath = DEFAULT_TEST_IMAGE;
  if (!fs.existsSync(testImagePath)) {
    testImagePath = path.join(ARTIFACT_DIR, 'synthetic-test-payload.png');
    // Minimal 1x1 PNG
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    fs.writeFileSync(testImagePath, Buffer.from(pngBase64, 'base64'));
  }
  const sourceBytes = fs.readFileSync(testImagePath);
  const sourceSha256 = crypto.createHash('sha256').update(sourceBytes).digest('hex');
  logs.steps.push(`Test payload: ${path.basename(testImagePath)} (${sourceBytes.length} bytes, sha256=${sourceSha256.slice(0, 16)}...)`);

  const browser = await chromium.launch({
    headless: true,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--no-sandbox',
    ],
  });

  const senderContext = await browser.newContext({
    permissions: ['camera', 'microphone'],
    viewport: { width: 1366, height: 860 },
  });
  const receiverContext = await browser.newContext({
    permissions: ['camera', 'microphone'],
    acceptDownloads: true,
    viewport: { width: 1366, height: 860 },
  });

  await applyApiRouteFix(senderContext);
  await applyApiRouteFix(receiverContext);

  const senderPage = await senderContext.newPage();
  const receiverPage = await receiverContext.newPage();
  attachListeners(senderPage, 'SENDER', logs);
  attachListeners(receiverPage, 'RECEIVER', logs);

  try {
    // 1. Inspect Signup DOM
    await senderPage.goto(`${BASE_URL}/signup.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const signupDom = await inspectSignupDom(senderPage);
    logs.steps.push(`[INSPECT] Signup DOM: ${JSON.stringify(signupDom)}`);

    // 2. Sign up Sender & Receiver
    const sAuth = await signupUser(senderPage, 'sender', senderUser, true, logs);
    const rAuth = await signupUser(receiverPage, 'receiver', receiverUser, false, logs);

    if (!sAuth.hasToken || !rAuth.hasToken) {
      throw new Error(`Auth failed: senderToken=${sAuth.hasToken}, receiverToken=${rAuth.hasToken}`);
    }

    // 3. Biometric Enrollment (distinct seed offsets for Sender vs Receiver)
    const sBio = await enrollBiometrics(senderPage, 'sender', 1, logs);
    const rBio = await enrollBiometrics(receiverPage, 'receiver', 5, logs);

    if (!sBio.enrollResult.ok || !rBio.enrollResult.ok) {
      throw new Error(`Biometric enrollment failed: sender=${JSON.stringify(sBio.enrollResult)}, receiver=${JSON.stringify(rBio.enrollResult)}`);
    }

    // 4. Navigate to Sender & Receiver pages
    await Promise.all([
      senderPage.goto(`${BASE_URL}/sender.html`, { waitUntil: 'domcontentloaded', timeout: 30000 }),
      receiverPage.goto(`${BASE_URL}/receiver.html`, { waitUntil: 'domcontentloaded', timeout: 30000 }),
    ]);

    await senderPage.waitForSelector('#file-input', { state: 'attached', timeout: 15000 });
    await receiverPage.waitForSelector('#radar-status-text', { timeout: 15000 });
    await senderPage.waitForTimeout(2500); // Allow Socket.io signaling to connect

    // Upload test image on Sender
    await senderPage.setInputFiles('#file-input', testImagePath);
    const queueCount = await senderPage.locator('#queue-count').textContent();
    logs.steps.push(`[SENDER] Staged file count: ${queueCount}`);
    await senderPage.screenshot({ path: path.join(ARTIFACT_DIR, 'sender-file-staged.png') });

    // Trigger Hand Grab (dispatch closed_fist gesture with enrolled landmarks)
    await senderPage.click('#hand-grab-btn');
    await senderPage.evaluate((closedL) => {
      window.dispatchEvent(
        new CustomEvent('handGesture', {
          detail: { gesture: 'closed_fist', landmarks: closedL, hash: 'e2e_grab_verified' },
        })
      );
    }, sBio.closedLandmarks);

    // Wait for Receiver to detect incoming payload
    const incomingVisible = await receiverPage
      .waitForSelector('#incoming-request-panel:not(.hidden)', { timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    logs.steps.push(`[RECEIVER] Incoming request panel visible: ${incomingVisible}`);
    await receiverPage.screenshot({ path: path.join(ARTIFACT_DIR, 'receiver-incoming-panel.png') });

    if (incomingVisible) {
      const downloadPromise = receiverPage.waitForEvent('download', { timeout: 30000 }).catch(() => null);
      await receiverPage.click('#accept-transfer-btn');

      // Wait for transfer completion on both sides
      await receiverPage.waitForFunction(
        () => document.getElementById('transfer-status-label')?.textContent?.includes('COMPLETE'),
        { timeout: 35000 }
      ).catch(() => {});

      const download = await downloadPromise;
      if (download) {
        const dlPath = path.join(ARTIFACT_DIR, `received-${download.suggestedFilename()}`);
        await download.saveAs(dlPath);
        const dlBytes = fs.readFileSync(dlPath);
        const dlSha256 = crypto.createHash('sha256').update(dlBytes).digest('hex');
        logs.steps.push(
          `[INTEGRITY] Downloaded ${download.suggestedFilename()} (${dlBytes.length} bytes), sha256 match=${dlSha256 === sourceSha256}`
        );
      } else {
        const rxStatus = await receiverPage.locator('#transfer-status-label').textContent();
        const rxPct = await receiverPage.locator('#transfer-pct').textContent();
        logs.steps.push(`[RECEIVER] No auto-download event; status="${rxStatus}", pct="${rxPct}"`);
      }
    }

    await senderPage.screenshot({ path: path.join(ARTIFACT_DIR, 'sender-final.png') });
    await receiverPage.screenshot({ path: path.join(ARTIFACT_DIR, 'receiver-final.png') });
  } catch (err) {
    logs.steps.push(`[FATAL] ${err.message}`);
    await senderPage.screenshot({ path: path.join(ARTIFACT_DIR, 'sender-error.png') }).catch(() => {});
    await receiverPage.screenshot({ path: path.join(ARTIFACT_DIR, 'receiver-error.png') }).catch(() => {});
  } finally {
    await browser.close();
    if (localServer) localServer.server.close();
  }

  fs.writeFileSync(path.join(ARTIFACT_DIR, 'e2e-report.json'), JSON.stringify(logs, null, 2));
  console.log(JSON.stringify(logs, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
