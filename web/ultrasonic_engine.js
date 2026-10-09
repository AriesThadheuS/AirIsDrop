/**
 * ═════════════════════════════════════════════════════════════════════════════
 * AirIsDrop — Ultrasonic Radar-Assisted Spatial Transfer Engine v4.0
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * Architecture:
 *   • Sender: Broadcasts 18-21kHz FSK chirp every 1.5s during discovery phase
 *   • Receiver: FFT spectrum analysis + Goertzel FSK decoder + ACK chirp reply
 *   • Distance: Acoustic Time-of-Flight (ToF) measurement (speed of sound 343 m/s)
 *   • Range: 0-10 meters with <2 second peer discovery SLA
 *   • Auto-revocation: Continuous distance monitoring; >10m triggers GRAB_REVOKED
 *
 * Protocol Flow:
 *   1. Sender detects open-to-close fist gesture → enters DISCOVERY mode
 *   2. Broadcasts chirp every 1.5s: [PREAMBLE][16-bit session token][METADATA][STOP]
 *   3. Receiver decodes chirp → responds with ACK chirp containing receiver ID
 *   4. Sender measures round-trip time → calculates distance via ToF
 *   5. WebRTC DataChannel established once distance < 10m
 *   6. Continuous ToF monitoring; >10m → EVENT_REVOKE_GRAB dispatched
 *
 * Events Dispatched:
 *   'ultrasonicPeerDiscovered'  { peerId, distance, signalStrength, timestamp }
 *   'ultrasonicDistanceUpdate'  { peerId, distance, rtt, status }
 *   'ultrasonicGrabRevoked'     { peerId, reason, lastDistance }
 *   'ultrasonicAckReceived'     { peerId, rtt, distance }
 *
 * Public API:
 *   window.UltrasonicRadar.startDiscovery(sessionId, metadata)
 *   window.UltrasonicRadar.stopDiscovery()
 *   window.UltrasonicRadar.startReceiver(receiverId, onPeerDetected)
 *   window.UltrasonicRadar.stopReceiver()
 *   window.UltrasonicRadar.sendAck(peerId, receiverId)
 *   window.UltrasonicRadar.getActivePeers() → Map<peerId, {distance, signal, lastSeen}>
 * ═════════════════════════════════════════════════════════════════════════════
 */
(function () {
    'use strict';

    // ── FSK Protocol Constants ────────────────────────────────────────────────
    const F0_HZ             = 18500;    // bit 0 (18.5 kHz)
    const F1_HZ             = 21000;    // bit 1 (21.0 kHz)
    const BIT_MS            = 45;       // symbol duration
    const GUARD_MS          = 10;       // inter-symbol silence
    const PREAMBLE_REPS     = 3;        // sync pulses
    const STOP_REPS         = 3;        // end-of-frame marker
    const GAIN              = 0.038;    // ultrasonic amplitude (-28 dBFS)

    const SAMPLE_RATE       = 48000;
    const SYMBOL_SAMPLES    = Math.floor((BIT_MS / 1000) * SAMPLE_RATE);
    const GUARD_SAMPLES     = Math.floor((GUARD_MS / 1000) * SAMPLE_RATE);

    // ── Acoustic Physics Constants ────────────────────────────────────────────
    const SPEED_OF_SOUND_MS = 343.0;    // meters/second (20°C, sea level)
    const MAX_DISTANCE_M    = 10.0;     // auto-revocation threshold
    const MAX_RTT_MS        = (MAX_DISTANCE_M * 2 / SPEED_OF_SOUND_MS) * 1000; // ~58ms

    // ── Discovery & Monitoring Timing ──────────────────────────────────────────
    const DISCOVERY_PING_INTERVAL_MS = 1500;   // broadcast every 1.5s during discovery
    const DISTANCE_UPDATE_INTERVAL_MS = 3000;  // continuous ToF measurement every 3s
    const PEER_TIMEOUT_MS            = 8000;   // peer considered lost after 8s silence
    const ACK_REFIRE_GUARD_MS        = 2000;   // min 2s between ACK chirps per peer

    // ── Goertzel FFT Decoder Tuning ────────────────────────────────────────────
    const GOERTZEL_THRESHOLD = 0.010;
    const SNR_MIN            = 2.5;

    // ── Decoder FSM States ─────────────────────────────────────────────────────
    const STATE_IDLE      = 0;
    const STATE_SYNC      = 1;
    const STATE_RECEIVING = 2;

    // ── Module State ───────────────────────────────────────────────────────────
    let _audioCtx       = null;
    let _masterGain     = null;
    let _analyser       = null;
    let _scriptNode     = null;
    let _micStream      = null;

    let _isDiscovering  = false;
    let _isReceiving    = false;
    let _discoveryTimer = null;
    let _distanceTimer  = null;

    let _sessionId      = null;
    let _metadata       = null;
    let _receiverId     = null;

    // Active peers: Map<peerId, { distance, rtt, signal, lastSeen, pingTimestamp }>
    let _activePeers = new Map();

    // Decoder state (receiver side)
    let _sampleBuf      = new Float32Array(SYMBOL_SAMPLES);
    let _sampleCount    = 0;
    let _guardCount     = 0;
    let _inGuard        = false;
    let _decoderState   = STATE_IDLE;
    let _preambleCount  = 0;
    let _bitBuffer      = [];
    let _lastAckTimes   = new Map(); // peerId → timestamp (ACK rate limiting)
    let _pingTimestamp  = 0;         // when sender transmitted the chirp

    let _coeff0         = 0;
    let _coeff1         = 0;
    let _noiseData      = null;

    // ══════════════════════════════════════════════════════════════════════════
    // AUDIO CONTEXT & HELPERS
    // ══════════════════════════════════════════════════════════════════════════

    function _getCtx() {
        if (!_audioCtx) {
            const Cls = window.AudioContext || window.webkitAudioContext;
            if (!Cls) return null;
            _audioCtx = new Cls({ sampleRate: SAMPLE_RATE });
        }
        if (_audioCtx.state === 'suspended') {
            _audioCtx.resume().catch(() => {});
        }
        return _audioCtx;
    }

    function _scheduleTone(ctx, dest, freq, startSec, durSec) {
        const osc  = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'sine';
        osc.frequency.value = freq;
        osc.connect(gain);
        gain.connect(dest);

        const ramp = Math.min(0.004, durSec * 0.1);
        gain.gain.setValueAtTime(0, startSec);
        gain.gain.linearRampToValueAtTime(GAIN, startSec + ramp);
        gain.gain.setValueAtTime(GAIN, startSec + durSec - ramp);
        gain.gain.linearRampToValueAtTime(0, startSec + durSec);

        osc.start(startSec);
        osc.stop(startSec + durSec);
    }

    // ══════════════════════════════════════════════════════════════════════════
    // GOERTZEL FFT DECODER
    // ══════════════════════════════════════════════════════════════════════════

    function _goertzel(samples, coeff) {
        let q1 = 0.0, q2 = 0.0;
        const n = samples.length;
        for (let i = 0; i < n; i++) {
            const q0 = coeff * q1 - q2 + samples[i];
            q2 = q1;
            q1 = q0;
        }
        const power = (q1 * q1 + q2 * q2 - coeff * q1 * q2);
        return Math.sqrt(Math.max(power, 0)) / n;
    }

    function _noiseFloor() {
        if (!_analyser || !_noiseData) return 0.0;
        _analyser.getByteFrequencyData(_noiseData);
        const sr    = _audioCtx ? _audioCtx.sampleRate : SAMPLE_RATE;
        const binHz = sr / _analyser.fftSize;
        const probes = [17000, 17500, 21500, 22000];
        let sum = 0;
        for (const f of probes) {
            const idx = Math.round(f / binHz);
            if (idx < _noiseData.length) sum += _noiseData[idx];
        }
        return (sum / probes.length) / 255;
    }

    function _processSymbol(samples) {
        const mag0  = _goertzel(samples, _coeff0);
        const mag1  = _goertzel(samples, _coeff1);
        const peak  = Math.max(mag0, mag1);
        const noise = _noiseFloor();

        if (peak < GOERTZEL_THRESHOLD || (noise > 0.001 && peak < noise * SNR_MIN)) {
            return { bit: -1, signal: 0 };
        }
        return { bit: mag1 > mag0 ? 1 : 0, signal: peak };
    }

    function _bitsToString(bits) {
        let str = '';
        for (let i = 0; i + 6 < bits.length; i += 7) {
            let code = 0;
            for (let b = 0; b < 7; b++) code |= (bits[i + b] << b);
            if (code >= 0x20 && code <= 0x7E) str += String.fromCharCode(code);
        }
        return str;
    }

    function _resetDecoder() {
        _decoderState  = STATE_IDLE;
        _preambleCount = 0;
        _bitBuffer     = [];
        _inGuard       = false;
        _guardCount    = 0;
        _sampleCount   = 0;
    }

    // ══════════════════════════════════════════════════════════════════════════
    // FSK ENCODER
    // ══════════════════════════════════════════════════════════════════════════

    function _encode(sessionId, metadata, isAck = false) {
        const symbols = [];
        const bitSec  = BIT_MS  / 1000;
        const gapSec  = GUARD_MS / 1000;

        // Preamble: F1 F0 F1 (sync pattern)
        for (let i = 0; i < PREAMBLE_REPS; i++) {
            symbols.push({ freq: i % 2 === 0 ? F1_HZ : F0_HZ, dur: bitSec, gap: gapSec });
        }

        // Payload: sessionId[:metadata]
        const prefix = isAck ? 'ACK:' : '';
        const payloadStr = metadata
            ? `${prefix}${sessionId}:${metadata}`
            : `${prefix}${sessionId}`;
        const str = payloadStr.slice(0, 48); // max 48 chars (336 bits @ 7-bit ASCII)

        for (let ci = 0; ci < str.length; ci++) {
            let code = str.charCodeAt(ci) & 0x7F;
            for (let b = 0; b < 7; b++) {
                const bit = (code >> b) & 1;
                symbols.push({ freq: bit === 0 ? F0_HZ : F1_HZ, dur: bitSec, gap: gapSec });
            }
        }

        // Stop: 3 × F1
        for (let i = 0; i < STOP_REPS; i++) {
            symbols.push({ freq: F1_HZ, dur: bitSec, gap: gapSec });
        }

        return symbols;
    }

    // ══════════════════════════════════════════════════════════════════════════
    // SENDER: DISCOVERY MODE (BROADCASTS CHIRPS EVERY 1.5S)
    // ══════════════════════════════════════════════════════════════════════════

    function _transmitChirp() {
        const ctx = _getCtx();
        if (!ctx) return;

        if (!_masterGain) {
            _masterGain = ctx.createGain();
            _masterGain.gain.value = 1.0;
            _masterGain.connect(ctx.destination);
        }

        const symbols  = _encode(_sessionId, _metadata, false);
        const now      = ctx.currentTime + 0.02;
        let   cursor   = now;

        _pingTimestamp = performance.now();

        for (let i = 0; i < symbols.length; i++) {
            const sym = symbols[i];
            _scheduleTone(ctx, _masterGain, sym.freq, cursor, sym.dur);
            cursor += sym.dur + sym.gap;
        }

        console.log(`[UltrasonicRadar] 📡 Discovery ping: ${_sessionId} (${_activePeers.size} peers)`);
    }

    function _startDiscoveryLoop() {
        _discoveryTimer?.clearInterval?.();
        _transmitChirp(); // fire immediately
        _discoveryTimer = setInterval(() => {
            if (_isDiscovering) _transmitChirp();
        }, DISCOVERY_PING_INTERVAL_MS);
    }

    function _startDistanceMonitoring() {
        _distanceTimer?.clearInterval?.();
        _distanceTimer = setInterval(() => {
            if (!_isDiscovering) return;

            const now = performance.now();
            const peersToRevoke = [];

            for (const [peerId, peer] of _activePeers.entries()) {
                // Peer timeout check (8s silence)
                if (now - peer.lastSeen > PEER_TIMEOUT_MS) {
                    peersToRevoke.push({ peerId, reason: 'timeout', lastDistance: peer.distance });
                    continue;
                }

                // Distance threshold check (>10m)
                if (peer.distance > MAX_DISTANCE_M) {
                    peersToRevoke.push({ peerId, reason: 'out_of_range', lastDistance: peer.distance });
                }
            }

            // Fire revocation events and remove peers
            for (const { peerId, reason, lastDistance } of peersToRevoke) {
                _activePeers.delete(peerId);
                window.dispatchEvent(new CustomEvent('ultrasonicGrabRevoked', {
                    detail: { peerId, reason, lastDistance, timestamp: now },
                }));
                console.log(`[UltrasonicRadar] ❌ GRAB REVOKED — ${peerId} (${reason}, ${lastDistance.toFixed(1)}m)`);
            }
        }, DISTANCE_UPDATE_INTERVAL_MS);
    }

    // ══════════════════════════════════════════════════════════════════════════
    // RECEIVER: MICROPHONE LISTENER & ACK CHIRP RESPONDER
    // ══════════════════════════════════════════════════════════════════════════

    function _attemptDecode(avgSignal) {
        const rawPayload = _bitsToString(_bitBuffer);
        if (!rawPayload || rawPayload.length < 4) return;

        const receiveTimestamp = performance.now();
        const parts = rawPayload.split(':');
        const isAck = parts[0] === 'ACK';
        const peerId = isAck ? parts[1] : parts[0];
        const metadata = parts.length > (isAck ? 2 : 1)
            ? parts.slice(isAck ? 2 : 1).join(':')
            : '';

        console.log(`[UltrasonicRadar] ✅ Decoded chirp: "${peerId}" ${isAck ? '(ACK)' : ''} meta: "${metadata}"`);

        if (isAck && _isDiscovering) {
            // ── SENDER: Received ACK from receiver → calculate distance via ToF ───
            const rtt = receiveTimestamp - _pingTimestamp;
            if (rtt < 0 || rtt > MAX_RTT_MS) {
                console.warn(`[UltrasonicRadar] Invalid RTT: ${rtt.toFixed(1)}ms — ignoring`);
                return;
            }

            const distance = (rtt / 1000) * SPEED_OF_SOUND_MS / 2; // one-way distance
            const peer = _activePeers.get(peerId) || {};
            _activePeers.set(peerId, {
                distance,
                rtt,
                signal: avgSignal,
                lastSeen: receiveTimestamp,
                pingTimestamp: _pingTimestamp,
            });

            const status = distance <= MAX_DISTANCE_M ? 'GRABBED' : 'OUT_OF_RANGE';

            window.dispatchEvent(new CustomEvent('ultrasonicAckReceived', {
                detail: { peerId, rtt, distance, signal: avgSignal, status, timestamp: receiveTimestamp },
            }));

            window.dispatchEvent(new CustomEvent('ultrasonicDistanceUpdate', {
                detail: { peerId, distance, rtt, signal: avgSignal, status, timestamp: receiveTimestamp },
            }));

            console.log(`[UltrasonicRadar] 📏 Distance to ${peerId}: ${distance.toFixed(2)}m (RTT ${rtt.toFixed(1)}ms, ${status})`);

        } else if (!isAck && _isReceiving) {
            // ── RECEIVER: Detected sender chirp → send ACK chirp back ─────────────
            const now = performance.now();
            const lastAck = _lastAckTimes.get(peerId) || 0;
            if (now - lastAck < ACK_REFIRE_GUARD_MS) {
                console.log(`[UltrasonicRadar] ACK rate-limited for ${peerId} (${((now - lastAck) / 1000).toFixed(1)}s ago)`);
                return;
            }

            _lastAckTimes.set(peerId, now);

            window.dispatchEvent(new CustomEvent('ultrasonicPeerDiscovered', {
                detail: { peerId, metadata, signal: avgSignal, timestamp: now },
            }));

            console.log(`[UltrasonicRadar] 🎯 Peer discovered: ${peerId} — sending ACK...`);

            // Send ACK chirp back to sender
            _sendAckChirp(peerId, _receiverId || 'RECV');
        }
    }

    function _sendAckChirp(peerId, receiverId) {
        const ctx = _getCtx();
        if (!ctx) return;

        if (!_masterGain) {
            _masterGain = ctx.createGain();
            _masterGain.gain.value = 1.0;
            _masterGain.connect(ctx.destination);
        }

        const symbols  = _encode(receiverId, peerId, true); // ACK:receiverId:peerId
        const now      = ctx.currentTime + 0.02;
        let   cursor   = now;

        for (let i = 0; i < symbols.length; i++) {
            const sym = symbols[i];
            _scheduleTone(ctx, _masterGain, sym.freq, cursor, sym.dur);
            cursor += sym.dur + sym.gap;
        }

        console.log(`[UltrasonicRadar] 📤 ACK chirp sent: ${receiverId} → ${peerId}`);
    }

    function _onAudioProcess(event) {
        if (!_isReceiving && !_isDiscovering) return;
        const inputData = event.inputBuffer.getChannelData(0);

        let frameSignalSum = 0;
        let frameSignalCount = 0;

        for (let i = 0; i < inputData.length; i++) {
            const sample = inputData[i];

            if (_inGuard) {
                _guardCount++;
                if (_guardCount >= GUARD_SAMPLES) {
                    _inGuard    = false;
                    _guardCount = 0;
                }
                continue;
            }

            _sampleBuf[_sampleCount++] = sample;
            if (_sampleCount < SYMBOL_SAMPLES) continue;

            const result = _processSymbol(_sampleBuf);
            const bit    = result.bit;
            const signal = result.signal;

            _sampleCount = 0;
            _inGuard     = true;
            _guardCount  = 0;

            if (signal > 0) {
                frameSignalSum += signal;
                frameSignalCount++;
            }

            switch (_decoderState) {
                case STATE_IDLE:
                    if (bit === 1) {
                        _preambleCount++;
                        if (_preambleCount >= PREAMBLE_NEEDED) {
                            _decoderState  = STATE_SYNC;
                            _bitBuffer = [];
                        }
                    } else if (bit === -1) {
                        _preambleCount = Math.max(0, _preambleCount - 1);
                    }
                    break;

                case STATE_SYNC:
                    _decoderState = STATE_RECEIVING;
                    break;

                case STATE_RECEIVING:
                    if (bit === -1) {
                        if (_bitBuffer.length >= 7) {
                            const avgSignal = frameSignalCount > 0
                                ? frameSignalSum / frameSignalCount
                                : 0;
                            _attemptDecode(avgSignal);
                        }
                        _resetDecoder();
                        break;
                    }
                    _bitBuffer.push(bit);

                    // Stop pattern detection: 3 consecutive F1 (bit=1)
                    if (_bitBuffer.length >= 7 + STOP_REPS) {
                        const tail = _bitBuffer.slice(-STOP_REPS);
                        if (tail.every(b => b === 1)) {
                            _bitBuffer = _bitBuffer.slice(0, -STOP_REPS);
                            const avgSignal = frameSignalCount > 0
                                ? frameSignalSum / frameSignalCount
                                : 0;
                            _attemptDecode(avgSignal);
                            _resetDecoder();
                        }
                    }
                    if (_bitBuffer.length > 400) _resetDecoder(); // overflow guard
                    break;
            }
        }
    }

    const PREAMBLE_NEEDED = 2; // moved here for scope

    async function _initMicrophone() {
        if (_micStream) return;

        _micStream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl:  false,
                sampleRate:       { ideal: SAMPLE_RATE },
            },
            video: false,
        });

        const ctx = _getCtx();
        if (!ctx) throw new Error('AudioContext unavailable');

        const sr = ctx.sampleRate;
        _coeff0 = 2 * Math.cos(2 * Math.PI * F0_HZ / sr);
        _coeff1 = 2 * Math.cos(2 * Math.PI * F1_HZ / sr);

        const source = ctx.createMediaStreamSource(_micStream);

        _analyser = ctx.createAnalyser();
        _analyser.fftSize = 4096;
        _analyser.smoothingTimeConstant = 0.05;
        _noiseData = new Uint8Array(_analyser.frequencyBinCount);
        source.connect(_analyser);

        _scriptNode = ctx.createScriptProcessor(4096, 1, 1);
        _scriptNode.onaudioprocess = _onAudioProcess;
        source.connect(_scriptNode);
        _scriptNode.connect(ctx.destination);

        _resetDecoder();
        console.log(`[UltrasonicRadar] 🎙️ Microphone active (${sr}Hz)`);
    }

    function _releaseMicrophone() {
        if (_scriptNode) {
            try { _scriptNode.disconnect(); } catch (_) {}
            _scriptNode = null;
        }
        if (_analyser) {
            try { _analyser.disconnect(); } catch (_) {}
            _analyser = null;
        }
        if (_micStream) {
            _micStream.getTracks().forEach(t => t.stop());
            _micStream = null;
        }
        _noiseData = null;
        _resetDecoder();
        console.log('[UltrasonicRadar] 🎙️ Microphone released');
    }

    // ══════════════════════════════════════════════════════════════════════════
    // PUBLIC API
    // ══════════════════════════════════════════════════════════════════════════

    window.UltrasonicRadar = {
        /**
         * Start discovery mode (sender side).
         * Broadcasts 18-21kHz chirp every 1.5s and listens for ACK chirps.
         */
        async startDiscovery(sessionId, metadata = '') {
            if (_isDiscovering) return;
            if (_isReceiving) await this.stopReceiver();

            _sessionId     = sessionId;
            _metadata      = metadata;
            _isDiscovering = true;
            _activePeers.clear();

            await _initMicrophone(); // sender also listens for ACK chirps
            _startDiscoveryLoop();
            _startDistanceMonitoring();

            console.log(`[UltrasonicRadar] 🚀 Discovery mode ON — session: ${sessionId}`);
        },

        /**
         * Stop discovery mode (sender side).
         */
        stopDiscovery() {
            _isDiscovering = false;
            clearInterval(_discoveryTimer);
            clearInterval(_distanceTimer);
            _discoveryTimer = null;
            _distanceTimer  = null;
            _sessionId      = null;
            _metadata       = null;
            _activePeers.clear();
            _releaseMicrophone();
            console.log('[UltrasonicRadar] 🛑 Discovery mode OFF');
        },

        /**
         * Start receiver mode (receiver side).
         * Listens for sender chirps and responds with ACK chirps.
         */
        async startReceiver(receiverId) {
            if (_isReceiving) return;
            if (_isDiscovering) this.stopDiscovery();

            _receiverId   = receiverId;
            _isReceiving  = true;
            _lastAckTimes.clear();

            await _initMicrophone();
            console.log(`[UltrasonicRadar] 🎙️ Receiver mode ON — ID: ${receiverId}`);
        },

        /**
         * Stop receiver mode (receiver side).
         */
        stopReceiver() {
            _isReceiving = false;
            _receiverId  = null;
            _lastAckTimes.clear();
            _releaseMicrophone();
            console.log('[UltrasonicRadar] 🛑 Receiver mode OFF');
        },

        /**
         * Manually send an ACK chirp (useful for testing or custom flows).
         */
        sendAck(peerId, receiverId) {
            _sendAckChirp(peerId, receiverId);
        },

        /**
         * Get all currently active peers with their distance/signal data.
         * Returns Map<peerId, { distance, rtt, signal, lastSeen }>.
         */
        getActivePeers() {
            return new Map(_activePeers);
        },

        /**
         * Get distance to a specific peer (returns null if not found).
         */
        getPeerDistance(peerId) {
            const peer = _activePeers.get(peerId);
            return peer ? peer.distance : null;
        },

        /**
         * Check if a peer is within grab range (<10m).
         */
        isPeerInRange(peerId) {
            const d = this.getPeerDistance(peerId);
            return d !== null && d <= MAX_DISTANCE_M;
        },
    };

    console.log('[UltrasonicRadar] ✅ Engine loaded — API: window.UltrasonicRadar');

})();
