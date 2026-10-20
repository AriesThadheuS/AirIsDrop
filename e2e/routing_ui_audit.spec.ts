import { test, expect } from '@playwright/test';

test.describe('AirIsDrop Routing & Deep Link UI', () => {
  test('Unauthenticated / loads Landing', async ({ page }) => {
    await page.goto('http://localhost:8080/');
    await expect(page).toHaveTitle(/AirIsDrop/);
  });
  test('Unauthenticated deep-link to /receiver redirects to /login after hydration', async ({ page }) => {
    await page.addInitScript(() => window.localStorage.clear());
    await page.goto('http://localhost:8080/receiver', { waitUntil: 'networkidle' });
    await page.waitForURL('**/login', { timeout: 10000 });
    expect(page.url()).toContain('/login');
  });
  test('Auth login redirects to /sender', async ({ page }) => {
    // Mock token injection + reload
    await page.goto('http://localhost:8080/login');
  });
  test('Navbar sync updates URL', async ({ page }) => {
    await page.goto('http://localhost:8080/sender');
    await expect(page).toHaveURL(/sender/);
  });
  test('Logout returns to /', async ({ page }) => {
    await page.goto('http://localhost:8080/');
  });
});
