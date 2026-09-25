# AirIsDrop — UI/UX & Gesture HUD Specification

## 1. Design System & Theme Tokens
AirIsDrop uses a sleek, futuristic Dark Glassmorphism design system to deliver a high-end cybernetic visual experience.

* **Primary Background**: `#0B0E14` (Deep Space Dark Slate)
* **Secondary Surface**: `#121722` (Glassmorphic Surface Card with 90% opacity)
* **Neon Green Accent (Sender)**: `#00FF87` / `#00FF66` (Grab state active, positive confirmation)
* **Cyber Cyan Accent**: `#00F0FF` (Sender scanning laser, bounding box overlay)
* **Electric Purple Accent (Receiver)**: `#7000FF` (Receiver scanner, proximity indicators)
* **Warning / Alert**: `#FF5555` (Session expiration, error messages)

---

## 2. Layout & Responsiveness
* **Mobile Viewport**: Full-width stacked layout. Camera viewfinder occupies top 45% of screen; control pane occupies remaining viewable area.
* **Desktop Viewport**: Split 60/40 screen layout with max card width bounded to `420px` for optimal readability and focus.

---

## 3. Gesture Viewfinder HUD States
The camera overlay provides real-time visual feedback based on hand positioning and distance:

1. **Red HUD Overlay**: User is out of spatial proximity range (>10m) or camera permissions are uninitialized.
2. **Yellow Laser / Bounding Box**: Hand detected in frame; positioning needed to satisfy ratio thresholds ($R_{\text{curl}}$).
3. **Green Glow Overlay**: Gesture recognized (`PARTIAL_CLOSE_GRAB` for Sender or `OPEN_PALM_RELEASE` for Receiver); state locked and action triggered.
