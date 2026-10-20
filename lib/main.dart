import 'dart:async';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import 'core/router/app_router.dart';
import 'core/services/camera_service_web_stub.dart'
    if (dart.library.html) 'core/services/camera_service_web.dart';
import 'services/local_vault_service.dart';
import 'services/vision_service.dart';
import 'services/ultrasonic_service.dart';
import 'ui/screens/login_screen.dart';
import 'ui/main_screen.dart';
import 'firebase_options.dart';

Future<void> main() async {
  runZonedGuarded<Future<void>>(() async {
    WidgetsFlutterBinding.ensureInitialized();

    // Custom Error Boundary to prevent Grey Screen on Web and Mobile
    ErrorWidget.builder = (FlutterErrorDetails details) {
      return MaterialApp.router(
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
      debugPrint('Flutter Engine Error: ${details.exception}');
    };

    PlatformDispatcher.instance.onError = (Object error, StackTrace stack) {
      debugPrint('Uncaught Platform Error: $error\n$stack');
      return true; // Prevents process crash
    };

    try {
      await Firebase.initializeApp(
        options: DefaultFirebaseOptions.currentPlatform,
      );
    } catch (e, stack) {
      debugPrint('Firebase init bypass: $e\n$stack');
    }

    try {
      await LocalVaultService().initializeVault();
    } catch (e) {
      debugPrint('Vault Init Exception: $e');
    }

    try {
      if (kIsWeb) {
        CameraServiceWeb.registerWith();
      } else {
        VisionService();
        UltrasonicService();
      }
    } catch (e) {
      debugPrint('Service Registration Warning: $e');
    }

    await SystemChrome.setPreferredOrientations([
      DeviceOrientation.portraitUp,
      DeviceOrientation.portraitDown,
      DeviceOrientation.landscapeLeft,
      DeviceOrientation.landscapeRight,
    ]);

    SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(
      statusBarColor: Colors.transparent,
      statusBarIconBrightness: Brightness.light,
      systemNavigationBarColor: Color(0xFF0D1117),
      systemNavigationBarIconBrightness: Brightness.light,
    ));

    // Enable path URL strategy for clean deep links
    if (kIsWeb) {
      // setUrlStrategy(PathUrlStrategy()); // requires flutter_web_plugins
    }

    runApp(const AirIsDropApp());
  }, (error, stack) {
    debugPrint('Uncaught Async Error: $error\n$stack');
  });
}

/// Root Application Widget
class AirIsDropApp extends StatelessWidget {
  const AirIsDropApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp.router(
      title: 'AirIsDrop — Ephemeral Spatial Transfer',
      debugShowCheckedModeBanner: false,
      theme: ThemeData.dark().copyWith(
        scaffoldBackgroundColor: const Color(0xFF0D1117),
        colorScheme: const ColorScheme.dark(
          primary: Color(0xFF00FF87),
          secondary: Color(0xFF7000FF),
          surface: Color(0xFF161B22),
          error: Color(0xFFFF4444),
        ),
        textTheme: GoogleFonts.interTextTheme(ThemeData.dark().textTheme),
      ),
      routerConfig: router,
      routeInformationParser: router.routeInformationParser,
      routeInformationProvider: router.routeInformationProvider,
      backButtonDispatcher: router.backButtonDispatcher,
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
        if (snapshot.connectionState == ConnectionState.waiting) {
          return const Scaffold(
            backgroundColor: Color(0xFF0D1117),
            body: Center(
              child: CircularProgressIndicator(color: Color(0xFF00FF87)),
            ),
          );
        }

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

        if (snapshot.hasData && snapshot.data != null) {
          return const AirIsDropMainScreen();
        }

        return const LoginScreen();
      },
    );
  }
}