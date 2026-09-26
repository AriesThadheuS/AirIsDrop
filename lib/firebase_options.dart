// ─────────────────────────────────────────────────────────────────────────────
// lib/firebase_options.dart
// Hardened for AirIsDrop Production Target: airisdrop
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
  static const FirebaseOptions web = FirebaseOptions(
    apiKey: 'AIzaSyABUCGwMoZsonQL-_wW7_x0lLJvJj93_LQ',
    appId: '1:253583993856:web:0a8766abd30e91bd817ce5',
    messagingSenderId: '253583993856',
    projectId: 'airisdrop',
    authDomain: 'airisdrop.web.app',
    storageBucket: 'airisdrop.appspot.com',
    measurementId: 'G-0R8YJR2ZKV',
  );

  // ─── ANDROID ────────────────────────────────────────────────────────────────
  static const FirebaseOptions android = FirebaseOptions(
    apiKey: 'AIzaSyABUCGwMoZsonQL-_wW7_x0lLJvJj93_LQ',
    appId: '1:253583993856:android:f2730fe4582bda35817ce5',
    messagingSenderId: '253583993856',
    projectId: 'airisdrop',
    storageBucket: 'airisdrop.appspot.com',
  );

  // ─── iOS ────────────────────────────────────────────────────────────────────
  static const FirebaseOptions ios = FirebaseOptions(
    apiKey: 'AIzaSyABUCGwMoZsonQL-_wW7_x0lLJvJj93_LQ',
    appId: '1:253583993856:ios:YOUR_IOS_APP_HASH',
    messagingSenderId: '253583993856',
    projectId: 'airisdrop',
    storageBucket: 'airisdrop.appspot.com',
    iosBundleId: 'com.company.AirIsDrop',
  );

  // ─── macOS ──────────────────────────────────────────────────────────────────
  static const FirebaseOptions macos = FirebaseOptions(
    apiKey: 'AIzaSyABUCGwMoZsonQL-_wW7_x0lLJvJj93_LQ',
    appId: '1:253583993856:ios:YOUR_IOS_APP_HASH',
    messagingSenderId: '253583993856',
    projectId: 'airisdrop',
    storageBucket: 'airisdrop.appspot.com',
    iosBundleId: 'com.company.AirIsDrop',
  );
}
