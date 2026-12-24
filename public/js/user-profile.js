/**
 * public/js/user-profile.js
 * AirIsDrop — Shared user identity & profile-avatar hydration.
 *
 * Responsibilities:
 *   1. Generate a coloured initials-avatar SVG from the user's name.
 *   2. Hydrate every nav pill and page-level identity slot on all pages.
 *   3. Called once by each page (or by app.v8.js after auth completes).
 *
 * Usage: window.UserProfile.hydrate() — safe to call multiple times.
 *
 * Zero external dependencies — only uses AppState (set by app.v8.js / auth.js).
 */
'use strict';

(function (global) {

  // Deterministic colour from a string (name hash → HSL)
  function _nameToHsl(name) {
    let h = 0;
    for (let i = 0; i < name.length; i++) h = name.charCodeAt(i) + ((h << 5) - h);
    return `hsl(${Math.abs(h) % 360}, 60%, 42%)`;
  }

  // Build 1–2 character initials from a display name or email
  function _initials(name) {
    if (!name) return '?';
    const parts = name.trim().split(/[\s_@.]+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return name[0].toUpperCase();
  }

  /**
   * Build an inline SVG avatar circle with coloured background + initials.
   * Returns a data-URI src so it works without network calls.
   */
  function buildAvatarSvg(name, sizePx) {
    sizePx = sizePx || 28;
    const bg    = _nameToHsl(name || '?');
    const chars = _initials(name);
    const fs    = Math.round(sizePx * 0.42);
    const svg   = `<svg xmlns='http://www.w3.org/2000/svg' width='${sizePx}' height='${sizePx}' viewBox='0 0 ${sizePx} ${sizePx}'>`
      + `<circle cx='${sizePx/2}' cy='${sizePx/2}' r='${sizePx/2}' fill='${bg}'/>`
      + `<text x='50%' y='50%' dominant-baseline='central' text-anchor='middle' `
      + `font-family='Inter,Outfit,sans-serif' font-weight='700' font-size='${fs}' fill='#ffffff'>${chars}</text>`
      + `</svg>`;
    return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
  }

  /**
   * Replace the icon inside a nav pill's avatar circle with a real initials image.
   * Targets the first .rounded-full.flex child of the pill container.
   *
   * @param {string} navUserId  - The ID of the text span (e.g. "nav-username")
   * @param {string} avatarSrc  - data-URI from buildAvatarSvg
   * @param {string} displayName
   */
  function _injectNavAvatar(navUserId, avatarSrc, displayName) {
    const textEl = document.getElementById(navUserId);
    if (!textEl) return;
    // The pill is a flex container wrapping [avatar-circle][text-div]
    // Walk up at most 3 levels to find the pill
    let pill = textEl.parentElement;
    for (let i = 0; i < 3 && pill; i++) {
      const circle = pill.querySelector('.rounded-full.flex');
      if (circle && !circle.dataset.avatarSet) {
        while (circle.firstChild) circle.removeChild(circle.firstChild);
        const img = document.createElement('img');
        img.src = avatarSrc;
        img.alt = displayName;
        img.width = 28;
        img.height = 28;
        img.className = 'w-full h-full rounded-full object-cover';
        img.setAttribute('aria-hidden', 'true');
        circle.appendChild(img);
        circle.dataset.avatarSet = '1';
        return;
      }
      pill = pill.parentElement;
    }
  }

  /**
   * Hydrate all user identity slots on the current page.
   * Safe to call multiple times — idempotent after first successful run.
   */
  function hydrate() {
    // Pull user data from AppState first, then session/localStorage fallback
    let user = null;
    try {
      const st = window.AppState;
      if (st && st.user) { user = st.user; }
      if (!user) {
        const raw = sessionStorage.getItem('airisdrop_user') || localStorage.getItem('airisdrop_user');
        if (raw) user = JSON.parse(raw);
      }
    } catch (_) {}

    if (!user) return; // Not authenticated — leave placeholders

    const displayName = user.username
      || user.displayName
      || (user.email ? user.email.split('@')[0] : null)
      || 'User';

    const email     = user.email      || '';
    const avatarSrc = buildAvatarSvg(displayName, 28);
    const avatarLg  = buildAvatarSvg(displayName, 112); // profile page large avatar

    // ── Text slots ────────────────────────────────────────────────────────
    const textIds = [
      'nav-username', 'dashboard-nav-user', 'profile-nav-user',
      'sender-nav-user', 'rx-nav-user', 'hand-reg-nav-user',
      'user-name', 'profile-display-name',
    ];
    textIds.forEach(function(id) {
      const el = document.getElementById(id);
      if (el && el.textContent !== displayName) el.textContent = displayName;
    });

    // profile-username → @handle
    const unEl = document.getElementById('profile-username');
    if (unEl) unEl.textContent = `@${displayName.toLowerCase().replace(/\s+/g, '_')}`;

    // profile-email
    const emailEl = document.getElementById('profile-email');
    if (emailEl && email) {
      emailEl.textContent = email;
      emailEl.setAttribute('title', email);
    }

    // ── Nav avatar circles — inject initials SVG into pill ───────────────
    const navTextIds = [
      'nav-username', 'dashboard-nav-user', 'profile-nav-user',
      'sender-nav-user', 'rx-nav-user', 'hand-reg-nav-user',
    ];
    navTextIds.forEach(function(id) {
      _injectNavAvatar(id, avatarSrc, displayName);
    });

    // ── Large profile avatar (profile.html) — target by explicit ID ──────
    const largeCircle = document.getElementById('profile-avatar-circle');
    if (largeCircle && !largeCircle.dataset.avatarSet) {
      while (largeCircle.firstChild) largeCircle.removeChild(largeCircle.firstChild);
      const img = document.createElement('img');
      img.src = avatarLg;
      img.alt = displayName;
      img.width = 112;
      img.height = 112;
      img.className = 'w-full h-full object-cover rounded-full';
      img.setAttribute('aria-hidden', 'true');
      largeCircle.appendChild(img);
      largeCircle.dataset.avatarSet = '1';
    }
  }

  // Expose globally
  global.UserProfile = { hydrate: hydrate, buildAvatarSvg: buildAvatarSvg, _initials: _initials };

  // Auto-hydrate at DOMContentLoaded and again 1.5s later (after auth resolves)
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() {
      hydrate();
      setTimeout(hydrate, 1500);
    });
  } else {
    hydrate();
    setTimeout(hydrate, 1500);
  }

  // Re-hydrate whenever AppState changes (triggered by app.v8.js login event)
  window.addEventListener('airisdrop_auth_ready', hydrate);

})(typeof window !== 'undefined' ? window : global);
