import React, { useState, useEffect } from 'react';

/**
 * Modern Bento Grid Component — Stealth Camera & Standardized Tokens
 * Design Tokens:
 *   - Card Container: p-6 md:p-8 border border-white/10 backdrop-blur-xl bg-[#050811]/80 rounded-3xl
 *   - Primary CTA: h-11 px-6 rounded-xl font-semibold text-sm bg-[#00F0FF] text-[#050811] hover:bg-[#00D8E6] hover:shadow-[0_0_20px_rgba(0,240,255,0.5)] transition-all duration-300 active:scale-[0.98] inline-flex items-center justify-center gap-2
 *   - Secondary CTA: h-11 px-6 rounded-xl font-medium text-sm bg-white/5 border border-white/10 text-white hover:bg-white/10 hover:border-cyan-500/30 transition-all duration-300 inline-flex items-center justify-center gap-2
 */
export default function BentoGrid({ theme = 'dark' }) {
    const [radarFreq, setRadarFreq] = useState(19.2);
    const [livenessVariance, setLivenessVariance] = useState(0.0152);
    const [isGrabbing, setIsGrabbing] = useState(false);
    const [fileProgress, setFileProgress] = useState(68);

    useEffect(() => {
        const interval = setInterval(() => {
            setRadarFreq((prev) => (prev >= 21.0 ? 18.5 : +(prev + 0.25).toFixed(2)));
            setLivenessVariance(+(0.012 + Math.random() * 0.008).toFixed(4));
        }, 400);
        return () => clearInterval(interval);
    }, []);

    return (
        <div className="w-full max-w-7xl mx-auto px-6 py-8">
            {/* Grid Container */}
            <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-4 gap-6">

                {/* ── 1. HERO BENTO CARD (Span 2x2) — STEALTH CAMERA DROP ZONE ──────── */}
                <div
                    id="sender"
                    className="md:col-span-2 lg:col-span-2 lg:row-span-2 relative overflow-hidden rounded-3xl p-6 md:p-8 bg-[#050811]/80 backdrop-blur-xl border border-white/10 hover:border-cyan-500/40 shadow-2xl shadow-cyan-500/10 group transition-all duration-500"
                >
                    {/* Stealth Background Offscreen Camera Indicator */}
                    <div className="absolute top-6 right-6 inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs font-mono">
                        <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                        STEALTH CAMERA (BACKGROUND 60FPS)
                    </div>

                    <div className="relative z-10 flex flex-col justify-between h-full min-h-[420px]">
                        <div>
                            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-500/10 border border-cyan-500/30 text-cyan-400 text-xs font-mono mb-4">
                                <span className="w-2 h-2 rounded-full bg-[#00F0FF] animate-ping" />
                                TOUCHLESS AIR DROP ENGINE
                            </div>
                            <h2 className="text-3xl md:text-4xl font-extrabold tracking-tight text-white mb-2">
                                Invisible Hand Anchor & Payload Lock
                            </h2>
                            <p className="text-sm text-slate-400 max-w-md">
                                Camera scans silently in background worker thread. Make a fist gesture anywhere in view to lock floating data card to hand centroid (P9).
                            </p>
                        </div>

                        {/* Interactive Stealth Anchor Visualizer */}
                        <div className="my-6 relative w-full h-52 rounded-2xl overflow-hidden border border-cyan-500/30 bg-black/80 flex items-center justify-center group-hover:border-cyan-400/60 transition-all">
                            <div className="absolute inset-0 bg-[linear-gradient(to_right,#00f0ff10_1px,transparent_1px),linear-gradient(to_bottom,#00f0ff10_1px,transparent_1px)] bg-[size:24px_24px]" />

                            {/* Floating Glassmorphic Data Badge Anchor */}
                            <div
                                className={`relative z-20 flex flex-col items-center cursor-pointer transition-transform duration-200 ${isGrabbing ? 'scale-95' : 'scale-100 hover:scale-110'
                                    }`}
                                onClick={() => setIsGrabbing(!isGrabbing)}
                            >
                                <div className="w-16 h-16 rounded-2xl bg-[#00F0FF]/20 border-2 border-[#00F0FF] flex items-center justify-center shadow-[0_0_25px_rgba(0,240,255,0.7)] animate-pulse">
                                    <img src="/logo.png" alt="Hand Anchor" className="w-10 h-10 object-contain drop-shadow-[0_0_10px_rgba(0,240,255,0.9)]" />
                                </div>
                                <span className="mt-3 text-[11px] font-mono text-cyan-300 bg-black/90 px-3 py-1 rounded-full border border-cyan-500/40 shadow-lg">
                                    {isGrabbing ? '🔒 FIST LOCKED (PAYLOAD ATTACHED)' : '✋ OPEN PALM (STEALTH SCAN)'}
                                </span>
                            </div>
                        </div>

                        {/* Standardized Action Buttons */}
                        <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-white/10">
                            <span className="text-xs font-mono text-slate-400">Spring Physics: lerp(current, target, 0.20)</span>
                            <button
                                onClick={() => setIsGrabbing(!isGrabbing)}
                                className="h-11 px-6 rounded-xl font-semibold text-sm bg-[#00F0FF] text-[#050811] hover:bg-[#00D8E6] hover:shadow-[0_0_20px_rgba(0,240,255,0.5)] transition-all duration-300 active:scale-[0.98] inline-flex items-center justify-center gap-2"
                            >
                                Test Gesture Lock
                            </button>
                        </div>
                    </div>
                </div>

                {/* ── 2. 18D BIOMETRICS BENTO CARD ─────────────────────────────────── */}
                <div
                    id="biometrics"
                    className="relative overflow-hidden rounded-3xl p-6 md:p-8 bg-[#050811]/80 backdrop-blur-xl border border-white/10 hover:border-cyan-500/40 transition-all duration-300"
                >
                    <div className="flex items-center justify-between mb-4">
                        <span className="text-xs font-mono text-cyan-400 uppercase tracking-wider">18D Biometrics</span>
                        <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
                    </div>

                    <h3 className="text-lg font-bold text-white mb-2">Scale-Invariant Vector</h3>
                    <p className="text-xs text-slate-400 mb-4">Normalized geometry derived from 21 MediaPipe nodes.</p>

                    <div className="space-y-3 font-mono text-xs">
                        <div className="flex justify-between p-2.5 rounded-xl bg-black/50 border border-white/5">
                            <span className="text-slate-400">Scale Factor D:</span>
                            <span className="text-cyan-300 font-bold">142.8 px</span>
                        </div>
                        <div className="flex justify-between p-2.5 rounded-xl bg-black/50 border border-white/5">
                            <span className="text-slate-400">Liveness Var:</span>
                            <span className="text-emerald-400 font-bold">{livenessVariance}</span>
                        </div>
                        <div className="flex justify-between p-2.5 rounded-xl bg-black/50 border border-white/5">
                            <span className="text-slate-400">Cosine Match:</span>
                            <span className="text-cyan-300 font-bold">≥ 0.92</span>
                        </div>
                    </div>
                </div>

                {/* ── 3. ZERO-TRACE SECURITY BENTO CARD ────────────────────────────── */}
                <div className="relative overflow-hidden rounded-3xl p-6 md:p-8 bg-[#050811]/80 backdrop-blur-xl border border-white/10 hover:border-emerald-500/40 transition-all duration-300">
                    <div className="flex items-center justify-between mb-4">
                        <span className="text-xs font-mono text-emerald-400 uppercase tracking-wider">Zero-Trace Security</span>
                        <div className="p-1.5 rounded-lg bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                            </svg>
                        </div>
                    </div>

                    <h3 className="text-lg font-bold text-white mb-2">Ephemeral Purge Engine</h3>
                    <p className="text-xs text-slate-400 mb-4">Memory wiped on recipient download.</p>

                    <div className="p-3 rounded-xl bg-emerald-950/40 border border-emerald-500/30 text-center">
                        <span className="text-[10px] font-mono text-emerald-400 uppercase block tracking-wider mb-1">Response Header</span>
                        <span className="text-xs font-mono font-bold text-emerald-300">X-Zero-Trace-Status: PURGED</span>
                    </div>
                </div>

                {/* ── 4. ACOUSTIC ULTRASONIC RADAR BENTO CARD ──────────────────────── */}
                <div
                    id="radar"
                    className="md:col-span-2 lg:col-span-2 relative overflow-hidden rounded-3xl p-6 md:p-8 bg-[#050811]/80 backdrop-blur-xl border border-white/10 hover:border-cyan-500/40 transition-all duration-300"
                >
                    <div className="flex items-center justify-between mb-4">
                        <div className="flex items-center gap-2">
                            <span className="text-xs font-mono text-cyan-400 uppercase tracking-wider">Acoustic Radar</span>
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-500/10 text-cyan-300 border border-cyan-500/20">
                                FSK 18.5 kHz – 21.0 kHz
                            </span>
                        </div>
                        <span className="text-xs font-mono text-slate-400">Goertzel SNR ≥ 2.5</span>
                    </div>

                    <h3 className="text-lg font-bold text-white mb-2">Web Audio Radar Sweep</h3>

                    <div className="h-20 w-full flex items-end gap-1.5 p-2 bg-black/70 rounded-xl border border-cyan-500/20 mb-4">
                        {[40, 65, 30, 85, 95, 45, 70, 100, 60, 35, 80, 50, 90, 75, 40, 60, 85, 30].map((h, i) => (
                            <div
                                key={i}
                                style={{ height: `${h}%` }}
                                className={`flex-1 rounded-t-sm transition-all duration-300 ${h > 80 ? 'bg-[#00F0FF] shadow-[0_0_10px_rgba(0,240,255,0.8)]' : 'bg-cyan-900/60'
                                    }`}
                            />
                        ))}
                    </div>

                    <div className="flex items-center justify-between text-xs font-mono text-slate-400">
                        <span>Sweep Freq: <strong className="text-cyan-300">{radarFreq} kHz</strong></span>
                        <span className="text-emerald-400 font-semibold">Proximity Locked</span>
                    </div>
                </div>

                {/* ── 5. PRO TIER & TRANSFER ANALYTICS CARD ────────────────────────── */}
                <div
                    id="pro"
                    className="md:col-span-1 lg:col-span-2 relative overflow-hidden rounded-3xl p-6 md:p-8 bg-gradient-to-br from-[#050811] via-slate-900/90 to-cyan-950/40 backdrop-blur-xl border border-cyan-500/30 hover:border-cyan-400/60 transition-all duration-300"
                >
                    <div className="flex items-center justify-between mb-3">
                        <span className="text-xs font-mono text-amber-400 uppercase tracking-wider font-semibold">Pro Tier Analytics</span>
                        <span className="px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[10px] font-mono border border-amber-500/40">
                            1 GB Storage Cap
                        </span>
                    </div>

                    <h3 className="text-lg font-bold text-white mb-2">High-Speed Spatial Transfer</h3>

                    <div className="w-full bg-black/70 rounded-full h-3 p-0.5 border border-white/10 mb-4">
                        <div
                            style={{ width: `${fileProgress}%` }}
                            className="bg-gradient-to-r from-[#00F0FF] via-sky-300 to-emerald-400 h-full rounded-full transition-all duration-500 shadow-[0_0_12px_rgba(0,240,255,0.6)]"
                        />
                    </div>

                    <div className="flex items-center justify-between text-xs font-mono text-slate-300">
                        <span>Transferred: 680 MB / 1.0 GB</span>
                        <span className="text-[#00F0FF] font-bold text-sm">120 MB/s</span>
                    </div>
                </div>

            </div>
        </div>
    );
}
