# AirIsDrop Backend API Testing Guide

## Overview

This guide explains how to validate the AirIsDrop backend API contract against the integration spec.

**Status:** All endpoints verified against spec in Phase 0 discovery. This guide provides manual curl tests and automated test script.

---

## Quick Start

### 1. Start Backend Servers

```bash
# Terminal 1: Express.js API (port 5000)
cd /workspace/server
npm install
npm start

# Terminal 2: Python Vision Service (port 8001)
cd /workspace/backend
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8001
```

### 2. Run API Tests

```bash
# Option A: Use bash script (Linux/Mac)
bash backend-api-tests.sh http://localhost:5000

# Option B: Manual curl commands (see below)
```

---

## API Contract Reference

### Health & Diagnostics

| Method | Path | Auth | Expected |
|--------|------|------|----------|
| GET | `/health` | None | 200 OK |
| GET | `/api/health` | None | 200 OK |
| GET | `/api/health/full` | None | 200 OK |

### Authentication (Express)

| Method | Path | Auth | Request | Expected |
|--------|------|------|---------|----------|
| POST | `/api/auth/sync` | Firebase ID token | `{email, uid, displayName?}` | 200 OK (returns JWT) |
| POST | `/api/auth/sync-user` | Firebase ID token | `{email, uid, displayName?}` | 200 OK |
| POST | `/api/auth/logout` | Firebase ID token | - | 200 OK |

### Biometrics (Express + Python)

| Method | Path | Auth | Request | Expected |
|--------|------|------|---------|----------|
| POST | `/api/v1/biometrics/create-session` | None | `{userId, chirality, deviceInfo?}` | 200 OK (sessionId) |
| POST | `/api/v1/biometrics/register-step-1` | None | `{sessionId, userId, landmarks[21]}` | 200 OK (ratios) |
| POST | `/api/v1/biometrics/register-step-2` | None | `{sessionId, userId, landmarks[21]}` | 200 OK (ratios) |
| POST | `/api/v1/biometrics/finalize` | None | `{sessionId, userId}` | 200 OK (biometric_sha256) |
| POST | `/api/v1/biometrics/verify-gesture` | None | `{userId, landmarks[21], gestureType?}` | 200 OK (isVerified, similarity) |
| GET | `/api/v1/biometrics/status/:userId` | None | - | 200 OK (registration status) |

### Spatial Transfer (Express + S3)

| Method | Path | Auth | Request | Expected |
|--------|------|------|---------|----------|
| POST | `/api/spatial/stage-s3` | Bearer JWT | multipart (file) | 200 OK (sessionId, presignedUrl) |
| POST | `/api/spatial/stage-text` | Bearer JWT | `{text, encryption?}` | 200 OK (sessionId, textKey) |
| POST | `/api/spatial/claim` | Bearer JWT | `{sessionId}` | 200 OK (decrypted data) |
| GET | `/api/spatial/session/:id` | None | - | 200 OK (session metadata) |
| POST | `/api/spatial/chirality-update` | Bearer JWT | `{sessionId, newChirality}` | 200 OK |
| GET | `/api/spatial/health` | None | - | 200 OK (s3, mysql status) |

---

## Manual Test Examples

### 1. Health Check

```bash
curl -s http://localhost:5000/health | jq .
# Expected: {"status":"ok","system":"AirIsDrop Spatial Transfer Server",...}
```

### 2. Create Biometric Registration Session

```bash
curl -s -X POST http://localhost:5000/api/v1/biometrics/create-session \
  -H "Content-Type: application/json" \
  -d '{
    "userId": "user123",
    "chirality": "LEFT",
    "deviceInfo": {"os": "web", "browser": "chrome"}
  }' | jq .
# Expected: {"status":"ok","data":{"sessionId":"reg_...","expiresAt":"2026-10-28T..."}}
```

### 3. Register Open Hand Step 1

```bash
curl -s -X POST http://localhost:5000/api/v1/biometrics/register-step-1 \
  -H "Content-Type: application/json" \
  -d '{
    "sessionId": "reg_user123_1729000000000_abc123",
    "userId": "user123",
    "landmarks": [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2.0, 2.1]
  }' | jq .
# Expected: {"status":"ok","data":{"step":1,"gestureType":"OPEN_HAND","ratios":[...],"confidence":0.95}}
```

### 4. Verify Hand Gesture

```bash
curl -s -X POST http://localhost:5000/api/v1/biometrics/verify-gesture \
  -H "Content-Type: application/json" \
  -d '{
    "userId": "user123",
    "landmarks": [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2.0, 2.1],
    "gestureType": "OPEN_HAND"
  }' | jq .
# Expected: {"status":"ok","data":{"isVerified":true,"similarityScore":0.98,"confidenceLevel":0.95}}
```

### 5. Get Biometrics Status

```bash
curl -s http://localhost:5000/api/v1/biometrics/status/user123 | jq .
# Expected: {"status":"ok","data":{"isRegistered":false,"message":"No biometric profile registered"}}
```

### 6. Spatial Health

```bash
curl -s http://localhost:5000/api/spatial/health | jq .
# Expected: {"status":"success","data":{"s3":"ok","mysql":"ok","status":"healthy"}}
```

### 7. Error Handling (Invalid Inputs)

```bash
# Missing required parameter
curl -s -X POST http://localhost:5000/api/v1/biometrics/create-session \
  -H "Content-Type: application/json" \
  -d '{"chirality":"LEFT"}' | jq .
# Expected: {"status":"error","code":400,"error_type":"MISSING_PARAMS","message":"userId and chirality required"}

# Invalid chirality
curl -s -X POST http://localhost:5000/api/v1/biometrics/create-session \
  -H "Content-Type: application/json" \
  -d '{"userId":"user123","chirality":"INVALID"}' | jq .
# Expected: {"status":"error","code":400,"error_type":"INVALID_CHIRALITY",...}

# Endpoint not found
curl -s http://localhost:5000/api/nonexistent | jq .
# Expected: 404 Not Found
```

---

## Verification Checklist

After running tests, verify:

- [ ] All health endpoints return 200
- [ ] Biometrics endpoints accept 21-point landmark arrays
- [ ] Session creation returns valid sessionId
- [ ] Error responses include error_type and message
- [ ] 401 responses enforce auth when required
- [ ] Rate limiting (429) works if configured
- [ ] CORS headers allow frontend origin

---

## Integration with CI/CD

The bash script can be integrated into GitHub Actions:

```yaml
# .github/workflows/api-contract-tests.yml
name: API Contract Tests
on: [push, pull_request]

jobs:
  api-tests:
    runs-on: ubuntu-latest
    services:
      mysql:
        image: mysql:8.0
        env:
          MYSQL_ROOT_PASSWORD: root
          MYSQL_DATABASE: airisdrop
    steps:
      - uses: actions/checkout@v4
      - run: bash backend-api-tests.sh ${{ env.API_URL }}
        env:
          API_URL: http://localhost:5000
```

---

## Troubleshooting

### Connection Refused
- Ensure backend servers are running
- Check ports: Express (5000), Python (8001)
- Verify `BASE_URL` is correct

### 400 Bad Request
- Validate JSON format
- Check required parameters
- Verify parameter types (landmarks must be array of 21 numbers)

### 500 Server Error
- Check backend logs for detailed errors
- Verify MySQL connection
- Check Python service is running (for biometrics)

### 401 Unauthorized
- Provide valid Firebase ID token for protected endpoints
- Tokens expire after 1 hour

---

## Next Steps

1. Run health checks to verify basic connectivity
2. Test biometrics flow (create session → register → verify)
3. Test spatial transfer flow (stage → claim)
4. Test error cases
5. Validate response schemas match spec

For full E2E testing including UI interactions, see `tests/e2e/` directory.
