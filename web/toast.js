/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Toast Notification Component
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Provides:
 *   • Stackable popup notifications (error, success, info, warning)
 *   • Auto-dismiss after 5s (configurable)
 *   • Manual dismiss via close button
 *   • Accessible (ARIA attributes, semantic HTML)
 *   • Responsive design (mobile/desktop)
 *   • Single instance manager (prevents spam)
 *
 * Usage:
 *   window.toast.error('Something went wrong');
 *   window.toast.success('Transfer complete!');
 *   window.toast.info('Waiting for receiver...');
 *   window.toast.warning('Low battery');
 *
 * ─────────────────────────────────────────────────────────────────────────────
 */

window.toast = (function () {
    'use strict';

    const DEFAULT_DURATION = 5000; // 5 seconds
    let toastContainer = null;
    let toastCount = 0;

    /**
     * Initialize the toast container (called once).
     */
    function initialize() {
        if (toastContainer) return;

        toastContainer = document.createElement('div');
        toastContainer.id = 'airisdrop-toast-container';
        toastContainer.setAttribute('role', 'region');
        toastContainer.setAttribute('aria-label', 'Notifications');
        toastContainer.setAttribute('aria-live', 'polite');
        toastContainer.setAttribute('aria-atomic', 'false');

        const styles = `
            position: fixed;
            top: 20px;
            right: 20px;
            z-index: 999999;
            max-width: 90vw;
            width: 400px;
            display: flex;
            flex-direction: column;
            gap: 12px;
            pointer-events: none;
        `;
        toastContainer.setAttribute('style', styles);

        document.body.appendChild(toastContainer);
    }

    /**
     * Show a toast notification.
     * @param {string} type - 'error', 'success', 'info', 'warning'
     * @param {string} message - Notification text
     * @param {number} [duration] - Auto-dismiss time (ms). 0 = no auto-dismiss
     */
    function show(type, message, duration = DEFAULT_DURATION) {
        initialize();

        const toastId = `toast-${++toastCount}`;
        const toast = document.createElement('div');
        toast.id = toastId;
        toast.setAttribute('role', 'alert');
        toast.setAttribute('aria-live', 'assertive');

        // Color scheme
        const colors = {
            error: { bg: '#fee2e2', border: '#dc2626', icon: '❌', text: '#991b1b' },
            success: { bg: '#dcfce7', border: '#16a34a', icon: '✅', text: '#15803d' },
            info: { bg: '#dbeafe', border: '#0284c7', icon: 'ℹ️', text: '#0c4a6e' },
            warning: { bg: '#fef3c7', border: '#eab308', icon: '⚠️', text: '#92400e' },
        };

        const color = colors[type] || colors.info;

        const styles = `
            display: flex;
            align-items: center;
            gap: 12px;
            padding: 16px;
            background-color: ${color.bg};
            border-left: 4px solid ${color.border};
            border-radius: 6px;
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
            font-size: 14px;
            color: ${color.text};
            line-height: 1.5;
            pointer-events: auto;
            animation: slideInRight 0.3s ease-out;
            word-wrap: break-word;
            max-width: 100%;
        `;
        toast.setAttribute('style', styles);

        // Content
        const iconSpan = document.createElement('span');
        iconSpan.textContent = color.icon;
        iconSpan.setAttribute('style', 'flex-shrink: 0; font-size: 18px;');
        iconSpan.setAttribute('aria-hidden', 'true');

        const messageSpan = document.createElement('span');
        messageSpan.textContent = message;
        messageSpan.setAttribute('style', 'flex-grow: 1;');

        const closeBtn = document.createElement('button');
        closeBtn.innerHTML = '×';
        closeBtn.setAttribute('type', 'button');
        closeBtn.setAttribute('aria-label', 'Close notification');
        closeBtn.setAttribute('style', `
            background: none;
            border: none;
            font-size: 24px;
            color: ${color.text};
            cursor: pointer;
            padding: 0;
            margin: 0;
            flex-shrink: 0;
            opacity: 0.6;
            transition: opacity 0.2s;
        `);

        closeBtn.addEventListener('mouseenter', () => closeBtn.style.opacity = '1');
        closeBtn.addEventListener('mouseleave', () => closeBtn.style.opacity = '0.6');
        closeBtn.addEventListener('click', () => remove(toastId));

        toast.appendChild(iconSpan);
        toast.appendChild(messageSpan);
        toast.appendChild(closeBtn);
        toastContainer.appendChild(toast);

        // Auto-dismiss
        if (duration > 0) {
            setTimeout(() => remove(toastId), duration);
        }

        return toastId;
    }

    /**
     * Remove a toast by ID.
     */
    function remove(toastId) {
        const toast = document.getElementById(toastId);
        if (!toast) return;

        toast.style.animation = 'slideOutRight 0.3s ease-out';
        toast.addEventListener('animationend', () => {
            toast.remove();
            if (toastContainer && toastContainer.children.length === 0) {
                // Container is empty; could leave it for now
            }
        }, { once: true });
    }

    // Add CSS animations
    function ensureAnimations() {
        if (document.getElementById('airisdrop-toast-styles')) return;

        const style = document.createElement('style');
        style.id = 'airisdrop-toast-styles';
        style.textContent = `
            @keyframes slideInRight {
                from {
                    transform: translateX(400px);
                    opacity: 0;
                }
                to {
                    transform: translateX(0);
                    opacity: 1;
                }
            }
            @keyframes slideOutRight {
                from {
                    transform: translateX(0);
                    opacity: 1;
                }
                to {
                    transform: translateX(400px);
                    opacity: 0;
                }
            }
            @media (max-width: 640px) {
                #airisdrop-toast-container {
                    width: calc(100vw - 40px) !important;
                    right: 20px !important;
                    left: 20px !important;
                }
            }
        `;
        document.head.appendChild(style);
    }

    ensureAnimations();

    // Public API
    return {
        error(message, duration) {
            return show('error', message, duration);
        },
        success(message, duration) {
            return show('success', message, duration);
        },
        info(message, duration) {
            return show('info', message, duration);
        },
        warning(message, duration) {
            return show('warning', message, duration);
        },
        remove(toastId) {
            return remove(toastId);
        },
    };
})();

console.log('[AirIsDrop] ✅ Toast notifications initialized');
