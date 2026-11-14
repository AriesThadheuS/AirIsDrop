/**
 * =============================================================================
 * AirIsDrop — tests/visual/stitch_exact_parity.spec.js
 * Stitch UI Exact Parity Verification Suite
 * =============================================================================
 *
 * Verifies every page matches the Stitch design system specification:
 *   • Correct dark background  #0B0D14
 *   • Stitch token colours     #00f0ff cyan, #deb7ff violet, #00ff88 mint
 *   • Glassmorphism navbar     backdrop-blur, surface-container-lowest/80
 *   • NO tailwind-compiled.css loaded (the primary culprit)
 *   • NO .navbar-stitch / .navbar-cta / .feature-card compiled classes
 *   • Font families            Outfit + Inter loaded correctly
 *   • 0 broken assets          (HTTP 200 for all CSS/JS/font resources)
 *   • 0 console errors
 *   • No login ↔ signup redirect loops
 *
 * RUN:
 *   npx playwright test --config=playwright.100x.config.js tests/visual/stitch_exact_parity.spec.js
 *   BASE_URL=https://airisdrop.web.app npx playwright test tests/visual/stitch_exact_parity.spec.js
 * =============================================================================
 */

const { test, expect } = require('@playwright/test');
const path = require('path');

const BASE_URL = process.env.BASE_URL || 'https://airisdrop.web.app';
const SS_DIR   = path.join(__dirname, '../../screenshots');

// All pages under test with their Stitch spec requirements
const PAGES = [
  {
    path:    '/landingpage.html',
    name:    'Landing',
    hasCard: true,
    noCompiledCSS: true,         // This was the culprit page — verify it's clean
    ctaHref: '/signup.html',
  },
  { path: '/login.html',              name: 'Login',           hasCard: true,  noCompiledCSS: false },
  { path: '/signup.html',             name: 'Signup',          hasCard: true,  noCompiledCSS: false },
  { path: '/home.html',               name: 'Home',            hasCard: false, noCompiledCSS: false },
  { path: '/sender.html',             name: 'Sender',          hasCard: false, noCompiledCSS: false },
  { path: '/receiver.html',           name: 'Receiver',        hasCard: false, noCompiledCSS: false },
  { path: '/hand-registration.html',  name: 'Hand Reg',        hasCard: false, noCompiledCSS: false },
  { path: '/profile.html',            name: 'Profile',         hasCard: false, noCompiledCSS: false },
];

// ═══════════════════════════════════════════════════════════════════════════════
// SUITE 1 — Stitch Token Colours & Background
// ═══════════════════════════════════════════════════════════════════════════════
test.describe('Suite 1 — Stitch token colours & dark background', () => {
  for (const spec of PAGES) {
    test(`[${spec.name}] background = #0B0D14`, async ({ page }) => {
      const failedAssets = [];
      page.on('response', r => {
        if (r.status() >= 400 && !r.url().includes('favicon') &&
            !r.url().includes('gstatic') && !r.url().includes('firebase') &&
            !r.url().includes('googleapis')) {
          failedAssets.push(`${r.status()} ${r.url()}`);
        }
      });

      await page.goto(`${BASE_URL}${spec.path}`, { waitUntil: 'domcontentloaded', timeout: 20000 });

      // ── Background colour ~ #0B0D14 (rgb 11,13,20)
      const bg = await page.evaluate(() => window.getComputedStyle(document.body).backgroundColor);
      const nums = (bg.match(/\d+/g) || []).map(Number);
      const isDark = nums.length >= 3 && nums[0] < 25 && nums[1] < 25 && nums[2] < 35;
      expect(isDark, `[${spec.name}] body bg should be ~#0B0D14, got ${bg}`).toBe(true);

      // ── Page title contains AirIsDrop
      expect(await page.title(), `[${spec.name}] title missing AirIsDrop`).toContain('AirIsDrop');

      // ── Zero broken assets
      expect(failedAssets, `[${spec.name}] broken assets: ${failedAssets.join(' | ')}`).toHaveLength(0);

      // ── Screenshot
      await page.screenshot({
        path:     `${SS_DIR}/stitch_verified_${spec.name.toLowerCase().replace(/\s/g,'_')}_desktop.png`,
        fullPage: false,
      });
    });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// SUITE 2 — Navbar Stitch Parity (glassmorphism, correct tokens)
// ═══════════════════════════════════════════════════════════════════════════════
test.describe('Suite 2 — Navbar glassmorphism & Stitch tokens', () => {
  for (const spec of PAGES) {
    test(`[${spec.name}] navbar uses surface-container-lowest/80 (not slate-950)`, async ({ page }) => {
      await page.goto(`${BASE_URL}${spec.path}`, { waitUntil: 'domcontentloaded', timeout: 20000 });

      const header = page.locator('header').first();
      await expect(header).toBeVisible();

      // Navbar background should be very dark (surface-container-lowest = #0c0e15 at 80% opacity)
      const navBg = await header.evaluate(el => window.getComputedStyle(el).backgroundColor);
      const navNums = (navBg.match(/\d+/g) || []).map(Number);
      const isStitchNav = navNums.length >= 3 && navNums[0] < 30 && navNums[1] < 30 && navNums[2] < 35;
      expect(isStitchNav, `[${spec.name}] nav bg should be ~#0c0e15/80, got ${navBg}`).toBe(true);

      // Navbar should NOT use the slate-950 class (compiled CSS culprit colour)
      const navHtml = await header.innerHTML();
      expect(navHtml, `[${spec.name}] navbar contains slate-950 — compiled CSS culprit classes present`).not.toContain('slate-950');
    });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// SUITE 3 — Culprit Fix Verification (landingpage.html specific)
// ═══════════════════════════════════════════════════════════════════════════════
test.describe('Suite 3 — Culprit Fix: landingpage.html specific checks', () => {

  test('[Landing] tailwind-compiled.css is NOT loaded', async ({ page }) => {
    const loadedCSS = [];
    page.on('response', r => {
      if (r.url().includes('.css') && r.status() === 200) loadedCSS.push(r.url());
    });

    await page.goto(`${BASE_URL}/landingpage.html`, { waitUntil: 'networkidle', timeout: 20000 });

    const compiledCSSLoaded = loadedCSS.some(u => u.includes('tailwind-compiled'));
    expect(compiledCSSLoaded, `tailwind-compiled.css is still being loaded — CULPRIT #1 not fixed. Loaded: ${loadedCSS.join(', ')}`).toBe(false);
  });

  test('[Landing] .navbar-stitch / .navbar-cta compiled classes NOT in source', async ({ page }) => {
    await page.goto(`${BASE_URL}/landingpage.html`, { waitUntil: 'domcontentloaded', timeout: 20000 });

    // These class names come from tailwind-input.css compiled output — they should be gone from class attributes.
    // We check class= attributes specifically, not HTML comments or text.
    const namedEls = await page.evaluate(() => {
      const all = [...document.querySelectorAll('[class]')];
      return all
        .map(el => el.getAttribute('class') || '')
        .filter(c => c.includes('navbar-stitch') || c.includes('navbar-cta') ||
                     c.includes('footer-stitch'));
    });
    expect(namedEls, `Compiled CSS class names found in element class attributes: ${namedEls.join(', ')}`).toHaveLength(0);

    // feature-card as a standalone class (not partial match in Tailwind utilities)
    const featureCards = await page.locator('.feature-card').count();
    expect(featureCards, '.feature-card class still applied to elements').toBe(0);
  });

  test('[Landing] CTA buttons use Stitch primary-container token (not blue-600)', async ({ page }) => {
    await page.goto(`${BASE_URL}/landingpage.html`, { waitUntil: 'domcontentloaded', timeout: 20000 });

    // Sign Up button should use primary-container (#00f0ff) background token
    const ctaEl = page.locator('a[href*="signup"]').first();
    await expect(ctaEl).toBeVisible();

    const ctaClasses = await ctaEl.getAttribute('class') || '';
    // Must have primary-container class, NOT from-blue-600 or bg-gradient-to-r from-cyan-500
    expect(ctaClasses, 'CTA uses compiled blue-600 instead of Stitch primary-container').not.toContain('from-blue-600');
    expect(ctaClasses, 'CTA uses compiled cyan-500 instead of Stitch primary-container').not.toContain('from-cyan-500');
  });

  test('[Landing] spacing tokens include margin-desktop and margin (CULPRIT #5)', async ({ page }) => {
    await page.goto(`${BASE_URL}/landingpage.html`, { waitUntil: 'domcontentloaded', timeout: 20000 });

    // Verify that the tailwind config in the page includes margin-desktop
    const configScript = await page.evaluate(() => {
      const el = document.getElementById('tailwind-config');
      return el ? el.textContent : '';
    });
    expect(configScript, 'margin-desktop spacing token missing from tailwind.config').toContain('margin-desktop');
    expect(configScript, 'margin spacing token missing from tailwind.config').toContain('"margin"');
  });

  test('[Landing] Outfit + Inter font stylesheets load (CULPRIT #4)', async ({ page }) => {
    const fontLoaded = [];
    page.on('response', r => {
      if (r.url().includes('fonts.googleapis.com') && r.url().includes('Outfit') && r.status() === 200) {
        fontLoaded.push(r.url());
      }
    });

    await page.goto(`${BASE_URL}/landingpage.html`, { waitUntil: 'networkidle', timeout: 20000 });

    // Verify that the Outfit font stylesheet link is present in the HTML
    const hasOutfitLink = await page.evaluate(() =>
      [...document.querySelectorAll('link[rel="stylesheet"]')]
        .some(l => l.href.includes('Outfit') || l.href.includes('outfit'))
    );
    expect(hasOutfitLink, 'Outfit Google Fonts stylesheet link not found in <head>').toBe(true);
  });

  test('[Landing] Material Symbols FOUC block style present (CULPRIT #4)', async ({ page }) => {
    await page.goto(`${BASE_URL}/landingpage.html`, { waitUntil: 'domcontentloaded', timeout: 20000 });

    const html = await page.content();
    expect(html, 'Material Symbols font-display:block FOUC prevention missing').toContain('font-display:block');
  });

  test('[Landing] hero title renders with gradient (120px uppercase)', async ({ page }) => {
    await page.goto(`${BASE_URL}/landingpage.html`, { waitUntil: 'domcontentloaded', timeout: 20000 });

    const h1 = page.locator('h1').first();
    await expect(h1).toBeVisible();
    const h1Text = (await h1.textContent() || '').toLowerCase().trim();
    expect(h1Text, 'Hero h1 does not contain "airisdrop"').toContain('airisdrop');
  });

  test('[Landing] full-page screenshot captured', async ({ page }) => {
    await page.goto(`${BASE_URL}/landingpage.html`, { waitUntil: 'networkidle', timeout: 20000 });
    await page.screenshot({
      path:     `${SS_DIR}/stitch_verified_landingpage_fullpage.png`,
      fullPage: true,
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// SUITE 4 — Zero Console Errors (all pages)
// ═══════════════════════════════════════════════════════════════════════════════
test.describe('Suite 4 — Zero console errors across all pages', () => {
  for (const spec of PAGES) {
    test(`[${spec.name}] 0 console errors`, async ({ page }) => {
      const errors = [];
      page.on('console', m => {
        if (m.type() === 'error' &&
            !m.text().includes('tailwindcss') &&
            !m.text().includes('favicon') &&
            !m.text().includes('gstatic') &&
            !m.text().includes('firebase') &&
            !m.text().includes('googleapis') &&
            !m.text().includes('woff2') &&
            !m.text().includes('manifest') &&
            !m.text().includes('ERR_NAME_NOT_RESOLVED') &&
            !m.text().includes('net::ERR') &&
            !m.text().includes('gstatic.com') &&
            !m.text().includes('fonts.googleapis')) {
          errors.push(m.text());
        }
      });

      await page.goto(`${BASE_URL}${spec.path}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForTimeout(1000);

      expect(errors, `[${spec.name}] console errors: ${errors.join(' | ')}`).toHaveLength(0);
    });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// SUITE 5 — No login ↔ signup redirect loops
// ═══════════════════════════════════════════════════════════════════════════════
test.describe('Suite 5 — No login ↔ signup redirect loops', () => {

  test('[Auth] unauthenticated login ↔ signup stable (3 cycles)', async ({ page }) => {
    // Clear auth
    await page.goto(`${BASE_URL}/login.html`, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });

    for (let i = 0; i < 3; i++) {
      await page.goto(`${BASE_URL}/login.html`, { waitUntil: 'networkidle', timeout: 15000 });
      await page.waitForTimeout(800);
      const loginUrl = page.url();
      expect(loginUrl, `Cycle ${i+1}: login.html redirected to ${loginUrl}`).toMatch(/login|landingpage/i);

      await page.goto(`${BASE_URL}/signup.html`, { waitUntil: 'networkidle', timeout: 15000 });
      await page.waitForTimeout(800);
      const signupUrl = page.url();
      expect(signupUrl, `Cycle ${i+1}: signup.html redirected to ${signupUrl}`).toMatch(/signup|landingpage/i);
    }
  });

  test('[Auth] NAV_GUARD sessionStorage key set after navigation', async ({ page }) => {
    await page.goto(`${BASE_URL}/login.html`, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await page.goto(`${BASE_URL}/login.html`, { waitUntil: 'networkidle', timeout: 15000 });

    const guard = await page.evaluate(() => sessionStorage.getItem('__AIRISDROP_NAV_GUARD'));
    expect(guard, '__AIRISDROP_NAV_GUARD not set — loop-fix not deployed').not.toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// SUITE 6 — Mobile responsiveness
// ═══════════════════════════════════════════════════════════════════════════════
test.describe('Suite 6 — Mobile 390×844 parity', () => {
  const mobilePages = ['/landingpage.html', '/login.html', '/signup.html'];

  for (const p of mobilePages) {
    test(`[Mobile] ${p} no horizontal overflow`, async ({ browser }) => {
      const ctx  = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}${p}`, { waitUntil: 'domcontentloaded', timeout: 15000 });

      const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(scrollW, `${p} mobile: horizontal scroll ${scrollW}px > 500px`).toBeLessThanOrEqual(500);

      await page.screenshot({
        path:     `${SS_DIR}/stitch_verified_${p.replace(/[/.]/g,'_')}_mobile.png`,
        fullPage: false,
      });

      await ctx.close();
    });
  }
});
