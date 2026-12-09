/**
 * AirIsDrop — Core App Bootstrap v3
 * Runs on every page:
 *   1. Unregisters all service workers
 *   2. Purges all CacheStorage entries
 *   3. Wires global data-route navigation
 *   4. Exposes AppState + helper functions
 *
 * v3: Fixed MutationObserver closure-capture trap — now uses
 * dynamic window.sanitizeDOM() instead of closure-captured reference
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

  // Restore auth from storage — ISSUE-2 FIX: also check sessionStorage (V10 auth.js primary store)
  const token = sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token');
  const raw   = sessionStorage.getItem('airisdrop_user')  || localStorage.getItem('airisdrop_user');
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
  // ARCH-FIX #5: auth.js V10 stores tokens in sessionStorage under 'airisdrop_token'.
  // The old fallback read sessionStorage.getItem('airisdrop_jwt') — a legacy key that
  // is never written by auth.js V10. This meant getAuthToken() returned null for any
  // user who logged in after the V10 migration, breaking app.js-dependent features.
  return sessionStorage.getItem('airisdrop_token')
    || localStorage.getItem('airisdrop_token')
    || sessionStorage.getItem('airisdrop_jwt')    // legacy fallback — keep for old sessions
    || null;
}

function wireLogout() {
  const btn = document.getElementById('logout-btn');
  if (!btn) return;
  btn.addEventListener('click', () => {
    // ARCH-FIX #5: was 'index.html' — that file doesn't exist in this project.
    // Correct destination is landingpage.html (confirmed from auth.js logout()).
    if (typeof window.logout === 'function') {
      // Prefer auth.js logout() which also signs out of Firebase
      window.logout();
    } else {
      clearAuth();
      window.location.href = 'landingpage.html';
    }
  });
}

function populateUserName() {
  // ISSUE-2 FIX: also look in sessionStorage (auth.js V10 stores user there).
  // Falls through gracefully if no user data is available.
  if (!AppState.user) {
    const raw = sessionStorage.getItem('airisdrop_user') || localStorage.getItem('airisdrop_user');
    if (raw) {
      try { AppState.user = JSON.parse(raw); } catch (_) {}
    }
  }
  const nameEl = document.getElementById('user-name');
  if (!nameEl || !AppState.user) return;
  const name = AppState.user.username ||
    AppState.user.displayName ||
    (AppState.user.email ? AppState.user.email.split('@')[0] : null);
  if (name) nameEl.textContent = name;
  // Also populate any other username slots on the page
  ['nav-username', 'dashboard-nav-user', 'profile-nav-user', 'sender-nav-user', 'rx-nav-user'].forEach(id => {
    const el = document.getElementById(id);
    if (el && name) el.textContent = name;
  });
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

console.log('[AirIsDrop] app.js loaded — page:', AppState.currentPage);
