const { defineConfig, devices } = require('@playwright/test');
module.exports = defineConfig({
  testDir:       './tests/visual',
  testMatch:     '**/stitch_exact_parity.spec.js',
  timeout:       30000,
  fullyParallel: true,
  workers:       4,
  retries:       0,
  reporter:      [['list'], ['json', { outputFile: 'tests/visual/results_stitch_parity.json' }]],
  use: {
    baseURL:    process.env.BASE_URL || 'https://airisdrop.web.app',
    headless:   true,
    trace:      'off',
    screenshot: 'only-on-failure',
  },
  projects: [{
    name: 'chromium',
    use: {
      ...devices['Desktop Chrome'],
      viewport: { width: 1440, height: 900 },
      launchOptions: {
        args: ['--no-sandbox','--disable-dev-shm-usage','--use-fake-ui-for-media-stream'],
      },
    },
  }],
});
