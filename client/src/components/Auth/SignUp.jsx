import React, { useState } from 'react';
import { UserPlus, Mail, Lock } from 'lucide-react';

export default function SignUp({ onSignUpSuccess }) {
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');

    const handleSubmit = (e) => {
        e.preventDefault();
        if (onSignUpSuccess) {
            onSignUpSuccess({ email, uid: `usr_${Date.now()}` });
        }
    };

    return (
        <div className="glass-panel" style={{ maxWidth: '400px', margin: '2rem auto', padding: '1.5rem' }}>
            <h2 style={{ fontSize: '1.2rem', fontWeight: 800, marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <UserPlus size={20} color="var(--accent-purple)" /> AirIsDrop Sign Up
            </h2>
            <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Email Address</label>
                    <input
                        type="email"
                        className="input-field"
                        placeholder="newuser@airisdrop.io"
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
                        placeholder="••••••••"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                    />
                </div>
                <button type="submit" className="btn-primary" style={{ marginTop: '0.5rem' }}>
                    Register Dual-DB User
                </button>
            </form>
        </div>
    );
}
