/**
 * AES-256 Symmetric Encryption / Decryption Utilities
 */

export async function encryptPayloadAES256(plainText, secretPin) {
    const encoder = new TextEncoder();
    const data = encoder.encode(plainText);

    // Derive AES-256 Key from OTP PIN
    const keyMaterial = await crypto.subtle.importKey(
        'raw',
        encoder.encode(String(secretPin).padEnd(32, '0')),
        'PBKDF2',
        false,
        ['deriveKey']
    );

    const salt = crypto.getRandomValues(new Uint8Array(16));
    // P0 FIX: Upgrade iterations from 100k to 600k (NIST Jan 2024 recommendation)
    const key = await crypto.subtle.deriveKey(
        {
            name: 'PBKDF2',
            salt,
            iterations: 600000,  // P0 FIX: 600k iterations (NIST Jan 2024 recommendation)
            hash: 'SHA-256',
        },
        keyMaterial,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt']
    );

    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encryptedBuffer = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        key,
        data
    );

    const combined = new Uint8Array(salt.length + iv.length + encryptedBuffer.byteLength);
    combined.set(salt, 0);
    combined.set(iv, salt.length);
    combined.set(new Uint8Array(encryptedBuffer), salt.length + iv.length);

    return btoa(String.fromCharCode(...combined));
}

export async function decryptPayloadAES256(cipherBase64, secretPin) {
    try {
        const combinedStr = atob(cipherBase64);
        const combined = new Uint8Array(combinedStr.length);
        for (let i = 0; i < combinedStr.length; i++) {
            combined[i] = combinedStr.charCodeAt(i);
        }

        const salt = combined.slice(0, 16);
        const iv = combined.slice(16, 28);
        const data = combined.slice(28);

        const encoder = new TextEncoder();
        const keyMaterial = await crypto.subtle.importKey(
            'raw',
            encoder.encode(String(secretPin).padEnd(32, '0')),
            'PBKDF2',
            false,
            ['deriveKey']
        );

        const key = await crypto.subtle.deriveKey(
            {
                name: 'PBKDF2',
                salt,
                iterations: 600000,  // P0 FIX: 600k iterations (NIST Jan 2024 recommendation)
                hash: 'SHA-256',
            },
            keyMaterial,
            { name: 'AES-GCM', length: 256 },
            false,
            ['decrypt']
        );

        const decryptedBuffer = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv },
            key,
            data
        );

        return new TextDecoder().decode(decryptedBuffer);
    } catch (e) {
        // Fallback if raw text
        return cipherBase64;
    }
}
