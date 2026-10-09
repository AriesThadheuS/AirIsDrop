# 🚀 Ultrasonic Spatial Transfer Engine - Production Deployment Manual

**Date:** October 7, 2026  
**Status:** Ready for Deployment  
**Estimated Duration:** 2 hours  

---

## Pre-Deployment Checklist

Before starting deployment, verify:

```bash
# 1. Python available
python --version
# Expected: Python 3.9+

# 2. Node.js + npm available
node --version && npm --version
# Expected: Node 16+, npm 7+

# 3. Flutter web build available
flutter --version
# Expected: Flutter 3.0+

# 4. Firebase CLI available
firebase --version
# Expected: firebase-tools 11.0+

# 5. Git working directory clean
git status
# Expected: "working tree clean"

# 6. Nginx available (for production)
nginx -v
# Expected: nginx version 1.18+
```

---

## Phase 1: Python FastAPI Backend (15 minutes)

### 1.1 Install Python Dependencies

```bash
cd backend
pip install fastapi uvicorn python-multipart opencv-python numpy scipy
```

Expected output:
```
Successfully installed fastapi-0.104.1 uvicorn-0.24.0 ...
```

### 1.2 Start FastAPI Server

**Option A: Development (with reload)**
```bash
cd backend
python -m uvicorn main:app --host 0.0.0.0 --port 8001 --reload
```

Expected output:
```
INFO:     Uvicorn running on http://0.0.0.0:8001
INFO:     Application startup complete
```

**Option B: Production (with gunicorn)**
```bash
cd backend
pip install gunicorn
gunicorn -w 4 -k uvicorn.workers.UvicornWorker main:app --bind 0.0.0.0:8001
```

### 1.3 Verify Backend Health

In another terminal:
```bash
curl -s http://localhost:8001/health | jq .
```

Expected response:
```json
{
  "status": "ok",
  "service": "airisdrop-vision",
  "timestamp": "2026-10-07T12:00:00Z"
}
```

### 1.4 Verify Vision Backend

```bash
python scripts/verify_vision_backend.py
```

Expected output:
```
✓ Check 1/20: CLAHE preprocessing... PASS (3.60ms)
✓ Check 2/20: NumPy vectorized math... PASS (26.5µs)
...
✓ Check 20/20: All systems operational... PASS

RESULT: 20/20 CHECKS PASSING ✓
```

### 1.5 Test WebSocket Endpoint

```bash
curl -i -N -H "Connection: Upgrade" -H "Upgrade: websocket" \
  http://localhost:8001/ws/spatial-stream/test-client
```

Expected response:
```
HTTP/1.1 101 Switching Protocols
Upgrade: websocket
Connection: Upgrade
```

✅ **Phase 1 Complete:** FastAPI running on port 8001

---

## Phase 2: Express Server Update (10 minutes)

### 2.1 Verify New Endpoint Code

Check that `/api/verify-handshake` is in `server/server.js`:

```bash
grep -n "POST /api/verify-handshake" server/server.js
```

Expected output:
```
478:// POST /api/verify-handshake — Dual-layer handshake verification
484:app.post('/api/verify-handshake', acousticLimiter, async (req, res) => {
```

### 2.2 Install Dependencies (if not already done)

```bash
cd server
npm install
```

Expected output:
```
added X packages, audit Y vulnerabilities
```

### 2.3 Start Express Server

**Option A: Development**
```bash
cd server
npm start
```

Expected output:
```
[Express] Server running on port 5000
[Health] Health check endpoint active
[Metrics] Prometheus metrics endpoint: /metrics
```

**Option B: Production with PM2 (if available)**
```bash
pm2 start server/server.js --name "airisdrop-express"
pm2 save
pm2 startup
```

### 2.4 Verify Express Endpoint

```bash
curl -X POST http://localhost:5000/api/verify-handshake \
  -H "Content-Type: application/json" \
  -d '{
    "ultrasonicToken": "test-token",
    "biometricHash": "test-hash",
    "distance": 5.0,
    "senderId": "sender-123",
    "receiverId": "receiver-456"
  }'
```

Expected response:
```json
{
  "verified": false,
  "ultrasonicMatch": false,
  "biometricMatch": false,
  "distance": 5.0,
  "sessionId": null,
  "peerId": null,
  "timestamp": "2026-10-07T12:05:00Z"
}
```

✅ **Phase 2 Complete:** Express running on port 5000 with new endpoint

---

## Phase 3: Nginx Reverse Proxy (10 minutes)

### 3.1 Verify Nginx Configuration

Check that WebSocket proxy config is in `nginx.conf`:

```bash
grep -A 5 "spatial_stream_backend" nginx.conf
grep -A 5 "/api/verify-handshake" nginx.conf
```

Expected output:
```
upstream spatial_stream_backend {
    server 127.0.0.1:8001;
    keepalive 128;
    keepalive_timeout 3600s;
}
...
location = /api/verify-handshake {
    limit_req zone=acoustic_api burst=3 nodelay;
    proxy_pass http://airisdrop_backend;
}
```

### 3.2 Backup Current Config

```bash
sudo cp /etc/nginx/sites-enabled/airisdrop /etc/nginx/sites-enabled/airisdrop.bak
```

### 3.3 Deploy Updated Config

```bash
sudo cp nginx.conf /etc/nginx/sites-available/airisdrop
```

### 3.4 Test Nginx Syntax

```bash
sudo nginx -t
```

Expected output:
```
nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
nginx: configuration file /etc/nginx/nginx.conf test is successful
```

### 3.5 Reload Nginx

```bash
sudo systemctl reload nginx
```

Or:
```bash
sudo nginx -s reload
```

### 3.6 Verify Routing

```bash
# Test Express route
curl -s https://api.airisdrop.com/api/verify-handshake -X POST | jq .

# Test WebSocket route (should get 101 upgrade, then timeout)
curl -i -N -H "Connection: Upgrade" -H "Upgrade: websocket" \
  wss://api.airisdrop.com/ws/spatial-stream/test-client

# Test health endpoint
curl -s https://api.airisdrop.com/health | jq .
```

✅ **Phase 3 Complete:** Nginx routing configured

---

## Phase 4: Flutter Web Build & Deploy (15 minutes)

### 4.1 Verify Flutter Environment

```bash
flutter doctor
```

Expected output:
```
Doctor summary (to see all details run flutter doctor -v):
[✓] Flutter (Channel stable, X.X.X, on Windows)
[✓] Windows Version
[✓] Chrome - develop for the web
```

### 4.2 Clean Flutter Build

```bash
flutter clean
flutter pub get
```

### 4.3 Build Web Release

```bash
flutter build web --release --pwa-strategy=none
```

Expected output:
```
Building for web...
✓ Built build/web (X files, Y.ZMB)
```

### 4.4 Verify Assets

```bash
ls -la build/web/ultrasonic_engine.js
ls -la build/web/main.dart.js
```

Expected output:
```
-rw-r--r-- 1 user group 150000 Oct  7 12:00 ultrasonic_engine.js
-rw-r--r-- 1 user group 5000000 Oct  7 12:01 main.dart.js
```

### 4.5 Deploy to Firebase Hosting

```bash
firebase deploy --only hosting
```

Expected output:
```
✔ hosting: Release complete
Website URL: https://airisdrop.web.app
```

### 4.6 Verify Deployment

Open browser and navigate to:
```
https://airisdrop.web.app/sender
https://airisdrop.web.app/receiver
```

Expected: Landing page loads, no console errors

✅ **Phase 4 Complete:** Flutter web deployed

---

## Phase 5: End-to-End Testing (30 minutes)

### 5.1 Setup Test Environment

**Machine A (Sender):**
- Open: https://airisdrop.web.app/sender
- Grant: Microphone + Camera permissions
- Authenticate: Log in with Firebase

**Machine B (Receiver):**
- Open: https://airisdrop.web.app/receiver
- Grant: Microphone + Camera permissions
- Authenticate: Log in with Firebase

### 5.2 Test Scenario 1: Happy Path (0-10m)

**Sender:**
1. Click "Select File"
2. Pick a test file (50 MB)
3. Observe hand in camera
4. Close hand into fist (grab gesture)
5. Wait for ultrasonic match notification

**Receiver:**
1. Wait for incoming payload animation
2. Observe distance HUD (~4.2m)
3. Open hand into palm (ready gesture)
4. Wait for transfer complete

**Verification:**
- ✓ Payload animated in from edge
- ✓ Distance shown as 4-5m
- ✓ Handshake verified message
- ✓ File transferred successfully
- ✓ No console errors
- ✓ Both reset to idle after 4s

### 5.3 Test Scenario 2: Distance Revocation (>10m)

**Sender:**
1. Close fist (initiate transfer)
2. Receiver sees payload
3. Walk backwards slowly
4. Distance: 4m → 6m → 8m → 10m → 11m

**Expected:**
- ✓ When distance > 10m: "Transfer revoked: distance_exceeded"
- ✓ Both show red alert
- ✓ Both reset to idle

### 5.4 Server-Side Verification

Check Express logs:
```bash
pm2 logs airisdrop-express | grep "HandshakeVerify"
```

Expected output:
```
[HandshakeVerify] sender=user-123 receiver=user-456 ultrasonic=true biometric=true distance=4.2m verified=true
[HandshakeVerify] sender=user-123 receiver=user-456 ultrasonic=true biometric=true distance=11.2m verified=false
```

Check Nginx logs:
```bash
tail -f /var/log/nginx/spatial_stream.log
```

Expected output:
```
2026-10-07T12:15:30Z client=192.168.1.100 status=101 msg=WebSocket_Upgrade request_time=0.015s
2026-10-07T12:15:31Z client=192.168.1.100 msg=WebSocket_frame_received size=256B
```

✅ **Phase 5 Complete:** All test scenarios passing

---

## Phase 6: Monitoring Setup (30 minutes)

### 6.1 Enable Prometheus Metrics

Verify metrics endpoint:
```bash
curl -s http://localhost:5000/metrics | head -20
```

Expected output:
```
# HELP ultrasonic_handshakes_total Total ultrasonic handshake attempts
# TYPE ultrasonic_handshakes_total counter
ultrasonic_handshakes_total{reason="verified",status="success"} 2.0
ultrasonic_handshakes_total{reason="distance_exceeded",status="failed"} 1.0
```

### 6.2 Setup Prometheus Collection

Edit `/etc/prometheus/prometheus.yml`:
```yaml
scrape_configs:
  - job_name: 'airisdrop-express'
    static_configs:
      - targets: ['127.0.0.1:5000']
    metrics_path: '/metrics'
```

Restart Prometheus:
```bash
sudo systemctl restart prometheus
```

### 6.3 Setup Sentry Error Tracking

Verify Sentry is configured in `server/server.js`:
```bash
grep -n "Sentry" server/server.js | head -5
```

Expected output:
```
22:const Sentry = require('./sentry');
25:Sentry.init(...);
```

Check Sentry dashboard: https://sentry.io/organizations/airisdrop/

### 6.4 Configure Alerts

Set up alert rules (example in Prometheus):

**Alert 1: High Handshake Latency**
```yaml
alert: HighHandshakeLatency
expr: histogram_quantile(0.95, handshake_verify_duration_seconds) > 1
for: 5m
```

**Alert 2: WebSocket Connection Drop**
```yaml
alert: WebSocketDrop
expr: rate(spatial_stream_connections_total[5m]) < 0.5
for: 5m
```

### 6.5 Create Dashboard

Create Grafana dashboard with:
- Real-time handshake success rate
- Distance distribution heatmap
- WebSocket latency percentiles
- Error rate by endpoint

✅ **Phase 6 Complete:** Monitoring active

---

## Phase 7: Go/No-Go Decision

### Success Criteria (All Must Pass)

- [ ] FastAPI backend running, health check 200 OK
- [ ] Express `/api/verify-handshake` endpoint responding
- [ ] Nginx WebSocket proxy routing correctly
- [ ] Flutter web deployed without errors
- [ ] Scenario 1 (Happy Path): File transferred, logs show verified=true
- [ ] Scenario 2 (Distance Revoke): Revocation triggered at >10m
- [ ] Server logs show no critical errors
- [ ] Prometheus metrics collecting
- [ ] Sentry error tracking active
- [ ] Memory < 512 MB sustained
- [ ] CPU < 80% during peak transfer

### Decision

**GO TO PRODUCTION** if all criteria pass ✓

**NO-GO** if any criteria fail ✗ → Investigate and fix before retry

---

## Post-Deployment Monitoring (24 Hours)

### Hour 1: Smoke Test

- [ ] Monitor error logs for anomalies
- [ ] Check Prometheus baseline metrics
- [ ] Verify Sentry dashboard
- [ ] Check database growth rate
- [ ] Monitor API latency percentiles

### Hours 2-8: Gradual Rollout

- [ ] Roll out to 5% of users
- [ ] Monitor handshake success rate (should be >99%)
- [ ] Collect error reports
- [ ] Check customer support tickets

### Hours 9-24: Full Monitoring

- [ ] Ramp to 100% users
- [ ] Monitor transfer volume
- [ ] Check average distance distribution
- [ ] Monitor scaling metrics
- [ ] Verify auto-revocation triggers

---

## Troubleshooting

### FastAPI Issues

**"Uvicorn running on http://0.0.0.0:8001" but not responding**
```bash
# Check if port is in use
netstat -an | grep 8001

# Kill existing process
pkill -f "uvicorn"

# Restart
python -m uvicorn backend.main:app --host 0.0.0.0 --port 8001
```

**"ModuleNotFoundError: No module named 'fastapi'"**
```bash
pip install fastapi uvicorn
```

### Express Issues

**"EADDRINUSE: address already in use :::5000"**
```bash
# Find process using port 5000
lsof -i :5000

# Kill process
kill -9 <PID>

# Restart
npm start
```

**"Cannot find module './sentry'"**
```bash
cd server
npm install
npm start
```

### Nginx Issues

**"nginx: [error] invalid PID number"**
```bash
sudo nginx -s stop
sudo systemctl start nginx
```

**"Permission denied" when reloading**
```bash
sudo systemctl reload nginx
# Or
sudo nginx -s reload
```

### Flutter Issues

**"build/web/ultrasonic_engine.js not found"**
```bash
# Verify file exists
ls -la web/ultrasonic_engine.js

# If not, create it (should already exist)
# Check git status
git status web/

# Rebuild
flutter clean && flutter build web --release
```

---

## Rollback Plan

If deployment fails or critical issues arise:

### 1. Revert Nginx

```bash
sudo cp /etc/nginx/sites-enabled/airisdrop.bak /etc/nginx/sites-enabled/airisdrop
sudo systemctl reload nginx
```

### 2. Revert Express

```bash
git checkout server/server.js
npm restart
```

### 3. Downgrade Flutter

```bash
firebase hosting:rollback
```

---

## Support Contacts

- **Backend Issues:** Check `/var/log/python_backend.log`
- **Express Issues:** `pm2 logs airisdrop-express`
- **Nginx Issues:** `sudo tail -f /var/log/nginx/error.log`
- **Database Issues:** `mysql -u root encrypted_sessions`

---

## Summary

| Phase | Duration | Status | Notes |
|-------|----------|--------|-------|
| 1. FastAPI | 15 min | ⏳ Ready | Verify on :8001 |
| 2. Express | 10 min | ⏳ Ready | Verify /api/verify-handshake |
| 3. Nginx | 10 min | ⏳ Ready | Test nginx -t first |
| 4. Flutter | 15 min | ⏳ Ready | Build web --release |
| 5. E2E Test | 30 min | ⏳ Ready | 7 scenarios to run |
| 6. Monitoring | 30 min | ⏳ Ready | Prometheus + Sentry |
| **TOTAL** | **2 hours** | **READY** | **→ GO TO PRODUCTION** |

---

**Next Step:** Execute Phase 1 to start production deployment.
