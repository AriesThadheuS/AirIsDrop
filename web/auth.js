/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Authentication & Session Management
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Manages:
 *   • Firebase Authentication (signup, login, logout)
 *   • Backend JWT session exchange
 *   • Session persistence (sessionStorage + memory)
 *   • Route guarding (auth required vs. public)
 *   • Logout + cleanup (camera/mic tracks, storage)
 *
 * Usage:
 *   const result = await auth.signUp({ email, password, username });
 *   const result = await auth.login({ email, password });
 *   const user = auth.getCurrentUser();
 *   auth.logout();
 *
 * ─────────────────────────────────────────────────────────────────────────────
 */

window.auth = (function () {
    'use strict';

    let _currentUser = null;
    let _currentJWT = null;

    /**
     * Initialize Firebase (called once on page load).
     */
    async function initializeFirebase() {
        // Wait for Firebase SDK to load (injected in index.html)
        let attempts = 0;
        while (!window.firebase && attempts < 50) {
            await new Promise(r => setTimeout(r, 100));
            attempts++;
        }

        if (!window.firebase) {
            console.error('[Auth] Firebase SDK not loaded');
            return false;
        }

        // Restore session from sessionStorage
        const savedUser = sessionStorage.getItem('airisdrop_user');
        const savedJWT = sessionStorage.getItem('airisdrop_jwt');

        if (savedUser && savedJWT) {
            try {
                _currentUser = JSON.parse(savedUser);
                _currentJWT = savedJWT;
                console.log('[Auth] ✅ Session restored from storage');
                return true;
            } catch (e) {
                console.warn('[Auth] Failed to restore session:', e.message);
                sessionStorage.removeItem('airisdrop_user');
                sessionStorage.removeItem('airisdrop_jwt');
            }
        }

        console.log('[Auth] ✅ Firebase initialized');
        return true;
    }

    /**
     * Sign up with email and password.
     * @param {object} params - { email, password, username }
     * @returns {Promise<{ok, user, error}>}
     */
    async function signUp(params) {
        const { email, password, username } = params;

        if (!email || !password || !username) {
            return { ok: false, error: 'Email, password, and username required' };
        }

        if (password.length < 8) {
            return { ok: false, error: 'Password must be at least 8 characters' };
        }

        if (username.length < 3 || username.length > 50) {
            return { ok: false, error: 'Username must be 3-50 characters' };
        }

        try {
            // Create Firebase user
            const userCredential = await window.firebase.auth().createUserWithEmailAndPassword(email, password);
            const idToken = await userCredential.user.getIdToken();

            // Sync with backend
            const syncRes = await window.api.post('/api/auth/sync', {
                email,
                uid: userCredential.user.uid,
                displayName: username,
            });

            if (!syncRes.ok) {
                // Cleanup: delete Firebase user since backend sync failed
                try {
                    await userCredential.user.delete();
                } catch (e) {
                    console.warn('[Auth] Failed to cleanup Firebase user:', e.message);
                }
                return { ok: false, error: syncRes.error };
            }

            // Success: store session
            _currentUser = {
                uid: userCredential.user.uid,
                email,
                username,
            };
            _currentJWT = idToken;

            sessionStorage.setItem('airisdrop_user', JSON.stringify(_currentUser));
            sessionStorage.setItem('airisdrop_jwt', idToken);

            return { ok: true, user: _currentUser };

        } catch (err) {
            let message = err.message;
            if (err.code === 'auth/email-already-in-use') {
                message = 'Email already in use';
            } else if (err.code === 'auth/weak-password') {
                message = 'Password is too weak';
            } else if (err.code === 'auth/invalid-email') {
                message = 'Invalid email address';
            }
            return { ok: false, error: message };
        }
    }

    /**
     * Log in with email and password.
     * @param {object} params - { email, password }
     * @returns {Promise<{ok, user, error}>}
     */
    async function login(params) {
        const { email, password } = params;

        if (!email || !password) {
            return { ok: false, error: 'Email and password required' };
        }

        try {
            const userCredential = await window.firebase.auth().signInWithEmailAndPassword(email, password);
            const idToken = await userCredential.user.getIdToken();

            // Sync with backend (get JWT)
            const syncRes = await window.api.post('/api/auth/sync', {
                email,
                uid: userCredential.user.uid,
            });

            if (!syncRes.ok) {
                return { ok: false, error: syncRes.error };
            }

            // Success: store session
            _currentUser = {
                uid: userCredential.user.uid,
                email,
                username: syncRes.data?.username || email.split('@')[0],
            };
            _currentJWT = idToken;

            sessionStorage.setItem('airisdrop_user', JSON.stringify(_currentUser));
            sessionStorage.setItem('airisdrop_jwt', idToken);

            return { ok: true, user: _currentUser };

        } catch (err) {
            let message = err.message;
            if (err.code === 'auth/user-not-found') {
                message = 'Email not found';
            } else if (err.code === 'auth/wrong-password') {
                message = 'Incorrect password';
            } else if (err.code === 'auth/invalid-email') {
                message = 'Invalid email address';
            }
            return { ok: false, error: message };
        }
    }

    /**
     * Log out: clear session, stop camera/mic, sign out from Firebase.
     */
    async function logout() {
        try {
            // Stop camera/mic if active
            if (window.stopInvisibleSpatialCamera) {
                window.stopInvisibleSpatialCamera();
            }
            if (window.stopAudioCapture) {
                window.stopAudioCapture();
            }

            // Clear session storage
            sessionStorage.removeItem('airisdrop_user');
            sessionStorage.removeItem('airisdrop_jwt');

            // Clear memory
            _currentUser = null;
            _currentJWT = null;

            // Firebase signOut
            if (window.firebase) {
                await window.firebase.auth().signOut();
            }

            console.log('[Auth] ✅ Logged out successfully');
        } catch (err) {
            console.error('[Auth] Logout error:', err.message);
        }
    }

    /**
     * Get current user object.
     */
    function getCurrentUser() {
        return _currentUser;
    }

    /**
     * Check if user is authenticated.
     */
    function isAuthenticated() {
        return _currentUser !== null && _currentJWT !== null;
    }

    /**
     * Get current JWT token.
     */
    function getJWT() {
        return _currentJWT;
    }

    // Listen for Firebase auth state changes
    function setupAuthStateListener() {
        if (!window.firebase) return;

        window.firebase.auth().onAuthStateChanged(async (firebaseUser) => {
            if (!firebaseUser) {
                // User logged out
                _currentUser = null;
                _currentJWT = null;
                window.dispatchEvent(new CustomEvent('airisdrop_auth_changed', { detail: { user: null } }));
            } else {
                // User logged in
                const storedUser = sessionStorage.getItem('airisdrop_user');
                if (storedUser) {
                    _currentUser = JSON.parse(storedUser);
                    window.dispatchEvent(new CustomEvent('airisdrop_auth_changed', { detail: { user: _currentUser } }));
                }
            }
        });
    }

    // Public API
    return {
        initializeFirebase,
        signUp,
        login,
        logout,
        getCurrentUser,
        isAuthenticated,
        getJWT,
        setupAuthStateListener,
    };
})();

console.log('[AirIsDrop] ✅ Auth module initialized');
