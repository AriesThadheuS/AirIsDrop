/**
 * AirIsDrop - Firebase Authentication & MySQL Sync
 * Handles user authentication, session management, and backend synchronization
 */

// Firebase configuration for project airdrop-e819e
const firebaseConfig = {
  apiKey: "AIzaSy-DI-EXAMPLE-api-key-for-airdrop-e819e",  // Replace with real Firebase Web API key from Firebase Console > Project Settings > Web Apps
  authDomain: "airdrop-e819e.firebaseapp.com",
  projectId: "airdrop-e819e",
  storageBucket: "airdrop-e819e.appspot.com",
  messagingSenderId: "253583993856",
  appId: "1:253583993856:web:0a8766abd30e91bd817ce5"
};

// Initialize Firebase
async function initFirebase() {
  if (typeof firebase === 'undefined') {
    console.warn('Firebase SDK not loaded');
    return false;
  }

  try {
    // Apply the real Firebase config before initialization
    if (!firebase.apps.length) {
      firebase.initializeApp(firebaseConfig);
    }
        
        // Enable persistence
        await firebase.auth().setPersistence(firebase.auth.Auth.Persistence.LOCAL);
        
        console.log('Firebase initialized');
        return true;
    } catch (error) {
        console.error('Firebase initialization failed:', error);
        return false;
    }
}

// Auth state observer
function observeAuthState(callback) {
    if (typeof firebase === 'undefined') return;
    
    firebase.auth().onAuthStateChanged(async (user) => {
        if (user) {
            // User is signed in
            const token = await user.getIdToken();
            const userData = await syncUserWithBackend(user, token);
            
            if (userData) {
                AppState.user = userData;
                AppState.isAuthenticated = true;
                AppState.biometricsEnrolled = userData.biometricsEnrolled || false;
                
                sessionStorage.setItem('authToken', token);
                sessionStorage.setItem('userData', JSON.stringify(userData));
            }
        } else {
            // User is signed out
            AppState.user = null;
            AppState.isAuthenticated = false;
            AppState.biometricsEnrolled = false;
        }
        
        if (callback) callback(AppState.isAuthenticated, AppState.user);
    });
}

// Sync Firebase user with MySQL backend
async function syncUserWithBackend(firebaseUser, idToken) {
    try {
        const response = await fetch('/api/auth/sync', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${idToken}`
            },
            body: JSON.stringify({
                uid: firebaseUser.uid,
                email: firebaseUser.email,
                displayName: firebaseUser.displayName,
                photoURL: firebaseUser.photoURL,
                emailVerified: firebaseUser.emailVerified
            })
        });
        
        const data = await response.json();
        
        if (data.success) {
            return data.user;
        } else {
            console.error('Backend sync failed:', data.message);
            return null;
        }
    } catch (error) {
        console.error('Backend sync error:', error);
        return null;
    }
}

// Login with email/password
async function loginWithEmail(email, password) {
    if (typeof firebase === 'undefined') {
        throw new Error('Firebase not initialized');
    }
    
    const userCredential = await firebase.auth().signInWithEmailAndPassword(email, password);
    const token = await userCredential.user.getIdToken();
    
    // Sync with backend
    const userData = await syncUserWithBackend(userCredential.user, token);
    
    return { user: userCredential.user, token, userData };
}

// Signup with email/password
async function signupWithEmail(email, password, username) {
    if (typeof firebase === 'undefined') {
        throw new Error('Firebase not initialized');
    }
    
    const userCredential = await firebase.auth().createUserWithEmailAndPassword(email, password);
    
    // Update profile with username
    await userCredential.user.updateProfile({
        displayName: username
    });
    
    const token = await userCredential.user.getIdToken();
    
    // Create user in backend
    const response = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
            username,
            email,
            uid: userCredential.user.uid
        })
    });
    
    const data = await response.json();
    
    return { user: userCredential.user, token, userData: data.user };
}

// Sign out
async function signOut() {
    if (typeof firebase !== 'undefined') {
        await firebase.auth().signOut();
    }
    
    // Clear local storage
    sessionStorage.removeItem('authToken');
    sessionStorage.removeItem('userData');
    localStorage.removeItem('authToken');
    localStorage.removeItem('userData');
    
    AppState.user = null;
    AppState.isAuthenticated = false;
    AppState.biometricsEnrolled = false;
}

// Get current user profile from backend
async function getUserProfile() {
    const token = sessionStorage.getItem('authToken') || localStorage.getItem('authToken');
    
    if (!token) return null;
    
    try {
        const response = await fetch('/api/user/profile', {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        
        const data = await response.json();
        
        if (data.success) {
            return data.user;
        }
        
        return null;
    } catch (error) {
        console.error('Failed to get user profile:', error);
        return null;
    }
}

// Update user profile
async function updateUserProfile(updates) {
    const token = sessionStorage.getItem('authToken') || localStorage.getItem('authToken');
    
    if (!token) throw new Error('Not authenticated');
    
    try {
        const response = await fetch('/api/user/profile', {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify(updates)
        });
        
        const data = await response.json();
        
        if (data.success) {
            AppState.user = { ...AppState.user, ...data.user };
            sessionStorage.setItem('userData', JSON.stringify(AppState.user));
            return data.user;
        }
        
        throw new Error(data.message || 'Update failed');
    } catch (error) {
        console.error('Failed to update profile:', error);
        throw error;
    }
}

// Save hand biometrics
async function saveHandBiometrics(biometricData) {
    const token = sessionStorage.getItem('authToken') || localStorage.getItem('authToken');
    
    if (!token) throw new Error('Not authenticated');
    
    try {
        const response = await fetch('/api/user/hand-biometrics', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify(biometricData)
        });
        
        const data = await response.json();
        
        if (data.success) {
            AppState.biometricsEnrolled = true;
            if (AppState.user) {
                AppState.user.biometricsEnrolled = true;
                sessionStorage.setItem('userData', JSON.stringify(AppState.user));
            }
            return data;
        }
        
        throw new Error(data.message || 'Failed to save biometrics');
    } catch (error) {
        console.error('Failed to save biometrics:', error);
        throw error;
    }
}

// Check if user has biometrics enrolled
async function checkBiometricsStatus() {
    const token = sessionStorage.getItem('authToken') || localStorage.getItem('authToken');
    
    if (!token) return false;
    
    try {
        const response = await fetch('/api/user/hand-biometrics', {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        
        const data = await response.json();
        return data.success && data.enrolled;
    } catch (error) {
        console.error('Failed to check biometrics:', error);
        return false;
    }
}

// Password reset
async function sendPasswordReset(email) {
    if (typeof firebase === 'undefined') {
        throw new Error('Firebase not initialized');
    }
    
    await firebase.auth().sendPasswordResetEmail(email);
}

// Email verification
async function sendEmailVerification() {
    if (typeof firebase === 'undefined' || !firebase.auth().currentUser) {
        throw new Error('No user signed in');
    }
    
    await firebase.auth().currentUser.sendEmailVerification();
}

// Token refresh
async function refreshToken() {
    if (typeof firebase === 'undefined' || !firebase.auth().currentUser) {
        return null;
    }
    
    const token = await firebase.auth().currentUser.getIdToken(true);
    sessionStorage.setItem('authToken', token);
    
    // Sync with backend
    const userData = await syncUserWithBackend(firebase.auth().currentUser, token);
    if (userData) {
        AppState.user = userData;
        sessionStorage.setItem('userData', JSON.stringify(userData));
    }
    
    return token;
}

// Export functions
window.Auth = {
    initFirebase,
    observeAuthState,
    loginWithEmail,
    signupWithEmail,
    signOut,
    getUserProfile,
    updateUserProfile,
    saveHandBiometrics,
    checkBiometricsStatus,
    sendPasswordReset,
    sendEmailVerification,
    refreshToken,
    syncUserWithBackend
};

// Auto-initialize on load
document.addEventListener('DOMContentLoaded', async () => {
    await initFirebase();
    observeAuthState((isAuth, user) => {
        // Dispatch custom event for app.js to listen
        window.dispatchEvent(new CustomEvent('authStateChanged', {
            detail: { isAuthenticated: isAuth, user }
        }));
    });
});