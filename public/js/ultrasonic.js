/**
 * AirIsDrop - Ultrasonic Acoustic Beacon Driver
 * Replaces legacy Flutter ultrasonic_carrier.dart
 */
export const ULTRASONIC_CONFIG = {
  sampleRate: 48000,
  fftSize: 4096,
  frequencyRange: { min: 18500, max: 20000 },
  symbolRate: 100,
  frequencies: {
    '0': 18500,
    '1': 18750,
    'start': 19000,
    'end': 19250,
    'ack': 19500,
    'nak': 19750
  }
};

export function frequencyToSymbol(frequency) {
  const freqs = ULTRASONIC_CONFIG.frequencies;
  const tolerance = 100;
  for (const [symbol, freq] of Object.entries(freqs)) {
    if (Math.abs(frequency - freq) < tolerance) return symbol;
  }
  return null;
}

export async function startUltrasonicListening() {
  console.log("Starting ultrasonic microphone listener (18.5-20 kHz FSK)");
}

export async function transmitUltrasonic(dataBits) {
  console.log("Transmitting ultrasonic FSK beacon:", dataBits);
}

export function onUltrasonicHandshakeStart() {
  window.dispatchEvent(new CustomEvent('p2pPinDetected', { detail: { message: 'Ultrasonic handshake initiated' } }));
}
