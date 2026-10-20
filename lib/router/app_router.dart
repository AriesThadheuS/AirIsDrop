import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import '../providers/auth_provider.dart';
import '../ui/screens/landing_screen.dart';
import '../ui/screens/login_screen.dart';
import '../ui/screens/signup_screen.dart';
import '../ui/screens/sender_screen.dart';
import '../ui/screens/receiver_screen.dart';
import '../ui/screens/profile_screen.dart';

final GoRouter appRouter = GoRouter(
  initialLocation: '/',
  refreshListenable: AuthNotifier(),
  redirect: (BuildContext context, GoRouterState state) {
    final auth = Provider.of<AuthProvider>(context, listen: false);
    if (!auth.isHydrated) return null;
    final loc = state.matchedLocation;
    final isLogin = loc == '/login' || loc == '/signup';
    final isLanding = loc == '/';
    if (!auth.isAuthenticated && !isLogin && !isLanding) {
      auth.setRedirectPath(loc); return '/login';
    }
    if (auth.isAuthenticated && (isLogin || isLanding)) {
      final target = auth.redirectPath ?? '/sender';
      auth.clearRedirectPath(); return target;
    }
    return null;
  },
  routes: [
    GoRoute(path:'/',builder:(c,s)=>const LandingScreen()),
    GoRoute(path:'/login',builder:(c,s)=>const LoginScreen()),
    GoRoute(path:'/signup',builder:(c,s)=>const SignupScreen()),
    GoRoute(path:'/sender',builder:(c,s)=>const SenderScreen()),
    GoRoute(path:'/receiver',builder:(c,s)=>const ReceiverScreen()),
    GoRoute(path:'/profile',builder:(c,s)=>const ProfileScreen()),
  ],
);
class AuthNotifier extends ChangeNotifier {
  final AuthProvider _auth;
  AuthNotifier({AuthProvider? auth}) : _auth = auth ?? AuthProvider() { _auth.addListener(notifyListeners); }
}
