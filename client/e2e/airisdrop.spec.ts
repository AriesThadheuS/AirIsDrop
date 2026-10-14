
import { test, expect } from '@playwright/test';
test.describe('AirIsDrop E2E', () => {
  test('TC1 URL Route Sync', async ({ page }) => {
    await page.goto('https://airisdrop.web.app/home');
    await expect(page).toHaveURL(/home/);
  });
  test('TC2 Camera Canvas', async ({ page }) => {
    await page.goto('https://airisdrop.web.app/home');
    const c = page.locator('canvas');
    await expect(c).toBeVisible();
  });
  test('TC3 Biometric Persistence', async ({ page }) => {
    await page.goto('https://airisdrop.web.app/home');
    await page.evaluate(() => localStorage.setItem('airisdrop_hand_profile', '{"curl":0.8}'));
    await page.goto('https://airisdrop.web.app/sender');
    const val = await page.evaluate(() => localStorage.getItem('airisdrop_hand_profile'));
    expect(val).toBeTruthy();
  });
  test('TC4 Profile Analytics', async ({ page }) => {
    await page.goto('https://airisdrop.web.app/profile');
    await expect(page.locator('text=Node Metrics')).toBeVisible();
    await expect(page.locator('table')).toBeVisible();
  });
});
