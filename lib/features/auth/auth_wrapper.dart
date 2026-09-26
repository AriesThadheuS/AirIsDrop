import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import '../../ui/main_screen.dart';
import '../../ui/screens/login_screen.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// AuthWrapper — Fail-Safe Firebase Auth Stream Listener
/// Eliminates null assertion failures and blank grey screens on Web SPA
/// ─────────────────────────────────────────────────────────────────────────────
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
