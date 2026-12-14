/**
 * payment-buttons-handler.js
 * Wires pricing buttons to checkout modal with auth/redirect logic.
 * Handles unauthenticated users by redirecting to /login.html with return URL.
 * v7 Pricing & Dual Payment Checkout System
 */

(function() {
  'use strict';

  // Pricing plans configuration (synced with payment-checkout-v7.js)
  const PRICING_PLANS = {
    free: { id: 'free', name: 'AirIsDrop Free', price: 0, currency: 'USD' },
    pro: { id: 'pro', name: 'AirIsDrop Pro', price: 9.99, currency: 'USD' },
    enterprise: { id: 'enterprise', name: 'AirIsDrop Enterprise', price: 29.99, currency: 'USD' }
  };

  /**
   * Check if user is authenticated by fetching /api/v1/auth/profile
   * @returns {Promise<{authenticated: boolean, userId?: string, userPlan?: string}>}
   */
  async function checkAuthStatus() {
    try {
      const response = await fetch('/api/v1/auth/profile', {
        method: 'GET',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' }
      });

      if (response.status === 401) {
        return { authenticated: false };
      }

      if (response.ok) {
        const profile = await response.json();
        return {
          authenticated: true,
          userId: profile.id || profile.uid,
          userPlan: profile.plan_tier || 'free'
        };
      }

      return { authenticated: false };
    } catch (error) {
      console.warn('Auth check failed:', error);
      return { authenticated: false };
    }
  }

  /**
   * Initialize pricing button handlers
   */
  function initPricingButtons() {
    const buttons = document.querySelectorAll('[data-checkout-plan]');

    buttons.forEach(button => {
      button.addEventListener('click', async (e) => {
        e.preventDefault();
        const planId = button.dataset.checkoutPlan;
        await handleCheckoutButtonClick(planId);
      });
    });

    console.log(`✓ Wired ${buttons.length} pricing buttons`);
  }

  /**
   * Handle checkout button click with auth check
   * @param {string} planId - free|pro|enterprise
   */
  async function handleCheckoutButtonClick(planId) {
    try {
      // Validate plan
      if (!PRICING_PLANS[planId]) {
        console.error(`Invalid plan: ${planId}`);
        showErrorNotification(`Invalid plan: ${planId}`);
        return;
      }

      // Check authentication
      const authStatus = await checkAuthStatus();

      if (!authStatus.authenticated) {
        // Redirect to login with return URL for checkout
        const returnUrl = `${window.location.pathname}?redirect=checkout&plan=${planId}`;
        // F10 FIX: redirect to signup with plan
        const loginUrl = '/signup.html?plan=' + encodeURIComponent(planId);
        console.log(`Redirecting unauthenticated user to login: ${loginUrl}`);
        window.location.href = loginUrl;
        return;
      }

      // User is authenticated, open checkout modal via PaymentCheckoutManager
      if (window.paymentCheckout && typeof window.paymentCheckout.open === 'function') {
        console.log(`Opening checkout for plan: ${planId}`);
        window.paymentCheckout.open(planId);
      } else {
        // F10 FIX: No modal on this page — redirect to signup with plan
        console.info('[Payment] No checkout modal — redirecting to signup with plan:', planId);
        window.location.href = '/signup.html?plan=' + encodeURIComponent(planId);
      }
    } catch (error) {
      console.error('Error handling checkout:', error);
      showErrorNotification('Failed to process checkout request');
    }
  }

  /**
   * Show notification toast
   * @param {string} message - Notification message
   * @param {string} type - 'error' | 'success' | 'info' (default: 'error')
   */
  function showErrorNotification(message, type = 'error') {
    const root = document.getElementById('toast-root');
    if (root) {
      const toast = document.createElement('div');
      const bgClass = type === 'error' ? 'bg-error-container/90 border-error/60 text-error' : 'bg-tertiary-container/90 border-tertiary/60 text-tertiary';
      const icon = type === 'error' ? 'error' : type === 'success' ? 'check_circle' : 'info';

      toast.className = `p-4 mb-2 rounded-lg ${bgClass} border font-body-md backdrop-blur-md flex items-center gap-2`;
      // XSS-SAFE: message may embed server error text — render via textContent
      const tIcon = document.createElement('span');
      tIcon.className = 'material-symbols-outlined text-[18px]';
      tIcon.textContent = icon;
      const tMsg = document.createElement('span');
      tMsg.textContent = String(message);
      toast.appendChild(tIcon);
      toast.appendChild(tMsg);
      root.appendChild(toast);

      setTimeout(() => toast.remove(), 4000);
    }
  }

  /**
   * Handle redirect from login page (e.g., ?redirect=checkout&plan=pro)
   */
  function handleLoginRedirect() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('redirect') === 'checkout' && params.get('plan')) {
      const planId = params.get('plan');
      if (PRICING_PLANS[planId]) {
        // Delay to ensure PaymentCheckoutManager is initialized
        setTimeout(() => {
          console.log(`Handling redirect from login for plan: ${planId}`);
          if (window.paymentCheckout && typeof window.paymentCheckout.open === 'function') {
            window.paymentCheckout.open(planId);
          } else {
            console.warn('PaymentCheckoutManager not yet initialized, retrying...');
            setTimeout(() => {
              if (window.paymentCheckout && typeof window.paymentCheckout.open === 'function') {
                window.paymentCheckout.open(planId);
              }
            }, 500);
          }
        }, 300);
      }
    }
  }

  /**
   * Initialize all button handlers and modal on DOM ready
   */
  function init() {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
      return;
    }

    initPricingButtons();
    handleLoginRedirect();

    console.log('✓ Payment Buttons Handler initialized');
  }

  init();
})();
