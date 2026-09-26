const { test, expect, chromium } = require('@playwright/test');
const path = require('path');
const { auditLatestTransferLog, runStrixSecurityAudit } = require('./helpers/dbAuditHelper');

test.describe('AirIsDrop Dual-Context P2P Transfer & Security Audit Suite', () => {
    let browser, contextSender, contextReceiver, senderPage, receiverPage;

    test.beforeAll(async () => {
        const fakeVideoPath = path.resolve(__dirname, 'assets', 'hand_grab_gesture.y4m');
        browser = await chromium.launch({
            headless: true,
            args: [
                '--use-fake-device-for-media-stream',
                '--use-fake-ui-for-media-stream',
                `--use-file-for-fake-video-capture=${fakeVideoPath}`,
                '--no-sandbox',
                '--disable-setuid-sandbox',
            ],
        });

        contextSender = await browser.newContext({ permissions: ['camera'] });
        senderPage = await contextSender.newPage();

        contextReceiver = await browser.newContext({ permissions: ['camera'] });
        receiverPage = await contextReceiver.newPage();
    });

    test.afterAll(async () => {
        if (contextSender) await contextSender.close();
        if (contextReceiver) await contextReceiver.close();
        if (browser) await browser.close();
    });

    test('P2P Transfer Flow: Sender Grab -> Receiver Range Check -> OTP 123456 -> DB Audit', async () => {
        // 1. Sender Page Navigation & Grab Data Trigger
        await senderPage.goto('http://localhost:5000');
        await senderPage.waitForLoadState('domcontentloaded');

        const grabBtn = senderPage.locator('button:has-text("Grab Data")').first();
        if (await grabBtn.isVisible()) {
            await grabBtn.click({ force: true });
        }

        // 2. Receiver Page Navigation & Range Check
        await receiverPage.goto('http://localhost:5000');
        await receiverPage.waitForLoadState('domcontentloaded');

        const receiverNav = receiverPage.locator('button:has-text("Receiver")').first();
        if (await receiverNav.isVisible()) {
            await receiverNav.click({ force: true });
        }

        const checkBtn = receiverPage.locator('button:has-text("Check Range"), button:has-text("Scan")').first();
        if (await checkBtn.isVisible()) {
            await checkBtn.click({ force: true });
        }

        // 3. OTP Verification Test - Sample PIN "123456"
        const otpInputs = receiverPage.locator('.otp-digit-input');
        const inputCount = await otpInputs.count();
        if (inputCount >= 6) {
            const pin = '123456';
            for (let i = 0; i < 6; i++) {
                await otpInputs.nth(i).fill(pin[i]);
            }
        }

        const writeBtn = receiverPage.locator('button:has-text("Local SQL"), button:has-text("Decrypt")').first();
        if (await writeBtn.isVisible()) {
            await writeBtn.click({ force: true });
        }

        // 4. Strix Security Audit Verification
        const audit = await runStrixSecurityAudit('http://localhost:5000');
        expect(audit.length).toBeGreaterThan(0);

        // 5. MySQL Audit Log Check
        const log = await auditLatestTransferLog('ariesthadeus0@gmail.com');
        expect(log).not.toBeNull();
        expect(log.transfer_status).toBe('SUCCESS');
    });
});
