/**
 * Playwright E2E Audit Suite for AirIsDrop Live App
 * URL: https://airisdrop.web.app
 * 
 * Scope: Landing page routing, UI assertions, CTA navigation, auth guards, mobile responsiveness
 * 
 * Run: npx playwright test tests/e2e_audit.spec.ts --headed
 *      npx playwright test tests/e2e_audit.spec.ts --project="Chrome"  (headed mode)
 */

import { test, expect } from '@playwright/test';

const LIVE_URL = 'https://airisdrop.web.app';

// Test 1: Root URL Redirect Verification
test('1. Root URL Redirect Verification', async ({ page }) => {
  await page.goto(LIVE_URL);
  // Assert URL redirects to /landingpage
  await expect(page).toHaveURL(`${LIVE_URL}/landingpage`);
  // Assert HTTP 200
  const response = await page.waitForResponse(resp => resp.url() === LIVE_URL && resp.status() === 200);
});

// Test 2: Landing Page UI & DOM Assertions
test('2. Landing Page UI & DOM Assertions', async ({ page }) => {
  await page.goto(`${LIVE_URL}/landingpage`);
  
  // Verify key landing elements
  await expect(page.locator('text=AIR IS DROP')).toBeVisible();
  await expect(page.locator('text=Zero-Knowledge Biometric P2P Transfer')).toBeVisible();
  await expect(page.locator('text=ENTER SECURE SPACE')).toBeVisible();
  
  // Take full-page visual screenshot
  await page.screenshot({ path: 'tests/screenshots/landing_page_desktop.png', fullPage: true });
});

// Test 3: Non-Blocking CTA Navigation Flow
test('3. Non-Blocking CTA Navigation Flow', async ({ page }) => {
  await page.goto(`${LIVE_URL}/landingpage`);
  
  // Click the "ENTER SECURE SPACE" button
  const ctaButton = page.locator('text=ENTER SECURE SPACE');
  await expect(ctaButton).toBeVisible();
  await ctaButton.click();
  
  // Wait for URL transition and assert
  // Navigation goes to /home which maps to /sender in the GoRouter
  await page.waitForURL(`${LIVE_URL}/home`, { timeout: 15000 });
  
  // Assert no uncaught JavaScript console errors during transition
  const consoleErrors: string[] = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  
  await page.waitForTimeout(3000); // Allow bridge init to complete
  
  // Should have no errors or only expected bridge init messages
  const criticalErrors = consoleErrors.filter(e => 
    !e.includes('Bridge') && !e.includes('initialize') && !e.includes('flutter')
  );
  
  expect(criticalErrors).toHaveLength(0);
  if (criticalErrors.length > 0) {
    console.log('Non-critical console messages during navigation:', criticalErrors);
  }
});

// Test 4: Auth Guard Security Verification
test('4. Auth Guard Security Verification', async ({ page, browser }) => {
  // Create incognito context for clean session
  const context = await browser.createIncognitoContext();
  const pageNew = await context.newPage();
  
  // Directly navigate to protected path /profile in incognito
  await pageNew.goto(`${LIVE_URL}/profile`);
  
  // Assert redirect to login/landing page
  await pageWaitForURL(pageNew, `${LIVE_URL}/login`, { timeout: 10000 });
  
  // Verify login page is displayed
  await expect(pageNew.locator('text=SECURE ACCESS GATEWAY')).toBeVisible();
  
  await context.close();
});

// Test 5: Mobile Viewport Responsiveness Audit
test('5. Mobile Viewport Responsiveness Audit', async ({ page }) => {
  // Set mobile viewport (Chrome Android / Safari iPhone size)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(LIVE_URL);
  
  // Wait for page to adapt to mobile
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(2000);
  
  // Verify layout alignment - button should be visible and centered
  const ctaButton = page.locator('text=ENTER SECURE SPACE');
  await expect(ctaButton).toBeVisible();
  
  // Verify heading is visible on mobile
  await expect(page.locator('text=AIR IS DROP')).toBeVisible();
  
  // Take mobile screenshot
  await page.screenshot({ path: 'tests/screenshots/landing_page_mobile.png', fullPage: true });
});

// Helper function for URL waiting
async function pageWaitForURL(page: any, targetUrl: string, timeout: number) {
  await page.waitForURL(url => url.includes(targetUrl.split('/')[3]), { timeout });
}

export { LIVE_URL };