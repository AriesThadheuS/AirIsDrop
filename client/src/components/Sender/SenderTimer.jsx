import React from 'react';
import { Timer, Lock } from 'lucide-react';

export default function SenderTimer({ timerSec, otpCode }) {
    return (
        <div style={{ background: 'rgba(15, 23, 42, 0.6)', borderRadius: '12px', padding: '1.25rem', border: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'rgba(9, 13, 22, 0.9)', padding: '0.85rem', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Timer size={20} color={timerSec < 15 ? 'var(--accent-rose)' : 'var(--accent-amber)'} />
                    <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>1-Min Countdown Timer</span>
                </div>
                <span style={{ fontSize: '1.4rem', fontWeight: 800, fontFamily: 'var(--font-mono)', color: timerSec < 15 ? 'var(--accent-rose)' : 'var(--primary)' }}>
                    {timerSec}s
                </span>
            </div>

            <div style={{ background: 'rgba(9, 13, 22, 0.9)', padding: '0.85rem', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '0.25rem', fontWeight: 600 }}>
                    6-DIGIT VERIFICATION OTP CODE
                </div>
                <div style={{ fontSize: '1.8rem', fontWeight: 900, letterSpacing: '0.25em', color: 'var(--accent-purple)', fontFamily: 'var(--font-mono)', textAlign: 'center' }}>
                    {otpCode || '------'}
                </div>
            </div>
        </div>
    );
}
