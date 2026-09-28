// ─────────────────────────────────────────────────────────────────────────────
// lib/firebase_options.dart
// Hardened for AirIsDrop — Firebase Project: airdrop-e819e
// Hosting Site: airisdrop.web.app (Firebase Hosting → airisdrop site)
// Auth Domain: airdrop-e819e.firebaseapp.com (Firebase Auth requires project domain)
// ─────────────────────────────────────────────────────────────────────────────
// ignore_for_file: type=lint
import 'package:firebase_core/firebase_core.dart' show FirebaseOptions;
import 'package:flutter/foundation.dart'
    show defaultTargetPlatform, kIsWeb, TargetPlatform;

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
  // Source: Firebase Console → airdrop-e819e → Project Settings → Web App
  // AppId:  1:253583993856:web:0a8766abd30e91bd817ce5 (from firebase.json)
  static const FirebaseOptions web = FirebaseOptions(
    apiKey: 'AIzaSyABUCGwMoZsonQL-_wW7_x0lLJvJj93_LQ',
    appId: '1:253583993856:web:0a8766abd30e91bd817ce5',
    messagingSenderId: '253583993856',
    projectId: 'airdrop-e819e',
    authDomain: 'airdrop-e819e.firebaseapp.com',
    storageBucket: 'airdrop-e819e.firebasestorage.app',
    measurementId: 'G-0R8YJR2ZKV',
  );

  // ─── ANDROID ────────────────────────────────────────────────────────────────
  // Source: android/app/google-services.json (airdrop-e819e project)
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
