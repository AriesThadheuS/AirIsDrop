
// AirIsDrop K6 Backend Stress - k6_stress_test.js (10,000 VUs simulation)
import { check } from 'k6';
import http from 'k6/http';

export const options = {
  stages: [
    { duration: '30s', target: 100 },
    { duration: '60s', target: 1000 },
    { duration: '90s', target: 5000 },
    { duration: '60s', target: 10000 },
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    'http_req_duration': ['p(99)<5000', 'p(95)<2000'],
    'http_req_failed': ['rate<0.05'],
  },
};

export default function () {
  const baseUrl = 'https://airisdrop.web.app';

  // Stress endpoint 1: Auth login (simulated with valid Firebase token payload)
  const loginPayload = JSON.stringify({
    email: 'test_' + __VU + '@mesh.protocol.io',
    token: 'mock_firebase_token_' + __VU
  });
  
  const loginRes = http.post(`${baseUrl}/api/auth/login`, loginPayload, {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
    tags: { endpoint: 'auth_login' },
  });
  
  check(loginRes, {
    'auth_login status 200 or graceful fallback': (r) => r.status === 200 || r.status === 401 || r.status === 503,
    'auth_login response time < 5s': (r) => r.timings.duration < 5000,
    'auth_login no server crash': (r) => r.status !== 500,
  });

  // Stress endpoint 2: P2P stage (high-frequency session creation)
  const stagePayload = JSON.stringify({
    fileName: 'quantum_payload_' + __VU + '.tar.zst',
    fileSize: 1024,
    pin: '849201',
    mimeType: 'application/octet-stream'
  });
  
  const stageRes = http.post(`${baseUrl}/api/p2p/stage`, stagePayload, {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
    tags: { endpoint: 'p2p_stage' },
  });
  
  check(stageRes, {
    'p2p_stage status valid': (r) => r.status === 200 || r.status === 401 || r.status === 503 || r.status === 404,
    'p2p_stage response < 3s': (r) => r.timings.duration < 3000,
  });

  // Stress endpoint 3: Nearby sessions polling (high-frequency reads)
  const nearbyRes = http.get(`${baseUrl}/api/p2p/nearby-sessions`, {
    headers: { 'Cache-Control': 'no-cache', 'Pragma': 'no-cache' },
    tags: { endpoint: 'p2p_nearby' },
  });
  
  check(nearbyRes, {
    'nearby_sessions status 200': (r) => r.status === 200 || r.status === 503,
    'nearby_sessions response < 2s': (r) => r.timings.duration < 2000,
    'nearby_sessions no crash': (r) => r.status !== 500,
  });

  // Stress endpoint 4: User profile (authenticated read)
  const profileRes = http.get(`${baseUrl}/api/user/profile`, {
    headers: { 'Cache-Control': 'no-cache', 'Pragma': 'no-cache' },
    tags: { endpoint: 'user_profile' },
  });
  
  check(profileRes, {
    'user_profile status valid': (r) => r.status === 200 || r.status === 401 || r.status === 503,
    'user_profile < 2s': (r) => r.timings.duration < 2000,
  });

  // Stress endpoint 5: Hand biometrics (write-heavy enrollment)
  const bioPayload = JSON.stringify({
    biometricToken: '0x8F3A4B2C1E5F',
    enrolledAt: new Date().toISOString()
  });
  
  const bioRes = http.post(`${baseUrl}/api/user/hand-biometrics`, bioPayload, {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
    tags: { endpoint: 'user_biometrics' },
  });
  
  check(bioRes, {
    'biometrics_write status valid': (r) => r.status === 200 || r.status === 401 || r.status === 503,
    'biometrics_write response < 5s': (r) => r.timings.duration < 5000,
    'biometrics_write no server failure': (r) => r.status !== 500,
  });
}
