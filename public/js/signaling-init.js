'use strict';

/**
 * ============================================================
 * AirIsDrop — public/js/signaling-init.js
 * MANDATE 1: Signaling Initialization + MANDATE 4: Zombie Cleanup
 * ============================================================
 *
 * This module is loaded on sender.html and receiver.html BEFORE
 * p2p-encrypted.js. It establishes the Socket.io connection, assigns
 * window._signalingSocket, and wires all WebRTC signaling events.
 *
 * It also implements the pagehide / visibilitychange cleanup that
 * destroys the P2P engine and notifies the peer on navigation,
 * preventing zombie sessions in the MySQL database.
 *
 * LOAD ORDER (in HTML):
 *   <script src="js/auth.js"></script>
 *   <script src="js/signaling-init.js"></script>  ← this file
 *   <script src="js/p2p-encrypted.js"></script>
 *   <script src="js/ux-engine.js"></script>
 *   <script src="js/app.js" defer></script>
 * ============================================================
 */

(function initSignaling() {
  'use strict';

  const SOCKET_PATH = '/ws/signaling';
  const token = sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token') || null;

  if (!token) {
    console.warn('[Signaling] No auth token — signaling not initialized');
    return;
  }

  // Load Socket.io client from jsdelivr CDN (allowed by server.js CSP script-src)
  const script = document.createElement('script');
  script.src = 'https://cdn.jsdelivr.net/npm/socket.io-client@4.7.5/dist/socket.io.min.js';
  script.crossOrigin = 'anonymous';

  // BUG-SRI FIX: added onerror so we surface CDN load failures instead of
  // silently leaving signaling uninitialised with no console message.
  script.onerror = () => {
    console.error('[Signaling] Failed to load Socket.io from CDN — signaling unavailable');
    window.showToast?.('Signaling connection failed. Please refresh.', 'error');
    document.querySelectorAll('[data-requires-signaling]').forEach(btn => {
      btn.setAttribute('disabled', '');
      btn.classList.add('opacity-40', 'cursor-not-allowed');
    });
  };

  script.onload = () => {    // Backend URL — supports runtime override, meta tag, or same-origin (AWS EC2 / local)
    const _signalingBase = (function () {
      if (typeof window.__AIRISDROP_API_BASE !== 'undefined' && window.__AIRISDROP_API_BASE) return window.__AIRISDROP_API_BASE;
      if (typeof window._API_BASE !== 'undefined' && window._API_BASE) return window._API_BASE;
      try {
        const stored = localStorage.getItem('airisdrop_api_base');
        if (stored) return stored.replace(/\/+$/, '');
        const meta = document.querySelector('meta[name="airisdrop-api-base"]')?.getAttribute('content');
        if (meta) return meta.replace(/\/+$/, '');
      } catch (_) {}
      return window.location.origin;
    })();

    // Connect to the /signal namespace (matches server/routes/socketSignaling.js io.of('/signal'))
    const socket = io(`${_signalingBase}/signal`, {
      path:               SOCKET_PATH,
      transports:         ['websocket', 'polling'],
      withCredentials:    true,
      auth:               { token },
      reconnection:       true,
      reconnectionDelay:  1000,
      reconnectionDelayMax: 16000,
      reconnectionAttempts: Infinity,
      timeout:            8000,
    });

    // ── State governance ──
    let _signalingReady = false;
    const _pendingEmits = [];

    socket.on('connect', () => {
      _signalingReady = true;
      window._signalingSocket = socket;
      window._signalingReady  = true;

      // Drain any buffered emits (ICE candidates that arrived before connect)
      while (_pendingEmits.length) {
        const { event, data } = _pendingEmits.shift();
        socket.emit(event, data);
      }

      // Enable signaling-gated buttons
      document.querySelectorAll('[data-requires-signaling]').forEach(btn => {
        btn.removeAttribute('disabled');
        btn.classList.remove('opacity-40', 'cursor-not-allowed');
      });

      // Drain ICE candidate buffer in P2P engine if one exists
      if (window._activeP2PEngine?._drainIceCandidateBuffer) {
        window._activeP2PEngine._drainIceCandidateBuffer();
      }

      const beaconEl = document.getElementById('beacon-status-top');
      if (beaconEl) beaconEl.textContent = 'SIGNALING READY';

      console.info('[Signaling] Connected:', socket.id);
    });

    socket.on('disconnect', (reason) => {
      _signalingReady = false;
      window._signalingReady = false;

      document.querySelectorAll('[data-requires-signaling]').forEach(btn => {
        btn.setAttribute('disabled', '');
        btn.classList.add('opacity-40', 'cursor-not-allowed');
      });

      if (reason !== 'io client disconnect') {
        window.showToast?.('Reconnecting to signaling server…', 'warning');
        window.fsmTransition?.('IDLE');
      }
    });

    // ── WebRTC signaling event handlers ──
    socket.on('grab_active', (detail) => {
      try { window.dispatchEvent(new CustomEvent('grabActive', { detail })); } catch (_) {}
    });

    socket.on('ice_candidates_batch', ({ sessionId, candidates, fromRole }) => {
      if (window._activeP2PEngine) {
        // BUG-A10 FIX: addIceCandidates is async — add .catch() to surface errors
        // rather than leaving an unhandled promise rejection in the browser console.
        Promise.resolve(window._activeP2PEngine.addIceCandidates(candidates))
          .catch(err => console.error('[Signaling] ICE batch error:', err.message));
      }
    });

    socket.on('sdp_offer', ({ sessionId, sdp }) => {
      if (!window._activeP2PEngine) {
        console.warn('[Signaling] sdp_offer received but no active P2P engine');
        return;
      }
      const sid = sessionId || window._activeSessionId || window._activeP2PEngine?._sessionId;
      window._activeP2PEngine.applyOffer(sdp)
        .then(ans => {
          if (socket.connected) {
            socket.emit('sdp_answer', {
              sessionId: sid, sdp: ans,
            });
          }
        })
        .catch(err => {
          // BUG-SDP FIX: old code only logged — peer connection left in broken state.
          // Now: emit error to FSM, clean up engine, and notify UI.
          console.error('[Signaling] applyOffer failed:', err.message);
          window.showToast?.('P2P handshake failed — please retry', 'error');
          if (window._activeP2PEngine) {
            window._activeP2PEngine._emitError?.(err);
            window._destroyActiveEngine?.();
          }
          window.fsmTransition?.('IDLE');
        });
    });

    socket.on('sdp_answer', ({ sdp }) => {
      window._activeP2PEngine?.applyAnswer(sdp)
        .catch(err => {
          // BUG-SDP FIX: same recovery as sdp_offer — FSM reset + engine cleanup.
          console.error('[Signaling] applyAnswer failed:', err.message);
          window.showToast?.('P2P answer failed — please retry', 'error');
          if (window._activeP2PEngine) {
            window._activeP2PEngine._emitError?.(err);
            window._destroyActiveEngine?.();
          }
          window.fsmTransition?.('IDLE');
        });
    });

    socket.on('peer_disconnected', ({ role, sessionId }) => {
      window.showToast?.(`Peer (${role}) disconnected`, 'warning');
      window.fsmTransition?.('IDLE');
      if (window._activeP2PEngine) {
        window._activeP2PEngine.destroy();
        window._activeP2PEngine = null;
        window._activeSessionId = null;
      }
    });

    // ── Receiver presence/range update from server ────────────────────────
    // Fires when: (a) receiver joins a session room the sender is watching,
    // or (b) receiver reports a new ultrasonic SNR → estimated range reading.
    // Server maps SNR → range (m) using the same model as ultrasonic-radar-v6.js.
    socket.on('receiver_presence', (data) => {
      console.info('[Signaling] Receiver presence:', data);
      window.dispatchEvent(new CustomEvent('receiverPresence', { detail: data }));
    });

    socket.on('receiver_range_update', (data) => {
      console.info('[Signaling] Receiver range update:', data);
      window.dispatchEvent(new CustomEvent('receiverRangeUpdate', { detail: data }));
    });

    // ── G5 FIX: PRO window countdown tick / expiry events ─────────────────
    // Server relays these from the sender to all session members.
    // The sender receives its own ticks back (confirms server saw them);
    // receivers use them to show a live countdown on their UI too.
    socket.on('pro_window_tick', (data) => {
      window.dispatchEvent(new CustomEvent('proWindowTick', { detail: data }));
    });

    socket.on('pro_window_expired', (data) => {
      console.info('[Signaling] PRO window expired:', data);
      window.dispatchEvent(new CustomEvent('proWindowExpired', { detail: data }));
    });

    socket.on('transfer_error', ({ sessionId, error }) => {
      console.warn('[Signaling] Peer reported transfer error:', error);
      window.fsmTransition?.('IDLE');
      if (window._activeP2PEngine) {
        window._activeP2PEngine.destroy();
        window._activeP2PEngine = null;
        window._activeSessionId = null;
      }
    });

    // ── EVENT: transfer_complete (receiver → server → sender) ─────────────
    // Fires when the receiver has fully reassembled and downloaded the original
    // file. This is the definitive "DOWNLOAD SUCCESSFUL" signal for the sender —
    // it confirms the receiver actually reconstructed the file, not just that the
    // sender finished sending DataChannel chunks.
    socket.on('transfer_complete', ({ sessionId, stats } = {}) => {
      console.info('[Signaling] Receiver confirmed download complete:', sessionId, stats);

      // Update sender beacon-status with explicit "DOWNLOAD SUCCESSFUL" confirmation
      const beaconEl = document.getElementById('beacon-status-top');
      if (beaconEl) {
        const fileName = stats?.fileName ? `"${stats.fileName}" ` : '';
        beaconEl.textContent = `✅ DOWNLOAD SUCCESSFUL — ${fileName}Receiver confirmed`;
      }

      // Show success toast on the sender side
      const fileName = stats?.fileName || 'file';
      window.showToast?.(
        `✅ Receiver downloaded "${fileName}" successfully — transfer confirmed`,
        'success', 7000
      );

      // Dispatch a custom event so sender.html can remove the grab badge and
      // update any additional UI (plan usage counter, transfer history, etc.)
      window.dispatchEvent(new CustomEvent('transferComplete', {
        detail: { sessionId, stats },
      }));

      // FSM reset
      window.fsmTransition?.('IDLE');
    });

    // ── Emit helper: queues if not connected, sends if connected ──
    // Prevents the ICE candidate race without any caller-side logic.
    window._signalingEmit = function(event, data) {
      if (_signalingReady && socket.connected) {
        socket.emit(event, data);
      } else {
        _pendingEmits.push({ event, data });
      }
    };

    // ── MEMORY LEAK FIX: Safe P2P engine teardown helper ──────────────────
    // Called before creating a new P2PTransferEngineEncrypted instance.
    // Prevents accumulation of detached RTCPeerConnection + IDB ChunkStore
    // objects when the user rapidly toggles between sender/receiver roles.
    // Without this, each toggle leaks ~2 MB (RTCPeerConnection native heap +
    // IDB open handles) — 50 toggles = ~100 MB leaked JS heap.
    window._destroyActiveEngine = function() {
      if (window._activeP2PEngine) {
        try {
          window._activeP2PEngine.destroy();
        } catch (e) {
          console.warn('[Signaling] Engine teardown warning:', e.message);
        }
        window._activeP2PEngine = null;
        window._activeSessionId = null;
        window._transferActive  = false;
        window.fsmTransition?.('IDLE');
        console.info('[Signaling] Previous P2P engine destroyed before new session');
      }
    };

    // ── MANDATE 4: Zombie Session Cleanup on pagehide ──
    window.addEventListener('pagehide', () => {
      // Clear the visibilitychange timer to prevent it firing after page unload
      if (_visTimer) { clearTimeout(_visTimer); _visTimer = null; }

      // Destroy P2P engine BEFORE disconnecting socket so the
      // transfer_error emit can reach the peer before the socket closes.
      if (window._activeP2PEngine) {
        try {
          if (socket.connected) {
            socket.emit('transfer_error', {
              sessionId: window._activeSessionId,
              error: 'Sender navigated away',
            });
          }
          window._activeP2PEngine.destroy();
        } catch (e) {
          console.warn('[Signaling] P2P destroy on pagehide failed:', e.message);
        }
        window._activeP2PEngine = null;
        window._activeSessionId = null;
      }

      socket.disconnect();
      window._signalingSocket = null;
      window._signalingReady  = false;
    }, { once: true });

    // ── MANDATE 4: visibilitychange for mobile (iOS doesn't always fire pagehide) ──
    let _visTimer = null;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && window._activeP2PEngine) {
        window._transferActive = false;
        window.fsmTransition?.('IDLE');
        window.showToast?.('Transfer paused — return to this tab to resume', 'warning');

        // After 30 seconds hidden, destroy the engine — mobile will kill the tab anyway
        _visTimer = setTimeout(() => {
          if (document.visibilityState === 'hidden' && window._activeP2PEngine) {
            window._activeP2PEngine.destroy();
            window._activeP2PEngine = null;
            window._activeSessionId = null;
          }
        }, 30000);
      } else if (document.visibilityState === 'visible') {
        if (_visTimer) { clearTimeout(_visTimer); _visTimer = null; }
        if (socket && socket.disconnected && typeof socket.connect === 'function') {
          socket.connect();
        }
      }
    });
  };

  document.head.appendChild(script);
})();
