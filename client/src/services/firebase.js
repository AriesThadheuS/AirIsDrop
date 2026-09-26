import { initializeApp, getApps } from 'firebase/app';
import { getDatabase, ref, set, onValue, remove, update } from 'firebase/database';
import { useState, useEffect } from 'react';

// Exact Production Firebase Config
export const firebaseConfig = {
    apiKey: "AIzaSyDEmmWYYVZI7pv9RiOXA9ZXWguOEb1SA4s",
    authDomain: "airdrop-e819e.firebaseapp.com",
    projectId: "airdrop-e819e",
    storageBucket: "airdrop-e819e.firebasestorage.app",
    messagingSenderId: "253583993856",
    appId: "1:253583993856:web:0a8766abd30e91bd817ce5",
    measurementId: "G-0R8YJR2ZKV"
};

let app = null;
let db = null;
let useRealFirebase = false;

try {
    if (!getApps().length) {
        app = initializeApp(firebaseConfig);
    }
    db = getDatabase();
    useRealFirebase = true;
    console.log('[Firebase Service] ✅ Production Firebase initialized (airdrop-e819e)');
} catch (err) {
    console.warn('[Firebase Service] Firebase init fallback:', err.message);
    useRealFirebase = false;
}

// Local PubSub Broadcast Channel fallback for offline/simulated Realtime DB
const broadcastChannel = new BroadcastChannel('airisdrop_transfers_channel');

/**
 * Push transfer state to Firebase Realtime Database schema (/transfers/{transferId})
 */
export async function pushTransferToFirebase(transferId, transferData) {
    const payload = {
        sender_name: transferData.sender_name || 'aries',
        sender_uid: transferData.sender_uid || 'usr_9981',
        status: transferData.status || 'SENDER_GRABBED',
        distance_meters: transferData.distance_meters || 2.5,
        timer_remaining_sec: transferData.timer_remaining_sec || 60,
        otp_code_hash: transferData.otp_code_hash || 'e10adc3949ba59abbe56e057f20f883e',
        encrypted_data: transferData.encrypted_data || 'U2FsdGVkX19...',
        network_status: transferData.network_status || 'NORMAL',
        time_extended: transferData.time_extended || false,
        fileName: transferData.fileName || 'data.bin',
        fileSize: transferData.fileSize || 1048576,
        updatedAt: Date.now(),
    };

    if (useRealFirebase && db) {
        try {
            await set(ref(db, `transfers/${transferId}`), payload);
        } catch (e) {
            console.warn('Firebase set error:', e.message);
        }
    }

    broadcastChannel.postMessage({ type: 'TRANSFER_UPDATE', transferId, data: payload });
    localStorage.setItem(`airisdrop_transfer_${transferId}`, JSON.stringify(payload));
    return payload;
}

/**
 * Update active transfer state in Firebase Realtime Database
 */
export async function updateTransferStateInFirebase(transferId, updates) {
    const payload = {
        ...updates,
        updatedAt: Date.now(),
    };

    if (useRealFirebase && db) {
        try {
            await update(ref(db, `transfers/${transferId}`), payload);
        } catch (e) {
            console.warn('Firebase update error:', e.message);
        }
    }

    broadcastChannel.postMessage({ type: 'TRANSFER_UPDATE', transferId, updates: payload });
    const raw = localStorage.getItem(`airisdrop_transfer_${transferId}`);
    if (raw) {
        const prev = JSON.parse(raw);
        localStorage.setItem(`airisdrop_transfer_${transferId}`, JSON.stringify({ ...prev, ...payload }));
    }
}

/**
 * Auto-delete cloud buffer permanently from Firebase Realtime DB
 */
export async function deleteTransferFromFirebase(transferId) {
    if (useRealFirebase && db) {
        try {
            await remove(ref(db, `transfers/${transferId}`));
            console.log(`[Firebase RTDB] 🗑️ Cloud buffer auto-deleted: transfers/${transferId}`);
        } catch (e) {
            console.warn('Firebase remove error:', e.message);
        }
    }

    broadcastChannel.postMessage({ type: 'TRANSFER_DELETE', transferId });
    localStorage.removeItem(`airisdrop_transfer_${transferId}`);
}

/**
 * React Hook: Realtime listener on `/transfers/{transferId}`
 */
export function useFirebaseTransferState(transferId) {
    const [activeTransfer, setActiveTransfer] = useState(null);

    useEffect(() => {
        if (!transferId) {
            setActiveTransfer(null);
            return;
        }

        let unsubscribeFirebase = null;

        if (useRealFirebase && db) {
            try {
                const transferRef = ref(db, `transfers/${transferId}`);
                unsubscribeFirebase = onValue(transferRef, (snapshot) => {
                    const val = snapshot.val();
                    if (val) setActiveTransfer(val);
                });
            } catch (e) {
                console.warn('Firebase listener error:', e);
            }
        }

        const raw = localStorage.getItem(`airisdrop_transfer_${transferId}`);
        if (raw) {
            try {
                setActiveTransfer(JSON.parse(raw));
            } catch (_) { }
        }

        const handleBroadcast = (event) => {
            if (event.data?.transferId === transferId) {
                if (event.data.type === 'TRANSFER_DELETE') {
                    setActiveTransfer(null);
                } else if (event.data.type === 'TRANSFER_UPDATE') {
                    setActiveTransfer((prev) => ({ ...prev, ...(event.data.data || event.data.updates) }));
                }
            }
        };

        broadcastChannel.addEventListener('message', handleBroadcast);

        return () => {
            if (unsubscribeFirebase) unsubscribeFirebase();
            broadcastChannel.removeEventListener('message', handleBroadcast);
        };
    }, [transferId]);

    return activeTransfer;
}
