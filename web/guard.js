/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Route Guard & Navigation
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Provides:
 *   • Auth state checks (isAuthenticated, requireAuth)
 *   • Hand registration check (requireHandRegistration)
 *   • Navigation guards (before redirect)
 *   • Page transitions (fade in/out)
 *   • History management (back/forward)
 *
 * Usage:
 *   guard.requireAuth(() => navigate('/login'));
 *   if (!guard.isHandRegistered()) { navigate('/hand-registration'); }
 *   guard.goToPage('/sender');
 *
 * ─────────────────────────────────────────────────────────────────────────────
 */

window.guard = (function () {
    'use strict';

    const PUBLIC_PAGES = ['/', '/landing', '/login', '/signup'];
    const PROTECTED_PAGES = ['/home', '/sender', '/receiver', '/hand-registration', '/profile'];

    /**
     * Check if user is authenticated.
     */
    function isAuthenticated() {
        return window.auth && window.auth.isAuthenticated();
    }

    /**
     * Check if user has registered hand biometrics.
     */
    function isHandRegistered() {
        const user = window.auth ? window.auth.getCurrentUser() : null;
        if (!user) return false;

        const handReg = sessionStorage.getItem(`airisdrop_hand_registered_${user.uid}`);
        return handReg === 'true';
    }

    /**
     * Mark hand as registered.
     */
    function markHandRegistered() {
        const user = window.auth ? window.auth.getCurrentUser() : null;
        if (user) {
            sessionStorage.setItem(`airisdrop_hand_registered_${user.uid}`, 'true');
        }
    }

    /**
     * Mark hand as unregistered.
     */
    function markHandUnregistered() {
        const user = window.auth ? window.auth.getCurrentUser() : null;
        if (user) {
            sessionStorage.removeItem(`airisdrop_hand_registered_${user.uid}`);
        }
    }

    /**
     * Navigate to a page with optional guards and transitions.
     */
    function goToPage(path, options = {}) {
        const { requireAuth = true, requireHand = false, replace = false } = options;

        // Check auth requirement
        if (requireAuth && !isAuthenticated()) {
            window.toast.warning('Please log in first');
            setTimeout(() => navigateTo('/login', { replace: true }), 500);
            return;
        }

        // Check hand registration requirement
        if (requireHand && !isHandRegistered()) {
            window.toast.info('Please register your hand first');
            setTimeout(() => navigateTo('/hand-registration', { replace: true }), 500);
            return;
        }

        navigateTo(path, { replace });
    }

    /**
     * Internal navigation (handle page fade transition).
     */
    function navigateTo(path, options = {}) {
        const { replace = false } = options;

        // Find main content container
        const mainContent = document.querySelector('main') || document.body;

        // Fade out
        if (mainContent.style.transition === undefined) {
            mainContent.style.transition = 'opacity 0.3s ease-out';
        }
        mainContent.style.opacity = '0';

        setTimeout(() => {
            // Update URL
            if (replace) {
                window.history.replaceState({ page: path }, '', path);
            } else {
                window.history.pushState({ page: path }, '', path);
            }

            // Dispatch navigation event (listeners can update page content)
            window.dispatchEvent(new CustomEvent('airisdrop_navigate', { detail: { path } }));

            // Fade in
            mainContent.style.opacity = '1';
        }, 300);
    }

    /**
     * Redirect unauthenticated users to login.
     */
    function requireAuth(onFailure = null) {
        if (!isAuthenticated()) {
            if (onFailure) onFailure();
            else goToPage('/login', { replace: true });
            return false;
        }
        return true;
    }

    /**
     * Redirect users without hand registration to registration page.
     */
    function requireHandRegistration(onFailure = null) {
        if (!isHandRegistered()) {
            if (onFailure) onFailure();
            else goToPage('/hand-registration', { replace: true });
            return false;
        }
        return true;
    }

    /**
     * Check if a page is public or protected.
     */
    function isPublicPage(path) {
        return PUBLIC_PAGES.some(p => path === p || path.startsWith(p + '?'));
    }

    function isProtectedPage(path) {
        return PROTECTED_PAGES.some(p => path === p || path.startsWith(p + '?'));
    }

    /**
     * Handle browser back/forward.
     */
    function setupHistoryListener() {
        window.addEventListener('popstate', (event) => {
            const path = event.state?.page || window.location.pathname;
            window.dispatchEvent(new CustomEvent('airisdrop_navigate', { detail: { path } }));
        });
    }

    setupHistoryListener();

    // Public API
    return {
        isAuthenticated,
        isHandRegistered,
        markHandRegistered,
        markHandUnregistered,
        goToPage,
        navigateTo,
        requireAuth,
        requireHandRegistration,
        isPublicPage,
        isProtectedPage,
    };
})();

console.log('[AirIsDrop] ✅ Route guard initialized');
