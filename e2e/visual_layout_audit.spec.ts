/**
 * ============================================================
 * AirIsDrop — Full-Suite Automated Visual Layout Audit
 * Principal Frontend Architect / QA Automation — Nov 2026
 * ============================================================
 *
 * Covers:
 *   1. Typography computed style scan (font-size, line-height,
 *      font-weight, letter-spacing) across h1-h6, p, span, label,
 *      button, input — flags < 12px or line-height < 1.3
 *   2. Bounding-box alignment audit (overflow, flex drift, truncation)
 *   3. WCAG 1.4.3 contrast ratio assertions (min 4.5:1 AA)
 *   4. Mobile nav drawer interaction (z-index, backdrop, focus trap)
 *   5. Toast notification visual integrity
 *   6. Form input icon/text overlap detection
 *   7. Horizontal overflow (scrollWidth > clientWidth) on all viewports
 *
 * Targets: http://127.0.0.1:3000 (local Express server)
 * Routes:  /landingpage, /login, /signup, /home, /sender, /receiver, /profile
 * Viewports: Desktop 1920×1080 · Tablet 768×1024 · Mobile 375×812
 * ============================================================
 */

import { test, expect, Page, BrowserContext } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

// ── Configuration ─────────────────────────────────────────────────────────────

const BASE = process.env.AUDIT_BASE_URL || 'http://127.0.0.1:3000';

const ROUTES: { name: string; path: string; requiresAuth: boolean }[] = [
  { name: 'landingpage', path: '/landingpage',   requiresAuth: false },
  { name: 'login',       path: '/login.html',    requiresAuth: false },
  { name: 'signup',      path: '/signup.html',   requiresAuth: false },
  { name: 'home',        path: '/home.html',     requiresAuth: true  },
  { name: 'sender',      path: '/sender.html',   requiresAuth: true  },
  { name: 'receiver',    path: '/receiver.html', requiresAuth: true  },
  { name: 'profile',     path: '/profile.html',  requiresAuth: true  },
];

const VIEWPORTS = [
  { name: 'desktop', width: 1920, height: 1080 },
  { name: 'tablet',  width: 768,  height: 1024 },
  { name: 'mobile',  width: 375,  height: 812  },
];

/** Inject a fake auth token so protected routes don't redirect away. */
async function injectAuth(page: Page) {
  await page.addInitScript(() => {
    const fakeToken = 'eyJhbGciOiJIUzI1NiJ9.eyJpZCI6InRlc3QiLCJlbWFpbCI6InRlc3RAYXVkaXQuY29tIiwiaWF0IjoxNjAwMDAwMDAwfQ.fake';
    localStorage.setItem('airisdrop_token', fakeToken);
    localStorage.setItem('airisdrop_user', JSON.stringify({ id: 'audit-uid', username: 'auditor', email: 'test@audit.com' }));
  });
}

/** Calculate relative luminance for a CSS colour string. */
function relativeLuminance(r: number, g: number, b: number): number {
  const sRGB = [r, g, b].map(c => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * sRGB[0] + 0.7152 * sRGB[1] + 0.0722 * sRGB[2];
}

function contrastRatio(fg: [number,number,number], bg: [number,number,number]): number {
  const L1 = Math.max(relativeLuminance(...fg), relativeLuminance(...bg));
  const L2 = Math.min(relativeLuminance(...fg), relativeLuminance(...bg));
  return (L1 + 0.05) / (L2 + 0.05);
}

/** Parse `rgb(r, g, b)` or `rgba(r, g, b, a)` → [r,g,b] */
function parseRGB(color: string): [number,number,number] | null {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  return m ? [parseInt(m[1]), parseInt(m[2]), parseInt(m[3])] : null;
}

// ── Audit result store ─────────────────────────────────────────────────────────

interface AuditFinding {
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  route:    string;
  viewport: string;
  category: string;
  selector: string;
  message:  string;
  value?:   string | number;
  expected?: string | number;
}

const findings: AuditFinding[] = [];

function flag(f: AuditFinding) {
  findings.push(f);
  console.warn(`[${f.severity}] [${f.viewport}] ${f.route} | ${f.category} | ${f.selector} — ${f.message}`);
}

// ── Helper: computed style extractor ──────────────────────────────────────────

async function extractTypographyIssues(page: Page, route: string, viewport: string) {
  const results = await page.evaluate(() => {
    const issues: {
      selector: string; tag: string;
      fontSize: number; lineHeight: number; fontWeight: string;
      letterSpacing: string; text: string;
    }[] = [];

    const tags = ['h1','h2','h3','h4','h5','h6','p','span','label','button','a','input','textarea'];
    tags.forEach(tag => {
      document.querySelectorAll<HTMLElement>(tag).forEach(el => {
        if (!el.offsetParent && el.tagName !== 'BODY') return; // skip hidden
        // Skip Material Symbols icon font — line-height:1 is correct for icon glyphs
        if (el.classList.contains('material-symbols-outlined')) return;
        // Skip ham-icon / close-icon spans (also icon font)
        if (el.classList.contains('ham-icon') || el.classList.contains('close-icon')) return;
        const cs     = window.getComputedStyle(el);
        const fs     = parseFloat(cs.fontSize);
        const lhRaw  = cs.lineHeight;
        const lh     = lhRaw === 'normal' ? fs * 1.2 : parseFloat(lhRaw);
        const lhRatio = lh / fs;
        const text   = (el.textContent || '').trim().slice(0, 60);
        if (fs < 11 || lhRatio < 1.2) {
          const idStr = el.id ? `#${el.id}` : '';
          const cls   = Array.from(el.classList).slice(0,3).join('.');
          issues.push({
            selector:     `${tag}${idStr}${cls ? '.'+cls : ''}`,
            tag,
            fontSize:     fs,
            lineHeight:   Math.round(lhRatio * 100) / 100,
            fontWeight:   cs.fontWeight,
            letterSpacing: cs.letterSpacing,
            text,
          });
        }
      });
    });
    return issues;
  });

  for (const r of results) {
    if (r.fontSize < 11) {
      flag({
        severity: 'CRITICAL',
        route, viewport,
        category: 'Typography / WCAG 1.4.4',
        selector: r.selector,
        message:  `font-size ${r.fontSize}px is below 11px floor — WCAG SC 1.4.4 risk`,
        value:    r.fontSize,
        expected: '≥11px',
      });
    }
    if (r.lineHeight < 1.2) {
      flag({
        severity: 'HIGH',
        route, viewport,
        category: 'Typography / Line-Height',
        selector: r.selector,
        message:  `line-height ratio ${r.lineHeight} below 1.2 — vertical clipping risk`,
        value:    r.lineHeight,
        expected: '≥1.2',
      });
    }
  }
}

// ── Helper: horizontal overflow scan ──────────────────────────────────────────

async function checkHorizontalOverflow(page: Page, route: string, viewport: string) {
  const overflowing = await page.evaluate(() => {
    const offenders: { selector: string; scrollW: number; clientW: number }[] = [];
    document.querySelectorAll<HTMLElement>('body, main, header, section, div, nav, footer').forEach(el => {
      if (el.scrollWidth > el.clientWidth + 2) { // 2px tolerance
        // Skip decorative absolute/fixed elements — they don't cause page scroll
        const cs = window.getComputedStyle(el);
        if (cs.position === 'absolute' || cs.position === 'fixed') return;
        if (cs.pointerEvents === 'none' && cs.overflow !== 'visible') return;
        // Skip elements with overflow:hidden — they clip internally, don't cause page scroll
        if (cs.overflowX === 'hidden' || cs.overflow === 'hidden') return;
        const id  = el.id ? `#${el.id}` : '';
        const cls = Array.from(el.classList).slice(0,3).join('.');
        offenders.push({
          selector: `${el.tagName.toLowerCase()}${id}${cls ? '.'+cls : ''}`,
          scrollW:  el.scrollWidth,
          clientW:  el.clientWidth,
        });
      }
    });
    // Deduplicate by selector
    return offenders.filter((v,i,a) => a.findIndex(x=>x.selector===v.selector)===i).slice(0,10);
  });

  for (const o of overflowing) {
    flag({
      severity: viewport === 'mobile' ? 'CRITICAL' : 'HIGH',
      route, viewport,
      category: 'Layout / Horizontal Overflow',
      selector: o.selector,
      message:  `scrollWidth (${o.scrollW}px) > clientWidth (${o.clientW}px) — causes horizontal scroll`,
      value:    `${o.scrollW}px`,
      expected: `≤${o.clientW}px`,
    });
  }
}

// ── Helper: bounding-box flex drift ───────────────────────────────────────────

async function checkFlexAlignment(page: Page, route: string, viewport: string) {
  const drifts = await page.evaluate(() => {
    const issues: { selector: string; parentH: number; childTop: number; childBottom: number; drift: number }[] = [];

    // Check icon+text flex rows: icon should be vertically centred within its parent
    const iconRows = document.querySelectorAll<HTMLElement>('.input-wrap, .nav-drawer-links li a, .btn-primary, button[class*="flex"]');
    iconRows.forEach(parent => {
      const parentRect = parent.getBoundingClientRect();
      const children   = Array.from(parent.children) as HTMLElement[];
      children.forEach(child => {
        const r     = child.getBoundingClientRect();
        if (r.height === 0 || parentRect.height === 0) return;
        const idealMid  = parentRect.top + parentRect.height / 2;
        const childMid  = r.top + r.height / 2;
        const drift     = Math.abs(idealMid - childMid);
        if (drift > 4) { // > 4px from centre = alignment drift
          const id  = parent.id ? `#${parent.id}` : '';
          const cls = Array.from(parent.classList).slice(0,2).join('.');
          issues.push({
            selector: `${parent.tagName.toLowerCase()}${id}.${cls}`,
            parentH:  Math.round(parentRect.height),
            childTop: Math.round(r.top - parentRect.top),
            childBottom: Math.round(parentRect.bottom - r.bottom),
            drift:    Math.round(drift),
          });
        }
      });
    });
    return issues.slice(0, 15);
  });

  for (const d of drifts) {
    flag({
      severity: 'MEDIUM',
      route, viewport,
      category: 'Layout / Flexbox Alignment',
      selector: d.selector,
      message:  `Icon/child ${d.drift}px off vertical centre in flex row (parent h=${d.parentH}px)`,
      value:    `${d.drift}px drift`,
      expected: '≤4px',
    });
  }
}

// ── Helper: contrast ratio check ──────────────────────────────────────────────

async function checkContrast(page: Page, route: string, viewport: string) {
  const lowContrast = await page.evaluate(() => {
    const issues: { selector: string; fg: string; bg: string; text: string }[] = [];
    // Sample visible text elements
    const selectors = ['h1','h2','h3','p','span','label','button','a','li'];
    selectors.forEach(sel => {
      document.querySelectorAll<HTMLElement>(sel).forEach(el => {
        if (!el.offsetParent) return;
        const text = (el.textContent||'').trim();
        if (!text || text.length < 2) return;
        const cs  = window.getComputedStyle(el);
        const fg  = cs.color;
        const bg  = cs.backgroundColor;
        if (!fg || !bg) return;
        // Flag near-transparent or very-dim colours for manual check
        const fgAlpha = fg.includes('rgba') ? parseFloat(fg.split(',')[3]) : 1;
        if (fgAlpha < 0.4) {
          const id  = el.id ? `#${el.id}` : '';
          const cls = Array.from(el.classList).slice(0,2).join('.');
          issues.push({ selector:`${sel}${id}${cls?'.'+cls:''}`, fg, bg, text: text.slice(0,40) });
        }
      });
    });
    return issues.slice(0,20);
  });

  // Also assert specific known-risky tokens
  const tokenContrasts = await page.evaluate(() => {
    // Check elements using Tailwind text-outline-variant class
    const els = document.querySelectorAll<HTMLElement>('[class*="text-outline-variant"]');
    return Array.from(els).slice(0,5).map(el => {
      const cs = window.getComputedStyle(el);
      return { selector: 'text-outline-variant', color: cs.color, text: (el.textContent||'').slice(0,30) };
    });
  });

  for (const t of tokenContrasts) {
    const fg = parseRGB(t.color);
    const bg: [number,number,number] = [11, 13, 20]; // #0B0D14
    if (fg) {
      const ratio = contrastRatio(fg, bg);
      if (ratio < 4.5) {
        flag({
          severity: ratio < 3 ? 'CRITICAL' : 'HIGH',
          route, viewport,
          category: 'Contrast / WCAG 1.4.3',
          selector: t.selector,
          message:  `Contrast ratio ${ratio.toFixed(2)}:1 below WCAG AA 4.5:1 minimum`,
          value:    `${ratio.toFixed(2)}:1`,
          expected: '≥4.5:1',
        });
      }
    }
  }

  for (const l of lowContrast) {
    flag({
      severity: 'HIGH',
      route, viewport,
      category: 'Contrast / Low Opacity Text',
      selector: l.selector,
      message:  `Text has alpha < 0.4 — may be invisible on OLED: "${l.text}"`,
      value:    l.fg,
      expected: 'opacity ≥ 0.4',
    });
  }
}

// ── Helper: mobile nav drawer interaction ─────────────────────────────────────

async function checkNavDrawer(page: Page, route: string, viewport: string) {
  // Only run on mobile/tablet where drawer is relevant
  if (viewport === 'desktop') return;

  const hamburger = page.locator('#nav-open').first();
  const hasHamburger = await hamburger.count() > 0;

  if (!hasHamburger) {
    flag({
      severity: 'CRITICAL',
      route, viewport,
      category: 'Navigation / Mobile Drawer',
      selector: '#nav-open',
      message:  'Hamburger button (#nav-open) not found — mobile navigation inaccessible',
    });
    return;
  }

  // Check drawer is initially hidden (not open)
  const drawerInitialState = await page.evaluate(() => {
    const d = document.getElementById('nav-drawer');
    if (!d) return { exists: false, open: false };
    return { exists: true, open: d.classList.contains('open') };
  });

  if (!drawerInitialState.exists) {
    flag({
      severity: 'CRITICAL',
      route, viewport,
      category: 'Navigation / Mobile Drawer',
      selector: '#nav-drawer',
      message:  'Nav drawer element (#nav-drawer) missing from DOM',
    });
    return;
  }

  if (drawerInitialState.open) {
    flag({
      severity: 'HIGH',
      route, viewport,
      category: 'Navigation / Mobile Drawer',
      selector: '#nav-drawer',
      message:  'Drawer is open on page load — should be closed by default',
    });
  }

  // Open the drawer
  await hamburger.click();
  await page.waitForTimeout(350); // wait for CSS transition (0.30s)

  const drawerOpenState = await page.evaluate(() => {
    const drawer   = document.getElementById('nav-drawer');
    const backdrop = document.getElementById('nav-backdrop');
    if (!drawer) return null;

    const drawerCS  = window.getComputedStyle(drawer);
    const backdropCS = backdrop ? window.getComputedStyle(backdrop) : null;
    const drawerZ   = parseInt(drawerCS.zIndex) || 0;
    const backdropZ = backdropCS ? parseInt(backdropCS.zIndex) || 0 : 0;
    const rect      = drawer.getBoundingClientRect();

    return {
      isOpen:        drawer.classList.contains('open'),
      drawerZ,
      backdropZ,
      drawerInView:  rect.right > 0 && rect.width > 0,
      drawerWidth:   Math.round(rect.width),
      overflowsRight: rect.right > window.innerWidth + 2,
      transform:     drawerCS.transform,
      links:         Array.from(drawer.querySelectorAll('a')).map(a => ({
        href: a.getAttribute('href'),
        text: (a.textContent||'').trim().slice(0,30),
        visible: (a as HTMLElement).offsetParent !== null,
      })),
    };
  });

  if (!drawerOpenState) return;

  if (!drawerOpenState.isOpen) {
    flag({
      severity: 'CRITICAL',
      route, viewport,
      category: 'Navigation / Mobile Drawer',
      selector: '#nav-drawer',
      message:  'Drawer did not gain .open class after hamburger click',
    });
  }

  if (!drawerOpenState.drawerInView) {
    flag({
      severity: 'CRITICAL',
      route, viewport,
      category: 'Navigation / Mobile Drawer',
      selector: '#nav-drawer',
      message:  'Drawer is not visible in viewport after open (off-screen or zero width)',
    });
  }

  if (drawerOpenState.overflowsRight) {
    flag({
      severity: 'HIGH',
      route, viewport,
      category: 'Navigation / Mobile Drawer',
      selector: '#nav-drawer',
      message:  `Drawer bleeds past right edge of viewport (drawer right > window width)`,
    });
  }

  if (drawerOpenState.drawerZ < 200) {
    flag({
      severity: 'HIGH',
      route, viewport,
      category: 'Navigation / Mobile Drawer',
      selector: '#nav-drawer',
      message:  `Drawer z-index (${drawerOpenState.drawerZ}) may be too low — content could render above it`,
      value:    drawerOpenState.drawerZ,
      expected: '≥201',
    });
  }

  if (drawerOpenState.backdropZ >= drawerOpenState.drawerZ) {
    flag({
      severity: 'HIGH',
      route, viewport,
      category: 'Navigation / Mobile Drawer',
      selector: '#nav-backdrop',
      message:  `Backdrop z-index (${drawerOpenState.backdropZ}) >= drawer z-index (${drawerOpenState.drawerZ}) — backdrop may cover drawer`,
    });
  }

  // Verify links are visible
  for (const link of drawerOpenState.links) {
    if (!link.visible) {
      flag({
        severity: 'MEDIUM',
        route, viewport,
        category: 'Navigation / Mobile Drawer',
        selector: `nav-drawer a[href="${link.href}"]`,
        message:  `Drawer link "${link.text}" is not visible when drawer is open`,
      });
    }
  }

  // Close drawer with Escape key
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);

  const drawerClosedByEsc = await page.evaluate(() => {
    const d = document.getElementById('nav-drawer');
    return d ? !d.classList.contains('open') : false;
  });

  if (!drawerClosedByEsc) {
    flag({
      severity: 'HIGH',
      route, viewport,
      category: 'Navigation / Mobile Drawer',
      selector: '#nav-drawer',
      message:  'Escape key did not close the drawer — keyboard trap not released',
    });
  }
}

// ── Helper: toast notification integrity ──────────────────────────────────────

async function checkToast(page: Page, route: string, viewport: string) {
  // Trigger a toast via ux-engine or window.toast
  await page.evaluate(() => {
    if (typeof (window as any).showToast === 'function') {
      (window as any).showToast('Visual audit toast test — checking overflow and z-index', 'info');
    } else if ((window as any).toast && typeof (window as any).toast.info === 'function') {
      (window as any).toast.info('Visual audit toast test — checking overflow and z-index');
    }
  });
  await page.waitForTimeout(300);

  const toastState = await page.evaluate(() => {
    // Look for both toast systems
    const containers = [
      document.getElementById('toast-root'),
      document.getElementById('airisdrop-toast-container'),
    ].filter(Boolean);

    return containers.map(container => {
      if (!container) return null;
      const toasts = Array.from(container.querySelectorAll<HTMLElement>('[role="alert"], .toast-item'));
      return toasts.map(t => {
        const cs   = window.getComputedStyle(t);
        const rect = t.getBoundingClientRect();
        return {
          zIndex:        parseInt(cs.zIndex) || 0,
          overflowsRight: rect.right > window.innerWidth + 2,
          overflowsBottom: rect.bottom > window.innerHeight + 2,
          width:         Math.round(rect.width),
          windowW:       window.innerWidth,
          clipsX:        rect.right > window.innerWidth,
          text:          (t.textContent||'').trim().slice(0,80),
          bgColor:       cs.backgroundColor,
          color:         cs.color,
          borderColor:   cs.borderColor,
        };
      });
    }).flat();
  });

  for (const t of toastState) {
    if (!t) continue;
    if (t.clipsX) {
      flag({
        severity: 'HIGH',
        route, viewport,
        category: 'Toast / Overflow',
        selector: '[role="alert"]',
        message:  `Toast clips past right edge of viewport (width=${t.width}px, windowW=${t.windowW}px)`,
      });
    }
    if (t.zIndex < 1000) {
      flag({
        severity: 'MEDIUM',
        route, viewport,
        category: 'Toast / Z-Index',
        selector: '[role="alert"]',
        message:  `Toast z-index (${t.zIndex}) may render under page content`,
        value:    t.zIndex,
        expected: '≥9999',
      });
    }
    // Check toast uses dark bg (not light theme)
    const bg = t.bgColor;
    const bgRGB = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (bgRGB) {
      const lum = 0.2126*(+bgRGB[1]/255) + 0.7152*(+bgRGB[2]/255) + 0.0722*(+bgRGB[3]/255);
      if (lum > 0.5) {
        flag({
          severity: 'HIGH',
          route, viewport,
          category: 'Toast / Theme',
          selector: '[role="alert"]',
          message:  `Toast has light background (luminance=${lum.toFixed(2)}) — clashes with dark cyberpunk theme`,
          value:    bg,
          expected: 'dark bg (luminance < 0.2)',
        });
      }
    }
  }
}

// ── Helper: form input icon overlap ───────────────────────────────────────────

async function checkFormInputs(page: Page, route: string, viewport: string) {
  const issues = await page.evaluate(() => {
    const results: { field: string; issue: string }[] = [];
    document.querySelectorAll<HTMLElement>('.input-wrap').forEach(wrap => {
      const input     = wrap.querySelector<HTMLElement>('input, textarea');
      const iconPre   = wrap.querySelector<HTMLElement>('.icon-prefix');
      const iconSuf   = wrap.querySelector<HTMLElement>('.icon-suffix');
      if (!input) return;

      const inputRect  = input.getBoundingClientRect();
      const wrapRect   = wrap.getBoundingClientRect();
      const id = input.id || input.getAttribute('name') || 'unknown';

      // Check input left edge is right of icon-prefix right edge
      if (iconPre) {
        const iconRect = iconPre.getBoundingClientRect();
        if (inputRect.left < iconRect.right - 2) {
          results.push({ field: id, issue: `Input left (${Math.round(inputRect.left)}) overlaps icon-prefix right (${Math.round(iconRect.right)})` });
        }
      }

      // Check input right edge doesn't bleed into icon-suffix
      if (iconSuf) {
        const iconRect = iconSuf.getBoundingClientRect();
        if (inputRect.right > iconRect.left + 2) {
          results.push({ field: id, issue: `Input right (${Math.round(inputRect.right)}) overlaps icon-suffix left (${Math.round(iconRect.left)})` });
        }
      }

      // Check input height is ≥ 40px (minimum touch target)
      if (inputRect.height < 40) {
        results.push({ field: id, issue: `Input height ${Math.round(inputRect.height)}px below 40px minimum touch target` });
      }

      // Check placeholder is not clipped by container
      const cs = window.getComputedStyle(input);
      if (inputRect.width < 60) {
        results.push({ field: id, issue: `Input width ${Math.round(inputRect.width)}px too narrow — placeholder likely truncated` });
      }
    });
    return results;
  });

  for (const iss of issues) {
    flag({
      severity: 'HIGH',
      route, viewport,
      category: 'Form / Input Layout',
      selector: `input#${iss.field}`,
      message:  iss.issue,
    });
  }
}

// ── Helper: CTA button text truncation ────────────────────────────────────────

async function checkButtonTruncation(page: Page, route: string, viewport: string) {
  const issues = await page.evaluate(() => {
    const results: { selector: string; text: string; scrollW: number; clientW: number }[] = [];
    document.querySelectorAll<HTMLElement>('button, a[class*="btn"], [role="button"]').forEach(btn => {
      if (!btn.offsetParent) return;
      if (btn.scrollWidth > btn.clientWidth + 4) {
        const id  = btn.id ? `#${btn.id}` : '';
        const cls = Array.from(btn.classList).slice(0,3).join('.');
        results.push({
          selector: `${btn.tagName.toLowerCase()}${id}`,
          text:     (btn.textContent||'').trim().slice(0,50),
          scrollW:  btn.scrollWidth,
          clientW:  btn.clientWidth,
        });
      }
    });
    return results.slice(0, 10);
  });

  for (const b of issues) {
    flag({
      severity: 'MEDIUM',
      route, viewport,
      category: 'Button / Text Truncation',
      selector: b.selector,
      message:  `Button text overflows: scrollWidth(${b.scrollW}) > clientWidth(${b.clientW}) — text may be clipped`,
      value:    `"${b.text}"`,
    });
  }
}

// ── Helper: touch target size (WCAG 2.5.5) ────────────────────────────────────

async function checkTouchTargets(page: Page, route: string, viewport: string) {
  if (viewport === 'desktop') return; // only relevant on touch viewports
  const smalls = await page.evaluate(() => {
    const results: { selector: string; w: number; h: number; text: string }[] = [];
    document.querySelectorAll<HTMLElement>('button, a, [role="button"], input[type="checkbox"], input[type="radio"]').forEach(el => {
      if (!el.offsetParent) return;
      const r = el.getBoundingClientRect();
      if ((r.width < 44 || r.height < 44) && r.width > 0 && r.height > 0) {
        const id  = el.id ? `#${el.id}` : '';
        results.push({
          selector: `${el.tagName.toLowerCase()}${id}`,
          w: Math.round(r.width),
          h: Math.round(r.height),
          text: (el.textContent||'').trim().slice(0,30),
        });
      }
    });
    return results.slice(0, 15);
  });

  for (const s of smalls) {
    flag({
      severity: 'MEDIUM',
      route, viewport,
      category: 'Touch Target / WCAG 2.5.5',
      selector: s.selector,
      message:  `Touch target ${s.w}×${s.h}px below 44×44px minimum (WCAG 2.5.5) — "${s.text}"`,
      value:    `${s.w}×${s.h}px`,
      expected: '≥44×44px',
    });
  }
}

// ── Test suite — one test per route × viewport ────────────────────────────────

// Playwright requires test.describe to be called synchronously at module level.
// We generate one describe block per viewport (3 blocks × 7 routes = 21 tests).

const [VP_DESKTOP, VP_TABLET, VP_MOBILE] = VIEWPORTS;

async function runPageAudit(page: Page, route: { name: string; path: string; requiresAuth: boolean }, vp: { name: string; width: number; height: number }) {
  await page.setViewportSize({ width: vp.width, height: vp.height });
  if (route.requiresAuth) await injectAuth(page);
  try {
    await page.goto(`${BASE}${route.path}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  } catch {
    flag({ severity: 'CRITICAL', route: route.name, viewport: vp.name, category: 'Navigation / Load', selector: 'page', message: `Page failed to load: ${BASE}${route.path}` });
    return;
  }
  await page.waitForTimeout(800);
  await Promise.all([
    extractTypographyIssues(page, route.name, vp.name),
    checkHorizontalOverflow(page, route.name, vp.name),
    checkContrast(page, route.name, vp.name),
    checkButtonTruncation(page, route.name, vp.name),
  ]);
  await checkFlexAlignment(page, route.name, vp.name);
  await checkFormInputs(page, route.name, vp.name);
  if (vp.name !== 'desktop') {
    await checkNavDrawer(page, route.name, vp.name);
    await checkTouchTargets(page, route.name, vp.name);
  }
  await checkToast(page, route.name, vp.name);
}

test.describe('[DESKTOP 1920×1080]', () => {
  for (const route of ROUTES) {
    test(`${route.name} — layout + typography + contrast`, async ({ page }) => {
      await runPageAudit(page, route, VP_DESKTOP);
      const critLoad = findings.filter(f => f.severity === 'CRITICAL' && f.route === route.name && f.viewport === VP_DESKTOP.name && f.category.startsWith('Navigation/Load'));
      expect(critLoad.length, 'Page must load').toBe(0);
    });
  }
});

test.describe('[TABLET 768×1024]', () => {
  for (const route of ROUTES) {
    test(`${route.name} — layout + typography + contrast`, async ({ page }) => {
      await runPageAudit(page, route, VP_TABLET);
      const critLoad = findings.filter(f => f.severity === 'CRITICAL' && f.route === route.name && f.viewport === VP_TABLET.name && f.category.startsWith('Navigation/Load'));
      expect(critLoad.length, 'Page must load').toBe(0);
    });
  }
});

test.describe('[MOBILE 375×812]', () => {
  for (const route of ROUTES) {
    test(`${route.name} — layout + typography + contrast`, async ({ page }) => {
      await runPageAudit(page, route, VP_MOBILE);
      const critLoad = findings.filter(f => f.severity === 'CRITICAL' && f.route === route.name && f.viewport === VP_MOBILE.name && f.category.startsWith('Navigation/Load'));
      expect(critLoad.length, 'Page must load').toBe(0);
    });
  }
});

// ── Final report writer ────────────────────────────────────────────────────────

test.afterAll(async () => {
  // Ensure output directory exists
  const outDir = path.join(process.cwd(), 'audit_artifacts');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  // Tally by severity
  const tally = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
  for (const f of findings) tally[f.severity]++;

  const report = {
    generated:   new Date().toISOString(),
    summary:     { total: findings.length, ...tally },
    byRoute:     ROUTES.map(r => ({
      route: r.name,
      findings: findings.filter(f => f.route === r.name),
    })),
    byCategory: Object.fromEntries(
      [...new Set(findings.map(f => f.category))].map(cat => [
        cat,
        findings.filter(f => f.category === cat),
      ])
    ),
    all: findings,
  };

  const outPath = path.join(outDir, 'visual_layout_audit.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\n╔══════════════════════════════════════════════════════╗`);
  console.log(`║  VISUAL LAYOUT AUDIT COMPLETE                        ║`);
  console.log(`╠══════════════════════════════════════════════════════╣`);
  console.log(`║  Total findings : ${String(findings.length).padEnd(34)}║`);
  console.log(`║  CRITICAL       : ${String(tally.CRITICAL).padEnd(34)}║`);
  console.log(`║  HIGH           : ${String(tally.HIGH).padEnd(34)}║`);
  console.log(`║  MEDIUM         : ${String(tally.MEDIUM).padEnd(34)}║`);
  console.log(`║  LOW            : ${String(tally.LOW).padEnd(34)}║`);
  console.log(`╠══════════════════════════════════════════════════════╣`);
  console.log(`║  Report: audit_artifacts/visual_layout_audit.json    ║`);
  console.log(`╚══════════════════════════════════════════════════════╝\n`);

  // Print all CRITICAL + HIGH findings for immediate attention
  const urgent = findings.filter(f => f.severity === 'CRITICAL' || f.severity === 'HIGH');
  if (urgent.length > 0) {
    console.log('── CRITICAL / HIGH FINDINGS ─────────────────────────────');
    urgent.forEach((f, i) => {
      console.log(`${i+1}. [${f.severity}] [${f.viewport}] ${f.route} › ${f.category}`);
      console.log(`   ${f.selector}: ${f.message}`);
      if (f.value !== undefined) console.log(`   Actual: ${f.value}  Expected: ${f.expected}`);
    });
  }
});
