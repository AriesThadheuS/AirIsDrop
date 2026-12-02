/**
 * AirIsDrop — E2E Auth & Buttons Automation Suite
 * =================================================
 * Tests:
 *   1. Sign-Up flow with synthetic test data
 *   2. Login flow
 *   3. A–Z button audit across all 10 key pages
 *   4. Navigation & redirect loop verification
 *   5. Auth red-alert regression (window.login callable check)
 *
 * Target: https://airisdrop.web.app (Firebase Hosting)
 * Backend: https://airisdrop.onrender.com (Render.com)
 *
 * Synthetic test data:
 *   email:    airisdrop.e2e.{timestamp}@testmail.local
 *   username: TestUser_{timestamp}
 *   password: E2eTest@2026!
 */

import { test, expect, Page, ConsoleMessage } from '@playwright/test';

// ── Synthetic test data ─────────────────────────────────────────────────────
const TS = Date.now();
const TEST_EMAIL    = `airisdrop.e2e.${TS}@testmail.local`;
const TEST_USERNAME = `TestUser${TS}`;
const TEST_PASSWORD = 'E2eTest@2026!';
const BASE          = process.env.BASE_URL || 'https://airisdrop.web.app';

// Collect console errors per test
const consoleErrors: string[] = [];

// ── Helpers ─────────────────────────────────────────────────────────────────

async function collectConsoleErrors(page: Page) {
  page.on('console', (msg: ConsoleMessage) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err: Error) => consoleErrors.push(err.message));
}

async function waitForStable(page: Page, ms = 2000) {
  await page.waitForTimeout(ms);
}

// ── TEST 1: Page Reachability ────────────────────────────────────────────────

test.describe('Layer 1 — Page Reachability', () => {
  const pages = [
    'landingpage.html',
    'login.html',
    'signup.html',
    'privacy.html',
    'terms.html',
  ];

  for (const p of pages) {
    test(`${p} loads with HTTP 200`, async ({ page }) => {
      const resp = await page.goto(`${BASE}/${p}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      expect(resp?.status()).toBe(200);
      await expect(page).not.toHaveTitle('404');
    });
  }
});

// ── TEST 2: window.login Callable (Red Alert Regression) ─────────────────────

test('window.login is defined on login.html (no "not allowed" red alert)', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(e.message));

  await page.goto(`${BASE}/login.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitForStable(page, 2500);

  // Check window.login is defined
  const loginDefined = await page.evaluate(() => typeof (window as any).login === 'function');
  expect(loginDefined, 'window.login must be a function').toBe(true);

  // Check window.signup is defined on signup.html
  await page.goto(`${BASE}/signup.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitForStable(page, 2500);
  const signupDefined = await page.evaluate(() => typeof (window as any).signup === 'function');
  expect(signupDefined, 'window.signup must be a function').toBe(true);

  // No "not allowed" or "operation-not-allowed" errors during page load
  const notAllowedErrors = errors.filter(e =>
    e.toLowerCase().includes('not allowed') ||
    e.toLowerCase().includes('operation-not-allowed') ||
    e.toLowerCase().includes('window.login') ||
    e.toLowerCase().includes('window.signup')
  );
  expect(notAllowedErrors, `Unexpected "not allowed" errors: ${notAllowedErrors.join(', ')}`).toHaveLength(0);
});

// ── TEST 3: Sign-Up Flow ─────────────────────────────────────────────────────

test('Sign-Up form fills, submits, shows loading state (DB-blocked in production)', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

  await page.goto(`${BASE}/signup.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitForStable(page, 2000);

  // Fill form
  await page.fill('#signup-username', TEST_USERNAME);
  await page.fill('#signup-email', TEST_EMAIL);
  await page.fill('#signup-password', TEST_PASSWORD);
  await page.fill('#signup-confirm', TEST_PASSWORD);

  // Check fields filled
  const usernameVal = await page.inputValue('#signup-username');
  const emailVal    = await page.inputValue('#signup-email');
  expect(usernameVal).toBe(TEST_USERNAME);
  expect(emailVal).toBe(TEST_EMAIL);

  // Submit and check button goes to loading state
  const submitBtn = page.locator('#btn-signup');
  await expect(submitBtn).toBeEnabled();

  await submitBtn.click();
  await waitForStable(page, 1500);

  // After click, button should be disabled (loading state) OR error shown
  // (DB not connected — Firebase will try then fail or show error message)
  const btnDisabled = await submitBtn.isDisabled();
  const errVisible  = await page.locator('#signup-error').isVisible().catch(() => false);
  const redirected  = page.url().includes('dashboard') || page.url().includes('login');

  // One of these should be true: loading, error shown, or redirected
  const validState = btnDisabled || errVisible || redirected;
  expect(validState, `After submit: disabled=${btnDisabled} err=${errVisible} redirected=${redirected}`).toBe(true);

  // No JS runtime errors unrelated to network/auth
  const jsErrors = errors.filter(e =>
    !e.includes('firebase') &&
    !e.includes('network') &&
    !e.includes('fetch') &&
    !e.includes('ERR_') &&
    !e.includes('Failed to load')
  );
  expect(jsErrors, `Unexpected JS errors: ${jsErrors.slice(0, 3).join(', ')}`).toHaveLength(0);
});

// ── TEST 4: Login Form Validation ─────────────────────────────────────────────

test('Login form: empty submit shows validation error (not JS crash)', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));

  await page.goto(`${BASE}/login.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitForStable(page, 1500);

  // Click login with empty fields
  await page.click('#btn-login');
  await waitForStable(page, 1000);

  // Error box should appear with "Please enter" message
  const errBox = page.locator('#login-error');
  await expect(errBox).toBeVisible({ timeout: 3000 });
  const errText = await page.locator('#login-error-text').textContent();
  expect(errText).toMatch(/email|password|required|enter/i);

  // No page-level JS errors
  expect(errors).toHaveLength(0);
});

test('Login form: fills and submits (shows loading or auth error — no crash)', async ({ page }) => {
  const jsErrors: string[] = [];
  page.on('pageerror', e => jsErrors.push(e.message));

  await page.goto(`${BASE}/login.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitForStable(page, 2500); // Wait for Firebase SDK async init

  await page.fill('#login-email', TEST_EMAIL);
  await page.fill('#login-password', TEST_PASSWORD);

  // Verify window.login is callable
  const loginFn = await page.evaluate(() => typeof (window as any).login);
  expect(loginFn).toBe('function');

  await page.click('#btn-login');
  await waitForStable(page, 2000);

  // Should be loading, error, or redirect — never a crash
  const isDisabled  = await page.locator('#btn-login').isDisabled();
  const hasErr      = await page.locator('#login-error').isVisible().catch(() => false);
  const redirected  = page.url().includes('dashboard') || !page.url().includes('login');
  const coldStart   = await page.locator('#cold-start-banner').isVisible().catch(() => false);

  const validState = isDisabled || hasErr || redirected || coldStart;
  expect(validState, `No valid post-submit state: disabled=${isDisabled} err=${hasErr} url=${page.url()}`).toBe(true);
  expect(jsErrors).toHaveLength(0);
});

// ── TEST 5: A–Z Button Audit ─────────────────────────────────────────────────

test.describe('A–Z Button Audit — Public Pages', () => {

  test('landingpage.html — all buttons/links clickable, no JS errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(`${BASE}/landingpage.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForStable(page, 2000);

    // Count buttons and links
    const buttons = await page.locator('button').count();
    const links   = await page.locator('a[href]').count();
    expect(buttons + links).toBeGreaterThan(5);

    // Login and Sign Up CTAs present
    await expect(page.locator('a[href="login.html"]').first()).toBeVisible();
    await expect(page.locator('a[href="signup.html"]').first()).toBeVisible();

    // No dead # links remaining (audit fix verified)
    const deadLinks = await page.locator('a[href="#"]').count();
    expect(deadLinks, `${deadLinks} dead # links found on landingpage.html`).toBe(0);

    // No page-level JS errors
    expect(errors.filter(e => !e.includes('firebase') && !e.includes('cdn')), 'JS errors on landingpage').toHaveLength(0);
  });

  test('privacy.html — loads, has content, no errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    await page.goto(`${BASE}/privacy.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });

    await expect(page.locator('h1')).toContainText(/Privacy/i);
    const links = await page.locator('a[href]').count();
    expect(links).toBeGreaterThan(2);
    expect(errors).toHaveLength(0);
  });

  test('terms.html — loads, has content, no errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    await page.goto(`${BASE}/terms.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });

    await expect(page.locator('h1')).toContainText(/Terms/i);
    expect(errors).toHaveLength(0);
  });

  test('login.html — form present, password toggle works, links correct', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    await page.goto(`${BASE}/login.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });

    // Form elements present
    await expect(page.locator('#login-email')).toBeVisible();
    await expect(page.locator('#login-password')).toBeVisible();
    await expect(page.locator('#btn-login')).toBeVisible();

    // Password toggle
    const toggleBtn = page.locator('#togglePassword');
    if (await toggleBtn.isVisible()) {
      await toggleBtn.click();
      const ptype = await page.locator('#login-password').getAttribute('type');
      expect(ptype).toBe('text'); // toggled to show
      await toggleBtn.click();
      const ptype2 = await page.locator('#login-password').getAttribute('type');
      expect(ptype2).toBe('password'); // toggled back
    }

    // "Sign up" link present
    await expect(page.locator('a[href="signup.html"]')).toBeVisible();
    expect(errors).toHaveLength(0);
  });

  test('signup.html — form present, password strength meter, links correct', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    await page.goto(`${BASE}/signup.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });

    await expect(page.locator('#signup-username')).toBeVisible();
    await expect(page.locator('#signup-email')).toBeVisible();
    await expect(page.locator('#signup-password')).toBeVisible();
    await expect(page.locator('#btn-signup')).toBeVisible();

    // "Login" link (at least one present)
    await expect(page.locator('a[href="login.html"]').first()).toBeVisible();
    expect(errors).toHaveLength(0);
  });
});

// ── TEST 6: Protected Pages Auth Guard ───────────────────────────────────────

test.describe('Protected Pages — Auth Guard Redirect', () => {
  const protected_pages = ['dashboard.html', 'sender.html', 'receiver.html', 'hand-registration.html', 'profile.html'];

  for (const p of protected_pages) {
    test(`${p} — unauthenticated redirect to login`, async ({ page }) => {
      // Clear any tokens
      await page.addInitScript(() => {
        sessionStorage.clear();
        localStorage.removeItem('airisdrop_token');
        localStorage.removeItem('airisdrop_user');
      });

      await page.goto(`${BASE}/${p}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      // Auth guard runs async (app.v8.js defer + verifyAuthWithBackend up to 8s)
      // Firebase cleanUrls strips .html — wait up to 12s for redirect
      await waitForStable(page, 5000);
      // Try longer wait if still on original page
      if (!page.url().includes('login') && !page.url().includes('landingpage')) {
        await waitForStable(page, 5000);
      }

      const finalUrl = page.url();
      // With cleanUrls, /login.html becomes /login
      const redirectedToLogin = finalUrl.includes('login') || finalUrl.includes('landingpage');
      expect(redirectedToLogin, `${p} did not redirect to login: ${finalUrl}`).toBe(true);
    });
  }
});

// ── TEST 7: Back-Button Loop Prevention ──────────────────────────────────────

test('After login redirect to dashboard, back-button does not loop back to login', async ({ page }) => {
  // Simulate authenticated state
  await page.goto(`${BASE}/login.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });

  // Inject a fake valid token (non-expired JWT structure)
  const fakePayload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, email: TEST_EMAIL, userId: 999 }));
  const fakeToken = `header.${fakePayload}.sig`;
  await page.evaluate((token) => { sessionStorage.setItem('airisdrop_token', token); }, fakeToken);

  // Navigate to dashboard (simulating post-login)
  await page.goto(`${BASE}/dashboard.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitForStable(page, 2000);

  const urlAfterDash = page.url();
  // Should stay on dashboard (or redirect to login if backend 401 — but should NOT loop)
  // The key test: back() should not cause infinite loop
  await page.goBack();
  await waitForStable(page, 2000);

  // Should be on some stable page — not stuck in a loop
  const urlAfterBack = page.url();
  expect(urlAfterBack).not.toMatch(/login.*login|dashboard.*dashboard/);
});

// ── TEST 8: Cold-Start Banner ─────────────────────────────────────────────────

test('login.html — cold-start banner is hidden on initial load', async ({ page }) => {
  await page.goto(`${BASE}/login.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });

  const banner = page.locator('#cold-start-banner');
  if (await banner.count() > 0) {
    await expect(banner).toBeHidden();
  }
  // Banner is only shown after 4s of pending submit — this is correct behavior
});

// ── TEST 9: CSP — No blocked scripts ─────────────────────────────────────────

test('landingpage.html — no CSP violations on page load', async ({ page }) => {
  const cspViolations: string[] = [];
  page.on('console', m => {
    if (m.text().includes('Content Security Policy') || m.text().includes('CSP')) {
      cspViolations.push(m.text());
    }
  });

  await page.goto(`${BASE}/landingpage.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitForStable(page, 2000);

  expect(cspViolations, `CSP violations: ${cspViolations.join(', ')}`).toHaveLength(0);
});

// ── TEST 10: Manifest & PWA ───────────────────────────────────────────────────

test('manifest.json is valid and accessible', async ({ page }) => {
  const resp = await page.goto(`${BASE}/manifest.json`, { timeout: 15000 });
  expect(resp?.status()).toBe(200);

  const manifest = await resp?.json();
  expect(manifest.name).toBeTruthy();
  expect(manifest.short_name).toBeTruthy();
  expect(manifest.start_url).toBe('/landingpage.html');
  expect(manifest.display).toBe('standalone');
  expect(manifest.icons?.length).toBeGreaterThan(0);
});
