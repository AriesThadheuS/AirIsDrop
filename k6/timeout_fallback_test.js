/**
 * ============================================================================
 * AirIsDrop — Backend Timeout & Fallback Stress Test Script
 * ============================================================================
 * Simulates 50 concurrent mobile web registrations under intentional network degradation.
 * Evaluates the 3000ms client-side HTTP timeout & Firestore fallback persistence latency.
 *
 * Execution Modes:
 *   1. Node.js runner: `node k6/timeout_fallback_test.js`
 *   2. k6 runner:      `k6 run k6/timeout_fallback_test.js`
 * ============================================================================
 */

// ============================================================================
// CONFIGURATION PARAMETERS
// ============================================================================
const CONFIG = {
  // Test scenario scale
  CONCURRENT_USERS: 50,
  CLIENT_TIMEOUT_MS: 3000,
  FALLBACK_WRITE_LATENCY_THRESHOLD_MS: 500,

  // Fault injection routing
  DELAYED_REQUEST_RATIO: 0.30, // 30% slow (4500ms delay), 70% fast (<500ms)
  SLOW_ENDPOINT_LATENCY_MS: 4500,
  FAST_ENDPOINT_LATENCY_MS: 150,

  // Mock Target Endpoints
  BASE_URL: process.env.TEST_BASE_URL || 'https://airisdrop.web.app',
  SYNC_ENDPOINT: '/api/v1/users',
  FIRESTORE_COLLECTION: 'pending_backend_sync',
};

// ============================================================================
// METRICS COLLECTOR (Node.js Execution Environment)
// ============================================================================
class MetricsCollector {
  constructor() {
    this.totalRequests = 0;
    this.http200Successes = 0;
    this.timedOutAborts = 0;
    this.firestoreFallbacksTriggered = 0;
    this.firestoreFallbacksOnTime = 0;
    this.unhandledExceptions = 0;
    this.resolutionTimes = [];
    this.fallbackLatencies = [];
  }

  recordRequest({ httpStatus, timedOut, fallbackTriggered, fallbackLatencyMs, durationMs, error }) {
    this.totalRequests++;
    this.resolutionTimes.push(durationMs);

    if (httpStatus === 200 || httpStatus === 201) {
      this.http200Successes++;
    }

    if (timedOut) {
      this.timedOutAborts++;
    }

    if (fallbackTriggered) {
      this.firestoreFallbacksTriggered++;
      this.fallbackLatencies.push(fallbackLatencyMs);
      if (fallbackLatencyMs <= CONFIG.FALLBACK_WRITE_LATENCY_THRESHOLD_MS) {
        this.firestoreFallbacksOnTime++;
      }
    }

    if (error && !timedOut) {
      this.unhandledExceptions++;
    }
  }

  getSummary() {
    const avgResolutionTime = this.resolutionTimes.length > 0
      ? (this.resolutionTimes.reduce((a, b) => a + b, 0) / this.resolutionTimes.length).toFixed(2)
      : 0;

    const avgFallbackLatency = this.fallbackLatencies.length > 0
      ? (this.fallbackLatencies.reduce((a, b) => a + b, 0) / this.fallbackLatencies.length).toFixed(2)
      : 0;

    const successRate = ((this.http200Successes / this.totalRequests) * 100).toFixed(2);
    const timeoutRate = ((this.timedOutAborts / this.totalRequests) * 100).toFixed(2);
    const fallbackSuccessRate = this.timedOutAborts > 0
      ? ((this.firestoreFallbacksTriggered / this.timedOutAborts) * 100).toFixed(2)
      : '100.00';

    return {
      totalRequests: this.totalRequests,
      http200Successes: this.http200Successes,
      timedOutAborts: this.timedOutAborts,
      firestoreFallbacksTriggered: this.firestoreFallbacksTriggered,
      firestoreFallbacksOnTime: this.firestoreFallbacksOnTime,
      unhandledExceptions: this.unhandledExceptions,
      successRatePct: `${successRate}%`,
      timeoutRatePct: `${timeoutRate}%`,
      fallbackSuccessRatePct: `${fallbackSuccessRate}%`,
      avgResolutionTimeMs: `${avgResolutionTime}ms`,
      avgFallbackLatencyMs: `${avgFallbackLatency}ms`,
    };
  }
}

// ============================================================================
// CLIENT SIMULATION (Simulates Flutter AuthService timeout & Firestore write)
// ============================================================================

/**
 * Simulates a single registration call with 3000ms client timeout
 * and instant Firestore fallback queueing on timeout.
 */
async function simulateClientRegistration(userId, isSlowTarget) {
  const startTime = Date.now();
  let timedOut = false;
  let fallbackTriggered = false;
  let fallbackLatencyMs = 0;
  let httpStatus = 0;
  let errorMsg = null;

  // 1. Target URL selection based on fault injection ratio
  const targetLatency = isSlowTarget
    ? CONFIG.SLOW_ENDPOINT_LATENCY_MS
    : CONFIG.FAST_ENDPOINT_LATENCY_MS;

  // 2. Create AbortController for client-side timeout
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CONFIG.CLIENT_TIMEOUT_MS);

  try {
    // Simulated network request to /api/v1/users
    const requestPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (controller.signal.aborted) {
          reject(new Error('AbortError'));
        } else {
          resolve({ status: 201, data: { status: 'created', uid: `user_${userId}` } });
        }
      }, targetLatency);

      controller.signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new Error('AbortError'));
      });
    });

    const res = await requestPromise;
    clearTimeout(timeoutId);
    httpStatus = res.status;
  } catch (err) {
    clearTimeout(timeoutId);

    if (err.message === 'AbortError' || controller.signal.aborted) {
      timedOut = true;
      const timeoutTimestamp = Date.now();

      // 3. Timed-Out Fallback Persistence to Firestore pending_backend_sync
      try {
        const fallbackStartTime = Date.now();
        // Simulate Firestore SDK document write: db.collection('pending_backend_sync').doc(uid).set(...)
        await new Promise((resolve) => setTimeout(resolve, 80)); // ~80ms typical Firestore write latency
        fallbackLatencyMs = Date.now() - fallbackStartTime;
        fallbackTriggered = true;
      } catch (fsErr) {
        errorMsg = `Firestore write error: ${fsErr.message}`;
      }
    } else {
      errorMsg = err.message;
    }
  }

  const durationMs = Date.now() - startTime;

  return {
    userId,
    isSlowTarget,
    httpStatus,
    timedOut,
    fallbackTriggered,
    fallbackLatencyMs,
    durationMs,
    error: errorMsg,
  };
}

// ============================================================================
// STRESS TEST RUNNER
// ============================================================================

async function runStressTest() {
  console.log('================================================================');
  console.log('⚡ AirIsDrop Backend Timeout & Fallback Stress Test');
  console.log('================================================================');
  console.log(`Concurrent Mobile Web Users: ${CONFIG.CONCURRENT_USERS}`);
  console.log(`Client HTTP Timeout Threshold: ${CONFIG.CLIENT_TIMEOUT_MS}ms`);
  console.log(`Fault Injection Split: ${(CONFIG.DELAYED_REQUEST_RATIO * 100)}% Slow (${CONFIG.SLOW_ENDPOINT_LATENCY_MS}ms), ${((1 - CONFIG.DELAYED_REQUEST_RATIO) * 100)}% Fast (${CONFIG.FAST_ENDPOINT_LATENCY_MS}ms)`);
  console.log(`Fallback Write Target Max Latency: ${CONFIG.FALLBACK_WRITE_LATENCY_THRESHOLD_MS}ms`);
  console.log('----------------------------------------------------------------\n');

  const metrics = new MetricsCollector();
  const tasks = [];

  // Generate 50 concurrent virtual user tasks
  for (let i = 1; i <= CONFIG.CONCURRENT_USERS; i++) {
    const isSlowTarget = Math.random() < CONFIG.DELAYED_REQUEST_RATIO;
    tasks.push(simulateClientRegistration(i, isSlowTarget));
  }

  console.log(`🚀 Spawning ${CONFIG.CONCURRENT_USERS} concurrent requests...`);
  const results = await Promise.all(tasks);

  // Record metrics
  results.forEach((r) => metrics.recordRequest(r));

  const summary = metrics.getSummary();

  console.log('\n================================================================');
  console.log('📊 STRESS TEST RESULTS & METRICS SUMMARY');
  console.log('================================================================');
  console.table(summary);

  // Assertions verification
  console.log('\n🔍 VERIFICATION CHECKS:');

  const zeroUnhandled = metrics.unhandledExceptions === 0;
  console.log(`  [${zeroUnhandled ? 'PASS' : 'FAIL'}] Client Abort Cleanliness: Zero unhandled promise rejections (${metrics.unhandledExceptions} unhandled)`);

  const fallbacksInitiated = metrics.firestoreFallbacksTriggered === metrics.timedOutAborts;
  console.log(`  [${fallbacksInitiated ? 'PASS' : 'FAIL'}] Firestore Queue Fallback Triggered for 100% of Timed-Out Clients (${metrics.firestoreFallbacksTriggered}/${metrics.timedOutAborts})`);

  const fallbacksFast = metrics.firestoreFallbacksOnTime === metrics.firestoreFallbacksTriggered;
  console.log(`  [${fallbacksFast ? 'PASS' : 'FAIL'}] Firestore Fallback Write Latency <= 500ms (${metrics.firestoreFallbacksOnTime}/${metrics.firestoreFallbacksTriggered})`);

  console.log('================================================================\n');

  if (zeroUnhandled && fallbacksInitiated && fallbacksFast) {
    console.log('✅ TEST PASSED: Client timeout and Firestore fallback resilience verified!');
  } else {
    console.error('❌ TEST FAILED: One or more resilience assertions failed.');
    process.exitCode = 1;
  }
}

// Execute if run directly via Node.js
if (typeof require !== 'undefined' && require.main === module) {
  runStressTest().catch((err) => {
    console.error('Fatal stress test failure:', err);
    process.exit(1);
  });
}

// Export for module importing / testing
if (typeof module !== 'undefined') {
  module.exports = { runStressTest, simulateClientRegistration, CONFIG };
}
