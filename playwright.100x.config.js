// Dedicated Playwright config for the 100x multi-layer test suite
// Run: npx playwright test --config=playwright.100x.config.js
const { defineConfig, devices } = require('@playwright/test');

module.exports = defineConfig({
  testDir:        './tests/e2e',
  testMatch:      '**/multi_layer_100x.spec.js',
  timeout:        30000,
  fullyParallel:  true,
  workers:        4,
  retries:        0,
  reporter:       [
    ['list'],
    ['json', { outputFile: 'tests/e2e/results_100x_playwright.json' }],
  ],
  use: {
    baseURL:    process.env.BASE_URL || 'https://airisdrop.web.app',
    headless:   true,
    trace:      'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: [
            '--no-sandbox',
            '--disable-dev-shm-usage',
            '--disable-web-security',
            '--use-fake-ui-for-media-stream',
            '--use-fake-device-for-media-stream',
          ],
        },
      },
    },
  ],
});
