# End-to-End Testing Guide

Complete testing scenarios for the ultrasonic spatial transfer engine across 2 browsers (sender + receiver).

---

## Pre-Test Setup

### Environment Requirements

- **2 browsers** (Chrome/Firefox/Safari, same WiFi network recommended)
- **Microphone + camera** active on both machines
- **Location:** ~2-10m distance between sender and receiver
- **Firebase:** Authenticated users on both sides
- **Backend:** Python FastAPI, Express, and Nginx all running

### Pre-Flight Checks

```bash
# 1. Verify Python FastAPI running
curl -s http://localhost:8001/health | jq .

# 2. Verify Express server running
curl -s http://localhost:5000/health | jq .

# 3. Verify Nginx proxy running
curl -s -I https://api.airisdrop.com/health

# 4. Verify WebSocket endpoint responds
curl -i -N -H "Connection: Upgrade" -H "Upgrade: websocket" \
  wss://api.airisdrop.com/ws/spatial-stream/test-client
# Expected: 101 Switching Protocols

# 5. Verify Flask integration
python scripts/verify_vision_backend.py
# Expected: 20/20 checks passing
```

---

## Test Scenario 1: Happy Path (0-10m, Sender → Receiver)

### Objective
Successful file transfer with valid handshake verification, distance within range, and biometric match.

### Setup

**Sender Browser:**
1. Navigate to https://airisdrop.web.app/sender
2. Click "Grant Microphone Permission" → Allow
3. Click "Grant Camera Permission" → Allow
4. Wait for camera preview to appear
5. Select a test file (< 100 MB): e.g., `test-50mb.bin`

**Receiver Browser:**
1. Navigate to https://airisdrop.web.app/receiver
2. Click "Grant Microphone Permission" → Allow
3. Click "Grant Camera Permission" → Allow
4. Wait for camera preview to appear
5. Observe: "Scanning for peers..." UI

### Execution

**Sender:**
1. Make sure you can see your hand in the camera
2. **Close hand into fist** (grab gesture)
   - Expected: UI shows "Hand state: closedFist"
   - Expected: Ultrasonic broadcast begins (inaudible 18-21kHz)
3. Hold for 3-5 seconds

**Receiver:**
1. Wait for incoming payload animation (should slide in from edge)
   - Expected: UI shows "Incoming from: [Sender Name]"
   - Expected: Distance HUD shows: ~4.2m ✓
   - Expected: Proximity indicator shows green (in range)
2. **Open hand into palm** (ready-to-drop gesture)
   - Expected: UI transitions to "Ready to drop"
   - Expected: Transfer progress bar appears

**Both (Background):**
1. Handshake verification fires:
   - Sender computes biometric hash from hand landmarks
   - POST /api/verify-handshake → Express server
   - Express validates: ultrasonicMatch=true, biometricMatch=true, distance≤10m
   - Returns: verified=true, sessionId, peerId
2. Transfer begins:
   - File encrypted (AES-256-GCM)
   - Chunks streamed over Express HTTP + WebSocket
   - Receiver decrypts and stores in IndexedDB

### Expected Results

**Sender Console Logs:**
```
[HandshakeVerify] sender=user-123 receiver=user-456 ultrasonic=true biometric=true distance=4.2m verified=true
[Transfer] Phase: STREAMING
[Transfer] Progress: 25%
[Transfer] Progress: 50%
[Transfer] Progress: 75%
[Transfer] Progress: 100%
[Transfer] Phase: COMPLETE
```

**Receiver Console Logs:**
```
[UltrasonicMatch] Peer detected: distance=4.2m sender=user-123
[HandshakeVerify] ...verified=true
[Transfer] Phase: STREAMING
[Transfer] Progress: 25%
[Transfer] Progress: 50%
[Transfer] Progress: 75%
[Transfer] Progress: 100%
[Transfer] Phase: COMPLETE
File saved: test-50mb.bin (52,428,800 bytes)
```

**UI:**
- Sender: "Transfer complete ✓" success message
- Receiver: "File received ✓" success message, file appears in download list
- Both: Animation shows checkmark, 4-second delay before reset

**Pass Criteria:**
- ✓ Incoming payload animated in
- ✓ Both show distance within 0-10m
- ✓ Handshake verified message shown
- ✓ File transfer completed
- ✓ File size matches original
- ✓ No console errors
- ✓ Both reset to idle after 4s

---

## Test Scenario 2: Distance Revocation (>10m)

### Objective
Verify that transfers are revoked when distance exceeds 10m.

### Setup
Same as Scenario 1, but after ultrasonic match is detected...

### Execution

**Sender:**
1. Close hand into fist → Transfer initiated
2. Receiver sees incoming payload animation

**Receiver:**
1. See payload incoming, distance shows ~4.2m
2. Do NOT open hand yet

**Sender:**
1. Walk backwards slowly
2. Observe distance changing in HUD: 4.2m → 6m → 8m → 10m → 11m

**Both:**
1. When distance exceeds 10m:
   - RTT calculation fails (>58ms)
   - Ultrasonic engine fires: `ultrasonicGrabRevoked`
   - Both receive: onRevoked(reason='distance_exceeded')

### Expected Results

**Sender Console:**
```
[UltrasonicRadar] Distance: 4.2m
[UltrasonicRadar] Distance: 6.0m
[UltrasonicRadar] Distance: 8.0m
[UltrasonicRadar] Distance: 10.1m ✗ EXCEEDED
[Transfer] REVOKED: distance_exceeded
```

**Receiver Console:**
```
[UltrasonicRadar] Monitoring peer at distance: 4.2m
[UltrasonicRadar] Distance: 10.1m ✗ EXCEEDED
[Transfer] REVOKED: distance_exceeded
```

**UI:**
- Sender: Red alert: "Transfer revoked: Peer out of range (11.2m)"
- Receiver: Red alert: "Transfer revoked: Peer out of range (11.2m)"
- Both: Reset to idle state after alert dismissal
- Payload animation disappears

**Pass Criteria:**
- ✓ Distance HUD updates in real-time
- ✓ Revocation fired when distance > 10m
- ✓ Both receive alert simultaneously
- ✓ Transfer does not proceed
- ✓ Both reset to idle
- ✓ No console errors

---

## Test Scenario 3: Biometric Mismatch

### Objective
Verify that handshake fails when biometric hashes don't match.

### Setup

**Sender Browser:**
1. User A with hand visible in camera
2. Select file and close fist

**Receiver Browser:**
1. User B (different person) with hand visible in camera
2. Both in same room (~2-10m apart)

### Execution

**Sender:**
1. User A closes hand into fist
2. Ultrasonic broadcast begins

**Receiver:**
1. User B sees incoming payload animation
2. Distance shows ~2m (same room, valid)

**Sender:**
1. When handshake verification fires:
   - Sender's biometric hash computed from User A's hand
   - Query DB: Look up sender's biometric hash
   - Compare: Receiver's incoming hash vs. DB hash
   - Result: MISMATCH (different people)

### Expected Results

**Server Console (Express):**
```
[HandshakeVerify] sender=user-123 receiver=user-456 ultrasonic=true biometric=false distance=2.0m verified=false
```

**Sender Console:**
```
[HandshakeVerify] Biometric signature mismatch!
[Transfer] FAILED: handshake verification
```

**Receiver Console:**
```
[HandshakeVerify] Biometric signature mismatch!
[Transfer] FAILED: handshake verification
```

**UI:**
- Both: Red alert: "Handshake failed: Biometric signature mismatch"
- Sender: "Try again with same hand position"
- Receiver: Payload animation disappears
- Both reset to idle

**Pass Criteria:**
- ✓ Handshake fails (verified=false)
- ✓ biometricMatch=false in response
- ✓ ultrasonicMatch=true (proximity OK)
- ✓ distance≤10m (distance OK)
- ✓ Both show alert
- ✓ Transfer does not proceed
- ✓ No console errors

---

## Test Scenario 4: Timeout Revocation (8s Silent)

### Objective
Verify that transfers are revoked if peer stops sending ultrasonic ACKs for >8 seconds.

### Setup
Same as Scenario 1, but simulate peer silence...

### Execution

**Sender:**
1. Close hand into fist → Transfer initiated
2. Receiver sees incoming payload

**Receiver:**
1. See payload incoming
2. Do NOT open hand

**Sender:**
1. After 8 seconds without moving hand:
   - No fresh ultrasonic ACKs from receiver
   - Timeout timer fires: `ultrasonicGrabRevoked`
   - reason='peer_silent_timeout'

### Expected Results

**Sender Console (after 8s):**
```
[UltrasonicRadar] Waiting for peer ACK...
[UltrasonicRadar] Timeout: No peer ACK for 8s
[Transfer] REVOKED: peer_silent_timeout
```

**Receiver Console:**
```
[UltrasonicRadar] Sender timeout detected
[Transfer] REVOKED: peer_silent_timeout
```

**UI:**
- Both: Yellow alert: "Transfer revoked: Peer connection lost"
- Both reset to idle
- Payload animation disappears

**Pass Criteria:**
- ✓ Revocation fired after 8s silence
- ✓ Both receive alert
- ✓ Logs show reason='peer_silent_timeout'
- ✓ Transfer does not proceed
- ✓ Both reset to idle

---

## Test Scenario 5: Concurrent Transfers (10 Pairs)

### Objective
Verify system stability under load with multiple simultaneous sender/receiver pairs.

### Setup

**Single Machine with Chrome DevTools:**
1. Open 20 tabs (10 sender_screen, 10 receiver_screen URLs)
2. Arrange in 2 side-by-side windows
3. Assign: Tab 1-10 = Senders, Tab 11-20 = Receivers

### Execution (Automated with Script)

```javascript
// Run in browser console on one sender tab
async function testConcurrentTransfers() {
  const transfers = [];
  for (let i = 0; i < 10; i++) {
    transfers.push(_initiateTransfer(`test-file-${i}.bin`));
  }
  const results = await Promise.allSettled(transfers);
  console.log(`Completed: ${results.filter(r => r.status === 'fulfilled').length}/10`);
  return results;
}
testConcurrentTransfers();
```

### Expected Results

**Metrics (Monitor DevTools Performance):**
- CPU usage: < 80% sustained
- Memory: < 512 MB per process
- Network: No packet loss (< 0.1%)
- Request latency: < 500ms p95

**Logs (Check /var/log/nginx/spatial_stream.log):**
```
time=2026-10-07T12:34:56Z remote_addr=192.168.1.100 status=101 msg=WebSocket_Upgrade request_time=0.015s
time=2026-10-07T12:34:56Z remote_addr=192.168.1.100 status=101 msg=WebSocket_Upgrade request_time=0.018s
...
[10 concurrent WS connections active]
```

**Pass Criteria:**
- ✓ All 10 transfers complete without error
- ✓ No connection refused or timeout errors
- ✓ CPU < 80%, Memory < 512MB
- ✓ Network latency stable
- ✓ No 429 rate limit errors (unless testing rate limiting)

---

## Test Scenario 6: Network Latency (RTT Accuracy)

### Objective
Verify acoustic time-of-flight accuracy under realistic network conditions.

### Setup

**Setup:**
1. Sender and receiver in same room
2. Measure physical distance with tape measure
3. Run transfer and observe computed distance

### Execution

**Physical Distances:**
1. 0.5m: Sender and receiver face-to-face
2. 2m: Normal conversation distance
3. 5m: Across a conference room
4. 10m: At max range
5. 15m: Beyond valid range (should revoke)

**For each distance:**
1. Sender closes fist
2. Receiver sees incoming payload
3. Observe distance HUD reading
4. Receiver opens hand to complete transfer
5. Note: Computed distance vs. measured distance

### Expected Results

**Distance Accuracy:**
| Measured | Computed | Error |
|----------|----------|-------|
| 0.5m | 0.48m | -0.02m (±4%) |
| 2.0m | 1.98m | -0.02m (±1%) |
| 5.0m | 5.14m | +0.14m (±3%) |
| 10.0m | 10.18m | +0.18m (±2%) |
| 15.0m | N/A | Revoked ✓ |

**Pass Criteria:**
- ✓ All distances within ±0.5m accuracy
- ✓ Revocation triggered at >10m
- ✓ No false positives (revoke when valid)
- ✓ No false negatives (allow when >10m)

---

## Test Scenario 7: Biometric Consistency

### Objective
Verify that biometric hash is consistent for same person/hand across multiple transfers.

### Setup

**Same Sender, Same Hand Position:**
1. User performs 5 consecutive grab+release cycles
2. Observe biometric hash consistency

### Execution

**Transfer 1:**
1. User closes fist (biometric hash computed)
2. Note hash value in logs

**Transfer 2-5:**
1. User opens hand
2. User closes fist again (new hash computed)
3. Note hash value in logs

### Expected Results

**Biometric Hashes (5 transfers, same person/hand):**
```
Transfer 1: sha256_hash_abc1234...
Transfer 2: sha256_hash_abc1235...  (99.8% match)
Transfer 3: sha256_hash_abc1234...
Transfer 4: sha256_hash_abc1234...
Transfer 5: sha256_hash_abc1235...
```

**Pass Criteria:**
- ✓ Hash similarity > 99% across transfers
- ✓ Different people hash similarity < 70%
- ✓ All 5 transfers complete successfully
- ✓ Handshake verified every time

---

## Performance Benchmarks During Testing

### Metrics to Monitor

**Browser DevTools (Performance Tab):**
```
Frame rate: 60 FPS (sustained)
Main thread blocking: < 100ms
Layout shifts: 0 (CLS)
Time to interactive: < 3s
```

**Server Metrics (Prometheus):**
```
/api/verify-handshake latency:
  p50: 12ms
  p95: 45ms
  p99: 120ms

WebSocket connections:
  Active: 2 (during test)
  Total: 2 (this session)
  
MySQL query time (biometric fetch):
  p95: 8ms
```

**Network (DevTools Network Tab):**
```
Requests: 150-200 (for 2-browser test)
Average latency: 15-25ms
Bandwidth: 2-4 Mbps sustained
Errors: 0
```

---

## Troubleshooting During Testing

### Issue: "UltrasonicRadar not defined"

**Cause:** web/ultrasonic_engine.js not loaded

**Fix:**
1. Check browser console: Any script load errors?
2. Verify file exists: `build/web/ultrasonic_engine.js`
3. Check CORS headers: Should be open for same-origin
4. Clear browser cache: Ctrl+Shift+Delete → Empty cache → Retry

### Issue: "Handshake failed: connection refused"

**Cause:** Express server not running or nginx not routing

**Fix:**
1. Check Express running: `pm2 list | grep express`
2. Check port 5000: `netstat -an | grep 5000`
3. Check nginx: `sudo nginx -t` (should pass)
4. Check route: `curl https://api.airisdrop.com/health` (should 200)

### Issue: "WebSocket connection refused"

**Cause:** Python FastAPI or nginx not routing WebSocket

**Fix:**
1. Check Python running: `ps aux | grep uvicorn`
2. Check port 8001: `netstat -an | grep 8001`
3. Test WebSocket directly:
   ```bash
   curl -i -N -H "Connection: Upgrade" -H "Upgrade: websocket" \
     http://localhost:8001/ws/spatial-stream/test
   ```
4. Check nginx config: `grep -A 10 'location ~ ^/ws' /etc/nginx/sites-enabled/airisdrop`

### Issue: "Handshake verified but transfer doesn't start"

**Cause:** Payload encryption or database write failure

**Fix:**
1. Check server logs: `pm2 logs` → grep "Transfer"
2. Check MySQL: `SELECT * FROM encrypted_sessions WHERE status = 'HANDSHAKE_VERIFIED' LIMIT 1;`
3. Check file permissions: `ls -la server/uploads/`
4. Check IndexedDB: DevTools → Application → IndexedDB → airisdrop

### Issue: "Distance keeps exceeding 10m incorrectly"

**Cause:** Acoustic interference or mic sensitivity issue

**Fix:**
1. Move away from speakers/noise sources
2. Check microphone level: DevTools → Microphone permissions
3. Reduce distance to 2m and try again
4. Check browser console for RTT debug values:
   ```javascript
   console.log('RTT:', window.UltrasonicRadar.lastRTT, 'ms');
   console.log('Distance:', window.UltrasonicRadar.lastDistance, 'm');
   ```

---

## Test Report Template

```
# Ultrasonic Spatial Transfer E2E Test Report

Date: 2026-10-07
Tester: [Name]
Environment: [Chrome/Firefox/Safari] [OS]
Network: [WiFi/Ethernet] [Latency/Bandwidth]

## Results Summary

| Scenario | Status | Notes |
|----------|--------|-------|
| Happy Path (0-10m) | ✓ PASS | 42 seconds total, file 50 MB received |
| Distance Revocation (>10m) | ✓ PASS | Revoked at 10.2m as expected |
| Biometric Mismatch | ✓ PASS | Handshake failed, error shown |
| Timeout Revocation (8s) | ✓ PASS | Revoked after 8.1s silence |
| Concurrent (10 pairs) | ✓ PASS | All completed, CPU 72%, Memory 420 MB |
| Accuracy (0.5-10m) | ✓ PASS | ±0.3m accuracy across range |
| Consistency (5x same user) | ✓ PASS | 99.2% biometric match |

## Performance

- Average transfer speed: 48 Mbps
- Handshake latency: 2.1 seconds
- Discovery time: 1.2 seconds
- Memory peak: 420 MB

## Issues

(None)

## Recommendation

✓ APPROVED FOR PRODUCTION DEPLOYMENT
```

---

## Success Criteria Summary

All tests should result in:
- ✓ No console errors
- ✓ Correct handshake verification
- ✓ Correct distance calculation
- ✓ Correct revocation triggers
- ✓ File transferred without corruption
- ✓ Both UIs update consistently
- ✓ Performance within benchmarks

**READY FOR PRODUCTION** when all 7 scenarios pass.
