import 'dart:async';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import 'core/services/camera_service_web_stub.dart'
    if (dart.library.html) 'core/services/camera_service_web.dart';
import 'services/local_vault_service.dart';
import 'services/vision_service.dart';
import 'services/ultrasonic_service.dart';
import 'ui/screens/login_screen.dart';
import 'ui/main_screen.dart';
import 'firebase_options.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();

  // 1. Custom Error Boundary to prevent Grey Screen on Web and Mobile
  ErrorWidget.builder = (FlutterErrorDetails details) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      home: Scaffold(
        backgroundColor: const Color(0xFF0D1117),
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(24.0),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                const Icon(Icons.error_outline, color: Colors.redAccent, size: 48),
                const SizedBox(height: 16),
                Text(
                  'Initialization Error: ${details.exception}',
                  style: const TextStyle(color: Colors.white, fontSize: 14),
                  textAlign: TextAlign.center,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  };

  FlutterError.onError = (FlutterErrorDetails details) {
    FlutterError.presentError(details);
    debugPrint('[Release Error] ${details.exceptionAsString()}');
  };

  PlatformDispatcher.instance.onError = (Object error, StackTrace stack) {
    debugPrint('[PlatformDispatcher Error] $error');
    return true; // Prevents process crash
  };

  // 2. Safe Firebase Initialization
  try {
    await Firebase.initializeApp(
      options: DefaultFirebaseOptions.currentPlatform,
    ).timeout(
      const Duration(seconds: 8),
      onTimeout: () {
        debugPrint('[main] Firebase init timeout — using fallback');
        return Firebase.app();
      },
    );
  } catch (e) {
    debugPrint('Firebase Init Exception: $e');
  }

  // 3. Safe Storage Vault Initialization
  try {
    await LocalVaultService().initializeVault();
  } catch (e) {
    debugPrint('Vault Init Exception: $e');
  }

  // 4. Register Platform Services
  try {
    if (kIsWeb) {
      debugPrint('[main] 🌐 Registering Web Camera Service');
      CameraServiceWeb.registerWith();
    } else {
      debugPrint('[main] 📱 Initializing Android Native Services');
      VisionService();
      UltrasonicService();
    }
  } catch (e) {
    debugPrint('Service Registration Warning: $e');
  }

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
    debugPrint('[ZONE] Uncaught async exception: $error');
  });
}

/// Root Application Widget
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
      home: const AuthWrapper(),
    );
  }
}

/// Fail-Safe Auth Stream Wrapper
class AuthWrapper extends StatelessWidget {
  const AuthWrapper({super.key});

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<User?>(
      stream: FirebaseAuth.instance.authStateChanges(),
      builder: (context, snapshot) {
        // 1. Loading State
        if (snapshot.connectionState == ConnectionState.waiting) {
          return const Scaffold(
            backgroundColor: Color(0xFF0D1117),
            body: Center(
              child: CircularProgressIndicator(color: Color(0xFF00FF87)),
            ),
          );
        }

        // 2. Error State
        if (snapshot.hasError) {
          return Scaffold(
            backgroundColor: const Color(0xFF0D1117),
            body: Center(
              child: Text(
                'Authentication Error: ${snapshot.error}',
                style: const TextStyle(color: Colors.redAccent),
              ),
            ),
          );
        }

        // 3. User Authenticated
        if (snapshot.hasData && snapshot.data != null) {
          return const AirIsDropMainScreen();
        }

        // 4. Unauthenticated -> Show Login
        return const LoginScreen();
      },
    );
  }
}