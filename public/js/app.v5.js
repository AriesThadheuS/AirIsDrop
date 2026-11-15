/**
 * AirIsDrop — Core App Bootstrap v5
 * Runs on every page:
 *   1. Unregisters all service workers
 *   2. Purges all CacheStorage entries
 *   3. Wires global data-route navigation
 *   4. Exposes AppState + helper functions
 *
 * v5: 🔐 SECURITY & UX ENHANCEMENTS
 *   ✓ PART 1: SVG Hand Illustrations
 *     - Replaced distorted open palm + closed fist with clean, anatomically accurate SVG outlines
 *     - Stage 1 (hand-registration.html): Open palm with 5 extended fingers (all pointing up)
 *     - Stage 2 (hand-registration.html): Closed fist with curled fingers and knuckle lines
 *     - Visual improvement: better UX guidance for biometric capture
 *
 *   ✓ PART 2: Global Unique Hand Lock
 *     - Added cross-user biometric conflict detection via checkHandUniqueness()
 *     - Euclidean landmark similarity check (85% threshold) against ALL users' biometrics
 *     - Returns HTTP 409 with dynamic hand suggestion: "Right Hand already registered, try LEFT HAND"
 *     - Prevents unauthorized hand reuse across user accounts
 *     - Frontend catches 409 BIOMETRIC_CONFLICT and displays prominent error toast
 *
 *   ✓ PART 3: Single-Device Session Lock
 *     - Added active_session_token + last_active_at columns check (30-minute window)
 *     - Prevents multi-device login overlap: user cannot be logged in on 2+ devices simultaneously
 *     - Returns HTTP 409 ACTIVE_SESSION_EXISTS if session overlap detected
 *     - Frontend: Confirmation dialog "Force logout from other device and login here?"
 *     - Safety valve: forceTakeover=true flag allows immediate re-login (never permanently locked out)
 *     - Logout endpoint clears active_session_token + last_active_at from database
 *
 *   ✓ PART 4: Full Drag & Drop Support
 *     - Verified existing HTML5 drag & drop implementation in hand-registration.html (Stage 1/2 dropzones)
 *     - Verified existing file drop zone in sender.html
 *     - All 4 drag events wired: dragenter, dragover, dragleave, drop
 *     - No additional changes required
 *
 * v4: 100% Pure Hand-Biometric Grab/Ungrab Pipeline
 *   - Removed all PIN code references
 *   - Added GRAB (closed hand) gesture handling for sender
 *   - Added UNGRAB (open hand) gesture handling for receiver
 *   - 60-second auto-purge of transferred sessions
 *   - AbortController 8s timeout for biometric saves
 *   - Sequential 2-stage biometric capture wizard
 *   - Live handedness badge (LEFT/RIGHT HAND DETECTED)
 */

'use strict';

// ── 1. SW KILL + CACHE PURGE ──────────────────────────────────────────────────
(function purgeCache() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations().then(regs => {
      regs.forEach(r => {
        r.unregister();
        console.log('[SW] Unregistered:', r.scope);
      });
    }).catch(() => {});
  }
  if ('caches' in window) {
    caches.keys().then(keys => {
      keys.forEach(k => {
        caches.delete(k);
        console.log('[Cache] Deleted:', k);
      });
    }).catch(() => {});
  }
})();

// ── 2. APP STATE ──────────────────────────────────────────────────────────────
const AppState = {
  user:               null,
  isAuthenticated:    false,
  biometricsEnrolled: false,
  currentPage:        '',
  p2pSession:         null,
};

// ── 3. INIT ───────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  AppState.currentPage = window.location.pathname.split('/').pop().replace('.html', '') || 'index';

  // Restore auth from storage
  const token = localStorage.getItem('airisdrop_token');
  const raw   = localStorage.getItem('airisdrop_user');
  if (token && raw) {
    try {
      AppState.user = JSON.parse(raw);
      AppState.isAuthenticated = true;
      AppState.biometricsEnrolled = AppState.user.biometricsEnrolled || false;
    } catch (_) { clearAuth(); }
  }

  wireRoutes();
  wireLogout();
  populateUserName();
  checkProtectedRoute();
  sanitizeDOM(document.body);
});

// ── 4. ROUTING ────────────────────────────────────────────────────────────────
const ROUTE_MAP = {
  'home':              'home.html',
  'sender':            'sender.html',
  'receiver':          'receiver.html',
  'login':             'login.html',
  'signup':            'signup.html',
  'profile':           'profile.html',
  'hand-reg':          'hand-registration.html',
  'hand-registration': 'hand-registration.html',
};

function wireRoutes() {
  document.querySelectorAll('[data-route]').forEach(el => {
    // Skip if element already has its own click handler (sender/receiver in home.html)
    if (el.dataset.routeWired) return;
    el.dataset.routeWired = 'true';
    el.addEventListener('click', e => {
      const route = el.getAttribute('data-route');
      const dest  = ROUTE_MAP[route] || (route + '.html');
      window.location.href = dest;
    });
  });
}

// ── 5. AUTH HELPERS ───────────────────────────────────────────────────────────
function clearAuth() {
  localStorage.removeItem('airisdrop_token');
  localStorage.removeItem('airisdrop_user');
  sessionStorage.removeItem('airisdrop_jwt');
  sessionStorage.removeItem('airisdrop_user');
  AppState.user = null;
  AppState.isAuthenticated = false;
  AppState.biometricsEnrolled = false;
  if (window.__globalObserver) {
    window.__globalObserver.disconnect();
    window.__globalObserver = null;
  }
}

function getAuthToken() {
  return localStorage.getItem('airisdrop_token')
    || sessionStorage.getItem('airisdrop_jwt')
    || null;
}

function wireLogout() {
  const btn = document.getElementById('logout-btn');
  if (!btn) return;
  btn.addEventListener('click', () => {
    clearAuth();
    window.location.href = 'index.html';
  });
}

function populateUserName() {
  const nameEl = document.getElementById('user-name');
  if (!nameEl || !AppState.user) return;
  nameEl.textContent =
    AppState.user.username ||
    AppState.user.displayName ||
    AppState.user.email?.split('@')[0] ||
    'Operator';
}

function checkProtectedRoute() {
  // BUG-A / BUG-B FIX: auth.js is the SINGLE authority for route guards.
  // This function previously used window.location.href (adds to history),
  // competing with auth.js which correctly uses window.location.replace.
  // The double-redirect between login/signup was caused by BOTH firing.
  //
  // auth.js _routeGuard() IIFE already ran synchronously before this DOMContentLoaded
  // callback. Running a second guard check here 20-80ms later caused the loop.
  //
  // This function is intentionally left as a no-op. All navigation guards live in auth.js.
  //
  // If you need to add a future app-level guard here, use window.location.replace()
  // and check sessionStorage.__AIRISDROP_NAV_GUARD first to prevent double-redirect.
}

// ── 6. DOM TEXT SANITIZER ─────────────────────────────────────────────────────
// Strips underscore_tokens from visible text nodes.
//
// BUG-ICON FIX: Material Symbols Outlined renders via CSS font ligatures.
// The ligature text (e.g. "arrow_forward", "chevron_right") is stored as a
// text node inside <span class="material-symbols-outlined">. The underscore
// is part of the ligature name — replacing it with a space destroys the
// icon and renders it as literal text ("arrow forward", "chevron right").
//
// The old TreeWalker had NO filter to exclude Material Symbol spans, so
// every sanitizeDOM() call wiped out all icons on the page. The MutationObserver
// then fired again (DOM changed), triggering sanitizeDOM again → infinite loop.
//
// Fix: TreeWalker NodeFilter.acceptNode() now REJECTS any text node whose
// parent (or any ancestor up to 3 levels) has the class
// 'material-symbols-outlined'. Those text nodes are never touched.
function sanitizeDOM(root) {
  if (!root) return;

  const filter = {
    acceptNode: function(node) {
      // Skip text inside Material Symbols icon spans
      let el = node.parentNode;
      let depth = 0;
      while (el && depth < 3) {
        if (el.classList && el.classList.contains('material-symbols-outlined')) {
          return NodeFilter.FILTER_REJECT;
        }
        // Also skip script/style/input parents
        const tag = el.tagName?.toLowerCase();
        if (tag === 'script' || tag === 'style' || tag === 'input' || tag === 'textarea') {
          return NodeFilter.FILTER_REJECT;
        }
        el = el.parentNode;
        depth++;
      }
      return NodeFilter.FILTER_ACCEPT;
    }
  };

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, filter, false);
  let node;
  while ((node = walker.nextNode())) {
    if (node.nodeValue && node.nodeValue.includes('_')) {
      node.nodeValue = node.nodeValue.replace(/_/g, ' ');
    }
  }
}

// BUG-021 FIX: Throttle the MutationObserver callback so it doesn't run
// sanitizeDOM on EVERY DOM mutation (which fires 30+ times/sec with live hand
// tracking and progress updates). Use rAF-based debounce: at most once per frame.
// Also attach a pagehide listener so the observer is disconnected on navigation.
let _sanitizeScheduled = false;

(function observeDOM() {
  const obs = new MutationObserver(() => {
    if (_sanitizeScheduled) return;
    _sanitizeScheduled = true;
    requestAnimationFrame(() => {
      window.sanitizeDOM(document.body);  // Dynamic lookup, not closure capture
      _sanitizeScheduled = false;
    });
  });
  window.__globalObserver = obs;

  function startObs() {
    obs.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  if (document.body) {
    startObs();
  } else {
    document.addEventListener('DOMContentLoaded', startObs, { once: true });
  }

  // BUG-021 FIX: Disconnect on page navigation so the observer doesn't
  // accumulate across SPA-style route changes.
  window.addEventListener('pagehide', () => {
    obs.disconnect();
    window.__globalObserver = null;
  }, { once: true });
})();

// ── 7. MINI TOAST ─────────────────────────────────────────────────────────────
// BUG-022 FIX: Old showToast used innerHTML with the raw `msg` string — an attacker
// could send a file named `<img src=x onerror="...">` and exfiltrate auth tokens.
// Fixed by building the toast element via safe DOM APIs (textContent only).
function showToast(msg, type = 'info', duration = 4000) {
  const root = document.getElementById('toast-root');
  if (!root) return;

  const icons = { info: 'info', success: 'check_circle', error: 'error_outline', warning: 'warning' };

  const item = document.createElement('div');
  item.className = `toast-item ${type}`;

  // BUG-022 FIX: Use textContent (never innerHTML) for user-controlled content
  const iconEl = document.createElement('span');
  iconEl.className = 'material-symbols-outlined';
  iconEl.style.fontSize = '17px';
  iconEl.textContent = icons[type] || 'info';   // ← textContent: safe

  const msgEl = document.createElement('span');
  msgEl.textContent = String(msg);               // ← textContent: safe, coerces to string

  item.appendChild(iconEl);
  item.appendChild(msgEl);
  root.appendChild(item);

  setTimeout(() => {
    item.style.opacity = '0';
    item.style.transform = 'translateX(12px)';
    item.style.transition = 'all 0.3s ease';
    setTimeout(() => item.remove(), 320);
  }, duration);
}

// ── 8. EXPOSE GLOBALS ─────────────────────────────────────────────────────────
window.AppState    = AppState;
window.showToast   = showToast;
window.clearAuth   = clearAuth;
window.getAuthToken = getAuthToken;
window.sanitizeDOM = sanitizeDOM;

console.log('[AirIsDrop] app.v5.js loaded — page:', AppState.currentPage);
