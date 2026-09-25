// ─────────────────────────────────────────────────────────────────────────────
// lib/firebase_options.dart
// Generated & Hardened for AirIsDrop Production
// Project: airdrop-e819e  |  Sender ID: 253583993856
// ─────────────────────────────────────────────────────────────────────────────
// ignore_for_file: type=lint
import 'package:firebase_core/firebase_core.dart' show FirebaseOptions;
import 'package:flutter/foundation.dart'
    show defaultTargetPlatform, kIsWeb, TargetPlatform;

/// Default [FirebaseOptions] for use with `Firebase.initializeApp`.
///
/// ⚠️  HOW TO FIX "api-key-not-valid" in the browser:
/// 1. Open Firebase Console → Project: airdrop-e819e
/// 2. Go to Project Settings → Your apps → Add a WEB app (</> icon)
/// 3. Copy the EXACT config snippet shown — it looks like:
///      apiKey: "AIzaSy...",
///      authDomain: "airdrop-e819e.firebaseapp.com",
///      projectId: "airdrop-e819e",
///      appId: "1:253583993856:web:UNIQUE_HASH"     ← this is what you need
/// 4. Replace [web.appId] below with that value.
/// 5. In Firebase Console → Authentication → Sign-in method → Enable Email/Password.
class DefaultFirebaseOptions {
  static FirebaseOptions get currentPlatform {
    if (kIsWeb) {
      return web;
    }
    switch (defaultTargetPlatform) {
      case TargetPlatform.android:
        return android;
      case TargetPlatform.iOS:
        return ios;
      case TargetPlatform.macOS:
        return macos;
      case TargetPlatform.windows:
        return web;
      case TargetPlatform.linux:
        return web;
      default:
        return web;
    }
  }

  // ─── WEB ────────────────────────────────────────────────────────────────────
  // ⚠️  appId MUST be the Web App ID from Firebase Console (not Android ID)
  // Replace 'YOUR_WEB_APP_HASH' with the real hash from:
  //   Firebase Console → Project Settings → Your apps → Web → App ID field
  static const FirebaseOptions web = FirebaseOptions(
    apiKey: 'AIzaSyABUCGwMoZsonQL-_wW7_x0lLJvJj93_LQ',
    appId: '1:253583993856:web:YOUR_WEB_APP_HASH',
    messagingSenderId: '253583993856',
    projectId: 'airdrop-e819e',
    authDomain: 'airdrop-e819e.firebaseapp.com',
    storageBucket: 'airdrop-e819e.firebasestorage.app',
  );

  // ─── ANDROID ────────────────────────────────────────────────────────────────
  static const FirebaseOptions android = FirebaseOptions(
    apiKey: 'AIzaSyABUCGwMoZsonQL-_wW7_x0lLJvJj93_LQ',
    appId: '1:253583993856:android:f2730fe4582bda35817ce5',
    messagingSenderId: '253583993856',
    projectId: 'airdrop-e819e',
    storageBucket: 'airdrop-e819e.firebasestorage.app',
  );

  // ─── iOS ────────────────────────────────────────────────────────────────────
  static const FirebaseOptions ios = FirebaseOptions(
    apiKey: 'AIzaSyABUCGwMoZsonQL-_wW7_x0lLJvJj93_LQ',
    appId: '1:253583993856:ios:YOUR_IOS_APP_HASH',
    messagingSenderId: '253583993856',
    projectId: 'airdrop-e819e',
    storageBucket: 'airdrop-e819e.firebasestorage.app',
    iosBundleId: 'com.company.AirIsDrop',
  );

  // ─── macOS ──────────────────────────────────────────────────────────────────
  static const FirebaseOptions macos = FirebaseOptions(
    apiKey: 'AIzaSyABUCGwMoZsonQL-_wW7_x0lLJvJj93_LQ',
    appId: '1:253583993856:ios:YOUR_IOS_APP_HASH',
    messagingSenderId: '253583993856',
    projectId: 'airdrop-e819e',
    storageBucket: 'airdrop-e819e.firebasestorage.app',
    iosBundleId: 'com.company.AirIsDrop',
  );
}
