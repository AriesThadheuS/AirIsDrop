import React, { useState, useEffect } from 'react';

/**
 * Standardized Executive Navbar Component
 * Standardized Buttons:
 *   - Primary CTA: h-11 px-6 rounded-xl font-semibold text-sm bg-[#00F0FF] text-[#050811] hover:bg-[#00D8E6] hover:shadow-[0_0_20px_rgba(0,240,255,0.5)] transition-all duration-300 active:scale-[0.98]
 *   - Secondary CTA: h-11 px-6 rounded-xl font-medium text-sm bg-white/5 border border-white/10 text-white hover:bg-white/10 hover:border-cyan-500/30 transition-all duration-300
 */
export default function Navbar({ theme = 'dark', onToggleTheme }) {
    const [scrolled, setScrolled] = useState(false);

    useEffect(() => {
        const handleScroll = () => {
            setScrolled(window.scrollY > 20);
        };
        window.addEventListener('scroll', handleScroll);
        return () => window.removeEventListener('scroll', handleScroll);
    }, []);

    return (
        <header
            className={`sticky top-0 z-50 transition-all duration-300 ${scrolled
                    ? 'bg-[#050811]/90 backdrop-blur-xl border-b border-cyan-500/20 shadow-[0_4px_30px_rgba(0,240,255,0.15)]'
                    : 'bg-transparent'
                }`}
        >
            <div className="max-w-7xl mx-auto px-6 h-20 flex items-center justify-between">
                {/* Brand Logo & Title */}
                <a href="/" className="flex items-center gap-3.5 group">
                    <div className="relative">
                        <img
                            src="/logo.png"
                            alt="AirIsDrop Logo"
                            className="w-10 h-10 object-contain drop-shadow-[0_0_12px_rgba(0,240,255,0.6)] transition-transform duration-300 group-hover:scale-110"
                            onError={(e) => {
                                e.target.onerror = null;
                                e.target.src = '/assets/logo.png';
                            }}
                        />
                        <span className="absolute -top-1 -right-1 w-3 h-3 bg-[#00F0FF] rounded-full animate-ping" />
                    </div>
                    <div className="flex flex-col">
                        <span className="text-xl font-extrabold tracking-tight bg-gradient-to-r from-[#00F0FF] via-sky-200 to-white bg-clip-text text-transparent">
                            AirIsDrop
                        </span>
                        <span className="text-[10px] font-mono tracking-widest text-cyan-400/80 uppercase">
                            Stealth Spatial Engine
                        </span>
                    </div>
                </a>

                {/* Center Nav Links */}
                <nav className="hidden md:flex items-center gap-8 text-sm font-medium text-slate-300">
                    <a href="#sender" className="hover:text-[#00F0FF] transition-colors">
                        Spatial Sender
                    </a>
                    <a href="#biometrics" className="hover:text-[#00F0FF] transition-colors">
                        18D Biometrics
                    </a>
                    <a href="#radar" className="hover:text-[#00F0FF] transition-colors">
                        Ultrasonic Radar
                    </a>
                    <a href="#pro" className="hover:text-[#00F0FF] transition-colors">
                        Pro Upgrade
                    </a>
                </nav>

                {/* Right Actions: Theme Toggle + Standardized Primary CTA */}
                <div className="flex items-center gap-4">
                    {/* Glassmorphic Dark/Light Mode Theme Toggle Button */}
                    <button
                        onClick={onToggleTheme}
                        aria-label="Toggle Theme"
                        className="w-11 h-11 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-[#00F0FF] transition-all duration-300 inline-flex items-center justify-center shadow-inner"
                    >
                        {theme === 'dark' ? (
                            <svg className="w-5 h-5 text-[#00F0FF]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
                            </svg>
                        ) : (
                            <svg className="w-5 h-5 text-slate-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
                            </svg>
                        )}
                    </button>

                    {/* Standardized Primary CTA Button */}
                    <a
                        href="#pro"
                        className="h-11 px-6 rounded-xl font-semibold text-sm bg-[#00F0FF] text-[#050811] hover:bg-[#00D8E6] hover:shadow-[0_0_20px_rgba(0,240,255,0.5)] transition-all duration-300 active:scale-[0.98] inline-flex items-center justify-center gap-2"
                    >
                        Go Pro 1GB
                    </a>
                </div>
            </div>
        </header>
    );
}
