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
  apiKey:            'AIzaSyDEmmWYYVZI7pv9RiOXA9ZXWguOEb1SA4s',
  authDomain:        'airdrop-e819e.firebaseapp.com',
  projectId:         'airdrop-e819e',
  storageBucket:     'airdrop-e819e.firebasestorage.app',
  messagingSenderId: '253583993856',
  appId:             '1:253583993856:web:0a8766abd30e91bd817ce5',
};

// Express backend base URL — read from env at build time or fall back to same-origin
const API_BASE = (function () {
  // window.__AIRISDROP_API_BASE can be injected by the server at runtime (server-side rendering)
  if (typeof window !== 'undefined' && window.__AIRISDROP_API_BASE) {
    return window.__AIRISDROP_API_BASE;
  }
  const origin = window.location.origin;
  // On Firebase Hosting, point to the backend tunnel/cloud URL via env
  // The backend URL is set in public/js/config.js which is generated at deploy time
  if (typeof window._API_BASE !== 'undefined') return window._API_BASE;
  if (origin.includes('web.app') || origin.includes('firebaseapp.com')) {
    // Production: use the same origin (Firebase Hosting proxies /api/* to backend)
    // If you have a separate backend URL, set window._API_BASE in your HTML or config.js
    return origin;
  }
  return origin; // localhost dev — Express serves on same origin
})();

/* ─── FIREBASE INIT (lazy, non-blocking) ─────────────────── */

let _firebaseAuth = null;   // firebase/auth Auth instance
let _fbSignIn     = null;   // signInWithEmailAndPassword fn
let _fbCreate     = null;   // createUserWithEmailAndPassword fn
let _fbSignOut    = null;   // signOut fn

(async function _initFirebase () {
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
    _fbSignIn     = (email, pw) => signInWithEmailAndPassword(_firebaseAuth, email, pw);
    _fbCreate     = (email, pw) => createUserWithEmailAndPassword(_firebaseAuth, email, pw);
    _fbSignOut    = () => signOut(_firebaseAuth);

    // Expose for other modules
    window.firebaseAuth = _firebaseAuth;

    // Listen for auth state — auto-update stored token on refresh
    onAuthStateChanged(_firebaseAuth, async (user) => {
      if (user) {
        try {
          const freshToken = await user.getIdToken(/* forceRefresh */ false);
          localStorage.setItem('airisdrop_token', freshToken);
        } catch (_) { /* silent */ }
      }
    });

    console.log('[auth.js] Firebase SDK v10 initialised');
  } catch (err) {
    console.warn('[auth.js] Firebase SDK unavailable — falling back to direct MySQL auth:', err.message);
  }
})();

/* ─── HELPERS ────────────────────────────────────────────── */

function _storeSession (token, user) {
  localStorage.setItem('airisdrop_token',  token);
  localStorage.setItem('airisdrop_user',   JSON.stringify(user));
}

function _clearSession () {
  localStorage.removeItem('airisdrop_token');
  localStorage.removeItem('airisdrop_user');
  sessionStorage.removeItem('airisdrop_jwt');
  sessionStorage.removeItem('airisdrop_user');
}

function _mapFirebaseError (code) {
  const map = {
    'auth/email-already-in-use':    'This email is already registered.',
    'auth/invalid-email':           'Invalid email address.',
    'auth/weak-password':           'Password must be at least 6 characters.',
    'auth/user-not-found':          'No account found with this email.',
    'auth/wrong-password':          'Incorrect password.',
    'auth/invalid-credential':      'Incorrect email or password.',
    'auth/too-many-requests':       'Too many attempts. Please wait and try again.',
    'auth/network-request-failed':  'Network error. Check your connection.',
    'auth/user-disabled':           'This account has been disabled.',
  };
  return map[code] || 'Authentication error. Please try again.';
}

/** POST to Express with Firebase Bearer token for MySQL sync */
async function _syncWithBackend (path, firebaseToken, payload) {
  const headers = {
    'Content-Type':  'application/json',
    'Authorization': `Bearer ${firebaseToken}`,
  };
  // Include MCP key only if configured (never hardcode it in source)
  if (typeof window._MCP_KEY !== 'undefined' && window._MCP_KEY) {
    headers['X-MCP-API-Key'] = window._MCP_KEY;
  }
  const res = await fetch(`${API_BASE}${path}`, {
    method:  'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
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
async function signup (username, email, password) {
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

    // Optimistic: store Firebase token immediately
    if (idToken) {
      _storeSession(idToken, {
        uid:      fbUser.uid,
        email:    fbUser.email,
        username: username,
      });
    }

    // Sync to MySQL (non-blocking — don't fail auth if backend is down)
    if (idToken) {
      try {
        const backendData = await _syncWithBackend('/api/auth/signup', idToken, {
          username,
          email,
          firebase_uid: fbUser.uid,
        });
        // If backend returned its own JWT, prefer that
        if (backendData.token) {
          _storeSession(backendData.token, backendData.user || {
            id:       backendData.userId,
            uid:      fbUser.uid,
            email:    fbUser.email,
            username: username,
          });
        }
      } catch (backendErr) {
        // Backend down or conflict — user is still Firebase-authed, continue
        console.warn('[auth.js] Backend sync failed (signup):', backendErr.message);
      }
    }

    window.location.href = 'sender.html';
    return;
  }

  /* ── Path B: Firebase unavailable — direct MySQL fallback ── */
  const res = await fetch(`${API_BASE}/api/auth/signup`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify({ username, email, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || data.message || 'Signup failed');

  // Login immediately after to get token
  return login(email, password);
}

/* ─── LOGIN ──────────────────────────────────────────────── */

/**
 * login(email, password)
 *   Returns resolved promise on success; throws on failure.
 *   Redirects to /sender.html on success.
 */
async function login (email, password) {
  if (!email || !password) {
    throw new Error('Email and password are required.');
  }

  /* ── Path A: Firebase + MySQL sync ── */
  if (_fbSignIn) {
    let fbUser;
    try {
      const cred = await _fbSignIn(email, password);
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

    // Optimistic store
    if (idToken) {
      _storeSession(idToken, {
        uid:   fbUser.uid,
        email: fbUser.email,
      });
    }

    // Sync session with MySQL backend
    if (idToken) {
      try {
        const backendData = await _syncWithBackend('/api/auth/login', idToken, {
          email,
          firebase_uid: fbUser.uid,
        });
        if (backendData.token) {
          _storeSession(backendData.token, backendData.user || {
            uid:   fbUser.uid,
            email: fbUser.email,
          });
        }
      } catch (backendErr) {
        console.warn('[auth.js] Backend sync failed (login):', backendErr.message);
        // Still authenticated via Firebase — proceed
      }
    }

    window.location.href = 'sender.html';
    return;
  }

  /* ── Path B: Direct MySQL fallback ── */
  const res = await fetch(`${API_BASE}/api/auth/login`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify({ email, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || data.message || 'Login failed');
  if (data.token) {
    _storeSession(data.token, data.user || { email });
  }
  window.location.href = 'sender.html';
}

/* ─── LOGOUT ─────────────────────────────────────────────── */

async function logout () {
  _clearSession();
  if (_fbSignOut) {
    try { await _fbSignOut(); } catch (_) { /* silent */ }
  }
  window.location.href = 'landingpage.html';
}

/* ─── AUTH HEADER HELPER ─────────────────────────────────── */

function getAuthHeader () {
  const token = localStorage.getItem('airisdrop_token');
  return token ? { 'Authorization': `Bearer ${token}` } : {};
}

/* ─── ROUTE GUARDS ───────────────────────────────────────── */

(function _routeGuard () {
  const page = window.location.pathname
    .split('/').pop()
    .replace('.html', '')
    .toLowerCase() || 'index';

  const PROTECTED = new Set([
    'sender', 'receiver', 'home',
    'hand-registration', 'profile',
  ]);

  const AUTH_ONLY = new Set(['login', 'signup']);

  const token = localStorage.getItem('airisdrop_token');

  // BUG-020 FIX: Check JWT expiry client-side — not just token presence.
  // Old code: `const isAuthed = !!token` — a truthy non-empty string is treated as
  // authenticated even after the 15-minute JWT has expired.
  // Fix: decode the payload (no verification — just UX guard) and check exp.
  // The server still verifies on every API call, so this is defense-in-depth only.
  let isAuthed = false;
  if (token) {
    try {
      const parts   = token.split('.');
      const payload = parts.length === 3
        ? JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')))
        : null;
      const nowSec  = Math.floor(Date.now() / 1000);

      if (payload && payload.exp && payload.exp < nowSec) {
        // Token is expired — clear it so the user gets a clean redirect to login
        localStorage.removeItem('airisdrop_token');
        isAuthed = false;
      } else {
        isAuthed = true;
      }
    } catch (_) {
      // Malformed token — treat as unauthenticated
      localStorage.removeItem('airisdrop_token');
      isAuthed = false;
    }
  }

  if (PROTECTED.has(page) && !isAuthed) {
    sessionStorage.setItem('airisdrop_redirect_after_login', window.location.href);
    window.location.replace('login.html');
    return;
  }

  if (AUTH_ONLY.has(page) && isAuthed) {
    const dest = sessionStorage.getItem('airisdrop_redirect_after_login') || 'sender.html';
    sessionStorage.removeItem('airisdrop_redirect_after_login');
    window.location.replace(dest);
    return;
  }
})();

/* ─── EXPOSE GLOBALS ─────────────────────────────────────── */

window.signup        = signup;
window.login         = login;
window.logout        = logout;
window.getAuthHeader = getAuthHeader;

console.log('[auth.js] loaded — API_BASE:', API_BASE);
