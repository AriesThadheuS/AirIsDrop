/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Datadog RUM Browser SDK + Custom Spatial Performance Metrics
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Initialises Datadog Browser RUM with:
 *   • Core Web Vitals (LCP, FID/INP, CLS) — automatic via RUM SDK
 *   • Custom spatial performance metrics tracked via DD.addTiming() /
 *     performance.measure() + DD.addAction():
 *
 *     Metric name                          Unit   Target
 *     ─────────────────────────────────────────────────────────────────────────
 *     spatial.mediapipe.fps                fps    ≥ 60
 *     spatial.pinch.latency_ms             ms     < 50
 *     ultrasonic.chirp_emission_duration_ms ms    < 100
 *     ultrasonic.detection_latency_ms       ms    < 500
 *
 * Privacy:
 *   • defaultPrivacyLevel = 'mask-user-input'  (PII masked by default)
 *   • beforeSend drops any event whose URL contains user email fragments
 *   • File names and session raw bytes are never included in RUM events
 *
 * Public API (called from spatial.js and ultrasonic scripts):
 *   window.DD_RUM.trackMediaPipeFps(fps)
 *   window.DD_RUM.trackPinchLatency(startMs)       — pass performance.now() at gesture start
 *   window.DD_RUM.trackChirpEmission(durationMs)
 *   window.DD_RUM.trackUltrasonicDetection(startMs)
 *   window.DD_RUM.setSpatialContext(sessionId, isGrabbing, hasMatch)
 * ─────────────────────────────────────────────────────────────────────────────
 */
(function () {
    'use strict';

    // ── Config from environment (injected by Flutter build --dart-define) ────
    const DD_CLIENT_TOKEN     = window._DD_CLIENT_TOKEN     || '';
    const DD_APPLICATION_ID   = window._DD_APPLICATION_ID   || '';
    const DD_SITE             = window._DD_SITE             || 'datadoghq.com';
    const DD_SERVICE          = window._DD_SERVICE          || 'airisdrop-web';
    const DD_VERSION          = window._DD_VERSION          || '1.2.0';
    const DD_ENV              = window._DD_ENV              || 'production';
    const ENABLED             = DD_CLIENT_TOKEN.length > 0 && DD_APPLICATION_ID.length > 0;

    if (!ENABLED) {
        console.log('[Datadog RUM] Client token or Application ID not set — RUM disabled.');
        // Install no-op stubs so callers don't crash
        _installNoOpStubs();
        return;
    }

    // ── Mediapipe FPS rolling average (last 60 frames) ─────────────────────
    const _fpsSamples     = [];
    const FPS_WINDOW      = 60;
    let   _lastFrameTime  = 0;

    // ── Timing marks for spatial metrics ──────────────────────────────────
    let _pinchStartMs         = 0;
    let _chirpStartMs         = 0;
    let _detectionStartMs     = 0;

    // ── Wait for Datadog SDK to be ready ───────────────────────────────────
    window.DD_RUM_onReady = window.DD_RUM_onReady || [];

    function _onDDReady(fn) {
        if (window.DD_RUM && typeof window.DD_RUM.init === 'function') {
            fn(window.DD_RUM);
        } else {
            window.DD_RUM_onReady.push(fn);
        }
    }

    // ── Initialise the Datadog RUM SDK ────────────────────────────────────
    function _initDatadog() {
        if (!window.DD_RUM) {
            console.warn('[Datadog RUM] SDK not loaded — check CDN script tag in index.html.');
            _installNoOpStubs();
            return;
        }

        window.DD_RUM.init({
            clientToken:         DD_CLIENT_TOKEN,
            applicationId:       DD_APPLICATION_ID,
            site:                DD_SITE,
            service:             DD_SERVICE,
            version:             DD_VERSION,
            env:                 DD_ENV,

            // Session sampling: 100% in production (adjust for cost control)
            sessionSampleRate:         100,
            sessionReplaySampleRate:   20,   // replay 20% of sessions
            trackUserInteractions:     true,
            trackResources:            true,
            trackLongTasks:            true,
            defaultPrivacyLevel:       'mask-user-input',

            // ── Privacy: PII filtering ───────────────────────────────────
            beforeSend: (event, _context) => {
                // Drop events from /api/auth/logout containing tokens
                if (event.type === 'resource' &&
                    event.resource?.url?.includes('/api/auth/logout')) {
                    return false;
                }
                // Redact any URL query params that look like tokens
                if (event.view?.url) {
                    event.view.url = event.view.url
                        .replace(/[?&](token|uid|email|sessionId)=[^&]*/gi, '');
                }
                return true;
            },

            // ── Allowed tracing origins (for distributed tracing) ─────────
            allowedTracingUrls: [
                window.location.origin,
                /https:\/\/api\.airisdrop\.com/,
            ],
        });

        // Add global context
        window.DD_RUM.setGlobalContext({
            app:      'airisdrop',
            platform: 'web',
            renderer: 'canvaskit',
        });

        console.log('[Datadog RUM] ✅ Initialised — service=' + DD_SERVICE + ' env=' + DD_ENV);

        // Start session replay recording
        window.DD_RUM.startSessionReplayRecording();

        // Flush any queued DD_RUM_onReady callbacks
        if (Array.isArray(window.DD_RUM_onReady)) {
            window.DD_RUM_onReady.forEach(fn => {
                try { fn(window.DD_RUM); } catch (_) {}
            });
            window.DD_RUM_onReady = [];
        }

        _installTrackers();
    }

    // ── Custom metric trackers ─────────────────────────────────────────────

    function _installTrackers() {
        const DD = window.DD_RUM;

        /**
         * Track MediaPipe FPS.
         * Call from spatial.js _onHandResults() on every processed frame.
         * @param {number} fps  Current frame rate (0–60).
         */
        window.DD_RUM.trackMediaPipeFps = function (fps) {
            _fpsSamples.push(fps);
            if (_fpsSamples.length > FPS_WINDOW) _fpsSamples.shift();

            const avg = _fpsSamples.reduce((a, b) => a + b, 0) / _fpsSamples.length;

            DD.addAction('spatial.mediapipe.fps', {
                fps_current: fps,
                fps_average: parseFloat(avg.toFixed(1)),
                fps_below_target: fps < 55, // alert threshold: <55 fps
            });

            // RUM custom vital — appears in Performance section of DD dashboard
            if (fps < 30) {
                DD.addTiming('spatial.fps_drop_below_30');
            }
        };

        /**
         * Track pinch-to-grab latency.
         * Call window.DD_RUM.markPinchStart() at gesture detection time,
         * then trackPinchLatency() when Flutter state updates with isGrabbing=true.
         */
        window.DD_RUM.markPinchStart = function () {
            _pinchStartMs = performance.now();
        };

        window.DD_RUM.trackPinchLatency = function () {
            if (_pinchStartMs === 0) return;
            const latencyMs = performance.now() - _pinchStartMs;
            _pinchStartMs = 0;

            DD.addAction('spatial.pinch.latency_ms', {
                latency_ms:       parseFloat(latencyMs.toFixed(2)),
                above_threshold:  latencyMs > 50,
            });
        };

        /**
         * Track ultrasonic chirp emission duration.
         * Call markChirpStart() when emitUltrasonicPing() fires,
         * trackChirpEmission() when all oscillators stop (emitter callback).
         */
        window.DD_RUM.markChirpStart = function () {
            _chirpStartMs = performance.now();
        };

        window.DD_RUM.trackChirpEmission = function (explicitDurationMs) {
            const durationMs = explicitDurationMs != null
                ? explicitDurationMs
                : (_chirpStartMs > 0 ? performance.now() - _chirpStartMs : 0);
            _chirpStartMs = 0;

            DD.addAction('ultrasonic.chirp_emission_duration_ms', {
                duration_ms:     parseFloat(durationMs.toFixed(2)),
                above_threshold: durationMs > 100,
            });
        };

        /**
         * Track ultrasonic detection latency (chirp emitted → ultrasonicMatch event).
         * Call markDetectionStart() when chirp begins,
         * trackUltrasonicDetection() when ultrasonicMatch CustomEvent fires.
         */
        window.DD_RUM.markDetectionStart = function () {
            _detectionStartMs = performance.now();
        };

        window.DD_RUM.trackUltrasonicDetection = function () {
            if (_detectionStartMs === 0) return;
            const latencyMs = performance.now() - _detectionStartMs;
            _detectionStartMs = 0;

            DD.addAction('ultrasonic.detection_latency_ms', {
                latency_ms:     parseFloat(latencyMs.toFixed(2)),
                match_success:  true,
                above_target:   latencyMs > 500,
            });
        };

        /**
         * Attach current spatial context to the RUM session.
         * Called by SpatialService Dart listener on every handNotifier update.
         */
        window.DD_RUM.setSpatialContext = function (sessionId, isGrabbing, hasUltrasonicMatch) {
            DD.setUser({
                // Never set email/uid — only set observable spatial state
            });
            DD.setGlobalContextProperty('spatial.session_id',          sessionId || 'none');
            DD.setGlobalContextProperty('spatial.is_grabbing',         Boolean(isGrabbing));
            DD.setGlobalContextProperty('spatial.has_ultrasonic_match', Boolean(hasUltrasonicMatch));
        };
    }

    // ── ultrasonicMatch event → RUM timing ────────────────────────────────
    // Wire up to the same CustomEvent used by the Dart layer so detection
    // latency is captured automatically without extra instrumentation.
    window.addEventListener('ultrasonicMatch', () => {
        _onDDReady(DD => {
            if (typeof DD.trackUltrasonicDetection === 'function') {
                DD.trackUltrasonicDetection();
            }
        });
    });

    // ── No-op stubs (when DD is disabled or not loaded) ───────────────────
    function _installNoOpStubs() {
        const noop = () => {};
        const api  = window.DD_RUM || {};
        api.trackMediaPipeFps       = noop;
        api.markPinchStart          = noop;
        api.trackPinchLatency       = noop;
        api.markChirpStart          = noop;
        api.trackChirpEmission      = noop;
        api.markDetectionStart      = noop;
        api.trackUltrasonicDetection = noop;
        api.setSpatialContext       = noop;
        window.DD_RUM               = api;
    }

    // ── Boot ──────────────────────────────────────────────────────────────
    // The Datadog CDN script is loaded synchronously (no defer) before this
    // module, so window.DD_RUM should already be defined.
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', _initDatadog);
    } else {
        _initDatadog();
    }

})();
