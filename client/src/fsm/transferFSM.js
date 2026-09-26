/**
 * AirIsDrop Finite State Machine (transferFSM.js)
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
    mode: 'SISO',
    transferId: 'transfer_101',
    senderName: 'aries',
    senderUid: 'usr_9981',
    senderEmail: 'aries@airisdrop.io',
    receiverEmail: 'receiver@airisdrop.io',
    fileName: 'spatial_sensor_telemetry.json',
    fileSizeBytes: 245800,
    encryptedData: 'U2FsdGVkX19...',
    otpCode: '849201',
    otpCodeHash: 'e10adc3949ba59abbe56e057f20f883e',
    timerRemainingSec: 60,
    maxTimerSec: 60,
    distanceMeters: 4.2,
    isDistanceValid: true,
    handGesture: 'CLOSED',
    networkStatus: 'NORMAL',
    timeExtended: false,
    ultrasonicActive: false,
    errorMsg: null,
    logs: [],
};

export function transferFSMReducer(state, action) {
    const timeStr = new Date().toLocaleTimeString();
    const addLog = (msg, type = 'info') => [
        { time: timeStr, message: msg, type, state: action.type },
        ...state.logs.slice(0, 49),
    ];

    switch (action.type) {
        case FSM_EVENTS.GRAB_DATA: {
            const { fileName, fileSize, encryptedData, mode, senderName, otpCode } = action.payload || {};
            const tid = `transfer_${Date.now()}`;
            return {
                ...state,
                currentState: FSM_STATES.SENDER_GRABBED,
                transferId: tid,
                mode: mode || 'SISO',
                fileName: fileName || 'spatial_sensor_telemetry.json',
                fileSizeBytes: fileSize || 245800,
                encryptedData: encryptedData || 'U2FsdGVkX19...',
                senderName: senderName || 'aries',
                otpCode: otpCode || Math.floor(100000 + Math.random() * 900000).toString(),
                timerRemainingSec: 60,
                maxTimerSec: 60,
                timeExtended: false,
                errorMsg: null,
                logs: addLog(`File metadata pushed. 60s timer started. OTP generated. Mode: ${mode || 'SISO'}`),
            };
        }

        case FSM_EVENTS.START_ULTRASONIC: {
            return {
                ...state,
                currentState: FSM_STATES.ULTRASONIC_BROADCASTING,
                ultrasonicActive: true,
                logs: addLog(`Ultrasonic sound wave active (18kHz–20kHz chirping)`),
            };
        }

        case FSM_EVENTS.DETECT_BROADCAST: {
            return {
                ...state,
                currentState: FSM_STATES.GESTURE_DISTANCE_CHECK,
                logs: addLog(`Receiver listening continuously on Firebase Realtime DB`),
            };
        }

        case FSM_EVENTS.CHECK_DISTANCE_GESTURE: {
            const { distanceMeters, handGesture } = action.payload || {};
            const isValid = distanceMeters <= 10.0;

            if (!isValid) {
                return {
                    ...state,
                    currentState: FSM_STATES.REJECTED,
                    distanceMeters,
                    isDistanceValid: false,
                    errorMsg: 'Please bring the device within 10 meters range (Device ni 10 meter olage tanni)',
                    logs: addLog(`Distance check failed (${distanceMeters.toFixed(1)}m > 10m limit). Request rejected.`, 'error'),
                };
            }

            return {
                ...state,
                currentState: FSM_STATES.OTP_PENDING,
                distanceMeters,
                isDistanceValid: true,
                handGesture: handGesture || 'CLOSED',
                logs: addLog(`Distance verified (${distanceMeters.toFixed(1)}m <= 10m). Display UI Card: "${state.senderName} send a data"`),
            };
        }

        case FSM_EVENTS.REQUEST_TIME_EXTENSION: {
            const { rttMs, justification } = action.payload || {};
            if (state.timeExtended) return state;

            return {
                ...state,
                currentState: FSM_STATES.TIME_EXTENDED,
                timerRemainingSec: state.timerRemainingSec + 30,
                maxTimerSec: state.maxTimerSec + 30,
                timeExtended: true,
                networkStatus: 'HIGH_LATENCY_LAG',
                logs: addLog(`TIME_EXTENSION_REQUEST triggered! High RTT (${rttMs || 640}ms > 500ms). Timer extended by +30s. Justification: ${justification || ''}`, 'warning'),
            };
        }

        case FSM_EVENTS.VERIFY_AND_DECRYPT: {
            const { inputOtp } = action.payload || {};
            if (inputOtp !== state.otpCode) {
                return {
                    ...state,
                    errorMsg: 'Incorrect code. Verification failed.',
                    logs: addLog(`Verification failed: Incorrect 6-digit OTP code`, 'error'),
                };
            }

            return {
                ...state,
                currentState: FSM_STATES.DECRYPT_AND_LOCAL_SQL_WRITE,
                errorMsg: null,
                logs: addLog(`OTP Verified! Decrypting payload & streaming to Receiver Local SQL (IndexedDB)...`, 'success'),
            };
        }

        case FSM_EVENTS.COMPLETE_TRANSFER: {
            return {
                ...state,
                currentState: FSM_STATES.NOTIFY_SENDER_SUCCESS,
                logs: addLog(`Local SQL write complete. Push notification dispatched to Sender: "Data successfully transferred to Receiver"`),
            };
        }

        case FSM_EVENTS.PURGE_BUFFER: {
            return {
                ...state,
                currentState: FSM_STATES.AUTO_DELETE_CLOUD_BUFFER,
                ultrasonicActive: false,
                encryptedData: null,
                logs: addLog(`Auto-deleted payload and session data from Firebase Realtime DB. Persistent log created in MySQL.`, 'success'),
            };
        }

        case 'TICK_TIMER': {
            if (state.timerRemainingSec <= 0) {
                return {
                    ...state,
                    currentState: FSM_STATES.FAILED,
                    errorMsg: 'Session expired after timeout.',
                    ultrasonicActive: false,
                    logs: addLog(`Transfer window expired. Session terminated.`, 'error'),
                };
            }
            return {
                ...state,
                timerRemainingSec: state.timerRemainingSec - 1,
            };
        }

        case FSM_EVENTS.RESET: {
            return {
                ...initialFSMState,
                logs: addLog('FSM System reset to IDLE'),
            };
        }

        default:
            return state;
    }
}
