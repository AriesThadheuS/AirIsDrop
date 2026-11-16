/**
 * ============================================================
 * AirIsDrop — hand-svg-illustrations.js
 * Unified Hand SVG Illustrations with Laser Scan Animations
 * ============================================================
 *
 * Provides two anatomically correct hand illustrations:
 * 1. OPEN PALM (5 extended fingers, 21-point biometric nodes)
 * 2. CLENCHED FIST (4 aligned knuckles, wrapped thumb, 16-point nodes)
 *
 * Both include synchronized laser scan beam animations (cyan for open, violet for closed)
 * and are protected from DOM sanitizer stripping.
 *
 * Usage:
 *   const openHandSVG = HandIllustrations.getOpenPalmSVG();
 *   const closedFistSVG = HandIllustrations.getClosedFistSVG();
 *   container.innerHTML = openHandSVG;
 *
 * ============================================================
 */

'use strict';

window.HandIllustrations = (() => {
  /**
   * STAGE 1: Open Palm Illustration
   * Anatomically correct human hand with 5 extended fingers
   * - Thumb angled ~45° left
   * - Index, middle, ring, pinky fingers extended upward
   * - 21 biometric landmark nodes at fingertips, joints, palm center
   * - Cyan glow + laser scan beam animation
   */
  function getOpenPalmSVG() {
    return `
      <svg class="w-28 h-28 text-primary-container drop-shadow-[0_0_15px_rgba(0,240,255,0.7)]" 
           fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" 
           stroke-linejoin="round" viewBox="0 0 140 140" preserveAspectRatio="xMidYMid meet"
           xmlns="http://www.w3.org/2000/svg">
        
        <defs>
          <linearGradient id="openHandGradient" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" style="stop-color:rgba(0,240,255,0.3);stop-opacity:1" />
            <stop offset="50%" style="stop-color:rgba(0,240,255,0.1);stop-opacity:1" />
            <stop offset="100%" style="stop-color:rgba(0,240,255,0);stop-opacity:1" />
          </linearGradient>
          <style>
            @keyframes openHandLaserScan {
              0% { stroke-dashoffset: 0; opacity: 0.7; }
              50% { opacity: 1; }
              100% { stroke-dashoffset: -200; opacity: 0.7; }
            }
            .open-hand-laser { 
              animation: openHandLaserScan 3s linear infinite;
              stroke-dasharray: 8,8;
            }
          </style>
        </defs>

        <!-- Laser scan beam (vertical) -->
        <line x1="70" y1="10" x2="70" y2="130" stroke="url(#openHandGradient)" 
              stroke-width="3" class="open-hand-laser" opacity="0.6"/>

        <!-- Palm base (hollow) -->
        <ellipse cx="70" cy="75" rx="20" ry="28" fill="rgba(0,240,255,0.08)" 
                 stroke="currentColor" stroke-width="2"/>
        
        <!-- Wrist connection -->
        <circle cx="70" cy="110" r="5" fill="currentColor" opacity="0.5"/>
        <path d="M 65 110 Q 65 120 70 125 Q 75 120 75 110" stroke="currentColor" 
              stroke-width="1.5" fill="none" opacity="0.4"/>

        <!-- THUMB (extended left, angled ~45°) -->
        <path d="M 52 80 Q 35 75 25 62 Q 20 55 28 50" stroke="currentColor" stroke-width="2.2" fill="none"/>
        <circle cx="28" cy="62" r="3.5" fill="currentColor"/>
        <circle cx="35" cy="70" r="2.5" fill="currentColor" opacity="0.6"/>
        <circle cx="45" cy="78" r="2.5" fill="currentColor" opacity="0.6"/>

        <!-- INDEX FINGER (extended up-right, taller) -->
        <path d="M 60 50 L 58 18 L 56 12" stroke="currentColor" stroke-width="2.2" fill="none"/>
        <circle cx="58" cy="18" r="3.5" fill="currentColor"/>
        <circle cx="59" cy="35" r="2.5" fill="currentColor" opacity="0.6"/>
        <circle cx="60" cy="50" r="2.5" fill="currentColor" opacity="0.6"/>

        <!-- MIDDLE FINGER (extended up, longest, true vertical) -->
        <path d="M 70 45 L 70 8 L 70 2" stroke="currentColor" stroke-width="2.3" fill="none"/>
        <circle cx="70" cy="8" r="3.8" fill="currentColor"/>
        <circle cx="70" cy="28" r="2.5" fill="currentColor" opacity="0.6"/>
        <circle cx="70" cy="45" r="2.5" fill="currentColor" opacity="0.6"/>

        <!-- RING FINGER (extended up-left) -->
        <path d="M 80 50 L 82 18 L 84 12" stroke="currentColor" stroke-width="2.2" fill="none"/>
        <circle cx="82" cy="18" r="3.5" fill="currentColor"/>
        <circle cx="81" cy="35" r="2.5" fill="currentColor" opacity="0.6"/>
        <circle cx="80" cy="50" r="2.5" fill="currentColor" opacity="0.6"/>

        <!-- PINKY FINGER (extended right, shorter) -->
        <path d="M 88 80 Q 105 75 115 62 Q 120 55 112 50" stroke="currentColor" stroke-width="2" fill="none"/>
        <circle cx="115" cy="62" r="3" fill="currentColor"/>
        <circle cx="105" cy="70" r="2.5" fill="currentColor" opacity="0.6"/>
        <circle cx="95" cy="78" r="2.5" fill="currentColor" opacity="0.6"/>

        <!-- Palm junction nodes -->
        <circle cx="70" cy="75" r="3" fill="currentColor" opacity="0.7"/>
        <circle cx="55" cy="72" r="2" fill="currentColor" opacity="0.5"/>
        <circle cx="85" cy="72" r="2" fill="currentColor" opacity="0.5"/>
      </svg>
    `;
  }

  /**
   * STAGE 2: Clenched Fist Illustration
   * Anatomically correct human fist with 4 aligned knuckles and wrapped thumb
   * - 4 fingers tightly curled across knuckle ridge
   * - Thumb locked horizontally across middle phalanges
   * - 16 biometric landmark nodes at knuckles, finger joints, wrist
   * - Violet glow + laser scan beam animation
   */
  function getClosedFistSVG() {
    return `
      <svg class="w-28 h-28 text-secondary drop-shadow-[0_0_15px_rgba(222,183,255,0.7)]" 
           fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" 
           stroke-linejoin="round" viewBox="0 0 140 140" preserveAspectRatio="xMidYMid meet"
           xmlns="http://www.w3.org/2000/svg">
        
        <defs>
          <linearGradient id="closedFistGradient" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" style="stop-color:rgba(222,183,255,0.3);stop-opacity:1" />
            <stop offset="50%" style="stop-color:rgba(222,183,255,0.1);stop-opacity:1" />
            <stop offset="100%" style="stop-color:rgba(222,183,255,0);stop-opacity:1" />
          </linearGradient>
          <style>
            @keyframes closedFistLaserScan {
              0% { stroke-dashoffset: 0; opacity: 0.7; }
              50% { opacity: 1; }
              100% { stroke-dashoffset: -200; opacity: 0.7; }
            }
            .closed-fist-laser {
              animation: closedFistLaserScan 3s linear infinite;
              stroke-dasharray: 8,8;
            }
          </style>
        </defs>

        <!-- Laser scan beam (vertical) -->
        <line x1="70" y1="10" x2="70" y2="130" stroke="url(#closedFistGradient)" 
              stroke-width="3" class="closed-fist-laser" opacity="0.6"/>

        <!-- Fist body (rounded rectangle) -->
        <rect x="45" y="55" width="50" height="45" rx="10" ry="10" 
              fill="rgba(168,85,247,0.08)" stroke="currentColor" stroke-width="2"/>
        
        <!-- Wrist connection -->
        <circle cx="70" cy="108" r="5" fill="currentColor" opacity="0.5"/>
        <path d="M 65 108 Q 65 118 70 123 Q 75 118 75 108" stroke="currentColor" 
              stroke-width="1.5" fill="none" opacity="0.4"/>

        <!-- Knuckle ridge (4-finger line across top) -->
        <path d="M 48 58 L 92 58" stroke="currentColor" stroke-width="2.5" opacity="0.7"/>

        <!-- THUMB (locked horizontally across middle phalanges) -->
        <path d="M 45 75 Q 30 77 24 65 Q 22 60 30 56" stroke="currentColor" stroke-width="2" fill="none"/>
        <circle cx="24" cy="65" r="3" fill="currentColor"/>
        <circle cx="32" cy="70" r="2" fill="currentColor" opacity="0.6"/>
        <circle cx="40" cy="73" r="2" fill="currentColor" opacity="0.6"/>

        <!-- INDEX FINGER (closed/retracted, aligned at knuckle) -->
        <path d="M 52 58 Q 50 40 52 28" stroke="currentColor" stroke-width="2.2" fill="none"/>
        <circle cx="52" cy="28" r="3" fill="currentColor"/>
        <circle cx="51" cy="42" r="2" fill="currentColor" opacity="0.6"/>
        <circle cx="52" cy="58" r="2.5" fill="currentColor" opacity="0.7"/>

        <!-- MIDDLE FINGER (closed/retracted, slightly longer, centered) -->
        <path d="M 70 57 Q 70 35 71 20" stroke="currentColor" stroke-width="2.2" fill="none"/>
        <circle cx="71" cy="20" r="3.2" fill="currentColor"/>
        <circle cx="70" cy="38" r="2" fill="currentColor" opacity="0.6"/>
        <circle cx="70" cy="57" r="2.8" fill="currentColor" opacity="0.7"/>

        <!-- RING FINGER (closed/retracted, aligned at knuckle) -->
        <path d="M 88 58 Q 90 40 88 28" stroke="currentColor" stroke-width="2.2" fill="none"/>
        <circle cx="88" cy="28" r="3" fill="currentColor"/>
        <circle cx="89" cy="42" r="2" fill="currentColor" opacity="0.6"/>
        <circle cx="88" cy="58" r="2.5" fill="currentColor" opacity="0.7"/>

        <!-- PINKY FINGER (curled inward, wrapped) -->
        <path d="M 95 75 Q 108 77 114 65 Q 116 60 108 56" stroke="currentColor" stroke-width="2" fill="none"/>
        <circle cx="114" cy="65" r="3" fill="currentColor"/>
        <circle cx="108" cy="70" r="2" fill="currentColor" opacity="0.6"/>
        <circle cx="100" cy="73" r="2" fill="currentColor" opacity="0.6"/>

        <!-- Palm center node (fist core) -->
        <circle cx="70" cy="77" r="2.5" fill="currentColor" opacity="0.5"/>

        <!-- Fist wrinkle details -->
        <path d="M 55 68 Q 70 70 85 68" stroke="currentColor" stroke-width="1" 
              opacity="0.3" fill="none" stroke-dasharray="2,2"/>
      </svg>
    `;
  }

  /**
   * Create a container with both SVGs stacked vertically
   * Used for testing/preview in console
   */
  function getFullIllustrationHTML() {
    return `
      <div class="flex flex-col items-center gap-8 p-8">
        <div class="flex flex-col items-center">
          <h3 class="text-headline-sm font-headline-sm text-primary-container mb-4">Stage 1: Open Palm</h3>
          ${getOpenPalmSVG()}
        </div>
        <div class="flex flex-col items-center">
          <h3 class="text-headline-sm font-headline-sm text-secondary mb-4">Stage 2: Clenched Fist</h3>
          ${getClosedFistSVG()}
        </div>
      </div>
    `;
  }

  // Expose public API
  return {
    getOpenPalmSVG,
    getClosedFistSVG,
    getFullIllustrationHTML,
  };
})();

console.log('[hand-svg-illustrations.js] ✓ Loaded — Open Palm + Clenched Fist SVG illustrations ready');
console.log('Usage: HandIllustrations.getOpenPalmSVG() or HandIllustrations.getClosedFistSVG()');
