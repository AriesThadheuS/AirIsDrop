import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import '../providers/auth_provider.dart';
import '../screens/landing_screen.dart';
import '../screens/login_screen.dart';
import '../screens/signup_screen.dart';
import '../screens/sender_screen.dart';
import '../screens/receiver_screen.dart';
import '../screens/profile_screen.dart';

final GoRouter appRouter = GoRouter(
  initialLocation: '/',
  refreshListenable: AuthProvider(),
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
    GoRoute(path: '/', builder: (_, s) => const LandingScreen()),
    GoRoute(path: '/login', builder: (_, s) => const LoginScreen()),
    GoRoute(path: '/signup', builder: (_, s) => const SignupScreen()),
    GoRoute(path: '/sender', builder: (_, s) => const SenderScreen()),
    GoRoute(path: '/receiver', builder: (_, s) => const ReceiverScreen()),
    GoRoute(path: '/profile', builder: (_, s) => const ProfileScreen()),
  ],
);
