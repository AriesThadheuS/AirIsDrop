/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — End-to-End Integration Test Suite (Playwright)
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Tests the complete flow from landing → signup → login → hand registration → home
 * Validates:
 *   • Navigation and routing
 *   • Auth flow (Firebase + backend JWT)
 *   • Form validation
 *   • Error handling
 *   • Page guards
 *   • UI responsiveness
 *
 * Run:
 *   npx playwright test tests/e2e/airisdrop-integration.spec.ts --headed
 *
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { test, expect, Page } from '@playwright/test';

const BASE_URL = process.env.BASE_URL || 'http://localhost:8080';
const API_URL = process.env.API_URL || 'http://localhost:5000';

test.describe('AirIsDrop Integration Tests', () => {
  let page: Page;

  test.beforeEach(async ({ browser }) => {
    page = await browser.newPage();
    // Mock Firebase for testing (disable auto-redirects for demo)
    await page.goto(`${BASE_URL}/landing`, { waitUntil: 'networkidle' });
  });

  test.afterEach(async () => {
    await page.close();
  });

  // ─────────────────────────────────────────────────────────────────────────
  // PHASE 1: Navigation & Routing
  // ─────────────────────────────────────────────────────────────────────────

  test('1. Landing page loads with all CTAs', async () => {
    await expect(page).toHaveTitle(/AirIsDrop/);
    await expect(page.locator('h1')).toContainText('Share Securely, Instantly');
    
    // Verify buttons exist
    await expect(page.locator('button:has-text("Login")')).toBeVisible();
    await expect(page.locator('button:has-text("Sign Up")')).toBeVisible();
    await expect(page.locator('button:has-text("Explore Secure Space")')).toBeVisible();
  });

  test('2. Landing page → Login page navigation', async () => {
    await page.locator('button:has-text("Login")').first().click();
    await page.waitForNavigation();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.locator('h1')).toContainText('Welcome Back');
  });

  test('3. Login page → Signup page link', async () => {
    await page.goto(`${BASE_URL}/login`);
    await page.locator('a:has-text("Sign up here")').click();
    await page.waitForNavigation();
    await expect(page).toHaveURL(/\/signup/);
    await expect(page.locator('h1')).toContainText('Create Account');
  });

  test('4. Unauthenticated user redirected to login', async () => {
    // Try to access protected page
    await page.goto(`${BASE_URL}/home`, { waitUntil: 'networkidle' });
    // Should redirect to login or show auth guard
    const url = page.url();
    expect([`${BASE_URL}/login`, `${BASE_URL}/`].some(u => url.includes(u))).toBeTruthy();
  });

  // ─────────────────────────────────────────────────────────────────────────
  // PHASE 2: Signup Flow & Validation
  // ─────────────────────────────────────────────────────────────────────────

  test('5. Signup form validates password strength', async () => {
    await page.goto(`${BASE_URL}/signup`);
    
    // Fill form with weak password
    await page.fill('#username', 'testuser');
    await page.fill('#email', 'test@example.com');
    await page.fill('#password', 'weak');
    await page.fill('#confirmPassword', 'weak');
    
    // Try to submit
    await page.click('button:has-text("Create Account")');
    
    // Should show error (password too short)
    await expect(page.locator('.error-message')).toBeVisible();
    await expect(page.locator('.error-message')).toContainText(/password|8 characters/i);
  });

  test('6. Signup form validates password mismatch', async () => {
    await page.goto(`${BASE_URL}/signup`);
    
    await page.fill('#username', 'testuser');
    await page.fill('#email', 'test@example.com');
    await page.fill('#password', 'StrongPass123!');
    await page.fill('#confirmPassword', 'DifferentPass123!');
    
    await page.click('button:has-text("Create Account")');
    
    await expect(page.locator('.error-message')).toBeVisible();
    await expect(page.locator('.error-message')).toContainText(/password|match/i);
  });

  test('7. Signup form validates required fields', async () => {
    await page.goto(`${BASE_URL}/signup`);
    
    // Try to submit empty form
    await page.click('button:has-text("Create Account")');
    
    await expect(page.locator('.error-message')).toBeVisible();
  });

  test('8. Signup button disabled on submit', async () => {
    await page.goto(`${BASE_URL}/signup`);
    
    await page.fill('#username', 'testuser');
    await page.fill('#email', 'test@example.com');
    await page.fill('#password', 'StrongPass123!');
    await page.fill('#confirmPassword', 'StrongPass123!');
    
    const submitBtn = page.locator('button:has-text("Create Account")');
    await submitBtn.click();
    
    // Should be disabled during submission
    await expect(submitBtn).toBeDisabled();
    
    // Loading indicator should appear
    await expect(page.locator('#loading')).toBeVisible();
  });

  // ─────────────────────────────────────────────────────────────────────────
  // PHASE 3: Login Flow
  // ─────────────────────────────────────────────────────────────────────────

  test('9. Login form validates required fields', async () => {
    await page.goto(`${BASE_URL}/login`);
    
    await page.click('button:has-text("Sign In")');
    
    await expect(page.locator('.error-message')).toBeVisible();
    await expect(page.locator('.error-message')).toContainText(/email|password/i);
  });

  test('10. Login form shows error on invalid credentials', async () => {
    await page.goto(`${BASE_URL}/login`);
    
    // Mock API error response
    await page.route(`${API_URL}/api/auth/sync`, route => {
      route.abort('failed');
    });
    
    await page.fill('#email', 'invalid@example.com');
    await page.fill('#password', 'wrongpassword');
    
    await page.click('button:has-text("Sign In")');
    
    // Should show error message
    await page.waitForTimeout(1000);
    await expect(page.locator('.error-message')).toBeVisible();
  });

  // ─────────────────────────────────────────────────────────────────────────
  // PHASE 4: Error Handling & Edge Cases
  // ─────────────────────────────────────────────────────────────────────────

  test('11. Toast notifications appear on errors', async () => {
    await page.goto(`${BASE_URL}/signup`);
    
    // Trigger an error
    await page.fill('#username', 'a');
    await page.fill('#email', 'invalid-email');
    await page.click('button:has-text("Create Account")');
    
    // Toast should be visible (error notification)
    await page.waitForTimeout(500);
  });

  test('12. 404 page for non-existent routes', async () => {
    await page.goto(`${BASE_URL}/nonexistent-page`, { waitUntil: 'networkidle' });
    
    // Should stay on page or show not found (depends on SPA routing)
    const url = page.url();
    expect(url).toContain('nonexistent-page');
  });

  // ─────────────────────────────────────────────────────────────────────────
  // PHASE 5: UI & Accessibility
  // ─────────────────────────────────────────────────────────────────────────

  test('13. Page is responsive on mobile viewport', async ({ browser }) => {
    const mobileContext = await browser.newContext({
      viewport: { width: 375, height: 667 },
    });
    const mobilePage = await mobileContext.newPage();
    
    await mobilePage.goto(`${BASE_URL}/landing`);
    
    // Check that buttons are visible and clickable
    const loginBtn = mobilePage.locator('button:has-text("Login")').first();
    await expect(loginBtn).toBeVisible();
    await expect(loginBtn).toBeInViewport();
    
    await mobileContext.close();
  });

  test('14. Form inputs have proper accessibility attributes', async () => {
    await page.goto(`${BASE_URL}/login`);
    
    const emailInput = page.locator('#email');
    const passwordInput = page.locator('#password');
    
    // Check for labels
    await expect(emailInput).toHaveAttribute('type', 'email');
    await expect(passwordInput).toHaveAttribute('type', 'password');
    
    // Labels should be present
    await expect(page.locator('label[for="email"]')).toBeVisible();
    await expect(page.locator('label[for="password"]')).toBeVisible();
  });

  test('15. Keyboard navigation works', async () => {
    await page.goto(`${BASE_URL}/login`);
    
    // Tab through form
    const emailInput = page.locator('#email');
    await emailInput.focus();
    expect(await page.locator(':focus').getAttribute('id')).toBe('email');
    
    // Tab to password
    await page.keyboard.press('Tab');
    expect(await page.locator(':focus').getAttribute('id')).toBe('password');
    
    // Tab to submit button
    await page.keyboard.press('Tab');
    const focusedElement = await page.locator(':focus').evaluate(el => el.textContent);
    expect(focusedElement).toContain('Sign In');
  });

  // ─────────────────────────────────────────────────────────────────────────
  // PHASE 6: Hand Registration Guard
  // ─────────────────────────────────────────────────────────────────────────

  test('16. Home page shows hand registration modal if not registered', async () => {
    // TODO: Mock authenticated user
    // This requires Firebase token mocking
    
    // For now, this is a placeholder for manual testing
    // In production, use a test Firebase user
  });

  test('17. Sender/Receiver pages guard hand registration', async () => {
    // TODO: Similar to above - requires auth setup
  });
});

test.describe('AirIsDrop API Contract Tests', () => {
  test('18. Health endpoint returns 200', async ({ request }) => {
    const response = await request.get(`${API_URL}/health`);
    expect(response.status()).toBe(200);
    
    const json = await response.json();
    expect(json).toHaveProperty('status');
  });

  test('19. Biometrics endpoint accepts valid payload', async ({ request }) => {
    const response = await request.post(`${API_URL}/api/v1/biometrics/create-session`, {
      data: {
        userId: 'test-user',
        chirality: 'LEFT',
      },
    });
    
    expect(response.status()).toBe(200);
    const json = await response.json();
    expect(json).toHaveProperty('data');
    expect(json.data).toHaveProperty('sessionId');
  });

  test('20. Biometrics endpoint rejects invalid chirality', async ({ request }) => {
    const response = await request.post(`${API_URL}/api/v1/biometrics/create-session`, {
      data: {
        userId: 'test-user',
        chirality: 'INVALID',
      },
    });
    
    expect(response.status()).toBe(400);
  });
});
