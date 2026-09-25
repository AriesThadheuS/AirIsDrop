import 'dart:async';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import 'core/services/camera_service_web_stub.dart'
    if (dart.library.html) 'core/services/camera_service_web.dart';
import 'ui/screens/login_screen.dart';
import 'ui/main_screen.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// Firebase Web Configuration
/// Fill in your Firebase project config values below.
/// ─────────────────────────────────────────────────────────────────────────────
const FirebaseOptions _webFirebaseOptions = FirebaseOptions(
  apiKey:            String.fromEnvironment('FIREBASE_API_KEY',           defaultValue: 'YOUR_API_KEY'),
  authDomain:        String.fromEnvironment('FIREBASE_AUTH_DOMAIN',       defaultValue: 'YOUR_PROJECT.firebaseapp.com'),
  projectId:         String.fromEnvironment('FIREBASE_PROJECT_ID',        defaultValue: 'airdrop-e819e'),
  storageBucket:     String.fromEnvironment('FIREBASE_STORAGE_BUCKET',    defaultValue: 'airdrop-e819e.appspot.com'),
  messagingSenderId: String.fromEnvironment('FIREBASE_MESSAGING_SENDER',  defaultValue: 'YOUR_SENDER_ID'),
  appId:             String.fromEnvironment('FIREBASE_APP_ID',            defaultValue: 'YOUR_APP_ID'),
);

void main() async {
  WidgetsFlutterBinding.ensureInitialized();

  // Firebase initialization
  await Firebase.initializeApp(
    options: kIsWeb ? _webFirebaseOptions : null,
  );

  if (kIsWeb) {
    debugPrint('[main] Running on Web — registering camera service');
    CameraServiceWeb.registerWith();
  }

  // Global error handlers
  PlatformDispatcher.instance.onError = (Object error, StackTrace stack) {
    debugPrint('[PlatformDispatcher] ERROR: $error');
    return false;
  };

  FlutterError.onError = (FlutterErrorDetails details) {
    debugPrint('[FlutterError] ${details.exceptionAsString()}');
    FlutterError.presentError(details);
  };

  ErrorWidget.builder = (FlutterErrorDetails details) {
    return Material(
      color: const Color(0xFF0B0E14),
      child: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(16),
          child: SelectableText(
            '=== EXCEPTION ===\n${details.exceptionAsString()}\n\n=== STACK TRACE ===\n${details.stack}',
            style: GoogleFonts.firaCode(color: Colors.redAccent, fontSize: 11, height: 1.4),
          ),
        ),
      ),
    );
  };

  runZonedGuarded<Future<void>>(() async {
    await SystemChrome.setPreferredOrientations([
      DeviceOrientation.portraitUp,
      DeviceOrientation.portraitDown,
      DeviceOrientation.landscapeLeft,
      DeviceOrientation.landscapeRight,
    ]);

    SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(
      statusBarColor: Colors.transparent,
      statusBarIconBrightness: Brightness.light,
      systemNavigationBarColor: Color(0xFF0B0E14),
      systemNavigationBarIconBrightness: Brightness.light,
    ));

    runApp(const AirIsDropApp());
  }, (Object error, StackTrace stack) {
    debugPrint('[ZONE] Uncaught async error: $error\n$stack');
  });
}

/// Root widget — listens to Firebase auth state changes to gate access.
class AirIsDropApp extends StatelessWidget {
  const AirIsDropApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'AirIsDrop — Ephemeral Spatial Transfer',
      debugShowCheckedModeBanner: false,
      theme: ThemeData.dark().copyWith(
        scaffoldBackgroundColor: const Color(0xFF0B0E14),
        colorScheme: const ColorScheme.dark(
          primary: Color(0xFF00F0FF),
          secondary: Color(0xFF7000FF),
          surface: Color(0xFF121722),
          error: Color(0xFFFF4444),
        ),
        textTheme: GoogleFonts.interTextTheme(ThemeData.dark().textTheme),
      ),
      home: const _AuthGate(),
    );
  }
}

/// _AuthGate — Listens to FirebaseAuth state and routes between
/// [LoginScreen] (unauthenticated) and [AirIsDropMainScreen] (authenticated).
class _AuthGate extends StatelessWidget {
  const _AuthGate();

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<User?>(
      stream: FirebaseAuth.instance.authStateChanges(),
      builder: (context, snapshot) {
        if (snapshot.connectionState == ConnectionState.waiting) {
          return const _SplashScreen();
        }

        if (snapshot.hasData && snapshot.data != null) {
          return const AirIsDropMainScreen();
        }

        return const LoginScreen();
      },
    );
  }
}

/// Full-screen splash while Firebase checks persisted auth state
class _SplashScreen extends StatelessWidget {
  const _SplashScreen();

  @override
  Widget build(BuildContext context) {
    return const Scaffold(
      backgroundColor: Color(0xFF0B0E14),
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.back_hand_rounded, color: Color(0xFF00F0FF), size: 56),
            SizedBox(height: 20),
            SizedBox(
              width: 28,
              height: 28,
              child: CircularProgressIndicator(
                strokeWidth: 2.5,
                color: Color(0xFF00F0FF),
              ),
            ),
          ],
        ),
      ),
    );
  }
}