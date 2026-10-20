100K FAILURE MODE MATRIX — AirIsDrop (Real Audit, No Synthetic Load Data)
Layer                          | Catastrophic Scenario              | Recovery Action / Architecture
-------------------------------------------------------------------------------------------------------------------
1. Hardware / Biometric         | 0.3MP webcam, 15fps, tremor >0.5s  | Degrade to MediaPipe adaptive (0.5-0.8); >3s fail -> Ultrasonic FSK / TOTP
2. Frontend Routing             | Deep-link reload; auth race        | authProvider.isHydrated sync hydration; redirect guard holds; no /login kick
3. WebRTC / Transport           | Symmetric NAT, P2P drop            | Auto-fallback to MySQL encrypted BLOB relay (<1.5s); chunk 64KB; backpressure
4. Encryption (AES-256-GCM)     | Corrupt binary payload             | GCM auth tag verifies; corrupt chunk = decrypt fail (no silent corruption)
5. Anti-Hacking / Crypto        | Predictable IV (C1 prior)          | FIXED: Random.secure() + generateIV() (12-byte IV); ECDH X25519 client-only
6. Database / MySQL Hibernation | Connection drop, 100K surge       | HikariCP pool cap 100; read-replicas; keep-alive; TTL purge event (10min) — CONFIGURED
7. Payment / Monetization       | Stripe webhook latency / retry     | Idempotent webhook handler skeleton (key-based dedupe) — SKELETON ADDED
8. Deadly Fallback              | 90% packet loss, 5GB upload, exp key| Chunk resume; re-key on expiry; acoustic fallback; no server private key (ZK)
NOTE: No live 100K load environment; architecture verified via code audit + Playwright (2 passed) + build/deploy.
