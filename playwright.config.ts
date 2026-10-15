import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  timeout: 45000,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [['html', { open: 'never' }], ['list']],

  use: {
    baseURL: process.env.APP_URL || 'http://127.0.0.1:5000',
    trace: 'on-first-retry',
    // Force headless in CI; keep headed locally for visibility
    headless: process.env.CI ? true : false,
    ignoreHTTPSErrors: true,
    launchOptions: {
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--no-sandbox',
        '--disable-setuid-sandbox',
      ],
    },
  },

  // webServer: spins up the Express API before tests and tears it down after.
  // reuseExistingServer is true locally (dev speed) and false in CI (clean state).
  webServer: {
    command: 'node server.js',
    url: 'http://127.0.0.1:5000/health',
    reuseExistingServer: !process.env.CI,
    timeout: 120 * 1000,
    ignoreHTTPSErrors: true,
    env: {
      PORT: process.env.PORT || '5000',
      NODE_ENV: process.env.NODE_ENV || 'test',
      CI: process.env.CI || '',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
