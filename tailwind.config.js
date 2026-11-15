/**
 * ============================================================
 * Tailwind CSS Configuration for AirIsDrop
 * ============================================================
 *
 * Integrates Stitch UI design system tokens and custom components.
 * Compiled CSS output: public/css/tailwind-compiled.css
 *
 * Build: npx tailwindcss -i public/css/tailwind-input.css -o public/css/tailwind-compiled.css
 */

module.exports = {
  content: [
    './public/**/*.{html,js}',
    './src/**/*.{html,js,jsx,ts,tsx}',
    './e2e/**/*.{js,ts}',
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // Stitch UI Design Tokens
        'primary': '#dbfcff',
        'primary-container': '#00f0ff',
        'on-primary': '#00363a',
        'on-primary-container': '#003d42',

        'secondary': '#deb7ff',
        'secondary-container': '#6b13af',
        'on-secondary': '#371d5c',
        'on-secondary-container': '#d4a5ff',

        'tertiary': '#daffde',
        'tertiary-container': '#00f985',
        'on-tertiary': '#003919',
        'on-tertiary-container': '#003819',

        'outline': '#849495',
        'outline-variant': '#3b494b',

        'surface': '#1d1f27',
        'surface-dim': '#0f1117',
        'surface-bright': '#373941',
        'surface-container': '#1d1f27',
        'surface-container-low': '#191b23',
        'surface-container-lowest': '#0c0e15',
        'surface-container-high': '#282a31',
        'surface-container-highest': '#33343c',
        'surface-variant': '#33343c',

        'on-surface': '#e2e2ec',
        'on-surface-variant': '#b9cacb',
        'background': '#11131a',

        'error': '#ffb4ab',
        'error-container': '#93000a',
        'on-error': '#690005',
        'on-error-container': '#ffb4ab',

        // Stitch UI Neon Accents
        'cyan-neon': '#00f0ff',
        'purple-neon': '#7b2cbf',
        'mint-neon': '#00ff88',
        'cyan-glow': 'rgba(0, 240, 255, 0.5)',
        'purple-glow': 'rgba(123, 44, 191, 0.5)',
        'mint-glow': 'rgba(0, 255, 136, 0.5)',

        // Deep space
        'space-900': '#0B0D14',
        'space-800': '#0c0e15',
      },
      fontFamily: {
        'headline': ['Outfit', 'system-ui', 'sans-serif'],
        'body': ['Inter', 'system-ui', 'sans-serif'],
        'mono': ['JetBrains Mono', 'Fira Code', 'monospace'],
      },
      fontSize: {
        'headline-xl': ['48px', { lineHeight: '56px', letterSpacing: '-0.02em', fontWeight: '700' }],
        'headline-lg': ['32px', { lineHeight: '40px', letterSpacing: '-0.01em', fontWeight: '700' }],
        'headline-md': ['24px', { lineHeight: '32px', letterSpacing: '0em', fontWeight: '600' }],
        'headline-sm': ['20px', { lineHeight: '28px', letterSpacing: '0.01em', fontWeight: '600' }],
        'label-lg': ['14px', { lineHeight: '20px', letterSpacing: '0.08em', fontWeight: '700' }],
        'label-md': ['12px', { lineHeight: '16px', letterSpacing: '0.06em', fontWeight: '600' }],
        'label-sm': ['10px', { lineHeight: '14px', letterSpacing: '0.1em', fontWeight: '600' }],
        'body-lg': ['16px', { lineHeight: '24px', letterSpacing: '0em', fontWeight: '400' }],
        'body-md': ['14px', { lineHeight: '20px', letterSpacing: '0em', fontWeight: '400' }],
        'body-sm': ['12px', { lineHeight: '16px', letterSpacing: '0.01em', fontWeight: '400' }],
      },
      spacing: {
        'gutter-desktop': '1.5rem',
        'margin-desktop': '2.5rem',
        'gutter': '1.5rem',
        'margin': '2rem',
        'space-xs': '0.25rem',
        'space-sm': '0.5rem',
        'space-md': '1rem',
        'space-lg': '1.5rem',
        'space-xl': '2rem',
      },
      backgroundImage: {
        'gradient-stitch': 'linear-gradient(135deg, #00f0ff 0%, #3B82F6 50%, #7B2CBF 100%)',
        'gradient-cyan-purple': 'linear-gradient(90deg, #00f0ff 0%, #7b2cbf 100%)',
        'gradient-neon': 'linear-gradient(45deg, rgba(0, 240, 255, 0.1) 0%, rgba(123, 44, 191, 0.1) 100%)',
      },
      boxShadow: {
        'glow-cyan': '0 0 20px rgba(0, 240, 255, 0.4)',
        'glow-purple': '0 0 20px rgba(123, 44, 191, 0.4)',
        'glow-mint': '0 0 20px rgba(0, 255, 136, 0.4)',
        'neon-cyan': '0 0 10px rgba(0, 240, 255, 0.6), 0 0 20px rgba(0, 240, 255, 0.3)',
        'neon-purple': '0 0 10px rgba(222, 183, 255, 0.6), 0 0 20px rgba(222, 183, 255, 0.3)',
        'glass': '0 8px 32px rgba(0, 0, 0, 0.3), inset 0 1px 0 rgba(255, 255, 255, 0.2)',
        'glass-elevated': '0 8px 40px rgba(0, 0, 0, 0.5), inset 0 1px 0 rgba(255, 255, 255, 0.15)',
      },
      backdropBlur: {
        'xs': '2px',
        'sm': '4px',
        'md': '12px',
        'lg': '16px',
        'xl': '24px',
        '2xl': '40px',
        '3xl': '60px',
      },
      keyframes: {
        'pulse-glow': {
          '0%, 100%': { opacity: '0.35', transform: 'scale(1)' },
          '50%': { opacity: '0.75', transform: 'scale(1.05)' },
        },
        'ripple': {
          '0%': { transform: 'scale(0.92)', opacity: '0.8' },
          '50%': { transform: 'scale(1.15)', opacity: '0.25' },
          '100%': { transform: 'scale(1.38)', opacity: '0' },
        },
        'glow-flicker': {
          '0%, 18%, 22%, 25%, 53%, 57%, 100%': { textShadow: '0 0 10px rgba(0, 240, 255, 0.8)' },
          '20%, 24%, 55%': { textShadow: '0 0 5px rgba(0, 240, 255, 0.2)' },
        },
      },
      animation: {
        'pulse-glow': 'pulse-glow 3s cubic-bezier(0.2, 0.8, 0.4, 1) infinite',
        'ripple-wave': 'ripple 3.5s cubic-bezier(0.2, 0.8, 0.4, 1) infinite',
        'glow-flicker': 'glow-flicker 3s ease-in-out infinite',
      },
      transitionTimingFunction: {
        'spring': 'cubic-bezier(0.16, 1, 0.3, 1)',
        'ease-out': 'cubic-bezier(0.0, 0.0, 0.2, 1)',
      },
    },
  },
  plugins: [
    require('@tailwindcss/forms'),
    require('@tailwindcss/container-queries'),
  ],
  corePlugins: {
    preflight: true,
  },
};
