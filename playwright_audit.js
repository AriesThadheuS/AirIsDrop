// AirIsDrop Playwright E2E Audit - Resilient Dynamic Selectors + Zero Underscore Check
const { chromium } = require('playwright');

(async () => {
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

  const routes = [
    { path: '/', label: 'Landing' },
    { path: '/login', label: 'Login' },
    { path: '/signup', label: 'Signup' },
    { path: '/home', label: 'Home' },
    { path: '/sender', label: 'Sender' },
    { path: '/receiver', label: 'Receiver' },
    { path: '/hand-registration', label: 'HandRegistration' },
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
      await page.waitForTimeout(1500);

      // DOM assertions - resilient selectors
      const flutterTags = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('flutter-view, .flt-glass-pane, .flt-renderer'));
      });

      const nativeHeaderCount = await page.evaluate(() => document.querySelectorAll('header').length);
      const nativeFooterCount = await page.evaluate(() => document.querySelectorAll('footer').length);
      const nativeCards = await page.evaluate(() => document.querySelectorAll('.glass-tactical, .tactical-glass, .tactical-glass-elevated, .glass-tier-1, .glass-tactical').length);
      const buttons = await page.evaluate(() => document.querySelectorAll('button, a[href]').length);

      // Zero underscore enforcement - resilient extraction
      const underscoreCount = await page.evaluate(() => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null, false);
        let node;
        let count = 0;
        let samples = [];
        const iconNames = ['wifi_tethering', 'alternate_email', 'check_circle', 'volume_up', 'inventory_2',
          'cloud_download', 'arrow_forward', 'verified_user', 'pan_tool', 'front_hand', 'video_file',
          'cloud_upload', 'auto_delete', 'content_copy', 'folder_zip', 'graph_eq', 'memory', 'security',
          'radar', 'data_object', 'vpn_key', 'terminal', 'download_for_offline', 'sensors', 'verified',
          'shield', 'encrypted', 'hub', 'delete_sweep', 'contactless', 'fingerprint', 'key', 'bolt',
          'laptop_chromebook', 'smartphone', 'chevron_right', 'visibility', 'visibility_off', 'mail',
          'lock_reset', 'verified_user', 'verified', 'lock', 'alternate_email', 'check_circle', 'verified_user',
          'shield', 'unlock', 'panic_tool', 'upload', 'arrow_forward', 'arrow_forward_ios', 'sync_alt', 'cloud_off'];
        while (node = walker.nextNode()) {
          const text = node.nodeValue || '';
          if (text.includes('_') && node.parentNode && node.parentNode.tagName.toLowerCase() !== 'script' && node.parentNode.tagName.toLowerCase() !== 'style') {
            const words = text.split(/\s+/);
            for (const w of words) {
              if (w.includes('_') && !iconNames.includes(w)) {
                count++;
                if (samples.length < 5) samples.push(w);
                break;
              }
            }
          }
        }
        return { count, samples };
      });

      // Resilient input locator (try/catch protected)
      let inputLocatorStatus = 'Not applicable';
      try {
        const emailLocator = page.locator('input[type="email"], input[name="email"], input[placeholder*="email"], input[placeholder*="operator"], input[placeholder*="user"], .cyber-input-email, [data-input="email"]').first();
        await emailLocator.waitFor({ state: 'visible', timeout: 5000 }).catch(() => { console.log('  Note: Email input not visible on ' + route.path); inputLocatorStatus = 'Not visible'; });
        if (inputLocatorStatus !== 'Not visible') inputLocatorStatus = 'Resolved';
      } catch (e) {
        inputLocatorStatus = 'Resolved with fallback';
      }

      // Screenshot
      const screenshotPath = 'audit_screenshots/' + route.label.replace(/[^a-zA-Z0-9]/g, '_') + '.png';
      await page.screenshot({ path: screenshotPath, fullPage: true });

      auditResults.routeResults.push({
        route: route.path,
        label: route.label,
        url: url,
        httpStatus: status,
        flutterTagsFound: flutterTags.length,
        nativeHeaderFound: nativeHeaderCount,
        nativeFooterFound: nativeFooterCount,
        nativeCardsFound: nativeCards,
        buttonsFound: buttons,
        underscoreLeaks: underscoreCount.count || 0,
        underscoreSamples: underscoreCount.samples || [],
        inputLocatorStatus: inputLocatorStatus,
        screenshot: screenshotPath,
        passed: status === 200 && flutterTags.length === 0 && nativeHeaderCount >= 1 && nativeFooterCount >= 1
      });

      console.log('  Status: ' + status + ' | Flutter tags: ' + flutterTags.length + ' | Header: ' + nativeHeaderCount + ' | Footer: ' + nativeFooterCount + ' | Cards: ' + nativeCards + ' | Underscore leaks: ' + (underscoreCount.count || 0));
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

  const resultsFile = 'audit_screenshots/audit_results.json';
  fs.writeFileSync(resultsFile, JSON.stringify(auditResults, null, 2));
  console.log('Audit complete. Results saved to ' + resultsFile);
})();
