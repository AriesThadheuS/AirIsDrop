/**
 * ============================================================
 * AirIsDrop — Core App Bootstrap v7
 * ============================================================
 *
 * BUILT ON: app.v5.js (core routing, auth, biometrics)
 *
 * v7 ADDITIONS:
 * ✓ PART 1: Payment System Feature Flag
 *   - PAYMENT_SYSTEM feature flag controls all payment UI
 *   - Auto-detects if payment routes exist via HEAD /api/v1/payments/status
 *   - Graceful fallback if payment system unavailable
 *   - Exports window.FEATURES for use in templates/modules
 *
 * ✓ PART 2: Plan-Gated Feature Access
 *   - Checks user.plan_tier on auth to determine feature access
 *   - FREE tier: 5 transfers/mo, 100MB per file
 *   - PRO tier: 100 transfers/mo, 5GB per file
 *   - ENTERPRISE: unlimited transfers, 50GB per file
 *   - Stores plan limits in AppState.planLimits
 *
 * ✓ PART 3: Plan Expiry Checking
 *   - Fetches GET /api/v1/payments/status on auth
 *   - Shows plan expiry warning if within 7 days of renewal
 *   - Auto-refresh plan status on app init
 *
 * ✓ PART 4: Monetization Hooks
 *   - Checkout modal pre-wired to all pages that load app.v7.js
 *   - Payment endpoints ready for Razorpay + Stripe integration
 *   - Graceful sandbox mode if gateway keys missing
 *
 * ============================================================
 */

'use strict';

console.log('%c🚀 AirIsDrop v7 App Bootstrap Loading...', 'color: #00f0ff; font-size: 14px; font-weight: bold');

// ── 1. FEATURE FLAGS ──────────────────────────────────────────────────────────

const FEATURES = {
  PAYMENT_SYSTEM: false, // Will be set to true if payment routes available
  PLAN_LIMITS: true,
  PLAN_EXPIRY_WARNINGS: true,
  MONETIZATION_UI: true,
};

// ── 2. PLAN LIMITS CONFIGURATION ──────────────────────────────────────────────

const PLAN_LIMITS = {
  FREE: {
    max_transfers_per_month: 5,
    max_file_size_mb: 100,
    max_storage_mb: 100,
    description: 'Free Starter Plan'
  },
  PRO: {
    max_transfers_per_month: 100,
    max_file_size_mb: 5 * 1024, // 5GB
    max_storage_mb: 5 * 1024,
    description: 'Pro Biometric Plan'
  },
  ENTERPRISE: {
    max_transfers_per_month: Infinity,
    max_file_size_mb: 50 * 1024, // 50GB
    max_storage_mb: 50 * 1024,
    description: 'Enterprise Plan'
  }
};

// ── 3. EXTEND APP STATE ───────────────────────────────────────────────────────

if (window.AppState) {
  AppState.planTier = 'FREE'; // Default tier
  AppState.planLimits = PLAN_LIMITS.FREE;
  AppState.planExpiresAt = null;
  AppState.planStatus = null; // Full status object from API
}

// ── 4. DETECT PAYMENT SYSTEM AVAILABILITY ─────────────────────────────────────

async function detectPaymentSystem() {
  // BUG-5 FIX: Cache result in sessionStorage to avoid re-hitting the rate limiter
  // on every hard-refresh. The flag is cleared when the browser session ends.
  const cached = sessionStorage.getItem('airy_payment_detected');
  if (cached !== null) {
    FEATURES.PAYMENT_SYSTEM = (cached === 'true');
    return FEATURES.PAYMENT_SYSTEM;
  }
  try {
    // Perform a non-blocking HEAD request to detect payment route availability
    const response = await fetch('/api/v1/payments/status', {
      method: 'HEAD',
      credentials: 'include'
    });

    // If route exists (200, 401, 403, etc.), payment system is available
    // If route doesn't exist, we'd get 404
    if (response.status !== 404) {
      FEATURES.PAYMENT_SYSTEM = true;
      sessionStorage.setItem('airy_payment_detected', 'true');
      console.log('✓ Payment system detected and available');
      return true;
    } else {
      sessionStorage.setItem('airy_payment_detected', 'false');
      console.log('⚠ Payment system route not found (404)');
      return false;
    }
  } catch (error) {
    console.warn('⚠ Payment system detection failed:', error.message);
    return false;
  }
}

// ── 5. FETCH PLAN STATUS ──────────────────────────────────────────────────────

async function fetchPlanStatus() {
  try {
    if (!FEATURES.PAYMENT_SYSTEM) {
      console.log('ℹ Payment system not available, skipping plan status fetch');
      return null;
    }

    const response = await fetch('/api/v1/payments/status', {
      method: 'GET',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        // G6 FIX: app.v7.js was not sending the Bearer token, so the endpoint
        // returned 401 on Render (cookie-based auth not configured) and
        // plan tier silently stayed 'FREE' even for PRO users.
        ...(function() {
          const t = sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token');
          return t ? { 'Authorization': `Bearer ${t}` } : {};
        })()
      }
    });

    if (response.status === 401) {
      console.log('ℹ User not authenticated, skipping plan status');
      return null;
    }

    if (response.ok) {
      const status = await response.json();
      AppState.planStatus = status;

      // ── SUPER-USER: resolve effectiveTier from server response ─────────
      // The server now returns isSuperUser and effectiveTier in GET /status.
      // Super-users get a synthetic 'SUPER_USER' tier with unlimited quotas.
      AppState.isSuperUser  = status.isSuperUser || false;
      AppState.effectiveTier = status.effectiveTier || status.plan_tier || 'FREE';
      AppState.planTier     = AppState.effectiveTier;

      if (AppState.isSuperUser) {
        // Super-user synthetic plan limits — unlimited everything
        AppState.planLimits = {
          max_transfers_per_month: Infinity,
          max_file_size_mb:        Infinity,
          max_storage_mb:          Infinity,
          description:             'Super-User — Full Access',
        };
        // Show a subtle super-user badge on the plan badge element if present
        const badge = document.getElementById('plan-badge');
        if (badge && window.PlanBadge) {
          window.PlanBadge.render({ plan_tier: 'SUPER_USER', isSuperUser: true });
        }
      } else {
        AppState.planLimits = PLAN_LIMITS[AppState.planTier] || PLAN_LIMITS.FREE;
      }
      AppState.planExpiresAt = status.plan_expires_at;

      console.log(`✓ Plan status fetched: ${AppState.planTier} tier`);

      // Check if plan expires soon
      if (FEATURES.PLAN_EXPIRY_WARNINGS && status.plan_expires_at && !status.is_expired) {
        const expiryDate = new Date(status.plan_expires_at);
        const daysLeft = Math.floor((expiryDate - new Date()) / (1000 * 60 * 60 * 24));
        if (daysLeft <= 7) {
          console.warn(`⚠ Plan expires in ${daysLeft} days!`);
          showPlanExpiryWarning(daysLeft);
        }
      }

      return status;
    } else {
      console.warn('⚠ Failed to fetch plan status:', response.statusText);
      return null;
    }
  } catch (error) {
    console.warn('⚠ Error fetching plan status:', error.message);
    return null;
  }
}

// ── 6. PLAN EXPIRY WARNING ────────────────────────────────────────────────────

function showPlanExpiryWarning(daysLeft) {
  const root = document.getElementById('toast-root');
  if (root && FEATURES.MONETIZATION_UI) {
    const toast = document.createElement('div');
    
    toast.className = 'p-4 mb-2 rounded-lg bg-warning-container/90 border border-warning/60 text-warning font-body-md backdrop-blur-md flex items-center justify-between gap-2';
    
    // SECURITY FIX: Use DOM manipulation instead of innerHTML to prevent XSS
    const messageDiv = document.createElement('div');
    messageDiv.className = 'flex items-center gap-2';
    
    const iconSpan = document.createElement('span');
    iconSpan.className = 'material-symbols-outlined text-[18px]';
    iconSpan.textContent = 'schedule';
    
    const textSpan = document.createElement('span');
    textSpan.textContent = `Your plan expires in ${daysLeft} day${daysLeft !== 1 ? 's' : ''}`;
    
    messageDiv.appendChild(iconSpan);
    messageDiv.appendChild(textSpan);
    
    const actionDiv = document.createElement('div');
    
    if (FEATURES.PAYMENT_SYSTEM) {
      const link = document.createElement('a');
      link.href = 'landingpage.html#pricing';
      link.style.textDecoration = 'underline';
      link.style.marginLeft = '0.5rem';
      link.textContent = 'Renew now →';
      actionDiv.appendChild(link);
    }
    
    toast.appendChild(messageDiv);
    toast.appendChild(actionDiv);
    root.appendChild(toast);

    setTimeout(() => toast.remove(), 8000);
  }
}

// ── 7. INITIALIZE V7 ON DOM READY ─────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  try {
    console.log('[v7] Initializing payment and plan features...');

    // Step 1: Detect payment system availability
    await detectPaymentSystem();

    // Step 2: If authenticated, fetch plan status
    if (window.AppState && window.AppState.isAuthenticated && FEATURES.PAYMENT_SYSTEM) {
      await fetchPlanStatus();
    }

    // Step 3: Export feature flags globally
    window.FEATURES = FEATURES;
    window.PLAN_LIMITS = PLAN_LIMITS;
    console.log('✓ v7 App Bootstrap complete');
    console.log('[v7 FEATURES]', FEATURES);
    console.log('[v7 AppState.planTier]', window.AppState?.planTier || 'not set');
  } catch (error) {
    console.error('[v7] Bootstrap error:', error);
  }
});

// ── 8. LISTEN FOR AUTH CHANGES ────────────────────────────────────────────────

// Hook into logout to reset plan state
const originalClearAuth = window.clearAuth;
if (typeof originalClearAuth === 'function') {
  window.clearAuth = function() {
    // Call original
    originalClearAuth.apply(this, arguments);
    
    // Reset v7 state
    if (window.AppState) {
      AppState.planTier = 'FREE';
      AppState.planLimits = PLAN_LIMITS.FREE;
      AppState.planExpiresAt = null;
      AppState.planStatus = null;
    }
    
    console.log('[v7] Auth cleared, plan state reset');
  };
}

// Hook into successful login to fetch plan
window.addEventListener('v7:login', () => {
  if (FEATURES.PAYMENT_SYSTEM && window.AppState?.isAuthenticated) {
    console.log('[v7] Login event detected, fetching plan status...');
    fetchPlanStatus();
  }
});

// ── 9. EXPORTS ────────────────────────────────────────────────────────────────

window.AppV7 = {
  FEATURES,
  PLAN_LIMITS,
  detectPaymentSystem,
  fetchPlanStatus,
  showPlanExpiryWarning
};

console.log('%c✓ AirIsDrop v7 Bootstrap Complete', 'color: #00f0ff; font-weight: bold');
