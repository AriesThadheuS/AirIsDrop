// AirIsDrop — Shared Tailwind CSS v3 Configuration
// Single source of truth extracted from inline script blocks (F9 fix)
// Referenced by all HTML pages: <script src="js/tailwind-config.js"></script>

if (typeof tailwind !== 'undefined') {
tailwind.config = {
  darkMode: "class",
  theme: {
    extend: {
      "colors": {
        "outline": "#849495","surface-variant": "#33343c","on-error-container": "#ffdad6",
        "on-tertiary-fixed": "#00210c","on-tertiary": "#003919","on-surface": "#e2e2ec",
        "surface-container-high": "#282a31","outline-variant": "#3b494b","secondary-container": "#6b13af",
        "inverse-on-surface": "#2e3038","primary-fixed-dim": "#00dbe9","secondary-fixed": "#f1dbff",
        "tertiary-fixed-dim": "#00e479","on-tertiary-container": "#006d37","surface": "#11131a",
        "surface-container-highest": "#33343c","surface-tint": "#00dbe9","on-primary-fixed": "#002022",
        "tertiary-fixed": "#60ff99","secondary-fixed-dim": "#deb7ff","primary-container": "#00f0ff",
        "on-secondary-container": "#d4a5ff","on-primary-fixed-variant": "#004f54","on-error": "#690005",
        "secondary": "#deb7ff","tertiary-container": "#00f985","primary-fixed": "#7df4ff",
        "surface-container-lowest": "#0c0e15","background": "#11131a","error-container": "#93000a",
        "on-surface-variant": "#b9cacb","on-primary": "#00363a","primary": "#dbfcff",
        "on-secondary-fixed": "#2d0050","surface-container": "#1d1f27","surface-dim": "#11131a",
        "on-background": "#e2e2ec","on-secondary": "#4a007f","on-tertiary-fixed-variant": "#005228",
        "on-primary-container": "#006970","surface-container-low": "#191b23",
        "on-secondary-fixed-variant": "#680eac","inverse-surface": "#e2e2ec","tertiary": "#daffde",
        "surface-bright": "#373941","error": "#ffb4ab","inverse-primary": "#006970"
      },
      "borderRadius": {"DEFAULT": "0.25rem","lg": "0.5rem","xl": "0.75rem","full": "9999px"},
      "spacing": {
        "gutter-desktop": "1.5rem","margin-desktop": "2.5rem","space-xl": "2rem","gutter": "1.5rem",
        "space-xs": "0.25rem","space-sm": "0.5rem","margin": "2rem","space-md": "1rem","space-lg": "1.5rem"
      },
      "fontFamily": {
        "label-lg": ["Outfit"],"headline-lg": ["Outfit"],"headline-xl": ["Outfit"],
        "headline-sm": ["Outfit"],"headline-md": ["Outfit"],"label-md": ["Outfit"],
        "label-sm": ["Outfit"],"body-md": ["Inter"],"body-sm": ["Inter"],"body-lg": ["Inter"]
      },
      "fontSize": {
        "label-lg": ["14px",{"lineHeight":"20px","letterSpacing":"0.08em","fontWeight":"700"}],
        "headline-lg": ["32px",{"lineHeight":"40px","letterSpacing":"-0.01em","fontWeight":"700"}],
        "headline-xl": ["48px",{"lineHeight":"56px","letterSpacing":"-0.02em","fontWeight":"700"}],
        "headline-sm": ["20px",{"lineHeight":"28px","letterSpacing":"0.01em","fontWeight":"600"}],
        "headline-md": ["24px",{"lineHeight":"32px","letterSpacing":"0em","fontWeight":"600"}],
        "label-md": ["12px",{"lineHeight":"16px","letterSpacing":"0.06em","fontWeight":"600"}],
        "label-sm": ["10px",{"lineHeight":"14px","letterSpacing":"0.1em","fontWeight":"600"}],
        "body-md": ["14px",{"lineHeight":"20px","letterSpacing":"0em","fontWeight":"400"}],
        "body-sm": ["12px",{"lineHeight":"16px","letterSpacing":"0.01em","fontWeight":"400"}],
        "body-lg": ["16px",{"lineHeight":"24px","letterSpacing":"0em","fontWeight":"400"}]
      }
    }
  }
};
}
