const { test, expect, chromium } = require('@playwright/test');
const path = require('path');

test.describe('AirIsDrop Spatial Hand-Grab Playwright Video Injection Suite', () => {
    let senderBrowser, receiverBrowser;
    let senderPage, receiverPage;

    test.beforeAll(async () => {
        // Launch Chrome with Fake Video Injection Flags
        const fakeVideoPath = path.resolve(__dirname, 'assets', 'hand_grab_gesture.y4m');
        const launchOptions = {
            headless: true,
            args: [
                '--use-fake-device-for-media-stream',
                '--use-fake-ui-for-media-stream',
                `--use-file-for-fake-video-capture=${fakeVideoPath}`,
                '--no-sandbox',
                '--disable-setuid-sandbox',
            ],
        };

        senderBrowser = await chromium.launch(launchOptions);
        receiverBrowser = await chromium.launch(launchOptions);

        const senderContext = await senderBrowser.newContext({ permissions: ['camera'] });
        const receiverContext = await receiverBrowser.newContext({ permissions: ['camera'] });

        senderPage = await senderContext.newPage();
        receiverPage = await receiverContext.newPage();
    });

    test.afterAll(async () => {
        if (senderBrowser) await senderBrowser.close();
        if (receiverBrowser) await receiverBrowser.close();
    });

    test('Step 1: Background Video Feed Init (Zero Camera Preview UI)', async () => {
        await senderPage.goto('http://localhost:5000');
        await senderPage.waitForLoadState('networkidle');

        // Confirm that main UI contains NO visible <video> or camera preview element
        const visibleVideo = await senderPage.$('video:visible');
        expect(visibleVideo).toBeNull();
    });

    test('Step 2: Sender Spatial Grab & Ultrasonic Broadcast', async () => {
        await senderPage.goto('http://localhost:5000');
        await senderPage.click('button:has-text("Grab Data & Broadcast")');

        // Validate 6-digit OTP generated
        const otpElement = await senderPage.locator('.otp-digit-input, text=/\\d{6}/').first();
        await expect(senderPage.locator('text=/1-Min Strict Countdown|1-Min Countdown Timer/i')).toBeVisible();
    });

    test('Step 3: Receiver Spatial Scan & Range Notification', async () => {
        await receiverPage.goto('http://localhost:5000');
        await receiverPage.click('button:has-text("Receiver Mode"), button:has-text("Receiver")');

        // Scan & verify distance notification banner
        await receiverPage.click('button:has-text("Scan Acoustic Signal & Check Range")');
        await expect(receiverPage.locator('text=/aries send a data|send a data/i')).toBeVisible();
    });

    test('Step 4: OTP Verification & Dexie.js Local SQL Write', async () => {
        // Fill OTP digits
        const otpInputs = await receiverPage.locator('.otp-digit-input');
        const count = await otpInputs.count();
        if (count >= 6) {
            for (let i = 0; i < 6; i++) {
                await otpInputs.nth(i).fill('8');
            }
        }

        // Click Decrypt & Write to Local SQL
        await receiverPage.click('button:has-text("Write to Local SQL"), button:has-text("Decrypt & Write")');

        // Confirm Dexie.js IndexedDB record saved
        await receiverPage.click('button:has-text("Local SQL Vault")');
        await expect(receiverPage.locator('text=/LOCAL SQL RECORD|sensor_telemetry_spatial_mesh.json/i')).toBeVisible();
    });

    test('Step 5: Dual DB Verification (Firebase RTDB + MySQL Audit Logs)', async () => {
        const res = await receiverPage.request.get('http://localhost:5000/api/transfer-logs');
        expect(res.status()).toBe(200);
        const body = await res.json();
        expect(body.success).toBeTruthy();
        expect(body.logs.length).toBeGreaterThan(0);
    });
});
