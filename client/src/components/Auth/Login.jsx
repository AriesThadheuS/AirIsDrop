import React, { useState } from 'react';
import { Lock, Mail, LogIn } from 'lucide-react';

export default function Login({ onLoginSuccess }) {
    const [email, setEmail] = useState('aries@airisdrop.io');
    const [password, setPassword] = useState('Aries@123');

    const handleSubmit = (e) => {
        e.preventDefault();
        if (onLoginSuccess) {
            onLoginSuccess({ email, uid: `usr_${Date.now()}` });
        }
    };

    return (
        <div className="glass-panel" style={{ maxWidth: '400px', margin: '2rem auto', padding: '1.5rem' }}>
            <h2 style={{ fontSize: '1.2rem', fontWeight: 800, marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <LogIn size={20} color="var(--primary)" /> AirIsDrop Auth Login
            </h2>
            <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Email Address</label>
                    <input
                        type="email"
                        className="input-field"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                    />
                </div>
                <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Password</label>
                    <input
                        type="password"
                        className="input-field"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                    />
                </div>
                <button type="submit" className="btn-primary" style={{ marginTop: '0.5rem' }}>
                    Log In &amp; Synchronize User
                </button>
            </form>
        </div>
    );
}
