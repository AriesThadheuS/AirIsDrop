/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — WebdriverIO + Appium Configuration  (Ecosystem 2)
 * Android 14 API 34 Emulator  ×  iOS 17.2 Simulator
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Run with:
 *   npx wdio run tests/appium.wdio.config.js
 *
 * Prerequisites:
 *   npm install --save-dev webdriverio @wdio/cli @wdio/local-runner
 *                          @wdio/mocha-framework @wdio/spec-reporter
 *                          @wdio/appium-service
 *   npx appium driver install uiautomator2
 *   npx appium driver install xcuitest          # macOS only
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

const path = require('path');

// ── Shared Chromium fake-media flags for Android Chrome ──────────────────────
const CHROME_ARGS = [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-gpu',
];

// ── Capability matrix ─────────────────────────────────────────────────────────
const CAPABILITIES = [
    // ── Android 14 / API 34 ────────────────────────────────────────────────
    {
        platformName:              'Android',
        'appium:automationName':     'UiAutomator2',
        'appium:deviceName':         process.env.ANDROID_DEVICE ?? 'emulator-5554',
        'appium:platformVersion':    '14.0',
        'appium:browserName':        'Chrome',
        'appium:chromedriverExecutable': process.env.CHROMEDRIVER_PATH ?? '',
        'appium:autoGrantPermissions': true,
        'appium:newCommandTimeout':  60,
        'appium:chromeOptions': {
            args: CHROME_ARGS,
        },
        'goog:loggingPrefs': {
            browser: 'SEVERE',
            performance: 'ALL',
        },
        // Identify this capability in test logs
        'wdio:maxInstances': 1,
        tags: ['android'],
    },

    // ── iOS 17.2 / iPhone 14 Simulator ─────────────────────────────────────
    // NOTE: macOS + Xcode required; skipped automatically on non-macOS CI
    ...(process.platform === 'darwin' ? [{
        platformName:              'iOS',
        'appium:automationName':     'XCUITest',
        'appium:deviceName':         process.env.IOS_DEVICE ?? 'iPhone 14',
        'appium:platformVersion':    '17.2',
        'appium:browserName':        'Safari',
        'appium:safariInitialUrl':   process.env.APP_URL ?? 'https://airisdrop.web.app',
        'appium:newCommandTimeout':  60,
        'appium:simulatorStartupTimeout': 90_000,
        // Allow WebRTC on simulator
        'appium:safariAllowPopups': true,
        'appium:safariOpenLinksInBackground': false,
        'wdio:maxInstances': 1,
        tags: ['ios'],
    }] : []),
];

exports.config = {
    // ── Runner ────────────────────────────────────────────────────────────────
    runner: 'local',

    // ── Appium server ─────────────────────────────────────────────────────────
    hostname: process.env.APPIUM_HOST ?? '127.0.0.1',
    port:     Number(process.env.APPIUM_PORT ?? 4723),
    path:     '/',

    // ── Capabilities ──────────────────────────────────────────────────────────
    capabilities: CAPABILITIES,

    // ── Spec files ────────────────────────────────────────────────────────────
    specs: [
        path.join(__dirname, 'appium_native_web.spec.js'),
    ],

    // ── Timeouts ──────────────────────────────────────────────────────────────
    connectionRetryTimeout: 30_000,
    connectionRetryCount:   2,
    waitforTimeout:         15_000,
    mochaOpts: {
        timeout: 90_000,
        retries: 1,
    },

    // ── Framework ─────────────────────────────────────────────────────────────
    framework: 'mocha',

    // ── Reporters ─────────────────────────────────────────────────────────────
    reporters: [
        'spec',
        ['allure', {
            outputDir:        'allure-results',
            disableWebdriverStepsReporting: false,
            disableWebdriverScreenshotsReporting: false,
        }],
    ],

    // ── Services ──────────────────────────────────────────────────────────────
    services: [
        ['appium', {
            // Auto-start the Appium server before tests
            command:  'appium',
            args: {
                relaxedSecurity:      true,
                allowInsecure:        ['chromedriver_autodownload'],
                usePlugins:           ['execute-driver'],
                logLevel:             'info',
            },
        }],
    ],

    // ── Hooks ─────────────────────────────────────────────────────────────────
    onPrepare() {
        console.log('🚀 [Appium] Starting dual-device test suite…');
        console.log(`   Android: ${process.env.ANDROID_DEVICE ?? 'emulator-5554'}`);
        if (process.platform === 'darwin') {
            console.log(`   iOS:     ${process.env.IOS_DEVICE ?? 'iPhone 14 (17.2)'}`);
        } else {
            console.log('   iOS:     SKIPPED (macOS + Xcode required)');
        }
    },

    beforeSession(_config, caps) {
        console.log(`\n[Appium] Starting session: ${caps.platformName} ${caps['appium:platformVersion']}`);
    },

    afterSession(_config, caps) {
        console.log(`[Appium] Session complete: ${caps.platformName}`);
    },

    onComplete(exitCode) {
        console.log(`\n[Appium] Suite complete. Exit code: ${exitCode}`);
    },
};
