# Design System & UI Specification — AirIsDrop

## 1. Visual Hierarchy & Cyberpunk Palette

AirIsDrop incorporates a high-contrast, futuristic dark cyberpunk theme designed to wow users while prioritizing legibility and visual precision.

### Color Tokens

| Token Name | Hex Code | Purpose / Usage |
| :--- | :--- | :--- |
| **Canvas Background** | `#0B0E14` | Main application backdrop |
| **Surface Container** | `#121722` | Card containers, dialogs, and modal frames |
| **Surface Accent** | `#1A2130` | Input fields, code badges, and code blocks |
| **Primary Cyan Accent** | `#00F0FF` | Active highlights, Sender accents, primary lasers |
| **Primary Purple Accent**| `#7000FF` | Primary action buttons, Receiver highlights |
| **Success Green** | `#00FF66` | Verified biometric match, active download, ready state |
| **Warning / Urgent Red** | `#FF3366` | Session expiration, biometric key mismatch, low light |
| **Disabled Surface** | `#2A2E3D` | Inactive/locked action buttons |
| **Disabled Text** | `#FFFFFF54` | Secondary labels, inactive state text |

---

## 2. Typography & Fonts

* **Header / HUD Titles**: `GoogleFonts.orbitron` (Bold, uppercase, letter-spacing 1.2px).
* **Body / Instructions**: `GoogleFonts.inter` (Clean sans-serif for high readability).
* **Session IDs & Hashes**: `GoogleFonts.firaCode` (Monospace for Session IDs e.g. `AIR_XYZ123` and SHA-256 digests).

---

## 3. Viewfinder & Interactive Overlay HUD

### Viewfinder Elements
1. **Laser Line Animation**: Animated continuous vertical laser scan (`GPayViewfinderOverlayPainter`) moving smoothly up and down the viewfinder cutout.
2. **Dynamic Corner Reticles**: Corner brackets that transition smoothly:
   - Cyan (`#00F0FF`) / Purple (`#7000FF`): Idle scanning state.
   - Green (`#00FF66`): Hand detected and locked.
   - Red (`#FF3366`): Hand warning / unstable landmark state.
3. **Anatomical Skeleton Overlay**: Real-time 21-point hand skeleton (`HandLandmarkPainter`) with pulsing joint nodes, palm anchor triangle (Landmarks 0, 5, 17), and coordinate telemetry indicators.

---

## 4. Responsive Layout & Viewport Alignment

* **Desktop Layout** (`width >= 800px`): Centered glassmorphic card container with maximum width constraints (`480px` - `620px`) and top navigation action bar.
* **Mobile Layout** (`width < 800px`): Edge-to-edge camera viewport with anchored top telemetry header and bottom control bar.
