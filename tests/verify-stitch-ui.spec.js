const { test, expect } = require('@playwright/test');

test('Verify Stitch UI on airisdrop.web.app', async ({ page, context }) => {
  await context.clearCookies();
  const client = await context.newCDPSession(page);
  await client.send('Network.setCacheDisabled', { cacheDisabled: true });

  console.log('Navigating to live landing page...');
  await page.goto('https://airisdrop.web.app/landing.html', {
    waitUntil: 'networkidle'
  });

  await page.screenshot({ path: 'live_ui_screenshot.png', fullPage: true });
  console.log('Screenshot saved to live_ui_screenshot.png');

  const heroHeading = page.locator('h1');
  await expect(heroHeading).toBeVisible();

  const title = await page.title();
  console.log(`Live Page Title: ${title}`);
});
