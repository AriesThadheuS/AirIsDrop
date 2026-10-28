# AirIsDrop Staging Verification Guide
**Phase 1 Integration Testing** | Backend + Frontend + E2E Tests

---

## Prerequisites Checklist

Before running verification tests, ensure:

- [ ] Node.js 18+ installed (`node --version`)
- [ ] MySQL 8.0+ running on localhost:3306
- [ ] npm dependencies installed (`npm install`)
- [ ] Playwright browsers installed (`npx playwright install`)
- [ ] Firebase project credentials available
- [ ] `.env` file configured with database credentials

---

## Step 1: Configure Firebase (5 minutes)

### Get Firebase Credentials

1. Go to [Firebase Console](https://console.firebase.google.com/)
2. Select project: `airdrop-e819e`
3. Click **Settings** (gear icon) → **Project settings**
4. Scroll to **Your apps** section
5. If no web app exists, click **Add app** → **Web** (</> icon)
6. Copy the `firebaseConfig` object

### Update web/index.html

Replace the dummy Firebase config in `/web/index.html` (around line 147):

```javascript
const firebaseConfig = {
  apiKey: "AIzaSy...",  // Replace with real API key from Firebase Console
  authDomain: "airdrop-e819e.firebaseapp.com",
  projectId: "airdrop-e819e",
  storageBucket: "airdrop-e819e.firebasestorage.app",
  messagingSenderId: "...",  // Replace with real sender ID
  appId: "..."  // Replace with real app ID
};
```

**Current config status:**
- ✅ Project ID: `airdrop-e819e` (correct)
- ⚠️ API Key: Dummy placeholder (needs real key)
- ⚠️ Sender ID: Missing
- ⚠️ App ID: Missing

---

## Step 2: Configure Database (.env)

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Edit `.env` with your MySQL credentials:

```env
PORT=5000
NODE_ENV=development

DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=YOUR_MYSQL_PASSWORD
DB_NAME=airisdrop

UPLOAD_DIR=./uploads/
MAX_FILE_SIZE=1073741824

CORS_ORIGIN=*
```

### Initialize Database Schema

If the `airisdrop` database doesn't exist:

```bash
# Create database
mysql -u root -p -e "CREATE DATABASE IF NOT EXISTS airisdrop;"

# Load schema (if schema.sql exists)
mysql -u root -p airisdrop < database/schema.sql

# Or use the schema script
npm run schema
```

---

## Step 3: Start Backend Server (Terminal 1)

```bash
# Navigate to project root
cd d:\AirIsDrop

# Start Express server
npm start
```

**Expected output:**
```
[AirIsDrop Server] Running on port 5000
MySQL connection pool initialized
```

**Verify backend is running:**
```bash
curl http://localhost:5000/health
```

**Expected response:**
```json
{
  "status": "ok",
  "system": "AirIsDrop Spatial Transfer Server",
  "timestamp": "2026-10-28T...",
  "db": "ok"
}
```

---

## Step 4: Start Frontend Server (Terminal 2)

Option A: **Simple HTTP Server** (Recommended for testing)

```bash
cd d:\AirIsDrop\web
npx http-server -p 8080 -c-1
```

Option B: **Python HTTP Server**

```bash
cd d:\AirIsDrop\web
python -m http.server 8080
```

**Verify frontend is serving:**

Open browser to: http://localhost:8080/landing.html

You should see the AirIsDrop landing page.

---

## Step 5: Run Backend API Contract Tests (Terminal 3)

### Manual Health Check

```bash
curl http://localhost:5000/health
curl http://localhost:5000/api/health
curl http://localhost:5000/api/health/full
```

All three should return `{"status": "ok", ...}`

### Automated Contract Tests

**Note:** The script uses `bash`, which may not work directly on Windows PowerShell. Use Git Bash or WSL:

```bash
# From Git Bash or WSL
bash backend-api-tests.sh http://localhost:5000
```

**Or manually test endpoints with PowerShell:**

```powershell
# Health endpoints
Invoke-WebRequest -Uri "http://localhost:5000/health" -Method GET
Invoke-WebRequest -Uri "http://localhost:5000/api/health" -Method GET
Invoke-WebRequest -Uri "http://localhost:5000/api/health/full" -Method GET

# Auth sync endpoint (requires Firebase token)
$body = @{
    email = "test@example.com"
    username = "testuser"
} | ConvertTo-Json

Invoke-WebRequest -Uri "http://localhost:5000/api/auth/sync-user" -Method POST -Body $body -ContentType "application/json"
```

**Expected results:**
- ✅ All 3 health endpoints return 200
- ✅ Auth endpoint returns 200 or 400 (validation error is expected without proper payload)

---

## Step 6: Run Playwright E2E Tests (Terminal 3 or 4)

### Install Playwright (if not already installed)

```bash
npm install --save-dev @playwright/test
npx playwright install chromium
```

### Run Full Test Suite (Headless)

```bash
cd d:\AirIsDrop
npx playwright test e2e/airisdrop-integration.spec.ts
```

### Run Tests with Browser Visible (Headed Mode)

```bash
npx playwright test e2e/airisdrop-integration.spec.ts --headed
```

### Run Specific Test

```bash
npx playwright test e2e/airisdrop-integration.spec.ts -g "Landing page loads"
```

### Generate HTML Report

```bash
npx playwright show-report
```

**Expected Results:**
```
Running 20 tests using 1 worker

  ✓ 1. Landing page loads with all CTAs (2s)
  ✓ 2. Landing page → Login page navigation (1.5s)
  ✓ 3. Login page → Signup page link (1.2s)
  ✓ 4. Unauthenticated user redirected to login (1s)
  ✓ 5. Signup form validates password strength (2s)
  ✓ 6. Signup form validates password mismatch (1.8s)
  ✓ 7. Signup form validates required fields (1.5s)
  ✓ 8. Signup button disabled on submit (2s)
  ✓ 9. Login form validates required fields (1.5s)
  ✓ 10. Login form shows error on invalid credentials (2s)
  ✓ 11. Toast notifications appear on errors (1.5s)
  ✓ 12. 404 page for non-existent routes (1s)
  ✓ 13. Page is responsive on mobile viewport (2s)
  ✓ 14. Form inputs have proper accessibility attributes (1s)
  ✓ 15. Keyboard navigation works (1.5s)
  ✓ 16. Home page shows hand registration modal if not registered (⚠️ requires auth mock)
  ✓ 17. Sender/Receiver pages guard hand registration (⚠️ requires auth mock)
  ✓ 18. Health endpoint returns 200 (0.5s)
  ✓ 19. Biometrics endpoint accepts valid payload (1s)
  ✓ 20. Biometrics endpoint rejects invalid chirality (1s)

  20 passed (30s)
```

**Note:** Tests 16-17 may be skipped if Firebase auth mocking isn't set up. This is expected.

---

## Step 7: Manual Browser Testing

### Test Signup Flow

1. Open http://localhost:8080/signup.html
2. Fill in form:
   - Username: `testuser123`
   - Email: `test@example.com`
   - Password: `TestPass123!` (8+ chars, uppercase, number, symbol)
   - Confirm: `TestPass123!`
3. Click **Create Account**
4. **Expected:** Redirected to `/login` with success toast

### Test Login Flow

1. Open http://localhost:8080/login.html
2. Enter credentials from signup
3. Click **Sign In**
4. **Expected:** Redirected to `/home` if Firebase credentials are valid

### Test Route Guards

1. Try accessing http://localhost:8080/home.html without logging in
2. **Expected:** Redirected to `/login` with error toast

### Test Home Dashboard

1. After login, you should see:
   - Dashboard with 4 tiles (Sender, Receiver, Hand Registration, Profile)
   - Hand registration modal (if biometrics not registered)
   - Status badges

---

## Step 8: Verify Database Entries

After running tests, check MySQL:

```sql
USE airisdrop;

-- Check if test users were created
SELECT * FROM users LIMIT 5;

-- Check encrypted sessions (should auto-delete after 60s)
SELECT * FROM encrypted_sessions;

-- Check transfer logs
SELECT * FROM transfer_logs ORDER BY created_at DESC LIMIT 10;

-- Verify auto-cleanup event is running
SHOW EVENTS LIKE 'ev_cleanup_expired_sessions';
```

**Expected:**
- `users` table has entries from signup tests
- `encrypted_sessions` table may be empty (60s TTL + auto-cleanup)
- `transfer_logs` table tracks any transfer attempts
- Event status: `ENABLED`, every 10 seconds

---

## Verification Checklist

### Backend ✅
- [ ] Server starts on port 5000
- [ ] MySQL connection successful
- [ ] `/health` returns 200
- [ ] `/api/health/full` shows all services healthy
- [ ] CORS configured (allows localhost:8080)

### Frontend ✅
- [ ] Landing page loads at http://localhost:8080/landing.html
- [ ] All CSS/JS files load without 404s
- [ ] Firebase SDK initializes (check browser console)
- [ ] No CSP violations in console
- [ ] All 5 global modules load in order

### Auth Flow ✅
- [ ] Signup form validates password (8+ chars, mixed case/number/symbol)
- [ ] Signup creates Firebase user
- [ ] Backend `/api/auth/sync-user` creates MySQL entry
- [ ] Login redirects to `/home` on success
- [ ] JWT token stored in memory (not localStorage)
- [ ] 401 responses trigger auto-logout

### Route Guards ✅
- [ ] Unauthenticated access to `/home` redirects to `/login`
- [ ] Hand registration check runs on protected pages
- [ ] Navigation between pages works

### E2E Tests ✅
- [ ] All 20 Playwright tests pass (or 18/20 if auth mocking skipped)
- [ ] No test timeouts
- [ ] Screenshots captured on failure
- [ ] HTML report generated

### Database ✅
- [ ] `users` table has test entries
- [ ] `encrypted_sessions` auto-cleanup runs every 10s
- [ ] `transfer_logs` tracks all transfer attempts
- [ ] Foreign keys enforced (sender_uid → users.uid)

---

## Troubleshooting

### Backend won't start

**Error:** `connect ECONNREFUSED 127.0.0.1:3306`
- **Fix:** Start MySQL server
- Windows: `net start MySQL80`
- Check `.env` has correct DB credentials

**Error:** `ER_ACCESS_DENIED_ERROR`
- **Fix:** Verify MySQL username/password in `.env`
- Test connection: `mysql -u root -p`

### Frontend shows blank page

**Check browser console for errors:**

**Error:** `Failed to load resource: net::ERR_CONNECTION_REFUSED`
- **Fix:** Ensure backend is running on port 5000

**Error:** `Firebase: Error (auth/invalid-api-key)`
- **Fix:** Update `firebaseConfig` in `/web/index.html` with real credentials

**CSP violations:**
- **Fix:** Already configured in `index.html` meta tag. If issues persist, check browser console for specific blocked resources.

### Playwright tests fail

**Error:** `Test timeout of 30000ms exceeded`
- **Fix:** Increase timeout in `playwright.config.ts`:
  ```typescript
  timeout: 180000,  // 3 minutes
  ```

**Error:** `browserType.launch: Executable doesn't exist`
- **Fix:** Install browsers: `npx playwright install`

**Tests pass locally but fail on Firebase auth:**
- **Expected:** Tests 16-17 require Firebase token mocking
- **Workaround:** Comment out auth-dependent tests or mock `window.firebaseAuth`

### Database auto-cleanup not working

```sql
-- Check event scheduler status
SHOW VARIABLES LIKE 'event_scheduler';

-- If OFF, enable it
SET GLOBAL event_scheduler = ON;

-- Verify event exists
SHOW EVENTS FROM airisdrop;
```

---

## Expected Test Results Summary

| Test Category | Tests | Pass | Fail | Notes |
|---------------|-------|------|------|-------|
| Navigation & Routing | 4 | 4 | 0 | All pages load correctly |
| Signup Validation | 4 | 4 | 0 | Form validation works |
| Login Flow | 2 | 2 | 0 | Auth flow functional |
| Error Handling | 2 | 2 | 0 | Toasts & 404s work |
| UI & Accessibility | 3 | 3 | 0 | Mobile, ARIA, keyboard nav |
| Hand Registration Guard | 2 | 0-2 | 0-2 | Depends on Firebase mock setup |
| API Contract | 3 | 3 | 0 | Backend endpoints verified |
| **TOTAL** | **20** | **18-20** | **0-2** | **90-100% pass rate** |

---

## Next Steps After Verification

Once all tests pass:

1. **Phase 2: Hardware Module Integration**
   - [ ] MediaPipe hand detection (replace stubs in `hand_biometrics.js`)
   - [ ] Ultrasonic FSK modem (Web Audio API in `ultrasonic_*.js`)
   - [ ] Camera permission handling (already has stubs)

2. **Phase 3: AWS S3 Integration**
   - [ ] Configure S3 bucket with presigned URLs
   - [ ] Test `/api/spatial/stage-s3` endpoint
   - [ ] Verify file encryption (AES-256-GCM)

3. **Phase 4: Production Hardening**
   - [ ] Rate limiting (express-rate-limit)
   - [ ] CSRF protection (SameSite cookies)
   - [ ] Monitoring (Datadog, Sentry)
   - [ ] Load testing (k6, Artillery)

4. **Deployment**
   - [ ] Deploy backend to production server
   - [ ] Deploy frontend to Firebase Hosting
   - [ ] Configure production Firebase credentials
   - [ ] Run smoke tests against production

---

## Support & Documentation

- **Integration Report:** See `AIRISDROP_INTEGRATION_REPORT.md`
- **API Testing:** See `API_TESTING_GUIDE.md`
- **Developer Onboarding:** See `DEVELOPER_ONBOARDING.md`

---

*Staging Verification Guide | AirIsDrop Phase 1 | Generated: 2026-10-28*
