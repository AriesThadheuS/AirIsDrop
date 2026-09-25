const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const TARGET_URLS = [
    'https://airisdrop.web.app',
    'https://airdrop-e819e.web.app'
];

test.describe('AirIsDrop Multi-Site Grey Screen & Deployment Audit', () => {
    const auditResults = [];

    test.beforeAll(async () => {
        const resultsDir = path.join(__dirname, 'test-results');
        if (!fs.existsSync(resultsDir)) {
            fs.mkdirSync(resultsDir, { recursive: true });
        }
    });

    for (let i = 0; i < TARGET_URLS.length; i++) {
        const url = TARGET_URLS[i];
        const siteIndex = i + 1;

        test(`Audit deployment site: ${url}`, async ({ page }) => {
            const consoleErrors = [];
            const failedRequests = [];

            // Capture browser console errors and warnings
            page.on('console', (msg) => {
                if (msg.type() === 'error' || msg.type() === 'warning') {
                    consoleErrors.push(`[${msg.type().toUpperCase()}] ${msg.text()}`);
                }
            });

            // Capture failed HTTP network requests (4xx, 5xx)
            page.on('response', (response) => {
                if (response.status() >= 400) {
                    failedRequests.push(`[HTTP ${response.status()}] ${response.url()}`);
                }
            });

            console.log(`\nNavigating to target ${siteIndex}: ${url}...`);

            let passStatus = 'PASS';
            let greyScreenDetected = 'NO';

            try {
                await page.goto(url, { waitUntil: 'networkidle', timeout: 15000 });
            } catch (err) {
                console.warn(`[Navigation Notice] ${err.message}`);
            }

            // Allow 3 seconds for Flutter canvas & web engine first frame attachment
            await page.waitForTimeout(3000);

            // Barebone Grey Screen & DOM Evaluation
            const pageState = await page.evaluate(() => {
                const bodyBg = window.getComputedStyle(document.body).backgroundColor;
                const canvasElements = document.querySelectorAll('canvas, flutter-view, flt-glass-pane');
                const fallbackActive = document.getElementById('loading-fallback')?.style.display !== 'none';
                const bodyText = document.body.innerText.trim();

                // Standard Flutter web grey screen RGB values: rgb(158, 158, 158) or rgb(128, 128, 128)
                const isGreyBg = bodyBg.includes('158, 158, 158') || bodyBg.includes('128, 128, 128');
                const isCanvasEmpty = canvasElements.length === 0 && !bodyText;

                return {
                    bodyBg,
                    canvasCount: canvasElements.length,
                    isGreyBg,
                    isCanvasEmpty,
                    fallbackActive,
                    bodyText
                };
            });

            if (pageState.isGreyBg || pageState.isCanvasEmpty) {
                greyScreenDetected = 'YES';
                passStatus = 'FAIL';
            }

            // Take snapshot screenshot
            const screenshotPath = path.join(__dirname, 'test-results', `url${siteIndex}_screenshot.png`);
            await page.screenshot({ path: screenshotPath, fullPage: true });
            console.log(`Saved screenshot to: test-results/url${siteIndex}_screenshot.png`);

            auditResults.push({
                url,
                status: passStatus,
                greyScreen: greyScreenDetected,
                consoleErrors: consoleErrors.length > 0 ? consoleErrors : ['None'],
                failedRequests: failedRequests.length > 0 ? failedRequests : ['None'],
                canvasCount: pageState.canvasCount
            });

            expect(greyScreenDetected).toBe('NO');
        });
    }

    test.afterAll(async () => {
        console.log('\n================================================================');
        console.log('         📊 CONSOLIDATED DEPLOYMENT AUDIT REPORT                 ');
        console.log('================================================================\n');

        auditResults.forEach((res, idx) => {
            console.log(`### Site ${idx + 1}: ${res.url}`);
            console.log(`- **Status**: ${res.status === 'PASS' ? '✅ PASS' : '❌ FAIL'}`);
            console.log(`- **Grey Screen Detected?**: ${res.greyScreen}`);
            console.log(`- **Rendered Canvases/Views**: ${res.canvasCount}`);
            console.log(`- **Console Errors (${res.consoleErrors.length})**:`);
            res.consoleErrors.forEach((e) => console.log(`  - ${e}`));
            console.log(`- **Failed Network Requests (${res.failedRequests.length})**:`);
            res.failedRequests.forEach((r) => console.log(`  - ${r}`));
            console.log('----------------------------------------------------------------');
        });
    });
});
