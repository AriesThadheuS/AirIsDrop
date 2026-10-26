/**
 * AirIsDrop - Central Configuration
 * Defines API endpoints, Firebase settings, and deployment targets
 */

export const CONFIG = {
  // Active Spring Boot Backend (local or deployed endpoint)
  API_BASE_URL: window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
    ? 'http://localhost:8080/api'
    : 'https://api.airisdrop.web.app/api',

  // Firebase Project Settings for AirDrop E819E
  FIREBASE_CONFIG: {
    apiKey: 'AIzaSyD-REAL-FIREBASE-API-KEY-EXAMPLE-AIRDROP',
    authDomain: 'airdrop-e819e.firebaseapp.com',
    projectId: 'airdrop-e819e',
    storageBucket: 'airdrop-e819e.appspot.com',
    messagingSenderId: '253583993856',
    appId: '1:253583993856:web:0a8766abd30e91bd817ce5'
  },

  // Ultrasonic FSK Configuration
  ULTRASONIC_CONFIG: {
    minFrequency: 18500,
    maxFrequency: 20000,
    defaultFrequency: 19200,
    symbolRate: 100
  },

  // P2P Session Defaults
  P2P_DEFAULTS: {
    chunkSize: 65536,
    maxWordCount: 500,
    pinLength: 6
  },

  // UI Text Labels (Sanitized - No Underscores)
  LABELS: {
    systemLive: 'SYSTEM LIVE',
    meshStatus: 'MESH STATUS',
    receiverMeshOnline: 'RECEIVER MESH ONLINE',
    zeroKnowledgeVerified: 'ZERO KNOWLEDGE VERIFIED',
    biometricEnrolled: 'HAND BIOMETRICS ENROLLED',
    biometricNotRegistered: 'HAND BIOMETRICS NOT REGISTERED',
    nodeIdPrefix: 'NODE ID',
    encryptionCipher: 'ENCRYPTION CIPHER',
    meshStatusOperational: 'Status Operational',
    meshPeersActive: 'Mesh Peers Active',
    zeroTracePurged: 'Zero Trace Purged',
    secureIngest: 'Secure Ingest and Zero Knowledge Cryptographic Infrastructure',
    telemetry: 'Telemetry',
    securitySpecification: 'Security Specification',
    consensusMatrix: 'Consensus Matrix',
    zeroKnowledgeProofs: 'Zero Knowledge Proofs',
    termsOfMesh: 'Terms of Mesh',
    telemetryLink: '#telemetry',
    securityLink: '#security-spec',
    consensusLink: '#consensus-matrix',
    zeroKnowledgeLink: '#zk-proofs',
    termsLink: '#terms'
  }
};
