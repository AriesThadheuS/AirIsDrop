/**
 * MODULE 2: SPEAKER & MIC AUDIO PROCESSING (ULTRASONIC ENGINE)
 * 
 * Validates 18.5kHz–20.5kHz FSK Ultrasonic Pairing Engine
 * Implements 5 core DSP algorithms:
 * 1. FFT & STFT (spectral density, signal dropouts)
 * 2. THD (Total Harmonic Distortion - speaker overdrive)
 * 3. NLMS (Normalized Least Mean Squares - echo cancellation)
 * 4. Spectral Subtraction (noise isolation)
 * 5. MFCC (Mel-Frequency Cepstral Coefficients - pitch distortion)
 */

import { test, expect } from '@playwright/test';

// ─────────────────────────────────────────────────────────────────────────────
// FFT & STFT IMPLEMENTATION
// ─────────────────────────────────────────────────────────────────────────────

class FFTAnalyzer {
  /**
   * Simple radix-2 Cooley-Tukey FFT implementation
   */
  private static bit_reverse(index: number, n: number): number {
    let result = 0;
    for (let i = 0; i < Math.log2(n); i++) {
      result = (result << 1) | ((index >> i) & 1);
    }
    return result;
  }

  private static fft_recursive(real: number[], imag: number[], n: number, step: number): void {
    if (n === 1) return;

    this.fft_recursive(real, imag, n / 2, step * 2);
    this.fft_recursive(real, imag, n / 2, step * 2);

    for (let k = 0; k < n / 2; k++) {
      const tReal = real[k + step * n / 2];
      const tImag = imag[k + step * n / 2];

      const angle = (-2 * Math.PI * k) / n;
      const wReal = Math.cos(angle);
      const wImag = Math.sin(angle);

      const tempReal = wReal * tReal - wImag * tImag;
      const tempImag = wReal * tImag + wImag * tReal;

      real[k + step * n / 2] = real[k + step * n] - tempReal;
      imag[k + step * n / 2] = imag[k + step * n] - tempImag;

      real[k + step * n] = real[k + step * n] + tempReal;
      imag[k + step * n] = imag[k + step * n] + tempImag;
    }
  }

  /**
   * Compute FFT magnitude spectrum
   * Returns: { frequencies, magnitudes, peak_freq, peak_magnitude }
   */
  computeFFT(
    signal: number[],
    sampleRate: number,
  ): { frequencies: number[]; magnitudes: number[]; peak_freq: number; peak_magnitude: number } {
    const n = signal.length;

    // Pad to power of 2
    let padded_n = 1;
    while (padded_n < n) padded_n *= 2;

    const real = new Array(padded_n).fill(0);
    const imag = new Array(padded_n).fill(0);

    for (let i = 0; i < n; i++) {
      real[i] = signal[i];
    }

    // Apply Hanning window
    for (let i = 0; i < n; i++) {
      const window = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
      real[i] *= window;
    }

    // Bit-reversal permutation
    for (let i = 0; i < padded_n; i++) {
      const j = this.bit_reverse(i, padded_n);
      if (i < j) {
        [real[i], real[j]] = [real[j], real[i]];
        [imag[i], imag[j]] = [imag[j], imag[i]];
      }
    }

    // FFT computation
    for (let s = 1; s <= Math.log2(padded_n); s++) {
      const m = 1 << s;
      const angle = (-2 * Math.PI) / m;
      for (let k = 0; k < padded_n; k += m) {
        for (let j = 0; j < m / 2; j++) {
          const w_real = Math.cos(angle * j);
          const w_imag = Math.sin(angle * j);

          const u_real = real[k + j];
          const u_imag = imag[k + j];
          const t_real = w_real * real[k + j + m / 2] - w_imag * imag[k + j + m / 2];
          const t_imag = w_real * imag[k + j + m / 2] + w_imag * real[k + j + m / 2];

          real[k + j] = u_real + t_real;
          imag[k + j] = u_imag + t_imag;
          real[k + j + m / 2] = u_real - t_real;
          imag[k + j + m / 2] = u_imag - t_imag;
        }
      }
    }

    // Compute magnitudes
    const magnitudes: number[] = [];
    const frequencies: number[] = [];

    for (let i = 0; i < padded_n / 2; i++) {
      const mag = Math.sqrt(real[i] ** 2 + imag[i] ** 2);
      magnitudes.push(mag);
      frequencies.push((i * sampleRate) / padded_n);
    }

    // Find peak
    let peak_idx = 0;
    let peak_magnitude = magnitudes[0];
    for (let i = 1; i < magnitudes.length; i++) {
      if (magnitudes[i] > peak_magnitude) {
        peak_magnitude = magnitudes[i];
        peak_idx = i;
      }
    }

    const peak_freq = frequencies[peak_idx];

    return { frequencies, magnitudes, peak_freq, peak_magnitude };
  }

  /**
   * STFT (Short-Time Fourier Transform) — sliding window analysis
   */
  computeSTFT(
    signal: number[],
    sampleRate: number,
    windowSize: number = 512,
    hopSize: number = 256,
  ): { spectrograms: number[][]; times: number[]; frequencies: number[] } {
    const spectrograms: number[][] = [];
    const times: number[] = [];

    for (let start = 0; start + windowSize <= signal.length; start += hopSize) {
      const window = signal.slice(start, start + windowSize);
      const { magnitudes, frequencies } = this.computeFFT(window, sampleRate);

      spectrograms.push(magnitudes.slice(0, windowSize / 2));
      times.push((start / sampleRate) * 1000); // Convert to ms
    }

    const frequencies = Array.from({ length: windowSize / 2 }, (_, i) => (i * sampleRate) / windowSize);

    return { spectrograms, times, frequencies };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. TOTAL HARMONIC DISTORTION (THD)
// ─────────────────────────────────────────────────────────────────────────────
// Monitor speaker overdrive: THD > 5% indicates clipping.

class THDAnalyzer {
  /**
   * Compute Total Harmonic Distortion
   * Returns: { thd_percent, fundamental_power, harmonic_power, is_clipping }
   */
  computeTHD(signal: number[], sampleRate: number): { thd_percent: number; fundamental_power: number; harmonic_power: number; is_clipping: boolean } {
    const fft = new FFTAnalyzer();
    const { magnitudes, frequencies } = fft.computeFFT(signal, sampleRate);

    // Find fundamental frequency (peak)
    let fundamental_idx = 0;
    let fundamental_mag = magnitudes[0];

    for (let i = 1; i < Math.min(100, magnitudes.length); i++) {
      if (magnitudes[i] > fundamental_mag) {
        fundamental_mag = magnitudes[i];
        fundamental_idx = i;
      }
    }

    const fundamental_freq = frequencies[fundamental_idx];
    const fundamental_power = fundamental_mag ** 2;

    // Collect harmonic power (2x, 3x, 4x, 5x fundamental)
    let harmonic_power = 0;
    const harmonics = [2, 3, 4, 5];

    for (const h of harmonics) {
      const target_freq = fundamental_freq * h;
      let closest_idx = 0;
      let closest_dist = Math.abs(frequencies[0] - target_freq);

      for (let i = 1; i < frequencies.length; i++) {
        const dist = Math.abs(frequencies[i] - target_freq);
        if (dist < closest_dist) {
          closest_dist = dist;
          closest_idx = i;
        }
      }

      harmonic_power += magnitudes[closest_idx] ** 2;
    }

    const thd_percent = Math.sqrt(harmonic_power / fundamental_power) * 100;
    const is_clipping = thd_percent > 5.0;

    return { thd_percent, fundamental_power, harmonic_power, is_clipping };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. NLMS (Normalized Least Mean Squares) — Echo Cancellation
// ─────────────────────────────────────────────────────────────────────────────

class NLMSEchoCanceller {
  private readonly adaptationRate = 0.1;
  private readonly filterLength = 64;

  /**
   * Adaptive echo cancellation via NLMS algorithm
   * Returns: { echo_return_loss, residual_power, convergence_rate }
   */
  computeEchoCancellation(
    micSignal: number[],
    speakerSignal: number[],
  ): { echo_return_loss: number; residual_power: number; convergence_rate: number } {
    const filterLength = Math.min(this.filterLength, micSignal.length);
    const weights = new Array(filterLength).fill(0);

    let outputPower = 0;
    let speakerPower = 0;

    for (let n = filterLength; n < Math.min(micSignal.length, speakerSignal.length); n++) {
      // Extract filter input (speaker signal window)
      const xn = speakerSignal.slice(n - filterLength, n).reverse();

      // Compute filter output (predicted echo)
      let yn = 0;
      for (let i = 0; i < filterLength; i++) {
        yn += weights[i] * xn[i];
      }

      // Compute error (residual)
      const en = micSignal[n] - yn;

      // Compute normalization factor
      let normFactor = 0;
      for (let i = 0; i < filterLength; i++) {
        normFactor += xn[i] ** 2;
      }
      normFactor += 1e-6; // Prevent division by zero

      // NLMS update
      const mu = this.adaptationRate / normFactor;
      for (let i = 0; i < filterLength; i++) {
        weights[i] += mu * en * xn[i];
      }

      outputPower += en ** 2;
      speakerPower += yn ** 2;
    }

    // Echo Return Loss (ERL) in dB
    const echo_return_loss = speakerPower > 0 ? 10 * Math.log10(speakerPower / (outputPower + 1e-9)) : 0;

    // Residual power (lower is better)
    const residual_power = outputPower / Math.max(speakerSignal.length - filterLength, 1);

    // Convergence rate (0-1, higher = better)
    const convergence_rate = Math.min(1.0, 1.0 / (1.0 + residual_power));

    return { echo_return_loss, residual_power, convergence_rate };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. SPECTRAL SUBTRACTION — Noise Isolation
// ─────────────────────────────────────────────────────────────────────────────
// Isolate ultrasonic pings from ambient noise (SNR < 10 dB).

class SpectralSubtractionFilter {
  private readonly noiseEstimateRate = 0.1;

  /**
   * Compute noise-reduced spectrum via spectral subtraction
   * Returns: { snr_db, noise_floor, signal_floor, is_noisy }
   */
  computeSpectralSubtraction(signal: number[], sampleRate: number, noiseFloor?: number[]): {
    snr_db: number;
    noise_floor: number[];
    signal_floor: number[];
    is_noisy: boolean;
  } {
    const fft = new FFTAnalyzer();
    const { magnitudes, frequencies } = fft.computeFFT(signal, sampleRate);

    // Estimate or use provided noise floor
    let noiseMagnitudes = noiseFloor || new Array(magnitudes.length).fill(0);

    if (!noiseFloor) {
      // Assume bottom 10% of spectrum is noise
      noiseMagnitudes = [...magnitudes].sort((a, b) => a - b).slice(0, Math.ceil(magnitudes.length * 0.1));

      while (noiseMagnitudes.length < magnitudes.length) {
        noiseMagnitudes.push(noiseMagnitudes[noiseMagnitudes.length - 1]);
      }
    }

    // Spectral subtraction: S(f) = |Y(f)| - alpha * |N(f)|
    const alpha = 2.0; // Over-subtraction factor
    const signalMagnitudes = magnitudes.map((mag, i) => Math.max(0, mag - alpha * (noiseMagnitudes[i] || 0)));

    // Compute SNR
    const signalPower = signalMagnitudes.reduce((a, b) => a + b ** 2, 0) / signalMagnitudes.length;
    const noisePower = noiseMagnitudes.reduce((a, b) => a + b ** 2, 0) / noiseMagnitudes.length;

    const snr_db = 10 * Math.log10(signalPower / (noisePower + 1e-9));
    const is_noisy = snr_db < 10; // SNR threshold

    return {
      snr_db,
      noise_floor: noiseMagnitudes,
      signal_floor: signalMagnitudes,
      is_noisy,
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. MFCC (Mel-Frequency Cepstral Coefficients) — Pitch Distortion Detection
// ─────────────────────────────────────────────────────────────────────────────

class MFCCAnalyzer {
  private readonly numMels = 13;

  /**
   * Convert frequency to mel scale
   */
  private freqToMel(freq: number): number {
    return 2595 * Math.log10(1 + freq / 700);
  }

  /**
   * Compute MFCC coefficients
   * Returns: { mfcc_coefficients, mfcc_delta, pitch_stability, distortion_level }
   */
  computeMFCC(signal: number[], sampleRate: number): {
    mfcc_coefficients: number[];
    mfcc_delta: number[];
    pitch_stability: number;
    distortion_level: number;
  } {
    const fft = new FFTAnalyzer();
    const { magnitudes, frequencies } = fft.computeFFT(signal, sampleRate);

    // Create mel-scale filter banks
    const minMel = this.freqToMel(0);
    const maxMel = this.freqToMel(sampleRate / 2);

    const filterBanks: number[][] = [];
    for (let m = 0; m < this.numMels; m++) {
      const mel1 = minMel + (m / this.numMels) * (maxMel - minMel);
      const mel2 = minMel + ((m + 1) / this.numMels) * (maxMel - minMel);
      const mel3 = minMel + ((m + 2) / this.numMels) * (maxMel - minMel);

      const bank = magnitudes.map((_, i) => {
        const freq = frequencies[i];
        const mel = this.freqToMel(freq);

        if (mel < mel1 || mel > mel3) return 0;
        if (mel < mel2) return (mel - mel1) / (mel2 - mel1);
        return (mel3 - mel) / (mel3 - mel2);
      });

      filterBanks.push(bank);
    }

    // Compute MFCC by applying DCT
    const mfccCoeffs = filterBanks.map((bank) => {
      const energy = bank.reduce((a, b) => a + b ** 2, 0);
      return Math.log(Math.max(energy, 1e-9));
    });

    // DCT transformation (simplified)
    const dctCoeffs = mfccCoeffs.map((_, k) => {
      return mfccCoeffs.reduce((sum, c, n) => {
        return sum + c * Math.cos((Math.PI * k * (n + 0.5)) / this.numMels);
      }, 0);
    });

    // Compute delta (temporal derivative for stability)
    const mfcc_delta = dctCoeffs.map((_, i) => {
      if (i === 0 || i === dctCoeffs.length - 1) return 0;
      return dctCoeffs[i + 1] - dctCoeffs[i - 1];
    });

    // Pitch stability (low delta variance)
    const deltaVariance = mfcc_delta.reduce((a, b) => a + b ** 2, 0) / mfcc_delta.length;
    const pitch_stability = 1.0 / (1.0 + deltaVariance);

    // Distortion level (deviation from baseline ultrasonic frequency 19kHz)
    const ultrasonicBand = magnitudes.slice(magnitudes.findIndex((_, i) => frequencies[i] >= 18500), magnitudes.findIndex((_, i) => frequencies[i] <= 20500));
    const distortion_level = ultrasonicBand.length > 0 ? Math.sqrt(ultrasonicBand.reduce((a, b) => a + b ** 2, 0) / ultrasonicBand.length) : 0;

    return {
      mfcc_coefficients: dctCoeffs,
      mfcc_delta,
      pitch_stability,
      distortion_level,
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// TEST SUITE
// ─────────────────────────────────────────────────────────────────────────────

test.describe('MODULE 2: Audio DSP Suite', () => {
  test('2.1 FFT & Spectral Analysis', async () => {
    const fftAnalyzer = new FFTAnalyzer();

    // Generate 1kHz test signal
    const sampleRate = 44100;
    const duration = 0.1; // 100ms
    const samples = Math.floor(sampleRate * duration);
    const signal: number[] = [];

    for (let i = 0; i < samples; i++) {
      signal.push(Math.sin((2 * Math.PI * 1000 * i) / sampleRate));
    }

    const { peak_freq, peak_magnitude } = fftAnalyzer.computeFFT(signal, sampleRate);

    expect(peak_freq).toBeCloseTo(1000, -1); // Within 10Hz
    expect(peak_magnitude).toBeGreaterThan(0);
  });

  test('2.2 STFT — Spectral Continuity', async () => {
    const fftAnalyzer = new FFTAnalyzer();

    // Generate chirp signal (frequency sweep)
    const sampleRate = 44100;
    const duration = 0.5;
    const samples = Math.floor(sampleRate * duration);
    const signal: number[] = [];

    for (let i = 0; i < samples; i++) {
      const t = i / sampleRate;
      const f = 100 + (5000 * t) / duration; // 100Hz to 5100Hz sweep
      signal.push(Math.sin((2 * Math.PI * f * i) / sampleRate));
    }

    const { spectrograms, times } = fftAnalyzer.computeSTFT(signal, sampleRate, 512, 256);

    expect(spectrograms.length).toBeGreaterThan(5); // Multiple STFT windows
    expect(times.length).toBe(spectrograms.length);
  });

  test('2.3 THD — Speaker Clipping Detection', async () => {
    const thdAnalyzer = new THDAnalyzer();

    // Clean signal (low THD)
    const sampleRate = 44100;
    const duration = 0.1;
    const samples = Math.floor(sampleRate * duration);
    const cleanSignal: number[] = [];

    for (let i = 0; i < samples; i++) {
      cleanSignal.push(0.5 * Math.sin((2 * Math.PI * 1000 * i) / sampleRate));
    }

    const cleanResult = thdAnalyzer.computeTHD(cleanSignal, sampleRate);
    expect(cleanResult.is_clipping).toBe(false);
    expect(cleanResult.thd_percent).toBeLessThan(5);

    // Clipped signal (high THD)
    const clippedSignal: number[] = cleanSignal.map((s) => Math.max(-0.8, Math.min(0.8, s)));
    const clippedResult = thdAnalyzer.computeTHD(clippedSignal, sampleRate);
    expect(clippedResult.thd_percent).toBeGreaterThan(cleanResult.thd_percent);
  });

  test('2.4 NLMS — Echo Cancellation Performance', async () => {
    const echoCanceller = new NLMSEchoCanceller();

    // Generate speaker and mic signals
    const sampleRate = 44100;
    const duration = 0.1;
    const samples = Math.floor(sampleRate * duration);

    const speakerSignal: number[] = [];
    for (let i = 0; i < samples; i++) {
      speakerSignal.push(Math.sin((2 * Math.PI * 1000 * i) / sampleRate));
    }

    // Mic signal = speaker + echo (delayed + attenuated)
    const micSignal = [...speakerSignal];
    const echoDelay = 256; // ~5.8ms
    const echoAttenuation = 0.5;

    for (let i = echoDelay; i < samples; i++) {
      micSignal[i] += echoAttenuation * speakerSignal[i - echoDelay];
    }

    const result = echoCanceller.computeEchoCancellation(micSignal, speakerSignal);

    expect(result.convergence_rate).toBeGreaterThan(0.3);
    expect(result.residual_power).toBeLessThan(1.0);
  });

  test('2.5 Spectral Subtraction — Noise Suppression', async () => {
    const spectralFilter = new SpectralSubtractionFilter();

    // Generate clean ultrasonic signal (19kHz)
    const sampleRate = 44100;
    const duration = 0.1;
    const samples = Math.floor(sampleRate * duration);
    const cleanSignal: number[] = [];

    for (let i = 0; i < samples; i++) {
      cleanSignal.push(0.3 * Math.sin((2 * Math.PI * 19000 * i) / sampleRate));
    }

    // Add noise
    const noisySignal = cleanSignal.map((s) => s + Math.random() * 0.1 - 0.05);

    const result = spectralFilter.computeSpectralSubtraction(noisySignal, sampleRate);

    expect(result.snr_db).toBeGreaterThan(-10);
    expect(result.signal_floor.length).toBeGreaterThan(0);
  });

  test('2.6 MFCC — Pitch Stability Analysis', async () => {
    const mfccAnalyzer = new MFCCAnalyzer();

    // Clean 19kHz ultrasonic tone
    const sampleRate = 44100;
    const duration = 0.2;
    const samples = Math.floor(sampleRate * duration);
    const signal: number[] = [];

    for (let i = 0; i < samples; i++) {
      signal.push(Math.sin((2 * Math.PI * 19000 * i) / sampleRate));
    }

    const result = mfccAnalyzer.computeMFCC(signal, sampleRate);

    expect(result.mfcc_coefficients.length).toBe(13);
    expect(result.pitch_stability).toBeGreaterThan(0.5);
  });

  test('2.7 Ultrasonic FSK Engine — Full Integration', async () => {
    const fftAnalyzer = new FFTAnalyzer();
    const spectralFilter = new SpectralSubtractionFilter();
    const thdAnalyzer = new THDAnalyzer();

    // Simulate FSK chirp (frequency shift keying: 18.5kHz ↔ 20.5kHz)
    const sampleRate = 44100;
    const duration = 0.5;
    const samples = Math.floor(sampleRate * duration);
    const fskSignal: number[] = [];

    for (let i = 0; i < samples; i++) {
      const t = i / sampleRate;
      const freq = t < 0.25 ? 18500 : 20500; // Switch at 250ms
      fskSignal.push(0.3 * Math.sin((2 * Math.PI * freq * i) / sampleRate));
    }

    // Add ambient noise
    const noisyFSK = fskSignal.map((s) => s + Math.random() * 0.05 - 0.025);

    const { peak_freq } = fftAnalyzer.computeFFT(noisyFSK, sampleRate);
    const snr = spectralFilter.computeSpectralSubtraction(noisyFSK, sampleRate);
    const thd = thdAnalyzer.computeTHD(noisyFSK, sampleRate);

    // Verify FSK detection
    expect([18500, 20500]).toContainEqual(Math.round(peak_freq / 100) * 100);
    expect(snr.snr_db).toBeGreaterThan(-5);
    expect(thd.is_clipping).toBe(false);
  });
});

export { FFTAnalyzer, THDAnalyzer, NLMSEchoCanceller, SpectralSubtractionFilter, MFCCAnalyzer };
