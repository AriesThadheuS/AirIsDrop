class UltrasonicFSK {
  constructor() {
    this.audioCtx = null;
    this.baseFreq = 18500;
    this.bitDuration = 0.05;
  }
  init() {
    if (!this.audioCtx) this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  async transmitBeacon(payloadString) {
    this.init();
    const encoder = new TextEncoder();
    const bytes = encoder.encode(payloadString);
    let currentTime = this.audioCtx.currentTime + 0.1;
    bytes.forEach(byte => {
      for (let bit = 7; bit >= 0; bit--) {
        const bitVal = (byte >> bit) & 1;
        const freq = this.baseFreq + (bitVal === 1 ? 1000 : 200);
        const osc = this.audioCtx.createOscillator();
        const gain = this.audioCtx.createGain();
        osc.frequency.setValueAtTime(freq, currentTime);
        gain.gain.setValueAtTime(0.1, currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, currentTime + this.bitDuration - 0.005);
        osc.connect(gain); gain.connect(this.audioCtx.destination);
        osc.start(currentTime); osc.stop(currentTime + this.bitDuration);
        currentTime += this.bitDuration;
      }
    });
  }
  listenForBeacon(onDecodedSession) {
    this.init();
    navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      .then(stream => {
        const source = this.audioCtx.createMediaStreamSource(stream);
        const analyser = this.audioCtx.createAnalyser();
        analyser.fftSize = 2048; source.connect(analyser);
        const bufferLength = analyser.frequencyBinCount;
        const dataArray = new Uint8Array(bufferLength);
        const checkFrequency = () => {
          analyser.getByteFrequencyData(dataArray);
          requestAnimationFrame(checkFrequency);
        };
        checkFrequency();
      })
      .catch(err => console.error('[FSK] Mic denied:', err));
  }
}
