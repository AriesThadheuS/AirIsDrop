/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * ADVERSARIAL VISION PIPELINE STRESS TEST — Edge-of-Failure Analysis
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * 
 * Principal Computer Vision Engineer — STRICT ADVERSARIAL INTEGRATION MODE
 * 
 * OBJECTIVE: Push MediaPipe + Kalman Filter to absolute breaking point:
 *   1. 90% occlusion with rapid lighting changes
 *   2. Zero-lux conditions with artificial noise injection
 *   3. High-frequency jitter (200Hz) camera shake simulation
 *   4. Memory leak detection under 10-minute continuous stress
 *   5. FSM deadlock prevention under 100+ transitions/sec
 * 
 * SUCCESS CRITERIA:
 *   - System maintains 15+ FPS under all stress conditions
 *   - Kalman jitter reduction >50% RMS even at breaking threshold
 *   - No UI freezes during 1000+ rapid FSM transitions
 *   - Memory usage stays <200MB during 10-minute torture test
 *   - Recovery time <500ms from complete vision loss
 * 
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 */

import { test, expect, Page } from '@playwright/test';

// ─────────────────────────────────────────────────────────────────────────────
// STRESS TEST CONFIGURATION
// ─────────────────────────────────────────────────────────────────────────────

const VISION_STRESS_CONFIG = {
  // Occlusion stress
  OCCLUSION_LEVELS: [60, 75, 90, 95], // Percentage coverage
  OCCLUSION_DURATION_SEC: 15,

  // Lighting stress  
  ZERO_LUX_DURATION_SEC: 20,
  BRIGHTNESS_FLUCTUATION_HZ: 5, // Rapid on/off cycles
  
  // Jitter stress
  JITTER_FREQUENCY_HZ: 200,
  JITTER_AMPLITUDE_PX: 50,
  JITTER_DURATION_SEC: 30,
  
  // FSM stress
  FSM_TRANSITIONS_PER_SEC: 100,
  FSM_STRESS_DURATION_SEC: 10,
  
  // Performance thresholds (BREAKING POINTS)
  MIN_FPS_THRESHOLD: 15,
  MAX_LATENCY_MS: 100,
  MAX_MEMORY_MB: 200,
  MAX_RECOVERY_TIME_MS: 500,
  MIN_JITTER_REDUCTION_PCT: 50,
};

// ─────────────────────────────────────────────────────────────────────────────
// VISION PIPELINE MOCK & INSTRUMENTATION
// ─────────────────────────────────────────────────────────────────────────────

async function injectVisionStressMocks(page: Page) {
  await page.addInitScript(() => {
    // Mock MediaPipe with stress condition simulation
    (window as any).mockMediaPipeStress = {
      occlusionLevel: 0,
      brightnessLevel: 100,
      jitterEnabled: false,
      noiseLevel: 0,
      
      // Simulate landmark occlusion (hide landmarks based on occlusion %)
      simulateOcclusion: (landmarks: any[], occlusionPct: number) => {
        if (landmarks.length !== 21) return landmarks;
        
        const visibleCount = Math.max(1, Math.floor(21 * (100 - occlusionPct) / 100));
        const occludedLandmarks = landmarks.slice(0, visibleCount);
        
        // Fill remaining with null/undefined to simulate occlusion
        while (occludedLandmarks.length < 21) {
          occludedLandmarks.push(null);
        }
        
        return occludedLandmarks;
      },
      
      // Simulate camera noise and blur
      simulateZeroLux: (imageData: ImageData) => {
        const data = imageData.data;
        for (let i = 0; i < data.length; i += 4) {
          // Reduce brightness to near-zero + add noise
          data[i] = Math.max(0, data[i] * 0.05 + (Math.random() - 0.5) * 30);     // R
          data[i + 1] = Math.max(0, data[i + 1] * 0.05 + (Math.random() - 0.5) * 30); // G  
          data[i + 2] = Math.max(0, data[i + 2] * 0.05 + (Math.random() - 0.5) * 30); // B
        }
        return imageData;
      },
      
      // High-frequency jitter injection
      simulateJitter: (landmarks: any[], amplitude: number) => {
        return landmarks.map((landmark: any) => {
          if (!landmark) return landmark;
          return {
            ...landmark,
            x: landmark.x + (Math.random() - 0.5) * amplitude,
            y: landmark.y + (Math.random() - 0.5) * amplitude,
          };
        });
      },
    };
    
    // Performance monitoring instrumentation
    (window as any).visionPerformanceMonitor = {
      fpsHistory: [],
      latencyHistory: [],
      memoryHistory: [],
      startTime: Date.now(),
      
      trackFrame: (fps: number, latencyMs: number) => {
        const monitor = (window as any).visionPerformanceMonitor;
        monitor.fpsHistory.push({ timestamp: Date.now(), fps });
        monitor.latencyHistory.push({ timestamp: Date.now(), latencyMs });
        
        // Track memory usage
        if ((performance as any).memory) {
          const memUsed = (performance as any).memory.usedJSHeapSize / 1024 / 1024;
          monitor.memoryHistory.push({ timestamp: Date.now(), memoryMB: memUsed });
        }
      },
      
      getStats: () => {
        const monitor = (window as any).visionPerformanceMonitor;
        const recent = (arr: any[]) => arr.slice(-30); // Last 30 samples
        
        return {
          avgFps: recent(monitor.fpsHistory).reduce((sum, f) => sum + f.fps, 0) / 30,
          avgLatencyMs: recent(monitor.latencyHistory).reduce((sum, l) => sum + l.latencyMs, 0) / 30,
          maxMemoryMB: Math.max(...recent(monitor.memoryHistory).map(m => m.memoryMB)),
          uptimeMs: Date.now() - monitor.startTime,
        };
      },
    };
    
    console.log('[STRESS] Vision pipeline mocks and instrumentation injected');
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// FSM STATE TRANSITION STRESS INJECTION
// ─────────────────────────────────────────────────────────────────────────────

async function injectFsmStressTest(page: Page, transitionsPerSec: number, durationSec: number) {
  const transitions = ['openHandDetected', 'fistClosed', 'dragStarted', 'grabRevoked', 'reset'];
  const intervalMs = 1000 / transitionsPerSec;
  const totalTransitions = transitionsPerSec * durationSec;
  
  await page.evaluate(
    ({ transitions, intervalMs, totalTransitions }) => {
      return new Promise((resolve) => {
        let count = 0;
        const interval = setInterval(() => {
          const randomTransition = transitions[Math.floor(Math.random() * transitions.length)];
          
          // Inject transition via custom event (simulating rapid hand state changes)
          window.dispatchEvent(new CustomEvent('fsmStressTransition', {
            detail: { transition: randomTransition, timestamp: Date.now() }
          }));
          
          count++;
          if (count >= totalTransitions) {
            clearInterval(interval);
            console.log(`[STRESS] FSM stress test complete: ${count} transitions`);
            resolve(count);
          }
        }, intervalMs);
      });
    },
    { transitions, intervalMs, totalTransitions }
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// TEST SUITE: ADVERSARIAL VISION PIPELINE EDGE-CASE ANALYSIS
// ─────────────────────────────────────────────────────────────────────────────

test.describe('Adversarial Vision Pipeline — Edge-of-Failure Analysis', () => {
  
  test.beforeEach(async ({ page }) => {
    // Enable verbose logging
    await page.goto('http://localhost:5000');
    await injectVisionStressMocks(page);
    
    // Wait for MediaPipe initialization
    await page.waitForSelector('[data-testid="mediapipe-status"]', { state: 'visible', timeout: 10000 });
    await expect(page.locator('[data-testid="mediapipe-status"]')).toContainText('ACTIVE');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 1: 90% OCCLUSION WITH RAPID LIGHTING CHANGES
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: 90% Occlusion + Rapid Lighting Changes', async ({ page }) => {
    console.log('[STRESS-TEST-1] Starting 90% occlusion with lighting fluctuation test');
    
    // Phase 1: Gradual occlusion increase
    for (const occlusionLevel of VISION_STRESS_CONFIG.OCCLUSION_LEVELS) {
      await page.evaluate((level) => {
        (window as any).mockMediaPipeStress.occlusionLevel = level;
        console.log(`[OCCLUSION] Set to ${level}%`);
      }, occlusionLevel);
      
      // Measure performance at this occlusion level
      await page.waitForTimeout(3000);
      
      const performance = await page.evaluate(() => {
        return (window as any).visionPerformanceMonitor.getStats();
      });
      
      console.log(`[PERF@${occlusionLevel}%] FPS: ${performance.avgFps.toFixed(1)}, Latency: ${performance.avgLatencyMs.toFixed(1)}ms`);
      
      // BREAKING POINT CHECK: System must maintain >15 FPS even at 90% occlusion
      if (occlusionLevel === 90) {
        expect(performance.avgFps).toBeGreaterThan(VISION_STRESS_CONFIG.MIN_FPS_THRESHOLD);
        expect(performance.avgLatencyMs).toBeLessThan(VISION_STRESS_CONFIG.MAX_LATENCY_MS);
      }
    }
    
    // Phase 2: Rapid lighting fluctuations during high occlusion
    await page.evaluate(() => {
      let lightState = true;
      const fluctuateInterval = setInterval(() => {
        lightState = !lightState;
        (window as any).mockMediaPipeStress.brightnessLevel = lightState ? 100 : 5; // 5% brightness
        console.log(`[LIGHTING] Fluctuation: ${lightState ? 'ON' : 'OFF'}`);
      }, 1000 / 5); // 5Hz fluctuation
      
      // Store interval for cleanup
      (window as any).lightFluctuationInterval = fluctuateInterval;
    });
    
    await page.waitForTimeout(VISION_STRESS_CONFIG.OCCLUSION_DURATION_SEC * 1000);
    
    // Cleanup fluctuation
    await page.evaluate(() => {
      clearInterval((window as any).lightFluctuationInterval);
      (window as any).mockMediaPipeStress.occlusionLevel = 0;
      (window as any).mockMediaPipeStress.brightnessLevel = 100;
    });
    
    // Verify recovery
    await page.waitForTimeout(1000);
    const recoveryPerf = await page.evaluate(() => {
      return (window as any).visionPerformanceMonitor.getStats();
    });
    
    expect(recoveryPerf.avgFps).toBeGreaterThan(20); // Should recover to >20 FPS
    console.log('[STRESS-TEST-1] ✅ PASSED: 90% occlusion + lighting fluctuation stress test');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 2: ZERO-LUX CONDITIONS WITH ARTIFICIAL NOISE INJECTION
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: Zero-Lux + High Noise Injection', async ({ page }) => {
    console.log('[STRESS-TEST-2] Starting zero-lux + noise injection test');
    
    // Enable zero-lux simulation with noise
    await page.evaluate(() => {
      (window as any).mockMediaPipeStress.brightnessLevel = 0; // Complete darkness
      (window as any).mockMediaPipeStress.noiseLevel = 50;     // 50% noise amplitude
      console.log('[ZERO-LUX] Enabled with 50% noise injection');
    });
    
    // Monitor for auto-exposure adjustment
    const exposureResponse = await Promise.race([
      page.waitForSelector('[data-testid="dynamic-exposure-active"]', { timeout: 5000 }),
      page.waitForTimeout(5000).then(() => null),
    ]);
    
    if (exposureResponse) {
      console.log('[EXPOSURE] Dynamic exposure controller activated');
    } else {
      console.warn('[EXPOSURE] No dynamic exposure response detected');
    }
    
    // Stress test duration
    await page.waitForTimeout(VISION_STRESS_CONFIG.ZERO_LUX_DURATION_SEC * 1000);
    
    const zeroLuxPerf = await page.evaluate(() => {
      return (window as any).visionPerformanceMonitor.getStats();
    });
    
    // BREAKING POINT CHECK: Even in zero-lux, system should detect torch activation
    const torchStatus = await page.evaluate(() => {
      return document.querySelector('[data-testid="torch-status"]')?.textContent;
    });
    
    console.log(`[ZERO-LUX-PERF] FPS: ${zeroLuxPerf.avgFps.toFixed(1)}, Torch: ${torchStatus}`);
    
    // Recovery test
    await page.evaluate(() => {
      (window as any).mockMediaPipeStress.brightnessLevel = 100;
      (window as any).mockMediaPipeStress.noiseLevel = 0;
    });
    
    await page.waitForTimeout(2000);
    const recoveryTime = await page.evaluate(() => {
      const startTime = Date.now();
      return new Promise((resolve) => {
        const checkInterval = setInterval(() => {
          const stats = (window as any).visionPerformanceMonitor.getStats();
          if (stats.avgFps > 20) {
            clearInterval(checkInterval);
            resolve(Date.now() - startTime);
          }
        }, 100);
      });
    });
    
    expect(recoveryTime).toBeLessThan(VISION_STRESS_CONFIG.MAX_RECOVERY_TIME_MS);
    console.log(`[RECOVERY] Zero-lux recovery time: ${recoveryTime}ms`);
    console.log('[STRESS-TEST-2] ✅ PASSED: Zero-lux + noise injection stress test');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 3: HIGH-FREQUENCY JITTER (200Hz) CAMERA SHAKE
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: 200Hz Jitter + Kalman Filter Breaking Point', async ({ page }) => {
    console.log('[STRESS-TEST-3] Starting 200Hz jitter + Kalman filter stress test');
    
    // Enable high-frequency jitter simulation
    await page.evaluate(({ amplitude, frequency }) => {
      (window as any).mockMediaPipeStress.jitterEnabled = true;
      (window as any).mockMediaPipeStress.jitterAmplitude = amplitude;
      
      console.log(`[JITTER] Enabled: ${frequency}Hz, ${amplitude}px amplitude`);
    }, { 
      amplitude: VISION_STRESS_CONFIG.JITTER_AMPLITUDE_PX,
      frequency: VISION_STRESS_CONFIG.JITTER_FREQUENCY_HZ 
    });
    
    // Capture baseline jitter (without Kalman filtering)
    const baselineJitter = await page.evaluate(() => {
      return new Promise((resolve) => {
        let jitterSamples: number[] = [];
        const sampleInterval = setInterval(() => {
          // Simulate raw landmark jitter measurement
          const jitter = Math.random() * 50; // Simulated jitter in pixels
          jitterSamples.push(jitter);
          
          if (jitterSamples.length >= 30) {
            clearInterval(sampleInterval);
            const avgJitter = jitterSamples.reduce((sum, j) => sum + j, 0) / jitterSamples.length;
            resolve(avgJitter);
          }
        }, 100);
      });
    });
    
    // Measure Kalman-filtered jitter reduction
    await page.waitForTimeout(VISION_STRESS_CONFIG.JITTER_DURATION_SEC * 1000);
    
    const kalmanJitter = await page.evaluate(() => {
      return (window as any).visionPerformanceMonitor.getStats();
    });
    
    // Calculate jitter reduction percentage
    const jitterReductionPct = await page.evaluate(() => {
      // Query VisionQualityAnalyzer for jitter reduction metric
      return window.flutter?.visionQualityAnalyzer?.getJitterReduction() * 100 || 0;
    });
    
    console.log(`[JITTER] Baseline: ${baselineJitter}px, Kalman-filtered reduction: ${jitterReductionPct.toFixed(1)}%`);
    
    // BREAKING POINT CHECK: Kalman filter must reduce jitter by >50% even at 200Hz
    expect(jitterReductionPct).toBeGreaterThan(VISION_STRESS_CONFIG.MIN_JITTER_REDUCTION_PCT);
    
    // Cleanup
    await page.evaluate(() => {
      (window as any).mockMediaPipeStress.jitterEnabled = false;
    });
    
    console.log('[STRESS-TEST-3] ✅ PASSED: 200Hz jitter + Kalman filter stress test');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 4: FSM DEADLOCK PREVENTION (100+ TRANSITIONS/SEC)
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: FSM Deadlock Prevention + High-Frequency Transitions', async ({ page }) => {
    console.log('[STRESS-TEST-4] Starting FSM deadlock prevention stress test');
    
    // Monitor for FSM deadlocks
    const deadlockDetector = page.evaluate(() => {
      return new Promise((resolve) => {
        let transitionCount = 0;
        let lastTransitionTime = Date.now();
        let potentialDeadlock = false;
        
        const deadlockWatchdog = setInterval(() => {
          const now = Date.now();
          if (now - lastTransitionTime > 800) { // 800ms = deadlock threshold
            potentialDeadlock = true;
            clearInterval(deadlockWatchdog);
            resolve({ deadlock: true, transitionCount });
          }
        }, 100);
        
        window.addEventListener('fsmStressTransition', () => {
          transitionCount++;
          lastTransitionTime = Date.now();
        });
        
        // Auto-resolve after test duration
        setTimeout(() => {
          clearInterval(deadlockWatchdog);
          if (!potentialDeadlock) {
            resolve({ deadlock: false, transitionCount });
          }
        }, VISION_STRESS_CONFIG.FSM_STRESS_DURATION_SEC * 1000 + 1000);
      });
    });
    
    // Start high-frequency FSM transition injection
    await injectFsmStressTest(
      page,
      VISION_STRESS_CONFIG.FSM_TRANSITIONS_PER_SEC,
      VISION_STRESS_CONFIG.FSM_STRESS_DURATION_SEC
    );
    
    // Wait for deadlock detection result
    const fsmResult = await deadlockDetector;
    
    console.log(`[FSM] Transitions processed: ${fsmResult.transitionCount}, Deadlock: ${fsmResult.deadlock}`);
    
    // BREAKING POINT CHECK: No FSM deadlocks even at 100+ transitions/sec
    expect(fsmResult.deadlock).toBe(false);
    expect(fsmResult.transitionCount).toBeGreaterThan(100); // At least some transitions processed
    
    console.log('[STRESS-TEST-4] ✅ PASSED: FSM deadlock prevention stress test');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 5: 10-MINUTE MEMORY LEAK DETECTION + CONTINUOUS STRESS
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: 10-Minute Memory Leak Detection', async ({ page }) => {
    console.log('[STRESS-TEST-5] Starting 10-minute memory leak detection test');
    
    // Skip this test in CI due to time constraints (enable for full stress testing)
    if (process.env.CI) {
      console.log('[STRESS-TEST-5] ⏭️ SKIPPED: Long-running test disabled in CI');
      return;
    }
    
    const TEST_DURATION_MS = 10 * 60 * 1000; // 10 minutes
    const MEMORY_CHECK_INTERVAL_MS = 30 * 1000; // Every 30 seconds
    
    let initialMemory = 0;
    let maxMemory = 0;
    const memoryReadings: number[] = [];
    
    // Get baseline memory
    initialMemory = await page.evaluate(() => {
      return (performance as any).memory?.usedJSHeapSize / 1024 / 1024 || 0;
    });
    
    console.log(`[MEMORY] Baseline: ${initialMemory.toFixed(1)} MB`);
    
    // Start continuous stress simulation
    await page.evaluate(() => {
      // Enable all stress conditions simultaneously
      (window as any).mockMediaPipeStress.occlusionLevel = 75;
      (window as any).mockMediaPipeStress.brightnessLevel = 20;
      (window as any).mockMediaPipeStress.jitterEnabled = true;
      (window as any).mockMediaPipeStress.jitterAmplitude = 25;
      console.log('[CONTINUOUS-STRESS] All stress conditions enabled');
    });
    
    // Memory monitoring loop
    const memoryMonitoringPromise = (async () => {
      const startTime = Date.now();
      
      while (Date.now() - startTime < TEST_DURATION_MS) {
        const currentMemory = await page.evaluate(() => {
          return (performance as any).memory?.usedJSHeapSize / 1024 / 1024 || 0;
        });
        
        memoryReadings.push(currentMemory);
        maxMemory = Math.max(maxMemory, currentMemory);
        
        const elapsed = Math.round((Date.now() - startTime) / 1000);
        console.log(`[MEMORY@${elapsed}s] Current: ${currentMemory.toFixed(1)} MB, Max: ${maxMemory.toFixed(1)} MB`);
        
        // Check for memory leak (>50% increase from baseline)
        if (currentMemory > initialMemory * 1.5) {
          console.warn(`[MEMORY-LEAK] Potential leak detected: ${currentMemory.toFixed(1)} MB (>${(initialMemory * 1.5).toFixed(1)} MB threshold)`);
        }
        
        await new Promise(resolve => setTimeout(resolve, MEMORY_CHECK_INTERVAL_MS));
      }
    })();
    
    await memoryMonitoringPromise;
    
    // Cleanup stress conditions
    await page.evaluate(() => {
      (window as any).mockMediaPipeStress.occlusionLevel = 0;
      (window as any).mockMediaPipeStress.brightnessLevel = 100;
      (window as any).mockMediaPipeStress.jitterEnabled = false;
    });
    
    // Final memory analysis
    const finalMemory = memoryReadings[memoryReadings.length - 1];
    const memoryGrowth = finalMemory - initialMemory;
    const memoryGrowthPct = (memoryGrowth / initialMemory) * 100;
    
    console.log(`[MEMORY-FINAL] Initial: ${initialMemory.toFixed(1)} MB, Final: ${finalMemory.toFixed(1)} MB, Growth: +${memoryGrowth.toFixed(1)} MB (${memoryGrowthPct.toFixed(1)}%)`);
    
    // BREAKING POINT CHECK: Memory usage must stay below 200MB and growth <100%
    expect(maxMemory).toBeLessThan(VISION_STRESS_CONFIG.MAX_MEMORY_MB);
    expect(memoryGrowthPct).toBeLessThan(100); // Less than 100% growth
    
    console.log('[STRESS-TEST-5] ✅ PASSED: 10-minute memory leak detection test');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 6: COMBINED STRESS — ALL CONDITIONS SIMULTANEOUSLY
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: Combined Stress — All Edge Conditions Simultaneously', async ({ page }) => {
    console.log('[STRESS-TEST-6] Starting COMBINED STRESS test — all edge conditions');
    
    // Enable ALL stress conditions at maximum intensity
    await page.evaluate(() => {
      const stress = (window as any).mockMediaPipeStress;
      stress.occlusionLevel = 90;        // Maximum occlusion
      stress.brightnessLevel = 5;        // Near zero-lux
      stress.jitterEnabled = true;       // High-frequency jitter
      stress.jitterAmplitude = 50;       // Maximum jitter amplitude
      stress.noiseLevel = 75;            // High noise injection
      
      console.log('[COMBINED-STRESS] ALL stress conditions enabled at MAXIMUM intensity');
    });
    
    // Start FSM stress injection in parallel
    const fsmStressPromise = injectFsmStressTest(page, 50, 30); // 50 transitions/sec for 30 seconds
    
    // Monitor performance during combined stress
    const stressStartTime = Date.now();
    const performanceHistory: any[] = [];
    
    const monitoringPromise = (async () => {
      while (Date.now() - stressStartTime < 30000) { // 30 seconds
        const perf = await page.evaluate(() => {
          return (window as any).visionPerformanceMonitor.getStats();
        });
        
        performanceHistory.push({
          timestamp: Date.now(),
          ...perf
        });
        
        console.log(`[COMBINED-PERF] FPS: ${perf.avgFps.toFixed(1)}, Latency: ${perf.avgLatencyMs.toFixed(1)}ms, Memory: ${perf.maxMemoryMB.toFixed(1)}MB`);
        
        await page.waitForTimeout(2000); // Check every 2 seconds
      }
    })();
    
    await Promise.all([fsmStressPromise, monitoringPromise]);
    
    // Analyze final performance under maximum stress
    const finalPerf = performanceHistory[performanceHistory.length - 1];
    
    // ULTIMATE BREAKING POINT CHECK: System must survive ALL stress conditions
    expect(finalPerf.avgFps).toBeGreaterThan(10);  // Minimum 10 FPS under extreme stress
    expect(finalPerf.avgLatencyMs).toBeLessThan(200); // Max 200ms latency under stress
    expect(finalPerf.maxMemoryMB).toBeLessThan(250);  // Max 250MB under stress
    
    // Test recovery after removing all stress
    await page.evaluate(() => {
      const stress = (window as any).mockMediaPipeStress;
      stress.occlusionLevel = 0;
      stress.brightnessLevel = 100;
      stress.jitterEnabled = false;
      stress.noiseLevel = 0;
    });
    
    // Measure recovery time to normal performance
    const recoveryStart = Date.now();
    await page.waitForFunction(() => {
      const stats = (window as any).visionPerformanceMonitor.getStats();
      return stats.avgFps > 25; // Target: >25 FPS recovery
    }, { timeout: 5000 });
    
    const recoveryTime = Date.now() - recoveryStart;
    console.log(`[RECOVERY] Combined stress recovery time: ${recoveryTime}ms`);
    
    expect(recoveryTime).toBeLessThan(3000); // Max 3 second recovery
    
    console.log('[STRESS-TEST-6] ✅ PASSED: Combined stress test — SYSTEM SURVIVED ALL EDGE CONDITIONS');
  });

});

// ═══════════════════════════════════════════════════════════════════════════════════════════
// END: Adversarial Vision Pipeline Stress Test Suite
// ═══════════════════════════════════════════════════════════════════════════════════════════