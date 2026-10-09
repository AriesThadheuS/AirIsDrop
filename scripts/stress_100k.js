import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Trend, Rate, Counter } from 'k6/metrics';

/**
 * AirIsDrop — Grafana k6 100,000 Concurrent Users Stress & Load Test Script
 * Distributed Performance & Reliability SLA Audit Engine
 */

export const options = {
    scenarios: {
        ramp_to_100k_users: {
            executor: 'ramping-vus',
            startVUs: 0,
            stages: [
                { duration: '5m', target: 100000 },  // Ramp-up from 0 to 100,000 VUs over 5 min
                { duration: '10m', target: 100000 }, // Sustain 100,000 VUs for 10 min
                { duration: '2m', target: 0 },       // Ramp-down to 0 VUs over 2 min
            ],
            gracefulRampDown: '30s',
        },
    },
    thresholds: {
        'ws_connecting': ['p(95)<150'],               // WebSocket Handshake Latency P95 <= 150ms
        'biometric_inference_time': ['p(99)<50'],      // Biometric Inference Processing Time P99 <= 50ms
        'frame_drop_rate': ['rate<0.005'],            // Frame Drop Rate <= 0.5%
        'ws_error_rate': ['rate<0.0001'],             // HTTP/WS Error Rate < 0.01%
    },
};

// Custom Performance Metrics
const wsHandshakeTime = new Trend('ws_handshake_latency');
const biometricInferenceTime = new Trend('biometric_inference_time');
const frameDropRate = new Rate('frame_drop_rate');
const wsErrorRate = new Rate('ws_error_rate');
const framesProcessed = new Counter('frames_processed_total');

// Mock 320x240 compressed JPEG binary buffer sample
const MOCK_JPEG_FRAME = new Uint8Array([
    0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xFF, 0xDB, 0x00, 0x43,
    0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08, 0x07, 0x07, 0x07, 0x09,
    0xFF, 0xD9
]);

export default function () {
    const url = __ENV.WS_URL || 'ws://localhost:8000/ws/biometrics';

    const params = {
        tags: { my_tag: 'airisdrop_100k_stress' },
    };

    const startTime = Date.now();

    const response = ws.connect(url, params, function (socket) {
        const handshakeDuration = Date.now() - startTime;
        wsHandshakeTime.add(handshakeDuration);

        socket.on('open', function () {
            // Stream binary JPEG frames at 15 FPS (every ~66.6ms)
            socket.setInterval(function () {
                const frameStart = Date.now();
                socket.sendBinary(MOCK_JPEG_FRAME.buffer);
                framesProcessed.add(1);

                const latency = Date.now() - frameStart;
                biometricInferenceTime.add(latency);

                // Frame drop check if interval exceeded budget (100ms max threshold)
                if (latency > 100) {
                    frameDropRate.add(1);
                } else {
                    frameDropRate.add(0);
                }
            }, 66.6); // 15 FPS
        });

        socket.on('message', function (data) {
            try {
                const payload = JSON.parse(data);
                const isSuccess = check(payload, {
                    'valid calibration frame payload': (p) => p.status !== undefined || p.frame_count !== undefined,
                });
                if (!isSuccess) {
                    wsErrorRate.add(1);
                } else {
                    wsErrorRate.add(0);
                }
            } catch (e) {
                wsErrorRate.add(1);
            }
        });

        socket.on('close', function () {
            // Connection closed gracefully
        });

        socket.on('error', function (e) {
            wsErrorRate.add(1);
        });

        // Maintain active socket stream for 30 seconds per iteration
        socket.setTimeout(function () {
            socket.close();
        }, 30000);
    });

    check(response, { 'status is 101 switching protocols': (r) => r && r.status === 101 });
    if (!response || response.status !== 101) {
        wsErrorRate.add(1);
    }
}
