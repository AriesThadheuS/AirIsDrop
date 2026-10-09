/**
 * playwright.audit.config.ts
 * Thin config for running the 360-degree E2E audit spec against production.
 * Usage: npx playwright test --config=playwright.audit.config.ts --headed
 *
 * Scope: ONLY e2e_360_audit.spec.ts
 * Legacy specs (spatial_grab, sender_receiver_p2p) require a local Node
 * backend at localhost:5000 and are excluded here.
 */
import { defineConfig, devices } from '@playwright/test';
import path from 'path';

export default defineConfig({
    testDir: './tests',
    testMatch: ['**/e2e_360_audit.spec.ts', '**/airisdrop_master_audit.spec.ts', '**/airisdrop_200_master_audit.spec.ts', '**/airisdrop_ui_strict_audit.spec.ts', '**/strict_5sector_fullstack_audit.spec.ts'],   // cinematic audit specs
    timeout: 90_000,
    expect: { timeout: 20_000 },

    fullyParallel: false,   // audit tests are stateful — keep sequential
    retries: 0,

    reporter: [
        ['list'],
        ['html', { outputFolder: 'playwright-report-audit', open: 'on-failure' }],
        ['json', { outputFile: 'test-results/audit_results.json' }],
    ],

    use: {
        baseURL: process.env.APP_URL ?? 'https://airisdrop.web.app',
        trace: 'on-first-retry',
        screenshot: 'only-on-failure',
        video: 'retain-on-failure',
        navigationTimeout: 45_000,
        launchOptions: {
            args: [
                '--use-fake-device-for-media-stream',
                '--use-fake-ui-for-media-stream',
                `--use-file-for-fake-video-capture=${path.resolve(__dirname, 'tests/assets/hand_grab_gesture.y4m')
                }`,
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-web-security',
            ],
        },
    },

    projects: [
        {
            name: 'chromium',
            use: { ...devices['Desktop Chrome'] },
        },
    ],

    // No webServer — tests run against production https://airisdrop.web.app
});
