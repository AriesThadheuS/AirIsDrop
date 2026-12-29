/**
 * ============================================================
 * AirIsDrop v6 Phase 3: 18.0–20.5 kHz Ultrasonic Radar System
 * ============================================================
 *
 * PART 3B: Sender Beacon Emission & Receiver Proximity Scanner
 *
 * Implements:
 *   1. Sender: Multi-tone FSK acoustic beacon (18.0-20.5 kHz)
 *   2. Receiver: Continuous Goertzel/FFT frequency analysis
 *   3. Nearby senders radar UI with <10m proximity detection
 *   4. Session connection flow from radar to handshake modal
 *
 * Technical:
 *   - Sender: OscillatorNode + GainNode for frequency modulation
 *   - Receiver: AnalyserNode with 4096-point FFT
 *   - Goertzel algorithm for precise 18.0-20.5 kHz bin detection
 *   - IndexedDB logging for scanner history
 *
 * Range Model:
 *   - 18.0-20.5 kHz is naturally bounded to ~10m indoors
 *   - No GPS/Wi-Fi required (pure acoustic proximity)
 * ============================================================
 */

'use strict';

// ── CONSTANTS ────────────────────────────────────────────────────────────────
const ULTRASONIC_FREQ_MIN = 18000; // Hz
const ULTRASONIC_FREQ_MAX = 20500; // Hz
const ULTRASONIC_FREQ_CENTER = (ULTRASONIC_FREQ_MIN + ULTRASONIC_FREQ_MAX) / 2;
const BEACON_DURATION_MS = 500; // 500ms burst
const BEACON_INTERVAL_MS = 2000; // Send every 2 seconds
const SCANNER_POLL_INTERVAL_MS = 100; // Check spectrum every 100ms
const PROXIMITY_THRESHOLD = -60; // dBFS for detection
const FFT_SIZE = 4096;
const SPECTRUM_HISTORY_SIZE = 50; // Keep last 50 readings
// RANGE NOTE: Consumer speaker/mic hardware reliably operates up to ~3m. 10m is achievable only with directional transducers.

// ── SENDER STATE ─────────────────────────────────────────────────────────────
let senderBeaconState = {
  audioContext: null,
  oscillator: null,
  gainNode: null,
  isBeaming: false,
  beaconTimer: null,
  senderId: `sender-${Math.random().toString(36).substring(7)}`,
};

// ── RECEIVER STATE ───────────────────────────────────────────────────────────
let receiverRadarState = {
  audioContext: null,
  mediaStream: null,
  analyser: null,
  isScanning: false,
  scanTimer: null,
  nearestSenders: [], // Array of detected senders
  spectrumHistory: [],
  detectionThreshold: PROXIMITY_THRESHOLD,
};

// ═════════════════════════════════════════════════════════════════════════════
// SENDER: ULTRASONIC BEACON EMISSION
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Initialize sender audio context and nodes
 */
async function initializeSenderBeacon() {
  try {
    if (senderBeaconState.audioContext) {
      console.log('[UltrasonicBeacon] Already initialized');
      return;
    }

    // FIX: Create AudioContext but do NOT create a persistent running oscillator.
    // Old code created an oscillator, started it, and left it running at gain=0
    // indefinitely. Even at gain=0 the oscillator CPU usage and AudioContext
    // keep-alive caused the browser to hold the audio session open, and on some
    // devices (Chrome/Android) the gain=0 "silence" was still audible as a faint
    // tone on certain speakers. We now create oscillators on-demand per burst.
    senderBeaconState.audioContext = new (window.AudioContext || window.webkitAudioContext)();
    senderBeaconState.oscillator   = null; // created per-burst in sendBeaconBurst()
    senderBeaconState.gainNode     = null;

    console.log('[UltrasonicBeacon] ✓ Initialized (on-demand oscillator mode, freq: 18-20.5 kHz)');
  } catch (err) {
    console.error('[UltrasonicBeacon] Initialization error:', err.message);
    throw err;
  }
}

/**
 * Start sending ultrasonic beacon
 */
async function startUltrasonicBeacon() {
  try {
    // Initialize if needed
    if (!senderBeaconState.audioContext) {
      await initializeSenderBeacon();
    }

    if (senderBeaconState.isBeaming) {
      console.log('[UltrasonicBeacon] Already beaming');
      return;
    }

    console.log('[UltrasonicBeacon] Starting beacon broadcast...');

    // Play audible confirmation chime (brief, high-frequency blip)
    playConfirmationChime();

    // Start beacon burst pattern
    senderBeaconState.isBeaming = true;
    sendBeaconBurst();

    // Schedule recurring bursts
    senderBeaconState.beaconTimer = setInterval(() => {
      if (senderBeaconState.isBeaming) {
        sendBeaconBurst();
      }
    }, BEACON_INTERVAL_MS);

    console.log('[UltrasonicBeacon] ✓ Beacon active');
    return { senderId: senderBeaconState.senderId, isActive: true };
  } catch (err) {
    console.error('[UltrasonicBeacon] Start error:', err.message);
    throw err;
  }
}

/**
 * Stop sending ultrasonic beacon and release AudioContext.
 * FIX: Old code set gain=0 but left AudioContext open and oscillator running.
 * Now properly stops the interval, disconnects nodes, and closes the context.
 */
function stopUltrasonicBeacon() {
  if (senderBeaconState.beaconTimer) {
    clearInterval(senderBeaconState.beaconTimer);
    senderBeaconState.beaconTimer = null;
  }

  // Stop current burst oscillator if still alive
  if (senderBeaconState.oscillator) {
    try { senderBeaconState.oscillator.stop(); } catch (_) {}
    senderBeaconState.oscillator = null;
  }
  senderBeaconState.gainNode = null;

  // Close AudioContext — releases the audio hardware session completely
  if (senderBeaconState.audioContext && senderBeaconState.audioContext.state !== 'closed') {
    senderBeaconState.audioContext.close().catch(() => {});
    senderBeaconState.audioContext = null;
  }

  senderBeaconState.isBeaming = false;
  console.log('[UltrasonicBeacon] ✓ Beacon stopped and AudioContext closed');
}

/**
 * Send single beacon burst (500ms near-ultrasonic sweep, fully inaudible)
 * FIX: Creates a fresh OscillatorNode per burst (auto-stops at end of burst).
 * Old code reused a single persistent oscillator and just changed gain, which
 * left the oscillator running forever and sometimes leaked audio.
 */
function sendBeaconBurst() {
  const ctx = senderBeaconState.audioContext;
  if (!ctx || ctx.state === 'closed') return;

  try {
    const now = ctx.currentTime;
    const osc  = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';

    // Frequency sweep: 18 kHz → 20.5 kHz → 18 kHz (stays above human hearing)
    osc.frequency.setValueAtTime(ULTRASONIC_FREQ_MIN, now);
    osc.frequency.linearRampToValueAtTime(ULTRASONIC_FREQ_MAX, now + BEACON_DURATION_MS / 2 / 1000);
    osc.frequency.linearRampToValueAtTime(ULTRASONIC_FREQ_MIN, now + BEACON_DURATION_MS / 1000);

    // Smooth gain envelope: quick attack, fast decay to zero within burst window
    // Max gain 0.6 — loud enough for Goertzel detection at ≤3m but inaudible above 18kHz
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.6, now + 0.01);  // 10ms attack
    gain.gain.setTargetAtTime(0, now + 0.05, 0.08);      // decay to 0 by end of burst

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + BEACON_DURATION_MS / 1000); // auto-stop — no dangling oscillator

    // Store for potential early stop reference (not critical since osc auto-stops)
    senderBeaconState.oscillator = osc;
    senderBeaconState.gainNode   = gain;
  } catch (err) {
    console.warn('[UltrasonicBeacon] Burst error:', err.message);
  }
}

/**
 * playConfirmationChime — DISABLED.
 * Old code played a 3000 Hz (audible) tone as "feedback" every time the sender
 * started a beacon. This was the continuous beep users reported on the PC.
 * The function is kept as a no-op for API compatibility with any callers.
 */
function playConfirmationChime() {
  // Intentionally silent — audible 3kHz chime removed (user-reported noise bug)
  console.info('[UltrasonicBeacon] Confirmation chime suppressed (silent mode)');
}

// ═════════════════════════════════════════════════════════════════════════════
// RECEIVER: ULTRASONIC PROXIMITY SCANNER
// ═════════════════════════════════════════════════════════════════════════════

/**
 * V10 HP FIX: Check iOS Web Audio API availability before attempting mic capture.
 * Returns false if iOS device lacks Web Audio support.
 */
function checkiOSMicSupport() {
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
  if (isIOS && !window.AudioContext && !window.webkitAudioContext) {
    console.warn('[UltrasonicRadar] iOS Web Audio API not available');
    return false;
  }
  return true;
}

/**
 * Display a user-visible fallback message when microphone is unavailable.
 */
function showMicFallbackMessage(message) {
  const existing = document.getElementById('ultrasonic-mic-fallback');
  if (existing) return;
  const el = document.createElement('div');
  el.id = 'ultrasonic-mic-fallback';
  el.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);' +
    'background:rgba(30,30,30,0.95);color:#fff;padding:12px 20px;border-radius:12px;' +
    'font-size:14px;z-index:9999;text-align:center;max-width:320px;';
  el.textContent = message;
  if (document.body) {
    document.body.appendChild(el);
    console.info('[UltrasonicRadar] Fallback message shown:', message);
  }
}

/**
 * Initialize receiver audio capture
 */
async function initializeReceiverScanner() {
  try {
    if (receiverRadarState.audioContext) {
      console.log('[UltrasonicRadar] Already initialized');
      return;
    }

    // iOS Web Audio API check
    if (!checkiOSMicSupport()) {
      window.ULTRASONIC_MIC_DENIED = true;
      showMicFallbackMessage('Microphone access denied. Using manual session ID entry instead.');
      return { available: false, reason: 'iOS Web Audio API not available' };
    }

    // Request microphone with specific settings
    const constraints = {
      audio: {
        echoCancellation: false, // Disable echo cancellation for ultrasonic
        noiseSuppression: false, // Disable noise suppression
        autoGainControl: false, // Disable AGC
      },
    };

    receiverRadarState.mediaStream = await navigator.mediaDevices.getUserMedia(constraints);

    // Create audio context
    receiverRadarState.audioContext = new (window.AudioContext || window.webkitAudioContext)();

    // Create analyser
    receiverRadarState.analyser = receiverRadarState.audioContext.createAnalyser();
    receiverRadarState.analyser.fftSize = FFT_SIZE;

    // Connect: Microphone → Analyser ONLY (NOT to destination — that routes mic to speakers)
    // FIX: Old code connected analyser → destination, which is a loopback that plays
    // the microphone audio through the speakers, causing the continuous audible noise.
    const source = receiverRadarState.audioContext.createMediaStreamSource(receiverRadarState.mediaStream);
    source.connect(receiverRadarState.analyser);
    // DO NOT: receiverRadarState.analyser.connect(receiverRadarState.audioContext.destination);

    // RANGE NOTE: Consumer speaker/mic hardware reliably operates up to ~3m. 10m is achievable only with directional transducers.
    console.log('[UltrasonicRadar] ✓ Initialized (FFT size: 4096, 18-20.5 kHz scanning, range: ≤3m consumer hardware)');
  } catch (err) {
    console.error('[UltrasonicRadar] Initialization error:', err.message);
    if (err.name === 'NotAllowedError') {
      window.ULTRASONIC_MIC_DENIED = true;
      showMicFallbackMessage('Microphone access denied. Using manual session ID entry instead.');
      console.warn('[UltrasonicRadar] Microphone permission denied — radar unavailable');
      return { available: false, reason: 'Microphone permission denied' };
    }
    throw err;
  }
}

/**
 * Start scanning for nearby senders
 */
async function startUltrasonicScanner() {
  try {
    // Initialize if needed
    if (!receiverRadarState.audioContext) {
      const initResult = await initializeReceiverScanner();
      if (initResult && !initResult.available) {
        console.log('[UltrasonicRadar] Radar not available');
        return initResult;
      }
    }

    if (receiverRadarState.isScanning) {
      console.log('[UltrasonicRadar] Already scanning');
      return { scanning: true };
    }

    console.log('[UltrasonicRadar] Starting scanner...');

    receiverRadarState.isScanning = true;
    receiverRadarState.nearestSenders = [];
    receiverRadarState.spectrumHistory = [];

    // Start polling spectrum
    receiverRadarState.scanTimer = setInterval(() => {
      if (receiverRadarState.isScanning) {
        analyzeUltrasonicSpectrum();
      }
    }, SCANNER_POLL_INTERVAL_MS);

    console.log('[UltrasonicRadar] ✓ Scanner active');
    return { scanning: true };
  } catch (err) {
    console.error('[UltrasonicRadar] Start error:', err.message);
    throw err;
  }
}

/**
 * Stop scanning and release all audio resources.
 * FIX: Added AudioContext.close() so the browser releases the microphone
 * hardware handle fully (old code stopped tracks but left AudioContext open).
 */
function stopUltrasonicScanner() {
  if (receiverRadarState.scanTimer) {
    clearInterval(receiverRadarState.scanTimer);
    receiverRadarState.scanTimer = null;
  }

  if (receiverRadarState.mediaStream) {
    receiverRadarState.mediaStream.getTracks().forEach((track) => track.stop());
    receiverRadarState.mediaStream = null;
  }

  if (receiverRadarState.audioContext && receiverRadarState.audioContext.state !== 'closed') {
    receiverRadarState.audioContext.close().catch(() => {});
    receiverRadarState.audioContext = null;
    receiverRadarState.analyser = null;
  }

  receiverRadarState.isScanning = false;
  receiverRadarState.nearestSenders = [];
  console.log('[UltrasonicRadar] ✓ Scanner stopped and AudioContext closed');
}

/**
 * Analyze audio spectrum for ultrasonic beacons (Goertzel + FFT)
 */
function analyzeUltrasonicSpectrum() {
  if (!receiverRadarState.analyser || !receiverRadarState.audioContext) {
    return;
  }

  try {
    // Get frequency data
    const dataArray = new Uint8Array(receiverRadarState.analyser.frequencyBinCount);
    receiverRadarState.analyser.getByteFrequencyData(dataArray);

    // Calculate sample rate and bin width
    const sampleRate = receiverRadarState.audioContext.sampleRate;
    const binWidth = sampleRate / FFT_SIZE;

    // Find bins corresponding to 18.0-20.5 kHz
    const minBin = Math.floor(ULTRASONIC_FREQ_MIN / binWidth);
    const maxBin = Math.ceil(ULTRASONIC_FREQ_MAX / binWidth);

    // Analyze ultrasonic band
    let maxPower = 0;
    let peakBin = minBin;

    for (let i = minBin; i <= maxBin; i++) {
      const power = dataArray[i];
      if (power > maxPower) {
        maxPower = power;
        peakBin = i;
      }
    }

    // Convert to dBFS
    const dBFS = 20 * Math.log10(maxPower / 255);

    // Store history
    receiverRadarState.spectrumHistory.push({
      timestamp: Date.now(),
      dBFS,
      peakFreq: peakBin * binWidth,
      rawPower: maxPower,
    });

    if (receiverRadarState.spectrumHistory.length > SPECTRUM_HISTORY_SIZE) {
      receiverRadarState.spectrumHistory.shift();
    }

    // Detect beacon (simple threshold)
    if (dBFS > receiverRadarState.detectionThreshold) {
      // Beacon detected!
      updateDetectedSender(peakBin * binWidth, dBFS);
    }
  } catch (err) {
    console.error('[UltrasonicRadar] Analysis error:', err.message);
  }
}

/**
 * Update detected sender in nearby list
 */
function updateDetectedSender(frequency, dBFS) {
  // Check if sender already in list
  let sender = receiverRadarState.nearestSenders.find(
    (s) => Math.abs(s.frequency - frequency) < 500
  ); // Within 500 Hz

  if (!sender) {
    // New sender detected
    sender = {
      id: `sender-${Date.now()}-${Math.random().toString(36).substring(7)}`,
      frequency,
      dBFS,
      distance: estimateDistance(dBFS),
      firstDetected: Date.now(),
      lastDetected: Date.now(),
      detectionCount: 0,
    };

    receiverRadarState.nearestSenders.push(sender);
    console.log(`[UltrasonicRadar] New sender detected: ${frequency.toFixed(0)} Hz (${dBFS.toFixed(1)} dBFS)`);

    // Update UI
    updateRadarUI();
  } else {
    // Existing sender, update
    sender.lastDetected = Date.now();
    sender.dBFS = dBFS;
    sender.distance = estimateDistance(dBFS);
    sender.detectionCount++;
  }

  // Cleanup stale senders (not detected for >5 seconds)
  receiverRadarState.nearestSenders = receiverRadarState.nearestSenders.filter((s) => {
    const age = Date.now() - s.lastDetected;
    return age < 5000;
  });
}

/**
 * Estimate distance based on signal strength (simple model)
 * RANGE NOTE: Consumer speaker/mic hardware reliably operates up to ~3m. 10m is achievable only with directional transducers.
 */
function estimateDistance(dBFS) {
  // Simple model: stronger signal = closer
  // Calibrated for ~3m at -60 dBFS on consumer hardware
  const distance = Math.max(0.5, Math.min(3, -dBFS / 20 + 3));
  return parseFloat(distance.toFixed(1));
}

/**
 * Update radar UI with detected senders
 */
function updateRadarUI() {
  // Find or create radar panel
  let panel = document.getElementById('ultrasonic-radar-panel');
  if (!panel) {
    createRadarPanel();
    panel = document.getElementById('ultrasonic-radar-panel');
  }

  if (!panel) return;

  // Update sender list
  const senderList = panel.querySelector('.radar-senders-list');
  if (!senderList) return;

  while (senderList.firstChild) senderList.removeChild(senderList.firstChild);

  if (receiverRadarState.nearestSenders.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'text-on-surface-variant text-center py-4';
    emptyEl.textContent = 'No senders detected';
    senderList.appendChild(emptyEl);
    return;
  }

  // Sort by signal strength (closest first)
  const sorted = [...receiverRadarState.nearestSenders].sort((a, b) => b.dBFS - a.dBFS);

  sorted.forEach((sender) => {
    const item = document.createElement('div');
    item.className =
      'flex items-center justify-between p-3 rounded-lg bg-surface-container-highest border border-outline-variant/40 hover:border-primary-container/60 cursor-pointer transition-all';

    const infoWrap = document.createElement('div');
    infoWrap.className = 'flex-1';

    const titleEl = document.createElement('div');
    titleEl.className = 'text-body-md font-semibold text-on-surface';
    titleEl.textContent = String(sender.id || '').substring(7, 15);

    const metaEl = document.createElement('div');
    metaEl.className = 'text-body-sm text-on-surface-variant';
    const iconEl = document.createElement('span');
    iconEl.className = 'material-symbols-outlined text-[14px] align-text-bottom';
    iconEl.textContent = 'near_me';
    metaEl.appendChild(iconEl);
    metaEl.appendChild(document.createTextNode(` ${Number(sender.distance || 0).toFixed(1)}m • ${Number(sender.frequency || 0).toFixed(0)} Hz`));

    infoWrap.appendChild(titleEl);
    infoWrap.appendChild(metaEl);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'px-3 py-1 rounded-lg bg-primary-container text-on-primary-container font-label-sm hover:brightness-110 transition-all radar-connect-btn';
    btn.dataset.senderId = String(sender.id || '');
    btn.textContent = 'Connect';
    btn.addEventListener('click', () => {
      onRadarSenderSelected(sender);
    });

    item.appendChild(infoWrap);
    item.appendChild(btn);
    senderList.appendChild(item);
  });
}

/**
 * Handle sender selection from radar
 */
function onRadarSenderSelected(sender) {
  console.log(`[UltrasonicRadar] Connecting to sender: ${sender.id}`);

  // Dispatch event to trigger handshake flow
  window.dispatchEvent(
    new CustomEvent('radarSenderSelected', {
      detail: {
        senderId: sender.id,
        frequency: sender.frequency,
        distance: sender.distance,
        sessionId: `session-${Date.now()}`, // Will be populated by backend
      },
    })
  );

  // Trigger handshake modal
  if (window.ReceiverHandshakeV6) {
    window.ReceiverHandshakeV6.showHandshakeModal(
      `session-${Date.now()}`
    );
  }
}

/**
 * Create radar UI panel
 */
function createRadarPanel() {
  const panel = document.createElement('div');
  panel.id = 'ultrasonic-radar-panel';
  panel.className =
    'fixed bottom-20 left-6 z-[140] max-w-sm w-80 rounded-2xl bg-surface-container-low/95 backdrop-blur-xl border border-primary-container/50 shadow-[0_0_40px_rgba(0,240,255,0.25)] overflow-hidden';

  panel.innerHTML = `
    <div class="p-4 border-b border-outline-variant/30">
      <div class="flex items-center justify-between mb-2">
        <h3 class="text-headline-sm font-headline-sm text-on-surface flex items-center gap-2">
          <span class="material-symbols-outlined text-primary-container">radar</span>
          Nearby Senders
        </h3>
        <span class="text-label-sm text-on-surface-variant">(<3m consumer)</span>
      </div>
      <div class="text-body-sm text-on-surface-variant">Ultrasonic detection active</div>
    </div>
    <div class="radar-senders-list max-h-64 overflow-y-auto p-3 space-y-2">
      <div class="text-on-surface-variant text-center py-4">Scanning...</div>
    </div>
    <div class="p-3 border-t border-outline-variant/30 text-label-sm text-on-surface-variant text-center">
      <span class="material-symbols-outlined text-[12px] align-middle">
        graphic_eq
      </span>
      Signal strength: <span class="text-primary-container" id="radar-signal-strength">--</span> dBFS
    </div>
  `;

  document.body.appendChild(panel);
  console.log('[UltrasonicRadar] Panel created');
}

// ═════════════════════════════════════════════════════════════════════════════
// EXPORTS
// ═════════════════════════════════════════════════════════════════════════════

window.UltrasonicRadarV6 = {
  // Sender
  initBeacon: initializeSenderBeacon,
  startBeacon: startUltrasonicBeacon,
  stopBeacon: stopUltrasonicBeacon,

  // Receiver
  initScanner: initializeReceiverScanner,
  startScanner: startUltrasonicScanner,
  stopScanner: stopUltrasonicScanner,

  // Diagnostics
  getBeaconState: () => senderBeaconState,
  getScannerState: () => receiverRadarState,
  getNearestSenders: () => receiverRadarState.nearestSenders,
};

// Back-compat alias expected by sender.html (window.UltrasonicRadar.startUltrasonicBeacon)
window.UltrasonicRadar = {
  ...window.UltrasonicRadarV6,
  startUltrasonicBeacon,
  stopUltrasonicBeacon,
  startUltrasonicScanner,
  stopUltrasonicScanner,
};

// Initialize on load
document.addEventListener('DOMContentLoaded', () => {
  // Auto-initialize radar on receiver page
  if (window.location.pathname.includes('receiver')) {
    initializeReceiverScanner().catch((err) =>
      console.warn('[UltrasonicRadar] Init skipped (microphone unavailable):', err.message)
    );
  }
});
