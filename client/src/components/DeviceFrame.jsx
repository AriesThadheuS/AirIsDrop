import React, { useState } from 'react';

/**
 * Dual Device Frame Container Polish (PC & Mobile)
 * Pro Display Monitor Frame (PC / Laptop Viewports):
 *   - Center-aligned flex container: flex items-center justify-center min-h-screen py-12 px-4
 *   - Metallic bezel drop-shadows: shadow-[0_25px_60px_-15px_rgba(0,0,0,0.8)]
 * iPhone 16 Pro Titanium Frame (Mobile Viewports):
 *   - Aspect ratio: aspect-[9/19.5] with Dynamic Island status alignment
 */
export default function DeviceFrame({ children, activeMode = 'desktop' }) {
    const [deviceMode, setDeviceMode] = useState(activeMode); // 'desktop' | 'mobile'

    return (
        <div className="w-full flex flex-col items-center justify-center min-h-screen py-12 px-4">
            {/* Device Switcher Controls */}
            <div className="flex items-center gap-3 mb-8 p-1.5 rounded-full bg-white/5 dark:bg-[#050811]/90 backdrop-blur-xl border border-white/10 shadow-2xl z-20">
                <button
                    onClick={() => setDeviceMode('desktop')}
                    className={`h-11 px-6 rounded-xl font-semibold text-sm transition-all duration-300 inline-flex items-center justify-center gap-2 ${deviceMode === 'desktop'
                            ? 'bg-[#00F0FF] text-[#050811] shadow-[0_0_20px_rgba(0,240,255,0.5)]'
                            : 'text-slate-400 hover:text-white hover:bg-white/10'
                        }`}
                >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                    </svg>
                    Pro Display (Desktop)
                </button>

                <button
                    onClick={() => setDeviceMode('mobile')}
                    className={`h-11 px-6 rounded-xl font-semibold text-sm transition-all duration-300 inline-flex items-center justify-center gap-2 ${deviceMode === 'mobile'
                            ? 'bg-[#00F0FF] text-[#050811] shadow-[0_0_20px_rgba(0,240,255,0.5)]'
                            : 'text-slate-400 hover:text-white hover:bg-white/10'
                        }`}
                >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
                    </svg>
                    iPhone 16 Pro (Mobile)
                </button>
            </div>

            {deviceMode === 'desktop' ? (
                /* Pro Display Monitor Frame */
                <div className="relative w-full max-w-6xl rounded-3xl p-4 bg-gradient-to-b from-slate-700 via-slate-800 to-slate-900 border border-slate-600/50 shadow-[0_25px_60px_-15px_rgba(0,0,0,0.8)] shadow-cyan-500/10 transition-all duration-500">
                    {/* Top Metallic Bezel */}
                    <div className="flex items-center justify-between px-6 py-3 bg-[#050811] rounded-t-2xl border-b border-white/10">
                        <div className="flex items-center gap-2.5">
                            <span className="w-3 h-3 rounded-full bg-red-500/90 inline-block shadow-[0_0_8px_rgba(239,68,68,0.6)]" />
                            <span className="w-3 h-3 rounded-full bg-yellow-500/90 inline-block shadow-[0_0_8px_rgba(245,158,11,0.6)]" />
                            <span className="w-3 h-3 rounded-full bg-emerald-500/90 inline-block shadow-[0_0_8px_rgba(16,185,129,0.6)]" />
                        </div>
                        <div className="flex items-center gap-2 text-[11px] font-mono tracking-widest text-[#00F0FF] uppercase">
                            <span className="w-2 h-2 rounded-full bg-[#00F0FF] animate-ping" />
                            AIRISDROP — STEALTH SPATIAL HUD
                        </div>
                        <div className="w-16 h-1 bg-slate-800 rounded-full" />
                    </div>

                    {/* Screen Content Window */}
                    <div className="relative overflow-hidden rounded-b-2xl bg-[#050811] text-slate-100 min-h-[620px] border border-cyan-500/20 shadow-inner">
                        {/* Glass Reflection Highlight */}
                        <div className="absolute inset-0 bg-gradient-to-tr from-transparent via-white/[0.03] to-transparent pointer-events-none z-30" />
                        {children}
                    </div>

                    {/* Monitor Stand Base */}
                    <div className="w-40 h-7 mx-auto bg-gradient-to-b from-slate-700 to-slate-900 rounded-b-lg shadow-2xl border-x border-b border-slate-600/40" />
                    <div className="w-64 h-2.5 mx-auto bg-slate-800 rounded-full shadow-xl" />
                </div>
            ) : (
                /* iPhone 16 Pro Titanium Frame */
                <div className="relative w-full max-w-sm rounded-[52px] p-4 bg-gradient-to-b from-slate-600 via-slate-800 to-black border-[5px] border-slate-500 shadow-[0_25px_60px_-15px_rgba(0,0,0,0.9)] shadow-cyan-500/20 aspect-[9/19.5]">
                    {/* Dynamic Island */}
                    <div className="absolute top-7 left-1/2 -translate-x-1/2 w-32 h-8 bg-black rounded-full z-40 flex items-center justify-between px-3 border border-slate-800 shadow-2xl">
                        <span className="w-2.5 h-2.5 rounded-full bg-[#00F0FF] animate-pulse" />
                        <span className="text-[10px] font-mono text-cyan-300 tracking-wider">STEALTH SCAN</span>
                        <span className="w-2.5 h-2.5 rounded-full bg-slate-700" />
                    </div>

                    {/* Screen Container */}
                    <div className="relative overflow-hidden rounded-[42px] bg-[#050811] text-slate-100 h-full pt-14 pb-8 border border-cyan-500/20">
                        {children}
                    </div>

                    {/* Bottom Home Bar */}
                    <div className="absolute bottom-6 left-1/2 -translate-x-1/2 w-36 h-1 bg-white/50 rounded-full z-40" />
                </div>
            )}
        </div>
    );
}
