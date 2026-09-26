import React, { useState } from 'react';
import { Lock, HardDrive } from 'lucide-react';

export default function OtpModal({ onVerifyAndDownload, errorMsg, isDistanceValid }) {
    const [digits, setDigits] = useState(['', '', '', '', '', '']);

    const handleChange = (idx, val) => {
        if (val.length > 1) val = val.slice(-1);
        const copy = [...digits];
        copy[idx] = val;
        setDigits(copy);

        if (val && idx < 5) {
            const next = document.getElementById(`modal-otp-${idx + 1}`);
            if (next) next.focus();
        }
    };

    const handleVerify = () => {
        const code = digits.join('');
        if (onVerifyAndDownload) {
            onVerifyAndDownload(code);
        }
    };

    return (
        <div style={{ background: 'rgba(15, 23, 42, 0.6)', borderRadius: '12px', padding: '1.25rem', border: '1px solid var(--border-color)' }}>
            <h3 style={{ fontSize: '0.95rem', fontWeight: 700, marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <Lock size={16} color="var(--primary)" /> Enter 6-Digit OTP Verification Challenge
            </h3>

            <div style={{ display: 'flex', justifyContent: 'center', gap: '0.5rem', marginBottom: '1rem' }}>
                {digits.map((d, i) => (
                    <input
                        key={i}
                        id={`modal-otp-${i}`}
                        type="text"
                        maxLength={1}
                        value={d}
                        onChange={(e) => handleChange(i, e.target.value)}
                        className="otp-digit-input"
                    />
                ))}
            </div>

            {errorMsg && (
                <div style={{ color: 'var(--accent-rose)', fontSize: '0.8rem', fontWeight: 700, textAlign: 'center', marginBottom: '0.75rem' }}>
                    {errorMsg}
                </div>
            )}

            <button
                onClick={handleVerify}
                className="btn-primary"
                disabled={!isDistanceValid}
                style={{ width: '100%', padding: '0.75rem', fontSize: '0.95rem' }}
            >
                <HardDrive size={18} /> Decrypt &amp; Stream to Local SQL (IndexedDB)
            </button>
        </div>
    );
}
