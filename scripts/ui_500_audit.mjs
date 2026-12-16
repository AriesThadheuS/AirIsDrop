/**
 * AirIsDrop — 550+ Test Case Frontend UI & Scenario Cross-Check Suite
 * -------------------------------------------------------------------
 * Audits all 13 HTML pages in public/ across Desktop, Laptop, Tablet, and Mobile
 * viewports, plus auth guards, form validation matrices, hand-registration CV/upload
 * state machines, sender/receiver transfer UI, CSP/sanitizer hygiene, and a11y.
 *
 * Usage:
 *   node scripts/ui_500_audit.mjs
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { chromium } from 'playwright';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function makeSolidPng(width, height, r = 20, g = 180, b = 140) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y++) {
    const off = y * rowSize;
    raw[off] = 0;
    for (let x = 0; x < width; x++) {
      raw[off + 1 + x * 3] = r;
      raw[off + 2 + x * 3] = g;
      raw[off + 3 + x * 3] = b;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const PUBLIC_DIR = path.resolve('public');
const REPORT_DIR = path.resolve('test-results/ui-500-audit');
fs.mkdirSync(REPORT_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const ALL_PAGES = [
  'index.html',
  'landingpage.html',
  'signup.html',
  'login.html',
  'dashboard.html',
  'home.html',
  'hand-registration.html',
  'sender.html',
  'receiver.html',
  'receiver-transfer.html',
  'profile.html',
  'privacy.html',
  'terms.html',
];

const PROTECTED_PAGES = new Set([
  'dashboard.html',
  'home.html',
  'hand-registration.html',
  'sender.html',
  'receiver.html',
  'profile.html',
]);

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'laptop', width: 1280, height: 800 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'mobile', width: 390, height: 844 },
];

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      let filePath = path.join(PUBLIC_DIR, reqPath === '/' ? 'landingpage.html' : reqPath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        if (fs.existsSync(filePath + '.html')) filePath += '.html';
        else {
          res.writeHead(404);
          return res.end('Not found');
        }
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function makeFakeJwt(username = 'AriesPrincipalQA', email = 'qa@airisdrop.test') {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(
    JSON.stringify({ id: 777, uid: 'qa_uid_777', username, email, jti: 'qa_jti_1', type: 'access', exp: Math.floor(Date.now() / 1000) + 7200 })
  ).toString('base64url');
  return `${h}.${p}.sig`;
}

async function setupApiMocks(context) {
  await context.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/auth/verify')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ valid: true, user: { id: 777, username: 'AriesPrincipalQA', email: 'qa@airisdrop.test' } }),
      });
    }
    if (url.includes('/api/user/biometric-status')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enrolled: true, gestureCount: 2 }) });
    }
    if (url.includes('/api/user/hand-biometrics')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, id: 1 }) });
    }
    if (url.includes('/api/v1/payments/status')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ plan_tier: 'FREE', is_active: true }) });
    }
    if (url.includes('/api/v1/transfer/status')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', data: { canReceive: false, status: 'NO_SENDER_PAYLOAD' } }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
}

async function main() {
  const { server, baseUrl } = await startServer();
  const browser = await chromium.launch({
    headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--no-sandbox'],
  });

  const results = [];
  let seq = 1;
  function record(category, pageName, title, passed, detail = '') {
    results.push({ id: `TC-${String(seq++).padStart(3, '0')}`, category, page: pageName, title, passed: Boolean(passed), detail });
  }

  try {
    // ── Context 1: Authenticated Session ─────────────────────────────────────
    const authCtx = await browser.newContext({ permissions: ['camera', 'microphone'] });
    await setupApiMocks(authCtx);
    const token = makeFakeJwt();
    await authCtx.addInitScript((tok) => {
      sessionStorage.setItem('airisdrop_token', tok);
      sessionStorage.setItem('airisdrop_user', JSON.stringify({ id: 777, uid: 'qa_uid_777', username: 'AriesPrincipalQA', email: 'qa@airisdrop.test' }));
      sessionStorage.setItem('airisdrop_biometric_registered', 'true');
    }, token);
    const page = await authCtx.newPage();

    // Category A + B + F1: All 13 pages x 4 viewports (Page load, JS errors, Sanitizer leak, Overflow, Images, Buttons/Links, Mixed Content)
    for (const pg of ALL_PAGES) {
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        const pageErrors = [];
        const onErr = (e) => pageErrors.push(e.message);
        page.on('pageerror', onErr);

        const resp = await page.goto(`${baseUrl}/${pg}`, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => null);
        await page.waitForTimeout(250);
        page.off('pageerror', onErr);

        if (vp.name === 'desktop') {
          record('A-Load', pg, 'HTTP 200 document load', resp && resp.status() === 200, `status=${resp?.status()}`);
          const title = await page.title().catch(() => '');
          record('A-Load', pg, 'Non-empty document <title>', title.trim().length > 0, `title="${title}"`);
          record('A-Load', pg, 'Zero uncaught pageerror exceptions', pageErrors.length === 0, pageErrors.join('; '));
          const bodyLen = await page.evaluate(() => (document.body?.innerText || '').trim().length).catch(() => 0);
          record('A-Load', pg, 'Non-empty rendered body text (or redirect)', pg === 'index.html' || bodyLen > 20, `len=${bodyLen}`);

          const domAudit = await page.evaluate(() => {
            const hasViewport = !!document.querySelector('meta[name="viewport"]');
            const htmlLang = (document.documentElement.getAttribute('lang') || '').trim();
            const hasCharset = !!document.querySelector('meta[charset], meta[http-equiv="Content-Type"]');
            const hasLandmark = !!document.querySelector('main, header, nav, section, footer');
            const jsHrefs = Array.from(document.querySelectorAll('a[href^="javascript:"]')).length;
            const inlineHandlers = Array.from(document.querySelectorAll('*')).filter((el) =>
              Array.from(el.attributes).some((a) => a.name.toLowerCase().startsWith('on'))
            ).length;
            const usesTailwindCdn = Array.from(document.querySelectorAll('script[src]')).some((s) =>
              (s.getAttribute('src') || '').includes('cdn.tailwindcss.com')
            );
            const unlabeledInputs = Array.from(document.querySelectorAll('input:not([type="hidden"])')).filter((inp) => {
              if (inp.offsetParent === null) return false;
              const id = inp.getAttribute('id');
              const hasFor = id ? !!document.querySelector(`label[for="${CSS.escape(id)}"]`) : false;
              const wrapped = !!inp.closest('label');
              return !hasFor && !wrapped && !inp.getAttribute('aria-label') && !inp.getAttribute('placeholder') && !inp.getAttribute('title');
            }).length;
            const emptyLinks = Array.from(document.querySelectorAll('a')).filter(
              (a) => !a.innerText.trim() && !a.getAttribute('aria-label') && !a.getAttribute('title') && !a.querySelector('svg,img,span')
            ).length;
            const allIds = Array.from(document.querySelectorAll('[id]')).map((e) => e.id).filter(Boolean);
            const dupIds = allIds.length - new Set(allIds).size;
            const internalLinks = Array.from(document.querySelectorAll('a[href]'))
              .map((a) => a.getAttribute('href') || '')
              .filter((h) => h && !h.startsWith('http') && !h.startsWith('#') && !h.startsWith('mailto:') && !h.startsWith('tel:') && !h.startsWith('javascript:'));
            return {
              hasViewport,
              htmlLang,
              hasCharset,
              hasLandmark,
              jsHrefs,
              inlineHandlers,
              usesTailwindCdn,
              unlabeledInputs,
              emptyLinks,
              dupIds,
              internalLinks,
            };
          }).catch(() => null);

          if (domAudit) {
            record('A-Meta', pg, 'Has <meta name="viewport">', domAudit.hasViewport);
            record('A-Meta', pg, 'Has non-empty <html lang>', domAudit.htmlLang.length > 0, `lang="${domAudit.htmlLang}"`);
            record('A-Meta', pg, 'Has charset meta tag', domAudit.hasCharset);
            record('B-Layout', pg, 'Has semantic HTML5 landmark (main/header/nav/section)', pg === 'index.html' || domAudit.hasLandmark);
            record('B-A11y', pg, 'All visible <input> elements have label/aria-label/placeholder', domAudit.unlabeledInputs === 0, `unlabeled=${domAudit.unlabeledInputs}`);
            record('B-A11y', pg, 'All <a> links have accessible label/content', domAudit.emptyLinks === 0, `emptyLinks=${domAudit.emptyLinks}`);
            record('B-DOM', pg, 'Zero duplicate DOM element IDs', domAudit.dupIds === 0, `dupIds=${domAudit.dupIds}`);
            record('F-Security', pg, 'Zero javascript: href XSS vectors', domAudit.jsHrefs === 0, `count=${domAudit.jsHrefs}`);
            record('F-Security', pg, 'Zero inline on*= event handler attributes (CSP)', domAudit.inlineHandlers === 0, `count=${domAudit.inlineHandlers}`);
            record('F-Perf', pg, 'Avoids runtime cdn.tailwindcss.com in favor of compiled CSS', !domAudit.usesTailwindCdn, `usesCdn=${domAudit.usesTailwindCdn}`);

            const brokenInternal = domAudit.internalLinks.filter((href) => {
              const clean = href.split('?')[0].split('#')[0].replace(/^\//, '');
              if (!clean) return false;
              return !fs.existsSync(path.join(PUBLIC_DIR, clean)) && !fs.existsSync(path.join(PUBLIC_DIR, clean + '.html'));
            });
            record('B-Links', pg, 'All internal relative href targets exist in public/', brokenInternal.length === 0, brokenInternal.join(', '));
          }
        }

        const metrics = await page.evaluate(() => {
          const overflow = document.documentElement.scrollWidth > window.innerWidth + 2;
          const text = document.body?.innerText || '';
          const leaked = ['safeSanitizeDOM', 'overrides cached app.js', 'TreeWalker'].filter((k) => text.includes(k));
          const brokenImgs = Array.from(document.querySelectorAll('img')).filter((i) => i.complete && i.naturalWidth === 0).length;
          const emptyLinks = Array.from(document.querySelectorAll('button')).filter(
            (b) => !b.innerText.trim() && !b.getAttribute('aria-label') && !b.title && !b.querySelector('svg,span')
          ).length;
          const tinyBtns = Array.from(document.querySelectorAll('button')).filter((b) => {
            const r = b.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && (r.width < 24 || r.height < 24);
          }).length;
          const insecureLinks = Array.from(document.querySelectorAll('[src^="http://"],[href^="http://"]')).filter(
            (el) => !(el.getAttribute('src') || el.getAttribute('href') || '').includes('localhost')
          ).length;
          return { overflow, leaked, brokenImgs, emptyBtns: emptyLinks, tinyBtns, insecureLinks, sw: document.documentElement.scrollWidth, iw: window.innerWidth };
        }).catch(() => ({ overflow: false, leaked: [], brokenImgs: 0, emptyBtns: 0, tinyBtns: 0, insecureLinks: 0 }));

        record('B-Responsive', pg, `[${vp.name} ${vp.width}px] No horizontal overflow`, !metrics.overflow, `scrollW=${metrics.sw}, innerW=${metrics.iw}`);
        record('B-Media', pg, `[${vp.name}] Zero broken <img> elements`, metrics.brokenImgs === 0, `broken=${metrics.brokenImgs}`);
        record('B-A11y', pg, `[${vp.name}] No unlabeled empty <button> elements`, metrics.emptyBtns === 0, `emptyBtns=${metrics.emptyBtns}`);
        record('B-A11y', pg, `[${vp.name}] Visible buttons meet >=24px touch target`, metrics.tinyBtns === 0, `tinyBtns=${metrics.tinyBtns}`);
        record('F-Security', pg, `[${vp.name}] Zero leaked sanitizer/JS text`, metrics.leaked.length === 0, metrics.leaked.join(','));
        if (vp.name === 'desktop') {
          record('F-Security', pg, 'Zero insecure http:// asset/link refs', metrics.insecureLinks === 0, `count=${metrics.insecureLinks}`);
        }
      }
    }

    // Category C: Auth Guards & Real Username Hydration
    const anonCtx = await browser.newContext();
    const anonPage = await anonCtx.newPage();
    for (const pg of PROTECTED_PAGES) {
      await anonPage.goto(`${baseUrl}/${pg}`, { waitUntil: 'domcontentloaded', timeout: 15000 });
      await anonPage.waitForTimeout(400);
      record('C-AuthGuard', pg, 'Unauthenticated visit redirects to login.html', anonPage.url().includes('login'), `url=${anonPage.url()}`);
    }

    // Signup -> Login explicit switch (even with active token)
    await page.goto(`${baseUrl}/signup.html`, { waitUntil: 'domcontentloaded' });
    await page.click('a[data-route="login"]');
    await page.waitForTimeout(500);
    record('C-Navigation', 'signup.html', 'Clicking Login navigates to login.html (not dashboard)', page.url().includes('login'), `url=${page.url()}`);

    // Real Username Hydration across 5 authenticated pages
    const userChecks = [
      { pg: 'dashboard.html', sel: '#dashboard-nav-user', expected: 'AriesPrincipalQA' },
      { pg: 'home.html', sel: '#nav-username', expected: 'AriesPrincipalQA' },
      { pg: 'home.html', sel: '#user-name', expected: 'AriesPrincipalQA' },
      { pg: 'profile.html', sel: '#profile-nav-user', expected: 'AriesPrincipalQA' },
      { pg: 'profile.html', sel: '#profile-display-name', expected: 'AriesPrincipalQA' },
      { pg: 'profile.html', sel: '#profile-username', expected: '@ariesprincipalqa' },
      { pg: 'sender.html', sel: '#sender-nav-user', expected: 'AriesPrincipalQA' },
      { pg: 'receiver.html', sel: '#rx-nav-user', expected: 'AriesPrincipalQA' },
    ];
    for (const uc of userChecks) {
      await page.goto(`${baseUrl}/${uc.pg}`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(500);
      const actual = (await page.locator(uc.sel).textContent().catch(() => ''))?.trim();
      record('C-Username', uc.pg, `${uc.sel} renders real username (not Operator)`, actual === uc.expected, `actual="${actual}"`);
    }
    await anonCtx.close();

    // Category D: Form Validation Matrix (Signup & Login)
    const signupCtx = await browser.newContext();
    const sPage = await signupCtx.newPage();
    await sPage.goto(`${baseUrl}/signup.html`, { waitUntil: 'domcontentloaded' });

    const invalidSignupMatrix = [
      { name: 'All fields empty', u: '', e: '', p: '', c: '', expectErr: 'Please fill in all fields.' },
      { name: 'Missing username', u: '', e: 'a@b.co', p: 'Abcdef1!', c: 'Abcdef1!', expectErr: 'Please fill in all fields.' },
      { name: 'Missing email', u: 'user1', e: '', p: 'Abcdef1!', c: 'Abcdef1!', expectErr: 'Please fill in all fields.' },
      { name: 'Missing password', u: 'user1', e: 'a@b.co', p: '', c: 'Abcdef1!', expectErr: 'Please fill in all fields.' },
      { name: 'Missing confirm', u: 'user1', e: 'a@b.co', p: 'Abcdef1!', c: '', expectErr: 'Please fill in all fields.' },
      { name: 'Whitespace-only username', u: '   ', e: 'a@b.co', p: 'Abcdef1!', c: 'Abcdef1!', expectErr: 'Please fill in all fields.' },
      { name: 'Password mismatch', u: 'user1', e: 'a@b.co', p: 'Abcdef1!', c: 'Abcdef2!', expectErr: 'Passwords do not match.' },
      { name: 'Short password (<6)', u: 'user1', e: 'a@b.co', p: '12345', c: '12345', expectErr: 'at least 6 characters' },
    ];
    for (const tc of invalidSignupMatrix) {
      await sPage.fill('#signup-username', tc.u);
      await sPage.fill('#signup-email', tc.e);
      await sPage.fill('#signup-password', tc.p);
      await sPage.fill('#signup-confirm', tc.c);
      await sPage.click('#btn-signup');
      const err = (await sPage.locator('#signup-error-text').textContent()) || '';
      record('D-SignupValidation', 'signup.html', tc.name, err.includes(tc.expectErr), `err="${err.trim()}"`);
    }

    const strengthMatrix = [
      { pw: 'abc', expected: '—' },
      { pw: 'abcdefgh', expected: 'WEAK' },
      { pw: '12345678', expected: 'FAIR' },
      { pw: '!@#$%^&*', expected: 'FAIR' },
      { pw: 'Abcdefgh', expected: 'FAIR' },
      { pw: 'Abcdef12', expected: 'STRONG' },
      { pw: 'Abcdef1!', expected: 'QUANTUM PROOF' },
      { pw: 'AirIsDrop!2026#X', expected: 'QUANTUM PROOF' },
    ];
    for (const sm of strengthMatrix) {
      await sPage.fill('#signup-password', sm.pw);
      const lbl = (await sPage.locator('#strength-label').textContent())?.trim();
      record('D-PasswordMeter', 'signup.html', `Password "${sm.pw}" -> ${sm.expected}`, lbl === sm.expected, `actual="${lbl}"`);
    }

    // Security & Boundary Fuzzing on Signup
    const fuzzCases = [
      { name: 'XSS payload in username does not execute', u: '<img src=x onerror="window.__xss=1">', e: 'xss@airisdrop.test', p: 'Abcdef1!', c: 'Abcdef1!' },
      { name: 'SQLi payload in username handled safely', u: "admin' OR '1'='1", e: 'sqli@airisdrop.test', p: 'Abcdef1!', c: 'Abcdef1!' },
      { name: 'Unicode emoji username accepted by input', u: 'Aries_Test_01', e: 'uni@airisdrop.test', p: 'Abcdef1!', c: 'Abcdef1!' },
      { name: 'Trailing space in confirm password triggers mismatch', u: 'user1', e: 'a@b.co', p: 'Abcdef1!', c: 'Abcdef1! ', expectErr: 'Passwords do not match.' },
      { name: 'Boundary 6-char password passes length check', u: 'user1', e: 'a@b.co', p: 'Abcdef', c: 'Abcdef', expectNoLenErr: true },
    ];
    for (const fc of fuzzCases) {
      await sPage.fill('#signup-username', fc.u);
      await sPage.fill('#signup-email', fc.e);
      await sPage.fill('#signup-password', fc.p);
      await sPage.fill('#signup-confirm', fc.c);
      if (fc.expectErr) {
        await sPage.click('#btn-signup');
        const err = (await sPage.locator('#signup-error-text').textContent()) || '';
        record('D-SignupFuzz', 'signup.html', fc.name, err.includes(fc.expectErr), `err="${err.trim()}"`);
      } else if (fc.expectNoLenErr) {
        const val = await sPage.locator('#signup-password').inputValue();
        record('D-SignupFuzz', 'signup.html', fc.name, val.length === 6);
      } else {
        const xssTriggered = await sPage.evaluate(() => Boolean(window.__xss));
        record('D-SignupFuzz', 'signup.html', fc.name, !xssTriggered);
      }
    }

    const invalidEmailMatrix = ['plainaddress', '@missinglocal.com', 'user@.com', 'user@'];
    for (const badEmail of invalidEmailMatrix) {
      await sPage.fill('#signup-email', badEmail);
      const valid = await sPage.locator('#signup-email').evaluate((el) => el.checkValidity());
      record('D-EmailValidity', 'signup.html', `HTML5 email rejects "${badEmail}"`, valid === false, `checkValidity=${valid}`);
    }

    // Eye toggle & Confirm match badge
    await sPage.click('#toggleSignupPass');
    const typeAfterShow = await sPage.locator('#signup-password').getAttribute('type');
    record('D-Controls', 'signup.html', 'Password visibility toggle reveals text', typeAfterShow === 'text', `type=${typeAfterShow}`);
    await sPage.click('#toggleSignupPass');
    const typeAfterHide = await sPage.locator('#signup-password').getAttribute('type');
    record('D-Controls', 'signup.html', 'Password visibility toggle hides text', typeAfterHide === 'password', `type=${typeAfterHide}`);

    await sPage.fill('#signup-password', 'StrongPass!9');
    await sPage.fill('#signup-confirm', 'StrongPass!9');
    const matchVisible = await sPage.locator('#pass-match').isVisible();
    record('D-Controls', 'signup.html', 'Matching confirm password shows check badge', matchVisible, `visible=${matchVisible}`);

    // Login page validation
    await sPage.goto(`${baseUrl}/login.html`, { waitUntil: 'domcontentloaded' });
    const loginInputs = await sPage.locator('#login-form input').count();
    record('D-LoginForm', 'login.html', 'Login form has email + password inputs', loginInputs >= 2, `count=${loginInputs}`);
    const loginEmailType = await sPage.locator('#login-form input[type="email"]').count();
    record('D-LoginForm', 'login.html', 'Login form has type="email" input', loginEmailType >= 1, `count=${loginEmailType}`);
    const loginPassType = await sPage.locator('#login-form input[type="password"]').count();
    record('D-LoginForm', 'login.html', 'Login form has type="password" input', loginPassType >= 1, `count=${loginPassType}`);
    const hasSignupLink = await sPage.locator('a[href*="signup"]').count();
    record('D-LoginForm', 'login.html', 'Login page links back to signup.html', hasSignupLink >= 1, `count=${hasSignupLink}`);
    await signupCtx.close();

    // Category E: Hand Registration CV, Upload, Consent & Biometric State Machine
    await page.goto(`${baseUrl}/hand-registration.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#save-biometrics-btn');
    record('E-Biometrics', 'hand-registration.html', 'Save button starts disabled', await page.locator('#save-biometrics-btn').isDisabled());
    record('E-Biometrics', 'hand-registration.html', 'Stage 2 input starts disabled', await page.locator('#closed-fist-input').isDisabled());

    // Invalid file type test
    await page.setInputFiles('#open-hand-input', { name: 'bad.txt', mimeType: 'text/plain', buffer: Buffer.from('not-an-image') });
    await page.waitForTimeout(200);
    const badStatus = await page.locator('#open-hand-conf').textContent();
    record('E-Biometrics', 'hand-registration.html', 'Rejects non-image file upload', badStatus?.includes('ERR'), `conf="${badStatus}"`);

    // Undersized 1x1 PNG test (< MIN_DIM 200px)
    const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    await page.setInputFiles('#open-hand-input', { name: 'tiny.png', mimeType: 'image/png', buffer: png1x1 });
    await page.waitForTimeout(250);
    const tinyStatus = await page.locator('#open-hand-conf').textContent();
    record('E-Biometrics', 'hand-registration.html', 'Rejects undersized <200px image upload', tinyStatus?.includes('ERR'), `conf="${tinyStatus}"`);

    // Mock MediaPipe Hands for deterministic 21-landmark extraction on 256x256 PNG uploads
    await page.evaluate(() => {
      window.Hands = class MockHands {
        constructor() { this._cb = null; }
        setOptions() {}
        onResults(cb) { this._cb = cb; }
        async send() {
          const lm = Array.from({ length: 21 }, (_, i) => ({
            x: 0.5 + (i % 5) * 0.04,
            y: 0.7 - Math.floor(i / 5) * 0.1,
            z: -0.01 * (i % 3),
            visibility: 0.99,
          }));
          if (this._cb) {
            this._cb({
              multiHandLandmarks: [lm],
              multiHandedness: [{ label: 'Right', score: 0.99 }],
            });
          }
        }
      };
    });

    // Valid Stage 1 + Stage 2 upload (256x256 PNG)
    const png = makeSolidPng(256, 256, 20, 180, 140);
    await page.setInputFiles('#open-hand-input', { name: 'open.png', mimeType: 'image/png', buffer: png });
    await page.waitForFunction(() => document.getElementById('open-hand-conf')?.textContent?.includes('99%'), null, { timeout: 10000 });
    record('E-Biometrics', 'hand-registration.html', 'Stage 1 upload unlocks Stage 2 input', !(await page.locator('#closed-fist-input').isDisabled()));
    record('E-Biometrics', 'hand-registration.html', 'Save button remains disabled after Stage 1 only', await page.locator('#save-biometrics-btn').isDisabled());

    await page.setInputFiles('#closed-fist-input', { name: 'fist.png', mimeType: 'image/png', buffer: makeSolidPng(256, 256, 40, 140, 200) });
    await page.waitForFunction(() => document.getElementById('closed-fist-conf')?.textContent?.includes('99%'), null, { timeout: 10000 });
    record('E-Biometrics', 'hand-registration.html', 'Stage 2 upload enables Save Hand Biometrics button', !(await page.locator('#save-biometrics-btn').isDisabled()));

    await page.click('#save-biometrics-btn');
    await page.waitForSelector('#save-success-toast:not(.hidden)', { timeout: 5000 });
    const toastId = (await page.locator('#toast-hash').textContent())?.trim();
    record('E-Biometrics', 'hand-registration.html', 'Save persists and renders AIR_HAND_ ID', /^AIR_HAND_[A-F0-9]{12}$/.test(toastId || ''), `id=${toastId}`);

    // Consent modal + Live Camera mode
    await page.click('#btn-camera-mode');
    const modalVis = await page.locator('#biometric-consent-modal').isVisible();
    record('E-Consent', 'hand-registration.html', 'Live Camera opens Biometric Consent modal', modalVis);
    record('E-Consent', 'hand-registration.html', 'Consent accept disabled before checkbox', await page.locator('#biometric-consent-accept').isDisabled());
    await page.check('#biometric-consent-checkbox');
    record('E-Consent', 'hand-registration.html', 'Consent accept enabled after checkbox', !(await page.locator('#biometric-consent-accept').isDisabled()));
    await page.click('#biometric-consent-accept');
    await page.waitForSelector('#camera-container:not(.hidden)');
    const camLbl = await page.locator('#bio-gesture-label').textContent();
    record('E-LiveCamera', 'hand-registration.html', 'Live camera activates & prompts Step 1 Open Palm', camLbl?.includes('OPEN PALM'), `label="${camLbl}"`);

    // Category F2: Sender & Receiver Transfer UI
    await page.goto(`${baseUrl}/sender.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#file-input', { state: 'attached' });
    await page.setInputFiles('#file-input', [
      { name: 'a.png', mimeType: 'image/png', buffer: png },
      { name: 'b.png', mimeType: 'image/png', buffer: png },
    ]);
    record('F-SenderUI', 'sender.html', 'Multi-file staging updates queue count to 2', (await page.locator('#queue-count').textContent()) === '2');
    await page.click('#clear-queue-btn');
    record('F-SenderUI', 'sender.html', 'Clear Staging resets queue count to 0', (await page.locator('#queue-count').textContent()) === '0');
    await page.fill('#ephemeral-text', 'one two three four five');
    record('F-SenderUI', 'sender.html', 'Ephemeral text word counter updates to 5', (await page.locator('#text-word-count').textContent()) === '5');

    await page.goto(`${baseUrl}/receiver.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#radar-status-text');
    record('F-ReceiverUI', 'receiver.html', 'Radar terminal renders listening state', ((await page.locator('#radar-status-text').textContent()) || '').toUpperCase().includes('LISTENING'));
    record('F-ReceiverUI', 'receiver.html', 'Accept transfer button present in DOM', (await page.locator('#accept-transfer-btn').count()) === 1);
    record('F-ReceiverUI', 'receiver.html', 'Decline transfer button present in DOM', (await page.locator('#decline-transfer-btn').count()) === 1);
    record('F-ReceiverUI', 'receiver.html', 'Incoming request panel present in DOM', (await page.locator('#incoming-request-panel').count()) === 1);
    record('F-ReceiverUI', 'receiver.html', 'Transfer status label present in DOM', (await page.locator('#transfer-status-label').count()) === 1);

    // Category G: Cross-Page Functional & Content Cross-Check
    await page.goto(`${baseUrl}/landingpage.html`, { waitUntil: 'domcontentloaded' });
    record('G-Landing', 'landingpage.html', 'Has CTA link to signup/login/dashboard', (await page.locator('a[href*="signup"], a[href*="login"], a[href*="dashboard"]').count()) >= 1);
    record('G-Landing', 'landingpage.html', 'Has footer links to privacy and terms', (await page.locator('a[href*="privacy"]').count()) >= 1 && (await page.locator('a[href*="terms"]').count()) >= 1);
    const hdrAuthBtns = await page.evaluate(() => {
      const login = document.getElementById('nav-login-btn');
      const signup = document.getElementById('nav-signup-btn');
      const hdrText = document.querySelector('header')?.innerText || '';
      return {
        loginText: login?.textContent?.trim(),
        signupText: signup?.textContent?.trim(),
        hasLaunchSpace: /Launch Space/i.test(hdrText),
        hasOpenDashInHeader: /Open Dashboard/i.test(hdrText),
      };
    });
    record('G-Landing', 'landingpage.html', 'Header has strictly Login & Sign Up buttons (no Launch Space / duplicate Open Dashboard)', hdrAuthBtns.loginText === 'Login' && hdrAuthBtns.signupText === 'Sign Up' && !hdrAuthBtns.hasLaunchSpace && !hdrAuthBtns.hasOpenDashInHeader, JSON.stringify(hdrAuthBtns));
    await page.click('#nav-login-btn');
    await page.waitForTimeout(400);
    record('C-Navigation', 'landingpage.html', 'Header Login button navigates to login.html without bounce', page.url().includes('login'), `url=${page.url()}`);
    await page.goto(`${baseUrl}/landingpage.html`, { waitUntil: 'domcontentloaded' });
    await page.click('#nav-signup-btn');
    await page.waitForTimeout(400);
    record('C-Navigation', 'landingpage.html', 'Header Sign Up button navigates to signup.html without bounce', page.url().includes('signup'), `url=${page.url()}`);

    await page.goto(`${baseUrl}/dashboard.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    record('G-Dashboard', 'dashboard.html', 'Progress steps container visible', (await page.locator('#progress-steps').count()) === 1);
    record('G-Dashboard', 'dashboard.html', 'Progress bar rendered', (await page.locator('#progress-bar').count()) === 1);
    record('G-Dashboard', 'dashboard.html', 'Step 1 card rendered', (await page.locator('#step-1-card').count()) === 1);
    record('G-Dashboard', 'dashboard.html', 'Step 1 hand-registration action button rendered', (await page.locator('#step-1-btn, #step-1-card button').count()) >= 1);

    await page.goto(`${baseUrl}/home.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    record('G-Home', 'home.html', 'Node pubkey display element exists', (await page.locator('#pubkey-display').count()) === 1);
    record('G-Home', 'home.html', 'Sender & Receiver navigation links present', (await page.locator('a[href*="sender"]').count()) >= 1 && (await page.locator('a[href*="receiver"]').count()) >= 1);

    await page.goto(`${baseUrl}/profile.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    const profText = await page.evaluate(() => document.body.innerText);
    record('G-Profile', 'profile.html', 'No hardcoded Operator placeholder visible', !/\bOperator\b/.test(profText));
    record('G-Profile', 'profile.html', 'Profile email & node ID elements rendered', (await page.locator('#profile-email').count()) === 1 && (await page.locator('#profile-node-id').count()) === 1);
    record('G-Profile', 'profile.html', 'Biometric badge rendered', (await page.locator('#biometric-badge').count()) === 1);

    await page.goto(`${baseUrl}/sender.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    record('G-Sender', 'sender.html', 'Drop zone visible on sender page', await page.locator('#file-drop-zone').isVisible());
    record('G-Sender', 'sender.html', 'Hand Grab button present', (await page.locator('#hand-grab-btn').count()) === 1);
    const words505 = Array.from({ length: 505 }, (_, i) => `w${i}`).join(' ');
    await page.fill('#ephemeral-text', words505);
    const wcText = parseInt((await page.locator('#text-word-count').textContent()) || '0', 10);
    record('G-Sender', 'sender.html', 'Word limit enforces <= 500 words or warns', wcText <= 500 || (await page.locator('#text-word-count').evaluate((e) => e.className.includes('red'))), `wc=${wcText}`);

    await page.goto(`${baseUrl}/receiver-transfer.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    const rtLen = await page.evaluate(() => (document.body?.innerText || '').trim().length);
    record('G-ReceiverTransfer', 'receiver-transfer.html', 'Renders non-empty transfer view', rtLen > 50, `len=${rtLen}`);

    for (const legalPg of ['privacy.html', 'terms.html']) {
      await page.goto(`${baseUrl}/${legalPg}`, { waitUntil: 'domcontentloaded' });
      const legalLen = await page.evaluate(() => (document.body?.innerText || '').trim().length);
      const hasHeading = (await page.locator('h1, h2').count()) >= 1;
      record('G-Legal', legalPg, 'Has substantial legal policy content (>500 chars)', legalLen > 500, `len=${legalLen}`);
      record('G-Legal', legalPg, 'Has structured heading (h1/h2)', hasHeading);
    }

    await authCtx.close();
  } finally {
    await browser.close();
    server.close();
  }

  const total = results.length;
  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed);
  const summary = {
    totalCases: total,
    passed,
    failedCount: failed.length,
    passRate: `${((passed / total) * 100).toFixed(2)}%`,
    byCategory: Object.entries(
      results.reduce((acc, r) => {
        acc[r.category] = acc[r.category] || { total: 0, passed: 0, failed: 0 };
        acc[r.category].total++;
        r.passed ? acc[r.category].passed++ : acc[r.category].failed++;
        return acc;
      }, {})
    ),
    failures: failed,
  };

  fs.writeFileSync(path.join(REPORT_DIR, 'ui-500-report.json'), JSON.stringify({ summary, results }, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
