/**
 * AirIsDrop - Core Application State & Routing Logic

// Cache-busting & Service Worker purge (production-ready)
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then(registrations => {
    for (const reg of registrations) {
      reg.unregister();
    }
  });
}
if ('caches' in window) {
  caches.keys().then(cacheNames => {
    cacheNames.forEach(cacheName => caches.delete(cacheName));
  });
}

 * Cyberpunk Glassmorphism P2P AirGap Transfer Platform
 */

// Application State
const AppState = {
    user: null,
    isAuthenticated: false,
    currentPage: 'index',
    biometricsEnrolled: false,
    p2pSession: null,
    theme: 'dark'
};

// Initialize application
document.addEventListener('DOMContentLoaded', () => {
    initializeApp();
});

function initializeApp() {
    // Check authentication state
    checkAuthState();
    
    // Initialize page-specific logic
    const page = getCurrentPage();
    AppState.currentPage = page;
    
    switch (page) {
        case 'index':
            initLandingPage();
            break;
        case 'login':
            initLoginPage();
            break;
        case 'signup':
            initSignupPage();
            break;
        case 'home':
            initHomePage();
            break;
        case 'sender':
            initSenderPage();
            break;
        case 'receiver':
            initReceiverPage();
            break;
        case 'hand-registration':
            initHandRegistrationPage();
            break;
        case 'profile':
            initProfilePage();
            break;
    }
    
    // Setup global event listeners
    setupGlobalListeners();
}

function getCurrentPage() {
    const path = window.location.pathname;
    const page = path.split('/').pop().replace('.html', '') || 'index';
    return page;
}

function checkAuthState() {
    // Check sessionStorage/localStorage for auth token
    const token = sessionStorage.getItem('authToken') || localStorage.getItem('authToken');
    const userData = sessionStorage.getItem('userData') || localStorage.getItem('userData');
    
    if (token && userData) {
        try {
            AppState.user = JSON.parse(userData);
            AppState.isAuthenticated = true;
            AppState.biometricsEnrolled = AppState.user.biometricsEnrolled || false;
        } catch (e) {
            console.error('Failed to parse user data:', e);
            clearAuth();
        }
    }
    
    updateUIForAuthState();
}

function updateUIForAuthState() {
    const authElements = document.querySelectorAll('[data-auth-required]');
    const guestElements = document.querySelectorAll('[data-guest-only]');
    
    if (AppState.isAuthenticated) {
        authElements.forEach(el => el.style.display = '');
        guestElements.forEach(el => el.style.display = 'none');
    } else {
        authElements.forEach(el => el.style.display = 'none');
        guestElements.forEach(el => el.style.display = '');
    }
}

function setupGlobalListeners() {
    // Handle logout buttons
    document.querySelectorAll('[data-action="logout"]').forEach(btn => {
        btn.addEventListener('click', handleLogout);
    });
    
    // Handle navigation
    document.querySelectorAll('a[href]').forEach(link => {
        link.addEventListener('click', (e) => {
            const href = link.getAttribute('href');
            if (href && href.endsWith('.html')) {
                // Allow normal navigation
                return;
            }
        });
    });
}

async function handleLogout() {
    try {
        // Call Firebase Auth signOut
        if (typeof firebase !== 'undefined' && firebase.auth) {
            await firebase.auth().signOut();
        }
    } catch (e) {
        console.warn('Firebase signOut failed:', e);
    }
    
    clearAuth();
    window.location.href = 'index.html';
}

function clearAuth() {
    sessionStorage.removeItem('authToken');
    sessionStorage.removeItem('userData');
    localStorage.removeItem('authToken');
    localStorage.removeItem('userData');
    AppState.user = null;
    AppState.isAuthenticated = false;
    AppState.biometricsEnrolled = false;
    // Defensive observer disconnect to prevent memory leaks during chaos/stress testing
    if (window.__globalObserver) {
        window.__globalObserver.disconnect();
        window.__globalObserver = null;
    }
    // Disconnect mutation observer to prevent memory leaks during stress
    if (window.__globalObserver) {
        window.__globalObserver.disconnect();
        window.__globalObserver = null;
    }
}

// Page-specific initialization functions
function initLandingPage() {
    console.log('Landing page initialized');
    // Animations are handled by CSS
}

function initLoginPage() {
    console.log('Login page initialized');
    const form = document.querySelector('form');
    if (form) {
        form.addEventListener('submit', handleLogin);
    }
}

function initSignupPage() {
    console.log('Signup page initialized');
    const form = document.querySelector('form');
    if (form) {
        form.addEventListener('submit', handleSignup);
    }
}

function initHomePage() {
    console.log('Home page initialized');
    if (!AppState.isAuthenticated) {
        window.location.href = 'login.html';
        return;
    }
    loadUserProfile();
}

function initSenderPage() {
    console.log('Sender page initialized');
    if (!AppState.isAuthenticated) {
        window.location.href = 'login.html';
        return;
    }
    setupSenderPage();
}

function initReceiverPage() {
    console.log('Receiver page initialized');
    if (!AppState.isAuthenticated) {
        window.location.href = 'login.html';
        return;
    }
    setupReceiverPage();
}

function initHandRegistrationPage() {
    console.log('Hand registration page initialized');
    if (!AppState.isAuthenticated) {
        window.location.href = 'login.html';
        return;
    }
    setupHandRegistrationPage();
}


/**
 * UI Text Sanitizer - Converts underscores in user-visible text to spaces/Title Case
 */
export function sanitizeText(input) {
  if (input === null || input === undefined) return '';
  if (typeof input !== 'string') input = String(input);
  return input
    .replace(/_/g, ' ')
    .replace(/\w\S*/g, function(txt) {
      return txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase();
    })
    .trim();
}

/**
 * DOM Mutation Sanitizer - Removes underscores from visible innerText
 */
export function sanitizeDOM(rootElement) {
  if (!rootElement) rootElement = document.body;
  const walker = document.createTreeWalker(rootElement, NodeFilter.SHOW_TEXT, null, false);
  let node;
  while ((node = walker.nextNode())) {
    if (node.nodeValue && node.nodeValue.includes('_')) {
      const parentTag = node.parentNode ? node.parentNode.tagName.toLowerCase() : '';
      if (parentTag !== 'script' && parentTag !== 'style') {
        node.nodeValue = node.nodeValue.replace(/_/g, ' ');
      }
    }
  }
}

// Auto-sanitize DOM and observe mutations (defensive observer with disconnect for chaos/stress cleanup)
if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', function() {
    sanitizeDOM();
    const observer = new MutationObserver(function() { sanitizeDOM(); });
    window.__globalObserver = observer;
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  });
}

function initProfilePage() {
    console.log('Profile page initialized');
    if (!AppState.isAuthenticated) {
        window.location.href = 'login.html';
        return;
    }
    loadProfileData();
}

// Authentication handlers
async function handleLogin(e) {
    e.preventDefault();
    
    const email = document.getElementById('email')?.value;
    const password = document.getElementById('password')?.value;
    const keepSession = document.querySelector('input[type="checkbox"]')?.checked;
    
    if (!email || !password) {
        showError('Please enter email and password');
        return;
    }
    
    setLoadingState(true);
    
    try {
        // 1. Firebase Authentication (primary)
        let userCredential = null;
        if (typeof firebase !== 'undefined' && firebase.auth) {
            userCredential = await firebase.auth().signInWithEmailAndPassword(email, password);
        }

        // 2. If Firebase succeeds, get token and sync with MySQL backend
        if (userCredential && userCredential.user) {
            const idToken = await userCredential.user.getIdToken();
            sessionStorage.setItem('userToken', idToken);
            sessionStorage.setItem('userEmail', email);

            // Backend sync (graceful fallback: continue even if backend is unreachable)
            try {
                const response = await fetch('/api/auth/login', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${idToken}`
                    },
                    body: JSON.stringify({ email })
                });
                if (response.ok) {
                    const data = await response.json();
                    if (data && data.success) {
                        sessionStorage.setItem('authToken', data.token || idToken);
                        sessionStorage.setItem('userData', JSON.stringify(data.user || {}));
                        AppState.user = data.user || {};
                        AppState.isAuthenticated = true;
                        window.location.href = 'home.html';
                        return;
                    }
                }
            } catch (apiErr) {
                console.warn('Backend MySQL unreachable, continuing with Firebase Auth session only:', apiErr);
            }

            // Fallback: redirect using Firebase session even if backend is offline
            AppState.user = {
                email: email,
                uid: userCredential.user.uid,
                displayName: userCredential.user.displayName || ''
            };
            AppState.isAuthenticated = true;
            window.location.href = 'home.html';
            return;
        }

        // 3. If Firebase is not available (offline SDK load), try direct MySQL auth
        if (!userCredential) {
            const response = await fetch('/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, password })
            });
            const data = await response.json();
            if (data && data.success) {
                const storage = keepSession ? localStorage : sessionStorage;
                storage.setItem('authToken', data.token);
                storage.setItem('userData', JSON.stringify(data.user));
                AppState.user = data.user;
                AppState.isAuthenticated = true;
                AppState.biometricsEnrolled = data.user.biometricsEnrolled || false;
                window.location.href = 'home.html';
                return;
            } else {
                showError(sanitizeText(data.message || 'Invalid Email or Password'));
                return;
            }
        }
    } catch (error) {
        console.error('Login error:', error);
        showError(sanitizeText(error.message || 'Invalid Email or Password'));
    } finally {
        setLoadingState(false);
    }
}

async function handleSignup(e) {
    e.preventDefault();
    
    const username = document.querySelector('input[type="text"]')?.value;
    const email = document.querySelector('input[type="email"]')?.value;
    const password = document.querySelector('input[type="password"]')?.value;
    const confirmPassword = document.querySelectorAll('input[type="password"]')[1]?.value;
    
    if (!username || !email || !password || !confirmPassword) {
        showError('Please fill all fields');
        return;
    }
    
    if (password !== confirmPassword) {
        showError('Passwords do not match');
        return;
    }
    
    setLoadingState(true);
    
    try {
        // Firebase Auth
        let userCredential;
        if (typeof firebase !== 'undefined' && firebase.auth) {
            userCredential = await firebase.auth().createUserWithEmailAndPassword(email, password);
            await userCredential.user.updateProfile({ displayName: username });
        }
        
        // MySQL backend sync
        const response = await fetch('/api/auth/signup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, email, password })
        });
        
        const data = await response.json();
        
        if (data.success) {
            sessionStorage.setItem('authToken', data.token);
            sessionStorage.setItem('userData', JSON.stringify(data.user));
            
            AppState.user = data.user;
            AppState.isAuthenticated = true;
            AppState.biometricsEnrolled = false;
    // Disconnect mutation observer to prevent memory leaks during stress
    if (window.__globalObserver) {
        window.__globalObserver.disconnect();
        window.__globalObserver = null;
    }
            
            window.location.href = 'hand-registration.html';
        } else {
            showError(data.message || 'Signup failed');
        }
    } catch (error) {
        console.error('Signup error:', error);
        showError('Signup failed. Please try again.');
    } finally {
        setLoadingState(false);
    }
}

function setLoadingState(loading) {
    const submitBtn = document.querySelector('button[type="submit"]');
    if (submitBtn) {
        submitBtn.disabled = loading;
        submitBtn.innerHTML = loading 
            ? '<span class="material-symbols-outlined animate-spin">sync</span> Processing...' 
            : submitBtn.dataset.originalText || 'Submit';
    }
}

function showError(message) {
    // Remove existing error
    const existing = document.querySelector('.error-toast');
    if (existing) existing.remove();
    
    const toast = document.createElement('div');
    toast.className = 'error-toast fixed bottom-4 right-4 bg-error-container/20 border border-error/40 text-error px-4 py-3 rounded-xl backdrop-blur-md shadow-lg z-50 animate-slide-up';
    toast.innerHTML = `
        <div class="flex items-center gap-2">
            <span class="material-symbols-outlined">error</span>
            <span>${message}</span>
        </div>
    `;
    document.body.appendChild(toast);
    
    setTimeout(() => toast.remove(), 5000);
}

// Profile data loading
async function loadUserProfile() {
    if (!AppState.user) return;
    
    try {
        const response = await fetch('/api/user/profile', {
            headers: { 'Authorization': `Bearer ${getAuthToken()}` }
        });
        
        const data = await response.json();
        if (data.success) {
            AppState.user = { ...AppState.user, ...data.user };
            updateProfileUI(data.user);
        }
    } catch (error) {
        console.error('Failed to load profile:', error);
    }
}

async function loadProfileData() {
    await loadUserProfile();
    updateProfileUI(AppState.user);
}

function updateProfileUI(user) {
    if (!user) return;
    
    // Update username/email displays
    document.querySelectorAll('[data-user-name]').forEach(el => el.textContent = user.username || user.displayName || 'User');
    document.querySelectorAll('[data-user-email]').forEach(el => el.textContent = user.email || '');
    
    // Update biometric status
    const biometricBadge = document.querySelector('[data-biometric-status]');
    if (biometricBadge) {
        if (user.biometricsEnrolled) {
            biometricBadge.innerHTML = `
                <span class="w-2 h-2 rounded-full bg-tertiary-container animate-pulse"></span>
                <span class="font-label-sm text-label-sm uppercase font-bold text-tertiary-container tracking-wider">
                    HAND BIOMETRICS: ENROLLED
                </span>
            `;
        } else {
            biometricBadge.innerHTML = `
                <span class="w-2 h-2 rounded-full bg-secondary-container animate-pulse"></span>
                <span class="font-label-sm text-label-sm uppercase font-bold text-secondary tracking-wider">
                    HAND BIOMETRICS: NOT REGISTERED
                </span>
            `;
        }
    }
}

function getAuthToken() {
    return sessionStorage.getItem('authToken') || localStorage.getItem('authToken');
}

// Sender page setup
function setupSenderPage() {
    // File drag and drop
    const dropZone = document.querySelector('[data-drop-zone]');
    if (dropZone) {
        setupDragAndDrop(dropZone);
    }
    
    // Text area word counter
    const textArea = document.getElementById('ephemeral-text');
    if (textArea) {
        textArea.addEventListener('input', updateWordCount);
    }
    
    // Hand grab button
    const handGrabBtn = document.querySelector('[data-action="hand-grab"]');
    if (handGrabBtn) {
        handGrabBtn.addEventListener('click', initiateHandGrab);
    }
}

function setupDragAndDrop(dropZone) {
    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName => {
        dropZone.addEventListener(eventName, preventDefaults, false);
    });
    
    ['dragenter', 'dragover'].forEach(eventName => {
        dropZone.addEventListener(eventName, highlight, false);
    });
    
    ['dragleave', 'drop'].forEach(eventName => {
        dropZone.addEventListener(eventName, unhighlight, false);
    });
    
    dropZone.addEventListener('drop', handleDrop, false);
    
    function preventDefaults(e) {
        e.preventDefault();
        e.stopPropagation();
    }
    
    function highlight(e) {
        dropZone.classList.add('border-primary-container', 'bg-primary-container/10');
    }
    
    function unhighlight(e) {
        dropZone.classList.remove('border-primary-container', 'bg-primary-container/10');
    }
    
    function handleDrop(e) {
        const dt = e.dataTransfer;
        const files = dt.files;
        handleFiles(files);
    }
}

function handleFiles(files) {
    const fileList = Array.from(files);
    console.log('Files dropped:', fileList.map(f => f.name));
    // TODO: Implement file staging and chunking
    showError(`${fileList.length} file(s) staged for transfer`);
}

function updateWordCount(e) {
    const text = e.target.value;
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    const counter = document.querySelector('[data-word-count]');
    if (counter) {
        counter.textContent = `${words} / 500 words`;
        counter.classList.toggle('text-error', words > 500);
    }
}

async function initiateHandGrab() {
    // Trigger hand gesture recognition via webcam
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        // TODO: Implement MediaPipe hand tracking
        console.log('Camera access granted for hand grab');
        showError('Hand grab initiated - scanning for closed fist gesture');
    } catch (error) {
        console.error('Camera access denied:', error);
        showError('Camera access required for hand grab biometric');
    }
}

// Receiver page setup
function setupReceiverPage() {
    // Start ultrasonic listening
    startUltrasonicListening();
    
    // Start WebSocket signaling
    startSignalingListener();
}

function startUltrasonicListening() {
    console.log('Starting ultrasonic microphone listener...');
    // TODO: Implement WebAudio API ultrasonic FSK detection (18.5-20 kHz)
}

function startSignalingListener() {
    console.log('Connecting to signaling server...');
    // TODO: Implement WebSocket connection to MySQL/WebSocket signaling server
}

// Hand registration page setup
function setupHandRegistrationPage() {
    // Image upload handlers
    const dropZones = document.querySelectorAll('[data-drop-zone]');
    dropZones.forEach(zone => setupDragAndDrop(zone));
    
    // Save biometrics button
    const saveBtn = document.querySelector('[data-action="save-biometrics"]');
    if (saveBtn) {
        saveBtn.addEventListener('click', saveHandBiometrics);
    }
}

async function saveHandBiometrics() {
    // TODO: Implement MediaPipe hand landmark extraction
    // Convert landmarks to SHA-256 biometric hash
    // POST to /api/user/hand-biometrics
    console.log('Saving hand biometrics...');
    showError('Biometric enrollment - feature in development');
}

// Export for use in other modules
window.AppState = AppState;
window.App = {
    initializeApp,
    checkAuthState,
    clearAuth,
    getAuthToken,
    showError
};
/**
 * Global Navigation Delegation for all buttons and links
 */
document.addEventListener('click', function(event) {
  const btn = event.target.closest('[data-nav]');
  if (btn) {
    event.preventDefault();
    const targetPage = btn.getAttribute('data-nav');
    if (targetPage) {
      window.location.href = targetPage;
    }
    return;
  }
  
  // Brand logo redirect (navbar logo links to index/home)
  const brandLink = event.target.closest('a[href="#"]');
  if (brandLink && brandLink.closest('header')) {
    // If it's the header brand logo, redirect to index
    event.preventDefault();
    window.location.href = 'index.html';
  }
});

// Initialize protected routes
function checkProtectedRoute() {
  const protectedPages = ['home.html', 'sender.html', 'receiver.html', 'hand-registration.html', 'profile.html'];
  const currentPage = window.location.pathname.split('/').pop();
  if (protectedPages.includes(currentPage) && !AppState.isAuthenticated) {
    window.location.href = 'login.html';
  }
}
if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', checkProtectedRoute);
}
