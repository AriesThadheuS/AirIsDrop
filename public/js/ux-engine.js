/**
 * ============================================================
 * AirIsDrop — UX Engine  (Level 1 → Level 5)
 * ============================================================
 *
 * Level 1 · Core Navigation & URL Sync
 * Level 2 · Priority Toast Stack & Optimistic UI
 * Level 3 · Hardware Ethics & Non-Destructive Error Handling
 * Level 4 · Cognitive UX — Fitts, Hick, Skeleton, MediaPipe throttle
 * Level 5 · Finite State Machine (FSM) Integrity
 *
 * Non-destructive: never overwrites existing window.showToast,
 * never breaks auth.js / p2p.js / hand-fsm.js / ultrasonic.js.
 * All behaviour is additive — existing code calls these helpers
 * via well-defined globals.
 * ============================================================
 */

(function AirIsDropUXEngine () {
  'use strict';

  // ─────────────────────────────────────────────────────────
  // CONSTANTS
  // ─────────────────────────────────────────────────────────
  const SPRING = 'cubic-bezier(0.16, 1, 0.3, 1)';
  const SPRING_MS = 150;

  // ─────────────────────────────────────────────────────────
  // LEVEL 5 · FINITE STATE MACHINE ─────────────────────────
  // ─────────────────────────────────────────────────────────
  const FSM_STATES = [
    'IDLE',
    'FILE_STAGED',
    'GESTURE_DETECTED',
    'AUDIO_BEACON_EMITTING',
    'WEBRTC_CONNECTED',
    'TRANSFER_COMPLETE',
  ];

  const FSM_META = {
    IDLE:                   { label: 'Idle',             icon: 'radio_button_unchecked', color: '#849495' },
    FILE_STAGED:            { label: 'File Staged',      icon: 'inventory_2',            color: '#00f0ff' },
    GESTURE_DETECTED:       { label: 'Gesture Lock',     icon: 'pan_tool',               color: '#deb7ff' },
    AUDIO_BEACON_EMITTING:  { label: 'Beacon Emitting',  icon: 'graphic_eq',             color: '#00dbe9' },
    WEBRTC_CONNECTED:       { label: 'P2P Connected',    icon: 'hub',                    color: '#7b2cbf' },
    TRANSFER_COMPLETE:      { label: 'Transfer Done',    icon: 'task_alt',               color: '#00ff88' },
  };

  let _currentState = 'IDLE';
  let _stateListeners = [];

  /** Transition to next FSM state (or any named state). */
  function fsmTransition (targetState) {
    if (!FSM_STATES.includes(targetState)) {
      console.warn('[FSM] Unknown state:', targetState);
      return;
    }
    const prev = _currentState;
    _currentState = targetState;
    _renderFSMBar();
    _stateListeners.forEach(fn => fn(targetState, prev));
    console.log(`[FSM] ${prev} → ${targetState}`);
  }

  /** Advance to the next sequential state. */
  function fsmAdvance () {
    const idx = FSM_STATES.indexOf(_currentState);
    if (idx < FSM_STATES.length - 1) fsmTransition(FSM_STATES[idx + 1]);
  }

  function fsmReset () { fsmTransition('IDLE'); }

  function fsmOnChange (fn) { _stateListeners.push(fn); }

  /** Render the FSM status bar (injected into #fsm-bar if present). */
  function _renderFSMBar () {
    const bar = document.getElementById('fsm-bar');
    if (!bar) return;

    bar.innerHTML = FSM_STATES.map((s, i) => {
      const meta    = FSM_META[s];
      const active  = s === _currentState;
      const done    = FSM_STATES.indexOf(_currentState) > i;
      const opacity = done ? '0.55' : active ? '1' : '0.28';
      const border  = active ? `2px solid ${meta.color}` : '1px solid rgba(255,255,255,0.08)';
      const glow    = active ? `0 0 14px ${meta.color}66` : 'none';
      const connector = i < FSM_STATES.length - 1
        ? `<div style="flex:1;height:1px;background:${done ? meta.color : 'rgba(255,255,255,0.1)'};transition:background ${SPRING_MS}ms ${SPRING};margin:0 4px"></div>`
        : '';

      return `
        <div style="display:flex;flex-direction:column;align-items:center;opacity:${opacity};transition:opacity ${SPRING_MS}ms ${SPRING}">
          <div style="width:34px;height:34px;border-radius:50%;border:${border};display:flex;align-items:center;justify-content:center;box-shadow:${glow};background:rgba(11,13,20,0.9);transition:all ${SPRING_MS}ms ${SPRING}">
            <span class="material-symbols-outlined" style="font-size:15px;color:${meta.color}">${meta.icon}</span>
          </div>
          <span style="font-size:9px;font-family:'Outfit',sans-serif;letter-spacing:0.06em;text-transform:uppercase;color:${meta.color};margin-top:4px;white-space:nowrap">${meta.label}</span>
        </div>
        ${connector}
      `;
    }).join('');
  }

  // ─────────────────────────────────────────────────────────
  // LEVEL 2 · PRIORITY TOAST STACK ─────────────────────────
  // ─────────────────────────────────────────────────────────
  /*
   * 4-tier system:
   *   info    → 3000 ms  · cyan border
   *   success → 4000 ms  · green glow
   *   warning → 6000 ms  · amber
   *   error   → persistent (manual dismiss or retry callback)
   * Max 3 toasts visible. 4th+ waits in queue.
   */
  const TOAST_CONFIG = {
    info:    { ms: 3000,   icon: 'info',          border: '#00f0ff',  glow: 'rgba(0,240,255,0.25)'   },
    success: { ms: 4000,   icon: 'check_circle',  border: '#00ff88',  glow: 'rgba(0,255,136,0.30)'   },
    warning: { ms: 6000,   icon: 'warning',       border: '#f59e0b',  glow: 'rgba(245,158,11,0.25)'  },
    error:   { ms: null,   icon: 'error_outline',  border: '#ff4d6d',  glow: 'rgba(255,77,109,0.25)'  },
  };
  const MAX_VISIBLE = 3;
  let _toastQueue   = [];
  let _toastVisible = [];

  function toast (msg, type = 'info', retryFn = null) {
    const cfg = TOAST_CONFIG[type] || TOAST_CONFIG.info;
    const id  = 'toast-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    const entry = { id, msg, type, cfg, retryFn };

    if (_toastVisible.length >= MAX_VISIBLE) {
      _toastQueue.push(entry);
      return id;
    }
    _showToast(entry);
    return id;
  }

  function _showToast (entry) {
    const root = document.getElementById('toast-root');
    if (!root) return;
    _toastVisible.push(entry.id);

    const el = document.createElement('div');
    el.id = entry.id;
    el.setAttribute('role', 'alert');
    el.setAttribute('aria-live', 'assertive');
    el.style.cssText = `
      display:flex;align-items:flex-start;gap:10px;
      padding:13px 16px;border-radius:12px;
      background:rgba(10,14,28,0.94);
      border:1px solid ${entry.cfg.border};
      box-shadow:0 0 18px ${entry.cfg.glow},0 8px 24px rgba(0,0,0,0.55);
      backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);
      font-family:'Inter',sans-serif;font-size:13px;color:#e2e2ec;
      max-width:380px;width:100%;pointer-events:auto;
      opacity:0;transform:translateY(12px) scale(0.96);
      transition:opacity ${SPRING_MS}ms ${SPRING},transform ${SPRING_MS}ms ${SPRING};
    `;

    // P0-2 FIX (DOM-XSS): build the toast entirely via createElement/textContent.
    // entry.msg carries user- and server-influenced strings (crafted filenames,
    // server error messages) — it must NEVER be interpolated into innerHTML.
    const icon = document.createElement('span');
    icon.className = 'material-symbols-outlined';
    icon.style.cssText = `font-size:18px;color:${entry.cfg.border};flex-shrink:0;margin-top:1px`;
    icon.textContent = String(entry.cfg.icon || 'info');

    const msg = document.createElement('span');
    msg.style.cssText = 'flex:1;line-height:1.5';
    msg.textContent = entry.msg == null ? '' : String(entry.msg);

    el.appendChild(icon);
    el.appendChild(msg);

    if (entry.retryFn) {
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.textContent = 'Retry';
      retryBtn.style.cssText = 'margin-left:auto;background:rgba(255,77,109,0.12);border:1px solid rgba(255,77,109,0.4);color:#ff4d6d;border-radius:6px;padding:3px 10px;font-size:11px;cursor:pointer;font-weight:700;letter-spacing:0.05em;text-transform:uppercase';
      retryBtn.addEventListener('click', () => window.__uxToastRetry(entry.id));
      el.appendChild(retryBtn);
    }

    const dismissBtnEl = document.createElement('button');
    dismissBtnEl.type = 'button';
    dismissBtnEl.setAttribute('aria-label', 'Dismiss');
    dismissBtnEl.style.cssText = 'background:none;border:none;cursor:pointer;color:rgba(255,255,255,0.35);padding:2px;margin-left:auto;flex-shrink:0';
    const dismissIcon = document.createElement('span');
    dismissIcon.className = 'material-symbols-outlined';
    dismissIcon.style.fontSize = '16px';
    dismissIcon.textContent = 'close';
    dismissBtnEl.appendChild(dismissIcon);
    dismissBtnEl.addEventListener('click', () => _dismissToast(entry.id));
    el.appendChild(dismissBtnEl);

    root.appendChild(el);
    // Animate in
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        el.style.opacity = '1';
        el.style.transform = 'translateY(0) scale(1)';
      });
    });

    // Store retry fn
    if (entry.retryFn) window.__uxRetryMap = window.__uxRetryMap || {};
    if (entry.retryFn) window.__uxRetryMap[entry.id] = entry.retryFn;

    // Auto-dismiss
    if (entry.cfg.ms) {
      setTimeout(() => _dismissToast(entry.id), entry.cfg.ms);
    }
  }

  function _dismissToast (id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.style.opacity = '0';
    el.style.transform = 'translateY(8px) scale(0.95)';
    setTimeout(() => {
      el.remove();
      _toastVisible = _toastVisible.filter(v => v !== id);
      // Pull next from queue
      if (_toastQueue.length > 0 && _toastVisible.length < MAX_VISIBLE) {
        _showToast(_toastQueue.shift());
      }
    }, SPRING_MS + 50);
  }

  window.__uxDismissToast = _dismissToast;
  window.__uxToastRetry   = function (id) {
    const fn = (window.__uxRetryMap || {})[id];
    if (typeof fn === 'function') { _dismissToast(id); fn(); }
  };

  // ── Optimistic UI ─────────────────────────────────────────
  /**
   * Run an async operation with optimistic feedback.
   * Immediately shows success state, rolls back on failure.
   *
   * @param {object} opts
   *   .action()            — async fn that returns promise
   *   .optimisticFn()      — called immediately
   *   .rollbackFn()        — called if action rejects
   *   .successMsg          — toast on success
   *   .errorMsg            — toast on failure
   */
  function optimistic ({ action, optimisticFn, rollbackFn, successMsg, errorMsg }) {
    if (optimisticFn) optimisticFn();
    action()
      .then(() => { if (successMsg) toast(successMsg, 'success'); })
      .catch(err => {
        if (rollbackFn) rollbackFn();
        const msg = errorMsg || (err && err.message) || 'Action failed';
        toast(msg, 'error', () => optimistic({ action, optimisticFn, rollbackFn, successMsg, errorMsg }));
      });
  }

  // ─────────────────────────────────────────────────────────
  // LEVEL 1 · URL SYNC & DEEP LINKING ──────────────────────
  // ─────────────────────────────────────────────────────────
  /**
   * Sync a key=value pair into the URL query string without
   * triggering a navigation. Survives F5 reload.
   */
  function urlSet (key, value) {
    const u = new URL(window.location.href);
    if (value === null || value === undefined || value === '') {
      u.searchParams.delete(key);
    } else {
      u.searchParams.set(key, value);
    }
    window.history.replaceState(null, '', u.toString());
  }

  function urlGet (key) {
    return new URL(window.location.href).searchParams.get(key);
  }

  /** Restore UI state from URL params on page load. */
  function urlRestore (handlers) {
    // handlers is a map of { paramKey: callbackFn(value) }
    const u = new URL(window.location.href);
    u.searchParams.forEach((value, key) => {
      if (handlers[key]) handlers[key](value);
    });
    // Restore hash-based tab
    if (window.location.hash) {
      const tabId = window.location.hash.slice(1);
      const tab   = document.getElementById(tabId);
      if (tab) tab.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  // ─────────────────────────────────────────────────────────
  // LEVEL 1 · COMMAND PALETTE (Cmd+K / Ctrl+K) ─────────────
  // ─────────────────────────────────────────────────────────
  const PALETTE_COMMANDS = [
    { id: 'go-home',      label: 'Go to Dashboard',       icon: 'home',          action: () => { window.location.href = 'home.html'; } },
    { id: 'go-sender',    label: 'Open Sender Studio',    icon: 'upload',        action: () => { window.location.href = 'sender.html'; } },
    { id: 'go-receiver',  label: 'Open Receiver Radar',   icon: 'radar',         action: () => { window.location.href = 'receiver.html'; } },
    { id: 'go-bio',       label: 'Hand Registration',     icon: 'fingerprint',   action: () => { window.location.href = 'hand-registration.html'; } },
    { id: 'go-profile',   label: 'My Profile',            icon: 'person',        action: () => { window.location.href = 'profile.html'; } },
    { id: 'toggle-cam',   label: 'Toggle Camera (Space)', icon: 'videocam',      action: () => { window.__uxToggleCam && window.__uxToggleCam(); } },
    { id: 'logout',       label: 'Logout',                icon: 'logout',        action: () => { window.clearAuth && window.clearAuth(); window.location.href = 'landingpage.html'; } },
  ];

  let _paletteOpen = false;

  function _buildPalette () {
    if (document.getElementById('ux-palette')) return;

    // Backdrop
    const backdrop = document.createElement('div');
    backdrop.id = 'ux-palette-backdrop';
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.style.cssText = 'position:fixed;inset:0;z-index:9000;background:rgba(5,5,8,0.72);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);opacity:0;transition:opacity 150ms ease;pointer-events:none';
    document.body.appendChild(backdrop);

    // Panel
    const panel = document.createElement('div');
    panel.id = 'ux-palette';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Command palette');
    panel.style.cssText = `
      position:fixed;top:18%;left:50%;transform:translateX(-50%) translateY(-16px) scale(0.97);
      z-index:9001;width:min(560px,92vw);
      background:rgba(16,20,34,0.95);
      border:1px solid rgba(0,240,255,0.35);
      border-radius:16px;
      box-shadow:0 0 50px rgba(0,240,255,0.18),0 24px 64px rgba(0,0,0,0.75);
      backdrop-filter:blur(32px);-webkit-backdrop-filter:blur(32px);
      opacity:0;pointer-events:none;
      transition:opacity 150ms ${SPRING},transform 150ms ${SPRING};
      overflow:hidden;
    `;

    panel.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid rgba(0,240,255,0.12)">
        <span class="material-symbols-outlined" style="font-size:18px;color:rgba(0,240,255,0.6)">search</span>
        <input id="ux-palette-input" type="text" placeholder="Type a command…" autocomplete="off" spellcheck="false"
          style="flex:1;background:none;border:none;outline:none;color:#e2e2ec;font-family:'Inter',sans-serif;font-size:15px;caret-color:#00f0ff"
          aria-label="Command search">
        <kbd style="font-size:11px;color:rgba(255,255,255,0.3);background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);border-radius:4px;padding:2px 6px">Esc</kbd>
      </div>
      <ul id="ux-palette-list" role="listbox" style="list-style:none;margin:0;padding:6px 0;max-height:320px;overflow-y:auto"></ul>
      <div style="padding:8px 16px;border-top:1px solid rgba(0,240,255,0.08);display:flex;gap:16px;font-size:10px;color:rgba(255,255,255,0.25);font-family:'Outfit',sans-serif;letter-spacing:0.06em">
        <span>↑↓ navigate</span><span>↵ select</span><span>Esc close</span>
      </div>
    `;
    document.body.appendChild(panel);

    _renderPaletteList(PALETTE_COMMANDS);

    document.getElementById('ux-palette-input').addEventListener('input', function () {
      const q = this.value.toLowerCase().trim();
      const filtered = q ? PALETTE_COMMANDS.filter(c => c.label.toLowerCase().includes(q)) : PALETTE_COMMANDS;
      _renderPaletteList(filtered);
    });

    // Keyboard nav inside palette
    document.getElementById('ux-palette-input').addEventListener('keydown', function (e) {
      const items = document.querySelectorAll('#ux-palette-list li[data-cmd]');
      const active = document.querySelector('#ux-palette-list li[aria-selected="true"]');
      let idx = Array.from(items).indexOf(active);
      if (e.key === 'ArrowDown') { e.preventDefault(); idx = Math.min(idx + 1, items.length - 1); }
      if (e.key === 'ArrowUp')   { e.preventDefault(); idx = Math.max(idx - 1, 0); }
      if (e.key === 'Enter'  && active) { e.preventDefault(); active.click(); }
      items.forEach((it, i) => it.setAttribute('aria-selected', i === idx ? 'true' : 'false'));
    });

    backdrop.addEventListener('click', _closePalette);
  }

  function _renderPaletteList (commands) {
    const ul = document.getElementById('ux-palette-list');
    if (!ul) return;
    ul.innerHTML = commands.map((c, i) => `
      <li data-cmd="${c.id}" role="option" aria-selected="${i === 0 ? 'true' : 'false'}"
        style="display:flex;align-items:center;gap:12px;padding:10px 16px;cursor:pointer;border-radius:8px;margin:0 6px;transition:background 100ms ease"
        onmouseenter="this.setAttribute('aria-selected','true');document.querySelectorAll('#ux-palette-list li').forEach(x=>x!==this&&x.setAttribute('aria-selected','false'))"
        onclick="window.__uxPaletteRun('${c.id}')">
        <span class="material-symbols-outlined" style="font-size:18px;color:rgba(0,240,255,0.7)">${c.icon}</span>
        <span style="font-family:'Inter',sans-serif;font-size:13px;color:#e2e2ec">${c.label}</span>
      </li>
    `).join('');

    // Hover styling via CSS injection (once)
    if (!document.getElementById('ux-palette-style')) {
      const s = document.createElement('style');
      s.id = 'ux-palette-style';
      s.textContent = `
        #ux-palette-list li[aria-selected="true"] { background: rgba(0,240,255,0.08); }
        #ux-palette-list li:active { background: rgba(0,240,255,0.14); }
        #ux-palette-input::placeholder { color: rgba(255,255,255,0.28); }
      `;
      document.head.appendChild(s);
    }
  }

  window.__uxPaletteRun = function (id) {
    const cmd = PALETTE_COMMANDS.find(c => c.id === id);
    if (cmd) { _closePalette(); cmd.action(); }
  };

  function _openPalette () {
    _buildPalette();
    _paletteOpen = true;
    const panel    = document.getElementById('ux-palette');
    const backdrop = document.getElementById('ux-palette-backdrop');
    if (!panel || !backdrop) return;
    panel.style.pointerEvents    = 'auto';
    backdrop.style.pointerEvents = 'auto';
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        panel.style.opacity    = '1';
        panel.style.transform  = 'translateX(-50%) translateY(0) scale(1)';
        backdrop.style.opacity = '1';
      });
    });
    setTimeout(() => {
      const inp = document.getElementById('ux-palette-input');
      if (inp) { inp.value = ''; inp.focus(); }
      _renderPaletteList(PALETTE_COMMANDS);
    }, 60);
  }

  function _closePalette () {
    _paletteOpen = false;
    const panel    = document.getElementById('ux-palette');
    const backdrop = document.getElementById('ux-palette-backdrop');
    if (!panel || !backdrop) return;
    panel.style.opacity    = '0';
    panel.style.transform  = 'translateX(-50%) translateY(-10px) scale(0.97)';
    backdrop.style.opacity = '0';
    setTimeout(() => {
      panel.style.pointerEvents    = 'none';
      backdrop.style.pointerEvents = 'none';
    }, SPRING_MS + 20);
  }

  // Global keyboard bindings
  document.addEventListener('keydown', function (e) {
    // Cmd+K / Ctrl+K → palette
    if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
      e.preventDefault();
      _paletteOpen ? _closePalette() : _openPalette();
      return;
    }
    // Esc → close palette / dismiss top modal
    if (e.key === 'Escape') {
      if (_paletteOpen) { _closePalette(); return; }
      // Dismiss topmost toast
      const lastToast = _toastVisible[_toastVisible.length - 1];
      if (lastToast) _dismissToast(lastToast);
    }
    // Space → toggle camera (only when not in an input)
    if (e.key === ' ' && document.activeElement.tagName === 'BODY') {
      e.preventDefault();
      if (typeof window.__uxToggleCam === 'function') window.__uxToggleCam();
    }
  });

  // ─────────────────────────────────────────────────────────
  // LEVEL 3 · HARDWARE INDICATOR DOT ───────────────────────
  // ─────────────────────────────────────────────────────────
  /**
   * Pulsing red dot on top border when cam/mic is active.
   * Call mediaIndicator.set('cam', true) / ('mic', true).
   */
  const _mediaState = { cam: false, mic: false };

  function _ensureIndicatorDot () {
    if (document.getElementById('ux-media-indicator')) return;
    const dot = document.createElement('div');
    dot.id = 'ux-media-indicator';
    dot.setAttribute('aria-hidden', 'true');
    dot.setAttribute('title', 'Hardware stream active');
    dot.style.cssText = `
      position:fixed;top:6px;left:50%;transform:translateX(-50%);
      z-index:9999;display:flex;align-items:center;gap:6px;
      padding:4px 12px;border-radius:999px;
      background:rgba(10,14,28,0.88);
      border:1px solid rgba(255,77,77,0.5);
      box-shadow:0 0 14px rgba(255,77,77,0.35);
      backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
      opacity:0;transition:opacity 250ms ease;pointer-events:none;
      font-family:'Outfit',sans-serif;font-size:10px;
      letter-spacing:0.08em;text-transform:uppercase;color:#ff9a9a;
    `;
    const pulseDot = document.createElement('span');
    pulseDot.style.cssText = 'width:7px;height:7px;border-radius:50%;background:#ff4d4d;box-shadow:0 0 8px #ff4d4d;animation:ux-pulse-red 1.4s ease-in-out infinite';
    const mediaLabel = document.createElement('span');
    mediaLabel.id = 'ux-media-label';
    mediaLabel.textContent = 'Cam Active';
    dot.appendChild(pulseDot);
    dot.appendChild(mediaLabel);
    document.body.appendChild(dot);

    // Inject keyframe once
    if (!document.getElementById('ux-media-style')) {
      const s = document.createElement('style');
      s.id = 'ux-media-style';
      s.textContent = `
        @keyframes ux-pulse-red {
          0%,100%{opacity:1;transform:scale(1)}
          50%{opacity:0.5;transform:scale(0.78)}
        }
        @keyframes ux-skeleton-shimmer {
          0%{background-position:-400px 0}
          100%{background-position:400px 0}
        }
        .ux-skeleton {
          background:linear-gradient(90deg,rgba(255,255,255,0.04) 25%,rgba(255,255,255,0.09) 50%,rgba(255,255,255,0.04) 75%);
          background-size:400px 100%;
          animation:ux-skeleton-shimmer 1.4s ease-in-out infinite;
          border-radius:6px;
        }
        @keyframes ux-slide-down {
          from{opacity:0;transform:translateY(-8px)}
          to{opacity:1;transform:translateY(0)}
        }
        .ux-step-panel[data-active="true"] {
          animation:ux-slide-down 200ms cubic-bezier(0.16,1,0.3,1) both;
        }
      `;
      document.head.appendChild(s);
    }
  }

  const mediaIndicator = {
    set (device, active) {
      _mediaState[device] = active;
      _ensureIndicatorDot();
      const dot   = document.getElementById('ux-media-indicator');
      const label = document.getElementById('ux-media-label');
      const any   = _mediaState.cam || _mediaState.mic;

      if (!dot) return;
      dot.style.opacity = any ? '1' : '0';
      dot.style.pointerEvents = any ? 'auto' : 'none';

      if (label) {
        const parts = [];
        if (_mediaState.cam) parts.push('Cam');
        if (_mediaState.mic) parts.push('Mic');
        label.textContent = parts.join(' + ') + ' Active';
      }
    },
  };

  // Patch getUserMedia to auto-update indicator
  const _origGetUserMedia = navigator.mediaDevices && navigator.mediaDevices.getUserMedia
    ? navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    : null;

  if (_origGetUserMedia) {
    navigator.mediaDevices.getUserMedia = async function (constraints) {
      const stream = await _origGetUserMedia(constraints);
      if (constraints.video) mediaIndicator.set('cam', true);
      if (constraints.audio) mediaIndicator.set('mic', true);

      // Auto-clear when all tracks end
      stream.getTracks().forEach(track => {
        track.addEventListener('ended', () => {
          const stillCam = stream.getVideoTracks().some(t => t.readyState === 'live');
          const stillMic = stream.getAudioTracks().some(t => t.readyState === 'live');
          mediaIndicator.set('cam', stillCam);
          mediaIndicator.set('mic', stillMic);
        });
      });

      return stream;
    };
  }

  // ─────────────────────────────────────────────────────────
  // LEVEL 3 · PERMISSION FALLBACK + NO DEAD-ENDS ───────────
  // ─────────────────────────────────────────────────────────
  /**
   * Call this instead of raw getUserMedia in gesture pages.
   * Falls back to PIN pair mode on denial instead of crashing.
   */
  async function requestCamera ({ onStream, onDenied, onError }) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
      });
      if (onStream) onStream(stream);
    } catch (err) {
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        toast('Camera access denied — switched to PIN pair mode', 'warning');
        if (onDenied) onDenied();
      } else {
        toast(`Camera error: ${err.message}`, 'error', () => requestCamera({ onStream, onDenied, onError }));
        if (onError) onError(err);
      }
    }
  }

  async function requestMic ({ onStream, onDenied, onError }) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (onStream) onStream(stream);
    } catch (err) {
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        toast('Microphone access denied — manual session entry required', 'warning');
        if (onDenied) onDenied();
      } else {
        toast(`Microphone error: ${err.message}`, 'error', () => requestMic({ onStream, onDenied, onError }));
        if (onError) onError(err);
      }
    }
  }

  /** Inject a "no dead end" error recovery panel into a container. */
  function showErrorRecovery (containerId, message, { retryFn, homeFn } = {}) {
    const el = document.getElementById(containerId);
    if (!el) return;
    // XSS-SAFE: the template below interpolates only internal constants and
    // sanitized container ids. The caller-supplied `message` is deliberately
    // NOT interpolated — it is written afterwards via textContent.
    const safeId = String(containerId).replace(/[^A-Za-z0-9_-]/g, '');
    el.innerHTML = `
      <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:40px 24px;text-align:center;min-height:220px">
        <span class="material-symbols-outlined" style="font-size:42px;color:#ff4d6d;filter:drop-shadow(0 0 12px rgba(255,77,109,0.5))">error_outline</span>
        <p data-ux-error-message style="font-family:'Inter',sans-serif;font-size:14px;color:#b9cacb;max-width:320px;line-height:1.6"></p>
        <div style="display:flex;gap:12px;flex-wrap:wrap;justify-content:center">
          ${retryFn ? `<button onclick="window.__uxErrRetry_${safeId}()" style="display:flex;align-items:center;gap:6px;padding:10px 22px;border-radius:8px;background:rgba(0,240,255,0.08);border:1px solid rgba(0,240,255,0.35);color:#00f0ff;font-weight:700;font-size:12px;letter-spacing:0.06em;text-transform:uppercase;cursor:pointer">
            <span class="material-symbols-outlined" style="font-size:16px">refresh</span>Retry Session
          </button>` : ''}
          <button onclick="window.location.href='home.html'" style="display:flex;align-items:center;gap:6px;padding:10px 22px;border-radius:8px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.12);color:#b9cacb;font-weight:600;font-size:12px;letter-spacing:0.06em;text-transform:uppercase;cursor:pointer">
            <span class="material-symbols-outlined" style="font-size:16px">home</span>Back to Home
          </button>
        </div>
      </div>
    `;
    const msgEl = el.querySelector('[data-ux-error-message]');
    if (msgEl) msgEl.textContent = String(message ?? '');
    if (retryFn) window[`__uxErrRetry_${safeId}`] = retryFn;
  }

  // ─────────────────────────────────────────────────────────
  // LEVEL 4 · SKELETON SCREENS ──────────────────────────────
  // ─────────────────────────────────────────────────────────
  /**
   * Replace an element's content with shimmer skeleton blocks.
   * Call skeleton.restore(id) to swap real content back in.
   */
  const _skeletonStore = {};

  const skeleton = {
    show (containerId, rows = 3) {
      const el = document.getElementById(containerId);
      if (!el) return;
      _skeletonStore[containerId] = el.innerHTML;
      el.innerHTML = Array(rows).fill(0).map((_, i) => `
        <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:${i < rows-1 ? '16' : '0'}px">
          <div class="ux-skeleton" style="height:14px;width:${60 + (i % 3) * 15}%;opacity:0.7"></div>
          <div class="ux-skeleton" style="height:10px;width:${40 + (i % 2) * 25}%;opacity:0.45"></div>
        </div>
      `).join('');
    },
    restore (containerId) {
      const el = document.getElementById(containerId);
      if (!el || !_skeletonStore[containerId]) return;
      el.innerHTML = _skeletonStore[containerId];
      delete _skeletonStore[containerId];
    },
    block (containerId, { height = 180, width = '100%' } = {}) {
      const el = document.getElementById(containerId);
      if (!el) return;
      _skeletonStore[containerId] = el.innerHTML;
      el.innerHTML = `<div class="ux-skeleton" style="height:${height}px;width:${width};border-radius:12px"></div>`;
    },
  };

  // ─────────────────────────────────────────────────────────
  // LEVEL 4 · FITTS' LAW — EXPANDED DROPZONES ──────────────
  // ─────────────────────────────────────────────────────────
  /** Wrap a small button/target in an invisible expanded hit area. */
  function expandHitArea (el, padding = 16) {
    if (!el || el.dataset.fittsExpanded) return;
    el.dataset.fittsExpanded = 'true';
    el.style.position = 'relative';

    const overlay = document.createElement('span');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.style.cssText = `
      position:absolute;
      inset:-${padding}px;
      cursor:${getComputedStyle(el).cursor || 'pointer'};
      border-radius:inherit;
      z-index:0;
    `;
    el.appendChild(overlay);
  }

  /** Apply Fitts' law expansion to all dropzones on the page. */
  function applyFitts () {
    // Expand dropzone click area
    document.querySelectorAll('#dropzone, [data-fitts]').forEach(el => {
      expandHitArea(el, 24);
    });

    // Enlarge transmit/receive CTA buttons minimum touch target (48×48px per WCAG 2.5.5)
    document.querySelectorAll('#btn-transmit, #btn-receive, #btn-save-biometrics, #btn-login, #btn-signup').forEach(btn => {
      const rect = btn.getBoundingClientRect();
      if (rect.height < 44) btn.style.minHeight = '44px';
      if (rect.width  < 44) btn.style.minWidth  = '44px';
    });
  }

  // ─────────────────────────────────────────────────────────
  // LEVEL 4 · HICK'S LAW — PROGRESSIVE STEP DISCLOSURE ─────
  // ─────────────────────────────────────────────────────────
  /**
   * Usage: stepFlow.init(['step-1','step-2','step-3'])
   *        stepFlow.advance()   — shows next step
   *        stepFlow.goTo(idx)   — jump to specific step
   */
  const stepFlow = {
    _steps: [],
    _current: 0,
    init (stepIds) {
      this._steps   = stepIds;
      this._current = 0;
      this._render();
    },
    _render () {
      this._steps.forEach((id, i) => {
        const el = document.getElementById(id);
        if (!el) return;
        const isActive = i === this._current;
        el.setAttribute('data-active', isActive ? 'true' : 'false');
        el.style.display = isActive ? '' : 'none';
        if (isActive) el.classList.add('ux-step-panel');
      });
    },
    advance () {
      if (this._current < this._steps.length - 1) {
        this._current++;
        this._render();
      }
    },
    goTo (idx) {
      this._current = Math.max(0, Math.min(idx, this._steps.length - 1));
      this._render();
    },
    current () { return this._current; },
  };

  // ─────────────────────────────────────────────────────────
  // LEVEL 4 · MEDIAPIPE FRAME THROTTLE ─────────────────────
  // ─────────────────────────────────────────────────────────
  /**
   * Wrap any hand-detection callback so it fires at most every
   * 30 ms (≈33 fps) regardless of rAF rate — prevents CPU spike
   * at 60fps when running MediaPipe.
   */
  function throttleFrame (fn, intervalMs = 30) {
    let last = 0;
    return function (...args) {
      const now = performance.now();
      if (now - last >= intervalMs) {
        last = now;
        return fn.apply(this, args);
      }
    };
  }

  // Patch window.onHandResults if hand-fsm.js exposes it
  const _patchHandFSM = () => {
    if (typeof window.onHandResults === 'function' && !window.onHandResults.__throttled) {
      window.onHandResults = throttleFrame(window.onHandResults, 30);
      window.onHandResults.__throttled = true;
      console.log('[UX] MediaPipe onHandResults throttled to 30ms');
    }
  };
  // Retry patch after scripts load
  document.addEventListener('DOMContentLoaded', () => {
    _patchHandFSM();
    setTimeout(_patchHandFSM, 500);
  });

  // ─────────────────────────────────────────────────────────
  // CAMERA TOGGLE (bound to Space key) ─────────────────────
  // ─────────────────────────────────────────────────────────
  window.__uxToggleCam = function () {
    const vid = document.getElementById('webcam') || document.getElementById('webcam-preview');
    if (!vid) return;

    if (vid.srcObject) {
      // Stop stream
      vid.srcObject.getTracks().forEach(t => t.stop());
      vid.srcObject = null;
      mediaIndicator.set('cam', false);
      toast('Camera deactivated', 'info');
    } else {
      requestCamera({
        onStream: stream => {
          vid.srcObject = stream;
          toast('Camera activated', 'success');
        },
        onDenied: () => {
          // Show PIN fallback
          const pinFallback = document.getElementById('pin-fallback');
          if (pinFallback) pinFallback.style.display = '';
        },
      });
    }
  };

  // ─────────────────────────────────────────────────────────
  // INIT ON DOM READY ───────────────────────────────────────
  // ─────────────────────────────────────────────────────────
  document.addEventListener('DOMContentLoaded', () => {
    _ensureIndicatorDot();
    applyFitts();
    _renderFSMBar();

    // Show Cmd+K hint on landing/home for discoverability
    const page = window.location.pathname.split('/').pop().replace('.html','');
    if (page === 'landingpage' || page === 'home' || page === '') {
      setTimeout(() => {
        toast('Press <kbd style="background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.15);border-radius:4px;padding:1px 5px;font-family:monospace">Ctrl+K</kbd> to open command palette', 'info', null);
      }, 2200);
    }
  });

  // ─────────────────────────────────────────────────────────
  ﻿    // V10 FE FIX: CSP-safe hamburger nav toggle (replaces inline onclick blocked by CSP script-src-attr)
    (function() {
      var btns = document.querySelectorAll('button[onclick], a[onclick]');
      btns.forEach(function(btn) {
        var oc = btn.getAttribute('onclick') || '';
        if (oc.indexOf('mobile-nav-menu') < 0) return;
        btn.removeAttribute('onclick');
        btn.addEventListener('click', function() {
          var n = document.getElementById('mobile-nav-menu');
          if (n) {
            n.classList.toggle('hidden');
            n.classList.toggle('flex-col');
            n.classList.toggle('absolute');
            n.classList.toggle('top-full');
            n.classList.toggle('left-0');
            n.classList.toggle('right-0');
            n.classList.toggle('bg-surface-container-lowest');
            n.classList.toggle('py-4');
            n.classList.toggle('px-gutter-desktop');
            n.classList.toggle('border-b');
            n.classList.toggle('border-outline-variant/40');
            n.classList.toggle('shadow-xl');
            n.classList.toggle('z-50');
          }
        });
      });
    })();
// PUBLIC API ──────────────────────────────────────────────
  // ─────────────────────────────────────────────────────────
  function initScrollReveals(root = document) {
    const els = Array.from(root.querySelectorAll('.ux-reveal'));
    if (!els.length) return;
    const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || typeof IntersectionObserver !== 'function') {
      els.forEach((el) => el.classList.add('is-visible'));
      return;
    }
    const io = new IntersectionObserver((entries, obs) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) { entry.target.classList.add('is-visible'); obs.unobserve(entry.target); }
      });
    }, { threshold: 0.12 });
    els.forEach((el) => io.observe(el));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => initScrollReveals(), { once: true });
  else initScrollReveals();

  window.UX = {
    // Level 5 — FSM
    fsm: { transition: fsmTransition, advance: fsmAdvance, reset: fsmReset, onChange: fsmOnChange, state: () => _currentState },

    // Level 2 — Toasts & Optimistic UI
    toast,
    optimistic,

    // Level 1 — URL sync
    url: { set: urlSet, get: urlGet, restore: urlRestore },

    // Level 1 — Command palette
    palette: { open: _openPalette, close: _closePalette },

    // Level 3 — Hardware
    mediaIndicator,
    requestCamera,
    requestMic,
    showErrorRecovery,

    // Level 4 — UX
    skeleton,
    stepFlow,
    expandHitArea,
    applyFitts,
    throttleFrame,
    scrollReveals: initScrollReveals,
  };

  // Back-compat: keep window.showToast pointing here so
  // existing inline scripts continue working
  if (typeof window.showToast !== 'function') {
    window.showToast = (msg, type, duration) => {
      const t = type === 'error' ? 'error' : type === 'success' ? 'success' : type === 'warning' ? 'warning' : 'info';
      toast(msg, t);
    };
  }

  console.log('[AirIsDrop] ux-engine.js loaded — UX Levels 1-5 active');

})();

document.addEventListener('click',function(e){var b=e.target&&e.target.closest?e.target.closest('[data-mobile-nav-toggle]'):null;if(!b)return;var id=b.getAttribute('data-mobile-nav-toggle')||'mobile-nav-menu';var n=document.getElementById(id);if(!n)return;n.classList.toggle('hidden');b.setAttribute('aria-expanded',n.classList.contains('hidden')?'false':'true');});
