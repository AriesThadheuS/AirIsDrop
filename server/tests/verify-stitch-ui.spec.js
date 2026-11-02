const { test, expect } = require('@playwright/test');
test('Verify Stitch UI on airisdrop.web.app', async ({ page, context }) => {
  await context.clearCookies();
  await page.goto('https://airisdrop.web.app/landing.html', { waitUntil: 'networkidle' });
  await page.screenshot({ path: 'live_ui_screenshot.png', fullPage: true });
  const heroHeading = page.locator('h1');
  await expect(heroHeading).toBeVisible();
  console.log('Live Page Title:', await page.title());
});
