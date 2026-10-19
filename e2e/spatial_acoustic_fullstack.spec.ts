import { test, expect } from '@playwright/test';

test.describe('AirIsDrop Spatial Acoustic & Camera Lifecycle E2E Suite', () => {
  let consoleErrors: string[] = [];

  test.beforeEach(async ({ page }) => {
    consoleErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
  });

  test('01. Landing Page Navigation & Viewport Audit', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveTitle(/AirIsDrop/i);
    const sendBtn = page.locator('text=Send File').or(page.locator('button:has-text("Send")'));
    const receiveBtn = page.locator('text=Receive File').or(page.locator('button:has-text("Receive")'));
    if (await sendBtn.count() > 0) { await expect(sendBtn.first()).toBeVisible(); }
  });

  test('02. Auth Pages Inspection (/login, /signup)', async ({ page }) => {
    await page.goto('/#/login');
    await page.waitForTimeout(2000);
    expect(consoleErrors.filter(e => e.includes('Uncaught'))).toHaveLength(0);
    await page.goto('/#/signup');
    await page.waitForTimeout(2000);
    expect(consoleErrors.filter(e => e.includes('Uncaught'))).toHaveLength(0);
  });

  test('03. Sender Page & Hand Registration Camera Lifecycle', async ({ page }) => {
    await page.goto('/#/sender');
    await page.waitForTimeout(2000);
    const isCameraActiveOnIdle = await page.evaluate(() => {
      const mediaWindow = window as any;
      return mediaWindow.activeMediaStream ? mediaWindow.activeMediaStream.active : false;
    });
    expect(isCameraActiveOnIdle).toBeFalsy();
    const regWizardBtn = page.locator('text=Hand Registration').or(page.locator('button:has-text("Register")'));
    if (await regWizardBtn.count() > 0) {
      await regWizardBtn.first().click();
      await page.waitForTimeout(1500);
      const isCameraActiveInWizard = await page.evaluate(() => {
        const mediaWindow = window as any;
        return mediaWindow.activeMediaStream ? mediaWindow.activeMediaStream.active : false;
      });
      expect(isCameraActiveInWizard).toBeTruthy();
      const closeBtn = page.locator('text=Cancel').or(page.locator('button:has-text("Cancel")'));
      if (await closeBtn.count() > 0) {
        await closeBtn.first().click();
        await page.waitForTimeout(1000);
        const isCameraStoppedOnClose = await page.evaluate(() => {
          const mediaWindow = window as any;
          if (!mediaWindow.activeMediaStream) return true;
          return mediaWindow.activeMediaStream.getTracks().every((t: MediaStreamTrack) => t.readyState === 'ended');
        });
        expect(isCameraStoppedOnClose).toBeTruthy();
      }
    }
  });

  test('04. Receiver Page Acoustic Listening & Audio Lifecycle', async ({ page }) => {
    await page.goto('/#/receiver');
    await page.waitForTimeout(2000);
    const listenBtn = page.locator('text=Start Listening').or(page.locator('button:has-text("Listen")'));
    if (await listenBtn.count() > 0) {
      await listenBtn.first().click();
      await page.waitForTimeout(2000);
      const stopListenBtn = page.locator('text=Stop Listening').or(page.locator('button:has-text("Stop")'));
      if (await stopListenBtn.count() > 0) { await stopListenBtn.first().click(); await page.waitForTimeout(1000); }
    }
  });

  test('05. Profile Page Dashboard Audit', async ({ page }) => {
    await page.goto('/#/profile');
    await page.waitForTimeout(2000);
    expect(consoleErrors.filter(e => e.includes('Fatal'))).toHaveLength(0);
  });
});
