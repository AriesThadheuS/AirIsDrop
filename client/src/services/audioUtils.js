let audioCtx = null;
let activeOscillator = null;
let activeGainNode = null;

function getAudioContext() {
    if (!audioCtx) {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (AudioContextClass) audioCtx = new AudioContextClass();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume();
    }
    return audioCtx;
}

export function playUltrasonicChirp(freqHz = 19200, durationSec = 60) {
    stopUltrasonicChirp();
    const ctx = getAudioContext();
    if (!ctx) return false;

    try {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(freqHz, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(Math.min(20000, freqHz + 500), ctx.currentTime + 0.5);
        osc.frequency.exponentialRampToValueAtTime(freqHz, ctx.currentTime + 1.0);

        gain.gain.setValueAtTime(0.001, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.1);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start();
        activeOscillator = osc;
        activeGainNode = gain;

        if (durationSec > 0) {
            setTimeout(() => stopUltrasonicChirp(), durationSec * 1000);
        }
        return true;
    } catch (err) {
        console.error('[AudioUtils] Play chirp failed:', err);
        return false;
    }
}

export function stopUltrasonicChirp() {
    if (activeGainNode && audioCtx) {
        try {
            activeGainNode.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.1);
        } catch (_) { }
    }
    if (activeOscillator) {
        try {
            activeOscillator.stop();
            activeOscillator.disconnect();
        } catch (_) { }
        activeOscillator = null;
    }
    activeGainNode = null;
}
