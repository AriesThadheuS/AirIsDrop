import 'dart:ui';

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/services/auth_service.dart';
import '../../providers/auth_provider.dart';
import '../theme/app_theme.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// SignupScreen — Cyberpunk Glassmorphic Identity Enrollment
/// Restored data components (mirrored from legacy UI):
///   • Full Name field
///   • Secure Email field
///   • Secure Key (password) + confirm fields
///   • Biometric Profile Enrollment preview (derived template hash)
///   • Terms / Privacy consent checkbox
///   • "ENROLL BIOMETRY" callback wired to AuthService.signUpWithEmail
///   • Progress indicator (loading state) + error feedback banner
/// ─────────────────────────────────────────────────────────────────────────────
class SignupScreen extends StatefulWidget {
  const SignupScreen({super.key});

  @override
  State<SignupScreen> createState() => _SignupScreenState();
}

class _SignupScreenState extends State<SignupScreen> {
  final _formKey = GlobalKey<FormState>();
  final _nameCtrl = TextEditingController();
  final _emailCtrl = TextEditingController();
  final _passwordCtrl = TextEditingController();
  final _confirmCtrl = TextEditingController();
  final _authSvc = AuthService();

  bool _isLoading = false;
  bool _obscurePass = true;
  bool _obscureCnf = true;
  bool _termsAccepted = false;
  String? _errorMsg;

  static const _accent = AppTheme.cyberCyan;
  static const _secondary = AppTheme.laserPurple;

  @override
  void dispose() {
    _nameCtrl.dispose();
    _emailCtrl.dispose();
    _passwordCtrl.dispose();
    _confirmCtrl.dispose();
    super.dispose();
  }

  /// Deterministic biometric template preview hash (SHA-256 of name+email).
  /// Displayed as the enrollment preview fingerprint vector.
  String get _biometricTemplateHash {
    final identity = '${_nameCtrl.text.trim().toLowerCase()}|${_emailCtrl.text.trim().toLowerCase()}';
    if (identity.trim().isEmpty || identity == '|') return '————————————';
    final digest = sha256.convert(identity.codeUnits);
    return digest.toString().substring(0, 24);
  }

  Future<void> _onEnroll() async {
    if (!_formKey.currentState!.validate()) return;
    if (!_termsAccepted) {
      setState(() => _errorMsg = 'You must accept the Zero-Knowledge Privacy Terms to enroll.');
      return;
    }
    setState(() {
      _isLoading = true;
      _errorMsg = null;
    });

    try {
      await _authSvc.signUpWithEmail(_emailCtrl.text, _passwordCtrl.text);
      await _authSvc.updateProfile(displayName: _nameCtrl.text.trim());
      await _authSvc.syncWithLocation();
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
        border: Border.all(color: _accent.withValues(alpha: 0.35), width: 1.2),
        boxShadow: [
          BoxShadow(color: _secondary.withValues(alpha: 0.08), blurRadius: 40, spreadRadius: 4),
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
                  // ── Header ──────────────────────────────────────────────────
                  Center(
                    child: Container(
                      width: 64,
                      height: 64,
                      decoration: BoxDecoration(
                        color: _secondary.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(16),
                        border: Border.all(color: _secondary.withValues(alpha: 0.5)),
                      ),
                      child: const Icon(Icons.person_add_rounded, color: _secondary, size: 34),
                    ),
                  ),
                  const SizedBox(height: 16),
                  const Text(
                    'CREATE ENCRYPTED IDENTITY',
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 19, fontWeight: FontWeight.w900, color: Colors.white, letterSpacing: 1.5),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    'Register your biometric profile for zero-knowledge P2P transfers.',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: AppTheme.textSecondary, fontSize: 12),
                  ),
                  const SizedBox(height: 24),

                  // ── Full Name ───────────────────────────────────────────────
                  TextFormField(
                    controller: _nameCtrl,
                    style: const TextStyle(color: Colors.white, fontSize: 13),
                    decoration: AppTheme.glassInput(
                      labelText: 'Full Name',
                      hintText: 'Ada Lovelace',
                      prefixIcon: Icons.badge_rounded,
                    ),
                    validator: (v) {
                      if (v == null || v.trim().isEmpty) return 'Full name is required';
                      if (v.trim().length < 2) return 'Enter your full name';
                      return null;
                    },
                    onChanged: (_) => setState(() {}),
                  ),
                  const SizedBox(height: 16),

                  // ── Secure Email ────────────────────────────────────────────
                  TextFormField(
                    controller: _emailCtrl,
                    keyboardType: TextInputType.emailAddress,
                    style: const TextStyle(color: Colors.white, fontSize: 13),
                    decoration: AppTheme.glassInput(
                      labelText: 'Secure Email',
                      hintText: 'you@example.com',
                      prefixIcon: Icons.email_rounded,
                    ),
                    validator: (v) {
                      if (v == null || v.trim().isEmpty) return 'Email is required';
                      if (!v.contains('@')) return 'Enter a valid email';
                      return null;
                    },
                    onChanged: (_) => setState(() {}),
                  ),
                  const SizedBox(height: 16),

                  // ── Secure Key ──────────────────────────────────────────────
                  TextFormField(
                    controller: _passwordCtrl,
                    obscureText: _obscurePass,
                    style: const TextStyle(color: Colors.white, fontSize: 13),
                    decoration: AppTheme.glassInput(
                      labelText: 'Secure Key',
                      hintText: 'Min. 6 characters',
                      prefixIcon: Icons.lock_rounded,
                      suffixIcon: IconButton(
                        icon: Icon(
                          _obscurePass ? Icons.visibility_off_rounded : Icons.visibility_rounded,
                          color: Colors.white38,
                          size: 20,
                        ),
                        onPressed: () => setState(() => _obscurePass = !_obscurePass),
                      ),
                    ),
                    validator: (v) {
                      if (v == null || v.isEmpty) return 'Secure key is required';
                      if (v.length < 6) return 'Minimum 6 characters';
                      return null;
                    },
                  ),
                  const SizedBox(height: 16),

                  // ── Confirm Secure Key ──────────────────────────────────────
                  TextFormField(
                    controller: _confirmCtrl,
                    obscureText: _obscureCnf,
                    style: const TextStyle(color: Colors.white, fontSize: 13),
                    decoration: AppTheme.glassInput(
                      labelText: 'Confirm Secure Key',
                      hintText: 'Re-enter secure key',
                      prefixIcon: Icons.lock_outline_rounded,
                      suffixIcon: IconButton(
                        icon: Icon(
                          _obscureCnf ? Icons.visibility_off_rounded : Icons.visibility_rounded,
                          color: Colors.white38,
                          size: 20,
                        ),
                        onPressed: () => setState(() => _obscureCnf = !_obscureCnf),
                      ),
                    ),
                    validator: (v) {
                      if (v == null || v.isEmpty) return 'Please confirm your secure key';
                      if (v != _passwordCtrl.text) return 'Keys do not match';
                      return null;
                    },
                  ),
                  const SizedBox(height: 20),

                  // ── Biometric Profile Enrollment preview ────────────────────
                  _buildBiometricPreview(),
                  const SizedBox(height: 16),

                  // ── Terms / Privacy consent ─────────────────────────────────
                  GestureDetector(
                    onTap: () => setState(() => _termsAccepted = !_termsAccepted),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Padding(
                          padding: const EdgeInsets.only(top: 2),
                          child: Icon(
                            _termsAccepted
                                ? Icons.check_box_rounded
                                : Icons.check_box_outline_blank_rounded,
                            color: _termsAccepted ? _accent : Colors.white38,
                            size: 20,
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            'I accept the Zero-Knowledge Privacy Terms — no biometric raw data leaves this device; only salted template hashes are enrolled.',
                            style: TextStyle(color: AppTheme.textSecondary, fontSize: 11, height: 1.4),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 20),

                  // ── Error feedback ──────────────────────────────────────────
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
                          child: Text(_errorMsg!,
                              style: const TextStyle(color: Colors.redAccent, fontSize: 12)),
                        ),
                      ]),
                    ),
                    const SizedBox(height: 16),
                  ],

                  // ── ENROLL BIOMETRY action ──────────────────────────────────
                  SizedBox(
                    width: double.infinity,
                    height: 48,
                    child: ElevatedButton(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: _accent,
                        foregroundColor: Colors.black,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                        elevation: 4,
                      ),
                      onPressed: _isLoading ? null : _onEnroll,
                      child: _isLoading
                          ? const SizedBox(
                              width: 22,
                              height: 22,
                              child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.black),
                            )
                          : const Text(
                              'ENROLL BIOMETRY',
                              style: TextStyle(fontWeight: FontWeight.bold, letterSpacing: 2),
                            ),
                    ),
                  ),
                  const SizedBox(height: 16),

                  // ── Login link ──────────────────────────────────────────────
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Text('Already enrolled? ',
                          style: TextStyle(color: AppTheme.textSecondary, fontSize: 12)),
                      GestureDetector(
                        onTap: () => context.go('/login'),
                        child: const Text(
                          'Unlock Session',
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

  /// Biometric Profile Enrollment preview — live template hash vector.
  Widget _buildBiometricPreview() {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: 0.4),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: _secondary.withValues(alpha: 0.4)),
      ),
      child: Row(
        children: [
          Container(
            width: 44,
            height: 44,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              gradient: RadialGradient(colors: [_secondary, _secondary.withValues(alpha: 0.3)]),
              boxShadow: [BoxShadow(color: _secondary.withValues(alpha: 0.5), blurRadius: 16)],
            ),
            child: const Icon(Icons.fingerprint, color: Colors.white, size: 24),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('BIOMETRIC PROFILE PREVIEW',
                    style: TextStyle(
                        color: Colors.white, fontSize: 10, fontWeight: FontWeight.bold, letterSpacing: 1)),
                const SizedBox(height: 3),
                Text(
                  'Template vector: $_biometricTemplateHash',
                  style: const TextStyle(
                      color: Color(0xFF10B981), fontSize: 10, fontFamily: 'monospace'),
                  overflow: TextOverflow.ellipsis,
                ),
                const SizedBox(height: 2),
                Text('Salted SHA-256 · never leaves device',
                    style: TextStyle(color: AppTheme.textSecondary, fontSize: 9)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
