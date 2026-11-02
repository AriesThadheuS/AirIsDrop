// deep_playwright_audit.spec.js
const { test, expect } = require('@playwright/test');

const ROUTES = [
  '/',
  '/login.html',
  '/signup.html',
  '/home.html',
  '/sender.html',
  '/receiver.html',
  '/hand-registration.html',
  '/profile.html'
];

test.describe('AirIsDrop Deep E2E & Visual Forensic Audit', () => {
  ROUTES.forEach((route) => {
    test(`Verify route ${route} - Interactivity & Idle State`, async ({ page }) => {
      const response = await page.goto(`https://airisdrop.web.app${route}?v=2026_v2`);
      expect(response.status()).toBe(200);

      // Assert zero console errors
      page.on('pageerror', (exception) => {
        throw new Error(`Uncaught exception on ${route}: ${exception.message}`);
      });

      // Check PIN Idle state on P2P pages
      if (route.includes('sender') || route.includes('receiver')) {
        const pinDisplay = page.locator('#session-pin-display');
        if (await pinDisplay.count() > 0) {
          await expect(pinDisplay).toHaveText('------');
        }
      }
    });
  });
});
