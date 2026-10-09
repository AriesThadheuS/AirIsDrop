import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const LIVE_URL = 'https://airisdrop.web.app';
const LOG_FILE = path.join(process.cwd(), 'INSPECT_ERRORS_LOG.json');

interface ErrorLog {
    timestamp: string;
    consoleErrors: string[];
    consoleWarnings: string[];
    pageErrors: string[];
    failedRequests: Array<{ method: string; url: string; errorText: string }>;
    networkErrors: Array<{ url: string; status: number; statusText: string }>;
    corsErrors: string[];
    swStatus: { count: number; active: boolean };
    domMetrics: {
        videoElements: Array<{ id: string; clientWidth: number; clientHeight: number; srcObject: boolean }>;
        canvasElements: Array<{ clientWidth: number; clientHeight: number }>;
    };
}

const capturedLog: ErrorLog = {
    timestamp: new Date().toISOString(),
    consoleErrors: [],
    consoleWarnings: [],
    pageErrors: [],
    failedRequests: [],
    networkErrors: [],
    corsErrors: [],
    swStatus: { count: 0, active: false },
    domMetrics: { videoElements: [], canvasElements: [] },
};

test.use({
    launchOptions: {
        args: [
            '--use-fake-ui-for-media-stream',
            '--use-fake-device-for-media-stream',
            '--disable-blink-features=AutomationControlled',
        ],
        headless: false,
    },
    permissions: ['camera', 'microphone', 'geolocation'],
    geolocation: { latitude: 37.7749, longitude: -122.4194 },
});

test.describe('Live Production Deep Inspection & Diagnostic Suite', () => {
    test('Inspect live production application for errors', async ({ page }) => {
        console.log('[Inspector] 🚀 Launching deep inspection on', LIVE_URL);

        let errorCount = 0;
        let warningCount = 0;
        page.on('console', (msg) => {
            const type = msg.type();
            const text = msg.text();
            if (type === 'error' && errorCount < 20) {
                capturedLog.consoleErrors.push(text);
                if (text.includes('CORS') || text.includes('Access-Control-Allow-Origin')) {
                    capturedLog.corsErrors.push(text);
                }
                errorCount++;
            } else if (type === 'warning' && warningCount < 20) {
                capturedLog.consoleWarnings.push(text);
                warningCount++;
            }
        });

        page.on('pageerror', (err) => {
            capturedLog.pageErrors.push(err.toString());
        });

        page.on('requestfailed', (req) => {
            capturedLog.failedRequests.push({
                method: req.method(),
                url: req.url(),
                errorText: req.failure()?.errorText || 'Unknown request failure',
            });
        });

        page.on('response', (res) => {
            if (res.status() >= 400) {
                capturedLog.networkErrors.push({
                    url: res.url(),
                    status: res.status(),
                    statusText: res.statusText(),
                });
            }
        });

        // 2. Navigate and bypass Service Worker cache
        await page.goto(LIVE_URL, { waitUntil: 'domcontentloaded' });

        // Unregister Service Workers
        const swResult = await page.evaluate(async () => {
            if ('serviceWorker' in navigator) {
                const regs = await navigator.serviceWorker.getRegistrations();
                let unregCount = 0;
                for (const reg of regs) {
                    await reg.unregister();
                    unregCount++;
                }
                return { count: regs.length, unregistered: unregCount };
            }
            return { count: 0, unregistered: 0 };
        });

        capturedLog.swStatus = {
            count: swResult.count,
            active: swResult.count > 0 && swResult.unregistered < swResult.count,
        };
        console.log('[Inspector] Service Worker unregister count:', swResult.unregistered);

        await page.waitForTimeout(2000);

        // 3. UI Interactions & Tab Audits
        const sendTab = page.getByText('SEND', { exact: true }).first();
        if (await sendTab.isVisible().catch(() => false)) {
            await sendTab.click().catch(() => { });
            await page.waitForTimeout(500);
        }

        const receiveTab = page.getByText('RECEIVE', { exact: true }).first();
        if (await receiveTab.isVisible().catch(() => false)) {
            await receiveTab.click().catch(() => { });
            await page.waitForTimeout(500);
        }

        // 4. Modal Interactions (HUD & Hand Registration)
        const hudTrigger = page.getByText(/Diagnostic|HUD|System Diagnostic/i).first();
        if (await hudTrigger.isVisible().catch(() => false)) {
            await hudTrigger.click().catch(() => { });
            await page.waitForTimeout(1000);
            const closeHud = page.getByText(/CLOSE|Close/i).first();
            if (await closeHud.isVisible().catch(() => false)) {
                await closeHud.click().catch(() => { });
                await page.waitForTimeout(500);
            }
        }

        const wizardTrigger = page.getByText(/Register Hand|Registration Wizard|Hand Wizard/i).first();
        if (await wizardTrigger.isVisible().catch(() => false)) {
            await wizardTrigger.click().catch(() => { });
            await page.waitForTimeout(2000);
        }

        // 5. DOM & Stream Inspection
        capturedLog.domMetrics.videoElements = await page.evaluate(() => {
            const vids = Array.from(document.querySelectorAll('video'));
            return vids.map(v => ({
                id: v.id || 'unnamed',
                clientWidth: v.clientWidth,
                clientHeight: v.clientHeight,
                srcObject: !!v.srcObject,
            }));
        });

        capturedLog.domMetrics.canvasElements = await page.evaluate(() => {
            const canv = Array.from(document.querySelectorAll('canvas'));
            return canv.map(c => ({
                clientWidth: c.clientWidth,
                clientHeight: c.clientHeight,
            }));
        });

        console.log('[Inspector] DOM Video Elements:', JSON.stringify(capturedLog.domMetrics.videoElements));
        console.log('[Inspector] DOM Canvas Elements:', JSON.stringify(capturedLog.domMetrics.canvasElements));

        // Save Inspection Log
        fs.writeFileSync(LOG_FILE, JSON.stringify(capturedLog, null, 2));
        console.log('[Inspector] Saved error inspection log to INSPECT_ERRORS_LOG.json');
    });
});
