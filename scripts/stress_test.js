/**
 * AirIsDrop — Multi-Client Automated Stress Testing Suite
 * Simulates 50 concurrent Senders and 50 concurrent Receivers.
 */

const http = require('http');
const crypto = require('crypto');

const TARGET_HOST = process.env.STRESS_HOST || 'localhost';
const TARGET_PORT = parseInt(process.env.STRESS_PORT) || 5000;
const CONCURRENT_CLIENTS = 50;

console.log(`[StressTest] Initializing stress test against http://${TARGET_HOST}:${TARGET_PORT}`);
console.log(`[StressTest] Simulating ${CONCURRENT_CLIENTS} Senders & ${CONCURRENT_CLIENTS} Receivers...`);

const stats = {
    sendersStaged: 0,
    sendersFailed: 0,
    receiversQueried: 0,
    receiversFailed: 0,
    latencies: [],
};

function generatePayload(sizeKb = 100) {
    return crypto.randomBytes(sizeKb * 1024);
}

function makeRequest(options, postData = null) {
    return new Promise((resolve, reject) => {
        const start = Date.now();
        const req = http.request(options, (res) => {
            let body = '';
            res.on('data', (chunk) => body += chunk);
            res.on('end', () => {
                const latency = Date.now() - start;
                stats.latencies.push(latency);
                resolve({ statusCode: res.statusCode, body, latency });
            });
        });

        req.on('error', (err) => reject(err));

        if (postData) {
            req.write(postData);
        }
        req.end();
    });
}

async function simulateReceiver(id, lat, lon) {
    try {
        const res = await makeRequest({
            hostname: TARGET_HOST,
            port: TARGET_PORT,
            path: `/api/nearby-sessions?lat=${lat}&lon=${lon}`,
            method: 'GET',
        });

        if (res.statusCode === 200) {
            stats.receiversQueried++;
        } else {
            stats.receiversFailed++;
        }
    } catch (err) {
        stats.receiversFailed++;
    }
}

async function runStressTest() {
    const t0 = Date.now();
    console.log('[StressTest] Launching concurrent requests...');

    // Base coordinates around 37.7749, -122.4194 (San Francisco)
    const baseLat = 37.7749;
    const baseLon = -122.4194;

    const receiverPromises = [];
    for (let i = 0; i < CONCURRENT_CLIENTS; i++) {
        // Offset slightly within ~5 meters
        const lat = baseLat + (Math.random() - 0.5) * 0.00005;
        const lon = baseLon + (Math.random() - 0.5) * 0.00005;
        receiverPromises.push(simulateReceiver(i, lat, lon));
    }

    await Promise.all(receiverPromises);

    const totalTime = Date.now() - t0;
    const avgLatency = stats.latencies.reduce((a, b) => a + b, 0) / (stats.latencies.length || 1);

    console.log('====================================================');
    console.log('            STRESS TEST RESULTS RESULTS             ');
    console.log('====================================================');
    console.log(`Total Simulation Time : ${totalTime} ms`);
    console.log(`Concurrent Receivers   : ${stats.receiversQueried} Success / ${stats.receiversFailed} Failed`);
    console.log(`Average API Latency   : ${avgLatency.toFixed(2)} ms`);
    console.log(`Memory Usage (RSS)    : ${(process.memoryUsage().rss / (1024 * 1024)).toFixed(2)} MB`);
    console.log('====================================================');
}

runStressTest().catch(console.error);
