import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'providers/auth_provider.dart';
import 'router/app_router.dart';
final AuthProvider authProvider = AuthProvider();

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(ChangeNotifierProvider<AuthProvider>(
    create: (_) => authProvider,
    child: const AirIsDropApp(),
  ));
}

class AirIsDropApp extends StatelessWidget {
  const AirIsDropApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp.router(
      title: 'AirIsDrop',
      debugShowCheckedModeBanner: false,
      theme: ThemeData.dark().copyWith(
        scaffoldBackgroundColor: const Color(0xFF0F172A),
      ),
      routerConfig: appRouter,
    );
  }
}
