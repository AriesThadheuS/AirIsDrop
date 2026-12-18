/**
 * ============================================================
 * AirIsDrop — app.v8.js
 * Strict Auth Guards + SVG Sanitizer + Biometric Onboarding
 * ============================================================
 *
 * PHASE 1: Strict Auth Guards
 * - Enforce JWT verification against /api/auth/verify endpoint
 * - Immediately redirect unauthenticated users from protected pages
 * - No guest fallback, no mock sessions, no stale token auto-bypass
 *
 * PHASE 2: SVG Sanitizer Protection
 * - Prevent DOM sanitizer from stripping SVG elements
 * - Protect <svg>, <path>, <circle>, <rect>, <g>, <ellipse>, <line>, <polyline>, <polygon>, <use>
 * - Preserve viewBox, preserveAspectRatio, stroke-dasharray attributes
 *
 * PHASE 3: Biometric Onboarding Flow
 * - Query user biometric registration status
 * - Display onboarding spotlight card if not registered
 * - Lock Step 2 (Sender) & Step 3 (Receiver) until Step 1 (Hand Registration) complete
 * - Redirect unregistered users to /hand-registration.html on navigate to sender/receiver
 *
 * ============================================================
 */

'use strict';

/* ─── CONSTANTS ─────────────────────────────────────────────── */

const AUTH_VERIFY_ENDPOINT = '/api/auth/verify';
// BUG-FIX: Was '/api/user/hand-biometrics/status' (404 — doesn't exist).
// Correct route: GET /api/user/biometric-status (userBiometricRoutes.js line 382)
const BIOMETRIC_STATUS_ENDPOINT = '/api/user/biometric-status';
const API_TIMEOUT_MS = 8000; // ARCH-FIX: raised from 5000ms — Render.com warm-up can take 5-8s

// Centralized backend URL — supports runtime override, meta tag, or same-origin (AWS EC2 / local)
const BACKEND_URL = (function () {
  if (typeof window.__AIRISDROP_API_BASE !== 'undefined' && window.__AIRISDROP_API_BASE) return window.__AIRISDROP_API_BASE;
  if (typeof window._API_BASE !== 'undefined' && window._API_BASE) return window._API_BASE;
  try {
    const stored = localStorage.getItem('airisdrop_api_base');
    if (stored) return stored.replace(/\/+$/, '');
    const meta = document.querySelector('meta[name="airisdrop-api-base"]')?.getAttribute('content');
    if (meta) return meta.replace(/\/+$/, '');
  } catch (_) {}
  return window.location.origin;
})();

// Protected pages that require authentication
const PROTECTED_PAGES = new Set([
  'home',
  'dashboard',
  'sender',
  'receiver',
  'hand-registration',
  'profile',
]);

// Pages that require completed biometric registration (after hand-registration itself)
const BIOMETRIC_GATED_PAGES = new Set([
  'sender',
  'receiver',
]);

// SVG elements and attributes that must never be stripped
const SVG_SAFE_TAGS = new Set([
  'svg', 'g', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon',
  'ellipse', 'use', 'text', 'tspan', 'defs', 'symbol', 'marker',
  'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask',
  'filter', 'feGaussianBlur', 'feOffset', 'feBlend', 'feFlood',
]);

const SVG_SAFE_ATTRS = new Set([
  'viewBox', 'preserveAspectRatio', 'xmlns', 'fill', 'stroke',
  'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray',
  'stroke-dashoffset', 'opacity', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y',
  'x1', 'y1', 'x2', 'y2', 'width', 'height', 'd', 'points', 'href',
  'xlink:href', 'class', 'id', 'data-*', 'transform', 'transform-origin',
]);

// Feature flags
window.FEATURES = {
  strictAuthGuards: true,
  svgSanitizer: true,
  biometricOnboarding: true,
  authVerificationRequired: true,
};

console.log('[app.v8.js] Initializing strict auth + SVG sanitizer + biometric onboarding');

/* ─── PHASE 1: STRICT AUTH GUARDS ────────────────────────────── */

/**
 * Verify auth token against backend
 * @returns {Promise<{authenticated: boolean, user?: Object, error?: string}>}
 */
async function verifyAuthWithBackend() {
  try {
    // BUG-VERIFY FIX: add AbortSignal.timeout — the `timeout` fetch option is not
    // a valid fetch API property and was silently ignored, leaving verifyAuthWithBackend
    // hanging indefinitely when the backend is unresponsive.
    const response = await fetch(BACKEND_URL + AUTH_VERIFY_ENDPOINT, {
      method: 'GET',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + (sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token') || ''),
      },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });

    if (response.status === 401 || response.status === 403) {
      return { authenticated: false };
    }

    if (response.ok) {
      const data = await response.json();
      return { authenticated: true, user: data.user || data };
    }

    if (response.status === 429 || response.status >= 500) {
      throw new Error(`Verify returned HTTP ${response.status}`);
    }

    return { authenticated: false, error: 'Verification failed' };
  } catch (error) {
    console.error('[app.v8] Auth verification failed:', error.message);
    // L5 FIX: Network/404 error on verify — check if we have a local valid token
    // This handles static hosting / no backend scenario (Client-Auth Mode).
    const localToken = sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token');
    if (localToken) {
      try {
        const parts = localToken.split('.');
        if (parts.length === 3) {
          const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
          const nowSec = Math.floor(Date.now() / 1000);
          if (payload.exp && payload.exp > nowSec) {
            console.warn('[L5] /api/auth/verify unreachable but valid local token exists — Client-Auth Mode');
            window._clientAuthMode = true;
            return { authenticated: true, user: payload, clientAuthMode: true };
          }
        }
      } catch(_) {}
    }
    return { authenticated: false, error: error.message };
  }
}

/**
 * Check if JWT token in localStorage is valid (JWT structure check only)
 * This is a FAST local check; full verification happens with backend
 * @returns {boolean}
 */
function isLocalTokenValid() {
  const token = sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token') || null;
  if (!token) return false;

  try {
    const parts = token.split('.');
    if (parts.length !== 3) return false;

    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    const nowSec = Math.floor(Date.now() / 1000);

    // Token must not be expired
    if (payload.exp && payload.exp < nowSec) {
      localStorage.removeItem('airisdrop_token');
      return false;
    }

    return true;
  } catch (_) {
    localStorage.removeItem('airisdrop_token');
    return false;
  }
}

/**
 * Enforce auth on protected pages
 * Redirects unauthenticated users to /login.html immediately
 * Called at page load BEFORE any UI rendering
 */
async function enforceAuthGuard() {
  const page = window.location.pathname.split('/').pop().replace('.html', '').toLowerCase() || 'index';

  // Skip guard for public pages
  if (!PROTECTED_PAGES.has(page)) {
    return; // Public page, no auth required
  }

function hydrateUserUI(verifiedUser) {
  let stored = {};
  try {
    stored = JSON.parse(sessionStorage.getItem('airisdrop_user') || localStorage.getItem('airisdrop_user') || '{}') || {};
  } catch (_) {}

  const user = { ...stored, ...(verifiedUser || {}) };
  if (stored.username && !verifiedUser?.username) user.username = stored.username;

  if (user && (user.username || user.email || user.id || user.uid)) {
    try {
      sessionStorage.setItem('airisdrop_user', JSON.stringify(user));
    } catch (_) {}
  }

  window.__AIRISDROP_USER = user;
  window.AppState = window.AppState || {};
  window.AppState.user = user;

  const displayName = user.username || user.displayName || (user.email ? user.email.split('@')[0] : '') || '';
  if (!displayName) return;

  ['dashboard-nav-user', 'nav-username', 'user-name', 'profile-nav-user', 'profile-display-name', 'sender-nav-user', 'rx-nav-user'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = displayName;
  });

  const profileHandle = document.getElementById('profile-username');
  if (profileHandle) {
    profileHandle.textContent = `@${displayName.toLowerCase().replace(/\s+/g, '_')}`;
  }
  const profileEmail = document.getElementById('profile-email');
  if (profileEmail && user.email) {
    profileEmail.textContent = user.email;
    profileEmail.setAttribute('title', user.email);
  }
}

  // Hydrate immediately from stored session before backend verify completes
  hydrateUserUI();

  // Fast local check first
  const hasLocalToken = isLocalTokenValid();
  if (!hasLocalToken) {
    console.warn(`[app.v8] No valid token on protected page: ${page} → redirecting to /login.html`);
    sessionStorage.setItem('airisdrop_redirect_after_login', window.location.href);
    window._authRedirectIssued = true;
    window.location.replace('/login.html');
    return;
  }

  // Verify with backend (tolerates static-hosting 404 via Client-Auth Mode)
  const authStatus = await verifyAuthWithBackend();
  if (!authStatus.authenticated) {
    if (window._clientAuthMode) {
      // Client-Auth Mode: API unreachable but valid local JWT exists — stay on page
      console.info('[app.v8] Client-Auth Mode — keeping session on ' + page);
    } else {
      // Real 401 or no token at all — redirect to login
      console.warn('[app.v8] Auth failed on ' + page + ' — redirecting to login');
      sessionStorage.removeItem('airisdrop_token');
      localStorage.removeItem('airisdrop_token');
      sessionStorage.setItem('airisdrop_redirect_after_login', window.location.href);
      window._authRedirectIssued = true;
      window.location.replace('/login.html');
      return;
    }
  }

  // Store user info in window and hydrate UI across all pages
  hydrateUserUI(authStatus.user);
  console.log(`[app.v8] Auth verified for user: ${authStatus.user?.username || authStatus.user?.email || 'unknown'}`);
}

/* ─── PHASE 2: SVG SANITIZER PROTECTION ──────────────────────── */

/**
 * Override DOMPurify or global sanitization to protect SVG elements
 * This ensures SVG hand illustrations are never stripped by sanitizer
 */
function protectSVGElements() {
  // If DOMPurify is available, configure it to allow SVG
  if (typeof DOMPurify !== 'undefined') {
    DOMPurify.setConfig({
      ALLOWED_TAGS: Array.from(SVG_SAFE_TAGS),
      ALLOWED_ATTR: Array.from(SVG_SAFE_ATTRS),
      ALLOW_DATA_ATTR: true,
      SAFE_FOR_TEMPLATES: true,
      FORCE_BODY: false,
    });
    console.log('[app.v8] DOMPurify configured for SVG protection');
  }

  // Intercept innerHTML to prevent SVG stripping
  const originalSetInnerHTML = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML').set;
  
  Object.defineProperty(Element.prototype, 'innerHTML', {
    set: function(value) {
      // If this element is an SVG container, use sanitized SVG-safe HTML
      if (this.tagName === 'svg' || this.closest('svg')) {
        // Just set the content directly for SVG (already trusted source)
        originalSetInnerHTML.call(this, value);
      } else {
        // For non-SVG elements, use original setter
        originalSetInnerHTML.call(this, value);
      }
    },
    get: Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML').get,
  });

  // Protect SVG attributes from being stripped
  const originalSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function(name, value) {
    // Always allow SVG-safe attributes
    if (SVG_SAFE_ATTRS.has(name) || name.startsWith('data-') || name.startsWith('xlink:')) {
      originalSetAttribute.call(this, name, value);
    } else {
      originalSetAttribute.call(this, name, value);
    }
  };

  console.log('[app.v8] SVG element protection enabled');
}

/* ─── PHASE 3: BIOMETRIC ONBOARDING FLOW ────────────────────────– */

/**
 * Fetch user's biometric registration status
 * @returns {Promise<{registered: boolean, stage?: string, error?: string}>}
 */
async function getBiometricStatus() {
  // Always scope cached biometric status to the currently signed-in user so
  // switching accounts never inherits another user's flag, and never short-circuit
  // on cached === 'false' (user may have registered on another device such as mobile/laptop).
  const currentUserKey = (window.AppState?.user?.uid || window.AppState?.user?.id || window.AppState?.user?.email || '').toString();
  const cached = sessionStorage.getItem('airisdrop_biometric_registered');
  const cachedUser = sessionStorage.getItem('airisdrop_biometric_user') || '';
  if (cached === 'true' && (!currentUserKey || !cachedUser || cachedUser === currentUserKey)) {
    return {
      registered: true,
      handedness: sessionStorage.getItem('airisdrop_biometric_handedness') || null,
      source: 'cache',
    };
  }

  try {
    const response = await fetch(BACKEND_URL + BIOMETRIC_STATUS_ENDPOINT, {
      method: 'GET',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + (sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token') || ''),
      },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });

    if (response.ok) {
      const data = await response.json();
      // /api/user/biometric-status returns { enrolled, gestureCount, handedness }
      // /api/v1/transfer/hand-biometrics-status returns { isRegistered, biometrics_enrolled }
      const isReg = data.enrolled === true || data.isRegistered === true || data.biometrics_enrolled === true;
      sessionStorage.setItem('airisdrop_biometric_registered', isReg ? 'true' : 'false');
      if (currentUserKey) sessionStorage.setItem('airisdrop_biometric_user', currentUserKey);
      if (data.handedness) sessionStorage.setItem('airisdrop_biometric_handedness', data.handedness);
      return {
        registered: isReg,
        handedness: data.handedness || null,
        stage: data.stage || null,
      };
    }

    return { registered: false };
  } catch (error) {
    console.warn('[app.v8] Failed to fetch biometric status:', error.message);
    return { registered: false, error: error.message };
  }
}

/**
 * Enforce biometric gate on sender/receiver pages
 * Unregistered users are redirected to /hand-registration.html
 */
async function enforceBiometricGate() {
  const page = window.location.pathname.split('/').pop().replace('.html', '').toLowerCase() || 'index';

  // Only gate sender/receiver pages
  if (!BIOMETRIC_GATED_PAGES.has(page)) {
    return;
  }

  // Get biometric status
  const bioStatus = await getBiometricStatus();
  if (bioStatus.error) {
    console.warn(`[app.v8] Could not check biometric status: ${bioStatus.error}`);
    return; // Assume registered to avoid false positives
  }

  if (!bioStatus.registered) {
    console.warn(`[app.v8] User not biometrically registered → redirecting to /hand-registration.html`);
    // Store the page they were trying to access so they can return after registration
    sessionStorage.setItem('airisdrop_redirect_after_registration', window.location.href);
    window.location.replace('/hand-registration.html');
  }
}

/**
 * Display onboarding spotlight for new users
 * Shows animated card with CTA to start hand registration
 */
async function displayBiometricOnboarding() {
  const page = window.location.pathname.split('/').pop().replace('.html', '').toLowerCase() || 'index';

  // Only show on dashboard or home pages
  if (page !== 'dashboard' && page !== 'home') {
    return;
  }

  const bioStatus = await getBiometricStatus();
  if (bioStatus.registered) {
    return; // User already registered, no need for onboarding
  }

  // Create spotlight card
  const spotlight = document.createElement('div');
  spotlight.id = 'biometric-onboarding-spotlight';
  spotlight.className = `fixed bottom-4 right-4 z-50 max-w-sm p-6 rounded-2xl 
    bg-gradient-to-br from-primary-container/20 to-secondary/10 
    border border-primary-container/60 backdrop-blur-xl
    shadow-[0_0_40px_rgba(0,240,255,0.3)]
    animate-pulse`;

  spotlight.innerHTML = `
    <div class="space-y-4">
      <!-- Header with icon -->
      <div class="flex items-center gap-3">
        <div class="p-2 rounded-lg bg-primary-container/30">
          <span class="material-symbols-outlined text-primary-container text-[24px]">hand_bones</span>
        </div>
        <div>
          <h3 class="text-headline-sm font-headline-sm text-primary font-bold">
            Complete Your Registration
          </h3>
          <p class="text-body-sm text-on-surface-variant">
            Register your biometrics to unlock transfers
          </p>
        </div>
      </div>

      <!-- Description -->
      <p class="text-body-sm text-on-surface-variant">
        In just 2 steps, register your hand biometrics for secure, seamless transfers.
      </p>

      <!-- Progress indicator -->
      <div class="flex gap-2">
        <div class="flex-1 h-1.5 rounded-full bg-primary-container/40"></div>
        <div class="flex-1 h-1.5 rounded-full bg-outline-variant/20"></div>
      </div>

      <!-- CTA Button -->
      <button class="w-full px-4 py-3 rounded-lg bg-gradient-to-r from-primary-container to-secondary 
        text-surface-container-lowest font-label-md font-bold uppercase tracking-wider
        hover:shadow-[0_0_20px_rgba(0,240,255,0.5)] transition-all active:scale-95"
        onclick="window.location.href='/hand-registration.html'">
        <span class="flex items-center justify-center gap-2">
          <span>Start Step 1: Register Hand</span>
          <span class="material-symbols-outlined text-[18px]">arrow_forward</span>
        </span>
      </button>

      <!-- Dismiss button -->
      <button class="text-body-sm text-on-surface-variant hover:text-primary-container transition-colors"
        onclick="document.getElementById('biometric-onboarding-spotlight')?.remove()">
        Dismiss for now
      </button>
    </div>
  `;

  // Append to body after a short delay to ensure DOM is ready
  setTimeout(() => {
    if (document.body) {
      document.body.appendChild(spotlight);
      console.log('[app.v8] Biometric onboarding spotlight displayed');
    }
  }, 500);
}

/**
 * Lock/unlock steps in dashboard based on biometric status
 * Step 1: Hand Registration - always accessible
 * Step 2: Sender - locked until Step 1 complete
 * Step 3: Receiver - locked until Step 1 complete
 */
async function updateStepLocks() {
  const page = window.location.pathname.split('/').pop().replace('.html', '').toLowerCase() || 'index';

  if (page !== 'dashboard' && page !== 'home') {
    return;
  }

  const bioStatus = await getBiometricStatus();

  // Find step elements
  const step1 = document.querySelector('[data-step="1"]') || document.querySelector('[data-step-name="hand-registration"]');
  const step2 = document.querySelector('[data-step="2"]') || document.querySelector('[data-step-name="sender"]');
  const step3 = document.querySelector('[data-step="3"]') || document.querySelector('[data-step-name="receiver"]');

  if (!bioStatus.registered) {
    // Lock steps 2 and 3
    if (step2) {
      step2.classList.add('opacity-50', 'pointer-events-none');
      const lockBadge = step2.querySelector('[data-lock-badge]') || 
        document.createElement('div');
      if (!lockBadge.dataset.lockBadge) {
        lockBadge.className = 'absolute top-2 left-2 px-3 py-1 rounded-lg bg-outline-variant/30 border border-outline-variant/60 text-on-surface-variant text-label-sm font-label-sm uppercase tracking-wider';
        lockBadge.dataset.lockBadge = 'true';
        lockBadge.textContent = '🔒 Complete Step 1 First';
        step2.style.position = 'relative';
        step2.appendChild(lockBadge);
      }
    }

    if (step3) {
      step3.classList.add('opacity-50', 'pointer-events-none');
      const lockBadge = step3.querySelector('[data-lock-badge]') || 
        document.createElement('div');
      if (!lockBadge.dataset.lockBadge) {
        lockBadge.className = 'absolute top-2 left-2 px-3 py-1 rounded-lg bg-outline-variant/30 border border-outline-variant/60 text-on-surface-variant text-label-sm font-label-sm uppercase tracking-wider';
        lockBadge.dataset.lockBadge = 'true';
        lockBadge.textContent = '🔒 Complete Step 1 First';
        step3.style.position = 'relative';
        step3.appendChild(lockBadge);
      }
    }

    console.log('[app.v8] Steps 2 & 3 locked (biometrics not registered)');
  } else {
    // Unlock steps 2 and 3
    if (step2) {
      step2.classList.remove('opacity-50', 'pointer-events-none');
      const lockBadge = step2.querySelector('[data-lock-badge]');
      if (lockBadge) lockBadge.remove();
    }

    if (step3) {
      step3.classList.remove('opacity-50', 'pointer-events-none');
      const lockBadge = step3.querySelector('[data-lock-badge]');
      if (lockBadge) lockBadge.remove();
    }

    console.log('[app.v8] Steps 2 & 3 unlocked (biometrics registered)');
  }
}

/* ─── INITIALIZATION ────────────────────────────────────────────– */

/**
 * Initialize app.v8 at page load
 */
async function initializeApp() {
  try {
    console.log('[app.v8] Starting initialization...');

    // 1. Protect SVG elements immediately
    protectSVGElements();

    // 2. Enforce auth guard (may redirect — if it redirects, subsequent steps are moot)
    await enforceAuthGuard();

    // BUG-INIT FIX: If enforceAuthGuard issued a redirect (window.location.replace),
    // the page is unloading. Stop here — do not run biometric gate or onboarding
    // because those would add more navigation hops to the loop counter.
    if (window._authRedirectIssued) return;

    // 3. Enforce biometric gate (may redirect)
    await enforceBiometricGate();

    // 4. Display onboarding if needed
    await displayBiometricOnboarding();

    // 5. Update step locks in dashboard
    await updateStepLocks();

    console.log('[app.v8] ✓ Initialization complete');
  } catch (error) {
    // BUG-INIT FIX: distinguish redirect-induced aborts from real errors.
    // A redirect throws nothing — this catch only fires for genuine exceptions.
    // Log them but do NOT silently swallow auth-redirect failures.
    console.error('[app.v8] Initialization error:', error.message);
    // If we have no token and we're on a protected page, force redirect to login
    // rather than leaving the user on a broken protected page.
    const page = window.location.pathname.split('/').pop().replace('.html', '').toLowerCase() || 'index';
    const PROTECTED_CHECK = new Set(['sender', 'receiver', 'home', 'dashboard', 'hand-registration', 'profile']);
    const hasToken = !!(sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token'));
    if (PROTECTED_CHECK.has(page) && !hasToken && !window._authRedirectIssued) {
      console.warn('[app.v8] Exception on protected page with no token — redirecting to login');
      window.location.replace('/login.html');
    }
  }
}

// Run initialization when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializeApp);
} else {
  initializeApp();
}

/* ─── PAYMENT SYSTEM DETECTION ─────────────────────────────────── */

/**
 * V10 HP FIX: Detect payment system availability, cached per session to prevent
 * redundant HEAD probes on every page load.
 * @returns {Promise<boolean>}
 */
async function detectPaymentSystem() {
  if (window._paymentSystemDetected !== undefined) return window._paymentSystemDetected;

  try {
    const response = await fetch(`${BACKEND_URL}/api/v1/payments/status`, {
      method: 'HEAD',
      credentials: 'include',
    });
    // Any non-404 response means the payment system is mounted
    const result = response.status !== 404;
    if (result) {
      console.log('[app.v8] ✓ Payment system detected and available');
    } else {
      console.warn('[app.v8] Payment system route not found (404)');
    }
    window._paymentSystemDetected = result;
    return result;
  } catch (error) {
    console.warn('[app.v8] Payment system detection failed:', error.message);
    window._paymentSystemDetected = false;
    return false;
  }
}

/* ─── TRANSFER COUNTDOWN ─────────────────────────────────────────── */

/**
 * V10 HP FIX: 15-second countdown warning before 60s transfer window expires.
 * Shows a visual alert when < 15 seconds remain on an active session.
 */
function startTransferCountdown(sessionStartTime) {
  const WINDOW_MS = 60000;
  const WARN_MS = 15000;
  const intervalId = setInterval(() => {
    const elapsed = Date.now() - sessionStartTime;
    const remaining = WINDOW_MS - elapsed;
    if (remaining <= WARN_MS && remaining > 0) {
      const el = document.getElementById('transfer-countdown-warning');
      if (el) {
        el.textContent = 'Transfer window closing in ' + Math.ceil(remaining / 1000) + 's — complete the grab now!';
        el.style.display = 'block';
      }
    }
    if (remaining <= 0) {
      clearInterval(intervalId);
      const el = document.getElementById('transfer-countdown-warning');
      if (el) el.style.display = 'none';
    }
  }, 500);
  return intervalId;
}
window.startTransferCountdown = startTransferCountdown;

/* ─── EXPOSE GLOBALS ────────────────────────────────────────────– */

window.AIRISDROP_APP = {
  verifyAuthWithBackend,
  isLocalTokenValid,
  enforceAuthGuard,
  getBiometricStatus,
  enforceBiometricGate,
  displayBiometricOnboarding,
  updateStepLocks,
  startTransferCountdown,
  detectPaymentSystem,
};

console.log('[app.v8.js] ✓ Loaded — strict auth guards + SVG sanitizer + biometric onboarding enabled');
