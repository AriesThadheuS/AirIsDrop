/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Cryptography Helper Module
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Wrapper around window.e2ee_* functions (in crypto_e2ee.js) for convenience.
 *
 * Provides:
 *   • ECDH P-256 key pair generation
 *   • HKDF-SHA256 key derivation (shared secret → AES-256-GCM)
 *   • AES-256-GCM encryption/decryption (with random IV per message)
 *   • Base64 key import/export for transport
 *   • Zero-knowledge: secret keys never leave the browser
 *
 * Usage:
 *   const { pubKeyB64, privKeyHandle } = await crypto.generateKeyPair();
 *   const aesKeyHandle = await crypto.deriveAESKey(privKeyHandle, remotePubKeyB64);
 *   const ciphertext = await crypto.encrypt(aesKeyHandle, plaintext);
 *   const plaintext = await crypto.decrypt(aesKeyHandle, ciphertext);
 *
 * ─────────────────────────────────────────────────────────────────────────────
 */

window.crypto_airisdrop = (function () {
    'use strict';

    /**
     * Wait for crypto_e2ee.js to load and become ready.
     */
    async function waitForE2EE() {
        let attempts = 0;
        while (!window.e2ee_isReady || !window.e2ee_isReady()) {
            if (attempts > 50) {
                throw new Error('[Crypto] E2EE library failed to load');
            }
            await new Promise(r => setTimeout(r, 100));
            attempts++;
        }
    }

    /**
     * Generate an ephemeral ECDH P-256 key pair.
     * @returns {Promise<{pubKeyB64, privKeyHandle}>}
     */
    async function generateKeyPair() {
        await waitForE2EE();
        try {
            const result = await window.e2ee_generateKeyPair();
            return {
                pubKeyB64: result.publicKeyB64,
                privKeyHandle: result.privateKeyHandle,
            };
        } catch (err) {
            console.error('[Crypto] Key generation failed:', err.message);
            throw err;
        }
    }

    /**
     * Derive an AES-256-GCM key from ECDH shared secret using HKDF-SHA256.
     * @param {number} localPrivKeyHandle - Handle to local ECDH private key
     * @param {string} remotePubKeyB64 - Remote party's ECDH public key (base64)
     * @returns {Promise<number>} - Handle to derived AES key
     */
    async function deriveAESKey(localPrivKeyHandle, remotePubKeyB64) {
        await waitForE2EE();
        try {
            return await window.e2ee_deriveAESKey(localPrivKeyHandle, remotePubKeyB64);
        } catch (err) {
            console.error('[Crypto] Key derivation failed:', err.message);
            throw err;
        }
    }

    /**
     * Encrypt plaintext using AES-256-GCM.
     * @param {number} aesKeyHandle - Handle to AES key (from deriveAESKey)
     * @param {Uint8Array} plaintext - Data to encrypt
     * @returns {Promise<Uint8Array>} - Encrypted blob (format: nonce(12B) || ciphertext || tag(16B))
     */
    async function encrypt(aesKeyHandle, plaintext) {
        await waitForE2EE();
        try {
            return await window.e2ee_encrypt(aesKeyHandle, plaintext);
        } catch (err) {
            console.error('[Crypto] Encryption failed:', err.message);
            throw err;
        }
    }

    /**
     * Decrypt ciphertext using AES-256-GCM.
     * @param {number} aesKeyHandle - Handle to AES key
     * @param {Uint8Array} ciphertext - Encrypted blob (format: nonce(12B) || ciphertext || tag(16B))
     * @returns {Promise<Uint8Array>} - Decrypted plaintext
     */
    async function decrypt(aesKeyHandle, ciphertext) {
        await waitForE2EE();
        try {
            return await window.e2ee_decrypt(aesKeyHandle, ciphertext);
        } catch (err) {
            console.error('[Crypto] Decryption failed:', err.message);
            throw err;
        }
    }

    /**
     * Export a public key from a private key handle (base64).
     * @param {number} keyHandle - Handle to key
     * @returns {Promise<string>} - Public key (base64)
     */
    async function exportPublicKey(keyHandle) {
        await waitForE2EE();
        try {
            return await window.e2ee_exportPublicKey(keyHandle);
        } catch (err) {
            console.error('[Crypto] Public key export failed:', err.message);
            throw err;
        }
    }

    /**
     * Check if crypto library is ready.
     */
    function isReady() {
        return window.e2ee_isReady && window.e2ee_isReady();
    }

    // Public API
    return {
        generateKeyPair,
        deriveAESKey,
        encrypt,
        decrypt,
        exportPublicKey,
        isReady,
        waitForE2EE,
    };
})();

console.log('[AirIsDrop] ✅ Crypto helper initialized');
