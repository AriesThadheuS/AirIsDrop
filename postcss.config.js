/**
 * ============================================================
 * PostCSS Configuration for AirIsDrop
 * ============================================================
 *
 * Processes CSS through Tailwind and autoprefixer for cross-browser support.
 *
 * Usage:
 *   npx postcss public/css/tailwind-input.css -o public/css/tailwind-compiled.css
 */

module.exports = {
  plugins: {
    tailwindcss: {},
    autoprefixer: {
      overrideBrowserslist: [
        'last 2 versions',
        '> 1%',
        'not dead',
        'not IE 11',
      ],
    },
  },
};
