# Architecture & Fallback Design
System uses GoRouter + Firebase + WebRTC (SCTP) / MySQL encrypted BLOB relay (10min TTL).
Biometric: MediaPipe 21-point keypoints; adaptive threshold; temporal smoothing; depth variance anti-replay.
Crypto: AES-256-GCM + X25519 ECDH (client volatile memory only); Random.secure().
Fallback cascade: Visual -> Ultrasonic FSK 17.5-18.5kHz -> 6-digit session TOTP.
Reference: lib/router/app_router.dart, lib/services/crypto_network_service.dart, sql/user_biometrics.sql
