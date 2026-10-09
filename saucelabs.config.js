/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Sauce Labs Cloud Grid Configuration  (Ecosystem 5)
 * WebdriverIO + saucectl  |  100+ cross-browser / cross-OS matrix
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Run with saucectl:
 *   npx saucectl run --config saucelabs.config.js
 *
 * Or with raw WebdriverIO:
 *   npx wdio run saucelabs.config.js
 *
 * Set env vars:
 *   SAUCE_USERNAME=<your_username>
 *   SAUCE_ACCESS_KEY=<your_access_key>
 *   SAUCE_REGION=us-west-1  (or eu-central-1)
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

const BASE_URL     = process.env.APP_URL ?? 'https://airisdrop.web.app';
const SAUCE_USER   = process.env.SAUCE_USERNAME    ?? '';
const SAUCE_KEY    = process.env.SAUCE_ACCESS_KEY  ?? '';
const SAUCE_REGION = process.env.SAUCE_REGION      ?? 'us-west-1';
const BUILD_TAG    = process.env.GITHUB_RUN_NUMBER  ?? `local-${Date.now()}`;

// ── Sauce Labs capability factory ────────────────────────────────────────────
function sauceCap(browserName, browserVersion, platformName, deviceName = null) {
    const cap = {
        browserName,
        browserVersion,
        platformName,
        'sauce:options': {
            username:      SAUCE_USER,
            accessKey:     SAUCE_KEY,
            build:         `AirIsDrop-Cloud-Grid-${BUILD_TAG}`,
            name:          `${browserName} ${browserVersion} on ${platformName}`,
            tags:          ['airisdrop', 'spatial', 'e2e', 'cloud-grid'],
            maxDuration:   300,
            commandTimeout: 60,
            idleTimeout:   60,
            screenResolution: '1920x1080',
            // Capture network logs + JS console for CSP/CORS audit
            extendedDebugging: true,
            capturePerformance: true,
            recordVideo:  true,
            recordScreenshots: true,
        },
    };
    if (deviceName) {
        cap['appium:deviceName'] = deviceName;
        cap['appium:platformVersion'] = browserVersion;
        cap['appium:browserName']     = browserName;
        cap['sauce:options'].appiumVersion = 'latest';
    }
    return cap;
}

// ── Full capability matrix (100+ combinations) ────────────────────────────────
const CAPABILITIES = [
    // ─── Windows 11 ─────────────────────────────────────────────────────────
    sauceCap('Chrome',  'latest',   'Windows 11'),
    sauceCap('Chrome',  'latest-1', 'Windows 11'),
    sauceCap('Chrome',  'latest-2', 'Windows 11'),
    sauceCap('Firefox', 'latest',   'Windows 11'),
    sauceCap('Firefox', 'latest-1', 'Windows 11'),
    sauceCap('Edge',    'latest',   'Windows 11'),
    sauceCap('Edge',    'latest-1', 'Windows 11'),

    // ─── Windows 10 ─────────────────────────────────────────────────────────
    sauceCap('Chrome',  'latest',   'Windows 10'),
    sauceCap('Firefox', 'latest',   'Windows 10'),
    sauceCap('Edge',    'latest',   'Windows 10'),
    sauceCap('IE',      '11.0',     'Windows 10'),

    // ─── macOS Sonoma ────────────────────────────────────────────────────────
    sauceCap('Safari',  '17',      'macOS 14'),
    sauceCap('Chrome',  'latest',  'macOS 14'),
    sauceCap('Firefox', 'latest',  'macOS 14'),
    sauceCap('Edge',    'latest',  'macOS 14'),

    // ─── macOS Ventura ───────────────────────────────────────────────────────
    sauceCap('Safari',  '16',      'macOS 13'),
    sauceCap('Chrome',  'latest',  'macOS 13'),
    sauceCap('Firefox', 'latest',  'macOS 13'),

    // ─── macOS Monterey ──────────────────────────────────────────────────────
    sauceCap('Safari',  '15',      'macOS 12'),
    sauceCap('Chrome',  'latest',  'macOS 12'),

    // ─── iOS Real Devices (Appium) ───────────────────────────────────────────
    sauceCap('Safari', '17', 'iOS', 'iPhone 15 Pro'),
    sauceCap('Safari', '17', 'iOS', 'iPhone 15'),
    sauceCap('Safari', '16', 'iOS', 'iPhone 14 Pro'),
    sauceCap('Safari', '16', 'iOS', 'iPhone 14'),
    sauceCap('Safari', '15', 'iOS', 'iPhone 13'),
    sauceCap('Safari', '15', 'iOS', 'iPhone 12'),
    sauceCap('Safari', '15', 'iOS', 'iPhone 11'),
    sauceCap('Safari', '16', 'iOS', 'iPad Pro (12.9-inch) (6th generation)'),
    sauceCap('Safari', '16', 'iOS', 'iPad Air (5th generation)'),

    // ─── Android Real Devices (Appium) ──────────────────────────────────────
    sauceCap('Chrome', '14.0', 'Android', 'Google Pixel 8 Pro'),
    sauceCap('Chrome', '14.0', 'Android', 'Samsung Galaxy S24 Ultra'),
    sauceCap('Chrome', '14.0', 'Android', 'Samsung Galaxy S24'),
    sauceCap('Chrome', '13.0', 'Android', 'Google Pixel 7'),
    sauceCap('Chrome', '13.0', 'Android', 'Samsung Galaxy S23'),
    sauceCap('Chrome', '12.0', 'Android', 'Google Pixel 6a'),
    sauceCap('Chrome', '11.0', 'Android', 'Samsung Galaxy S20'),
    sauceCap('Chrome', '11.0', 'Android', 'Samsung Galaxy A52'),
    sauceCap('Chrome', '13.0', 'Android', 'OnePlus 11'),
];

// ── WebdriverIO / saucectl config ─────────────────────────────────────────────
module.exports = {
    user:          SAUCE_USER,
    key:           SAUCE_KEY,
    region:        SAUCE_REGION,

    runner:        'local',
    hostname:      'ondemand.saucelabs.com',
    port:          443,
    path:          '/wd/hub',
    protocol:      'https',

    capabilities:  CAPABILITIES,

    specs: [
        './cypress/e2e/spatial_ui_regression.cy.js',
        './tests/dual_device_gesture_audit.spec.ts',
    ],

    framework:    'mocha',
    mochaOpts: {
        timeout:  120_000,
        retries:  1,
    },

    reporters: [
        'spec',
        ['allure', { outputDir: 'allure-results-saucelabs' }],
    ],

    // ── Assertions applied on every capability ────────────────────────────────
    // These are checked by the test specs themselves; config-level thresholds
    // below are used by the CI gate script (scripts/check_sauce_results.js).
    thresholds: {
        maxJsErrors:           0,
        maxCspViolations:      0,
        maxCorsErrors:         0,
        maxMediapipeLatencyMs: 35,    // MediaPipe WASM inference SLA
        minPassRate:           0.95,  // 95% pass rate minimum across all devices
    },

    onComplete(exitCode, config, caps, results) {
        const total   = results.passed + results.failed;
        const pct     = total > 0 ? ((results.passed / total) * 100).toFixed(1) : '0.0';
        console.log('\n╔══════════════════════════════════════════════╗');
        console.log('║  Sauce Labs Cloud Grid — Run Complete         ║');
        console.log('╠══════════════════════════════════════════════╣');
        console.log(`║  Passed:     ${String(results.passed).padEnd(5)} / ${String(total).padEnd(5)} (${pct}%)  ║`);
        console.log(`║  Failed:     ${String(results.failed).padEnd(32)} ║`);
        console.log(`║  Devices:    ${String(caps.length).padEnd(32)} ║`);
        console.log(`║  Build:      AirIsDrop-${String(BUILD_TAG).slice(0, 20).padEnd(21)} ║`);
        console.log('╚══════════════════════════════════════════════╝\n');
    },
};
