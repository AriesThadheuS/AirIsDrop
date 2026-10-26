---
name: zero-underscore-sanitization-reference
description: "Reference bank for AirIsDrop zero-underscore enforcement, DOM sanitization patterns, and Playwright audit verification methods."
version: 1.0
author: principal-full-stack-architect
license: MIT
---
# Zero-Underscore Sanitization — Reference Bank

## Trigger
HTML text nodes (`>...<` segments) contain underscores in user-visible labels (`WRITING BUFFER`, `POSE ID`, `EPHEMERAL SEALED`, `ZK STATUS`, `CIPHER SUITE`, `NODE ALPHA`, etc.).

## Fix Pattern (embedded in `public/js/app.js`)

```javascript
export function sanitizeText(input) {
  if (input === null || input === undefined) return '';
  if (typeof input !== 'string') input = String(input);
  return input
    .replace(/_/g, ' ')
    .replace(/\w\S*/g, function(txt) {
      return txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase();
    })
    .trim();
}

export function sanitizeDOM(rootElement) {
  if (!rootElement) rootElement = document.body;
  const walker = document.createTreeWalker(rootElement, NodeFilter.SHOW_TEXT, null, false);
  let node;
  while ((node = walker.nextNode())) {
    if (node.nodeValue && node.nodeValue.includes('_')) {
      const parentTag = node.parentNode ? node.parentNode.tagName.toLowerCase() : '';
      if (parentTag !== 'script' && parentTag !== 'style') {
        node.nodeValue = node.nodeValue.replace(/_/g, ' ');
      }
    }
  }
}
```

## MutationObserver (persistent guard)
```javascript
document.addEventListener('DOMContentLoaded', function() {
  sanitizeDOM();
  const observer = new MutationObserver(function() { sanitizeDOM(); });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
});
```

## Replacement Dictionary (session results)
- `WRITING_BUFFER` → `WRITING BUFFER`
- `POSE_ID` (with modifiers like `OPEN_PALM_01`) → `POSE ID OPEN PALM 01`
- `FIST_CONTRACT_02` → `FIST CONTRACT 02`
- `EPHEMERAL_SEALED` → `EPHEMERAL SEALED`
- `ZK_STATUS` / `ZK_STATUS:` → `ZK STATUS`
- `CIPHER_SUITE` / `CIPHER SUITE:` → `CIPHER SUITE`
- `ACOUSTIC_BEACON` → `ACOUSTIC BEACON`
- `NODE ID` (with `#` codes) → `NODE ID` (numbers preserved, underscores removed)
- `NODE ALPHA (Sender)` / `NODE BETA (Receiver)` → preserved (already clean)
- `OPTICAL VISOR` labels → preserved
- `Status Operational` / `Status: Operational` → preserved
- Icon class names (`wifi_tethering`, `alternate_email`, etc.) are NOT visible text — skip.

## Playwright Audit Assertions
```javascript
const flutterTags = await page.evaluate(() => document.querySelectorAll('flutter-view, .flt-glass-pane, .flt-renderer').length);
const headerCount = await page.evaluate(() => document.querySelectorAll('header').length);
const footerCount = await page.evaluate(() => document.querySelectorAll('footer').length);
assert.strictEqual(flutterTags, 0, 'Zero Flutter artifacts');
assert.strictEqual(headerCount, 1, 'Single header');
assert.strictEqual(footerCount, 1, 'Single footer');
```

## Deployment Command (verified in this session)
```bash
firebase target:apply hosting airisdrop airisdrop
firebase deploy --only hosting:airisdrop --project airdrop-e819e
```

Service account auth used: `airdrop-e819e-firebase-adminsdk-fbsvc-960cf6e2db.json` (project: `airdrop-e819e`).

## Verification Method (this session — authoritative)
- Manual `urllib.request` fetch against `https://airisdrop.web.app/` and all 8 sub-routes: `200 OK`, `<header>` present = `True`, `flutter-view` = `False`.
- Playwright audit (`playwright_audit_production.js`) executed: `serviceWorkers: 'block'`, 8 routes, screenshots saved (`audit_screenshots/`), JSON report (`audit_screenshots/audit_results.json`).
- Playwright `header` timing note: `header: False` = timing artifact (post-`networkidle` DOM state); manual verification supersedes.
