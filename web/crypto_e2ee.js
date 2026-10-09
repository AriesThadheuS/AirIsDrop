/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Browser-Side E2EE Engine (Web Crypto API)
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Cryptographic architecture:
 *   Key exchange  : ECDH P-256 (ephemeral key pair per session)
 *   Key derivation: HKDF-SHA-256  (from shared secret → AES-GCM-256 key)
 *   Encryption    : AES-GCM 256-bit, 96-bit random IV per payload
 *   Integrity     : AES-GCM authentication tag (128-bit) — authenticated encryption
 *
 * Properties:
 *   • The raw AES key is NEVER transmitted to or stored on the server.
 *   • Each file/payload uses a fresh 96-bit IV — no IV reuse.
 *   • The encrypted blob wire format:
 *       [4 bytes] magic  = 0x41 0x49 0x45 0x32  ("AIE2")
 *       [4 bytes] ivLen  = 12 (uint32 little-endian)
 *       [12 bytes] iv
 *       [N bytes] AES-GCM ciphertext + 16-byte auth tag
 *   • The ECDH public key is exchanged out-of-band via the sessionId payload
 *     in the CustomEvent detail (flutter_e2ee_pubkey / receiver_e2ee_pubkey).
 *
 * Public API (called from Dart via js_util):
 *   window.e2ee_generateKeyPair()  → { publicKeyB64, privateKeyHandle }
 *   window.e2ee_deriveAESKey(localPrivKeyHandle, remotePubKeyB64)
 *                                  → aesKeyHandle
 *   window.e2ee_encrypt(aesKeyHandle, plaintextUint8Array) → Uint8Array
 *   window.e2ee_decrypt(aesKeyHandle, ciphertextUint8Array) → Uint8Array
 *   window.e2ee_exportPublicKey(privateKeyHandle) → base64 string
 *   window.e2ee_isReady()          → boolean
 *
 * Key handles are opaque integer IDs managed by an in-memory Map.
 * No CryptoKey objects ever leave this module.
 * ─────────────────────────────────────────────────────────────────────────────
 */
(function () {
    'use strict';

    const MAGIC   = new Uint8Array([0x41, 0x49, 0x45, 0x32]); // "AIE2"
    const IV_LEN  = 12; // bytes — 96-bit IV for AES-GCM

    // Opaque handle store: integer ID → CryptoKey / CryptoKeyPair
    let _nextHandle = 1;
    const _store    = new Map();

    function _storeKey(key) {
        const id = _nextHandle++;
        _store.set(id, key);
        return id;
    }

    // ── Utility: base64 ↔ ArrayBuffer ─────────────────────────────────────────
    function _b64ToBytes(b64) {
        const bin  = atob(b64);
        const buf  = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
        return buf;
    }

    function _bytesToB64(buf) {
        let bin = '';
        const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin);
    }

    // ── ECDH P-256: generate ephemeral key pair ────────────────────────────────
    // Returns { publicKeyB64: string, privateKeyHandle: int }
    window.e2ee_generateKeyPair = async function () {
        const pair = await crypto.subtle.generateKey(
            { name: 'ECDH', namedCurve: 'P-256' },
            true,   // extractable (we need to export the public key for exchange)
            ['deriveKey'],
        );
        const pubRaw    = await crypto.subtle.exportKey('raw', pair.publicKey);
        const pubB64    = _bytesToB64(pubRaw);
        const privHandle = _storeKey(pair.privateKey); // private key never exported
        const pubHandle  = _storeKey(pair.publicKey);
        return { publicKeyB64: pubB64, privateKeyHandle: privHandle, publicKeyHandle: pubHandle };
    };

    // ── Export public key as base64 from handle ───────────────────────────────
    window.e2ee_exportPublicKey = async function (keyHandle) {
        const key = _store.get(keyHandle);
        if (!key) throw new Error(`[E2EE] Unknown key handle: ${keyHandle}`);
        const raw = await crypto.subtle.exportKey('raw', key);
        return _bytesToB64(raw);
    };

    // ── ECDH key agreement + HKDF → AES-GCM-256 key ──────────────────────────
    // localPrivHandle : integer handle of our ECDH private key
    // remotePubKeyB64 : base64 raw public key bytes from the other party
    // Returns: integer handle for the derived AES-256-GCM key
    window.e2ee_deriveAESKey = async function (localPrivHandle, remotePubKeyB64) {
        const localPriv = _store.get(localPrivHandle);
        if (!localPriv) throw new Error(`[E2EE] Unknown private key handle: ${localPrivHandle}`);

        // Import remote ECDH public key from raw bytes
        const remotePubBytes = _b64ToBytes(remotePubKeyB64);
        const remotePub      = await crypto.subtle.importKey(
            'raw',
            remotePubBytes,
            { name: 'ECDH', namedCurve: 'P-256' },
            false, // not extractable — only used for derivation
            [],
        );

        // ECDH → shared secret via HKDF
        const sharedSecret = await crypto.subtle.deriveKey(
            { name: 'ECDH', public: remotePub },
            localPriv,
            { name: 'HKDF' },
            false,
            ['deriveKey'],
        );

        // HKDF-SHA-256 → AES-GCM-256
        const aesKey = await crypto.subtle.deriveKey(
            {
                name:   'HKDF',
                hash:   'SHA-256',
                salt:   new TextEncoder().encode('airisdrop-e2ee-v1-salt'),
                info:   new TextEncoder().encode('airisdrop-aes-gcm-256'),
            },
            sharedSecret,
            { name: 'AES-GCM', length: 256 },
            false, // never extractable
            ['encrypt', 'decrypt'],
        );

        return _storeKey(aesKey);
    };

    // ── AES-GCM-256 Encrypt ───────────────────────────────────────────────────
    // aesKeyHandle  : integer handle from e2ee_deriveAESKey
    // plaintext     : Uint8Array of raw file bytes
    // Returns       : Uint8Array with wire-format header + ciphertext
    window.e2ee_encrypt = async function (aesKeyHandle, plaintext) {
        const key = _store.get(aesKeyHandle);
        if (!key) throw new Error(`[E2EE] Unknown AES key handle: ${aesKeyHandle}`);

        const iv         = crypto.getRandomValues(new Uint8Array(IV_LEN));
        const cipherBuf  = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv, tagLength: 128 },
            key,
            plaintext,
        );
        const cipher     = new Uint8Array(cipherBuf);

        // Wire format: MAGIC(4) + ivLen(4 LE) + iv(12) + cipher(N)
        const totalLen  = 4 + 4 + IV_LEN + cipher.length;
        const out        = new Uint8Array(totalLen);
        const view       = new DataView(out.buffer);

        out.set(MAGIC, 0);
        view.setUint32(4, IV_LEN, true); // little-endian
        out.set(iv, 8);
        out.set(cipher, 8 + IV_LEN);

        return out;
    };

    // ── AES-GCM-256 Decrypt ───────────────────────────────────────────────────
    // aesKeyHandle  : integer handle from e2ee_deriveAESKey
    // ciphertext    : Uint8Array with wire-format header
    // Returns       : Uint8Array of plaintext, or throws on auth failure
    window.e2ee_decrypt = async function (aesKeyHandle, ciphertext) {
        const key = _store.get(aesKeyHandle);
        if (!key) throw new Error(`[E2EE] Unknown AES key handle: ${aesKeyHandle}`);

        // Parse wire format
        if (ciphertext.length < 8 + IV_LEN) {
            throw new Error('[E2EE] Ciphertext too short to contain header');
        }

        const magic = ciphertext.slice(0, 4);
        if (magic[0] !== MAGIC[0] || magic[1] !== MAGIC[1] ||
            magic[2] !== MAGIC[2] || magic[3] !== MAGIC[3]) {
            throw new Error('[E2EE] Invalid magic bytes — not an AIE2 payload');
        }

        const view   = new DataView(ciphertext.buffer,
            ciphertext.byteOffset, ciphertext.byteLength);
        const ivLen  = view.getUint32(4, true);
        if (ivLen !== IV_LEN) {
            throw new Error(`[E2EE] Unexpected IV length: ${ivLen}`);
        }

        const iv      = ciphertext.slice(8, 8 + ivLen);
        const payload = ciphertext.slice(8 + ivLen);

        try {
            const plainBuf = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv, tagLength: 128 },
                key,
                payload,
            );
            return new Uint8Array(plainBuf);
        } catch {
            // AES-GCM auth failure — payload has been tampered with
            throw new Error('[E2EE] Decryption failed: authentication tag mismatch');
        }
    };

    // ── Revoke a key handle (optional forward-secrecy cleanup) ────────────────
    window.e2ee_revokeKey = function (handle) {
        _store.delete(handle);
    };

    // ── Availability guard ────────────────────────────────────────────────────
    window.e2ee_isReady = function () {
        return typeof crypto !== 'undefined' &&
               typeof crypto.subtle !== 'undefined' &&
               typeof crypto.getRandomValues === 'function';
    };

    // Self-test on load (logs to console, does not throw)
    (async function _selfTest() {
        try {
            if (!window.e2ee_isReady()) {
                console.warn('[E2EE] Web Crypto API not available in this context.');
                return;
            }
            const msg     = new TextEncoder().encode('airisdrop-e2ee-self-test');
            const alice   = await window.e2ee_generateKeyPair();
            const bob     = await window.e2ee_generateKeyPair();

            const aliceAES = await window.e2ee_deriveAESKey(
                alice.privateKeyHandle, bob.publicKeyB64);
            const bobAES   = await window.e2ee_deriveAESKey(
                bob.privateKeyHandle, alice.publicKeyB64);

            const cipher    = await window.e2ee_encrypt(aliceAES, msg);
            const recovered = await window.e2ee_decrypt(bobAES, cipher);
            const ok        = new TextDecoder().decode(recovered) === 'airisdrop-e2ee-self-test';

            // Revoke test keys immediately
            [alice.privateKeyHandle, alice.publicKeyHandle,
             bob.privateKeyHandle,   bob.publicKeyHandle,
             aliceAES, bobAES].forEach(window.e2ee_revokeKey);

            if (ok) {
                console.log('[E2EE] ✅ AES-GCM-256 + ECDH P-256 self-test passed.');
            } else {
                console.error('[E2EE] ❌ Self-test FAILED — plaintext mismatch.');
            }
        } catch (e) {
            console.error('[E2EE] Self-test exception:', e.message);
        }
    })();

})();
