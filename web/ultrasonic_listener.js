/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Ultrasonic Acoustic Listener & FFT Goertzel Decoder v3.0
 * Frequency Band: 18.5 kHz – 21.0 kHz
 * ─────────────────────────────────────────────────────────────────────────────
 */
(function () {
    'use strict';

    const F0_HZ          = 18500;   // bit 0 (18.5 kHz)
    const F1_HZ          = 21000;   // bit 1 (21.0 kHz)
    const SAMPLE_RATE    = 48000;
    const SYMBOL_SAMPLES = 2160;    // 45ms @ 48 kHz
    const GUARD_SAMPLES  = 480;

    const GOERTZEL_THRESHOLD = 0.010;
    const SNR_MIN            = 2.5;
    const REFIRE_MS          = 2000;

    const STATE_IDLE      = 0;
    const STATE_SYNC      = 1;
    const STATE_RECEIVING = 2;

    const PREAMBLE_NEEDED = 2;
    const STOP_REPS       = 3;

    let _audioCtx       = null;
    let _analyser       = null;
    let _scriptNode     = null;
    let _micStream      = null;
    let _isListening    = false;

    let _sampleBuf      = new Float32Array(SYMBOL_SAMPLES);
    let _sampleCount    = 0;
    let _guardCount     = 0;
    let _inGuard        = false;

    let _state          = STATE_IDLE;
    let _preambleCount  = 0;
    let _bitBuffer      = [];
    let _lastFireTime   = 0;

    let _coeff0 = 0;
    let _coeff1 = 0;
    let _noiseData = null;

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
            return -1;
        }
        return mag1 > mag0 ? 1 : 0;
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

    function _attemptDecode() {
        const rawPayload = _bitsToString(_bitBuffer);
        if (!rawPayload || rawPayload.length < 4) return;

        const parts = rawPayload.split(':');
        const sessionId = parts[0];
        const metadata  = parts.length > 1 ? parts.slice(1).join(':') : '';

        const now = Date.now();
        if (now - _lastFireTime < REFIRE_MS) return;
        _lastFireTime = now;

        console.log(`[Ultrasonic Listener] ✅ Decoded 18.5–21kHz: "${sessionId}" meta: "${metadata}"`);
        window.dispatchEvent(new CustomEvent('ultrasonicMatch', {
            detail: { sessionId, metadata, decodedBits: _bitBuffer.length, timestamp: now },
        }));
    }

    function _resetDecoder() {
        _state         = STATE_IDLE;
        _preambleCount = 0;
        _bitBuffer     = [];
        _inGuard       = false;
        _guardCount    = 0;
        _sampleCount   = 0;
    }

    function _onAudioProcess(event) {
        if (!_isListening) return;
        const inputData = event.inputBuffer.getChannelData(0);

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

            const bit = _processSymbol(_sampleBuf);
            _sampleCount = 0;
            _inGuard     = true;
            _guardCount  = 0;

            switch (_state) {
                case STATE_IDLE:
                    if (bit === 1) {
                        _preambleCount++;
                        if (_preambleCount >= PREAMBLE_NEEDED) {
                            _state  = STATE_SYNC;
                            _bitBuffer = [];
                        }
                    } else if (bit === -1) {
                        _preambleCount = Math.max(0, _preambleCount - 1);
                    }
                    break;

                case STATE_SYNC:
                    _state = STATE_RECEIVING;
                    break;

                case STATE_RECEIVING:
                    if (bit === -1) {
                        if (_bitBuffer.length >= 7) _attemptDecode();
                        _resetDecoder();
                        break;
                    }
                    _bitBuffer.push(bit);

                    if (_bitBuffer.length >= 7 + STOP_REPS) {
                        const tail = _bitBuffer.slice(-STOP_REPS);
                        if (tail.every(b => b === 1)) {
                            _bitBuffer = _bitBuffer.slice(0, -STOP_REPS);
                            _attemptDecode();
                            _resetDecoder();
                        }
                    }
                    if (_bitBuffer.length > 320) _resetDecoder();
                    break;
            }
        }
    }

    window.startUltrasonicListener = async function () {
        if (_isListening) return;

        try {
            _micStream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    echoCancellation: false,
                    noiseSuppression: false,
                    autoGainControl:  false,
                    sampleRate:       { ideal: SAMPLE_RATE },
                },
                video: false,
            });

            const Cls   = window.AudioContext || window.webkitAudioContext;
            _audioCtx   = new Cls({ sampleRate: SAMPLE_RATE });
            const sr    = _audioCtx.sampleRate;

            _coeff0 = 2 * Math.cos(2 * Math.PI * F0_HZ / sr);
            _coeff1 = 2 * Math.cos(2 * Math.PI * F1_HZ / sr);

            const source = _audioCtx.createMediaStreamSource(_micStream);

            _analyser                     = _audioCtx.createAnalyser();
            _analyser.fftSize             = 4096;
            _analyser.smoothingTimeConstant = 0.05;
            _noiseData                    = new Uint8Array(_analyser.frequencyBinCount);
            source.connect(_analyser);

            _scriptNode = _audioCtx.createScriptProcessor(4096, 1, 1);
            _scriptNode.onaudioprocess = _onAudioProcess;
            source.connect(_scriptNode);
            _scriptNode.connect(_audioCtx.destination);

            _isListening = true;
            _resetDecoder();

            console.log(`[Ultrasonic Listener] ✅ Goertzel Decoder Active (18.5kHz - 21.0kHz @ ${sr}Hz)`);
        } catch (err) {
            _isListening = false;
        }
    };

    window.stopUltrasonicListener = function () {
        _isListening = false;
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
        if (_audioCtx) {
            _audioCtx.close().catch(() => {});
            _audioCtx = null;
        }
        _noiseData = null;
        _resetDecoder();
        console.log('[Ultrasonic Listener] 🛑 Listener stopped.');
    };

})();
