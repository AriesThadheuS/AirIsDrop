/**
 * ============================================================
 * AirIsDrop — public/js/goertzel-processor.js
 * PR6: AudioWorkletProcessor — replaces ScriptProcessorNode
 * ============================================================
 *
 * WHY THIS FILE EXISTS:
 *   ScriptProcessorNode (createScriptProcessor) was deprecated in Web Audio
 *   Level 2 and removed from Safari 17.4 (March 2024). It ran the audio
 *   callback on the MAIN thread, causing jank and missed frames under load.
 *
 *   AudioWorkletProcessor runs on a dedicated real-time audio thread,
 *   isolated from the main thread. It is the W3C-specified replacement and
 *   is supported by all modern browsers:
 *     Chrome 66+ | Firefox 76+ | Safari 14.1+ | Edge 79+
 *
 * WHAT THIS PROCESSOR DOES:
 *   Receives raw Float32 PCM samples from the microphone via the Web Audio
 *   graph, then forwards them to the main thread via MessagePort. The main
 *   thread's UltrasonicFSK._onAudioBlock() runs the Goertzel DSP from there.
 *
 *   This is a thin relay — the DSP stays in ultrasonic.js so the algorithm
 *   is in one place and testable without the AudioWorklet infrastructure.
 *
 * REGISTRATION:
 *   This file is loaded via:
 *     await audioContext.audioWorklet.addModule('/js/goertzel-processor.js');
 *   then instantiated via:
 *     new AudioWorkletNode(audioContext, 'goertzel-processor')
 *
 * NOTE: AudioWorklet files MUST be served from the same origin as the page
 * (or a CORS-enabled origin). Firebase Hosting serves /js/* from the same
 * origin, so no additional headers are required.
 * ============================================================
 */

class GoertzelProcessor extends AudioWorkletProcessor {
  /**
   * @param {AudioWorkletNodeOptions} options
   *   options.processorOptions.bufferSize — target accumulation size in
   *   samples before forwarding. Defaults to 256 (matches old ScriptProcessor
   *   bufferSize for drop-in Goertzel compatibility). Must be a power of 2.
   */
  constructor(options) {
    super();

    // Match the accumulation block size that the Goertzel algorithm expects.
    // UltrasonicFSK._onAudioBlock receives one block of exactly `bufferSize`
    // samples at a time. We accumulate here and post when the buffer is full.
    this._targetBlockSize = (options?.processorOptions?.bufferSize) || 256;
    this._accumulator     = new Float32Array(this._targetBlockSize);
    this._fill            = 0;
  }

  /**
   * process() is called by the audio engine for every render quantum
   * (128 samples on most implementations). We accumulate quanta until we
   * have a full block, then post it to the main thread.
   *
   * @param {Float32Array[][]} inputs  — inputs[0][0] is the mono mic channel
   * @returns {boolean} true — keep the processor alive
   */
  process(inputs) {
    const channel = inputs[0]?.[0];  // mono mic input, channel 0

    // No input (e.g. mic not yet connected) — keep alive but don't post
    if (!channel || channel.length === 0) return true;

    // Accumulate samples into our buffer
    let srcIdx = 0;
    while (srcIdx < channel.length) {
      // How many samples can we still fit before the block is full?
      const space    = this._targetBlockSize - this._fill;
      const toCopy   = Math.min(space, channel.length - srcIdx);

      this._accumulator.set(channel.subarray(srcIdx, srcIdx + toCopy), this._fill);
      this._fill  += toCopy;
      srcIdx      += toCopy;

      if (this._fill >= this._targetBlockSize) {
        // Block is full — post a copy to the main thread.
        // We transfer a copy (not a transfer) so the accumulator buffer
        // remains valid for the next block without re-allocation.
        this.port.postMessage({ samples: this._accumulator.slice(0) });
        this._fill = 0;
      }
    }

    return true;  // returning false would stop the processor permanently
  }
}

registerProcessor('goertzel-processor', GoertzelProcessor);
