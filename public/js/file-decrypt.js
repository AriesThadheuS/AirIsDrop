/**
 * public/js/file-decrypt.js
 * AirIsDrop — Encrypted File Link Decryption & Download
 *
 * Provides window.AirIsDropFileDecrypt — a lightweight module that:
 *   1. Fetches the encrypted payload from GET /api/v1/transfer/download/:sessionId
 *   2. Decrypts it with AES-256-GCM using the session key received via WebRTC METADATA
 *   3. Reconstructs the original Blob with correct MIME type and filename
 *   4. Triggers a browser download (createObjectURL + <a>.click())
 *   5. Verifies MD5 integrity against the server-provided checksum
 *
 * Key flow:
 *   Sender stages file → server encrypts buffer → stores base64(ciphertext+authTag) + IV in DB
 *   Sender sends sessionKey (base64) to receiver via P2P METADATA frame
 *   After UNGRAB verification, receiver calls AirIsDropFileDecrypt.downloadFromLink(sessionId, sessionKey)
 *   Browser decrypts → Blob → download
 *
 * Security properties:
 *   - AES-256-GCM: authenticated encryption — authTag detects any tampering before decryption
 *   - Session key is never stored server-side — only transmitted peer-to-peer via WebRTC
 *   - After download the key reference is zeroed from memory
 *   - Falls back gracefully to P2P WebRTC path if encrypted link is unavailable (404)
 *
 * Usage:
 *   const result = await window.AirIsDropFileDecrypt.downloadFromLink(sessionId, sessionKeyB64, { token });
 *   // result: { ok: true, fileName, mimeType, bytes } or { ok: false, reason, fallbackToP2P }
 */

'use strict';

(function (global) {

  // ── Helpers ────────────────────────────────────────────────────────────────

  /** base64 → Uint8Array (works in browser and Node.js with Buffer shim) */
  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /** Compute MD5 hex of an ArrayBuffer via SparkMD5 if available, else skip */
  async function computeMd5(arrayBuffer) {
    if (typeof SparkMD5 !== 'undefined') {
      const spark = new SparkMD5.ArrayBuffer();
      spark.append(arrayBuffer);
      return spark.end();
    }
    return null; // MD5 check skipped if SparkMD5 not loaded
  }

  /** Extract #dek=... fragment from URL hash without touching server, then scrub it */
  function extractDekFromHash(hashStr) {
    const raw = (hashStr !== undefined ? hashStr : (typeof window !== 'undefined' ? window.location.hash : '')) || '';
    const m = raw.match(/(?:^#|&)dek=([^&]+)/i);
    if (!m) return null;
    try {
      const val = decodeURIComponent(m[1]).replace(/-/g, '+').replace(/_/g, '/');
      if (hashStr === undefined && typeof window !== 'undefined' && window.history?.replaceState) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
      return val + '='.repeat((4 - (val.length % 4)) % 4);
    } catch (_) {
      return null;
    }
  }

  /** Persist decrypted payload in browser IndexedDB (local-only, zero server copy) */
  async function saveDecryptedToIndexedDB(sessionId, fileName, mimeType, arrayBuffer) {
    if (typeof indexedDB === 'undefined') return false;
    try {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('airisdrop_local_vault', 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('received_files')) {
            req.result.createObjectStore('received_files', { keyPath: 'sessionId' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction('received_files', 'readwrite');
        tx.objectStore('received_files').put({
          sessionId: String(sessionId || ''),
          fileName: String(fileName || 'airisdrop_payload'),
          mimeType: String(mimeType || 'application/octet-stream'),
          bytes: arrayBuffer ? arrayBuffer.byteLength : 0,
          savedAt: new Date().toISOString(),
          data: arrayBuffer,
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return true;
    } catch (_) {
      return false;
    }
  }

  /** Trigger browser download for a Blob */
  function triggerDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), { href: url, download: fileName || 'airisdrop_payload' });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  // ── Main decrypt-to-download function ─────────────────────────────────────

  /**
   * Fetch the encrypted payload from the server, AES-256-GCM decrypt it,
   * and trigger a browser download of the original file.
   *
   * @param {string}  sessionId     — the staging session ID
   * @param {string}  sessionKeyB64 — base64-encoded 32-byte AES-256 key (from P2P METADATA)
   * @param {object}  [opts]
   * @param {string}  [opts.token]  — JWT bearer token for the /download request
   * @param {string}  [opts.apiBase]— API base URL (defaults to window.location.origin)
   * @returns {Promise<{ok:boolean, fileName?:string, mimeType?:string, bytes?:number, reason?:string, fallbackToP2P?:boolean}>}
   */
  async function downloadFromLink(sessionId, sessionKeyB64, opts = {}) {
    const apiBase = (opts.apiBase || window.__AIRISDROP_API_BASE || window._API_BASE || window.location.origin).replace(/\/+$/, '');
    const token   = opts.token
      || sessionStorage.getItem('airisdrop_token')
      || localStorage.getItem('airisdrop_token')
      || '';

    // ── 1. Fetch encrypted payload from server ───────────────────────────
    let payload;
    try {
      const dlHeaders = { 'Authorization': `Bearer ${token}` };
      if (opts.verificationToken) {
        dlHeaders['X-Verification-Token'] = String(opts.verificationToken);
      }
      const res = await fetch(`${apiBase}/api/v1/transfer/download/${encodeURIComponent(sessionId)}`, {
        headers: dlHeaders,
      });

      if (res.status === 404) {
        // Link not stored — file was too large for DB path or storage failed
        return { ok: false, error_type: 'STAGING_UNAVAILABLE', reason: 'Encrypted link not available for this session.', fallbackToP2P: true };
      }
      if (res.status === 410) {
        const body = await res.json().catch(() => ({}));
        return { ok: false, error_type: 'SESSION_EXPIRED', reason: body.message || 'Encrypted link expired.', fallbackToP2P: false };
      }
      if (res.status === 502 || res.status === 503) {
        const body = await res.json().catch(() => ({}));
        return { ok: false, error_type: 'STAGING_UNAVAILABLE', reason: body.message || `Staging unavailable (${res.status})`, fallbackToP2P: true };
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        return { ok: false, error_type: body.error_type || 'DOWNLOAD_ERROR', reason: body.message || `Server returned ${res.status}`, fallbackToP2P: false };
      }

      const body = await res.json();
      payload = body?.data || body;
    } catch (fetchErr) {
      return { ok: false, error_type: 'STAGING_UNAVAILABLE', reason: `Fetch failed: ${fetchErr.message}`, fallbackToP2P: true };
    }

    const { encryptedPayload, ivB64, chunks, fileName, mimeType, fileMd5 } = payload;
    const effectiveKeyB64 = sessionKeyB64 || extractDekFromHash();

    if ((!encryptedPayload || !ivB64) && (!Array.isArray(chunks) || chunks.length === 0)) {
      return { ok: false, reason: 'Server response missing encrypted payload or chunks.', fallbackToP2P: false };
    }
    if (!effectiveKeyB64) {
      return { ok: false, reason: 'Session key not available — P2P WebRTC key exchange or #dek fragment required.', fallbackToP2P: true };
    }

    // ── 2. Import the AES-256-GCM key via Web Crypto API ────────────────
    let cryptoKey;
    try {
      const rawKey = b64ToBytes(effectiveKeyB64);
      cryptoKey = await crypto.subtle.importKey(
        'raw', rawKey, { name: 'AES-GCM', length: 256 }, false, ['decrypt']
      );
    } catch (keyErr) {
      return { ok: false, reason: `Key import failed: ${keyErr.message}`, fallbackToP2P: false };
    }

    // ── 3. Decrypt (Chunked with AAD = sessionId:index OR single-blob) ────
    let plaintextParts = [];
    let totalBytes = 0;
    try {
      if (Array.isArray(chunks) && chunks.length > 0) {
        const orderedChunks = [...chunks].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
        for (let i = 0; i < orderedChunks.length; i++) {
          const ch = orderedChunks[i];
          const idx = typeof ch.index === 'number' ? ch.index : i;
          const iv = b64ToBytes(ch.ivB64 || ch.iv);
          const ct = b64ToBytes(ch.ciphertextB64 || ch.ciphertext);
          const aad = new TextEncoder().encode(`${sessionId}:${idx}`);
          const dec = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
            cryptoKey,
            ct
          );
          plaintextParts.push(dec);
          totalBytes += dec.byteLength;
        }
      } else {
        const iv         = b64ToBytes(ivB64);
        const ciphertext = b64ToBytes(encryptedPayload);  // includes 16-byte authTag at end
        const aad        = new TextEncoder().encode(`${sessionId}:0`);
        let dec;
        try {
          dec = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
            cryptoKey,
            ciphertext
          );
        } catch (_) {
          // Legacy fallback for pre-C-13 single-blob payloads without AAD
          dec = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv, tagLength: 128 },
            cryptoKey,
            ciphertext
          );
        }
        plaintextParts.push(dec);
        totalBytes = dec.byteLength;
      }
    } catch (decErr) {
      // AES-GCM decrypt failure = authentication tag mismatch (file tampered, AAD mismatch, or wrong key)
      return {
        ok: false,
        error_type: 'DECRYPT_AAD_MISMATCH',
        reason: `Decryption failed (AAD/key mismatch) — file may be corrupted or the session key is incorrect. (${decErr.message})`,
        fallbackToP2P: false,
      };
    }

    // ── 4. Integrity check (MD5) ──────────────────────────────────────────
    const mergedPlaintext = plaintextParts.length === 1
      ? plaintextParts[0]
      : await new Blob(plaintextParts).arrayBuffer();
    if (fileMd5) {
      const actualMd5 = await computeMd5(mergedPlaintext);
      if (actualMd5 && actualMd5 !== fileMd5) {
        return { ok: false, reason: `MD5 integrity check failed — expected ${fileMd5}, got ${actualMd5}.`, fallbackToP2P: false };
      }
    }

    // ── 5. Persist locally to IndexedDB + trigger browser download ────────
    const savedLocally = opts.saveLocal !== false
      ? await saveDecryptedToIndexedDB(sessionId, fileName, mimeType, mergedPlaintext)
      : false;
    // B-05 FIX: Surface IndexedDB write errors to user
    if (opts.saveLocal !== false && !savedLocally) {
      window.showToast?.(`File saved to browser downloads, but could not cache locally (disk full or IndexedDB disabled)`, "warning");
    }
    const blob = new Blob(plaintextParts, { type: mimeType || 'application/octet-stream' });
    triggerDownload(blob, fileName || 'airisdrop_payload');

    // Best-effort scoped purge ACK after local save/download (preserves audit history)
    if (token && sessionId) {
      fetch(`${apiBase}/api/v1/transfer/session/${encodeURIComponent(sessionId)}/ack-saved`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({ savedLocal: true }),
      }).catch(() => {});
    }

    // Zero session key reference from local scope (forward secrecy best-effort)
    cryptoKey = null;

    return {
      ok:           true,
      fileName:     fileName,
      mimeType:     mimeType,
      bytes:        totalBytes,
      savedLocally,
    };
  }

  // ── Expose as window.AirIsDropFileDecrypt ─────────────────────────────────
  global.AirIsDropFileDecrypt = {
    downloadFromLink,
    extractDekFromHash,
    saveDecryptedToIndexedDB,
    /** Exposed for unit testing only */
    _b64ToBytes: b64ToBytes,
    _triggerDownload: triggerDownload,
  };

})(typeof window !== 'undefined' ? window : global);
