import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import '../providers/auth_provider.dart';
import '../ui/screens/landing_page.dart';
import '../ui/screens/login_screen.dart';
import '../ui/screens/signup_screen.dart';
import '../ui/screens/sender_screen.dart';
import '../ui/screens/receiver_screen.dart';
import '../ui/screens/profile_screen.dart';

final AuthProvider authProvider = AuthProvider();
final GoRouter appRouter = GoRouter(
  initialLocation: '/',
  refreshListenable: authProvider,
  redirect: (context, state) {
    final auth = Provider.of<AuthProvider>(context, listen: false);

    if (!auth.isHydrated) return null;

    final loc = state.matchedLocation;
    final isLoggingIn = loc == '/login' || loc == '/signup';
    final isLanding = loc == '/';

    if (!auth.isAuthenticated && !isLoggingIn && !isLanding) {
      auth.setRedirectPath(loc);
      return '/login';
    }

    if (auth.isAuthenticated && (isLoggingIn || isLanding)) {
      final target = auth.redirectPath ?? '/sender';
      auth.clearRedirectPath();
      return target;
    }

    return null;
  },
  routes: [
    GoRoute(path: '/', builder: (context, state) => const ProductLandingPage()),
    GoRoute(path: '/login', builder: (_, s) => const LoginScreen()),
    GoRoute(path: '/signup', builder: (_, s) => const SignupScreen()),
    GoRoute(path: '/sender', builder: (_, s) => const SenderScreen()),
    GoRoute(path: '/receiver', builder: (_, s) => const ReceiverScreen()),
    GoRoute(path: '/profile', builder: (_, s) => const ProfileScreen()),
  ],
);
