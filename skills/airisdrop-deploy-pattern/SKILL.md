# AirIsDrop Deploy Pattern (Pathway A / B)

Real-output-only verification for AirIsDrop deploy (Firebase + Express + MySQL).

Phases (approval-gate):
- Gate 2 DB: `node scripts/migrate.js` → 6 tables in `airisdrop_db`.
- Gate 1 Endpoint: `curl http://localhost:3000/api/health` → 200; signup/login live.
- Gate 3 PM2: `pm2 start server.js --name airisdrop-backend`; `pm2 save`. Report blocker on `pm2 startup` (Windows no init).
- Firebase (`.firebaserc`, `firebase login`, `firebase deploy --only hosting`): block if interactive auth missing.
- Tunnel (Pathway B): `npx localtunnel --port 3000`; save real URL to `/tmp/pathway_b_tunnel_url.txt`.
- E2E hardware: MediaPipe / WebAudio FSK / WebRTC SDP — claim only with real 2-device verification.

Pitfalls: CORS must include `https://airisdrop.web.app`; `.env` must match DB_NAME=airisdrop_db; never fabricate deploy/test results.
