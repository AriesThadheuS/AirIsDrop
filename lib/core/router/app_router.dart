import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../../ui/screens/landing_page.dart';
import '../../ui/screens/login_screen.dart';
import '../../ui/screens/signup_screen.dart';
import '../../ui/main_screen.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// AppRouter & AuthGuard — Strict Route Authorization System
/// ─────────────────────────────────────────────────────────────────────────────
/// Protected routes: `/sender`, `/receiver`, `/profile`, `/pro-checkout`
/// If unauthenticated (`FirebaseAuth.instance.currentUser == null`),
/// navigation is blocked and user is redirected immediately to `/auth`
/// with a notification: "Authentication required to access spatial transfer".
/// ─────────────────────────────────────────────────────────────────────────────
class AppRoutes {
  static const String landing     = '/';
  static const String auth        = '/auth';
  static const String login       = '/login';
  static const String signup      = '/signup';
  static const String sender      = '/sender';
  static const String receiver    = '/receiver';
  static const String profile     = '/profile';
  static const String proCheckout = '/pro-checkout';
}

class AuthGuard {
  AuthGuard._();

  /// Check if the user is authenticated.
  static bool get isAuthenticated =>
      FirebaseAuth.instance.currentUser != null;

  /// Protective wrapper for programmatic navigation.
  /// Returns `true` if authorized, or redirects to `/auth` and returns `false`.
  static bool check(BuildContext context, {String? targetRoute}) {
    if (isAuthenticated) {
      return true;
    }

    // Show warning toast / SnackBar
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        backgroundColor: const Color(0xFFDC2626),
        behavior: SnackBarBehavior.floating,
        duration: const Duration(seconds: 4),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
        content: Row(
          children: [
            const Icon(Icons.shield_outlined, color: Colors.white, size: 20),
            const SizedBox(width: 12),
            Expanded(
              child: Text(
                'Authentication required to access spatial transfer',
                style: GoogleFonts.inter(
                  color: Colors.white,
                  fontWeight: FontWeight.w600,
                  fontSize: 13,
                ),
              ),
            ),
          ],
        ),
      ),
    );

    // Redirect to Auth screen
    Navigator.of(context).pushNamedAndRemoveUntil(
      AppRoutes.auth,
      (route) => false,
    );
    return false;
  }
}

class AppRouter {
  AppRouter._();

  static Route<dynamic> generateRoute(RouteSettings settings) {
    final routeName = settings.name ?? AppRoutes.landing;

    switch (routeName) {
      case AppRoutes.landing:
        return MaterialPageRoute(
          settings: settings,
          builder: (_) => const ProductLandingPage(),
        );

      case AppRoutes.auth:
      case AppRoutes.login:
        return MaterialPageRoute(
          settings: settings,
          builder: (_) => const LoginScreen(),
        );

      case AppRoutes.signup:
        return MaterialPageRoute(
          settings: settings,
          builder: (_) => const SignupScreen(),
        );

      // Protected routes wrapped with AuthGuard
      case AppRoutes.sender:
        return _protectedRoute(
          settings: settings,
          builder: (context) => const AirIsDropMainScreen(initialIndex: 0),
        );

      case AppRoutes.receiver:
        return _protectedRoute(
          settings: settings,
          builder: (context) => const AirIsDropMainScreen(initialIndex: 1),
        );

      case AppRoutes.profile:
        return _protectedRoute(
          settings: settings,
          builder: (context) => const AirIsDropMainScreen(initialIndex: 2),
        );

      case AppRoutes.proCheckout:
        return _protectedRoute(
          settings: settings,
          builder: (context) => const AirIsDropMainScreen(initialIndex: 2),
        );

      default:
        return MaterialPageRoute(
          settings: settings,
          builder: (_) => const ProductLandingPage(),
        );
    }
  }

  static Route<dynamic> _protectedRoute({
    required RouteSettings settings,
    required WidgetBuilder builder,
  }) {
    return MaterialPageRoute(
      settings: settings,
      builder: (context) {
        if (!AuthGuard.isAuthenticated) {
          WidgetsBinding.instance.addPostFrameCallback((_) {
            AuthGuard.check(context, targetRoute: settings.name);
          });
          return const LoginScreen();
        }
        return builder(context);
      },
    );
  }
}
