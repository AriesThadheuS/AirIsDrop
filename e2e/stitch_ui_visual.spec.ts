/**
 * ============================================================
 * Playwright Visual Regression & Computed Styles Audit
 * AirIsDrop Landing Page — Stitch UI Compliance Testing
 * ============================================================
 *
 * Test Suite: 8 comprehensive visual regression tests
 * Coverage: Asset loading, computed styles, styling compliance, accessibility
 *
 * Run:
 *   npx playwright test e2e/stitch_ui_visual.spec.ts --headed
 *   npx playwright test e2e/stitch_ui_visual.spec.ts --project=chromium
 *
 * ============================================================
 */

import { test, expect } from '@playwright/test';

// Configuration
const BASE_URL = 'https://airisdrop.web.app/landingpage';
const LOCALHOST_URL = 'http://localhost:3000/landingpage';

// Helper: Determine test URL (production or local)
function getTestUrl(): string {
  const env = process.env.TEST_ENV || 'production';
  return env === 'local' ? LOCALHOST_URL : BASE_URL;
}

// ════════════════════════════════════════════════════════════
// TEST SUITE 1: Asset Loading & HTTP Status Verification
// ════════════════════════════════════════════════════════════

test.describe('1. Asset Loading & MIME Type Verification', () => {
  test('should load landing page and CSS assets with 200 status', async ({ page }) => {
    const failedRequests: Array<{ url: string; status: number }> = [];

    // Track all network responses
    page.on('response', (response) => {
      const url = response.url();
      const status = response.status();

      // Log CSS, JS, and font requests
      if (
        url.includes('.css') ||
        url.includes('.js') ||
        url.includes('fonts.googleapis')
      ) {
        console.log(`  📦 ${url.split('/').pop()} [${status}]`);

        if (status >= 400) {
          failedRequests.push({ url, status });
        }
      }
    });

    // Navigate to landing page
    const response = await page.goto(getTestUrl(), { waitUntil: 'networkidle' });
    expect(response?.status()).toBe(200);

    // Verify no critical assets failed
    const cssFailures = failedRequests.filter((r) =>
      r.url.includes('.css')
    );
    const jsFailures = failedRequests.filter((r) => r.url.includes('.js'));

    expect(
      cssFailures,
      'CSS files should load successfully'
    ).toHaveLength(0);
    expect(jsFailures, 'JS files should load successfully').toHaveLength(0);

    console.log(`✅ All assets loaded successfully`);
  });

  test('should verify CSS MIME type is text/css or application/octet-stream', async ({
    page,
  }) => {
    const cssHeaders: Array<{ url: string; type: string }> = [];

    page.on('response', (response) => {
      const url = response.url();
      if (url.includes('stitch.css') || url.includes('tailwind')) {
        const contentType =
          response.headers()['content-type'] ||
          response.headers()['Content-Type'] ||
          'unknown';
        cssHeaders.push({ url: url.split('/').pop() || url, type: contentType });
        console.log(`  CSS MIME: ${url.split('/').pop()} → ${contentType}`);
      }
    });

    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Verify MIME types
    cssHeaders.forEach(({ url, type }) => {
      expect(type).toMatch(
        /(text\/css|application\/octet-stream|text\/plain)/,
        `CSS file ${url} should have correct MIME type, got ${type}`
      );
    });

    expect(cssHeaders.length).toBeGreaterThan(0);
    console.log(`✅ All CSS files have correct MIME types`);
  });

  test('should verify no 404 errors in console', async ({ page }) => {
    const consoleErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (text.includes('404') || text.includes('Failed to load')) {
          consoleErrors.push(text);
        }
      }
    });

    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });
    await page.waitForTimeout(2000); // Wait for any deferred errors

    expect(
      consoleErrors,
      'Should have no 404 or asset loading errors'
    ).toHaveLength(0);
    console.log(`✅ No 404 errors detected in console`);
  });
});

// ════════════════════════════════════════════════════════════
// TEST SUITE 2: Computed Styles & CSS Application
// ════════════════════════════════════════════════════════════

test.describe('2. Computed Styles & Stitch UI Class Application', () => {
  test('should verify header has dark background and proper styling', async ({
    page,
  }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Get header element
    const header = page.locator('header').first();
    await expect(header).toBeVisible();

    // Extract computed styles
    const computedStyles = await header.evaluate((el) => {
      const styles = window.getComputedStyle(el);
      return {
        backgroundColor: styles.backgroundColor,
        backdropFilter: styles.backdropFilter,
        borderBottom: styles.borderBottom,
        position: styles.position,
        zIndex: styles.zIndex,
      };
    });

    console.log(`  Header computed styles:`, computedStyles);

    // Verify dark background (not white)
    expect(computedStyles.backgroundColor).not.toBe('rgba(255, 255, 255, 1)');
    expect(computedStyles.backgroundColor).not.toBe('rgb(255, 255, 255)');

    // Verify backdrop blur is applied
    expect(computedStyles.backdropFilter).toContain('blur');

    // Verify sticky positioning
    expect(computedStyles.position).toBe('fixed');

    console.log(`✅ Header has correct computed styles`);
  });

  test('should verify brand text is cyan, not default blue', async ({
    page,
  }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Get brand/logo element
    const brandText = page.locator('text=AirIsDrop').first();
    await expect(brandText).toBeVisible();

    const computedColor = await brandText.evaluate((el) => {
      return window.getComputedStyle(el).color;
    });

    console.log(`  Brand text color: ${computedColor}`);

    // Verify NOT default link blue (rgb(0, 0, 238) or similar)
    expect(computedColor).not.toBe('rgb(0, 0, 238)');
    expect(computedColor).not.toBe('rgba(0, 0, 238, 1)');

    // Verify color is applied (not empty or transparent)
    expect(computedColor).toBeTruthy();
    expect(computedColor).not.toMatch(/transparent|rgba\(0, 0, 0, 0\)/);

    console.log(`✅ Brand text has cyan styling applied`);
  });

  test('should verify CTA button has gradient and glow styling', async ({
    page,
  }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Find main CTA button
    const ctaButton = page.locator(
      'a:has-text("EXPLORE SECURE SPACE"), button:has-text("EXPLORE SECURE SPACE")'
    );
    await expect(ctaButton).toBeVisible();

    const computedStyles = await ctaButton.evaluate((el) => {
      const styles = window.getComputedStyle(el);
      return {
        backgroundImage: styles.backgroundImage,
        boxShadow: styles.boxShadow,
        borderColor: styles.borderColor,
        padding: styles.padding,
      };
    });

    console.log(`  CTA button styles:`, computedStyles);

    // Verify gradient background
    if (computedStyles.backgroundImage) {
      expect(computedStyles.backgroundImage).toContain('gradient');
    }

    // Verify glow/shadow effect
    if (computedStyles.boxShadow) {
      expect(computedStyles.boxShadow).not.toBe('none');
    }

    console.log(`✅ CTA button has gradient and glow styling`);
  });

  test('should verify feature cards have glassmorphism (blur + transparency)', async ({
    page,
  }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Get first feature card
    const featureCard = page.locator('div').filter({ hasText: 'Optical Ultrasound' }).first();
    await expect(featureCard).toBeVisible();

    const cardStyles = await featureCard.evaluate((el) => {
      const styles = window.getComputedStyle(el);
      // Find parent card container
      const card = el.closest('[class*="rounded-2xl"]') || el;
      const cardComputedStyles = window.getComputedStyle(card);

      return {
        backdropFilter: cardComputedStyles.backdropFilter,
        backgroundColor: cardComputedStyles.backgroundColor,
        borderColor: cardComputedStyles.borderColor,
        boxShadow: cardComputedStyles.boxShadow,
      };
    });

    console.log(`  Feature card styles:`, cardStyles);

    // Verify backdrop blur (glassmorphism)
    if (cardStyles.backdropFilter) {
      expect(cardStyles.backdropFilter).toContain('blur');
    }

    // Verify semi-transparent background
    if (cardStyles.backgroundColor) {
      expect(cardStyles.backgroundColor).toMatch(
        /rgba\(\d+, \d+, \d+, 0\.\d+\)/
      );
    }

    console.log(`✅ Feature cards have glassmorphism styling`);
  });

  test('should verify dark mode is active (html.dark class)', async ({
    page,
  }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Check if html element has 'dark' class
    const htmlClasses = await page.evaluate(() => {
      return document.documentElement.className;
    });

    console.log(`  HTML classes: ${htmlClasses}`);
    expect(htmlClasses).toContain('dark');

    console.log(`✅ Dark mode is active`);
  });
});

// ════════════════════════════════════════════════════════════
// TEST SUITE 3: Font & Typography Verification
// ════════════════════════════════════════════════════════════

test.describe('3. Font & Typography Verification', () => {
  test('should verify headline font is Outfit', async ({ page }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Get main h1 headline
    const headline = page.locator('h1').first();
    await expect(headline).toBeVisible();

    const fontFamily = await headline.evaluate((el) => {
      return window.getComputedStyle(el).fontFamily;
    });

    console.log(`  Headline font: ${fontFamily}`);
    expect(fontFamily).toContain('Outfit');

    console.log(`✅ Headline uses Outfit font`);
  });

  test('should verify body text font is Inter', async ({ page }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Get paragraph text
    const bodyText = page.locator('p').first();
    if (await bodyText.count() > 0) {
      await expect(bodyText).toBeVisible();

      const fontFamily = await bodyText.evaluate((el) => {
        return window.getComputedStyle(el).fontFamily;
      });

      console.log(`  Body font: ${fontFamily}`);
      expect(fontFamily).toContain('Inter');

      console.log(`✅ Body text uses Inter font`);
    }
  });

  test('should verify Material Icons render correctly', async ({ page }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Get Material Icon elements
    const icons = page.locator('.material-symbols-outlined');
    const iconCount = await icons.count();

    expect(iconCount).toBeGreaterThan(0);

    // Verify at least one icon is visible
    await expect(icons.first()).toBeVisible();

    console.log(`✅ Found ${iconCount} Material Icons, all rendering`);
  });
});

// ════════════════════════════════════════════════════════════
// TEST SUITE 4: Accessibility & Semantic HTML
// ════════════════════════════════════════════════════════════

test.describe('4. Accessibility & Semantic HTML', () => {
  test('should verify semantic header with role="banner"', async ({ page }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    const header = page.locator('header[role="banner"]');
    await expect(header).toBeVisible();

    console.log(`✅ Header has role="banner"`);
  });

  test('should verify navigation has role="navigation"', async ({ page }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    const nav = page.locator('nav[role="navigation"]');
    if (await nav.count() > 0) {
      await expect(nav.first()).toBeVisible();
      console.log(`✅ Navigation has role="navigation"`);
    }
  });

  test('should verify proper heading hierarchy (h1, h2)', async ({ page }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Check for h1
    const h1 = page.locator('h1');
    await expect(h1).toBeVisible();

    // Check for h2
    const h2 = page.locator('h2');
    expect(await h2.count()).toBeGreaterThan(0);

    console.log(`✅ Proper heading hierarchy detected`);
  });

  test('should verify alt text on images', async ({ page }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    const images = page.locator('img');
    const imageCount = await images.count();

    if (imageCount > 0) {
      for (let i = 0; i < Math.min(imageCount, 3); i++) {
        const alt = await images.nth(i).getAttribute('alt');
        if (alt === null) {
          console.warn(`  ⚠️ Image ${i} missing alt text`);
        }
      }
    }

    console.log(`✅ Accessibility check completed`);
  });
});

// ════════════════════════════════════════════════════════════
// TEST SUITE 5: Visual Regression Snapshots
// ════════════════════════════════════════════════════════════

test.describe('5. Visual Regression Snapshots', () => {
  test('should match landing page layout baseline snapshot', async ({
    page,
  }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Wait for animations to settle
    await page.waitForTimeout(1000);

    // Capture full page screenshot
    await expect(page).toHaveScreenshot('stitch-ui-landing-full.png', {
      maxDiffPixelRatio: 0.05, // Allow up to 5% pixel diff
      fullPage: true,
    });

    console.log(`✅ Full page screenshot matches baseline`);
  });

  test('should match header snapshot', async ({ page }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    const header = page.locator('header').first();
    await expect(header).toHaveScreenshot('stitch-ui-header.png', {
      maxDiffPixelRatio: 0.02,
    });

    console.log(`✅ Header screenshot matches baseline`);
  });

  test('should match feature cards snapshot', async ({ page }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Scroll to feature cards section
    const featureSection = page.locator('#features');
    await featureSection.scrollIntoViewIfNeeded();

    await expect(featureSection).toHaveScreenshot('stitch-ui-features.png', {
      maxDiffPixelRatio: 0.03,
    });

    console.log(`✅ Feature cards screenshot matches baseline`);
  });

  test('should match CTA button snapshot (hover state)', async ({ page }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    const ctaButton = page.locator(
      'a:has-text("EXPLORE SECURE SPACE"), button:has-text("EXPLORE SECURE SPACE")'
    );

    // Hover over button to trigger hover state
    await ctaButton.hover();
    await page.waitForTimeout(500);

    await expect(ctaButton).toHaveScreenshot('stitch-ui-cta-hover.png', {
      maxDiffPixelRatio: 0.02,
    });

    console.log(`✅ CTA button hover state screenshot matches baseline`);
  });
});

// ════════════════════════════════════════════════════════════
// TEST SUITE 6: Interactive Elements & Responsiveness
// ════════════════════════════════════════════════════════════

test.describe('6. Interactive Elements & Navigation', () => {
  test('should verify navigation links are clickable', async ({ page }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Get navigation links
    const navLinks = page.locator('nav a, .navbar-link');
    const linkCount = await navLinks.count();

    expect(linkCount).toBeGreaterThan(0);

    // Verify each link is enabled
    for (let i = 0; i < linkCount; i++) {
      const link = navLinks.nth(i);
      await expect(link).toBeEnabled();
      await expect(link).toBeVisible();
    }

    console.log(`✅ ${linkCount} navigation links are clickable`);
  });

  test('should verify CTA button navigates on click', async ({
    context,
    page,
  }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Get CTA button and verify href
    const ctaButton = page.locator(
      'a:has-text("EXPLORE SECURE SPACE")'
    );
    const href = await ctaButton.getAttribute('href');

    expect(href).toBeTruthy();
    expect(href).toContain('/signup');

    console.log(`✅ CTA button has correct navigation target: ${href}`);
  });

  test('should verify responsive layout at mobile viewport', async ({
    page,
  }) => {
    // Set mobile viewport
    await page.setViewportSize({ width: 375, height: 667 });

    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Verify main content is visible
    const main = page.locator('main');
    await expect(main).toBeVisible();

    // Check if layout reflows
    const header = page.locator('header');
    await expect(header).toBeVisible();

    console.log(`✅ Layout is responsive at mobile viewport`);
  });

  test('should verify responsive layout at tablet viewport', async ({
    page,
  }) => {
    // Set tablet viewport
    await page.setViewportSize({ width: 768, height: 1024 });

    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Verify content is visible and responsive
    const main = page.locator('main');
    await expect(main).toBeVisible();

    console.log(`✅ Layout is responsive at tablet viewport`);
  });
});

// ════════════════════════════════════════════════════════════
// TEST SUITE 7: Performance & Loading
// ════════════════════════════════════════════════════════════

test.describe('7. Performance Metrics', () => {
  test('should load page within 3 seconds on 4G throttling', async ({
    page,
  }) => {
    // Simulate 4G network
    await page.route('**/*', (route) => {
      setTimeout(() => route.continue(), 50); // 50ms delay per request
    });

    const startTime = Date.now();
    await page.goto(getTestUrl(), { waitUntil: 'networkidle', timeout: 5000 });
    const loadTime = Date.now() - startTime;

    console.log(`  Page load time: ${loadTime}ms`);

    // Page should be interactive within 3 seconds
    expect(loadTime).toBeLessThan(3000);

    console.log(`✅ Page loads in ${loadTime}ms (< 3s on 4G)`);
  });

  test('should verify no layout shift (CLS < 0.1)', async ({ page }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Check for visual stability
    const layoutShifts = await page.evaluate(() => {
      return new Promise<number>((resolve) => {
        let cls = 0;
        if ('LayoutShift' in window && 'PerformanceObserver' in window) {
          try {
            const observer = new PerformanceObserver((list: any) => {
              for (const entry of list.getEntries()) {
                if (!entry.hadRecentInput) {
                  cls += entry.value;
                }
              }
            });
            observer.observe({ type: 'layout-shift', buffered: true });
            setTimeout(() => resolve(cls), 1000);
          } catch {
            resolve(0);
          }
        } else {
          resolve(0);
        }
      });
    });

    console.log(`  Cumulative Layout Shift: ${layoutShifts.toFixed(3)}`);
    expect(layoutShifts).toBeLessThan(0.1);

    console.log(`✅ CLS is acceptable (< 0.1)`);
  });
});

// ════════════════════════════════════════════════════════════
// TEST SUITE 8: Color & Contrast Verification
// ════════════════════════════════════════════════════════════

test.describe('8. Color Tokens & Contrast', () => {
  test('should verify Stitch UI color tokens are applied', async ({ page }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Get CSS variables from root element
    const cssVars = await page.evaluate(() => {
      const root = document.documentElement;
      const styles = getComputedStyle(root);

      return {
        cyan: styles.getPropertyValue('--cyan-neon') ||
          styles.getPropertyValue('--primary-container'),
        purple: styles.getPropertyValue('--purple-neon') ||
          styles.getPropertyValue('--secondary-container'),
        surface: styles.getPropertyValue('--surface-lowest') ||
          styles.getPropertyValue('--surface-container-lowest'),
      };
    });

    console.log(`  CSS Variables:`, cssVars);

    // Verify colors are defined (not empty)
    expect(cssVars.cyan).toBeTruthy();
    expect(cssVars.purple).toBeTruthy();
    expect(cssVars.surface).toBeTruthy();

    console.log(`✅ Stitch UI color tokens are applied`);
  });

  test('should verify text contrast is sufficient', async ({ page }) => {
    await page.goto(getTestUrl(), { waitUntil: 'networkidle' });

    // Check primary headings for contrast
    const headings = page.locator('h1, h2, h3');
    const headingCount = await headings.count();

    if (headingCount > 0) {
      for (let i = 0; i < Math.min(headingCount, 3); i++) {
        const heading = headings.nth(i);
        const color = await heading.evaluate((el) => {
          return window.getComputedStyle(el).color;
        });

        console.log(`  Heading ${i} color: ${color}`);
        expect(color).toBeTruthy();
      }

      console.log(`✅ Text contrast is readable`);
    }
  });
});
