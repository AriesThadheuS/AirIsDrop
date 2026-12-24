/**
 * ============================================================
 * AirIsDrop — auth.js
 * Firebase v9 Modular SDK + Express/MySQL sync
 * ============================================================
 *
 * Flow:
 *   signup(username, email, password)
 *     1. Firebase createUserWithEmailAndPassword
 *     2. user.getIdToken()
 *     3. POST /api/auth/signup { username, email, firebase_uid }
 *        with Authorization: Bearer <id_token>
 *     4. Store token + user in localStorage
 *     5. Redirect → /sender.html
 *
 *   login(email, password)
 *     1. Firebase signInWithEmailAndPassword
 *     2. user.getIdToken()
 *     3. POST /api/auth/login  { email }
 *        with Authorization: Bearer <id_token>
 *     4. Store token + user in localStorage
 *     5. Redirect → /sender.html
 *
 * Fallback (Firebase SDK unavailable):
 *   Direct bcrypt-based POST to Express (existing MySQL auth)
 *
 * Route guards:
 *   - Protected pages (sender, receiver, home, …) → redirect /login.html
 *   - Auth pages (login, signup) when already logged in → redirect /sender.html
 * ============================================================
 */

'use strict';

/* ─── CONFIG ─────────────────────────────────────────────── */

const _FIREBASE_CONFIG = {
  apiKey: 'AIzaSyDEmmWYYVZI7pv9RiOXA9ZXWguOEb1SA4s',
  authDomain: 'airdrop-e819e.firebaseapp.com',
  projectId: 'airdrop-e819e',
  storageBucket: 'airdrop-e819e.firebasestorage.app',
  messagingSenderId: '253583993856',
  appId: '1:253583993856:web:0a8766abd30e91bd817ce5',
};

// Express backend base URL — supports runtime override, meta tag, or same-origin (AWS EC2 / local)
const API_BASE = (function () {
  // Priority 1: explicitly injected at runtime (config.js or EC2/Firebase bootstrap)
  if (typeof window !== 'undefined' && window.__AIRISDROP_API_BASE) {
    return window.__AIRISDROP_API_BASE;
  }
  if (typeof window._API_BASE !== 'undefined' && window._API_BASE) return window._API_BASE;
  // Priority 2: stored override or <meta name="airisdrop-api-base" content="https://...">
  try {
    const stored = localStorage.getItem('airisdrop_api_base');
    if (stored) return stored.replace(/\/+$/, '');
    const meta = document.querySelector('meta[name="airisdrop-api-base"]')?.getAttribute('content');
    if (meta) return meta.replace(/\/+$/, '');
  } catch (_) { }
  // Priority 3: same origin (AWS EC2 Express serving public/ + /api/*, or local dev)
  return window.location.origin;
})();

/* ─── FIREBASE INIT (lazy, non-blocking) ─────────────────── */

let _firebaseAuth = null;   // firebase/auth Auth instance
let _fbSignIn = null;   // signInWithEmailAndPassword fn
let _fbCreate = null;   // createUserWithEmailAndPassword fn
let _fbSignOut = null;   // signOut fn

(async function _initFirebase() {
  try {
    const { initializeApp, getApps } = await import(
      'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js'
    );
    const {
      getAuth,
      signInWithEmailAndPassword,
      createUserWithEmailAndPassword,
      signOut,
      onAuthStateChanged,
    } = await import(
      'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js'
    );

    const app = getApps().length ? getApps()[0] : initializeApp(_FIREBASE_CONFIG);
    _firebaseAuth = getAuth(app);
    _fbSignIn = (email, pw) => signInWithEmailAndPassword(_firebaseAuth, email, pw);
    _fbCreate = (email, pw) => createUserWithEmailAndPassword(_firebaseAuth, email, pw);
    _fbSignOut = () => signOut(_firebaseAuth);

    // Expose for other modules
    window.firebaseAuth = _firebaseAuth;

    // BUG-C FIX: onAuthStateChanged ONLY refreshes the stored token silently.
    // It does NOT evaluate route guards or trigger any navigation.
    // Previously this would fire 300-500ms after page load, write a fresh token,
    // and then the AUTH_ONLY guard would see isAuthed=true and redirect the user
    // away from login/signup — even when they deliberately navigated there.
    // The guard already ran synchronously at page load; this callback must not re-run it.
    onAuthStateChanged(_firebaseAuth, async (user) => {
      // Signal auth state hydration so waitForAuthHydration() resolves
      if (typeof window.__markAuthHydrated === 'function') window.__markAuthHydrated();
      if (user) {
        try {
          // Do not overwrite an active backend-issued access JWT with a Firebase ID token
          const existing = sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token');
          let hasValidBackendJwt = false;
          if (existing) {
            try {
              const parts = existing.split('.');
              if (parts.length === 3) {
                const p = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
                if (p && p.jti && p.type === 'access' && p.exp && p.exp > Math.floor(Date.now() / 1000)) {
                  hasValidBackendJwt = true;
                }
              }
            } catch (_) { }
          }
          if (!hasValidBackendJwt) {
            const freshToken = await user.getIdToken(/* forceRefresh */ false);
            // V10: Store in sessionStorage (not localStorage) + clear legacy localStorage
            sessionStorage.setItem('airisdrop_token', freshToken);
            localStorage.removeItem('airisdrop_token');
          }
        } catch (_) { /* silent — expired Firebase session, leave token as-is */ }
      }
      // user === null means signed out — handled by explicit logout(), not here
    });

    console.log('[auth.js] Firebase SDK v10 initialised');
  } catch (err) {
    console.warn('[auth.js] Firebase SDK unavailable — falling back to direct MySQL auth:', err.message);
  }
})();

/* ─── HELPERS ────────────────────────────────────────────── */

function _storeSession(token, user) {
  // V10 SECURITY: Access token now lives in sessionStorage (tab-scoped, cleared on tab close).
  // This eliminates the XSS localStorage persistence risk. Refresh token stays in HTTP-Only cookie.
  sessionStorage.removeItem('airisdrop_admin_audit_token');
  sessionStorage.removeItem('airisdrop_admin_audit_role');
  sessionStorage.setItem('airisdrop_token', token);
  sessionStorage.setItem('airisdrop_user', JSON.stringify(user));
  // Clear per-user biometric flags on session switch so next status check hydrates cleanly for this user
  const prevBioUser = sessionStorage.getItem('airisdrop_biometric_user') || '';
  const nextBioUser = String(user?.uid || user?.id || user?.email || '');
  if (!prevBioUser || prevBioUser !== nextBioUser) {
    sessionStorage.removeItem('airisdrop_biometric_registered');
    sessionStorage.removeItem('airisdrop_biometric_id');
    sessionStorage.removeItem('airisdrop_biometric_handedness');
    if (nextBioUser) sessionStorage.setItem('airisdrop_biometric_user', nextBioUser);
  }
  // Clear any legacy localStorage token on login to avoid stale reads
  localStorage.removeItem('airisdrop_token');
  localStorage.removeItem('airisdrop_user');
}

function _clearSession() {
  // V10: Clear both sessionStorage (new) and localStorage (legacy) on logout
  sessionStorage.removeItem('airisdrop_token');
  sessionStorage.removeItem('airisdrop_user');
  sessionStorage.removeItem('airisdrop_admin_audit_token');
  sessionStorage.removeItem('airisdrop_admin_audit_role');
  // ARCH-FIX #3: also clear 'airisdrop_jwt' — legacy key written by older app.js
  // getAuthToken() read this key as a fallback. Clearing it prevents stale reads
  // after logout when the user's browser has a cached old-format session.
  sessionStorage.removeItem('airisdrop_jwt');
  localStorage.removeItem('airisdrop_token');
  localStorage.removeItem('airisdrop_user');
  localStorage.removeItem('airisdrop_jwt'); // legacy key — belt-and-suspenders clear
  // Clear biometric registration flag so next login re-checks fresh from backend
  sessionStorage.removeItem('airisdrop_biometric_registered');
  sessionStorage.removeItem('airisdrop_biometric_user');
  sessionStorage.removeItem('airisdrop_biometric_handedness');
  sessionStorage.removeItem('airisdrop_biometric_id');
}

function _mapFirebaseError(code) {
  const map = {
    'auth/email-already-in-use': 'This email is already registered.',
    'auth/invalid-email': 'Invalid email address.',
    'auth/weak-password': 'Password must be at least 6 characters.',
    'auth/user-not-found': 'No account found with this email.',
    'auth/wrong-password': 'Incorrect password.',
    'auth/invalid-credential': 'Incorrect email or password.',
    'auth/too-many-requests': 'Too many attempts. Please wait and try again.',
    'auth/network-request-failed': 'Network error. Check your connection.',
    'auth/user-disabled': 'This account has been disabled.',
    // FIX: 'operation-not-allowed' fires when Firebase Email/Password provider is
    // disabled in Firebase Console → Authentication → Sign-in Methods.
    // Without this mapping, the error code falls through to the generic fallback and
    // the browser surfaces the raw Firebase error text as a red alert.
    'auth/operation-not-allowed': 'Email/password sign-in is not configured. Please contact support.',
    'auth/admin-restricted-operation': 'Sign-in is temporarily restricted. Please try again later.',
    'auth/popup-blocked': 'Sign-in popup was blocked. Allow popups for this site.',
    'auth/popup-closed-by-user': 'Sign-in popup was closed before completing.',
    'auth/requires-recent-login': 'Please log out and log in again to continue.',
    'auth/account-exists-with-different-credential': 'An account already exists with the same email address.',
    'auth/credential-already-in-use': 'This credential is already linked to another account.',
    'auth/email-change-needs-verification': 'Please verify your new email address.',
    'auth/session-cookie-expired': 'Your session has expired. Please log in again.',
    'auth/uid-already-exists': 'An account with this ID already exists.',
  };
  return map[code] || 'Authentication error. Please try again.';
}

/** POST to Express with Firebase Bearer token for MySQL sync */
async function _syncWithBackend(path, firebaseToken, payload) {
  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${firebaseToken}`,
  };
  // Include MCP key only if configured (never hardcode it in source)
  if (typeof window._MCP_KEY !== 'undefined' && window._MCP_KEY) {
    headers['X-MCP-API-Key'] = window._MCP_KEY;
  }
  // ARCH-FIX #1: Add AbortSignal.timeout so a Render.com cold start (up to 50s)
  // does not block the login/signup function indefinitely. 8s is generous for a
  // warm backend; on a cold start the request aborts and the catch block in
  // login()/signup() falls through — Firebase token is already stored, so the
  // user reaches dashboard via Client-Auth Mode without waiting 50 seconds.
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45000),
  });
  const data = await res.json().catch(() => ({}));

  // ── PART 3 FIX: Return 409 responses without throwing ────────────────────
  // This allows frontend to handle session overlap with Force Logout option
  if (res.status === 409) {
    return {
      ...data,
      _status: 409,  // Mark for caller to detect
    };
  }

  if (!res.ok) {
    throw new Error(data.error || data.message || `Backend error (${res.status})`);
  }
  return data;
}

/* ─── SIGNUP ─────────────────────────────────────────────── */

/**
 * signup(username, email, password)
 *   Returns resolved promise on success; throws on failure.
 *   Redirects to /sender.html on success.
 */
async function signup(username, email, password) {
  if (!username || !email || !password) {
    throw new Error('All fields are required.');
  }

  /* ── Path A: Firebase + MySQL sync ── */
  if (_fbCreate) {
    let fbUser;
    try {
      const cred = await _fbCreate(email, password);
      fbUser = cred.user;
    } catch (fbErr) {
      throw new Error(_mapFirebaseError(fbErr.code));
    }

    let idToken;
    try {
      idToken = await fbUser.getIdToken();
    } catch (_) {
      idToken = null;
    }

    // Optimistic: store Firebase token immediately — ISSUE-2 FIX: always include username
    if (idToken) {
      _storeSession(idToken, {
        uid: fbUser.uid,
        email: fbUser.email,
        username: username,  // persist the submitted username immediately
      });
    }

    // Sync to MySQL (non-blocking — don't fail auth if backend is down)
    if (idToken) {
      try {
        const backendData = await _syncWithBackend('/api/auth/signup', idToken, {
          username,
          email,
          password,
          firebase_uid: fbUser.uid,
        });
        // If backend returned its own JWT, prefer that — ISSUE-2 FIX: merge username
        if (backendData.token) {
          const backendUser = backendData.user || {
            id: backendData.userId,
            uid: fbUser.uid,
            email: fbUser.email,
            username: username,
          };
          // Always ensure username is set from the form input
          if (!backendUser.username) backendUser.username = username;
          _storeSession(backendData.token, backendUser);
        }
      } catch (backendErr) {
        // Backend down or conflict — user is still Firebase-authed, continue
        console.warn('[auth.js] Backend sync failed (signup):', backendErr.message);
      }
    }

    window.location.replace('dashboard.html');
    return;
  }

  /* ── Path B: Firebase unavailable — direct MySQL fallback ── */
  const res = await fetch(`${API_BASE}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, email, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || data.message || 'Signup failed');

  if (data.token) {
    _storeSession(data.token, data.user || { id: data.userId, username, email });
    window.location.replace('dashboard.html');
    return;
  }

  // Fallback only if backend did not return a token directly
  return login(email, password, { directBackendOnly: true });
}

/* ─── LOGIN ──────────────────────────────────────────────── */

/**
 * login(email, password)
 *   Returns resolved promise on success; throws on failure.
 *   Redirects to /sender.html on success.
 */
async function login(email, password, opts = {}) {
  if (!email || !password) {
    throw new Error('Email and password are required.');
  }

  /* ── Path A: Firebase + MySQL sync ── */
  if (_fbSignIn && !opts.directBackendOnly) {
    let fbUser;
    try {
      const cred = await _fbSignIn(email, password);
      fbUser = cred.user;
    } catch (fbErr) {
      if (
        fbErr?.code === 'auth/invalid-credential' ||
        fbErr?.code === 'auth/wrong-password' ||
        fbErr?.code === 'auth/user-not-found'
      ) {
        try {
          const fallbackRes = await fetch(`${API_BASE}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password }),
            signal: AbortSignal.timeout(45000),
          });
          const fallbackData = await fallbackRes.json().catch(() => ({}));
          if (fallbackRes.ok && fallbackData.accountType === 'admin_audit' && fallbackData.adminToken) {
            _clearSession();
            sessionStorage.setItem('airisdrop_admin_audit_token', fallbackData.adminToken);
            sessionStorage.setItem('airisdrop_admin_audit_role', fallbackData.role || 'admin_auditor');
            window.location.replace(fallbackData.redirectTo || 'admin.html');
            return;
          }
          if (fallbackRes.ok && fallbackData.token) {
            _storeSession(fallbackData.token, fallbackData.user || { email });
            window.location.replace('dashboard.html');
            return;
          }
          if (fallbackRes.status === 429) {
            throw new Error(fallbackData.error || 'Too many login attempts. Please wait a moment and try again.');
          }
          if (fallbackRes.status === 409 && fallbackData.error === 'ACTIVE_SESSION_EXISTS') {
            throw new Error(fallbackData.message || 'Account already active on another device.');
          }
          if (fallbackData.error && !String(fallbackData.error).toLowerCase().includes('invalid email or password')) {
            throw new Error(fallbackData.error);
          }
        } catch (fallbackErr) {
          if (fallbackErr && (fallbackErr.name === 'AbortError' || fallbackErr.name === 'TimeoutError' || (fallbackErr.message && fallbackErr.message.includes('Failed to fetch')))) {
            throw new Error('Backend server is waking up or unreachable. Please wait a moment and try again.');
          }
          if (fallbackErr && fallbackErr.message) {
            throw fallbackErr;
          }
        }
      }
      throw new Error(_mapFirebaseError(fbErr.code));
    }

    let idToken;
    try {
      idToken = await fbUser.getIdToken();
    } catch (_) {
      idToken = null;
    }

    // Optimistic store
    if (idToken) {
      _storeSession(idToken, {
        uid: fbUser.uid,
        email: fbUser.email,
      });
    }

    // Sync session with MySQL backend
    if (idToken) {
      try {
        const backendData = await _syncWithBackend('/api/auth/login', idToken, {
          email,
          password,
          firebase_uid: fbUser.uid,
        });

        // ── PART 3 FIX: Handle 409 ACTIVE_SESSION_EXISTS response ───────────────
        if (backendData._status === 409 && backendData.error === 'ACTIVE_SESSION_EXISTS') {
          // User is already logged in on another device
          const forceLogoutMsg = backendData.message || 'You are already logged in on another device.';
          const proceed = confirm(
            `${forceLogoutMsg}\n\nDo you want to logout from the other device and login here instead?\n\n` +
            `(Clicking OK will force logout the previous session.)`
          );

          if (proceed) {
            // Retry with forceTakeover=true
            const retryBackendData = await _syncWithBackend('/api/auth/login', idToken, {
              email,
              firebase_uid: fbUser.uid,
              forceTakeover: true,  // Force logout the old session
            });

            if (retryBackendData.token) {
              _storeSession(retryBackendData.token, retryBackendData.user || {
                uid: fbUser.uid,
                email: fbUser.email,
              });
            }

            window.location.replace('dashboard.html');
            return;
          } else {
            // User cancelled — clear optimistic session and throw outside backendErr catch
            _clearSession();
            const cancelErr = new Error('Login cancelled: Cannot login while already logged in on another device. Force logout to continue.');
            cancelErr._abortLogin = true;
            throw cancelErr;
          }
        }

        if (backendData.token) {
          // ISSUE-2 FIX: always store the backend-provided username in session
          const loginUser = backendData.user || {
            uid: fbUser.uid,
            email: fbUser.email,
          };
          _storeSession(backendData.token, loginUser);
        }
      } catch (backendErr) {
        if (backendErr && backendErr._abortLogin) throw backendErr;
        console.warn('[auth.js] Backend sync failed (login):', backendErr.message);
        // Still authenticated via Firebase — proceed
      }
    }

    window.location.replace('dashboard.html');
    return;
  }

  /* ── Path B: Direct MySQL fallback ── */
  const res = await fetch(`${API_BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(45000),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 409 && data.error === 'ACTIVE_SESSION_EXISTS') {
    throw new Error(data.message || 'Account already active on another device.');
  }
  if (!res.ok) throw new Error(data.error || data.message || 'Login failed');
  if (data.accountType === 'admin_audit' && data.adminToken) {
    _clearSession();
    sessionStorage.setItem('airisdrop_admin_audit_token', data.adminToken);
    sessionStorage.setItem('airisdrop_admin_audit_role', data.role || 'admin_auditor');
    window.location.replace(data.redirectTo || 'admin.html');
    return;
  }
  if (data.token) {
    _storeSession(data.token, data.user || { email });
  }
  window.location.replace('dashboard.html');
}

/* ─── LOGOUT ─────────────────────────────────────────────── */

async function logout() {
  _clearSession();
  if (_fbSignOut) {
    try { await _fbSignOut(); } catch (_) { /* silent */ }
  }
  window.location.replace('landingpage.html');
}

/* ─── AUTH HEADER HELPER ─────────────────────────────────── */

// V10 SECURITY: Silent token refresh for new tabs.
// When a new tab opens, sessionStorage is empty (tab-isolated). This function
// calls GET /api/auth/refresh using the HTTP-Only refresh token cookie,
// which is automatically sent by the browser. On success it repopulates
// sessionStorage with a fresh access token so the new tab can continue.
async function _silentTokenRefresh() {
  if (sessionStorage.getItem('airisdrop_token')) return; // Already have one
  if (localStorage.getItem('airisdrop_token')) return;   // Legacy tab — keep as-is until next login
  try {
    const res = await fetch(API_BASE + '/api/auth/refresh', {
      method: 'POST',
      credentials: 'include', // Send HTTP-Only refresh token cookie
      headers: { 'Content-Type': 'application/json' },
    });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data.token) {
        sessionStorage.setItem('airisdrop_token', data.token);
        if (data.user) sessionStorage.setItem('airisdrop_user', JSON.stringify(data.user));
        console.log('[auth.js] Silent token refresh: new tab access token obtained');
      }
    }
    // 401 = no valid refresh cookie — user must log in
  } catch (_) { /* silent — network error, let route guard redirect */ }
}

// Run silent refresh immediately on every page load.
// The route guard will redirect to login if this fails and no token exists.
_silentTokenRefresh();

function getAuthHeader() {
  // V10: Try sessionStorage first (new primary), then localStorage (legacy tabs)
  const token = sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token') || null;
  return token ? { 'Authorization': `Bearer ${token}` } : {};
}

/** getToken() — current access token (sessionStorage > localStorage fallback). */
function getToken() {
  return sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token') || null;
}


/* ─── ROUTE GUARDS ───────────────────────────────────────── */

/**
 * INFINITE LOOP FIX — Three bugs eliminated:
 *
 * BUG-A: app.js checkProtectedRoute used window.location.href (pushes history entry),
 *        while auth.js used window.location.replace — competing redirects on same load.
 *        Fix: auth.js is the SINGLE authority for all navigation guards.
 *             app.js checkProtectedRoute() is now a no-op (see app.js).
 *
 * BUG-B: Race condition — auth.js IIFE route guard ran synchronously, then app.js
 *        DOMContentLoaded guard ran 20-80ms later causing a second competing redirect
 *        on the same page load, particularly login ↔ signup.
 *        Fix: __AIRISDROP_NAV_GUARD sessionStorage flag — first guard to run wins,
 *             all subsequent guard calls on the same page load are skipped.
 *
 * BUG-C: Firebase onAuthStateChanged fired 300-500ms AFTER page load, refreshed an
 *        expired JWT back into localStorage, then auth.js AUTH_ONLY guard re-evaluated
 *        with isAuthed=true and redirected away from login/signup even when the user
 *        deliberately navigated there.
 *        Fix: onAuthStateChanged ONLY refreshes the stored token — it never triggers
 *             route guard evaluation. The guard runs ONCE at page load from the
 *             synchronous localStorage state only. Firebase token silently updates in
 *             the background without causing any navigation.
 */

/**
 * AUTH STATE MACHINE — waitForAuthHydration()
 * Waits up to 1500ms for Firebase onAuthStateChanged to emit its first event,
 * hydrating the auth state from IndexedDB before any route decision is made.
 * Resolves immediately if sessionStorage/localStorage token already exists.
 * This eliminates the race condition where the synchronous route guard fires
 * at t=0ms before Firebase restores its session at t=300-500ms.
 */
let _authHydrated = false;
let _authHydrationResolvers = [];

function _markHydrated() {
  _authHydrated = true;
  _authHydrationResolvers.forEach(function (resolve) { resolve(); });
  _authHydrationResolvers = [];
}

async function waitForAuthHydration(timeoutMs) {
  timeoutMs = timeoutMs || 1500;
  // Already hydrated — or we have a local token (no need to wait for Firebase)
  var localTok = sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token');
  if (_authHydrated || localTok) return;
  return new Promise(function (resolve) {
    var timer = setTimeout(function () {
      _markHydrated(); // Safety valve: 1500ms max wait
      resolve();
    }, timeoutMs);
    _authHydrationResolvers.push(function () {
      clearTimeout(timer);
      resolve();
    });
  });
}

// Mark hydrated when Firebase onAuthStateChanged fires (connected to _initFirebase below)
window.__markAuthHydrated = _markHydrated;
window.waitForAuthHydration = waitForAuthHydration;

(function _routeGuard() {
  // BUG-B FIX: Idempotency flag — only one redirect per page load.
  // If this flag is already set, a previous script on this page already
  // decided on navigation. Do not redirect again.
  const GUARD_KEY = '__AIRISDROP_NAV_GUARD';
  if (sessionStorage.getItem(GUARD_KEY) === window.location.pathname) return;
  sessionStorage.setItem(GUARD_KEY, window.location.pathname);

  // L5 FIX: Redirect loop circuit breaker — max 2 redirects in 3 seconds
  const LOOP_KEY = 'airisdrop_nav_hops';
  const LOOP_TS_KEY = 'airisdrop_nav_ts';
  const _loopNow = Date.now();
  const _lastTs = parseInt(sessionStorage.getItem(LOOP_TS_KEY) || '0', 10);
  const _hops = parseInt(sessionStorage.getItem(LOOP_KEY) || '0', 10);
  // BUG-LOOP FIX: raised window to 8s (was 5s) and threshold to 4 hops (was 2)
  // to avoid false-positive circuit-breaker trips on slow devices / cold starts.
  if (_loopNow - _lastTs < 8000) {
    if (_hops >= 4) {
      console.error('[L5] Redirect loop detected (' + _hops + ' hops in ' + (_loopNow - _lastTs) + 'ms) — attempting silent refresh before halting');
      sessionStorage.removeItem(LOOP_KEY);
      sessionStorage.removeItem(LOOP_TS_KEY);

      // BUG-LOOP FIX: attempt one silent token refresh before showing the banner.
      // If the refresh succeeds the user stays on the page — no banner shown.
      // Only if it fails do we render the recovery banner.
      (async () => {
        try {
          const r = await fetch(API_BASE + '/api/auth/refresh', {
            method: 'POST', credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(4000),
          });
          if (r.ok) {
            const d = await r.json().catch(() => ({}));
            if (d.token) {
              sessionStorage.setItem('airisdrop_token', d.token);
              localStorage.removeItem('airisdrop_token');
              console.log('[L5] Silent refresh succeeded — loop counter reset, reload');
              window.location.reload();
              return;
            }
          }
        } catch (_) { /* network error — fall through to banner */ }

        // Show recovery banner only after refresh attempt failed
        document.addEventListener('DOMContentLoaded', function () {
          if (document.getElementById('auth-loop-recovery-banner')) return; // already shown
          const banner = document.createElement('div');
          banner.id = 'auth-loop-recovery-banner';
          banner.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99999;padding:12px 24px;background:rgba(255,180,171,0.95);color:#1a1a1a;font-family:Inter,sans-serif;font-size:14px;text-align:center;backdrop-filter:blur(8px)';
          banner.innerHTML = 'Session sync issue detected. <a href="login.html" style="font-weight:bold;text-decoration:underline">Click here to log in again</a> or <a href="landingpage.html" style="font-weight:bold;text-decoration:underline">return to home</a>.';
          document.body.prepend(banner);
        });
      })();
      return; // HALT — no more auto-redirect
    }
    sessionStorage.setItem(LOOP_KEY, String(_hops + 1));
  } else {
    sessionStorage.setItem(LOOP_KEY, '1');
    sessionStorage.setItem(LOOP_TS_KEY, String(_loopNow));
  }

  const page = window.location.pathname
    .split('/').pop()
    .replace('.html', '')
    .toLowerCase() || 'index';

  const PROTECTED = new Set([
    'sender', 'receiver', 'home',
    'hand-registration', 'profile',
    'dashboard',   // ARCH-FIX #2: dashboard was missing from auth.js PROTECTED set.
    // app.v8.js PROTECTED_PAGES already included it, but auth.js's
    // synchronous guard ran first and did nothing on /dashboard.
    // Adding it here means an unauthenticated direct-URL visit to
    // /dashboard.html is caught synchronously before app.v8.js loads.
  ]);

  // AUTH_ONLY: pages that authenticated users should NOT be on.
  // Navigating between login and signup is explicitly allowed —
  // only redirect away if the user is authenticated AND the destination
  // is NOT one of the auth pages. BUG-C FIX: we do NOT consult Firebase
  // state here — only the synchronous localStorage snapshot at load time.
  const AUTH_ONLY = new Set(['login', 'signup']);

  // V10: Try sessionStorage first (new primary), then localStorage (legacy tabs)
  const token = sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token') || null;

  let isAuthed = false;
  if (token) {
    try {
      const parts = token.split('.');
      const payload = parts.length === 3
        ? JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')))
        : null;
      const nowSec = Math.floor(Date.now() / 1000);

      if (payload && payload.exp && payload.exp < nowSec) {
        // Expired — clear from BOTH sessionStorage and localStorage (BUG-LOOP FIX:
        // old code only cleared localStorage, leaving stale token in sessionStorage
        // which got re-read on the next guard invocation causing spurious hop counts).
        sessionStorage.removeItem('airisdrop_token');
        localStorage.removeItem('airisdrop_token');
        isAuthed = false;
      } else {
        isAuthed = true;
      }
    } catch (_) {
      localStorage.removeItem('airisdrop_token');
      isAuthed = false;
    }
  }

  // Protected page + not authenticated → send to login (once, via replace)
  if (PROTECTED.has(page) && !isAuthed) {
    sessionStorage.setItem('airisdrop_redirect_after_login', window.location.href);
    window.location.replace('login.html');
    return;
  }

  // Auth-only page + authenticated → send to post-login destination (once, via replace)
  // Allow explicit navigation to login (?switch=1 or from signup) without bouncing to dashboard.
  // ISSUE-2 FIX: also allow navigation from signup to login when the user is authenticated
  // but deliberately clicked the "Login" link (not a redirect loop).
  const isExplicitLoginSwitch =
    page === 'login' &&
    (window.location.search.includes('switch=1') || /\/signup(\.html)?$/i.test(document.referrer || ''));

  // Also allow authenticated users to stay on signup if they explicitly navigated there
  // (e.g. a logged-in user sharing a device with someone who wants to register).
  // ISSUE-2 FIX: when already on signup, do NOT redirect to dashboard.
  // Only redirect if the user ended up on signup due to a programmatic push (no referrer).
  const isExplicitSignup =
    page === 'signup' &&
    (window.location.search.includes('signup=1') ||
      /\/(login|landingpage|index)(\.html)?$/i.test(document.referrer || '') ||
      document.referrer === '' ||
      document.referrer === window.location.origin + '/');

  if (AUTH_ONLY.has(page) && isAuthed && !isExplicitLoginSwitch && !isExplicitSignup) {
    const dest = sessionStorage.getItem('airisdrop_redirect_after_login') || 'dashboard.html';
    sessionStorage.removeItem('airisdrop_redirect_after_login');
    window.location.replace(dest);
    return;
  }

  // Clear the guard flag after deciding NOT to redirect, so a manual
  // navigation to a different URL on the same tab works correctly.
  // We clear it on popstate/pagehide so back-button re-entry still works.
  window.addEventListener('pagehide', () => {
    sessionStorage.removeItem(GUARD_KEY);
  }, { once: true });
})();

/* ─── EXPOSE GLOBALS ─────────────────────────────────────── */

window.signup = signup;
window.login = login;
window.logout = logout;
window.getAuthHeader = getAuthHeader;

console.log('[auth.js] loaded — API_BASE:', API_BASE);
