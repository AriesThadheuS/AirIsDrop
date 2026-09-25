import 'dart:async';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../core/services/auth_service.dart';
import '../core/diagnostics/system_verifier.dart';
import 'screens/sender_screen.dart';
import 'screens/receiver_screen.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// AirIsDropMainScreen — Authenticated Dashboard Shell (SEND / RECEIVE)
/// ─────────────────────────────────────────────────────────────────────────────
class AirIsDropMainScreen extends StatefulWidget {
  const AirIsDropMainScreen({super.key});

  @override
  State<AirIsDropMainScreen> createState() => _AirIsDropMainScreenState();
}

class _AirIsDropMainScreenState extends State<AirIsDropMainScreen> {
  int _currentIndex = 0;
  final _authSvc = AuthService();
  bool _isLoggingOut = false;

  @override
  void initState() {
    super.initState();
    // Refresh GPS location each time the main dashboard is opened
    _authSvc.syncWithLocation();
  }

  Future<void> _onLogout() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: const Color(0xFF121722),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18), side: const BorderSide(color: Color(0xFF00F0FF))),
        title: Text('LOGOUT', style: GoogleFonts.orbitron(color: Colors.white, fontSize: 14, fontWeight: FontWeight.bold)),
        content: Text('Sign out and erase your local session?', style: GoogleFonts.inter(color: Colors.white70, fontSize: 13)),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('CANCEL', style: TextStyle(color: Colors.white54)),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: const Color(0xFF00F0FF), foregroundColor: Colors.black),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('LOGOUT'),
          ),
        ],
      ),
    );

    if (confirmed != true) return;

    setState(() => _isLoggingOut = true);
    try {
      await _authSvc.signOut();
      // AuthGate StreamBuilder will automatically route to LoginScreen
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(backgroundColor: Colors.redAccent, content: Text('Logout failed: $e')),
        );
      }
    } finally {
      if (mounted) setState(() => _isLoggingOut = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDesktop = MediaQuery.of(context).size.width >= 800.0;
    final user = FirebaseAuth.instance.currentUser;

    return Scaffold(
      backgroundColor: const Color(0xFF0B0E14),
      appBar: AppBar(
        backgroundColor: const Color(0xFF121722).withValues(alpha: 0.95),
        elevation: 0,
        title: Row(
          children: [
            ClipRRect(
              borderRadius: BorderRadius.circular(8),
              child: Image.asset(
                'assets/logo.png',
                width: 30,
                height: 30,
                errorBuilder: (context, error, stackTrace) => const Icon(Icons.back_hand_rounded, color: Color(0xFF00F0FF), size: 28),
              ),
            ),
            const SizedBox(width: 10),
            Text(
              'AirIsDrop',
              style: GoogleFonts.orbitron(color: Colors.white, fontWeight: FontWeight.bold, fontSize: isDesktop ? 18 : 16, letterSpacing: 1.2),
            ),
            const SizedBox(width: 8),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
              decoration: BoxDecoration(
                color: const Color(0xFF00FF66).withValues(alpha: 0.15),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: const Color(0xFF00FF66).withValues(alpha: 0.5)),
              ),
              child: Text('EPHEMERAL', style: GoogleFonts.firaCode(color: const Color(0xFF00FF66), fontSize: 9, fontWeight: FontWeight.bold)),
            ),
          ],
        ),
        actions: [
          if (isDesktop) ...[
            _navActionButton(index: 0, icon: Icons.send_rounded,          label: 'SEND',    accentColor: const Color(0xFF00F0FF)),
            const SizedBox(width: 4),
            _navActionButton(index: 1, icon: Icons.file_download_rounded, label: 'RECEIVE', accentColor: const Color(0xFF7000FF)),
            const SizedBox(width: 8),
          ],
          // User info & Logout
          if (user != null) ...[
            Center(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 6),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                  decoration: BoxDecoration(
                    color: const Color(0xFF1A2130),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: Colors.white12),
                  ),
                  child: Row(
                    children: [
                      const Icon(Icons.person_rounded, color: Color(0xFF00F0FF), size: 14),
                      const SizedBox(width: 5),
                      Text(
                        user.email?.split('@').first ?? user.uid.substring(0, 8),
                        style: GoogleFonts.inter(color: Colors.white, fontSize: 11, fontWeight: FontWeight.bold),
                      ),
                    ],
                  ),
                ),
              ),
            ),
            IconButton(
              icon: _isLoggingOut
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.redAccent))
                  : const Icon(Icons.logout_rounded, color: Colors.redAccent, size: 22),
              tooltip: 'Logout',
              onPressed: _isLoggingOut ? null : _onLogout,
            ),
            const SizedBox(width: 4),
          ],
        ],
      ),

      body: IndexedStack(
        index: _currentIndex,
        children: const [
          SenderScreen(),
          ReceiverScreen(),
        ],
      ),

      floatingActionButton: const SystemDiagnosticHudWidget(),

      bottomNavigationBar: isDesktop
          ? null
          : BottomNavigationBar(
              currentIndex: _currentIndex,
              onTap: (i) => setState(() => _currentIndex = i),
              backgroundColor: const Color(0xFF121722).withValues(alpha: 0.97),
              selectedItemColor: _currentIndex == 0 ? const Color(0xFF00F0FF) : const Color(0xFF7000FF),
              unselectedItemColor: Colors.grey,
              selectedLabelStyle: GoogleFonts.inter(fontWeight: FontWeight.bold, fontSize: 11),
              unselectedLabelStyle: GoogleFonts.inter(fontSize: 10),
              items: const [
                BottomNavigationBarItem(icon: Icon(Icons.send_rounded), label: 'Send'),
                BottomNavigationBarItem(icon: Icon(Icons.file_download_rounded), label: 'Receive'),
              ],
            ),
    );
  }

  Widget _navActionButton({
    required int index,
    required IconData icon,
    required String label,
    required Color accentColor,
  }) {
    final selected = _currentIndex == index;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 200),
        decoration: BoxDecoration(
          color: selected ? accentColor.withValues(alpha: 0.18) : Colors.transparent,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: selected ? accentColor : accentColor.withValues(alpha: 0.25)),
        ),
        child: TextButton.icon(
          style: TextButton.styleFrom(
            foregroundColor: selected ? accentColor : Colors.white54,
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
          ),
          onPressed: () => setState(() => _currentIndex = index),
          icon: Icon(icon, size: 16),
          label: Text(label, style: GoogleFonts.orbitron(fontSize: 11, fontWeight: FontWeight.bold)),
        ),
      ),
    );
  }
}
