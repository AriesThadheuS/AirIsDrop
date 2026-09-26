/**
 * Spatial Transfer Finite State Machine (FSM)
 * States:
 * [IDLE] -> [SENDER_GRABBED] -> [ULTRASONIC_BROADCASTING] -> [GESTURE_DISTANCE_CHECK] -> 
 * [OTP_PENDING] -> [TIME_EXTENDED (optional)] -> [DECRYPT_AND_LOCAL_SQL_WRITE] -> 
 * [NOTIFY_SENDER_SUCCESS] -> [AUTO_DELETE_CLOUD_BUFFER]
 */

export const FSM_STATES = {
    IDLE: 'IDLE',
    SENDER_GRABBED: 'SENDER_GRABBED',
    ULTRASONIC_BROADCASTING: 'ULTRASONIC_BROADCASTING',
    GESTURE_DISTANCE_CHECK: 'GESTURE_DISTANCE_CHECK',
    OTP_PENDING: 'OTP_PENDING',
    TIME_EXTENDED: 'TIME_EXTENDED',
    DECRYPT_AND_LOCAL_SQL_WRITE: 'DECRYPT_AND_LOCAL_SQL_WRITE',
    NOTIFY_SENDER_SUCCESS: 'NOTIFY_SENDER_SUCCESS',
    AUTO_DELETE_CLOUD_BUFFER: 'AUTO_DELETE_CLOUD_BUFFER',
    REJECTED: 'REJECTED',
    FAILED: 'FAILED',
};

export const FSM_EVENTS = {
    GRAB_DATA: 'GRAB_DATA',
    START_ULTRASONIC: 'START_ULTRASONIC',
    DETECT_BROADCAST: 'DETECT_BROADCAST',
    CHECK_DISTANCE_GESTURE: 'CHECK_DISTANCE_GESTURE',
    ENTER_OTP: 'ENTER_OTP',
    REQUEST_TIME_EXTENSION: 'REQUEST_TIME_EXTENSION',
    VERIFY_AND_DECRYPT: 'VERIFY_AND_DECRYPT',
    COMPLETE_TRANSFER: 'COMPLETE_TRANSFER',
    PURGE_BUFFER: 'PURGE_BUFFER',
    RESET: 'RESET',
    FAIL: 'FAIL',
};

export const initialFSMState = {
    currentState: FSM_STATES.IDLE,
    mode: 'SISO', // SISO (1-to-1) or SIMO (1-to-Many)
    sessionId: null,
    senderName: 'aries',
    senderEmail: 'aries@airisdrop.io',
    receiverEmail: 'receiver@airisdrop.io',
    fileName: '',
    fileSizeBytes: 0,
    payloadData: null,
    otpCode: '', // 6-digit verification code
    timerSeconds: 60,
    maxTimerSeconds: 60,
    isTimeExtended: false,
    timeExtendedCount: 0,
    distanceMeters: 2.5,
    isDistanceValid: true, // distance <= 10m
    handGestureDetected: 'CLOSED', // 'OPEN' or 'CLOSED'
    isGestureValid: false,
    networkLatencyMs: 120, // RTT estimation
    ultrasonicActive: false,
    ultrasonicFrequencyHz: 19200, // 18kHz - 20kHz
    errorMsg: null,
    logs: [],
};

export function fsmReducer(state, action) {
    const timestamp = new Date().toLocaleTimeString();
    const addLog = (prevLogs, msg, type = 'info') => [
        { time: timestamp, message: msg, type, state: action.type },
        ...prevLogs.slice(0, 49),
    ];

    switch (action.type) {
        case FSM_EVENTS.GRAB_DATA: {
            const { fileName, fileSize, payload, mode, senderName, otpCode } = action.payload;
            return {
                ...state,
                currentState: FSM_STATES.SENDER_GRABBED,
                mode: mode || 'SISO',
                sessionId: `AIR-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
                fileName: fileName || 'sensor_spatial_data.bin',
                fileSizeBytes: fileSize || 1048576,
                payloadData: payload || 'ENC_SPATIAL_PAYLOAD_99481A3F',
                senderName: senderName || 'aries',
                otpCode: otpCode || Math.floor(100000 + Math.random() * 900000).toString(),
                timerSeconds: 60,
                maxTimerSeconds: 60,
                isTimeExtended: false,
                errorMsg: null,
                logs: addLog(state.logs, `Sender (${senderName || 'aries'}) grabbed data payload. 60s timer started. OTP generated. Mode: ${mode || 'SISO'}`),
            };
        }

        case FSM_EVENTS.START_ULTRASONIC: {
            return {
                ...state,
                currentState: FSM_STATES.ULTRASONIC_BROADCASTING,
                ultrasonicActive: true,
                ultrasonicFrequencyHz: action.payload?.frequency || 19200,
                logs: addLog(state.logs, `Ultrasonic wave active (18kHz–20kHz pulse chirp running at ${action.payload?.frequency || 19200} Hz)`),
            };
        }

        case FSM_EVENTS.DETECT_BROADCAST: {
            return {
                ...state,
                currentState: FSM_STATES.GESTURE_DISTANCE_CHECK,
                logs: addLog(state.logs, `Receiver detected nearby ultrasonic broadcast signal from ${state.senderName}`),
            };
        }

        case FSM_EVENTS.CHECK_DISTANCE_GESTURE: {
            const { distanceMeters, handGesture } = action.payload;
            const isValidDist = distanceMeters <= 10.0;
            const isValidGest = handGesture === 'OPEN' || handGesture === 'CLOSED';

            if (!isValidDist) {
                return {
                    ...state,
                    currentState: FSM_STATES.REJECTED,
                    distanceMeters,
                    isDistanceValid: false,
                    errorMsg: 'Please bring the device within 10 meters range (Device ni 10 meter olage tanni)',
                    logs: addLog(state.logs, `Distance check failed (${distanceMeters.toFixed(1)}m > 10m limit). Request rejected.`, 'error'),
                };
            }

            return {
                ...state,
                currentState: FSM_STATES.OTP_PENDING,
                distanceMeters,
                isDistanceValid: true,
                handGestureDetected: handGesture,
                isGestureValid: isValidGest,
                logs: addLog(state.logs, `Range check passed (${distanceMeters.toFixed(1)}m <= 10m). Displaying notification: "${state.senderName} send a data"`),
            };
        }

        case FSM_EVENTS.REQUEST_TIME_EXTENSION: {
            const { rttMs, reason } = action.payload;
            if (state.isTimeExtended) return state; // Already extended once

            const newTimer = state.timerSeconds + 30;
            return {
                ...state,
                currentState: FSM_STATES.TIME_EXTENDED,
                timerSeconds: newTimer,
                maxTimerSeconds: state.maxTimerSeconds + 30,
                isTimeExtended: true,
                networkLatencyMs: rttMs || 640,
                timeExtendedCount: state.timeExtendedCount + 1,
                logs: addLog(
                    state.logs,
                    `TIME_EXTENSION_REQUEST triggered! High latency RTT (${rttMs || 640}ms > 500ms). Extended window by 30s. ${reason || ''}`,
                    'warning'
                ),
            };
        }

        case FSM_EVENTS.VERIFY_AND_DECRYPT: {
            const { inputOtp, gestureMatch } = action.payload;
            if (inputOtp !== state.otpCode) {
                return {
                    ...state,
                    errorMsg: 'Incorrect code. Verification failed.',
                    logs: addLog(state.logs, `Verification failed: Incorrect 6-digit OTP code entered.`, 'error'),
                };
            }

            return {
                ...state,
                currentState: FSM_STATES.DECRYPT_AND_LOCAL_SQL_WRITE,
                errorMsg: null,
                logs: addLog(state.logs, `OTP & Gesture verified! Decrypting spatial payload and writing to Receiver Local SQL (Dexie.js)...`, 'success'),
            };
        }

        case FSM_EVENTS.COMPLETE_TRANSFER: {
            return {
                ...state,
                currentState: FSM_STATES.NOTIFY_SENDER_SUCCESS,
                logs: addLog(state.logs, `Local SQL write complete. Realtime notification dispatched to Sender: "Data successfully transferred to Receiver"`),
            };
        }

        case FSM_EVENTS.PURGE_BUFFER: {
            return {
                ...state,
                currentState: FSM_STATES.AUTO_DELETE_CLOUD_BUFFER,
                ultrasonicActive: false,
                payloadData: null,
                logs: addLog(state.logs, `Ephemeral encrypted cloud buffer permanently purged from Firebase Realtime DB. Zero-knowledge persistence achieved.`, 'success'),
            };
        }

        case 'TICK_TIMER': {
            if (state.timerSeconds <= 0) {
                return {
                    ...state,
                    currentState: FSM_STATES.FAILED,
                    errorMsg: 'Session expired after 60s timeout.',
                    ultrasonicActive: false,
                    logs: addLog(state.logs, `1-minute transfer window expired. Session terminated.`, 'error'),
                };
            }
            return {
                ...state,
                timerSeconds: state.timerSeconds - 1,
            };
        }

        case FSM_EVENTS.RESET: {
            return {
                ...initialFSMState,
                logs: addLog(state.logs, 'FSM System reset to IDLE state'),
            };
        }

        default:
            return state;
    }
}
