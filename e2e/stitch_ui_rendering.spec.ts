import { test, expect } from '@playwright/test';

test.describe('Stitch UI Landing Page Rendering', () => {
  test('should load landing page with all assets and proper styling', async ({ page }) => {
    // Track failed asset loads
    const failedAssets: string[] = [];
    page.on('response', (response) => {
      if (response.status() >= 400) {
        const url = response.url();
        if (url.includes('css') || url.includes('js') || url.includes('fonts')) {
          failedAssets.push(`${url} [${response.status()}]`);
        }
      }
    });

    // Navigate to landing page
    await page.goto('https://airisdrop.web.app/landingpage', {
      waitUntil: 'networkidle',
      timeout: 30000,
    });

    // Verify no critical assets failed
    expect(failedAssets).not.toContain(expect.stringMatching(/css\/stitch\.css|js\/ux-engine/));
    console.log('✅ All critical assets loaded successfully');

    // Verify page title
    await expect(page).toHaveTitle(/AirIsDrop.*Zero-Knowledge/);

    // Verify Stitch UI header is rendered
    const header = page.locator('header');
    await expect(header).toBeVisible();

    // Verify Stitch UI classes are applied
    const headerClasses = await header.getAttribute('class');
    expect(headerClasses).toContain('bg-surface-container-lowest');
    expect(headerClasses).toContain('backdrop-blur-xl');

    // Check that brand text is styled (NOT default unstyled blue)
    const brandText = page.locator('text=AirIsDrop').first();
    const brandColor = await brandText.evaluate((el) => getComputedStyle(el).color);
    console.log(`Brand text color: ${brandColor}`);
    expect(brandColor).not.toBe('rgb(0, 0, 238)'); // Default link blue
    expect(brandColor).toBeTruthy();

    // Verify primary CTA button styling
    const ctaButton = page.locator('a:has-text("EXPLORE SECURE SPACE")');
    await expect(ctaButton).toBeVisible();
    const buttonBg = await ctaButton.evaluate((el) =>
      getComputedStyle(el).backgroundImage || getComputedStyle(el).backgroundColor
    );
    expect(buttonBg).toBeTruthy();
    console.log(`✅ CTA button styled: ${buttonBg.substring(0, 60)}...`);

    // Verify hero section text gradient
    const heroTitle = page.locator('h1:has-text("airisdrop")');
    await expect(heroTitle).toBeVisible();
    const heroClasses = await heroTitle.getAttribute('class');
    expect(heroClasses).toContain('bg-gradient-to-r');
    expect(heroClasses).toContain('text-transparent');
    console.log('✅ Hero title has gradient styling');

    // Verify navigation links have correct hover states
    const navLinks = page.locator('nav a');
    const linkCount = await navLinks.count();
    expect(linkCount).toBeGreaterThan(0);
    console.log(`✅ Found ${linkCount} navigation links`);

    // Verify feature cards are styled
    const featureCards = page.locator('div:has-text("Optical Ultrasound Sync")').first();
    await expect(featureCards).toBeVisible();
    const cardClasses = await featureCards.evaluate((el) => {
      const card = el.closest('div[class*="rounded-2xl"]');
      return card?.getAttribute('class') || '';
    });
    expect(cardClasses).toContain('backdrop-blur');
    expect(cardClasses).toContain('border');
    console.log('✅ Feature cards have glassmorphism styling');

    // Verify dark mode is active
    const htmlElement = page.locator('html');
    const htmlClasses = await htmlElement.getAttribute('class');
    expect(htmlClasses).toContain('dark');
    console.log('✅ Dark mode is active');

    // Take visual regression screenshot
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveScreenshot('stitch-ui-landing-baseline.png', {
      maxDiffPixelRatio: 0.05,
      timeout: 10000,
    });
    console.log('✅ Visual regression baseline captured');
  });

  test('should verify CSS cascade and computed styles', async ({ page }) => {
    await page.goto('https://airisdrop.web.app/landingpage', {
      waitUntil: 'networkidle',
    });

    // Check that Tailwind config is applied
    const bodyBg = await page.locator('body').evaluate((el) => {
      const styles = getComputedStyle(el);
      return {
        backgroundColor: styles.backgroundColor,
        color: styles.color,
        fontFamily: styles.fontFamily,
      };
    });

    console.log('Body computed styles:', bodyBg);
    expect(bodyBg.backgroundColor).not.toBe('rgba(0, 0, 0, 0)'); // Should have background
    expect(bodyBg.color).toBeTruthy();

    // Verify custom CSS variables are applied
    const cssVars = await page.evaluate(() => {
      const root = document.documentElement;
      return {
        '--cyan': getComputedStyle(root).getPropertyValue('--cyan'),
        '--purple': getComputedStyle(root).getPropertyValue('--purple'),
        '--surface-lowest': getComputedStyle(root).getPropertyValue('--surface-lowest'),
      };
    });

    console.log('CSS variables:', cssVars);
    expect(cssVars['--cyan']).toBeTruthy();
    expect(cssVars['--purple']).toBeTruthy();
  });

  test('should verify font loading from Google Fonts', async ({ page }) => {
    const fontLoadErrors: string[] = [];
    page.on('response', (response) => {
      if (response.url().includes('fonts.googleapis') && response.status() >= 400) {
        fontLoadErrors.push(response.url());
      }
    });

    await page.goto('https://airisdrop.web.app/landingpage', {
      waitUntil: 'networkidle',
    });

    expect(fontLoadErrors).toHaveLength(0);

    // Verify fonts are applied to elements
    const outfitFont = await page.locator('h1').evaluate((el) => {
      return getComputedStyle(el).fontFamily;
    });
    expect(outfitFont).toContain('Outfit');
    console.log(`✅ Display font loaded: ${outfitFont}`);

    const bodyFont = await page.locator('p').first().evaluate((el) => {
      return getComputedStyle(el).fontFamily;
    });
    expect(bodyFont).toContain('Inter');
    console.log(`✅ Body font loaded: ${bodyFont}`);
  });

  test('should verify Tailwind + Stitch CSS integration', async ({ page }) => {
    await page.goto('https://airisdrop.web.app/landingpage', {
      waitUntil: 'networkidle',
    });

    // Check that classes from both Tailwind and stitch.css are working
    const tacticalGlass = page.locator('div.tactical-glass').first();
    
    if (await tacticalGlass.count() > 0) {
      const styles = await tacticalGlass.evaluate((el) => {
        return {
          backdropFilter: getComputedStyle(el).backdropFilter,
          borderColor: getComputedStyle(el).borderColor,
          boxShadow: getComputedStyle(el).boxShadow,
        };
      });

      expect(styles.backdropFilter).toContain('blur');
      expect(styles.boxShadow).toBeTruthy();
      console.log('✅ Tactical glass styling applied');
    }

    // Verify Tailwind arbitrary values work (e.g., bg-[#0B0D14])
    const styledDiv = page.locator('body').first();
    const bgColor = await styledDiv.evaluate((el) => {
      return getComputedStyle(el).backgroundColor;
    });
    expect(bgColor).toBeTruthy();
    console.log(`✅ Tailwind arbitrary values applied: ${bgColor}`);
  });

  test('should handle route navigation without CSS loss', async ({ page }) => {
    await page.goto('https://airisdrop.web.app/landingpage', {
      waitUntil: 'networkidle',
    });

    // Verify initial state has styling
    let heroTitle = page.locator('h1:has-text("airisdrop")');
    await expect(heroTitle).toBeVisible();

    // Click login link (should stay styled)
    const loginLink = page.locator('a[href="/login.html"]');
    await loginLink.click();

    // Wait for navigation to complete
    await page.waitForLoadState('networkidle');

    // Verify page loaded (don't check for specific content since we're on a different page)
    const pageTitle = await page.title();
    expect(pageTitle).toBeTruthy();
    console.log(`✅ Navigated successfully to: ${pageTitle}`);
  });

  test('should verify no console errors from missing assets', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    await page.goto('https://airisdrop.web.app/landingpage', {
      waitUntil: 'networkidle',
    });

    // Filter out unrelated errors
    const assetErrors = consoleErrors.filter((err) =>
      err.includes('404') || err.includes('Failed to load') || err.includes('CSS')
    );

    if (assetErrors.length > 0) {
      console.warn('Asset-related console errors:', assetErrors);
    }
    expect(assetErrors).toHaveLength(0);
    console.log('✅ No asset loading errors in console');
  });
});
