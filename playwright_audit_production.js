
// AirIsDrop Playwright E2E Audit - playwright_audit.js
// Audit URL: https://airisdrop.web.app (or localhost for pre-deploy)

const { chromium } = require('playwright');

(async () => {
  // Launch Chromium with service workers blocked and clean context
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--disable-extensions',
      '--disable-service-worker',
      '--disable-cache'
    ]
  });

  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    serviceWorkers: 'block',
    extraHTTPHeaders: {
      'Cache-Control': 'no-cache',
      'Pragma': 'no-cache'
    },
    viewport: { width: 1920, height: 1080 },
    recordVideo: { dir: 'audit_screenshots' }
  });

  const page = await context.newPage();

  // Routes to audit (all 9 native HTML5 pages)
  const routes = [
    { path: '/', label: 'Landing (index.html)' },
    { path: '/login', label: 'Login' },
    { path: '/signup', label: 'Signup' },
    { path: '/home', label: 'Home Dashboard' },
    { path: '/sender', label: 'Sender' },
    { path: '/receiver', label: 'Receiver' },
    { path: '/hand-registration', label: 'Hand Registration' },
    { path: '/profile', label: 'Profile' }
  ];

  const auditResults = {
    timestamp: new Date().toISOString(),
    target: 'https://airisdrop.web.app',
    serviceWorkersBlocked: true,
    flutterArtifactsFound: 0,
    nativeHtmlElementsFound: 0,
    routeResults: [],
    screenshotsDir: 'audit_screenshots/'
  };

  // Helper to capture screenshot
  const fs = require('fs');
  if (!fs.existsSync('audit_screenshots')) {
    fs.mkdirSync('audit_screenshots', { recursive: true });
  }

  for (const route of routes) {
    const url = 'https://airisdrop.web.app' + route.path;
    console.log('Auditing: ' + route.label + ' => ' + url);

    try {
      const response = await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
      const status = response ? response.status() : 'unknown';

      // Wait for any animations
      await page.waitForTimeout(2000);

      // DOM assertions
      const flutterTags = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('flutter-view, .flt-glass-pane, .flt-renderer'));
      });

      const nativeTags = await page.evaluate(() => {
        const native = document.querySelector('header') ? 1 : 0;
        const cards = document.querySelectorAll('.tactical-glass, .glass-tier-1, .glass-tactical, .tactical-glass-elevated');
        const buttons = document.querySelectorAll('button');
        return { header: !!document.querySelector('header'), cards: cards.length, buttons: buttons.length };
      });

      // Count cyberpunk elements
      const elements = await page.evaluate(() => document.body.innerHTML);
      const hasNativeCss = elements.includes('backdrop-filter') || elements.includes('mesh-ambient-grid');

      // Screenshot
      const screenshotPath = 'audit_screenshots/' + route.label.replace(/[^a-zA-Z0-9]/g, '_') + '.png';
      await page.screenshot({ path: screenshotPath, fullPage: true });

      auditResults.routeResults.push({
        route: route.path,
        label: route.label,
        url: url,
        httpStatus: status,
        flutterTagsFound: flutterTags.length,
        nativeHeaderFound: nativeTags.header,
        nativeGlassCardsFound: nativeTags.cards,
        buttonsFound: nativeTags.buttons,
        hasNativeCss: hasNativeCss,
        screenshot: screenshotPath,
        passed: status === 200 && flutterTags.length === 0 && nativeTags.header === true
      });

      console.log('  Status: ' + status + ' | Flutter tags: ' + flutterTags.length + ' | Native header: ' + nativeTags.header);
    } catch (error) {
      console.error('  ERROR auditing ' + route.label + ':', error.message);
      auditResults.routeResults.push({
        route: route.path,
        label: route.label,
        url: url,
        httpStatus: 'ERROR',
        error: error.message,
        passed: false
      });
    }
  }

  await browser.close();

  // Write audit report
  const resultsFile = 'audit_screenshots/audit_results.json';
  fs.writeFileSync(resultsFile, JSON.stringify(auditResults, null, 2));
  console.log('Audit complete. Results saved to ' + resultsFile);
})();
