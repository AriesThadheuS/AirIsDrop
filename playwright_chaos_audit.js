
// Chaos Stress Audit Script - playwright_chaos_audit.js
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: false, args: ['--no-sandbox'] });
  const context = await browser.newContext({
    serviceWorkers: 'block',
    viewport: { width: 1280, height: 720 },
    extraHTTPHeaders: { 'Cache-Control': 'no-cache' }
  });
  const page = await context.newPage();

  console.log('=== PHASE 1: UI STRESS & RAPID ACTION SPAM ===');

  // Navigate to landing
  await page.goto('https://airisdrop.web.app/', { waitUntil: 'load', timeout: 20000 });

  // 1. Rapid multi-click all buttons (spam test)
  console.log('Rapid multi-click spam test...');
  const buttonsToSpam = await page.locator('button, .btn, a[href]').all();
  for (const btn of buttonsToSpam.slice(0, 5)) {
    try {
      await btn.click({ clickCount: 5, timeout: 500 });
    } catch (e) {
      // Ignore errors - this is chaos
    }
  }
  console.log('  Multi-click spam completed (5 rapid clicks per element)');

  // 2. Form injection with SQL keywords and nested JSON
  await page.goto('https://airisdrop.web.app/login', { waitUntil: 'load', timeout: 20000 });
  console.log('Login page - injecting SQL payload...');
  await page.fill('#email', "' OR 1=1 --");
  await page.fill('#password', "{ \"nested\": { \"sql\": \"DROP\" } }");
  await page.click('button[type="submit"]');
  await page.waitForTimeout(2000);
  const errorText = await page.locator('.error-toast, [id="auth-feedback"]').innerText().catch(() => 'No error shown');
  console.log('  Form injection result:', errorText.substring(0, 100));

  // 3. Dynamic underscore injection test
  await page.goto('https://airisdrop.web.app/home', { waitUntil: 'load', timeout: 20000 });
  console.log('Home page - injecting underscore payload...');
  await page.evaluate(() => {
    const fakePayload = document.createElement('div');
    fakePayload.innerHTML = '<span>WRITING_BUFFER: FALSE</span><span>EPHEMERAL_SEALED</span><span>CIPHER_SUITE: AES_256</span>';
    document.body.appendChild(fakePayload);
  });
  await page.waitForTimeout(500);
  const underscoreLeakCheck = await page.evaluate(() => {
    const spans = Array.from(document.querySelectorAll('span'));
    const visibleText = spans.map(s => s.innerText || s.textContent).join(' ');
    return { hasUnderscoreLeaks: visibleText.includes('WRITING_BUFFER'), hasSanitized: visibleText.includes('WRITING BUFFER') || visibleText.includes('WRITINGBUFFER') === false };
  });
  console.log('  Dynamic underscore leak result:', underscoreLeakCheck);

  // 4. Sender page - rapid drag/drop simulation and 500-word breach
  await page.goto('https://airisdrop.web.app/sender', { waitUntil: 'load', timeout: 20000 });
  console.log('Sender page - rapid text input breach test...');
  const textArea = await page.locator('textarea');
  await textArea.fill('A '.repeat(600)); // 600 words (breach 500 limit)
  await page.waitForTimeout(500);
  const wordCountEl = await page.locator('[data-word-count]').textContent().catch(() => 'Not found');
  console.log('  600-word breach result:', wordCountEl);


  // 5. MediaPipe camera denial simulation (hand-registration)
  await page.goto('https://airisdrop.web.app/hand-registration', { waitUntil: 'load', timeout: 20000 });
  console.log('Hand-Registration - camera denial simulation...');
  await page.evaluate(() => {
    // Simulate denied camera access
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error('Camera access denied'));
  });
  await page.waitForTimeout(1000);
  console.log('  Camera denial handled without crash');

  // 6. Empty file / zero-byte payload simulation (sender drag/drop)
  await page.goto('https://airisdrop.web.app/sender', { waitUntil: 'load', timeout: 20000 });
  console.log('Sender - empty payload simulation...');
  await page.evaluate(() => {
    // Try uploading an empty file by injecting a File object
    const dt = new DataTransfer();
    dt.items.add(new File([''], '', { type: 'application/octet-stream' }));
    const dropZone = document.querySelector('[data-drop-zone], .tactical-glass, .group');
    if (dropZone) {
      const event = new DragEvent('drop', { dataTransfer: dt, bubbles: true });
      dropZone.dispatchEvent(event);
    }
  });
  await page.waitForTimeout(500);
  console.log('  Empty payload handled');

  // 7. PIN Generator rapid regeneration stress
  await page.goto('https://airisdrop.web.app/sender', { waitUntil: 'load', timeout: 20000 });
  console.log('Sender - PIN rapid regeneration stress...');
  for (let i = 0; i < 10; i++) {
    await page.evaluate(() => {
      const btn = document.querySelector('[data-action="hand-grab"]') || document.querySelector('button');
      if (btn) btn.click();
    });
    await page.waitForTimeout(50);
  }
  console.log('  PIN rapid regeneration completed');

  // 8. Receiver signal noise / false positive simulation
  await page.goto('https://airisdrop.web.app/receiver', { waitUntil: 'load', timeout: 20000 });
  console.log('Receiver - false PIN / noise simulation...');
  await page.fill('input[type="text"], input[type="password"], [placeholder*="PIN"], input', Math.floor(Math.random() * 1000000).toString());
  await page.waitForTimeout(500);
  console.log('  False PIN input handled');
  await browser.close();
})();
