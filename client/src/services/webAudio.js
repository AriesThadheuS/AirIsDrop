/**
 * Web Audio API Embedded Module
 * Ultrasonic wave chirp generator (18kHz - 20kHz)
 * High-frequency spectrum analyzer listener
 */

let audioCtx = null;
let activeOscillator = null;
let activeGainNode = null;
let microphoneStream = null;
let analyzerNode = null;

function getAudioContext() {
    if (!audioCtx) {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (AudioContextClass) {
            audioCtx = new AudioContextClass();
        }
    }
    if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume();
    }
    return audioCtx;
}

/**
 * Play Ultrasonic Wave Pulse (18kHz - 20kHz)
 * @param {number} frequencyHz - Frequency in Hz (default 19200)
 * @param {number} durationSec - Duration in seconds
 */
export function playUltrasonicWave(frequencyHz = 19200, durationSec = 60) {
    stopUltrasonicWave();
    const ctx = getAudioContext();
    if (!ctx) return false;

    try {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'sine';
        // Frequency modulation within 18kHz - 20kHz band
        osc.frequency.setValueAtTime(frequencyHz, ctx.currentTime);

        // Slight chirp sweep for realistic spatial acoustic signature
        osc.frequency.exponentialRampToValueAtTime(
            Math.min(20000, frequencyHz + 500),
            ctx.currentTime + 0.5
        );
        osc.frequency.exponentialRampToValueAtTime(
            frequencyHz,
            ctx.currentTime + 1.0
        );

        // Smooth envelope gain to avoid audible click on start
        gain.gain.setValueAtTime(0.001, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.1);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start();

        activeOscillator = osc;
        activeGainNode = gain;

        if (durationSec > 0) {
            setTimeout(() => {
                stopUltrasonicWave();
            }, durationSec * 1000);
        }
        return true;
    } catch (err) {
        console.error('Web Audio API Ultrasonic Playback Error:', err);
        return false;
    }
}

/**
 * Stop Ultrasonic Wave Pulse
 */
export function stopUltrasonicWave() {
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

/**
 * Start High-Frequency Microphone Spectrum Analyzer
 * @param {function} onSpectrumUpdate - Callback receiving FFT frequency data array
 */
export async function startUltrasonicListener(onSpectrumUpdate) {
    stopUltrasonicListener();
    const ctx = getAudioContext();
    if (!ctx) return false;

    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false,
            },
        });
        microphoneStream = stream;

        const source = ctx.createMediaStreamSource(stream);
        const analyzer = ctx.createAnalyser();
        analyzer.fftSize = 2048;
        analyzer.smoothingTimeConstant = 0.8;

        source.connect(analyzer);
        analyzerNode = analyzer;

        const bufferLength = analyzer.frequencyBinCount;
        const dataArray = new Uint8Array(bufferLength);
        const sampleRate = ctx.sampleRate;

        let isListening = true;
        const processFrame = () => {
            if (!isListening || !analyzerNode) return;
            analyzerNode.getByteFrequencyData(dataArray);

            // Calculate energy in 18kHz - 20kHz band
            // binIndex = freq * fftSize / sampleRate
            const minBin = Math.floor((18000 * analyzer.fftSize) / sampleRate);
            const maxBin = Math.floor((20000 * analyzer.fftSize) / sampleRate);

            let ultrasonicEnergy = 0;
            let count = 0;
            for (let i = minBin; i <= maxBin && i < bufferLength; i++) {
                ultrasonicEnergy += dataArray[i];
                count++;
            }
            const avgEnergy = count > 0 ? ultrasonicEnergy / count : 0;
            const detected = avgEnergy > 30;

            if (onSpectrumUpdate) {
                onSpectrumUpdate({
                    fftData: dataArray,
                    sampleRate,
                    fftSize: analyzer.fftSize,
                    ultrasonicEnergy: Math.round(avgEnergy),
                    ultrasonicDetected: detected,
                });
            }

            requestAnimationFrame(processFrame);
        };

        processFrame();
        return true;
    } catch (err) {
        console.warn('Microphone permission / Web Audio listener fallback:', err.message);
        return false;
    }
}

/**
 * Stop Ultrasonic Listener
 */
export function stopUltrasonicListener() {
    if (microphoneStream) {
        microphoneStream.getTracks().forEach((track) => track.stop());
        microphoneStream = null;
    }
    analyzerNode = null;
}
