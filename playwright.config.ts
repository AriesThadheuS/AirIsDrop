import { defineConfig, devices } from '@playwright/test';

/**
 * AirIsDrop Playwright Configuration
 * - Multi-browser support with fake media stream for camera/microphone mocking
 * - Chromium-based execution with MediaPipe browser simulation
 * - Designed for distributed E2E testing (Sender + Receiver contexts)
 */
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  timeout: 30000,
  expect: { timeout: 10000 },
  fullyParallel: false, // Sequential execution for context management
  retries: 0, // No retries; audit each failure

  reporter: [
    ['html', { open: 'never', outputFolder: 'playwright-report-audit' }],
    ['json', { outputFile: 'test-results/results.json' }],
    ['list'],
    ['junit', { outputFile: 'test-results/junit.xml' }],
  ],

  use: {
    baseURL: 'https://airisdrop.web.app',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    navigationTimeout: 15000,
    actionTimeout: 10000,
  },

  webServer: [
    // Express API Server
    {
      command: 'node server/server.js',
      port: 5000,
      reuseExistingServer: true,
      timeout: 120000,
    },
  ],

  projects: [
    {
      name: 'chromium-media-mock',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: [
            // Media stream mocking
            '--use-fake-ui-for-media-stream',
            '--use-fake-device-for-media-stream',
            '--allow-file-access-from-files',
            // Performance optimizations
            '--disable-blink-features=AutomationControlled',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            // WebRTC optimizations
            '--enable-features=WebRtcHideLocalIpsWithMdns',
          ],
          headless: false, // Show browser for visual verification
        },
        // Grant camera & microphone permissions
        permissions: ['camera', 'microphone'],
        geolocation: { latitude: 37.7749, longitude: -122.4194 }, // SF for testing
        locale: 'en-US',
        timezoneId: 'America/Los_Angeles',
      },
    },

    {
      name: 'firefox-media-mock',
      use: {
        ...devices['Desktop Firefox'],
        launchOptions: {
          args: [
            '--disable-blink-features=AutomationControlled',
          ],
          firefoxUserPrefs: {
            'media.navigator.permission.disabled': true,
            'media.stream.fake': true,
          },
          headless: false,
        },
      },
    },

    {
      name: 'webkit-media-mock',
      use: {
        ...devices['Desktop Safari'],
        launchOptions: {
          headless: false,
        },
      },
    },
  ],

  globalSetup: require.resolve('./tests/global-setup.ts'),
  globalTeardown: require.resolve('./tests/global-teardown.ts'),
});
