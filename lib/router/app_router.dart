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

final authProvider = AuthProvider();

final GoRouter router = GoRouter(
  initialLocation: '/',
  refreshListenable: authProvider,
  redirect: (context, state) {
    final auth = Provider.of<AuthProvider>(context, listen: false);

    // Hold navigation during auth hydration
    if (!auth.isHydrated) {
      return null;
    }

    final loc = state.matchedLocation;
    final isLogin = loc == '/login';
    final isSignup = loc == '/signup';
    final isLanding = loc == '/';
    final protectedRoutes = ['/sender','/receiver','/profile'];
    if (!auth.isAuthenticated && !isLogin && !isSignup && !isLanding) {
      auth.setRedirectPath(loc);
      return '/login';
    }
    if (auth.isAuthenticated && (isLogin || isSignup || isLanding)) {
      final target = auth.redirectPath ?? '/sender';
      auth.clearRedirectPath();
      return target;
    }
    return null;
  },
  routes: [
    GoRoute(path: '/', builder: (_, s) => LandingScreen()),
    GoRoute(path: '/login', builder: (_, s) => LoginScreen()),
    GoRoute(path: '/signup', builder: (_, s) => SignupScreen()),
    GoRoute(path: '/sender', builder: (_, s) => SenderScreen()),
    GoRoute(path: '/receiver', builder: (_, s) => ReceiverScreen()),
    GoRoute(path: '/profile', builder: (_, s) => ProfileScreen()),
  ],
);
