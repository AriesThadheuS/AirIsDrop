/**
 * plan-badge-display.js
 * Unified module for fetching and displaying user's current plan tier and status.
 * Integrates with dashboard.html, profile.html, and home.html
 * v7 Pricing & Plan Display System
 */

(function() {
  'use strict';

  // Tier configuration with display properties
  const TIER_CONFIG = {
    FREE: {
      label: 'FREE STARTER',
      color: 'primary',
      icon: 'star_border',
      description: '5 transfers, 100MB storage',
      badge_class: 'bg-primary-container/15 border-primary-container/40 text-primary-container'
    },
    PRO: {
      label: 'PRO BIOMETRIC',
      color: 'secondary',
      icon: 'verified',
      description: '100 transfers, 5GB storage, priority support',
      badge_class: 'bg-secondary/15 border-secondary/40 text-secondary'
    },
    ENTERPRISE: {
      label: 'ENTERPRISE',
      color: 'tertiary',
      icon: 'business_center',
      description: 'Unlimited transfers, 50GB storage, 24/7 support',
      badge_class: 'bg-tertiary-container/15 border-tertiary-container/40 text-tertiary-container'
    }
  };

  /**
   * Fetch user's current payment status
   * @returns {Promise<{plan_tier, plan_expires_at, is_expired, is_active, recent_transactions}>}
   */
  async function fetchPlanStatus() {
    try {
      const apiBase = (window.__AIRISDROP_API_BASE || window._API_BASE || window.location.origin).replace(/\/+$/, '');
      const response = await fetch(`${apiBase}/api/v1/payments/status`, {
        method: 'GET',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' }
      });

      if (response.status === 401) {
        console.warn('[PlanBadge] Unauthorized — user not authenticated');
        return null;
      }

      if (response.ok) {
        return await response.json();
      } else {
        console.error('[PlanBadge] Failed to fetch plan status:', response.statusText);
        return null;
      }
    } catch (error) {
      console.warn('[PlanBadge] Error fetching plan status:', error);
      return null;
    }
  }

  /**
   * Format expiry date for display
   * @param {string} expiryDate - ISO timestamp
   * @returns {string} Formatted date or "Never" for FREE tier
   */
  function formatExpiryDate(expiryDate) {
    if (!expiryDate) return 'Never';
    
    const date = new Date(expiryDate);
    const now = new Date();
    const daysLeft = Math.floor((date - now) / (1000 * 60 * 60 * 24));

    if (daysLeft < 0) {
      return 'Expired';
    } else if (daysLeft === 0) {
      return 'Expires today';
    } else if (daysLeft === 1) {
      return 'Expires tomorrow';
    } else if (daysLeft <= 7) {
      return `Expires in ${daysLeft} days`;
    } else {
      return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    }
  }

  /**
   * Display plan badge in a target element
   * @param {HTMLElement} container - Target element
   * @param {Object} status - Plan status object
   */
  function displayPlanBadge(container, status) {
    if (!container || !status) return;

    const tier = status.plan_tier || 'FREE';
    const tierInfo = TIER_CONFIG[tier] || TIER_CONFIG.FREE;

    // Create badge HTML
    const badgeHTML = `
      <div class="${tierInfo.badge_class} border-2 rounded-xl p-4 flex items-start justify-between gap-4">
        <div class="flex items-start gap-3 flex-1">
          <div class="pt-1">
            <span class="material-symbols-outlined text-[24px]">${tierInfo.icon}</span>
          </div>
          <div class="flex-1">
            <h3 class="font-label-md text-label-md tracking-wider uppercase font-bold">${tierInfo.label}</h3>
            <p class="font-body-sm text-body-sm opacity-80 mt-1">${tierInfo.description}</p>
            ${status.plan_expires_at ? `
              <p class="font-label-sm text-label-sm opacity-70 mt-2 flex items-center gap-1.5">
                <span class="material-symbols-outlined text-[14px]">schedule</span>
                ${formatExpiryDate(status.plan_expires_at)}
              </p>
            ` : ''}
          </div>
        </div>
        ${tier !== 'FREE' && tier !== 'ENTERPRISE' ? `
          <button data-checkout-plan="enterprise" class="shrink-0 px-4 py-2 rounded-lg bg-tertiary-container/20 border border-tertiary-container/60 text-tertiary-container hover:bg-tertiary-container/40 transition-all text-label-sm font-label-sm uppercase tracking-wider font-bold">
            Upgrade
          </button>
        ` : ''}
        ${tier === 'FREE' ? `
          <button data-checkout-plan="pro" class="shrink-0 px-4 py-2 rounded-lg bg-secondary/20 border border-secondary/60 text-secondary hover:bg-secondary/40 transition-all text-label-sm font-label-sm uppercase tracking-wider font-bold">
            Upgrade
          </button>
        ` : ''}
      </div>
    `;

    container.innerHTML = badgeHTML;

    // Wire upgrade buttons to checkout modal if available
    const upgradeButtons = container.querySelectorAll('[data-checkout-plan]');
    upgradeButtons.forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        const planId = btn.dataset.checkoutPlan;
        if (window.paymentCheckout && typeof window.paymentCheckout.open === 'function') {
          window.paymentCheckout.open(planId);
        } else {
          console.warn('[PlanBadge] PaymentCheckoutManager not initialized');
        }
      });
    });

    console.log(`✓ Plan badge displayed: ${tier}`);
  }

  /**
   * Display plan status in a summary card
   * @param {HTMLElement} container - Target element
   * @param {Object} status - Plan status object
   */
  function displayPlanSummary(container, status) {
    if (!container || !status) return;

    const tier = status.plan_tier || 'FREE';
    const tierInfo = TIER_CONFIG[tier] || TIER_CONFIG.FREE;
    const isExpired = status.is_expired;

    const summaryHTML = `
      <div class="space-y-4">
        <div class="flex items-center justify-between p-4 rounded-lg bg-surface-container/60 border border-outline-variant/30">
          <div>
            <p class="text-label-sm text-on-surface-variant uppercase tracking-wider font-semibold">Current Plan</p>
            <p class="text-headline-sm font-headline-sm text-${tierInfo.color} font-bold mt-1">${tierInfo.label}</p>
          </div>
          <div class="text-right">
            <p class="text-label-sm text-on-surface-variant uppercase tracking-wider font-semibold">Status</p>
            <div class="flex items-center gap-1.5 mt-1">
              ${isExpired ? `
                <span class="material-symbols-outlined text-error text-[18px]">warning</span>
                <span class="font-body-md text-error font-bold">Expired</span>
              ` : status.is_active ? `
                <span class="material-symbols-outlined text-tertiary-container text-[18px]">check_circle</span>
                <span class="font-body-md text-tertiary-container font-bold">Active</span>
              ` : `
                <span class="material-symbols-outlined text-outline text-[18px]">info</span>
                <span class="font-body-md text-outline font-bold">Inactive</span>
              `}
            </div>
          </div>
        </div>

        ${status.plan_expires_at ? `
          <div class="flex items-center justify-between p-4 rounded-lg bg-surface-container-lowest/60 border border-outline-variant/30">
            <div class="flex items-center gap-2">
              <span class="material-symbols-outlined text-primary-container text-[20px]">schedule</span>
              <span class="text-body-md text-on-surface">Renewal Date</span>
            </div>
            <span class="font-label-md text-label-md font-bold text-primary-container">${formatExpiryDate(status.plan_expires_at)}</span>
          </div>
        ` : ''}

        ${status.recent_transactions && status.recent_transactions.length > 0 ? `
          <div class="border-t border-outline-variant/30 pt-4">
            <h4 class="text-label-md text-label-md uppercase tracking-wider font-bold text-on-surface mb-3">Recent Payments</h4>
            <div class="space-y-2">
              ${status.recent_transactions.slice(0, 3).map(txn => `
                <div class="flex items-center justify-between p-2 rounded bg-surface-container-lowest/40">
                  <div>
                    <p class="text-body-sm font-semibold text-on-surface">${txn.plan_tier} Tier</p>
                    <p class="text-label-sm text-on-surface-variant">${txn.payment_method} • ${new Date(txn.created_at).toLocaleDateString()}</p>
                  </div>
                  <span class="text-body-md font-bold text-primary-container">$${parseFloat(txn.amount).toFixed(2)}</span>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    `;

    container.innerHTML = summaryHTML;
    console.log(`✓ Plan summary displayed for ${tier} tier`);
  }

  /**
   * Initialize plan display for a page
   * @param {string} type - 'badge' | 'summary' | 'both'
   * @param {string} badgeSelector - CSS selector for badge container
   * @param {string} summarySelector - CSS selector for summary container
   */
  async function initPlanDisplay(type = 'badge', badgeSelector = '#plan-badge', summarySelector = '#plan-summary') {
    try {
      // Fetch plan status
      const status = await fetchPlanStatus();
      if (!status) {
        console.log('[PlanBadge] Could not fetch plan status, skipping display');
        return;
      }

      // Display badge
      if ((type === 'badge' || type === 'both') && badgeSelector) {
        const badgeContainer = document.querySelector(badgeSelector);
        if (badgeContainer) {
          displayPlanBadge(badgeContainer, status);
        }
      }

      // Display summary
      if ((type === 'summary' || type === 'both') && summarySelector) {
        const summaryContainer = document.querySelector(summarySelector);
        if (summaryContainer) {
          displayPlanSummary(summaryContainer, status);
        }
      }
    } catch (error) {
      console.error('[PlanBadge] Error initializing plan display:', error);
    }
  }

  /**
   * Update plan display (useful for after payment)
   */
  async function refreshPlanDisplay(type = 'badge', badgeSelector = '#plan-badge', summarySelector = '#plan-summary') {
    // Clear cached data and re-fetch
    await initPlanDisplay(type, badgeSelector, summarySelector);
  }

  // ── INITIALIZE ON DOM READY ──────────────────────────────────────────────

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      // Auto-initialize if containers exist
      if (document.querySelector('#plan-badge') || document.querySelector('#plan-summary')) {
        initPlanDisplay('both');
      }
    });
  } else {
    // DOM already loaded
    if (document.querySelector('#plan-badge') || document.querySelector('#plan-summary')) {
      initPlanDisplay('both');
    }
  }

  // ── EXPORTS ──────────────────────────────────────────────────────────────

  window.planBadgeDisplay = {
    init: initPlanDisplay,
    refresh: refreshPlanDisplay,
    formatExpiryDate,
    TIER_CONFIG
  };

  console.log('✓ Plan Badge Display module loaded');
})();
