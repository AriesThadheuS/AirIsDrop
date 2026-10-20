import 'package:go_router/go_router.dart';
final router = GoRouter(
  initialLocation: '/',
  redirect: (context, state) {
    final isAuth = false; // from AuthProvider
    final path = state.uri.path;
    if (!isAuth && ['/sender','/receiver','/profile'].contains(path)) {
      // store redirectPath and redirect to /login
      return '/login';
    }
    if (isAuth && ['/','/login','/signup'].contains(path)) return '/sender';
    return null;
  },
  routes: [
    GoRoute(path: '/', builder: (_, __) => const LandingScreen()),
    GoRoute(path: '/login', builder: (_, __) => const LoginScreen()),
    GoRoute(path: '/signup', builder: (_, __) => const SignupScreen()),
    GoRoute(path: '/sender', builder: (_, __) => const SenderScreen()),
    GoRoute(path: '/receiver', builder: (_, __) => const ReceiverScreen()),
    GoRoute(path: '/profile', builder: (_, __) => const ProfileScreen()),
  ],
);
