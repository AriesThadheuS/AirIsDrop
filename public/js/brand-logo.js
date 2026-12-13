/**
 * public/js/brand-logo.js
 * AirIsDrop — Shared brand logo component.
 *
 * Renders the canonical AirIsDrop logotype:
 *   "Air" in white (#FFFFFF)
 *   "is"  in blue  (#3B82F6)
 *   "Drop" in cyan (#00D2FF)
 *   with a fingerprint-signal mark above the wordmark
 *
 * Also exports buildLogoSVG() so other modules can produce a standalone SVG
 * string without injecting into the DOM.
 *
 * Usage:
 *   <!-- auto-mount on elements with data-brand-logo -->
 *   <span data-brand-logo></span>
 *
 *   <!-- or call directly -->
 *   document.getElementById('my-logo').innerHTML = window.BrandLogo.buildLogoHTML('md');
 *
 * Sizes: 'sm' | 'md' | 'lg' | 'xl'
 */
'use strict';

(function (global) {
  // Brand colour tokens — single source of truth
  var BRAND = {
    air:  '#FFFFFF',
    is:   '#3B82F6',
    drop: '#00D2FF',
    glow: 'rgba(0,210,255,0.35)',
  };

  // Size presets: { text, icon, sub }  all in px
  var SIZES = {
    sm:  { text: 18, icon: 16, sub: 9  },
    md:  { text: 24, icon: 20, sub: 11 },
    lg:  { text: 32, icon: 26, sub: 13 },
    xl:  { text: 48, icon: 38, sub: 16 },
  };

  /**
   * Build the fingerprint-with-signal-waves mark as an inline SVG.
   * Returns an SVG string — no external file dependency.
   * @param {number} sz  icon size in px
   */
  function _buildMark(sz) {
    var r  = sz * 0.38;   // fingerprint loop radius
    var cx = sz / 2;
    var cy = sz * 0.60;
    var sw = sz * 0.075;  // stroke width
    // Signal arc radii (above the fingerprint)
    var a1 = sz * 0.22, a2 = sz * 0.35, a3 = sz * 0.46;
    var ay = cy - r * 0.65;  // arc centre Y offset

    return (
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + sz + '" height="' + sz + '" viewBox="0 0 ' + sz + ' ' + sz + '" aria-hidden="true">' +
        // fingerprint loop
        '<circle cx="' + cx + '" cy="' + cy + '" r="' + (r * 0.55) + '" fill="none" stroke="' + BRAND.air + '" stroke-width="' + sw + '"/>' +
        '<circle cx="' + cx + '" cy="' + cy + '" r="' + (r * 0.78) + '" fill="none" stroke="' + BRAND.is + '" stroke-width="' + sw + '"/>' +
        '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" stroke="' + BRAND.drop + '" stroke-width="' + sw + '"/>' +
        // signal arcs (above)
        '<path d="M ' + (cx - a1) + ' ' + ay + ' A ' + a1 + ' ' + a1 + ' 0 0 1 ' + (cx + a1) + ' ' + ay + '" fill="none" stroke="' + BRAND.air + '" stroke-width="' + sw + '" stroke-linecap="round"/>' +
        '<path d="M ' + (cx - a2) + ' ' + (ay + sz * 0.03) + ' A ' + a2 + ' ' + a2 + ' 0 0 1 ' + (cx + a2) + ' ' + (ay + sz * 0.03) + '" fill="none" stroke="' + BRAND.is + '" stroke-width="' + (sw * 0.9) + '" stroke-linecap="round"/>' +
        '<path d="M ' + (cx - a3) + ' ' + (ay + sz * 0.065) + ' A ' + a3 + ' ' + a3 + ' 0 0 1 ' + (cx + a3) + ' ' + (ay + sz * 0.065) + '" fill="none" stroke="' + BRAND.drop + '" stroke-width="' + (sw * 0.8) + '" stroke-linecap="round"/>' +
      '</svg>'
    );
  }

  /**
   * Build the full logo HTML (mark + wordmark).
   * Returns a plain string — safe to assign to .innerHTML.
   * @param {'sm'|'md'|'lg'|'xl'} size
   */
  function buildLogoHTML(size) {
    var s = SIZES[size] || SIZES.md;
    return (
      '<span class="aid-logo" style="display:inline-flex;align-items:center;gap:' + Math.round(s.text * 0.3) + 'px;text-decoration:none;">' +
        _buildMark(s.icon) +
        '<span style="font-family:Outfit,Inter,sans-serif;font-weight:700;font-size:' + s.text + 'px;line-height:1;letter-spacing:-0.01em;">' +
          '<span style="color:' + BRAND.air  + ';">Air</span>' +
          '<span style="color:' + BRAND.is   + ';">is</span>' +
          '<span style="color:' + BRAND.drop + ';">Drop</span>' +
        '</span>' +
      '</span>'
    );
  }

  /**
   * Build a standalone SVG logo (wordmark + mark) suitable for export.
   * @param {'dark'|'light'} theme
   * @param {number} height  total height in px (width scales proportionally)
   */
  function buildLogoSVG(theme, height) {
    height = height || 56;
    var airColor  = theme === 'light' ? '#1A1A2E' : BRAND.air;
    var bgColor   = theme === 'light' ? '#FFFFFF'  : 'transparent';
    var iconSz    = Math.round(height * 0.75);
    var textSz    = Math.round(height * 0.52);
    var gap       = Math.round(height * 0.18);
    var width     = iconSz + gap + textSz * 5.4;
    var ty        = height * 0.63;

    return (
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + Math.round(width) + '" height="' + height + '" viewBox="0 0 ' + Math.round(width) + ' ' + height + '">' +
        (bgColor !== 'transparent' ? '<rect width="' + Math.round(width) + '" height="' + height + '" rx="8" fill="' + bgColor + '"/>' : '') +
        // mark positioned left
        '<svg x="0" y="' + (height - iconSz) / 2 + '" width="' + iconSz + '" height="' + iconSz + '">' + _buildMark(iconSz).replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '') + '</svg>' +
        // wordmark
        '<text x="' + (iconSz + gap) + '" y="' + ty + '" font-family="Outfit, Inter, sans-serif" font-weight="700" font-size="' + textSz + '" letter-spacing="-0.01em">' +
          '<tspan fill="' + airColor   + '">Air</tspan>' +
          '<tspan fill="' + BRAND.is   + '">is</tspan>' +
          '<tspan fill="' + BRAND.drop + '">Drop</tspan>' +
        '</text>' +
      '</svg>'
    );
  }

  /**
   * Mount logos on all [data-brand-logo] elements.
   * Reads optional data-brand-size="md" attribute.
   */
  function mount() {
    var els = document.querySelectorAll('[data-brand-logo]');
    els.forEach(function (el) {
      var size = el.getAttribute('data-brand-size') || 'md';
      el.innerHTML = buildLogoHTML(size);
    });
  }

  // Auto-mount at DOMContentLoaded
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount);
  } else {
    mount();
  }

  global.BrandLogo = { buildLogoHTML: buildLogoHTML, buildLogoSVG: buildLogoSVG, mount: mount, BRAND: BRAND };
})(typeof window !== 'undefined' ? window : global);
