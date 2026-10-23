import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import '../providers/auth_provider.dart';
import '../ui/screens/landing_screen.dart';
import '../ui/screens/login_screen.dart';
import '../ui/screens/signup_screen.dart';
import '../ui/screens/sender_screen.dart';
import '../ui/screens/receiver_screen.dart';
import '../ui/screens/profile_screen.dart';

final GoRouter appRouter = GoRouter(
  initialLocation: '/landingpage',
  refreshListenable: authProvider,
  redirect: (BuildContext context, GoRouterState state) {
    if (!authProvider.isHydrated) return null;
    final loc = state.matchedLocation;
    final isLoggingIn = loc == '/login' || loc == '/signup';
    final isLanding = loc == '/landingpage';
    if (!authProvider.isAuthenticated && !isLoggingIn && !isLanding) {
      authProvider.setRedirectPath(loc);
      return '/login';
    }
    if (authProvider.isAuthenticated && (isLoggingIn || isLanding)) {
      final target = authProvider.redirectPath ?? '/sender';
      authProvider.clearRedirectPath();
      return target;
    }
    return null;
  },
  routes: [
    GoRoute(
      path: '/',
      redirect: (context, state) => '/landingpage',
    ),
    GoRoute(
      path: '/landingpage',
      builder: (context, state) => const LandingScreen(),
    ),
    GoRoute(
      path: '/home',
      builder: (context, state) => const SenderScreen(),
    ),
    GoRoute(path: '/login', builder: (context, state) => const LoginScreen()),
    GoRoute(path: '/signup', builder: (context, state) => const SignupScreen()),
    GoRoute(path: '/sender', builder: (context, state) => const SenderScreen()),
    GoRoute(path: '/receiver', builder: (context, state) => const ReceiverScreen()),
    GoRoute(path: '/profile', builder: (context, state) => const ProfileScreen()),
  ],
);