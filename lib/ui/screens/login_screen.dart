import 'dart:ui';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/services/auth_service.dart';
import '../../providers/auth_provider.dart';
import '../theme/app_theme.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// LoginScreen — Cyberpunk Glassmorphic Secure Access Gateway
/// Restored data components (mirrored from legacy UI):
///   • Email / Username field
///   • Biometric Session Token / Secure Key field (obscure + toggle)
///   • Session validity status chip
///   • "UNLOCK" action handler wired to AuthService.signInWithEmail
///   • Error state feedback text (glass error banner)
/// ─────────────────────────────────────────────────────────────────────────────
class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _formKey = GlobalKey<FormState>();
  final _emailCtrl = TextEditingController();
  final _tokenCtrl = TextEditingController();
  final _authSvc = AuthService();

  bool _isLoading = false;
  bool _obscureToken = true;
  String? _errorMsg;

  static const _accent = AppTheme.cyberCyan;

  @override
  void dispose() {
    _emailCtrl.dispose();
    _tokenCtrl.dispose();
    super.dispose();
  }

  /// Session validity — reflects live FirebaseAuth token state.
  bool get _sessionValid => _authSvc.isLoggedIn;

  Future<void> _onUnlock() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() {
      _isLoading = true;
      _errorMsg = null;
    });

    try {
      await _authSvc.signInWithEmail(_emailCtrl.text, _tokenCtrl.text);
      await _authSvc.syncWithLocation();
      // Sync localStorage auth flag so GoRouter auth guard releases /sender
      authProvider.setAuthenticated(true);
      if (mounted) context.go('/sender');
    } catch (e) {
      setState(() => _errorMsg = e.toString());
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDesktop = MediaQuery.sizeOf(context).width >= 800;

    return Scaffold(
      backgroundColor: const Color(0xFF030712),
      // Scroll-safe centered layout — keyboard + short viewport safe
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, constraints) => SingleChildScrollView(
            child: ConstrainedBox(
              constraints: BoxConstraints(minHeight: constraints.maxHeight),
              child: Center(
                child: Padding(
                  padding: EdgeInsets.symmetric(
                    horizontal: isDesktop ? 0 : 16,
                    vertical: 32,
                  ),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 420),
                    child: _buildGlassCard(),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildGlassCard() {
    return Container(
      decoration: BoxDecoration(
        color: AppTheme.glassFill,
        borderRadius: BorderRadius.circular(24),
        border: Border.all(color: _accent.withValues(alpha: 0.3), width: 1.2),
        boxShadow: [
          BoxShadow(color: _accent.withValues(alpha: 0.08), blurRadius: 40, spreadRadius: 4),
        ],
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(24),
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: AppTheme.glassBlur, sigmaY: AppTheme.glassBlur),
          child: Padding(
            padding: const EdgeInsets.all(32),
            child: Form(
              key: _formKey,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  // ── Brand + session validity status ──────────────────────────
                  Center(
                    child: Container(
                      width: 64,
                      height: 64,
                      decoration: BoxDecoration(
                        color: _accent.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(16),
                        border: Border.all(color: _accent.withValues(alpha: 0.5)),
                      ),
                      child: const Icon(Icons.fingerprint, color: _accent, size: 36),
                    ),
                  ),
                  const SizedBox(height: 16),
                  const Text(
                    'SECURE ACCESS GATEWAY',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 20,
                      fontWeight: FontWeight.w900,
                      color: Colors.white,
                      letterSpacing: 2,
                    ),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    'Authenticated via biometric session token',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: AppTheme.textSecondary, fontSize: 12),
                  ),
                  const SizedBox(height: 12),
                  Center(child: _sessionStatusChip()),
                  const SizedBox(height: 24),

                  // ── Email / Username field ──────────────────────────────────
                  TextFormField(
                    controller: _emailCtrl,
                    keyboardType: TextInputType.emailAddress,
                    style: const TextStyle(color: Colors.white, fontSize: 13),
                    decoration: AppTheme.glassInput(
                      labelText: 'Email / Username',
                      hintText: 'you@example.com',
                      prefixIcon: Icons.email_rounded,
                    ),
                    validator: (v) {
                      if (v == null || v.trim().isEmpty) return 'Email is required';
                      if (!v.contains('@')) return 'Enter a valid email';
                      return null;
                    },
                  ),
                  const SizedBox(height: 16),

                  // ── Biometric Session Token / Secure Key field ──────────────
                  TextFormField(
                    controller: _tokenCtrl,
                    obscureText: _obscureToken,
                    style: const TextStyle(color: Colors.white, fontSize: 13),
                    decoration: AppTheme.glassInput(
                      labelText: 'Biometric Session Token / Secure Key',
                      hintText: '••••••••',
                      prefixIcon: Icons.key_rounded,
                      suffixIcon: IconButton(
                        icon: Icon(
                          _obscureToken ? Icons.visibility_off_rounded : Icons.visibility_rounded,
                          color: Colors.white38,
                          size: 20,
                        ),
                        onPressed: () => setState(() => _obscureToken = !_obscureToken),
                      ),
                    ),
                    validator: (v) {
                      if (v == null || v.isEmpty) return 'Secure key is required';
                      if (v.length < 6) return 'Minimum 6 characters';
                      return null;
                    },
                  ),
                  const SizedBox(height: 20),

                  // ── Error state feedback ────────────────────────────────────
                  if (_errorMsg != null) ...[
                    Container(
                      width: double.infinity,
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                      decoration: BoxDecoration(
                        color: Colors.red.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: Colors.red.withValues(alpha: 0.4)),
                      ),
                      child: Row(children: [
                        const Icon(Icons.error_rounded, color: Colors.redAccent, size: 18),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            _errorMsg!,
                            style: const TextStyle(color: Colors.redAccent, fontSize: 12),
                          ),
                        ),
                      ]),
                    ),
                    const SizedBox(height: 16),
                  ],

                  // ── UNLOCK action ───────────────────────────────────────────
                  SizedBox(
                    width: double.infinity,
                    height: 48, // 48dp minimum touch target
                    child: ElevatedButton(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: _accent,
                        foregroundColor: Colors.black,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                        elevation: 4,
                      ),
                      onPressed: _isLoading ? null : _onUnlock,
                      child: _isLoading
                          ? const SizedBox(
                              width: 22,
                              height: 22,
                              child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.black),
                            )
                          : const Text(
                              'UNLOCK',
                              style: TextStyle(fontWeight: FontWeight.bold, letterSpacing: 3),
                            ),
                    ),
                  ),
                  const SizedBox(height: 16),

                  // ── Sign-up link ────────────────────────────────────────────
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Text("Don't have an identity? ",
                          style: TextStyle(color: AppTheme.textSecondary, fontSize: 12)),
                      GestureDetector(
                        onTap: () => context.go('/signup'),
                        child: const Text(
                          'Enroll Biometry',
                          style: TextStyle(
                            color: AppTheme.cyberCyan,
                            fontSize: 12,
                            fontWeight: FontWeight.bold,
                            decoration: TextDecoration.underline,
                            decorationColor: AppTheme.cyberCyan,
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _sessionStatusChip() {
    final valid = _sessionValid;
    final color = valid ? const Color(0xFF10B981) : AppTheme.laserPurple;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: color.withValues(alpha: 0.5)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(valid ? Icons.verified_user_rounded : Icons.timelapse_rounded,
              color: color, size: 14),
          const SizedBox(width: 6),
          Text(
            valid ? 'SESSION ACTIVE — TOKEN VERIFIED' : 'NO SESSION — AWAITING CREDENTIALS',
            style: TextStyle(
              color: color,
              fontSize: 10,
              fontWeight: FontWeight.bold,
              letterSpacing: 1,
            ),
          ),
        ],
      ),
    );
  }
}
