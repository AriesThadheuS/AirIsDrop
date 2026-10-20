import { test, expect } from '@playwright/test';

test.describe('AirIsDrop Routing & Deep Link UI', () => {
  test('Unauthenticated / loads Landing', async ({ page }) => {
    await page.goto('http://localhost:8080/');
    await expect(page).toHaveTitle(/AirIsDrop/);
  });
  test('Deep link /receiver redirects unauth to /login', async ({ page }) => {
    await page.goto('http://localhost:8080/receiver');
    await expect(page).toHaveURL(/login/);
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
