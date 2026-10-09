/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Ultrasonic Acoustic Beacon Engine v3.0 (Web Audio API)
 * Frequency Band: 18.5 kHz – 21.0 kHz
 * Protocol: Binary FSK & Metadata Packet Modulation
 * ─────────────────────────────────────────────────────────────────────────────
 */
(function () {
    'use strict';

    // ── FSK Constants ─────────────────────────────────────────────────────────
    const F0_HZ          = 18500;   // bit 0 (18.5 kHz)
    const F1_HZ          = 21000;   // bit 1 (21.0 kHz)
    const BIT_MS         = 45;      // symbol duration
    const GUARD_MS       = 10;      // silence between symbols
    const PREAMBLE_REPS  = 3;       // sync pulses
    const STOP_REPS      = 3;       // stop pulses
    const GAIN           = 0.038;   // inaudible ultrasonic amplitude (-28 dBFS)

    let _audioCtx       = null;
    let _masterGain     = null;
    let _emitting       = false;
    let _stopRequested  = false;

    function _getCtx() {
        if (!_audioCtx) {
            const Cls = window.AudioContext || window.webkitAudioContext;
            if (!Cls) return null;
            _audioCtx = new Cls();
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

    function _encode(sessionId, metadata) {
        const symbols = [];
        const bitSec  = BIT_MS  / 1000;
        const gapSec  = GUARD_MS / 1000;

        // Preamble: F1 F0 F1
        for (let i = 0; i < PREAMBLE_REPS; i++) {
            symbols.push({ freq: i % 2 === 0 ? F1_HZ : F0_HZ, dur: bitSec, gap: gapSec });
        }

        const payloadStr = metadata ? `${sessionId}:${metadata}` : String(sessionId);
        const str = payloadStr.slice(0, 48);

        for (let ci = 0; ci < str.length; ci++) {
            let code = str.charCodeAt(ci) & 0x7F;
            for (let b = 0; b < 7; b++) {
                const bit = (code >> b) & 1;
                symbols.push({ freq: bit === 0 ? F0_HZ : F1_HZ, dur: bitSec, gap: gapSec });
            }
        }

        // Stop: 3 x F1
        for (let i = 0; i < STOP_REPS; i++) {
            symbols.push({ freq: F1_HZ, dur: bitSec, gap: gapSec });
        }

        return symbols;
    }

    window.emitUltrasonicPing = function (sessionId, metadata) {
        if (!sessionId) return;
        if (_emitting) return;

        const ctx = _getCtx();
        if (!ctx) return;

        _stopRequested = false;
        _emitting = true;

        if (!_masterGain) {
            _masterGain = ctx.createGain();
            _masterGain.gain.value = 1.0;
            _masterGain.connect(ctx.destination);
        }

        const symbols  = _encode(sessionId, metadata);
        const now      = ctx.currentTime + 0.02;
        let   cursor   = now;

        for (let i = 0; i < symbols.length; i++) {
            if (_stopRequested) break;
            const sym = symbols[i];
            _scheduleTone(ctx, _masterGain, sym.freq, cursor, sym.dur);
            cursor += sym.dur + sym.gap;
        }

        const totalSec = cursor - now;
        console.log(`[Ultrasonic Emitter] ▶ 18.5kHz–21.0kHz Ping active (${sessionId})`);

        setTimeout(() => {
            _emitting      = false;
            _stopRequested = false;
        }, (totalSec + 0.1) * 1000);
    };

    window.stopUltrasonicEmitter = function () {
        _stopRequested = true;
        _emitting      = false;
        if (_masterGain && _audioCtx) {
            _masterGain.gain.setValueAtTime(0, _audioCtx.currentTime);
        }
        console.log('[Ultrasonic Emitter] 🛑 Emitter stopped.');
    };

})();
