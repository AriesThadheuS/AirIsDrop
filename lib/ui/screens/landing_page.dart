import '../widgets/glass_container.dart';
import 'package:go_router/go_router.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../../core/router/app_router.dart';
import '../../core/services/theme_service.dart';
import 'login_screen.dart';
import 'signup_screen.dart';
import '../main_screen.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// Cinematic Product Landing Page — Apple & Vercel Inspired Aesthetics
/// Humanized Copywriting, Bento Grid Layout & Electric Light Blue Accent
/// ─────────────────────────────────────────────────────────────────────────────
class ProductLandingPage extends StatefulWidget {
  const ProductLandingPage({super.key});

  @override
  State<ProductLandingPage> createState() => _ProductLandingPageState();
}

class _ProductLandingPageState extends State<ProductLandingPage> {
  final _theme = ThemeService();
  bool _showPaymentModal = false;
  String _selectedPlan = 'monthly';

  @override
  void initState() {
    super.initState();
    _theme.addListener(_onThemeChanged);
  }

  @override
  void dispose() {
    _theme.removeListener(_onThemeChanged);
    super.dispose();
  }

  void _onThemeChanged() {
    if (mounted) setState(() {});
  }

  void _openAuthScreen(Widget screen) {
    Navigator.push(
      context,
      MaterialPageRoute(builder: (context) => screen),
    );
  }

  void _openPaymentModal(String plan) {
    // Auth guard: Pro upgrade requires a logged-in session
    if (!AuthGuard.check(context)) return;
    setState(() {
      _selectedPlan = plan;
      _showPaymentModal = true;
    });
  }

  @override
  Widget build(BuildContext context) {
    final isDark = _theme.isDarkMode;
    final size = MediaQuery.of(context).size;
    final isDesktop = size.width >= 900;
    final user = FirebaseAuth.instance.currentUser;

    return Scaffold(
      backgroundColor: _theme.bgPrimary,
      body: Stack(
        children: [
          // Background ambient gradient glow
          Positioned(
            top: -160,
            left: size.width * 0.25,
            child: Container(
              width: 520,
              height: 520,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                gradient: RadialGradient(
                  colors: [
                    _theme.accentBlue.withOpacity( isDark ? 0.15 : 0.08),
                    Colors.transparent,
                  ],
                ),
              ),
            ),
          ),

          // Scrollable Landing Page
          SingleChildScrollView(
            child: Column(
              children: [
                // 1. Cinematic Sticky Navigation Bar
                _buildNavBar(context, user, isDesktop),

                const SizedBox(height: 40),

                // 2. Hero Section
                _buildHeroSection(context, user, isDesktop),

                const SizedBox(height: 70),

                // 3. Bento Box Feature Grid
                _buildBentoGrid(context, isDesktop),

                const SizedBox(height: 90),

                // 4. Transparent Pricing Section
                _buildPricingSection(context, isDesktop),

                const SizedBox(height: 90),

                // 5. Footer Section
                _buildFooter(context),
              ],
            ),
          ),

          // Pro Payment Modal Overlay
          if (_showPaymentModal) _buildPaymentModalOverlay(context),
        ],
      ),
    );
  }

  // ── 1. Cinematic Sticky Top Navigation Bar ─────────────────────────────────
  Widget _buildNavBar(BuildContext context, User? user, bool isDesktop) {
    return Container(
      padding: EdgeInsets.symmetric(
        horizontal: isDesktop ? 80 : 20,
        vertical: 18,
      ),
      decoration: BoxDecoration(
        color: _theme.bgSurface.withOpacity( 0.90),
        border: Border(bottom: BorderSide(color: _theme.border)),
      ),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          // Left: Brand Logo & Title
          InkWell(
            onTap: () {},
            borderRadius: BorderRadius.circular(10),
            child: Row(
              children: [
                ClipRRect(
                  borderRadius: BorderRadius.circular(10),
                  child: Image.asset(
                    'assets/images/logo.png',
                    width: 36,
                    height: 36,
                    errorBuilder: (ctx, err, stack) => Icon(
                      Icons.back_hand_rounded,
                      color: _theme.accentBlue,
                      size: 32,
                    ),
                  ),
                ),
                const SizedBox(width: 12),
                Text(
                  'AirIsDrop',
                  style: GoogleFonts.inter(
                    fontSize: 20,
                    fontWeight: FontWeight.w800,
                    color: _theme.textPrimary,
                    letterSpacing: -0.5,
                  ),
                ),
                const SizedBox(width: 8),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                  decoration: BoxDecoration(
                    color: _theme.accentBlue.withOpacity( 0.12),
                    borderRadius: BorderRadius.circular(6),
                    border: Border.all(color: _theme.accentBlue.withOpacity( 0.3)),
                  ),
                  child: Text(
                    'SPATIAL v2.0',
                    style: GoogleFonts.firaCode(
                      fontSize: 9,
                      fontWeight: FontWeight.bold,
                      color: _theme.accentBlue,
                    ),
                  ),
                ),
              ],
            ),
          ),

          // Right: Theme Toggle + Login + Sign Up
          Row(
            children: [
              // 1. Theme Toggle Icon (Sun / Moon)
              IconButton(
                onPressed: () => _theme.toggleTheme(),
                icon: Icon(
                  _theme.isDarkMode ? Icons.wb_sunny_rounded : Icons.nightlight_round,
                  color: _theme.accentBlue,
                  size: 22,
                ),
                tooltip: _theme.isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode',
              ),
              const SizedBox(width: 12),

              if (user != null) ...[
                ElevatedButton.icon(
                  style: ElevatedButton.styleFrom(
                    backgroundColor: _theme.accentBlue,
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(horizontal: 22, vertical: 14),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                    elevation: 0,
                  ),
                  onPressed: () {
                    Navigator.push(
                      context,
                      MaterialPageRoute(builder: (ctx) => const AirIsDropMainScreen()),
                    );
                  },
                  icon: const Icon(Icons.bolt_rounded, size: 18),
                  label: Text(
                    'OPEN WORKSPACE',
                    style: GoogleFonts.inter(fontWeight: FontWeight.w700, fontSize: 13),
                  ),
                ),
              ] else ...[
                // 2. "Login" Button (Ghost / Outlined Style)
                OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    foregroundColor: _theme.textPrimary,
                    side: BorderSide(color: _theme.border, width: 1.2),
                    padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                  ),
                  onPressed: () => _openAuthScreen(const LoginScreen()),
                  child: Text(
                    'Login',
                    style: GoogleFonts.inter(
                      fontWeight: FontWeight.w600,
                      fontSize: 14,
                    ),
                  ),
                ),
                const SizedBox(width: 10),

                // 3. "Sign Up" Button (Solid Light Blue with White text)
                ElevatedButton(
                  style: ElevatedButton.styleFrom(
                    backgroundColor: _theme.accentBlue,
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(horizontal: 22, vertical: 14),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                    elevation: 0,
                  ),
                  onPressed: () => _openAuthScreen(const SignupScreen()),
                  child: Text(
                    'Sign Up',
                    style: GoogleFonts.inter(fontWeight: FontWeight.w700, fontSize: 14),
                  ),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }

  // ── 2. Hero Section ─────────────────────────────────────────────────────────
  Widget _buildHeroSection(BuildContext context, User? user, bool isDesktop) {
    return Container(
      padding: EdgeInsets.symmetric(
        horizontal: isDesktop ? 120 : 24,
        vertical: 40,
      ),
      child: Column(
        children: [
          // Glowing Tag Badge
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
            decoration: BoxDecoration(
              color: _theme.accentBlue.withOpacity( 0.1),
              borderRadius: BorderRadius.circular(20),
              border: Border.all(color: _theme.accentBlue.withOpacity( 0.3)),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.auto_awesome_rounded, color: _theme.accentBlue, size: 16),
                const SizedBox(width: 8),
                Text(
                  'Next-Gen Ephemeral File Transfer',
                  style: GoogleFonts.inter(
                    color: _theme.accentBlue,
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 24),

          // Headline
          Text(
            'Move files with a wave. Literally.',
            textAlign: TextAlign.center,
            style: GoogleFonts.inter(
              fontSize: isDesktop ? 54 : 32,
              fontWeight: FontWeight.w900,
              color: _theme.textPrimary,
              height: 1.15,
              letterSpacing: -1.5,
            ),
          ),
          const SizedBox(height: 20),

          // Sub-headline
          ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 720),
            child: Text(
              'Experience the magic of spatial transfers. No PINs, no cables, no trace. Just grab your data, move your hand, and drop it anywhere.',
              textAlign: TextAlign.center,
              style: GoogleFonts.inter(
                fontSize: isDesktop ? 18 : 15,
                color: _theme.textSecondary,
                height: 1.6,
                fontWeight: FontWeight.w400,
              ),
            ),
          ),
          const SizedBox(height: 36),

          // Hero CTA Buttons
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              ElevatedButton(
                style: ElevatedButton.styleFrom(
                  backgroundColor: _theme.accentBlue,
                  foregroundColor: Colors.white,
                  padding: const EdgeInsets.symmetric(horizontal: 36, vertical: 20),
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                  elevation: 8,
                  shadowColor: _theme.accentBlue.withOpacity( 0.4),
                ),
                onPressed: () {
                  if (user != null) {
                    Navigator.push(
                      context,
                      MaterialPageRoute(builder: (ctx) => const AirIsDropMainScreen()),
                    );
                  } else {
                    _openAuthScreen(const SignupScreen());
                  }
                },
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      'Start Transferring for Free',
                      style: GoogleFonts.inter(fontWeight: FontWeight.w700, fontSize: 15),
                    ),
                    const SizedBox(width: 8),
                    const Icon(Icons.arrow_forward_rounded, size: 18),
                  ],
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  // ── 3. Bento Box Style Feature Grid ─────────────────────────────────────────
  Widget _buildBentoGrid(BuildContext context, bool isDesktop) {
    return Padding(
      padding: EdgeInsets.symmetric(horizontal: isDesktop ? 100 : 20),
      child: Column(
        children: [
          Text(
            'BUILT FOR SPEED & SIMPLICITY',
            style: GoogleFonts.inter(
              fontSize: 13,
              fontWeight: FontWeight.w800,
              color: _theme.accentBlue,
              letterSpacing: 2.0,
            ),
          ),
          const SizedBox(height: 12),
          Text(
            'How Spatial Transfer Works',
            style: GoogleFonts.inter(
              fontSize: isDesktop ? 32 : 22,
              fontWeight: FontWeight.w800,
              color: _theme.textPrimary,
              letterSpacing: -0.5,
            ),
          ),
          const SizedBox(height: 44),

          // Bento Grid Layout (2x2 Grid)
          Wrap(
            spacing: 24,
            runSpacing: 24,
            alignment: WrapAlignment.center,
            children: [
              _bentoCard(
                icon: Icons.graphic_eq_rounded,
                title: 'Invisible Connection',
                description: 'We use ultrasonic sound waves to pair your devices instantly. You won\'t hear a thing, but your files will feel it.',
                isDesktop: isDesktop,
              ),
              _bentoCard(
                icon: Icons.front_hand_rounded,
                title: 'Grab & Drop',
                description: 'Your webcam tracks your hand. Pinch to grab your files, pan across your screen, and release to drop them onto another device.',
                isDesktop: isDesktop,
              ),
              _bentoCard(
                icon: Icons.shield_outlined,
                title: 'Zero Trace Left Behind',
                description: 'Once your file lands, we wipe it from our servers instantly. Total privacy, built by default.',
                isDesktop: isDesktop,
              ),
              _bentoCard(
                icon: Icons.workspace_premium_rounded,
                title: 'Go Pro for Heavy Lifting',
                description: 'Send up to 1GB for free. Need more? Upgrade to AirIsDrop Pro for seamless, massive spatial transfers.',
                isDesktop: isDesktop,
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _bentoCard({
    required IconData icon,
    required String title,
    required String description,
    required bool isDesktop,
  }) {
    return Container(
      width: isDesktop ? 440 : double.infinity,
      padding: const EdgeInsets.all(32),
      decoration: BoxDecoration(
        color: _theme.bgCard,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: _theme.border, width: 1.2),
        boxShadow: [
          BoxShadow(
            color: _theme.cardGlow,
            blurRadius: 20,
            spreadRadius: 2,
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: _theme.accentBlue.withOpacity( 0.12),
              borderRadius: BorderRadius.circular(14),
            ),
            child: Icon(icon, color: _theme.accentBlue, size: 28),
          ),
          const SizedBox(height: 22),
          Text(
            title,
            style: GoogleFonts.inter(
              fontSize: 19,
              fontWeight: FontWeight.w800,
              color: _theme.textPrimary,
              letterSpacing: -0.3,
            ),
          ),
          const SizedBox(height: 10),
          Text(
            description,
            style: GoogleFonts.inter(
              fontSize: 14,
              color: _theme.textSecondary,
              height: 1.6,
              fontWeight: FontWeight.w400,
            ),
          ),
        ],
      ),
    );
  }

  // ── 4. Transparent Pricing Section ──────────────────────────────────────────
  Widget _buildPricingSection(BuildContext context, bool isDesktop) {
    return Container(
      padding: EdgeInsets.symmetric(horizontal: isDesktop ? 100 : 20),
      child: Column(
        children: [
          Text(
            'PRICING',
            style: GoogleFonts.inter(
              fontSize: 13,
              fontWeight: FontWeight.w800,
              color: _theme.accentBlue,
              letterSpacing: 2.0,
            ),
          ),
          const SizedBox(height: 12),
          Text(
            'Free for daily transfers. Pro for heavy duty.',
            style: GoogleFonts.inter(
              fontSize: isDesktop ? 30 : 22,
              fontWeight: FontWeight.w800,
              color: _theme.textPrimary,
              letterSpacing: -0.5,
            ),
          ),
          const SizedBox(height: 44),

          Wrap(
            spacing: 24,
            runSpacing: 24,
            alignment: WrapAlignment.center,
            children: [
              // Free Starter Card
              Container(
                width: 340,
                padding: const EdgeInsets.all(32),
                decoration: BoxDecoration(
                  color: _theme.bgCard,
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(color: _theme.border),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('STARTER', style: GoogleFonts.inter(color: _theme.textSecondary, fontSize: 12, fontWeight: FontWeight.w700)),
                    const SizedBox(height: 12),
                    Text('Free', style: GoogleFonts.inter(fontSize: 36, fontWeight: FontWeight.w900, color: _theme.textPrimary)),
                    const SizedBox(height: 8),
                    Text('Perfect for everyday document & image sharing', style: GoogleFonts.inter(fontSize: 13, color: _theme.textSecondary)),
                    const Divider(height: 36),
                    _featureRow('Transfer up to 1GB per session'),
                    _featureRow('Ultrasonic + Vision AI handshake'),
                    _featureRow('End-to-End Ephemeral Encryption'),
                    const SizedBox(height: 28),
                    SizedBox(
                      width: double.infinity,
                      child: OutlinedButton(
                        style: OutlinedButton.styleFrom(
                          foregroundColor: _theme.textPrimary,
                          side: BorderSide(color: _theme.border, width: 1.2),
                          padding: const EdgeInsets.symmetric(vertical: 16),
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                        ),
                        onPressed: () => _openAuthScreen(const SignupScreen()),
                        child: Text('Get Started Free', style: GoogleFonts.inter(fontWeight: FontWeight.w700, fontSize: 13)),
                      ),
                    ),
                  ],
                ),
              ),

              // Pro Monthly Card
              Container(
                width: 340,
                padding: const EdgeInsets.all(32),
                decoration: BoxDecoration(
                  color: _theme.bgSurface,
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(color: _theme.accentBlue, width: 2),
                  boxShadow: [
                    BoxShadow(color: _theme.accentBlue.withOpacity( 0.22), blurRadius: 28),
                  ],
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text('PRO MONTHLY', style: GoogleFonts.inter(color: _theme.accentBlue, fontSize: 12, fontWeight: FontWeight.w800)),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                          decoration: BoxDecoration(color: _theme.accentBlue, borderRadius: BorderRadius.circular(6)),
                          child: Text('MOST POPULAR', style: GoogleFonts.inter(color: Colors.white, fontSize: 9, fontWeight: FontWeight.w800)),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.baseline,
                      textBaseline: TextBaseline.alphabetic,
                      children: [
                        Text('₹100', style: GoogleFonts.inter(fontSize: 36, fontWeight: FontWeight.w900, color: _theme.textPrimary)),
                        Text(' / month', style: GoogleFonts.inter(fontSize: 14, color: _theme.textSecondary)),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Text('Unlimited high-volume spatial transfers', style: GoogleFonts.inter(fontSize: 13, color: _theme.textSecondary)),
                    const Divider(height: 36),
                    _featureRow('Unlimited file sizes (> 1GB)'),
                    _featureRow('Priority acoustic channel bandwidth'),
                    _featureRow('Razorpay / Stripe UPI & Cards'),
                    const SizedBox(height: 28),
                    SizedBox(
                      width: double.infinity,
                      child: ElevatedButton(
                        style: ElevatedButton.styleFrom(
                          backgroundColor: _theme.accentBlue,
                          foregroundColor: Colors.white,
                          padding: const EdgeInsets.symmetric(vertical: 16),
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                          elevation: 0,
                        ),
                        onPressed: () => _openPaymentModal('monthly'),
                        child: Text('Upgrade to Pro', style: GoogleFonts.inter(fontWeight: FontWeight.w800, fontSize: 13)),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _featureRow(String text) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Row(
        children: [
          Icon(Icons.check_circle_rounded, color: _theme.accentBlue, size: 18),
          const SizedBox(width: 10),
          Expanded(
            child: Text(text, style: GoogleFonts.inter(fontSize: 13, color: _theme.textPrimary, fontWeight: FontWeight.w500)),
          ),
        ],
      ),
    );
  }

  // ── 5. Payment Modal Overlay ────────────────────────────────────────────────
  Widget _buildPaymentModalOverlay(BuildContext context) {
    final amount = _selectedPlan == 'monthly' ? '₹100' : '₹1100';

    return Positioned.fill(
      child: Container(
        color: Colors.black.withOpacity( 0.75),
        child: Center(
          child: Container(
            width: 420,
            padding: const EdgeInsets.all(28),
            decoration: BoxDecoration(
              color: _theme.bgSurface,
              borderRadius: BorderRadius.circular(20),
              border: Border.all(color: _theme.accentBlue, width: 1.5),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Row(
                      children: [
                        Icon(Icons.payment_rounded, color: _theme.accentBlue, size: 24),
                        const SizedBox(width: 10),
                        Text('Razorpay Checkout', style: GoogleFonts.inter(fontSize: 15, fontWeight: FontWeight.bold, color: _theme.textPrimary)),
                      ],
                    ),
                    IconButton(
                      icon: const Icon(Icons.close, color: Colors.grey),
                      onPressed: () => setState(() => _showPaymentModal = false),
                    ),
                  ],
                ),
                const Divider(height: 24),
                Text('AirIsDrop Pro Upgrade', style: GoogleFonts.inter(fontSize: 13, fontWeight: FontWeight.bold, color: _theme.textPrimary)),
                const SizedBox(height: 6),
                Text('Total Amount: $amount', style: GoogleFonts.inter(fontSize: 24, fontWeight: FontWeight.w900, color: _theme.accentBlue)),
                const SizedBox(height: 20),

                Text('SELECT PAYMENT METHOD', style: GoogleFonts.inter(fontSize: 11, color: _theme.textSecondary, fontWeight: FontWeight.bold)),
                const SizedBox(height: 10),

                _paymentOption(Icons.account_balance_wallet_rounded, 'UPI (GPay / PhonePe / Paytm)'),
                _paymentOption(Icons.credit_card_rounded, 'Credit / Debit Card'),

                const SizedBox(height: 24),
                SizedBox(
                  width: double.infinity,
                  child: ElevatedButton(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: _theme.accentBlue,
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(vertical: 16),
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                    ),
                    onPressed: () {
                      // Guard: must be authenticated before completing payment
                      if (!AuthGuard.check(context)) return;
                      setState(() => _showPaymentModal = false);
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(
                          backgroundColor: _theme.accentBlue,
                          content: Text('Payment Successful! Pro Tier Activated.', style: GoogleFonts.inter(color: Colors.white, fontWeight: FontWeight.bold)),
                        ),
                      );
                      context.go('/profile');
                    },
                    child: Text('PAY $amount NOW', style: GoogleFonts.inter(fontWeight: FontWeight.bold, fontSize: 13)),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _paymentOption(IconData icon, String title) {
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: _theme.bgCard,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: _theme.border),
      ),
      child: Row(
        children: [
          Icon(icon, color: _theme.accentBlue, size: 18),
          const SizedBox(width: 12),
          Text(title, style: GoogleFonts.inter(fontSize: 12, color: _theme.textPrimary)),
        ],
      ),
    );
  }

  Widget _buildFooter(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 36),
      decoration: BoxDecoration(
        border: Border(top: BorderSide(color: _theme.border)),
      ),
      child: Text(
        '© 2026 AirIsDrop Inc. Spatial Transfer Platform. Pure Vision AI & Ultrasonic Acoustics.',
        textAlign: TextAlign.center,
        style: GoogleFonts.inter(fontSize: 12, color: _theme.textSecondary),
      ),
    );
  }
}
// GLASS: frosted card (0x1AFFFFFF) + backdrop blur 10px
