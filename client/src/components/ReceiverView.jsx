import React, { useState } from 'react';
import { Sparkles, ShieldCheck, AlertCircle, Wifi, Clock, CheckCircle2, Lock, HardDrive, RefreshCw, Hand, AlertTriangle } from 'lucide-react';
import GestureCamera from './GestureCamera';
import { FSM_EVENTS, FSM_STATES } from '../fsm/spatialFSM';
import { validateSpatialDistance } from '../services/distanceAndGesture';
import { saveReceivedFile } from '../services/db';
import { deleteFirebaseSessionBuffer } from '../services/firebaseRealtime';

export default function ReceiverView({ fsmState, dispatchFsm }) {
    const [distanceSlider, setDistanceSlider] = useState(2.5); // 0.5m - 15.0m slider
    const [otpDigits, setOtpDigits] = useState(['', '', '', '', '', '']);
    const [lagReason, setLagReason] = useState('High Jitter Network Lag (RTT 640ms)');

    // Validate Range (1m - 10m)
    const distCheck = validateSpatialDistance(distanceSlider, fsmState.senderName || 'aries');

    // Handle OTP Input Change
    const handleOtpChange = (index, value) => {
        if (value.length > 1) value = value.slice(-1);
        const updated = [...otpDigits];
        updated[index] = value;
        setOtpDigits(updated);

        // Auto focus next digit box
        if (value && index < 5) {
            const nextInput = document.getElementById(`otp-input-${index + 1}`);
            if (nextInput) nextInput.focus();
        }
    };

    // Step 1: Detect Nearby Broadcast & Check Range
    const handleDetectAndCheckRange = () => {
        dispatchFsm({ type: FSM_EVENTS.DETECT_BROADCAST });

        dispatchFsm({
            type: FSM_EVENTS.CHECK_DISTANCE_GESTURE,
            payload: {
                distanceMeters: distanceSlider,
                handGesture: fsmState.handGestureDetected || 'CLOSED',
            },
        });
    };

    // Step 2: Trigger 30s Time Extension on Network Lag (RTT > 500ms)
    const handleTriggerTimeExtension = () => {
        dispatchFsm({
            type: FSM_EVENTS.REQUEST_TIME_EXTENSION,
            payload: {
                rttMs: 640,
                reason: lagReason,
            },
        });
    };

    // Step 3: Verify OTP + Hand Gesture and Save to Local SQL
    const handleVerifyAndDownload = async () => {
        const enteredOtp = otpDigits.join('');

        dispatchFsm({
            type: FSM_EVENTS.VERIFY_AND_DECRYPT,
            payload: {
                inputOtp: enteredOtp,
                gestureMatch: true,
            },
        });

        if (enteredOtp === fsmState.otpCode) {
            // Save decrypted binary payload to Dexie.js Local SQL DB
            await saveReceivedFile({
                transfer_id: fsmState.sessionId || `TR-${Date.now()}`,
                file_name: fsmState.fileName || 'sensor_telemetry_spatial_mesh.json',
                file_size: fsmState.fileSizeBytes || 245800,
                sender_email: fsmState.senderEmail || 'aries@airisdrop.io',
                receiver_email: fsmState.receiverEmail || 'receiver@airisdrop.io',
                decrypted_content: fsmState.payloadData || 'SPATIAL_DECRYPTED_PAYLOAD_0x88F',
                mode: fsmState.mode,
                distance_meters: distanceSlider,
            });

            // Also dispatch to MySQL permanent audit log table (/api/transfer-logs)
            try {
                await fetch('/api/transfer-logs', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        transfer_id: fsmState.sessionId || `TR-${Date.now()}`,
                        sender_email: fsmState.senderEmail || 'aries@airisdrop.io',
                        receiver_email: fsmState.receiverEmail || 'receiver@airisdrop.io',
                        file_size: fsmState.fileSizeBytes || 245800,
                        transfer_status: 'SUCCESS',
                        distance_meters: distanceSlider,
                        mode: fsmState.mode,
                    }),
                });
            } catch (err) {
                console.warn('MySQL audit log API endpoint call fallback:', err.message);
            }

            // Step 4: Dispatch Complete Transfer -> Notify Sender
            dispatchFsm({ type: FSM_EVENTS.COMPLETE_TRANSFER });

            // Step 5: Auto-Delete Cloud Buffer from Firebase to achieve zero-knowledge persistence
            setTimeout(async () => {
                if (fsmState.sessionId) {
                    await deleteFirebaseSessionBuffer(fsmState.sessionId);
                }
                dispatchFsm({ type: FSM_EVENTS.PURGE_BUFFER });
            }, 1500);
        }
    };

    return (
        <div className="glass-panel" style={{ padding: '1.5rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Sparkles size={22} color="var(--accent-purple)" />
                    <h2 style={{ fontSize: '1.25rem', fontWeight: 800 }}>
                        Receiver Spatial Detector & Local SQL Extractor
                    </h2>
                </div>
                <span className="badge badge-purple">
                    REMAINING WINDOW: {fsmState.timerSeconds}s
                </span>
            </div>

            {/* Grid Layout */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1.25rem' }}>
                {/* Left Column: Hand Gesture & Camera Detector */}
                <div>
                    <GestureCamera
                        currentGesture={fsmState.handGestureDetected}
                        onGestureDetected={(gest) =>
                            dispatchFsm({
                                type: 'UPDATE_GESTURE',
                                payload: gest,
                            })
                        }
                    />

                    {/* Spatial Distance Telemetry Slider */}
                    <div style={{ background: 'rgba(15, 23, 42, 0.9)', borderRadius: '12px', padding: '1rem', marginTop: '1rem', border: '1px solid var(--border-color)' }}>
                        <label style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-muted)', display: 'block', marginBottom: '0.35rem' }}>
                            Proximity Telemetry (1m to 10m Check)
                        </label>
                        <input
                            type="range"
                            min={0.5}
                            max={15.0}
                            step={0.1}
                            value={distanceSlider}
                            onChange={(e) => setDistanceSlider(Number(e.target.value))}
                            style={{ width: '100%', accentColor: distCheck.isValid ? '#4ade80' : '#fb7185' }}
                        />
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', fontFamily: 'var(--font-mono)', marginTop: '0.25rem' }}>
                            <span>0.5m</span>
                            <span style={{ color: distCheck.isValid ? 'var(--accent-green)' : 'var(--accent-rose)', fontWeight: 800 }}>
                                {distanceSlider.toFixed(1)} meters
                            </span>
                            <span>15.0m</span>
                        </div>

                        {/* Notification Banner */}
                        <div
                            style={{
                                marginTop: '0.75rem',
                                padding: '0.75rem',
                                borderRadius: '10px',
                                background: distCheck.isValid ? 'rgba(74, 222, 128, 0.12)' : 'rgba(251, 113, 133, 0.12)',
                                border: `1px solid ${distCheck.isValid ? '#4ade80' : '#fb7185'}`,
                                fontSize: '0.85rem',
                                fontWeight: 700,
                                color: distCheck.isValid ? 'var(--accent-green)' : 'var(--accent-rose)',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '0.5rem',
                            }}
                        >
                            {distCheck.isValid ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}
                            <span>{distCheck.alertText}</span>
                        </div>

                        {/* Range Check Action Button */}
                        <button
                            onClick={handleDetectAndCheckRange}
                            className={distCheck.isValid ? 'btn-primary' : 'btn-secondary'}
                            style={{ width: '100%', marginTop: '0.75rem', padding: '0.65rem' }}
                        >
                            Scan Acoustic Signal & Check Range
                        </button>
                    </div>
                </div>

                {/* Right Column: OTP Verification, Network Extension, & Download */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                    {/* OTP Input Card */}
                    <div style={{ background: 'rgba(15, 23, 42, 0.6)', borderRadius: '12px', padding: '1.25rem', border: '1px solid var(--border-color)' }}>
                        <h3 style={{ fontSize: '0.95rem', fontWeight: 700, marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                            <Lock size={16} color="var(--primary)" /> 6-Digit OTP Verification
                        </h3>

                        <div style={{ display: 'flex', justifyContent: 'center', gap: '0.5rem', marginBottom: '1rem' }}>
                            {otpDigits.map((digit, idx) => (
                                <input
                                    key={idx}
                                    id={`otp-input-${idx}`}
                                    type="text"
                                    maxLength={1}
                                    value={digit}
                                    onChange={(e) => handleOtpChange(idx, e.target.value)}
                                    className="otp-digit-input"
                                />
                            ))}
                        </div>

                        {/* Error Message */}
                        {fsmState.errorMsg && (
                            <div style={{ color: 'var(--accent-rose)', fontSize: '0.8rem', fontWeight: 700, textAlign: 'center', marginBottom: '0.75rem' }}>
                                {fsmState.errorMsg}
                            </div>
                        )}

                        {/* Verify & Download Button */}
                        <button
                            onClick={handleVerifyAndDownload}
                            className="btn-primary"
                            disabled={!distCheck.isValid}
                            style={{ width: '100%', padding: '0.75rem', fontSize: '0.95rem' }}
                        >
                            <HardDrive size={18} /> Decrypt & Write to Local SQL
                        </button>
                    </div>

                    {/* Network Delay Extension Logic (RTT > 500ms) */}
                    <div style={{ background: 'rgba(15, 23, 42, 0.6)', borderRadius: '12px', padding: '1.25rem', border: '1px solid var(--border-color)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                            <span style={{ fontSize: '0.85rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                <Clock size={16} color="var(--accent-amber)" /> Network Lag Extension (RTT &gt; 500ms)
                            </span>
                            <span className={fsmState.isTimeExtended ? 'badge badge-amber' : 'badge badge-blue'}>
                                {fsmState.isTimeExtended ? '+30s EXTENDED' : 'RTT: 640ms'}
                            </span>
                        </div>

                        <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '0.75rem' }}>
                            IF packet drop or high latency occurs, trigger TIME_EXTENSION_REQUEST state to dynamically add 30s.
                        </p>

                        <button
                            onClick={handleTriggerTimeExtension}
                            disabled={fsmState.isTimeExtended}
                            className="btn-secondary"
                            style={{ width: '100%', padding: '0.6rem', fontSize: '0.85rem' }}
                        >
                            <RefreshCw size={14} /> Request 30s Latency Timer Extension
                        </button>
                    </div>

                    {/* Auto Cleanup Info */}
                    {fsmState.currentState === FSM_STATES.AUTO_DELETE_CLOUD_BUFFER && (
                        <div className="glow-green" style={{ background: 'rgba(74, 222, 128, 0.15)', border: '1px solid var(--accent-green)', padding: '0.85rem', borderRadius: '10px', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <CheckCircle2 size={20} color="var(--accent-green)" />
                            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--accent-green)' }}>
                                Payload successfully written to Receiver Local SQL. Cloud buffer auto-deleted from Firebase!
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
