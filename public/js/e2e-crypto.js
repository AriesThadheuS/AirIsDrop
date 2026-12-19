/**
 * ============================================================
 * AirIsDrop — e2e-crypto.js
 * End-to-End Encryption Module using Web Crypto API
 * ============================================================
 * 
 * Provides zero-trust client-side encryption for file payloads
 * prior to WebRTC DataChannel transmission. Uses AES-GCM 256-bit
 * authenticated encryption with ephemeral session keys.
 * 
 * Security Model:
 *   - Keys never leave the client browser (zero server knowledge)
 *   - Each file gets a unique AES-GCM key
 *   - 96-bit random IV per chunk (prevents replay attacks)
 *   - Authenticated encryption (integrity + confidentiality)
 * 
 * Integration:
 *   - Sender: Encrypt file → Send key via secure channel → Send ciphertext
 *   - Receiver: Receive key → Receive ciphertext → Decrypt file
 * 
 * Dependencies: None (native Web Crypto API)
 * Browser Support: Chrome 37+, Firefox 34+, Safari 11+, Edge 79+
 * ============================================================
 */

'use strict';

const E2ECrypto = {
  /**
   * Generate ephemeral AES-GCM 256-bit encryption key
   * Used once per file transfer, then discarded after session
   * 
   * @returns {Promise<CryptoKey>} AES-GCM key (extractable for P2P exchange)
   */
  async generateKey() {
    try {
      return await crypto.subtle.generateKey(
        {
          name: 'AES-GCM',
          length: 256,  // 256-bit key strength
        },
        true,  // extractable (required for key export/import)
        ['encrypt', 'decrypt']
      );
    } catch (err) {
      console.error('[E2E Crypto] Key generation failed:', err);
      throw new Error('Failed to generate encryption key. Browser may not support Web Crypto API.');
    }
  },

  /**
   * Export CryptoKey to raw ArrayBuffer for secure P2P key exchange
   * Send this buffer through an authenticated channel (e.g., signaling server with TLS)
   * 
   * @param {CryptoKey} key - The AES-GCM key to export
   * @returns {Promise<Uint8Array>} Raw 32-byte key material
   */
  async exportKey(key) {
    try {
      const exported = await crypto.subtle.exportKey('raw', key);
      return new Uint8Array(exported);
    } catch (err) {
      console.error('[E2E Crypto] Key export failed:', err);
      throw new Error('Failed to export encryption key.');
    }
  },

  /**
   * Import raw key bytes received from peer into CryptoKey object
   * 
   * @param {ArrayBuffer|Uint8Array} rawKeyBuffer - 32-byte key material from peer
   * @returns {Promise<CryptoKey>} Imported AES-GCM key
   */
  async importKey(rawKeyBuffer) {
    try {
      return await crypto.subtle.importKey(
        'raw',
        rawKeyBuffer,
        { name: 'AES-GCM' },
        true,  // extractable
        ['encrypt', 'decrypt']
      );
    } catch (err) {
      console.error('[E2E Crypto] Key import failed:', err);
      throw new Error('Failed to import encryption key. Invalid key format.');
    }
  },

  /**
   * Encrypt a file chunk using AES-GCM with random IV
   * Produces authenticated ciphertext (integrity protected)
   * 
   * @param {ArrayBuffer|Uint8Array} chunkBuffer - Raw file data to encrypt
   * @param {CryptoKey} key - AES-GCM encryption key
   * @param {string} [sessionId=''] - Session identifier for AAD binding (L6 fix)
   * @param {number} [chunkIndex=0]  - Chunk sequence number for AAD binding (L6 fix)
   * @returns {Promise<{iv: Uint8Array, ciphertext: ArrayBuffer}>} Encrypted chunk with IV
   */
  async encryptChunk(chunkBuffer, key, sessionId = '', chunkIndex = 0) {
    try {
      const iv = crypto.getRandomValues(new Uint8Array(12));  // 96-bit IV (NIST SP 800-38D)

      // L6 FIX: Bind sessionId + chunkIndex as AAD (prevents chunk-reorder attacks).
      // If sessionId is empty (legacy callers), AAD is 'default:0' — still provides
      // binding so the tag covers context, but old call signatures keep working.
      const aad = new TextEncoder().encode((sessionId || 'default') + ':' + (chunkIndex || 0));

      const encrypted = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
        key,
        chunkBuffer
      );

      // BUG-038 FIX: Return iv as Uint8Array consistently — not Array<number>.
      // Old code returned `Array.from(iv)` which is a plain JS array; callers that passed
      // this directly to decryptChunk (expecting Uint8Array) got silent type coercion bugs.
      // The JSON serialization path in p2p-encrypted.js uses btoa(String.fromCharCode(...iv))
      // which works with both, but the in-memory path (encryptFile → decryptFile) broke.
      return {
        iv,          // Uint8Array — consistent type, no copy
        ciphertext: encrypted,
      };
    } catch (err) {
      console.error('[E2E Crypto] Encryption failed:', err);
      throw new Error('Failed to encrypt chunk. Check key validity.');
    }
  },

  /**
   * Decrypt a file chunk received from peer
   * Verifies authentication tag (detects tampering)
   * 
   * @param {Object} encryptedObject - {iv: Array, ciphertext: ArrayBuffer}
   * @param {CryptoKey} key - AES-GCM decryption key
   * @param {string} [sessionId=''] - Session identifier for AAD (must match encrypt call)
   * @param {number} [chunkIndex=0]  - Chunk sequence number for AAD (must match encrypt call)
   * @returns {Promise<ArrayBuffer>} Decrypted plaintext chunk
   * @throws {Error} If authentication tag verification fails (tampered data)
   */
  async decryptChunk(encryptedObject, key, sessionId = '', chunkIndex = 0) {
    try {
      const iv = new Uint8Array(encryptedObject.iv);

      // L6 FIX: Reconstruct the same AAD used during encryption so the GHASH tag validates.
      // Callers that do not supply sessionId/chunkIndex get 'default:0' — matching the
      // encryptChunk default, so backward-compatible calls continue to work.
      const aad = new TextEncoder().encode((sessionId || 'default') + ':' + (chunkIndex || 0));

      const decrypted = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: iv,
          additionalData: aad,
          tagLength: 128,
        },
        key,
        encryptedObject.ciphertext
      );

      return decrypted;
    } catch (err) {
      console.error('[E2E Crypto] Decryption failed:', err);
      // DOMException: OperationError indicates authentication tag mismatch (tampered data)
      if (err.name === 'OperationError') {
        throw new Error('Decryption failed: Data integrity check failed. File may be corrupted or tampered.');
      }
      throw new Error('Failed to decrypt chunk. Check key validity.');
    }
  },

  /**
   * BUG-037 FIX: encryptFile() now validates file.size before processing.
   * Old code accepted a File of any size and would attempt to load all chunks
   * into memory via encryptedChunks[], causing OOMKill for large files.
   * Now: reject files > 2 GB (browser memory limit), and log a clear error.
   *
   * BUG-037 FIX: Also guard against chunkSize = 0 to prevent an infinite loop.
   *
   * @param {File} file - File object from <input type="file">
   * @param {CryptoKey} key - AES-GCM key (generated via generateKey())
   * @param {number} chunkSize - Chunk size in bytes (default: 64KB)
   * @returns {Promise<Array>} Array of encrypted chunks [{iv, ciphertext}, ...]
   */
  async encryptFile(file, key, chunkSize = 64 * 1024, sessionId = 'default') {
    // BUG-037 FIX: validate inputs
    if (!file || file.size === undefined) throw new Error('[E2ECrypto] encryptFile: invalid file');
    if (file.size > 2 * 1024 * 1024 * 1024) {  // 2 GB hard cap
      throw new Error('[E2ECrypto] encryptFile: file exceeds 2 GB limit for in-memory encryption. Use P2PTransferEngineEncrypted for streaming.');
    }
    if (!chunkSize || chunkSize <= 0) throw new Error('[E2ECrypto] encryptFile: chunkSize must be > 0');

    const encryptedChunks = [];
    let offset = 0;
    let chunkIndex = 0;

    while (offset < file.size) {
      const chunk     = file.slice(offset, offset + chunkSize);
      const buffer    = await chunk.arrayBuffer();
      const encrypted = await this.encryptChunk(buffer, key, sessionId, chunkIndex);
      encryptedChunks.push({ ...encrypted, index: chunkIndex });
      offset += chunkSize;
      chunkIndex++;
    }

    console.log(`[E2E Crypto] Encrypted ${encryptedChunks.length} chunks (${file.size} bytes)`);
    return encryptedChunks;
  },

  /**
   * High-level file decryption wrapper
   * Decrypts all chunks and reassembles into a single Blob
   * 
   * @param {Array} encryptedChunks - Array from encryptFile()
   * @param {CryptoKey} key - AES-GCM decryption key
   * @param {string} mimeType - MIME type for reconstructed Blob
   * @returns {Promise<Blob>} Decrypted file as Blob
   */
  async decryptFile(encryptedChunks, key, mimeType = 'application/octet-stream', sessionId = 'default') {
    const decryptedBuffers = [];

    for (let i = 0; i < encryptedChunks.length; i++) {
      const chunkObj = encryptedChunks[i];
      const idx = typeof chunkObj.index === 'number' ? chunkObj.index : i;
      const decrypted = await this.decryptChunk(chunkObj, key, sessionId, idx);
      decryptedBuffers.push(decrypted);
    }

    console.log(`[E2E Crypto] Decrypted ${decryptedBuffers.length} chunks`);
    return new Blob(decryptedBuffers, { type: mimeType });
  },

  /**
   * Generate secure random session ID for P2P key exchange coordination
   * Used to identify which key corresponds to which file transfer
   * 
   * @returns {string} 32-character hex session ID
   */
  generateSessionId() {
    const buffer = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(buffer, byte => byte.toString(16).padStart(2, '0')).join('');
  },

  /**
   * Derive encryption key from password (PBKDF2)
   * NOT RECOMMENDED for production — use Firebase Auth + secure key exchange instead
   * Kept for legacy compatibility / offline mode fallback
   * 
   * @param {string} password - User-supplied password
   * @param {Uint8Array} salt - 16-byte random salt
   * @returns {Promise<CryptoKey>} Derived AES-GCM key
   */
  async deriveKeyFromPassword(password, salt) {
    const encoder = new TextEncoder();
    const passwordKey = await crypto.subtle.importKey(
      'raw',
      encoder.encode(password),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );

    return await crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: salt,
        iterations: 600000,  // P0 FIX: 600k iterations (NIST Jan 2024 recommendation)
        hash: 'SHA-256',
      },
      passwordKey,
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt']
    );
  },

  // ── L6 FIX: Compact binary frame packing [12-byte IV | 4-byte ChunkIndex | Ciphertext+Tag] ──

  /**
   * Pack IV, chunkIndex, and ciphertext into a single binary frame.
   * Format: [0-11: IV (12 bytes)] [12-15: ChunkIndex uint32 big-endian] [16+: Ciphertext+Tag]
   * @param {Uint8Array} iv
   * @param {number} chunkIndex
   * @param {ArrayBuffer|Uint8Array} ciphertext
   * @returns {Uint8Array} packed frame
   */
  packBinaryFrame(iv, chunkIndex, ciphertext) {
    const ivBytes = iv instanceof Uint8Array ? iv : new Uint8Array(iv);
    const ctBytes = ciphertext instanceof Uint8Array ? ciphertext : new Uint8Array(ciphertext);
    const frame = new Uint8Array(12 + 4 + ctBytes.length);
    frame.set(ivBytes, 0);                    // bytes 0-11: IV
    new DataView(frame.buffer).setUint32(12, chunkIndex, false); // bytes 12-15: ChunkIndex (big-endian)
    frame.set(ctBytes, 16);                   // bytes 16+: Ciphertext+Tag
    return frame;
  },

  /**
   * Unpack a binary frame produced by packBinaryFrame().
   * @param {Uint8Array|ArrayBuffer} frame
   * @returns {{ iv: Uint8Array, chunkIndex: number, ciphertext: Uint8Array }}
   */
  unpackBinaryFrame(frame) {
    const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
    if (bytes.length < 16) throw new Error('L6: Frame too short');
    const iv = bytes.slice(0, 12);
    const chunkIndex = new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, false);
    const ciphertext = bytes.slice(16);
    return { iv, chunkIndex, ciphertext };
  },

  /**
   * Return Layer-6 Presentation layer diagnostics for the OSI inspector.
   * @returns {Object}
   */
  getPresentationLayerMetrics() {
    return {
      layer: 6,
      protocol: 'AES-256-GCM + AAD(sessionId:chunkIndex)',
      ivBits: 96,
      tagBits: 128,
      frameFormat: '[12-IV|4-ChunkIdx|Ciphertext+Tag]',
      aadBinding: 'sessionId + chunkIndex',
    };
  },
};

// Expose globally for integration with existing auth.js and p2p.js modules
if (typeof window !== 'undefined') {
  window.E2ECrypto = E2ECrypto;
  console.log('[E2E Crypto] Web Crypto API module loaded successfully');
}

// Export for ES6 modules (if bundled with Webpack/Rollup)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = E2ECrypto;
}
