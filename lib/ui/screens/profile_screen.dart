// ignore_for_file: use_build_context_synchronously

import 'dart:async';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import '../../core/services/auth_service.dart';
import '../../core/services/theme_service.dart';

// ─────────────────────────────────────────────────────────────────────────────
// ProfileScreen — Glassmorphic User Profile with Full CRUD & Secure Logout
// ─────────────────────────────────────────────────────────────────────────────
//
// CRUD operations:
//   READ   — Firestore StreamBuilder on users/{uid}
//   UPDATE — Edit modal → AuthService.updateProfile() → Firestore + MySQL
//   DELETE — Confirmation modal → AuthService.deleteAccount() → Firebase
//            Auth delete + Firestore doc delete + MySQL hard-delete
//   LOGOUT — FirebaseAuth.signOut() → AuthWrapper stream → ProductLandingPage
// ─────────────────────────────────────────────────────────────────────────────
class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key});

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  final _authSvc = AuthService();
  final _theme   = ThemeService();

  bool _isLoggingOut  = false;
  bool _isDeletingAcc = false;
  bool _showUpgradeModal = false;

  // ── Palette ───────────────────────────────────────────────────────────────
  static const _kBlue    = Color(0xFF0066FF);
  static const _kAzure   = Color(0xFF1A56DB);
  static const _kCyan    = Color(0xFF00F0FF);
  static const _kCanvas  = Color(0xFF050811);
  static const _kSurface = Color(0xFF0B1120);
  static const _kBorder  = Color(0xFF1E293B);

  // ── Secure Logout ─────────────────────────────────────────────────────────
  Future<void> _onLogout() async {
    final confirmed = await _showConfirmDialog(
      title:   'Sign Out',
      message: 'Sign out and clear your local session?',
      confirmLabel: 'SIGN OUT',
      confirmColor: _kBlue,
    );
    if (!confirmed) return;

    setState(() => _isLoggingOut = true);
    try {
      await _authSvc.signOut();
      // AuthWrapper StreamBuilder auto-routes to ProductLandingPage.
    } catch (e) {
      if (mounted) {
        _showSnack('Logout failed: $e', Colors.redAccent);
      }
    } finally {
      if (mounted) setState(() => _isLoggingOut = false);
    }
  }

  // ── CRUD UPDATE — Edit Display Name ───────────────────────────────────────
  Future<void> _showEditProfileModal(String currentName) async {
    final ctrl     = TextEditingController(text: currentName);
    final formKey  = GlobalKey<FormState>();
    bool  isSaving = false;

    await showDialog<void>(
      context: context,
      barrierColor: Colors.black.withValues(alpha: 0.72),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModalState) => Dialog(
          backgroundColor: Colors.transparent,
          child: Container(
            width:   360,
            padding: const EdgeInsets.all(28),
            decoration: BoxDecoration(
              color:        _kSurface.withValues(alpha: 0.95),
              borderRadius: BorderRadius.circular(24),
              border:       Border.all(
                color: _kBlue.withValues(alpha: 0.30), width: 1.5),
              boxShadow: [
                BoxShadow(
                  color:       _kBlue.withValues(alpha: 0.14),
                  blurRadius:  40,
                  spreadRadius: 2,
                ),
              ],
            ),
            child: Form(
              key: formKey,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  // Header
                  Row(children: [
                    Container(
                      padding: const EdgeInsets.all(8),
                      decoration: BoxDecoration(
                        color:        _kBlue.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: const Icon(Icons.edit_outlined,
                          color: _kBlue, size: 18),
                    ),
                    const SizedBox(width: 12),
                    Text(
                      'Edit Profile',
                      style: GoogleFonts.orbitron(
                        color:      Colors.white,
                        fontSize:   15,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                  ]),
                  const SizedBox(height: 22),

                  // Name field
                  TextFormField(
                    controller: ctrl,
                    autofocus:  true,
                    style:      GoogleFonts.inter(
                        color: Colors.white, fontSize: 14),
                    validator: (v) {
                      if (v == null || v.trim().isEmpty) {
                        return 'Name cannot be empty';
                      }
                      if (v.trim().length < 2) {
                        return 'At least 2 characters';
                      }
                      return null;
                    },
                    decoration: InputDecoration(
                      labelText:   'Display Name',
                      labelStyle:  GoogleFonts.inter(
                          color: _kBlue.withValues(alpha: 0.75),
                          fontSize: 12),
                      prefixIcon:  const Icon(Icons.person_outline_rounded,
                          color: _kBlue, size: 18),
                      filled:      true,
                      fillColor:   const Color(0xFF0B1120),
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide:   const BorderSide(color: _kBorder),
                      ),
                      focusedBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide:   const BorderSide(
                            color: _kBlue, width: 1.8),
                      ),
                      errorBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide:   const BorderSide(
                            color: Colors.redAccent),
                      ),
                      focusedErrorBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide:   const BorderSide(
                            color: Colors.redAccent, width: 1.8),
                      ),
                    ),
                  ),
                  const SizedBox(height: 24),

                  // Actions
                  Row(children: [
                    Expanded(
                      child: OutlinedButton(
                        style: OutlinedButton.styleFrom(
                          foregroundColor: Colors.white54,
                          side: const BorderSide(color: _kBorder),
                          shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(12)),
                          padding: const EdgeInsets.symmetric(vertical: 13),
                        ),
                        onPressed: () => Navigator.pop(ctx),
                        child: Text('CANCEL',
                            style: GoogleFonts.inter(fontSize: 12)),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      flex: 2,
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(12),
                          gradient: const LinearGradient(
                            colors: [_kBlue, _kAzure],
                          ),
                        ),
                        child: ElevatedButton(
                          style: ElevatedButton.styleFrom(
                            backgroundColor: Colors.transparent,
                            shadowColor:     Colors.transparent,
                            shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(12)),
                            padding: const EdgeInsets.symmetric(vertical: 13),
                          ),
                          onPressed: isSaving
                              ? null
                              : () async {
                                  if (!formKey.currentState!.validate()) {
                                    return;
                                  }
                                  setModalState(() => isSaving = true);
                                  try {
                                    await _authSvc.updateProfile(
                                      displayName: ctrl.text.trim(),
                                    );
                                    if (mounted) {
                                      Navigator.pop(ctx);
                                      _showSnack(
                                        'Profile updated successfully',
                                        _kBlue,
                                      );
                                    }
                                  } catch (e) {
                                    if (mounted) {
                                      _showSnack(
                                        'Update failed: $e',
                                        Colors.redAccent,
                                      );
                                    }
                                  } finally {
                                    setModalState(() => isSaving = false);
                                  }
                                },
                          child: isSaving
                              ? const SizedBox(
                                  width:  18,
                                  height: 18,
                                  child:  CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: Colors.white,
                                  ),
                                )
                              : Text(
                                  'SAVE CHANGES',
                                  style: GoogleFonts.orbitron(
                                    fontSize:   11,
                                    fontWeight: FontWeight.bold,
                                    color:      Colors.white,
                                  ),
                                ),
                        ),
                      ),
                    ),
                  ]),
                ],
              ),
            ),
          ),
        ),
      ),
    );
    ctrl.dispose();
  }

  // ── CRUD DELETE — Confirm Account Deletion ────────────────────────────────
  Future<void> _confirmDeleteAccount() async {
    // First confirmation — inform user of consequences
    final step1 = await _showConfirmDialog(
      title:   'Delete Account?',
      message: 'This will permanently remove your account, biometric vectors, '
          'and all transfer history from Firebase, Firestore, and MySQL. '
          'This action cannot be undone.',
      confirmLabel: 'CONTINUE',
      confirmColor: Colors.redAccent,
      isDanger: true,
    );
    if (!step1) return;

    // Second confirmation — require typing "DELETE" to prevent fat-finger
    final step2 = await _showTypeConfirmDialog();
    if (!step2) return;

    setState(() => _isDeletingAcc = true);
    try {
      await _authSvc.deleteAccount();
      // AuthWrapper stream fires after Firebase Auth deletion → ProductLandingPage
    } catch (e) {
      if (mounted) {
        _showSnack(
          'Account deletion failed: $e — you may need to re-authenticate.',
          Colors.redAccent,
        );
      }
    } finally {
      if (mounted) setState(() => _isDeletingAcc = false);
    }
  }

  /// Type-to-confirm dialog — user must type "DELETE" to proceed.
  Future<bool> _showTypeConfirmDialog() async {
    final ctrl   = TextEditingController();
    bool  canDel = false;

    final confirmed = await showDialog<bool>(
      context:     context,
      barrierColor: Colors.black.withValues(alpha: 0.80),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setS) => Dialog(
          backgroundColor: Colors.transparent,
          child: Container(
            width:   340,
            padding: const EdgeInsets.all(28),
            decoration: BoxDecoration(
              color:        _kSurface.withValues(alpha: 0.97),
              borderRadius: BorderRadius.circular(24),
              border:       Border.all(
                  color: Colors.redAccent.withValues(alpha: 0.40),
                  width: 1.5),
              boxShadow: [
                BoxShadow(
                  color:      Colors.redAccent.withValues(alpha: 0.12),
                  blurRadius: 40,
                ),
              ],
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.warning_amber_rounded,
                    color: Colors.redAccent, size: 40),
                const SizedBox(height: 14),
                Text(
                  'Final Confirmation',
                  style: GoogleFonts.orbitron(
                    color:      Colors.white,
                    fontSize:   14,
                    fontWeight: FontWeight.bold,
                  ),
                ),
                const SizedBox(height: 10),
                Text(
                  'Type DELETE below to confirm permanent account removal:',
                  style: GoogleFonts.inter(
                    color:    Colors.white60,
                    fontSize: 12,
                    height:   1.5,
                  ),
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 16),
                TextField(
                  controller:  ctrl,
                  style:       GoogleFonts.firaCode(
                      color: Colors.redAccent, fontSize: 14),
                  textAlign:   TextAlign.center,
                  decoration:  InputDecoration(
                    hintText:  'DELETE',
                    hintStyle: GoogleFonts.firaCode(
                        color: Colors.white24, fontSize: 14),
                    filled:     true,
                    fillColor:  const Color(0xFF0B1120),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(10),
                      borderSide: BorderSide(
                          color: Colors.redAccent.withValues(alpha: 0.40)),
                    ),
                    focusedBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(10),
                      borderSide:   const BorderSide(
                          color: Colors.redAccent, width: 1.8),
                    ),
                  ),
                  onChanged: (v) => setS(() => canDel = v == 'DELETE'),
                ),
                const SizedBox(height: 20),
                Row(children: [
                  Expanded(
                    child: OutlinedButton(
                      style: OutlinedButton.styleFrom(
                        foregroundColor: Colors.white54,
                        side: const BorderSide(color: _kBorder),
                        shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(10)),
                      ),
                      onPressed: () => Navigator.pop(ctx, false),
                      child: Text('CANCEL',
                          style: GoogleFonts.inter(fontSize: 12)),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: ElevatedButton(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: canDel
                            ? Colors.redAccent
                            : Colors.redAccent.withValues(alpha: 0.35),
                        shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(10)),
                      ),
                      onPressed: canDel
                          ? () => Navigator.pop(ctx, true)
                          : null,
                      child: Text(
                        'DELETE',
                        style: GoogleFonts.orbitron(
                          fontSize:   11,
                          fontWeight: FontWeight.bold,
                          color:      Colors.white,
                        ),
                      ),
                    ),
                  ),
                ]),
              ],
            ),
          ),
        ),
      ),
    );
    ctrl.dispose();
    return confirmed ?? false;
  }

  // ── Build ──────────────────────────────────────────────────────────────────
  @override
  Widget build(BuildContext context) {
    final user   = FirebaseAuth.instance.currentUser;
    final uid    = user?.uid ?? '';
    final size   = MediaQuery.of(context).size;
    final isWide = size.width >= 700;

    return Scaffold(
      backgroundColor: _kCanvas,
      appBar: AppBar(
        backgroundColor: _kSurface.withValues(alpha: 0.90),
        elevation:       0,
        title: Text(
          'Profile',
          style: GoogleFonts.orbitron(
            color:      Colors.white,
            fontSize:   16,
            fontWeight: FontWeight.bold,
          ),
        ),
        leading: IconButton(
          icon: const Icon(Icons.arrow_back_ios_new_rounded,
              color: Colors.white70, size: 18),
          onPressed: () => Navigator.maybePop(context),
        ),
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(1),
          child: Divider(
              height: 1,
              color: _kBlue.withValues(alpha: 0.20),
              thickness: 1),
        ),
      ),
      body: uid.isEmpty
          ? _buildUnauthState()
          : StreamBuilder<DocumentSnapshot>(
              stream: FirebaseFirestore.instance
                  .collection('users')
                  .doc(uid)
                  .snapshots(),
              builder: (context, snap) {
                final Map<String, dynamic> data =
                    (snap.data?.data() as Map<String, dynamic>?) ?? {};

                final isPro =
                    data['is_pro'] as bool? ?? false;
                final name  = data['name']  as String? ??
                    user?.displayName ?? 'User';
                final email = data['email'] as String? ??
                    user?.email ?? '';
                final biometricsEnrolled =
                    data['biometrics_enrolled'] as bool? ?? false;
                final createdAt = data['created_at'];
                final createdStr = createdAt is Timestamp
                    ? _formatDate(createdAt.toDate())
                    : (user?.metadata.creationTime != null
                        ? _formatDate(user!.metadata.creationTime!)
                        : 'Unknown');

                return SingleChildScrollView(
                  padding: EdgeInsets.symmetric(
                    horizontal: isWide
                        ? (size.width - 520) / 2
                        : 20,
                    vertical: 28,
                  ),
                  child: Column(
                    children: [
                      _buildProfileCard(
                        name:               name,
                        email:              email,
                        uid:                uid,
                        createdStr:         createdStr,
                        biometricsEnrolled: biometricsEnrolled,
                        isPro:              isPro,
                      ),
                      const SizedBox(height: 20),
                      if (!isPro) _buildUpgradeButton(),
                      if (!isPro) const SizedBox(height: 16),
                      _buildActionButtons(name),
                      const SizedBox(height: 16),
                      _buildLogoutButton(),
                      const SizedBox(height: 32),
                    ],
                  ),
                );
              },
            ),
    );
  }

  // ── Profile card ───────────────────────────────────────────────────────────
  Widget _buildProfileCard({
    required String name,
    required String email,
    required String uid,
    required String createdStr,
    required bool   biometricsEnrolled,
    required bool   isPro,
  }) {
    final initials = name.trim().isNotEmpty
        ? name.trim().substring(0, 1).toUpperCase()
        : 'U';

    return Container(
      width:   double.infinity,
      padding: const EdgeInsets.all(28),
      decoration: BoxDecoration(
        color:        _kSurface.withValues(alpha: 0.88),
        borderRadius: BorderRadius.circular(24),
        border:       Border.all(
          color: _kBlue.withValues(alpha: 0.25),
          width: 1.5,
        ),
        boxShadow: [
          BoxShadow(
            color:       _kBlue.withValues(alpha: 0.10),
            blurRadius:  40,
            spreadRadius: 1,
          ),
          BoxShadow(
            color:       Colors.black.withValues(alpha: 0.35),
            blurRadius:  20,
            offset:      const Offset(0, 6),
          ),
        ],
      ),
      child: Column(
        children: [
          // ── Avatar ───────────────────────────────────────────────────
          Container(
            width:  84,
            height: 84,
            decoration: BoxDecoration(
              shape:    BoxShape.circle,
              gradient: const LinearGradient(
                begin:  Alignment.topLeft,
                end:    Alignment.bottomRight,
                colors: [_kBlue, _kAzure],
              ),
              boxShadow: [
                BoxShadow(
                  color:       _kBlue.withValues(alpha: 0.40),
                  blurRadius:  24,
                  spreadRadius: 2,
                ),
              ],
            ),
            child: Center(
              child: Text(
                initials,
                style: GoogleFonts.orbitron(
                  color:      Colors.white,
                  fontSize:   34,
                  fontWeight: FontWeight.bold,
                ),
              ),
            ),
          ),
          const SizedBox(height: 16),

          // ── Name ─────────────────────────────────────────────────────
          Text(
            name,
            style: GoogleFonts.inter(
              color:      Colors.white,
              fontSize:   20,
              fontWeight: FontWeight.bold,
            ),
          ),
          const SizedBox(height: 4),

          // ── Email ────────────────────────────────────────────────────
          Text(
            email,
            style: GoogleFonts.inter(
              color:    Colors.white.withValues(alpha: 0.50),
              fontSize: 13,
            ),
          ),
          const SizedBox(height: 14),

          // ── Plan Tier Badge ──────────────────────────────────────────────
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 7),
            decoration: BoxDecoration(
              color: isPro
                  ? _kCyan.withValues(alpha: 0.12)
                  : _kBlue.withValues(alpha: 0.10),
              borderRadius: BorderRadius.circular(20),
              border: Border.all(
                color: isPro ? _kCyan : _kBlue.withValues(alpha: 0.40),
                width: 1.2,
              ),
              boxShadow: isPro
                  ? [BoxShadow(color: _kCyan.withValues(alpha: 0.30), blurRadius: 16)]
                  : [],
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  isPro ? Icons.workspace_premium_rounded : Icons.flash_on_rounded,
                  color: isPro ? _kCyan : _kBlue,
                  size: 14,
                ),
                const SizedBox(width: 7),
                Text(
                  isPro ? 'PRO UNLIMITED' : 'FREE SPATIAL',
                  style: GoogleFonts.orbitron(
                    color:      isPro ? _kCyan : _kBlue,
                    fontSize:   11,
                    fontWeight: FontWeight.w800,
                    letterSpacing: 0.8,
                  ),
                ),
              ],
            ),
          ),

          const SizedBox(height: 20),
          Divider(color: _kBorder, height: 1),
          const SizedBox(height: 18),

          // ── Info rows ────────────────────────────────────────────────
          _infoRow(
            icon:  Icons.fingerprint_rounded,
            label: 'Biometric Status',
            value: biometricsEnrolled
                ? '18D Vector Registered'
                : 'Not Calibrated',
            valueColor: biometricsEnrolled
                ? const Color(0xFF22C55E)
                : Colors.white54,
          ),
          const SizedBox(height: 12),
          _infoRow(
            icon:  Icons.calendar_today_outlined,
            label: 'Member Since',
            value: createdStr,
          ),
          const SizedBox(height: 12),
          _infoRow(
            icon:  Icons.badge_outlined,
            label: 'Firebase UID',
            value: '${uid.substring(0, 12)}…',
            onTap: () {
              Clipboard.setData(ClipboardData(text: uid));
              _showSnack('UID copied to clipboard', _kBlue);
            },
          ),
        ],
      ),
    );
  }

  Widget _infoRow({
    required IconData icon,
    required String   label,
    required String   value,
    Color?            valueColor,
    VoidCallback?     onTap,
  }) {
    return GestureDetector(
      onTap: onTap,
      child: Row(
        children: [
          Container(
            width:  36,
            height: 36,
            decoration: BoxDecoration(
              color:        _kBlue.withValues(alpha: 0.10),
              borderRadius: BorderRadius.circular(10),
            ),
            child: Icon(icon, color: _kBlue, size: 17),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  label,
                  style: GoogleFonts.inter(
                    color:    Colors.white.withValues(alpha: 0.42),
                    fontSize: 11,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  value,
                  style: GoogleFonts.inter(
                    color:      valueColor ?? Colors.white,
                    fontSize:   13,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ],
            ),
          ),
          if (onTap != null)
            Icon(Icons.copy_outlined,
                color: Colors.white24, size: 14),
        ],
      ),
    );
  }

  // ── Pro Upgrade button ────────────────────────────────────────────────────
  Widget _buildUpgradeButton() {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: _kCyan.withValues(alpha: 0.06),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: _kCyan.withValues(alpha: 0.30), width: 1.2),
        boxShadow: [
          BoxShadow(color: _kCyan.withValues(alpha: 0.12), blurRadius: 24),
        ],
      ),
      child: Row(
        children: [
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: _kCyan.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(12),
            ),
            child: const Icon(Icons.workspace_premium_rounded,
                color: Color(0xFF00F0FF), size: 22),
          ),
          const SizedBox(width: 16),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Upgrade to PRO UNLIMITED',
                  style: GoogleFonts.orbitron(
                    color: const Color(0xFF00F0FF),
                    fontSize: 12,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 3),
                Text(
                  '₹100 / month · Unlimited file sizes · Priority bandwidth',
                  style: GoogleFonts.inter(
                    color: Colors.white54,
                    fontSize: 11,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 12),
          ElevatedButton(
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF00F0FF),
              foregroundColor: const Color(0xFF050811),
              padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
            ),
            onPressed: () {
              setState(() => _showUpgradeModal = true);
            },
            child: Text(
              'UPGRADE',
              style: GoogleFonts.orbitron(
                fontSize: 10,
                fontWeight: FontWeight.bold,
              ),
            ),
          ),
        ],
      ),
    );
  }

  // ── Action buttons ─────────────────────────────────────────────────────────
  Widget _buildActionButtons(String currentName) {
    return Row(
      children: [
        // Edit Profile
        Expanded(
          child: OutlinedButton.icon(
            icon:  const Icon(Icons.edit_outlined, size: 16),
            label: Text('EDIT PROFILE',
                style: GoogleFonts.orbitron(
                    fontSize: 10, fontWeight: FontWeight.bold)),
            style: OutlinedButton.styleFrom(
              foregroundColor: _kBlue,
              side:  BorderSide(color: _kBlue.withValues(alpha: 0.55)),
              shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(12)),
              padding: const EdgeInsets.symmetric(vertical: 14),
            ),
            onPressed: () => _showEditProfileModal(currentName),
          ),
        ),
        const SizedBox(width: 12),
        // Delete Account
        Expanded(
          child: OutlinedButton.icon(
            icon:  const Icon(Icons.delete_forever_outlined, size: 16),
            label: Text(
              _isDeletingAcc ? 'DELETING…' : 'DELETE ACCOUNT',
              style: GoogleFonts.orbitron(
                  fontSize: 10, fontWeight: FontWeight.bold),
            ),
            style: OutlinedButton.styleFrom(
              foregroundColor: Colors.redAccent,
              side:  BorderSide(
                  color: Colors.redAccent.withValues(alpha: 0.55)),
              shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(12)),
              padding: const EdgeInsets.symmetric(vertical: 14),
            ),
            onPressed: _isDeletingAcc ? null : _confirmDeleteAccount,
          ),
        ),
      ],
    );
  }

  // ── Logout button ──────────────────────────────────────────────────────────
  Widget _buildLogoutButton() {
    return SizedBox(
      width:  double.infinity,
      height: 52,
      child: ElevatedButton.icon(
        icon:  _isLoggingOut
            ? const SizedBox(
                width:  18,
                height: 18,
                child:  CircularProgressIndicator(
                  strokeWidth: 2,
                  color: Colors.white,
                ),
              )
            : const Icon(Icons.logout_rounded, size: 18),
        label: Text(
          _isLoggingOut ? 'SIGNING OUT…' : 'LOG OUT',
          style: GoogleFonts.orbitron(
            fontSize:      13,
            fontWeight:    FontWeight.bold,
            letterSpacing: 1.2,
          ),
        ),
        style: ElevatedButton.styleFrom(
          backgroundColor: const Color(0xFFDC2626),
          foregroundColor: Colors.white,
          shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(14)),
          elevation: 0,
        ),
        onPressed: _isLoggingOut ? null : _onLogout,
      ),
    );
  }

  // ── Unauthenticated fallback ───────────────────────────────────────────────
  Widget _buildUnauthState() {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.lock_outline_rounded,
              color: _kBlue.withValues(alpha: 0.50), size: 56),
          const SizedBox(height: 16),
          Text(
            'Not authenticated',
            style: GoogleFonts.inter(
                color: Colors.white54, fontSize: 14),
          ),
        ],
      ),
    );
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  Future<bool> _showConfirmDialog({
    required String title,
    required String message,
    required String confirmLabel,
    required Color  confirmColor,
    bool isDanger = false,
  }) async {
    final result = await showDialog<bool>(
      context:     context,
      barrierColor: Colors.black.withValues(alpha: 0.72),
      builder: (ctx) => Dialog(
        backgroundColor: Colors.transparent,
        child: Container(
          width:   340,
          padding: const EdgeInsets.all(28),
          decoration: BoxDecoration(
            color:        _kSurface.withValues(alpha: 0.96),
            borderRadius: BorderRadius.circular(22),
            border:       Border.all(
              color: isDanger
                  ? Colors.redAccent.withValues(alpha: 0.35)
                  : _kBlue.withValues(alpha: 0.30),
              width: 1.5,
            ),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                isDanger
                    ? Icons.warning_amber_rounded
                    : Icons.help_outline_rounded,
                color: isDanger ? Colors.redAccent : _kBlue,
                size:  36,
              ),
              const SizedBox(height: 14),
              Text(
                title,
                style: GoogleFonts.orbitron(
                  color:      Colors.white,
                  fontSize:   14,
                  fontWeight: FontWeight.bold,
                ),
              ),
              const SizedBox(height: 10),
              Text(
                message,
                style: GoogleFonts.inter(
                  color:    Colors.white60,
                  fontSize: 12,
                  height:   1.5,
                ),
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 22),
              Row(children: [
                Expanded(
                  child: OutlinedButton(
                    style: OutlinedButton.styleFrom(
                      foregroundColor: Colors.white54,
                      side: const BorderSide(color: _kBorder),
                      shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(10)),
                    ),
                    onPressed: () => Navigator.pop(ctx, false),
                    child: Text('CANCEL',
                        style: GoogleFonts.inter(fontSize: 12)),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: ElevatedButton(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: confirmColor,
                      shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(10)),
                    ),
                    onPressed: () => Navigator.pop(ctx, true),
                    child: Text(
                      confirmLabel,
                      style: GoogleFonts.orbitron(
                        fontSize:   10,
                        fontWeight: FontWeight.bold,
                        color:      Colors.white,
                      ),
                    ),
                  ),
                ),
              ]),
            ],
          ),
        ),
      ),
    );
    return result ?? false;
  }

  void _showSnack(String msg, Color bg) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content:          Text(msg,
          style: GoogleFonts.inter(color: Colors.white, fontSize: 13)),
      backgroundColor:  bg,
      behavior:         SnackBarBehavior.floating,
      shape:            RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12)),
      margin:           const EdgeInsets.all(16),
      duration:         const Duration(seconds: 3),
    ));
  }

  String _formatDate(DateTime dt) {
    const months = [
      'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
      'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
    ];
    return '${months[dt.month - 1]} ${dt.day}, ${dt.year}';
  }
}
