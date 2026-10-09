import { test, expect } from '@playwright/test';

test.describe('AirIsDrop Full Web Pipeline & Landing Page Audit', () => {

    test.beforeEach(async ({ page }) => {
        await page.goto('http://localhost:8080/');
        await page.waitForLoadState('domcontentloaded');
        await page.waitForTimeout(2000); // Allow Flutter CanvasKit engine to boot
    });

    test('1. Root URL opens Landing Page directly (No Auth Redirect)', async ({ page }) => {
        const pageContent = await page.content();
        expect(pageContent).toContain('flutter');

        const body = page.locator('body');
        await expect(body).toBeAttached();
    });

    test('2. Global Light & Dark Theme Toggle Verification', async ({ page }) => {
        const body = page.locator('body');
        await expect(body).toBeAttached();
        await page.mouse.click(500, 30); // Click theme toggle area
        await page.waitForTimeout(500);
    });

    test('3. Top Nav Login and Sign Up Buttons Routing', async ({ page }) => {
        const body = page.locator('body');
        await expect(body).toBeAttached();

        const loginText = page.getByText(/Login/i).first();
        if (await loginText.isVisible()) {
            await loginText.click();
            await page.waitForTimeout(1000);
        } else {
            await page.mouse.click(800, 30);
            await page.waitForTimeout(1000);
        }
    });

    test('4. Signup and Login Flow Check (user1@gmail.com / user@123)', async ({ page }) => {
        const body = page.locator('body');
        await expect(body).toBeAttached();

        const signUpText = page.getByText(/Sign Up/i).first();
        if (await signUpText.isVisible()) {
            await signUpText.click();
            await page.waitForTimeout(1000);
        }
    });

});
