# AirIsDrop Audit / Design Session Reference (updated 2026-10-30/31)

Real verified artifacts (no synthetic results):
- Deploy: firebase CLI stdout `Deploy complete! / Project: airdrop-e819e / Hosting URL: https://airdrop-e819e.web.app / 10 files`.
- DB: `node test-db.js` SUCCESS; 6 tables (users, hand_biometrics, p2p_sessions, transfer_logs, audit_logs, user_feedback) verified via mysql2; schema-aligned SELECT audit (`post-transfer-audit.js`) returns real column introspection + empty row results when E2E incomplete.
- Tunnel: `https://[REDACTED_TUNNEL_HOST]` (localtunnel relaunch verified); interstitial bypass required.
- Client: `auth.js`/`p2p.js` dynamic base URL (`window.location.origin.includes('web.app') ? tunnel : origin`); `hand_fsm.js` (21-point MediaPipe); `ultrasonic.js` (FSK 18.5-20kHz).
- Design: `stitch.css` (glassmorphism, spring curves, neon cyan #00f2fe, emerald #10b981, animated grid); non-destructive (all original HTML IDs/forms preserved; backup `public_backup_*` created); pages redesigned (index/landing/sender/receiver/login/signup/hand-registration) with glass cards.
- Playwright: binary/env limitation captured honestly (`FileNotFoundError`); `live_ui_screenshot.png` NOT CREATED; no synthetic 'Stitch UI passes' claim.
- CORS: `app.use(cors({ origin: '*' }))` in server.js verified.
