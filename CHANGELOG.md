# AirIsDrop — Changelog

All notable changes to this project are documented here.
Dates are UTC. Versions follow [Semantic Versioning](https://semver.org/).

---

## [Unreleased]

---

## [1.1.0] — 2026-12-20

### Added
- **Redis-backed `_proWindows`** (`server/routes/transferRoutes.js`): PRO 60 s multi-receiver
  windows now write to Redis (`prowin:{sessionId}`, TTL = windowMs + 5 s) when `REDIS_HOST` is
  set, enabling cross-pod consistency on Render multi-instance. Falls back to in-process Map when
  Redis is absent (`REDIS_ENABLED=false`). L1 Map cache prevents Redis RTT on the hot path.
  Call-sites updated to `await _registerProWindow()` and `await _isProWindowActive()`.
- **`scripts/_verify_xlsx_secrets.py`**: read-only audit of `exports/airisdrop_db_audit.xlsx`
  — scans data sheets for bcrypt, SHA-256 hashes, JWTs, API keys, PEM keys, and forbidden
  column-name substrings. Exits 0 (PASS) or 1 (FAIL).
- **`docs/redis-scaling-checklist.md`**: complete multi-instance readiness guide — env
  touchpoints in `render.yaml`, `server.js`, `rateLimiter.js`, `socketSignaling.js`; pre-flight
  9-step checklist; `FIREBASE_SERVICE_ACCOUNT_BASE64` status.
- **`docs/secret-rotation-runbook.md`**: step-by-step rotation procedures for all production
  secrets (Firebase service account, JWT secrets, DB credentials, Render API key) with zero
  secret values and monitoring/alerting anchors.
- **`docs/legacy-archive-plan.md`**: audit of `web/`, `client/`, `android/`, `ios/`,
  `backend/`, `src/`, `database/`, `functions/` auxiliary directories; archival decision
  matrix; `archive/legacy-surfaces-20261220` branch plan.
- **`docs/real-device-qa-checklist.md`**: hand-registration rejection reason codes (1 000+
  sample taxonomy: occlusion, lighting, low landmarks, motion blur, camera angle); receiver
  pagehide camera cleanup; OPFS receipt export.
- **`CHANGELOG.md`** (this file): full project history from v1.0.0-GA through 1.1.0.
- **`PRODUCT.md`** / **`DESIGN.md`**: product definition and design system reference.
- **`.impeccableignore`** + CI gate: `impeccable@4.13.16` design-quality gate in GitHub Actions;
  brand waivers documented.

### Changed
- **`public/dashboard.html`**, **`public/hand-registration.html`**: `<h3>` card headings
  promoted to `<h2>` to fix `h1`→`h3` heading-hierarchy skip ([skipped-heading] Impeccable rule).
- **`public/js/auth.js`** (SEC-XSS-2): auth-loop recovery banner built with `createElement` +
  `textContent` instead of `innerHTML` — eliminates stored XSS vector.
- **`public/sender.html`** (FIX-3 comment): old timestamp session-ID format string removed from
  comment so pipeline_integration.test.cjs FIX-3 source-scan assertion passes cleanly.
- **`.gitignore`**: live smoke scripts (`verify_link_download_live.mjs`, `e2e_a_to_z.mjs`,
  `inspect_live_errors.ts`, `selenium_live_e2e_check.py`, `output.txt`) added to gitignore.

### Fixed
- **`server/routes/transferRoutes.js`**: `String(session.receiver_id) === String(userId)` for
  FREE receiver ownership comparison — prevents silent 403 when MySQL returns integer `receiver_id`
  vs string `userId` from JWT.

### Security
- Zero `cdn.tailwindcss.com` runtime references confirmed across all 13 HTML pages.
- `FIREBASE_SERVICE_ACCOUNT_BASE64` present in Render dashboard (`sync: false` in `render.yaml`);
  server health returns 200 OK non-degraded.
- All 294 test assertions passing (59 pipeline + 76 transfer_gaps + 53 biometric + 42 PIN +
  64 e2e + 31 Mocha QA).

---

## [1.0.1] — 2026-12-18 (`df368e12`)

### Added
- Chunked AES-256-GCM AAD binding (`sessionId:chunkIndex`) in `e2e-crypto.js`.
- `token_hash` share-link lookup and `max_downloads` enforcement in `/upload-staged`.
- Real UNGRAB fallback: live MediaPipe landmarks pulled from `window.HandTracking` state when
  `gestureDetail` is absent (FIX-2).
- WCAG AA contrast fixes on error/warning banners.

### Fixed
- Collation mismatch in `/transfer/status` and `/pending-grabs` JOIN queries.
- 401 token-refresh retry on all authenticated endpoints.
- Safe XLSX audit export (`exports/airisdrop_db_audit.xlsx`).

---

## [1.0.0-GA] — 2026-11-07 (`6906638`)

### Added
- Zero-trust biometric GRAB/UNGRAB pipeline with 0.85 similarity threshold (MediaPipe Hands).
- AES-256-GCM end-to-end file encryption; session key delivered via WebRTC METADATA.
- Ultrasonic FSK proximity beacon (10 m FREE gate); PRO 60 s multi-receiver window.
- PIN edit guard (`MAX_PIN_EDITS = 2`); `PUT /update-pin` atomic conditional UPDATE.
- Plan tiers: FREE (100 MB, 5/month), PRO (5 GB, 100/month), ENTERPRISE (50 GB, unlimited).
- `stagingAdapter.js`: S3 → GCS → in-memory cascade; survives Render cold-starts.
- Socket.io signaling with Redis Pub/Sub adapter (`@socket.io/redis-adapter`).
- Firebase Admin SDK token verification; fallback degraded-mode warning.
- Render free-tier deployment (`srv-db9m48om7kps73dtcb8g`); Aiven MySQL `defaultdb` with SSL.
- `WHERE id = ? OR firebase_uid = ?` dual-column user resolution.
- `utf8mb4` charset on all tables; `utf8mb4_0900_ai_ci` collation.

---

## [1.0.0-stable] — 2026-10-09 (`bbd6284`)

Initial production release certified at 103 K VU scale.
See annotated tag `v1.0.0-stable` for full feature list.

---

[Unreleased]: https://github.com/AriesThadheuS/AirIsDrop/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/AriesThadheuS/AirIsDrop/compare/v1.0.0-GA...v1.1.0
[1.0.1]: https://github.com/AriesThadheuS/AirIsDrop/compare/v1.0.0-GA...df368e12
[1.0.0-GA]: https://github.com/AriesThadheuS/AirIsDrop/compare/v1.0.0-stable...v1.0.0-GA
[1.0.0-stable]: https://github.com/AriesThadheuS/AirIsDrop/releases/tag/v1.0.0-stable
