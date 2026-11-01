/**
 * AirIsDrop — Core App Bootstrap
 * Runs on every page:
 *   1. Unregisters all service workers
 *   2. Purges all CacheStorage entries
 *   3. Wires global data-route navigation
 *   4. Exposes AppState + helper functions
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
  const PROTECTED = ['home', 'sender', 'receiver', 'hand-registration', 'profile'];
  if (PROTECTED.includes(AppState.currentPage) && !AppState.isAuthenticated) {
    window.location.href = 'login.html';
  }
}

// ── 6. DOM TEXT SANITIZER ─────────────────────────────────────────────────────
// Strips underscore_tokens from visible text nodes
function sanitizeDOM(root) {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
  let node;
  while ((node = walker.nextNode())) {
    const tag = node.parentNode?.tagName?.toLowerCase() || '';
    if (tag === 'script' || tag === 'style') continue;
    if (node.nodeValue && node.nodeValue.includes('_')) {
      node.nodeValue = node.nodeValue.replace(/_/g, ' ');
    }
  }
}

// Observe future DOM mutations for underscore-free text
(function observeDOM() {
  const obs = new MutationObserver(() => sanitizeDOM(document.body));
  window.__globalObserver = obs;
  if (document.body) {
    obs.observe(document.body, { childList: true, subtree: true, characterData: true });
  } else {
    document.addEventListener('DOMContentLoaded', () =>
      obs.observe(document.body, { childList: true, subtree: true, characterData: true })
    );
  }
})();

// ── 7. MINI TOAST ─────────────────────────────────────────────────────────────
function showToast(msg, type = 'info', duration = 4000) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const item = document.createElement('div');
  item.className = `toast-item ${type}`;
  const icons = { info: 'info', success: 'check_circle', error: 'error_outline', warning: 'warning' };
  item.innerHTML = `
    <span class="material-symbols-outlined" style="font-size:17px">${icons[type] || 'info'}</span>
    <span>${msg}</span>
  `;
  root.appendChild(item);
  setTimeout(() => { item.style.opacity = '0'; item.style.transform = 'translateX(12px)'; item.style.transition = 'all 0.3s ease'; setTimeout(() => item.remove(), 320); }, duration);
}

// ── 8. EXPOSE GLOBALS ─────────────────────────────────────────────────────────
window.AppState    = AppState;
window.showToast   = showToast;
window.clearAuth   = clearAuth;
window.getAuthToken = getAuthToken;
window.sanitizeDOM = sanitizeDOM;

console.log('[AirIsDrop] app.js loaded — page:', AppState.currentPage);
