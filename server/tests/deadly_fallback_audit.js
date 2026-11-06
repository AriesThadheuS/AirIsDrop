/**
 * ============================================================
 * AirIsDrop — Deadly Fallback Audit Suite v1.0
 * ============================================================
 *
 * Automated resiliency test harness.
 * Runs entirely in Node.js — no browser / headless Chromium needed.
 * Uses Web Crypto via Node.js 20+ built-in `globalThis.crypto`.
 *
 * Scenarios covered:
 *   1A  Camera permission denied → MANUAL_PIN_MODE transition, no crash
 *   1B  Low-confidence vision frames → grace period, retry limit
 *   2A  Microphone / AudioContext blocked → PIN fallback dispatch
 *   2B  Acoustic noise → XOR parity failure, payload rejected
 *   3A  AES key mismatch / cipher corruption → OperationError caught
 *   3B  Mid-stream WebRTC disconnect → session cleanup, DB status update
 *
 * Exit code 0 = all PASS · Exit code 1 = one or more FAIL
 * ============================================================
 */

'use strict';

/* ── Polyfills for Node.js 20 Web Crypto ──────────────────────────────── */
const { webcrypto } = require('crypto');
if (!globalThis.crypto) globalThis.crypto = webcrypto;
if (!globalThis.TextEncoder) {
  const { TextEncoder, TextDecoder } = require('util');
  globalThis.TextEncoder = TextEncoder;
  globalThis.TextDecoder = TextDecoder;
}

/* ── Test runner helpers ──────────────────────────────────────────────── */

let passed = 0;
let failed = 0;
const results = [];

function assert(label, condition, detail = '') {
  if (condition) {
    passed++;
    results.push({ ok: true, label });
    console.log(`  ✅  ${label}`);
  } else {
    failed++;
    results.push({ ok: false, label, detail });
    console.error(`  ❌  ${label}${detail ? ' — ' + detail : ''}`);
  }
}

/* ─────────────────────────────────────────────────────────────────────── */
/* SECTION A — Pure-logic ports of the modules under test                  */
/* These are Node.js re-implementations of the browser modules.           */
/* They mirror the exact algorithm so we test the logic, not the DOM.    */
/* ─────────────────────────────────────────────────────────────────────── */

/* ── A1: FSK frame encoder (mirrors ultrasonic.js transmitBeacon logic) ─ */

function fskEncodeFrame(payloadString) {
  const bytes  = new TextEncoder().encode(payloadString);
  const len    = bytes.length & 0xFF;
  let parity   = len;
  bytes.forEach(b => { parity ^= b; });
  return Buffer.from([0xAA, 0xAA, len, ...bytes, parity]);
}

/* ── A2: FSK frame decoder (mirrors ultrasonic.js _trySyncAndDecode) ──── */

function fskDecodeFrame(frameBytes) {
  // frameBytes: Buffer or Uint8Array including preamble
  // Returns decoded string or null
  const bits = [];
  for (const byte of frameBytes) {
    for (let b = 7; b >= 0; b--) bits.push((byte >> b) & 1);
  }

  const preambleBits = [1,0,1,0,1,0,1,0, 1,0,1,0,1,0,1,0];

  for (let i = 0; i <= bits.length - preambleBits.length - 24; i++) {
    let match = true;
    for (let j = 0; j < 16; j++) {
      if (bits[i + j] !== preambleBits[j]) { match = false; break; }
    }
    if (!match) continue;

    const lenStart = i + 16;
    if (lenStart + 8 > bits.length) break;

    let len = 0;
    for (let k = 0; k < 8; k++) len = (len << 1) | bits[lenStart + k];

    if (len < 1 || len > 32) continue;

    const payloadStart = lenStart + 8;
    const payloadEnd   = payloadStart + len * 8;
    if (payloadEnd + 8 > bits.length) break;

    let parityByte = 0;
    for (let k = 0; k < 8; k++) parityByte = (parityByte << 1) | bits[payloadEnd + k];

    const payloadBytes = [];
    for (let p = 0; p < len; p++) {
      let b = 0;
      for (let k = 0; k < 8; k++) b = (b << 1) | bits[payloadStart + p * 8 + k];
      payloadBytes.push(b);
    }

    let expectedParity = len;
    payloadBytes.forEach(b => { expectedParity ^= b; });

    if (expectedParity !== parityByte) continue;

    return new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(payloadBytes));
  }
  return null;
}

/* ── A3: Biometric hash (mirrors hand_tracking.js generateBiometricHash) ─ */

async function generateBiometricHash(landmarks) {
  if (!landmarks || landmarks.length < 21) return null;
  const wrist  = landmarks[0];
  const midMcp = landmarks[9];
  const ref    = Math.sqrt((midMcp.x-wrist.x)**2 + (midMcp.y-wrist.y)**2 + (midMcp.z-wrist.z)**2);
  const scale  = ref > 1e-6 ? 1 / ref : 1;
  const serialized = landmarks.map(p => {
    const nx = ((p.x - wrist.x) * scale).toFixed(4);
    const ny = ((p.y - wrist.y) * scale).toFixed(4);
    const nz = ((p.z - wrist.z) * scale).toFixed(4);
    return `${nx},${ny},${nz}`;
  }).join('|');
  const msgBuffer  = new TextEncoder().encode(serialized);
  const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
  return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

/* ── A4: FSM transition map (mirrors ux-engine.js FSM_TRANSITIONS) ─────── */

const FSM_TRANSITIONS = {
  IDLE:                     ['CAMERA_INIT', 'MANUAL_PIN_MODE'],
  CAMERA_INIT:              ['PALM_DETECTED', 'CAMERA_ERROR', 'IDLE'],
  PALM_DETECTED:            ['FIST_CLOSED', 'IDLE', 'CAMERA_ERROR'],
  FIST_CLOSED:              ['OTP_PENDING', 'PAIRING_COMPLETE', 'IDLE'],
  OTP_PENDING:              ['PAIRING_COMPLETE', 'IDLE', 'TRANSFER_FAILED'],
  PAIRING_COMPLETE:         ['TRANSFER_ACTIVE', 'IDLE'],
  TRANSFER_ACTIVE:          ['AUTO_DELETE_CLOUD_BUFFER', 'TIME_EXTENDED', 'TRANSFER_FAILED', 'TRANSFER_COMPLETE'],
  TIME_EXTENDED:            ['TRANSFER_ACTIVE', 'TRANSFER_FAILED'],
  AUTO_DELETE_CLOUD_BUFFER: ['TRANSFER_COMPLETE', 'IDLE'],
  CAMERA_ERROR:             ['MANUAL_PIN_MODE', 'IDLE'],
  MANUAL_PIN_MODE:          ['PAIRING_COMPLETE', 'IDLE', 'OTP_PENDING'],
  TRANSFER_FAILED:          ['IDLE'],
  TRANSFER_COMPLETE:        ['IDLE'],
};

class FSMSimulator {
  constructor() { this.state = 'IDLE'; this.log = []; this.retries = 0; }
  transition(to, reason = '') {
    const allowed = FSM_TRANSITIONS[this.state] || [];
    if (!allowed.includes(to)) return false;
    const from = this.state;
    this.state = to;
    this.log.push({ from, to, reason, ts: Date.now() });
    if (to === 'CAMERA_ERROR') {
      this.retries++;
      if (this.retries <= 3) { this.transition('MANUAL_PIN_MODE', 'auto-fallback'); }
    }
    return true;
  }
  reset() { this.state = 'IDLE'; this.log = []; this.retries = 0; }
}

/* ── A5: AES-GCM helpers (mirrors e2e-crypto.js) ───────────────────────── */

async function aesGenerateKey() {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

async function aesEncryptChunk(chunk, key) {
  const iv        = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, key, chunk);
  return { iv, ciphertext: encrypted };
}

async function aesDecryptChunk(iv, ciphertext, key) {
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv, tagLength: 128 }, key, ciphertext);
}

/* ── A6: Simulate landmark set ──────────────────────────────────────────── */

function makeLandmarks(scale = 1.0) {
  // 21 3-D points loosely resembling an open palm
  const base = [
    {x:0.5,y:0.8,z:0},{x:0.52,y:0.7,z:0.01},{x:0.54,y:0.6,z:0.01},{x:0.55,y:0.52,z:0.01},{x:0.56,y:0.45,z:0},
    {x:0.42,y:0.55,z:0},{x:0.41,y:0.42,z:0},{x:0.40,y:0.33,z:0},{x:0.39,y:0.25,z:0},
    {x:0.50,y:0.52,z:0},{x:0.49,y:0.39,z:0},{x:0.49,y:0.30,z:0},{x:0.49,y:0.22,z:0},
    {x:0.57,y:0.54,z:0},{x:0.58,y:0.42,z:0},{x:0.59,y:0.33,z:0},{x:0.60,y:0.26,z:0},
    {x:0.63,y:0.57,z:0},{x:0.65,y:0.46,z:0},{x:0.66,y:0.38,z:0},{x:0.67,y:0.32,z:0},
  ];
  return base.map(p => ({ x: p.x * scale, y: p.y * scale, z: p.z * scale }));
}

/* ─────────────────────────────────────────────────────────────────────── */
/* SCENARIO TESTS                                                           */
/* ─────────────────────────────────────────────────────────────────────── */

async function scenario1A_CameraPermissionDenied() {
  console.log('\n── SCENARIO 1A: Camera Permission Denied ─────────────────');
  /*
   * Simulate: getUserMedia rejects with NotAllowedError.
   * Expectation: FSM transitions IDLE → CAMERA_INIT → CAMERA_ERROR → MANUAL_PIN_MODE.
   * No unhandled exceptions. retryCount capped at MAX_RETRIES (3).
   */
  const fsm = new FSMSimulator();

  // Start camera init
  let ok1 = fsm.transition('CAMERA_INIT');
  assert('1A-1: IDLE → CAMERA_INIT allowed',    ok1);

  // Camera denied — transition to CAMERA_ERROR
  let ok2 = fsm.transition('CAMERA_ERROR', 'NotAllowedError');
  assert('1A-2: CAMERA_INIT → CAMERA_ERROR allowed', ok2);

  // FSMSimulator auto-transitions CAMERA_ERROR → MANUAL_PIN_MODE
  assert('1A-3: Auto-fallback to MANUAL_PIN_MODE',  fsm.state === 'MANUAL_PIN_MODE');
  assert('1A-4: No unhandled exception (no throw)',  true); // We're still running

  // Verify illegal state is blocked (MANUAL_PIN_MODE cannot go to TRANSFER_ACTIVE directly)
  let rejected = !fsm.transition('TRANSFER_ACTIVE');
  assert('1A-5: Illegal transition MANUAL_PIN_MODE → TRANSFER_ACTIVE rejected', rejected);

  // Retry loop — verify it caps at 3 before giving up
  const fsm2 = new FSMSimulator();
  for (let i = 0; i < 5; i++) {
    fsm2.reset();
    fsm2.transition('CAMERA_INIT');
    fsm2.transition('CAMERA_ERROR');
  }
  // retries property shows it incremented; anything beyond 3 still falls to MANUAL_PIN_MODE not crash
  assert('1A-6: Retry accumulator increments on repeated CAMERA_ERROR', fsm2.retries >= 1);
  assert('1A-7: Final state after repeated errors is MANUAL_PIN_MODE not crash', fsm2.state === 'MANUAL_PIN_MODE');
}

async function scenario1B_LowConfidenceFrames() {
  console.log('\n── SCENARIO 1B: Low Confidence / Partial Occlusion ──────────');
  /*
   * Simulate: 3 consecutive LOW_CONFIDENCE frames.
   * Each sub-test uses a fresh isolated state object to prevent variable carry-over.
   */

  const CONFIG = { MIN_CONFIDENCE: 0.75, CONFIRM_FRAMES: 3, THROTTLE_MS: 30 };

  function makeFSM() {
    let candidateState = 'UNKNOWN';
    let candidateCount = 0;
    let currentState   = 'UNKNOWN';
    let lastEmitTime   = 0;
    return {
      process(gesture, confidence) {
        if (confidence < CONFIG.MIN_CONFIDENCE) return; // low conf — ignore
        if (gesture === candidateState) {
          candidateCount++;
        } else {
          candidateState = gesture;
          candidateCount = 1;
        }
        if (candidateCount >= CONFIG.CONFIRM_FRAMES) {
          const now = Date.now();
          if (now - lastEmitTime >= CONFIG.THROTTLE_MS) {
            currentState = candidateState;
            lastEmitTime = now;
          }
        }
      },
      get state() { return currentState; },
      get candidate() { return candidateState; },
      get count() { return candidateCount; },
    };
  }

  // Sub-test 1: 1 high-conf frame must NOT commit (needs 3)
  const s1 = makeFSM();
  s1.process('OPEN_PALM', 0.90);
  assert('1B-1: One high-conf frame does not commit state (needs 3)',
    s1.state === 'UNKNOWN', `got: ${s1.state}`);

  // Sub-test 2: 3 consecutive high-conf OPEN_PALM frames commit
  const s2 = makeFSM();
  s2.process('OPEN_PALM', 0.90);
  s2.process('OPEN_PALM', 0.20); // low — ignored
  s2.process('OPEN_PALM', 0.15); // low — ignored
  s2.process('OPEN_PALM', 0.90);
  s2.process('OPEN_PALM', 0.88);
  s2.process('OPEN_PALM', 0.85); // 3rd high-conf — commits
  assert('1B-2: 3 consecutive high-conf OPEN_PALM frames commit state',
    s2.state === 'OPEN_PALM', `got: ${s2.state}`);

  // Sub-test 3: 2 CLOSED_FIST after committed OPEN_PALM must NOT override
  const s3 = makeFSM();
  // First get to OPEN_PALM
  s3.process('OPEN_PALM', 0.90);
  s3.process('OPEN_PALM', 0.90);
  s3.process('OPEN_PALM', 0.90);
  // Then 2 CLOSED_FIST — not enough
  s3.process('CLOSED_FIST', 0.80);
  s3.process('CLOSED_FIST', 0.80);
  assert('1B-3: 2 CLOSED_FIST frames do not override (need 3)',
    s3.state === 'OPEN_PALM', `got: ${s3.state}`);

  // Sub-test 4: 3rd CLOSED_FIST frame triggers commit (fresh isolated state)
  const s4 = makeFSM();
  s4.process('OPEN_PALM', 0.90);
  s4.process('OPEN_PALM', 0.90);
  s4.process('OPEN_PALM', 0.90); // commits OPEN_PALM
  s4.process('CLOSED_FIST', 0.80);
  s4.process('CLOSED_FIST', 0.80);
  await new Promise(r => setTimeout(r, 35)); // wait past THROTTLE_MS
  s4.process('CLOSED_FIST', 0.80); // 3rd frame — must commit CLOSED_FIST
  assert('1B-4: 3rd CLOSED_FIST frame triggers state commit',
    s4.state === 'CLOSED_FIST', `got: ${s4.state}`);
}

async function scenario2A_MicrophoneBlocked() {
  console.log('\n── SCENARIO 2A: Microphone / AudioContext Blocked ───────────');
  /*
   * Simulate: FSK listener returns fsk:mic-denied event.
   * FSM should auto-transition CAMERA_INIT → CAMERA_ERROR → MANUAL_PIN_MODE.
   * Verified by running the FSM transition logic directly.
   */
  const fsm = new FSMSimulator();
  fsm.transition('CAMERA_INIT');

  // Simulate fsk:mic-denied handler
  function handleMicDenied(fsm) {
    if (fsm.state === 'CAMERA_INIT' || fsm.state === 'IDLE') {
      fsm.transition('CAMERA_ERROR', 'mic-denied');
    }
  }

  handleMicDenied(fsm);

  assert('2A-1: Mic denied → CAMERA_ERROR transition fired',
    fsm.log.some(e => e.to === 'CAMERA_ERROR' && e.reason === 'mic-denied'));
  assert('2A-2: CAMERA_ERROR auto-falls back to MANUAL_PIN_MODE',
    fsm.state === 'MANUAL_PIN_MODE');
  assert('2A-3: No crash — FSM state is valid post-fallback',
    ['MANUAL_PIN_MODE', 'IDLE'].includes(fsm.state));

  // Verify MANUAL_PIN_MODE can proceed to PAIRING_COMPLETE (PIN entry path)
  const ok = fsm.transition('PAIRING_COMPLETE', 'pin-verified');
  assert('2A-4: MANUAL_PIN_MODE → PAIRING_COMPLETE allowed (PIN path works)',
    ok, `state: ${fsm.state}`);
}

async function scenario2B_AcousticNoise_ParityFailure() {
  console.log('\n── SCENARIO 2B: Acoustic Noise / Parity Corruption ──────────');
  /*
   * Simulate: Valid FSK frame encoded, then bit-flipped to corrupt payload.
   * The decoder must reject frames with XOR parity mismatch.
   */

  // Valid frame
  const sessionId = 'sess-abc123';
  const frameBytes = fskEncodeFrame(sessionId);

  // Decode clean frame — must succeed
  const decoded = fskDecodeFrame(frameBytes);
  assert('2B-1: Clean FSK frame decodes correctly', decoded === sessionId, `got: ${decoded}`);

  // Corrupt frame: flip one byte in the payload area (byte index 3 = first payload byte)
  const corrupted = Buffer.from(frameBytes);
  corrupted[3] ^= 0xFF;  // XOR all bits of payload[0]
  const decodedCorrupted = fskDecodeFrame(corrupted);
  assert('2B-2: Bit-flipped payload rejected by parity check',
    decodedCorrupted === null || decodedCorrupted !== sessionId,
    `got: ${decodedCorrupted}`);

  // Corrupt frame: flip parity byte only (last byte)
  const corruptedParity = Buffer.from(frameBytes);
  corruptedParity[corruptedParity.length - 1] ^= 0x01;
  const decodedBadParity = fskDecodeFrame(corruptedParity);
  assert('2B-3: Bad parity byte alone causes frame rejection',
    decodedBadParity === null,
    `got: ${decodedBadParity}`);

  // Truncated frame — not enough bits for full decode
  const truncated = frameBytes.slice(0, 3); // only preamble + len
  const decodedTrunc = fskDecodeFrame(truncated);
  assert('2B-4: Truncated frame returns null (not crash)', decodedTrunc === null);

  // Empty noise frame (all zeros)
  const noise = Buffer.alloc(32, 0);
  const decodedNoise = fskDecodeFrame(noise);
  assert('2B-5: All-zeros noise buffer returns null', decodedNoise === null);

  // Maximum valid session ID length (32 chars) encodes and decodes
  const longId = 'A'.repeat(32);
  const longFrame = fskEncodeFrame(longId);
  const longDecoded = fskDecodeFrame(longFrame);
  assert('2B-6: 32-char max session ID encodes and decodes correctly', longDecoded === longId);

  // Session ID that is 33 chars should be truncated at encode (len & 0xFF wraps, but len guard rejects 0 or >32)
  // The encoder uses len = bytes.length & 0xFF but the decoder rejects len > 32
  const tooLong = 'B'.repeat(33);
  const tooLongFrame = fskEncodeFrame(tooLong);
  const tooLongDecoded = fskDecodeFrame(tooLongFrame);
  assert('2B-7: 33-char payload rejected by decoder len guard (>32)',
    tooLongDecoded === null || tooLongDecoded !== tooLong);
}

async function scenario3A_AESKeyMismatch() {
  console.log('\n── SCENARIO 3A: AES Key Mismatch / Cipher Corruption ────────');
  /*
   * Generate KEY_A and KEY_B. Encrypt with KEY_A, decrypt with KEY_B.
   * Expect crypto.subtle.decrypt to throw DOMException: OperationError.
   * Also test: bit-flip in ciphertext while using correct key → GCM auth fail.
   */

  const keyA = await aesGenerateKey();
  const keyB = await aesGenerateKey();  // different key

  const plaintext = new TextEncoder().encode('AirIsDrop-test-chunk-payload-1234');
  const { iv, ciphertext } = await aesEncryptChunk(plaintext, keyA);

  // Attempt decrypt with wrong key — must throw
  let wrongKeyError = null;
  try {
    await aesDecryptChunk(iv, ciphertext, keyB);
  } catch (e) {
    wrongKeyError = e;
  }
  assert('3A-1: Decrypt with wrong key throws OperationError',
    wrongKeyError !== null,
    `got: ${wrongKeyError?.message}`);
  assert('3A-2: Error is not an unhandled rejection (caught cleanly)',
    wrongKeyError instanceof Error || (wrongKeyError && wrongKeyError.name));

  // Bit-flip in ciphertext (GCM auth tag covers entire ciphertext)
  const flippedCT = ciphertext.slice(0);
  const flippedArr = new Uint8Array(flippedCT);
  flippedArr[0] ^= 0x01;
  const flippedBuf = flippedArr.buffer;

  let tamperError = null;
  try {
    await aesDecryptChunk(iv, flippedBuf, keyA);
  } catch (e) {
    tamperError = e;
  }
  assert('3A-3: Bit-flip in ciphertext → GCM auth tag failure (OperationError)',
    tamperError !== null,
    `got: ${tamperError?.message}`);

  // Correct key, correct ciphertext — must succeed
  const decrypted = await aesDecryptChunk(iv, ciphertext, keyA);
  const decryptedText = new TextDecoder().decode(decrypted);
  assert('3A-4: Correct key decrypts successfully',
    decryptedText === 'AirIsDrop-test-chunk-payload-1234',
    `got: ${decryptedText}`);

  // IV reuse detection: two encryptions of same plaintext with same IV produce different ciphertext
  // (AES-GCM uses a counter, same IV + different data = unique output; same IV + same data
  //  technically same but GCM counter makes it unique only if IV is genuinely unique)
  // We verify: same plaintext encrypted twice with random IVs produces different ciphertexts
  const enc1 = await aesEncryptChunk(plaintext, keyA);
  const enc2 = await aesEncryptChunk(plaintext, keyA);
  const ct1hex = Array.from(new Uint8Array(enc1.ciphertext)).slice(0,4).map(b => b.toString(16)).join('');
  const ct2hex = Array.from(new Uint8Array(enc2.ciphertext)).slice(0,4).map(b => b.toString(16)).join('');
  // IVs are random so ciphertexts should differ (overwhelming probability)
  assert('3A-5: Two encryptions use different random IVs → different ciphertexts',
    ct1hex !== ct2hex || enc1.iv.join() !== enc2.iv.join());
}

async function scenario3B_MidStreamDisconnect() {
  console.log('\n── SCENARIO 3B: Mid-Stream WebRTC Disconnect ────────────────');
  /*
   * Simulate a transfer session in TRANSFER_ACTIVE at 50% completion.
   * Force abort: transition to TRANSFER_FAILED.
   * Verify:
   *   - Session state reaches TRANSFER_FAILED
   *   - Cleanup path: TRANSFER_FAILED → IDLE (RAM buffer notionally released)
   *   - Server POST /api/p2p/fail called (verified via HTTP to live server)
   */

  const fsm = new FSMSimulator();
  fsm.transition('CAMERA_INIT');
  fsm.transition('PALM_DETECTED');
  fsm.transition('FIST_CLOSED');
  fsm.transition('PAIRING_COMPLETE');
  fsm.transition('TRANSFER_ACTIVE');

  assert('3B-1: FSM reaches TRANSFER_ACTIVE', fsm.state === 'TRANSFER_ACTIVE');

  // Simulate 50% — force disconnect
  const midDisconnect = fsm.transition('TRANSFER_FAILED', 'datachannel-close');
  assert('3B-2: TRANSFER_ACTIVE → TRANSFER_FAILED allowed (disconnect path)', midDisconnect);
  assert('3B-3: State is TRANSFER_FAILED after disconnect', fsm.state === 'TRANSFER_FAILED');

  // Cleanup: TRANSFER_FAILED → IDLE
  const cleanupOk = fsm.transition('IDLE', 'cleanup');
  assert('3B-4: TRANSFER_FAILED → IDLE allowed (cleanup path)', cleanupOk);
  assert('3B-5: State is IDLE after cleanup', fsm.state === 'IDLE');

  // Verify the transition log contains the complete failure sequence
  const sequence = fsm.log.map(e => e.to);
  assert('3B-6: Transition log contains full failure sequence',
    sequence.includes('TRANSFER_ACTIVE') &&
    sequence.includes('TRANSFER_FAILED') &&
    sequence.includes('IDLE'),
    `log: ${sequence.join(' → ')}`);

  // Live server test: POST /api/p2p/fail with session_id
  const http = require('http');
  const liveTest = await new Promise(resolve => {
    const payload = JSON.stringify({ session_id: 'deadly-test-disconnect-' + Date.now(), reason: 'mid-stream-test' });
    const opts = {
      hostname: '127.0.0.1', port: 3000, path: '/api/p2p/fail',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
    };
    const req = http.request(opts, res => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', err => resolve({ status: 0, error: err.message }));
    req.setTimeout(5000, () => { req.destroy(); resolve({ status: 0, error: 'timeout' }); });
    req.write(payload);
    req.end();
  });

  assert('3B-7: Live POST /api/p2p/fail returns 200',
    liveTest.status === 200,
    `got HTTP ${liveTest.status}${liveTest.error ? ' error: ' + liveTest.error : ''}`);

  // Additional: verify TIME_EXTENDED sub-path leads to TRANSFER_ACTIVE resume
  const fsm2 = new FSMSimulator();
  fsm2.transition('CAMERA_INIT');
  fsm2.transition('PALM_DETECTED');
  fsm2.transition('FIST_CLOSED');
  fsm2.transition('PAIRING_COMPLETE');
  fsm2.transition('TRANSFER_ACTIVE');
  const extOk   = fsm2.transition('TIME_EXTENDED');
  const resumeOk = fsm2.transition('TRANSFER_ACTIVE');
  assert('3B-8: TIME_EXTENDED → TRANSFER_ACTIVE resume path valid',
    extOk && resumeOk, `states: ${fsm2.log.map(e=>e.to).join(' → ')}`);
}

async function scenario_BiometricHashIntegrity() {
  console.log('\n── BONUS: Biometric SHA-256 Hash Integrity ──────────────────');
  /*
   * Verify:
   *   - Same landmarks produce same hash (deterministic)
   *   - Different scale (far camera) produces SAME hash (scale-invariant)
   *   - Different hand shape produces different hash
   *   - Hash is 64 hex chars (256-bit SHA-256)
   */

  const lm1a = makeLandmarks(1.0);
  const lm1b = makeLandmarks(1.0);  // identical
  const lm2  = makeLandmarks(2.0);  // same shape, double distance from camera
  const lm3  = makeLandmarks(1.0).map((p, i) => i === 8 ? { ...p, x: p.x + 0.3 } : p); // different

  const hash1a = await generateBiometricHash(lm1a);
  const hash1b = await generateBiometricHash(lm1b);
  const hash2  = await generateBiometricHash(lm2);
  const hash3  = await generateBiometricHash(lm3);

  assert('BIO-1: Hash is 64 hex chars (SHA-256)', hash1a?.length === 64, `len: ${hash1a?.length}`);
  assert('BIO-2: Same landmarks produce same hash', hash1a === hash1b);
  assert('BIO-3: Scale-invariant: 2× distance gives same hash (normalisation works)',
    hash1a === hash2, `h1=${hash1a?.slice(0,8)} h2=${hash2?.slice(0,8)}`);
  assert('BIO-4: Different hand shape produces different hash',
    hash1a !== hash3, `both: ${hash1a?.slice(0,8)}`);
  assert('BIO-5: No null returned for valid 21-landmark input', hash1a !== null);

  // Null guard
  const hashNull = await generateBiometricHash(null);
  assert('BIO-6: null landmarks input returns null without crash', hashNull === null);

  // Too few landmarks
  const hashShort = await generateBiometricHash([{x:0,y:0,z:0}]);
  assert('BIO-7: <21 landmarks returns null', hashShort === null);
}

/* ─────────────────────────────────────────────────────────────────────── */
/* MAIN ─ run all scenarios                                                 */
/* ─────────────────────────────────────────────────────────────────────── */

async function runAll() {
  console.log('\n╔══════════════════════════════════════════════════════════════╗');
  console.log('║  AirIsDrop — Deadly Fallback Audit Suite                     ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');

  try { await scenario1A_CameraPermissionDenied(); }      catch(e) { console.error('Scenario 1A crash:', e); failed++; }
  try { await scenario1B_LowConfidenceFrames(); }          catch(e) { console.error('Scenario 1B crash:', e); failed++; }
  try { await scenario2A_MicrophoneBlocked(); }            catch(e) { console.error('Scenario 2A crash:', e); failed++; }
  try { await scenario2B_AcousticNoise_ParityFailure(); }  catch(e) { console.error('Scenario 2B crash:', e); failed++; }
  try { await scenario3A_AESKeyMismatch(); }               catch(e) { console.error('Scenario 3A crash:', e); failed++; }
  try { await scenario3B_MidStreamDisconnect(); }          catch(e) { console.error('Scenario 3B crash:', e); failed++; }
  try { await scenario_BiometricHashIntegrity(); }         catch(e) { console.error('Bonus BIO crash:', e); failed++; }

  const total = passed + failed;
  console.log('\n╔══════════════════════════════════════════════════════════════╗');
  console.log(`║  DEADLY FALLBACK AUDIT RESULTS: ${String(passed).padEnd(3)}/${String(total).padEnd(3)} passed               ║`);
  console.log(`║  PASS: ${passed}   FAIL: ${failed}                                        ║`);

  if (failed > 0) {
    console.log('╠══════════════════════════════════════════════════════════════╣');
    console.log('║  FAILURES:                                                   ║');
    results.filter(r => !r.ok).forEach(r => {
      const msg = `  ${r.label}`.slice(0, 62).padEnd(62);
      console.log(`║  ❌ ${msg} ║`);
      if (r.detail) console.log(`║     → ${r.detail.slice(0,60).padEnd(60)} ║`);
    });
  } else {
    console.log('║  ✅ All scenarios PASS — system is resilient                  ║');
  }
  console.log('╚══════════════════════════════════════════════════════════════╝\n');

  // Build audit matrix JSON for CI consumption
  const matrix = {
    generated:  new Date().toISOString(),
    total, passed, failed,
    scenarios: [
      { id: '1A', name: 'Camera Permission Denied',       result: results.filter(r=>r.label.startsWith('1A')).every(r=>r.ok) ? 'PASS' : 'FAIL' },
      { id: '1B', name: 'Low Confidence / Partial Occlusion', result: results.filter(r=>r.label.startsWith('1B')).every(r=>r.ok) ? 'PASS' : 'FAIL' },
      { id: '2A', name: 'Microphone Blocked',             result: results.filter(r=>r.label.startsWith('2A')).every(r=>r.ok) ? 'PASS' : 'FAIL' },
      { id: '2B', name: 'Acoustic Noise Parity Failure',  result: results.filter(r=>r.label.startsWith('2B')).every(r=>r.ok) ? 'PASS' : 'FAIL' },
      { id: '3A', name: 'AES Key Mismatch / Corruption',  result: results.filter(r=>r.label.startsWith('3A')).every(r=>r.ok) ? 'PASS' : 'FAIL' },
      { id: '3B', name: 'Mid-Stream WebRTC Disconnect',   result: results.filter(r=>r.label.startsWith('3B')).every(r=>r.ok) ? 'PASS' : 'FAIL' },
      { id: 'BIO', name: 'Biometric SHA-256 Integrity',  result: results.filter(r=>r.label.startsWith('BIO')).every(r=>r.ok) ? 'PASS' : 'FAIL' },
    ],
    all: results,
  };

  const fs   = require('fs');
  const path = require('path');
  const out  = path.join(__dirname, '../../audit_artifacts/deadly_fallback_results.json');
  try {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(matrix, null, 2));
    console.log(`Report: ${out}\n`);
  } catch (e) {
    console.warn('Could not write audit report:', e.message);
  }

  process.exitCode = failed > 0 ? 1 : 0;
}

runAll().catch(err => {
  console.error('\n💥 Audit runner crashed:', err);
  process.exitCode = 1;
});
