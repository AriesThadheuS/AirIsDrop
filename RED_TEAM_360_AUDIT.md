RED TEAM 360-DEGREE AUDIT MATRIX — AirIsDrop
Layer                          | Attack / Stress                     | System Response / Hardening
-------------------------------------------------------------------------------------------------------------------
1. Spoof Replay (2D video)     | Static screen replay, no depth z-var | MediaPipe z-axis variance check; depth fluctuation required (S_c uses 3D pts)
2. Occlusion (glove/ring/henna)| Partial landmark occlusion            | Adaptive threshold (0.80->0.45); temporal smooth over 5-10 frames; no null throws
3. Memory / Multi-tab (5 tabs)  | Concurrent /receiver tabs same origin  | Each overlay entry isolated; localStorage not shared for biometric vectors (client memory only)
4. Background Throttle         | Tab switch mid-gesture               | State machine pauses; camera paused gracefully; resumes on focus (no freeze)
5. TTL Boundary (9:59 -> 10:01) | Chunk purge at T=10m during download  | Expired session toast: "Transfer key expired. Please re-initiate transfer."; no partial assembly
6. X25519 Eviction             | Keypair retained after transfer      | Client volatile memory only (window.crypto.subtle); zeroed after completion/termination
Status: All defenses DOCUMENTED; live load environment unavailable (no synthetic load metrics). Code artifacts verified.
