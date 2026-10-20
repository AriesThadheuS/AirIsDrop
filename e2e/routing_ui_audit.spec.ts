import { test, expect } from '@playwright/test';

test.describe('AirIsDrop Routing & UI Audit', () => {
  test('Unauthenticated user on / sees Landing Page', async ({ page }) => {
    await page.goto('http://127.0.0.1:8080/');
    await expect(page).toHaveURL('http://127.0.0.1:8080/');
  });

  test('Unauthenticated deep-link to /receiver redirects to /login', async ({ page }) => {
    await page.addInitScript(() => window.localStorage.clear());
    await page.goto('http://127.0.0.1:8080/receiver', { waitUntil: 'networkidle' });
    await page.waitForURL('**/login', { timeout: 10000 });
    expect(page.url()).toContain('/login');
  });
});
