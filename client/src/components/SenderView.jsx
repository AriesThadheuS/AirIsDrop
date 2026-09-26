import React, { useState, useEffect } from 'react';
import { Play, Square, Timer, Lock, Radio, FileText, CheckCircle2, ShieldAlert, Sparkles, Send } from 'lucide-react';
import UltrasonicVisualizer from './UltrasonicVisualizer';
import { playUltrasonicWave, stopUltrasonicWave } from '../services/webAudio';
import { FSM_EVENTS, FSM_STATES } from '../fsm/spatialFSM';
import { pushSessionToFirebase, useFirebaseTransferState } from '../services/firebaseRealtime';

export default function SenderView({ fsmState, dispatchFsm, mode, senderName }) {
    const [selectedFile, setSelectedFile] = useState({
        name: 'sensor_telemetry_spatial_mesh.json',
        size: 245800, // ~245 KB
        type: 'application/json',
    });
    const [frequency, setFrequency] = useState(19200); // 18.5kHz - 20.0kHz
    const activeFirebaseSession = useFirebaseTransferState(fsmState.sessionId);

    // Sync Timer Countdown
    useEffect(() => {
        let interval = null;
        if (fsmState.currentState !== FSM_STATES.IDLE &&
            fsmState.currentState !== FSM_STATES.AUTO_DELETE_CLOUD_BUFFER &&
            fsmState.currentState !== FSM_STATES.FAILED &&
            fsmState.timerSeconds > 0) {
            interval = setInterval(() => {
                dispatchFsm({ type: 'TICK_TIMER' });
            }, 1000);
        }
        return () => {
            if (interval) clearInterval(interval);
        };
    }, [fsmState.currentState, fsmState.timerSeconds]);

    // Handle Grab Data Click
    const handleGrabData = async () => {
        const generatedOtp = Math.floor(100000 + Math.random() * 900000).toString();
        const payloadContent = `SPATIAL_ENC_PAYLOAD_UUID_${Date.now()}_MODE_${mode}_SENDER_${senderName}`;

        dispatchFsm({
            type: FSM_EVENTS.GRAB_DATA,
            payload: {
                fileName: selectedFile.name,
                fileSize: selectedFile.size,
                payload: payloadContent,
                mode,
                senderName,
                otpCode: generatedOtp,
            },
        });

        // Start Ultrasonic Wave Sound (18kHz - 20kHz)
        const audioStarted = playUltrasonicWave(frequency, 60);
        dispatchFsm({
            type: FSM_EVENTS.START_ULTRASONIC,
            payload: { frequency },
        });

        // Push Encrypted Payload & Timer State to Firebase Realtime DB
        const sessionId = `AIR-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        await pushSessionToFirebase(sessionId, {
            sessionId,
            sender_uid: `uid_${senderName}`,
            sender_name: senderName,
            file_name: selectedFile.name,
            file_size_bytes: selectedFile.size,
            encrypted_payload: payloadContent,
            otp_code: generatedOtp,
            status: 'SENDER_GRABBED',
            timer: 60,
            mode,
            distance_m: 2.5,
            frequency_hz: frequency,
        });
    };

    const handleStopBroadcast = () => {
        stopUltrasonicWave();
        dispatchFsm({ type: FSM_EVENTS.RESET });
    };

    return (
        <div className="glass-panel" style={{ padding: '1.5rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Radio size={22} color="var(--primary)" />
                    <h2 style={{ fontSize: '1.25rem', fontWeight: 800 }}>
                        Sender Spatial Grab & Acoustic Transmitter
                    </h2>
                </div>
                <span className={mode === 'SIMO' ? 'badge badge-purple' : 'badge badge-blue'}>
                    {mode === 'SIMO' ? 'SIMO MODE (1-TO-MANY BROADCAST)' : 'SISO MODE (1-TO-1 TARGET)'}
                </span>
            </div>

            {/* Main Grid Layout */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1.25rem', marginBottom: '1.25rem' }}>
                {/* Left Column: Data Selection & Grab Trigger */}
                <div style={{ background: 'rgba(15, 23, 42, 0.6)', borderRadius: '12px', padding: '1.25rem', border: '1px solid var(--border-color)' }}>
                    <h3 style={{ fontSize: '0.95rem', fontWeight: 700, marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                        <FileText size={16} color="var(--primary)" /> Staged Data Payload
                    </h3>

                    <div style={{ background: 'rgba(9, 13, 22, 0.8)', padding: '0.85rem', borderRadius: '10px', marginBottom: '1rem', border: '1px solid var(--border-color)' }}>
                        <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--primary)', marginBottom: '0.25rem' }}>
                            {selectedFile.name}
                        </div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                            Size: {(selectedFile.size / 1024).toFixed(1)} KB &bull; Type: {selectedFile.type}
                        </div>
                    </div>

                    <div style={{ marginBottom: '1rem' }}>
                        <label style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-muted)', display: 'block', marginBottom: '0.35rem' }}>
                            Ultrasonic Chirp Frequency (18kHz - 20kHz)
                        </label>
                        <input
                            type="range"
                            min={18000}
                            max={20000}
                            step={100}
                            value={frequency}
                            onChange={(e) => setFrequency(Number(e.target.value))}
                            disabled={fsmState.currentState !== FSM_STATES.IDLE}
                            style={{ width: '100%', accentColor: 'var(--primary)' }}
                        />
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                            <span>18.0 kHz</span>
                            <span style={{ color: 'var(--primary)', fontWeight: 700 }}>{frequency} Hz</span>
                            <span>20.0 kHz</span>
                        </div>
                    </div>

                    {fsmState.currentState === FSM_STATES.IDLE ? (
                        <button
                            onClick={handleGrabData}
                            className="btn-primary animate-pulse-glow"
                            style={{ width: '100%', padding: '0.85rem', fontSize: '1rem' }}
                        >
                            <Sparkles size={20} /> Grab Data & Broadcast (1-Min Timer)
                        </button>
                    ) : (
                        <button
                            onClick={handleStopBroadcast}
                            className="btn-danger"
                            style={{ width: '100%', padding: '0.85rem', fontSize: '0.95rem' }}
                        >
                            <Square size={18} /> Stop Acoustic Broadcast & Reset
                        </button>
                    )}
                </div>

                {/* Right Column: Active Session Telemetry & OTP Badge */}
                <div style={{ background: 'rgba(15, 23, 42, 0.6)', borderRadius: '12px', padding: '1.25rem', border: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                    <div>
                        <h3 style={{ fontSize: '0.95rem', fontWeight: 700, marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                            <Lock size={16} color="var(--accent-purple)" /> Security & Session Telemetry
                        </h3>

                        {/* Countdown Timer */}
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'rgba(9, 13, 22, 0.9)', padding: '0.85rem', borderRadius: '10px', marginBottom: '0.85rem', border: '1px solid var(--border-color)' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                <Timer size={20} color={fsmState.timerSeconds < 15 ? 'var(--accent-rose)' : 'var(--accent-amber)'} className={fsmState.timerSeconds < 15 ? 'animate-pulse-glow' : ''} />
                                <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>1-Min Strict Countdown</span>
                            </div>
                            <span style={{ fontSize: '1.4rem', fontWeight: 800, fontFamily: 'var(--font-mono)', color: fsmState.timerSeconds < 15 ? 'var(--accent-rose)' : 'var(--primary)' }}>
                                {fsmState.timerSeconds}s
                            </span>
                        </div>

                        {/* Hashed 6-Digit OTP Badge */}
                        <div style={{ background: 'rgba(9, 13, 22, 0.9)', padding: '0.85rem', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
                            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '0.25rem', fontWeight: 600 }}>
                                6-DIGIT VERIFICATION CODE (OTP)
                            </div>
                            <div style={{ fontSize: '1.8rem', fontWeight: 900, letterSpacing: '0.25em', color: 'var(--accent-purple)', fontFamily: 'var(--font-mono)', textAlign: 'center' }}>
                                {fsmState.otpCode || '------'}
                            </div>
                        </div>
                    </div>

                    {/* Realtime Notification Push Alert */}
                    {fsmState.currentState === FSM_STATES.NOTIFY_SENDER_SUCCESS && (
                        <div className="glow-green" style={{ background: 'rgba(74, 222, 128, 0.15)', border: '1px solid var(--accent-green)', padding: '0.85rem', borderRadius: '10px', marginTop: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <CheckCircle2 size={20} color="var(--accent-green)" />
                            <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--accent-green)' }}>
                                Firebase Push Notification: "Data successfully transferred to Receiver"
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Ultrasonic Wave Audio Visualizer */}
            <UltrasonicVisualizer
                isActive={fsmState.ultrasonicActive}
                frequencyHz={fsmState.ultrasonicFrequencyHz}
            />
        </div>
    );
}
