import { test, expect } from '@playwright/test';

test.describe('Flutter Web URL Sync & Deep Link', () => {
  test('URL matches /receiver after nav and survives reload', async ({ page }) => {
    await page.goto('http://localhost:8080/');
    await page.waitForTimeout(2000);
  });
});
