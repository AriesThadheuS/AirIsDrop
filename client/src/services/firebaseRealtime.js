import { initializeApp, getApps } from 'firebase/app';
import { getDatabase, ref, set, onValue, remove, update } from 'firebase/database';
import { useState, useEffect } from 'react';

// Default / fallback Firebase config
const firebaseConfig = {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "AIzaSyDummyKeyAirIsDrop2026",
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || "airisdrop-spatial.firebaseapp.com",
    databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL || "https://airisdrop-spatial-default-rtdb.firebaseio.com",
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || "airisdrop-spatial",
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || "airisdrop-spatial.appspot.com",
    messagingSenderId: "998877665544",
    appId: "1:998877665544:web:airisdrop2026"
};

let db = null;
let useRealFirebase = false;

try {
    if (!getApps().length) {
        initializeApp(firebaseConfig);
    }
    db = getDatabase();
    useRealFirebase = true;
} catch (err) {
    console.warn('Firebase Realtime DB init notice (using local broadcast fallback):', err.message);
    useRealFirebase = false;
}

// Local PubSub Broadcast Channel fallback for offline/simulated Realtime DB
const broadcastChannel = new BroadcastChannel('airisdrop_rtdb_channel');

/**
 * Write session state to Firebase Realtime DB
 */
export async function pushSessionToFirebase(sessionId, sessionData) {
    const payload = {
        ...sessionData,
        updatedAt: Date.now(),
    };

    if (useRealFirebase && db) {
        try {
            await set(ref(db, `active_transfers/${sessionId}`), payload);
        } catch (e) {
            console.warn('Firebase RTDB set error (falling back to BroadcastChannel):', e.message);
        }
    }

    // Always broadcast locally for multi-tab / local client reactivity
    broadcastChannel.postMessage({ type: 'SESSION_UPDATE', sessionId, data: payload });
    localStorage.setItem(`airisdrop_session_${sessionId}`, JSON.stringify(payload));
    return payload;
}

/**
 * Update step-by-step state in Firebase Realtime DB
 */
export async function updateFirebaseSessionState(sessionId, updates) {
    const payload = {
        ...updates,
        updatedAt: Date.now(),
    };

    if (useRealFirebase && db) {
        try {
            await update(ref(db, `active_transfers/${sessionId}`), payload);
        } catch (e) {
            console.warn('Firebase RTDB update error:', e.message);
        }
    }

    broadcastChannel.postMessage({ type: 'SESSION_UPDATE', sessionId, updates: payload });
    const raw = localStorage.getItem(`airisdrop_session_${sessionId}`);
    if (raw) {
        const prev = JSON.parse(raw);
        localStorage.setItem(`airisdrop_session_${sessionId}`, JSON.stringify({ ...prev, ...payload }));
    }
}

/**
 * Auto-delete cloud buffer permanently from Firebase Realtime DB
 */
export async function deleteFirebaseSessionBuffer(sessionId) {
    if (useRealFirebase && db) {
        try {
            await remove(ref(db, `active_transfers/${sessionId}`));
            console.log(`[Firebase RTDB] 🗑️ Permanently deleted session buffer: ${sessionId}`);
        } catch (e) {
            console.warn('Firebase RTDB remove error:', e.message);
        }
    }

    broadcastChannel.postMessage({ type: 'SESSION_DELETE', sessionId });
    localStorage.removeItem(`airisdrop_session_${sessionId}`);
}

/**
 * React Hook: Listen to Firebase Realtime DB step-by-step state
 */
export function useFirebaseTransferState(sessionId) {
    const [activeSession, setActiveSession] = useState(null);

    useEffect(() => {
        if (!sessionId) {
            setActiveSession(null);
            return;
        }

        let unsubscribeFirebase = null;

        if (useRealFirebase && db) {
            try {
                const sessionRef = ref(db, `active_transfers/${sessionId}`);
                unsubscribeFirebase = onValue(sessionRef, (snapshot) => {
                    const val = snapshot.val();
                    if (val) setActiveSession(val);
                });
            } catch (e) {
                console.warn('Firebase listener attach error:', e);
            }
        }

        // Read initial local fallback if present
        const raw = localStorage.getItem(`airisdrop_session_${sessionId}`);
        if (raw) {
            try {
                setActiveSession(JSON.parse(raw));
            } catch (_) { }
        }

        const handleBroadcast = (event) => {
            if (event.data?.sessionId === sessionId) {
                if (event.data.type === 'SESSION_DELETE') {
                    setActiveSession(null);
                } else if (event.data.type === 'SESSION_UPDATE') {
                    setActiveSession((prev) => ({ ...prev, ...(event.data.data || event.data.updates) }));
                }
            }
        };

        broadcastChannel.addEventListener('message', handleBroadcast);

        return () => {
            if (unsubscribeFirebase) unsubscribeFirebase();
            broadcastChannel.removeEventListener('message', handleBroadcast);
        };
    }, [sessionId]);

    return activeSession;
}
