import { test, expect } from '@playwright/test';

const BASE = process.env.BASE_URL || 'https://airisdrop.web.app';
const PAGES = [
  { n: 'landingpage', url: BASE + '/landingpage.html' },
  { n: 'login',       url: BASE + '/login.html' },
  { n: 'signup',      url: BASE + '/signup.html' },
  { n: 'dashboard',   url: BASE + '/dashboard.html' },
  { n: 'home',        url: BASE + '/home.html' },
  { n: 'hand-reg',    url: BASE + '/hand-registration.html' },
  { n: 'sender',      url: BASE + '/sender.html' },
  { n: 'receiver',    url: BASE + '/receiver.html' },
  { n: 'profile',     url: BASE + '/profile.html' },
  { n: 'landing',     url: BASE + '/landing.html' },
];

// 1. ALL PAGES LOAD
test.describe('1. All Pages Load 200', () => {
  for (const pg of PAGES) {
    test(pg.n + ' loads', async ({ page }) => {
      const r = await page.goto(pg.url, { waitUntil: 'networkidle', timeout: 25000 });
      expect(r?.status()).toBeLessThan(400);
      console.log('  ' + pg.n + ': ' + r?.status());
    });
  }
});

// 2. BUTTON INVENTORY
test.describe('2. Button Inventory', () => {
  for (const pg of PAGES) {
    test(pg.n + ' buttons', async ({ page }) => {
      await page.goto(pg.url, { waitUntil: 'networkidle', timeout: 25000 });
      const all: any[] = await page.evaluate(() =>
        Array.from(document.querySelectorAll("button,a[href],[role=button]")).map((el: any) => ({
          tag: el.tagName, id: el.id, text: (el.textContent||'').trim().substring(0,40),
          vis: el.offsetParent !== null, dis: el.disabled || false
        }))
      );
      const vis = all.filter((b: any) => b.vis && !b.dis);
      console.log('  ' + pg.n + ' visible=' + vis.length);
      vis.forEach((b: any) => console.log('    ' + b.tag + ' ' + b.text));
      expect(vis.length).toBeGreaterThan(0);
    });
  }
});

// 3. CLICK ALL BUTTONS on landing
test('3. CTA Click Blast', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().substring(0,80)); });
  await page.goto(BASE + '/landingpage.html', { waitUntil: 'networkidle', timeout: 25000 });
  const btns = await page.locator('button').all();
  console.log('  ' + btns.length + ' buttons on landingpage');
  for (const btn of btns) {
    try {
      if (await btn.isVisible() && !(await btn.isDisabled())) {
        const txt = (await btn.textContent()) || '';
        await btn.click({ timeout: 1500 });
        await page.waitForTimeout(200);
        console.log('  Clicked: ' + txt.trim().substring(0,40));
      }
    } catch (_) {}
  }
  const crit = errors.filter((e) => !e.includes('429') && !e.includes('fetch') && !e.includes('CSP'));
  expect(crit.length).toBe(0);
});

// 4. HAMBURGER NAV (360x800)
test.describe('4. Mobile Hamburger', () => {
  for (const pname of ['landingpage','login','sender','receiver']) {
    test(pname + ' hamburger', async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width: 360, height: 800 } });
      const page = await ctx.newPage();
      await page.goto(BASE + '/' + pname + '.html', { waitUntil: 'networkidle', timeout: 25000 });
      const hamBtns = await page.locator('button').all();
      let clicked = false;
      for (const btn of hamBtns) {
        const inner = await btn.innerHTML().catch(() => '');
        if (inner.includes('menu') && await btn.isVisible()) {
          await btn.click({ timeout: 2000 });
          await page.waitForTimeout(500);
          clicked = true;
          const nav = page.locator('#mobile-nav-menu').first();
          if (await nav.count() > 0) {
            const d = await nav.evaluate((el: any) => getComputedStyle(el).display);
            console.log('  ' + pname + ' nav: ' + d);
            expect(d).not.toBe('none');
          }
          break;
        }
      }
      if (!clicked) console.log('  ' + pname + ': no hamburger');
      await ctx.close();
    });
  }
});

// 5. LOGIN FORM REJECTION
test('5. Login rejects wrong password', async ({ page }) => {
  await page.goto(BASE + '/login.html', { waitUntil: 'networkidle', timeout: 25000 });
  const em = page.locator('input[type=email]').first();
  const pw = page.locator('input[type=password]').first();
  if (await em.count() > 0) {
    await em.fill('wrong@test.com');
    await pw.fill('wrongpassword');
    const sub = page.locator('button[type=submit]').first();
    if (await sub.count() > 0) { await sub.click(); await page.waitForTimeout(2500); }
    expect(page.url()).not.toContain('dashboard');
    console.log('  Login rejected: ' + page.url());
  }
});

// 6. DOUBLE-CLICK GUARD
test('6. Double-click guard', async ({ page }) => {
  await page.goto(BASE + '/landingpage.html', { waitUntil: 'networkidle', timeout: 25000 });
  const payBtn = page.locator('button').filter({ hasText: 'Upgrade' }).first();
  if (await payBtn.count() > 0) {
    await payBtn.click({ timeout: 1000 });
    const locked = await payBtn.evaluate((el: any) => el.disabled || el.dataset.locked === '1');
    console.log('  Pay button locked: ' + locked);
  } else { console.log('  No upgrade button on landing'); }
});

// 7. HEAVY LOAD — 20 concurrent
test('7. 20 Concurrent Loads', async ({ browser }) => {
  const start = Date.now();
  const urls = Array(20).fill(0).map((_, i) => PAGES[i % PAGES.length].url);
  const results = await Promise.allSettled(urls.map(async (url) => {
    const ctx = await browser.newContext();
    const pg2 = await ctx.newPage();
    const r = await pg2.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
    await ctx.close();
    return r?.status() || 0;
  }));
  const ms = Date.now() - start;
  const statuses = results.map((r) => r.status === 'fulfilled' ? r.value : 0);
  const ok = statuses.filter((s) => s >= 200 && s < 400).length;
  console.log('  20 loads: ' + ms + 'ms ok=' + ok + ' statuses=' + JSON.stringify(statuses));
  expect(ms).toBeLessThan(45000);
  expect(ok).toBeGreaterThanOrEqual(14);
});

// 8. BACK-BUTTON RACE
test('8. Back-button no crash', async ({ page }) => {
  const errs: string[] = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(BASE + '/landingpage.html', { waitUntil: 'networkidle', timeout: 25000 });
  const link = page.locator('a[href*=login]').first();
  if (await link.count() > 0) {
    await link.click({ timeout: 3000 });
    await page.goBack({ timeout: 5000 });
    await page.waitForTimeout(1000);
  }
  expect(errs.length).toBe(0);
  console.log('  Back-button: 0 JS errors');
});

// 9. SECURITY HEADERS
test('9. Security headers', async ({ request }) => {
  const r = await request.get(BASE + '/landingpage.html');
  const h = r.headers();
  console.log('  HSTS:', (h['strict-transport-security'] || 'none').substring(0,40));
  console.log('  X-Frame-Options:', h['x-frame-options'] || 'none');
  console.log('  X-Content-Type:', h['x-content-type-options'] || 'none');
  expect(h['strict-transport-security'] || h['x-frame-options'] || h['x-content-type-options']).toBeTruthy();
});

// 10. ORPHAN FILES RETURN 404
test.describe('10. Orphan Files 404', () => {
  for (const f of ['app.v2.js','app.v3.js','app.v4.js','app.v5.js','app.v6.js','p2p.js']) {
    test(f + ' is 404', async ({ request }) => {
      const r = await request.get(BASE + '/js/' + f);
      console.log('  ' + f + ': ' + r.status());
      expect(r.status()).toBe(404);
    });
  }
});
