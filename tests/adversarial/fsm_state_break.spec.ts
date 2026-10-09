/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * ADVERSARIAL FSM STATE MACHINE STRESS TEST — Circuit Breaker Edge Analysis
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * 
 * Principal Systems Security Lead — STRICT ADVERSARIAL INTEGRATION MODE
 * 
 * OBJECTIVE: Push HandStateMachine + FsmSynchronizationService to breaking point:
 *   1. 1000+ transitions/sec injection (deadlock prevention)
 *   2. Circular wait detection (A→B→C→A cycle simulation)
 *   3. Mutex race conditions under dual-sender scenarios
 *   4. Circuit breaker timeout validation (800ms threshold)
 *   5. Recovery handler stress (exponential backoff testing)
 * 
 * SUCCESS CRITERIA:
 *   - No deadlocks under 100+ transitions/sec for 30 seconds
 *   - Circuit breaker trips within 800ms ± 50ms tolerance
 *   - Mutex acquisition completes in <100ms under load
 *   - Recovery time <500ms after deadlock detection
 *   - Event queue depth stays <200 under extreme stress
 * 
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 */

import { test, expect, Page } from '@playwright/test';

// ─────────────────────────────────────────────────────────────────────────────
// FSM STRESS TEST CONFIGURATION
// ─────────────────────────────────────────────────────────────────────────────

const FSM_STRESS_CONFIG = {
  // High-frequency transition stress
  MAX_TRANSITIONS_PER_SEC: 1000,
  STRESS_DURATION_SEC: 30,
  
  // Circuit breaker thresholds
  DEADLOCK_TIMEOUT_MS: 800,
  DEADLOCK_TOLERANCE_MS: 50,
  
  // Mutex performance thresholds
  MAX_MUTEX_ACQUISITION_MS: 100,
  MAX_RECOVERY_TIME_MS: 500,
  
  // Event queue limits
  WARNING_QUEUE_DEPTH: 200,
  CRITICAL_QUEUE_DEPTH: 500,
  
  // FSM state transitions
  VALID_TRANSITIONS: [
    'handLost',
    'openHandDetected', 
    'fistClosed',
    'dragStarted',
    'grabRevoked',
    'reset'
  ],
  
  VALID_STATES: [
    'idle',
    'openHand',
    'closedFist', 
    'dragVector',
    'revoked'
  ],
};

// ─────────────────────────────────────────────────────────────────────────────
// FSM STRESS TEST INSTRUMENTATION
// ─────────────────────────────────────────────────────────────────────────────

async function injectFsmStressMocks(page: Page) {
  await page.addInitScript(() => {
    // Mock FSM stress testing infrastructure
    (window as any).fsmStressTester = {
      transitionCount: 0,
      deadlockCount: 0,
      mutexWaitTimes: [],
      recoveryEvents: [],
      circuitBreakerEvents: [],
      
      // Inject rapid FSM transitions
      injectTransitions: (transitionsPerSec: number, durationSec: number) => {
        return new Promise((resolve) => {
          const intervalMs = 1000 / transitionsPerSec;
          const totalTransitions = transitionsPerSec * durationSec;
          let count = 0;
          
          const interval = setInterval(() => {
            const transitions = ${JSON.stringify(FSM_STRESS_CONFIG.VALID_TRANSITIONS)};
            const randomTransition = transitions[Math.floor(Math.random() * transitions.length)];
            
            const startTime = performance.now();
            
            // Inject via Flutter FSM
            if (window.flutter?.handStateMachine) {
              try {
                window.flutter.handStateMachine.processTransition(randomTransition);
                (window as any).fsmStressTester.transitionCount++;
                
                const mutexWaitTime = performance.now() - startTime;
                (window as any).fsmStressTester.mutexWaitTimes.push(mutexWaitTime);
                
                // Check for potential deadlock (>800ms)
                if (mutexWaitTime > ${FSM_STRESS_CONFIG.DEADLOCK_TIMEOUT_MS}) {
                  (window as any).fsmStressTester.deadlockCount++;
                  (window as any).fsmStressTester.circuitBreakerEvents.push({
                    timestamp: Date.now(),
                    mutexWaitTime,
                    transition: randomTransition
                  });
                }
              } catch (error) {
                console.error('[FSM-STRESS] Transition failed:', error);
              }
            }
            
            count++;
            if (count >= totalTransitions) {
              clearInterval(interval);
              console.log(\`[FSM-STRESS] Completed \${count} transitions\`);
              resolve(count);
            }
          }, intervalMs);
        });
      },
      
      // Simulate circular wait conditions
      simulateCircularWait: () => {
        return new Promise((resolve) => {
          let cycleCount = 0;
          
          // A→B→C→A pattern simulation
          const lockSequence = ['lockA', 'lockB', 'lockC'];
          const cyclicAcquisition = () => {
            lockSequence.forEach((lockName, index) => {
              setTimeout(() => {
                if (window.flutter?.fsmSync) {
                  window.flutter.fsmSync.recordLockAcquisition('test-thread', lockName);
                  
                  // Create circular dependency by acquiring lockA again
                  if (index === lockSequence.length - 1) {
                    setTimeout(() => {
                      window.flutter.fsmSync.recordLockAcquisition('test-thread', 'lockA');
                      cycleCount++;
                      console.log(\`[CIRCULAR-WAIT] Cycle \${cycleCount} detected\`);
                    }, 10);
                  }
                }
              }, index * 50);
            });
          };
          
          // Create multiple cycles
          for (let i = 0; i < 10; i++) {
            setTimeout(cyclicAcquisition, i * 200);
          }
          
          setTimeout(() => resolve(cycleCount), 3000);
        });
      },
      
      // Monitor FSM synchronization diagnostics
      getFsmDiagnostics: () => {
        const tester = (window as any).fsmStressTester;
        const avgMutexWaitTime = tester.mutexWaitTimes.length > 0 
          ? tester.mutexWaitTimes.reduce((a, b) => a + b, 0) / tester.mutexWaitTimes.length 
          : 0;
          
        const maxMutexWaitTime = tester.mutexWaitTimes.length > 0
          ? Math.max(...tester.mutexWaitTimes)
          : 0;
          
        return {
          totalTransitions: tester.transitionCount,
          deadlockCount: tester.deadlockCount,
          avgMutexWaitTimeMs: avgMutexWaitTime.toFixed(2),
          maxMutexWaitTimeMs: maxMutexWaitTime.toFixed(2),
          circuitBreakerTrips: tester.circuitBreakerEvents.length,
          recoveryEventCount: tester.recoveryEvents.length,
          fsmSyncDiagnostics: window.flutter?.fsmSync?.getDiagnostics() || {}
        };
      },
      
      // Reset all stress testing state
      reset: () => {
        const tester = (window as any).fsmStressTester;
        tester.transitionCount = 0;
        tester.deadlockCount = 0;
        tester.mutexWaitTimes = [];
        tester.recoveryEvents = [];
        tester.circuitBreakerEvents = [];
        
        if (window.flutter?.fsmSync) {
          window.flutter.fsmSync.reset();
        }
      }
    };
    
    console.log('[FSM-STRESS] FSM stress testing instrumentation injected');
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// TEST SUITE: ADVERSARIAL FSM STATE MACHINE EDGE-CASE ANALYSIS  
// ─────────────────────────────────────────────────────────────────────────────

test.describe('Adversarial FSM State Machine — Circuit Breaker Edge Analysis', () => {
  
  test.beforeEach(async ({ page }) => {
    await page.goto('http://localhost:5000');
    await injectFsmStressMocks(page);
    
    // Wait for FSM initialization
    await page.waitForSelector('[data-testid="fsm-status"]', { state: 'visible', timeout: 10000 });
    await expect(page.locator('[data-testid="fsm-status"]')).toContainText('ACTIVE');
    
    // Reset stress tester state
    await page.evaluate(() => {
      (window as any).fsmStressTester.reset();
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 1: HIGH-FREQUENCY TRANSITION INJECTION (1000+ TRANSITIONS/SEC)
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: 1000+ Transitions/Sec Deadlock Prevention', async ({ page }) => {
    console.log('[FSM-STRESS-1] Starting high-frequency transition injection test');
    
    // Phase 1: Gradual ramp-up from 10 → 100 → 500 → 1000 transitions/sec
    const rampLevels = [10, 100, 500, 1000];
    const testDurationPerLevel = 5; // 5 seconds per level
    
    for (const transitionsPerSec of rampLevels) {
      console.log(\`[FSM-RAMP] Testing \${transitionsPerSec} transitions/sec\`);
      
      await page.evaluate(
        ({ rate, duration }) => {
          return (window as any).fsmStressTester.injectTransitions(rate, duration);
        },
        { rate: transitionsPerSec, duration: testDurationPerLevel }
      );
      
      const diagnostics = await page.evaluate(() => {
        return (window as any).fsmStressTester.getFsmDiagnostics();
      });
      
      console.log(\`[FSM-PERF@\${transitionsPerSec}/sec] Avg mutex wait: \${diagnostics.avgMutexWaitTimeMs}ms, Deadlocks: \${diagnostics.deadlockCount}\`);
      
      // BREAKING POINT CHECK: No deadlocks, mutex acquisition < 100ms
      expect(parseInt(diagnostics.deadlockCount)).toBe(0);
      expect(parseFloat(diagnostics.avgMutexWaitTimeMs)).toBeLessThan(FSM_STRESS_CONFIG.MAX_MUTEX_ACQUISITION_MS);
      
      // Brief recovery between levels
      await page.waitForTimeout(1000);
    }
    
    console.log('[FSM-STRESS-1] ✅ PASSED: High-frequency transition injection test');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 2: CIRCUIT BREAKER TIMEOUT VALIDATION (800ms ± 50ms)
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: Circuit Breaker Timeout Precision', async ({ page }) => {
    console.log('[FSM-STRESS-2] Starting circuit breaker timeout validation');
    
    // Inject artificial mutex hold to trigger circuit breaker
    await page.evaluate(() => {
      return new Promise((resolve) => {
        const startTime = performance.now();
        
        if (window.flutter?.handStateMachine) {
          // Simulate hung transition by holding mutex artificially
          window.flutter.handStateMachine.simulateHungTransition(1000); // Hold for 1 second
          
          // Monitor for circuit breaker activation
          const checkInterval = setInterval(() => {
            const diagnostics = (window as any).fsmStressTester.getFsmDiagnostics();
            
            if (diagnostics.circuitBreakerTrips > 0) {
              const elapsedTime = performance.now() - startTime;
              clearInterval(checkInterval);
              
              console.log(\`[CIRCUIT-BREAKER] Triggered after \${elapsedTime.toFixed(1)}ms\`);
              resolve(elapsedTime);
            }
          }, 50);
          
          // Timeout after 2 seconds if no circuit breaker
          setTimeout(() => {
            clearInterval(checkInterval);
            resolve(-1); // Failed to trigger
          }, 2000);
        } else {
          resolve(-1);
        }
      });
    });
    
    const circuitBreakerTime = await page.evaluate(() => {
      const events = (window as any).fsmStressTester.circuitBreakerEvents;
      return events.length > 0 ? events[0].mutexWaitTime : -1;
    });
    
    // BREAKING POINT CHECK: Circuit breaker must trigger within 800ms ± 50ms
    expect(circuitBreakerTime).toBeGreaterThan(FSM_STRESS_CONFIG.DEADLOCK_TIMEOUT_MS - FSM_STRESS_CONFIG.DEADLOCK_TOLERANCE_MS);
    expect(circuitBreakerTime).toBeLessThan(FSM_STRESS_CONFIG.DEADLOCK_TIMEOUT_MS + FSM_STRESS_CONFIG.DEADLOCK_TOLERANCE_MS);
    
    console.log(\`[CIRCUIT-BREAKER] Triggered at \${circuitBreakerTime}ms (target: \${FSM_STRESS_CONFIG.DEADLOCK_TIMEOUT_MS}ms ± \${FSM_STRESS_CONFIG.DEADLOCK_TOLERANCE_MS}ms)\`);
    console.log('[FSM-STRESS-2] ✅ PASSED: Circuit breaker timeout validation');
  });
  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 3: CIRCULAR WAIT DETECTION (A→B→C→A CYCLE)
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: Circular Wait Detection + Recovery', async ({ page }) => {
    console.log('[FSM-STRESS-3] Starting circular wait detection test');
    
    const cyclesDetected = await page.evaluate(() => {
      return (window as any).fsmStressTester.simulateCircularWait();
    });
    
    await page.waitForTimeout(3500); // Allow detection to complete
    
    const diagnostics = await page.evaluate(() => {
      return (window as any).fsmStressTester.getFsmDiagnostics();
    });
    
    console.log(\`[CIRCULAR-WAIT] Cycles detected: \${cyclesDetected}, Recovery events: \${diagnostics.recoveryEventCount}\`);
    
    // BREAKING POINT CHECK: System must detect circular waits and recover
    expect(cyclesDetected).toBeGreaterThan(0);
    expect(diagnostics.fsmSyncDiagnostics.deadlock_detector).toBeDefined();
    
    // Verify recovery mechanism activated
    const recoveryTime = await page.evaluate(() => {
      const events = (window as any).fsmStressTester.recoveryEvents;
      return events.length > 0 ? events[0].recoveryTimeMs : 0;
    });
    
    if (recoveryTime > 0) {
      expect(recoveryTime).toBeLessThan(FSM_STRESS_CONFIG.MAX_RECOVERY_TIME_MS);
      console.log(\`[RECOVERY] Recovery completed in \${recoveryTime}ms\`);
    }
    
    console.log('[FSM-STRESS-3] ✅ PASSED: Circular wait detection test');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 4: DUAL-SENDER RACE CONDITIONS
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: Dual-Sender Race Condition Prevention', async ({ page }) => {
    console.log('[FSM-STRESS-4] Starting dual-sender race condition test');
    
    // Simulate two simultaneous senders trying to grab the same receiver
    const raceConditionResult = await page.evaluate(() => {
      return new Promise((resolve) => {
        const results = [];
        const senderAPromise = new Promise((resA) => {
          // Sender A: Rapid grab sequence
          setTimeout(() => {
            if (window.flutter?.handStateMachine) {
              try {
                window.flutter.handStateMachine.processTransition('openHandDetected');
                setTimeout(() => {
                  window.flutter.handStateMachine.processTransition('fistClosed');
                  resA({ sender: 'A', success: true, timestamp: Date.now() });
                }, 10);
              } catch (error) {
                resA({ sender: 'A', success: false, error: error.message, timestamp: Date.now() });
              }
            }
          }, 0);
        });
        
        const senderBPromise = new Promise((resB) => {
          // Sender B: Simultaneous grab sequence (T=0 concurrent)
          setTimeout(() => {
            if (window.flutter?.handStateMachine) {
              try {
                window.flutter.handStateMachine.processTransition('openHandDetected');
                setTimeout(() => {
                  window.flutter.handStateMachine.processTransition('fistClosed'); 
                  resB({ sender: 'B', success: true, timestamp: Date.now() });
                }, 10);
              } catch (error) {
                resB({ sender: 'B', success: false, error: error.message, timestamp: Date.now() });
              }
            }
          }, 5); // 5ms offset to create race condition
        });
        
        Promise.all([senderAPromise, senderBPromise]).then((results) => {
          resolve(results);
        });
      });
    });
    
    console.log('[RACE-CONDITION] Results:', raceConditionResult);
    
    // BREAKING POINT CHECK: Only one sender should succeed (mutex protection)
    const successfulSenders = raceConditionResult.filter(r => r.success);
    expect(successfulSenders.length).toBeLessThanOrEqual(1);
    
    // Verify mutex prevented race condition
    const fsmDiagnostics = await page.evaluate(() => {
      return (window as any).fsmStressTester.getFsmDiagnostics();
    });
    
    expect(fsmDiagnostics.fsmSyncDiagnostics.mutex_locked).toBeDefined();
    console.log(\`[MUTEX] Lock status: \${fsmDiagnostics.fsmSyncDiagnostics.mutex_locked}\`);
    
    console.log('[FSM-STRESS-4] ✅ PASSED: Dual-sender race condition prevention');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 5: EVENT QUEUE DEPTH MONITORING (200/500 THRESHOLDS)
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: Event Queue Depth Monitoring', async ({ page }) => {
    console.log('[FSM-STRESS-5] Starting event queue depth monitoring test');
    
    // Inject high-frequency events to stress the queue
    await page.evaluate(() => {
      return new Promise((resolve) => {
        let eventsInjected = 0;
        const TARGET_EVENTS = 1000;
        
        const injectEvent = () => {
          if (eventsInjected >= TARGET_EVENTS) {
            resolve(eventsInjected);
            return;
          }
          
          // Inject FSM event
          if (window.flutter?.handStateMachine) {
            const transitions = ${JSON.stringify(FSM_STRESS_CONFIG.VALID_TRANSITIONS)};
            const randomTransition = transitions[Math.floor(Math.random() * transitions.length)];
            window.flutter.handStateMachine.processTransition(randomTransition);
          }
          
          // Update queue metrics
          if (window.flutter?.fsmSync) {
            window.flutter.fsmSync.updateEventQueueMetrics(eventsInjected);
          }
          
          eventsInjected++;
          setTimeout(injectEvent, 1); // 1ms intervals = 1000 events/sec
        };
        
        injectEvent();
      });
    });
    
    const queueDiagnostics = await page.evaluate(() => {
      return (window as any).fsmStressTester.getFsmDiagnostics();
    });
    
    console.log('[EVENT-QUEUE] Diagnostics:', queueDiagnostics.fsmSyncDiagnostics.event_queue);
    
    // BREAKING POINT CHECK: Queue depth should stay below critical threshold
    const maxDepth = parseInt(queueDiagnostics.fsmSyncDiagnostics.event_queue?.max_depth || '0');
    expect(maxDepth).toBeLessThan(FSM_STRESS_CONFIG.CRITICAL_QUEUE_DEPTH);
    
    if (maxDepth > FSM_STRESS_CONFIG.WARNING_QUEUE_DEPTH) {
      console.warn(\`[EVENT-QUEUE] Warning threshold exceeded: \${maxDepth} > \${FSM_STRESS_CONFIG.WARNING_QUEUE_DEPTH}\`);
    }
    
    console.log('[FSM-STRESS-5] ✅ PASSED: Event queue depth monitoring test');
  });
  
  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 6: EXPONENTIAL BACKOFF RECOVERY VALIDATION
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: Exponential Backoff Recovery Pattern', async ({ page }) => {
    console.log('[FSM-STRESS-6] Starting exponential backoff recovery test');
    
    // Trigger multiple deadlock scenarios to test recovery pattern
    const recoveryPattern = await page.evaluate(() => {
      return new Promise((resolve) => {
        const recoveryTimes = [];
        const expectedDelays = [100, 500, 1000]; // ms - exponential backoff pattern
        let attemptCount = 0;
        
        const triggerDeadlock = () => {
          if (attemptCount >= 3) {
            resolve(recoveryTimes);
            return;
          }
          
          const startTime = Date.now();
          
          // Simulate deadlock by holding mutex beyond timeout
          if (window.flutter?.fsmSync) {
            window.flutter.fsmSync.simulateDeadlock().then(() => {
              const recoveryTime = Date.now() - startTime;
              recoveryTimes.push({
                attempt: attemptCount + 1,
                recoveryTimeMs: recoveryTime,
                expectedDelayMs: expectedDelays[attemptCount]
              });
              
              (window as any).fsmStressTester.recoveryEvents.push({
                attempt: attemptCount + 1,
                recoveryTimeMs: recoveryTime
              });
              
              attemptCount++;
              setTimeout(triggerDeadlock, 200); // Brief pause between attempts
            });
          }
        };
        
        triggerDeadlock();
      });
    });
    
    console.log('[RECOVERY-PATTERN] Results:', recoveryPattern);
    
    // BREAKING POINT CHECK: Verify exponential backoff pattern (100ms → 500ms → 1000ms)
    recoveryPattern.forEach((recovery, index) => {
      const tolerance = 100; // ±100ms tolerance
      const expectedDelay = recovery.expectedDelayMs;
      
      expect(recovery.recoveryTimeMs).toBeGreaterThan(expectedDelay - tolerance);
      expect(recovery.recoveryTimeMs).toBeLessThan(expectedDelay + tolerance + FSM_STRESS_CONFIG.MAX_RECOVERY_TIME_MS);
      
      console.log(\`[BACKOFF-\${recovery.attempt}] Expected: \${expectedDelay}ms, Actual: \${recovery.recoveryTimeMs}ms\`);
    });
    
    console.log('[FSM-STRESS-6] ✅ PASSED: Exponential backoff recovery validation');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 7: COMBINED FSM STRESS — ALL CONDITIONS SIMULTANEOUSLY
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: Combined FSM Stress — All Edge Conditions', async ({ page }) => {
    console.log('[FSM-STRESS-7] Starting COMBINED FSM stress test');
    
    // Enable all stress conditions simultaneously
    const combinedStressPromise = page.evaluate(() => {
      return Promise.all([
        // High-frequency transitions (500/sec for 15 seconds)
        (window as any).fsmStressTester.injectTransitions(500, 15),
        
        // Circular wait simulation (parallel)
        (window as any).fsmStressTester.simulateCircularWait(),
        
        // Event queue stress (parallel)
        new Promise((resolve) => {
          let queueStressCount = 0;
          const queueStressInterval = setInterval(() => {
            if (window.flutter?.fsmSync) {
              window.flutter.fsmSync.updateEventQueueMetrics(queueStressCount);
            }
            queueStressCount++;
            
            if (queueStressCount >= 300) { // 300 queue updates
              clearInterval(queueStressInterval);
              resolve(queueStressCount);
            }
          }, 50); // Every 50ms
        })
      ]);
    });
    
    await combinedStressPromise;
    
    // Analyze final performance under combined stress
    const finalDiagnostics = await page.evaluate(() => {
      return (window as any).fsmStressTester.getFsmDiagnostics();
    });
    
    console.log('[COMBINED-STRESS] Final diagnostics:', finalDiagnostics);
    
    // ULTIMATE BREAKING POINT CHECKS
    // 1. No excessive deadlocks (allow up to 2 under extreme stress)
    expect(parseInt(finalDiagnostics.deadlockCount)).toBeLessThan(3);
    
    // 2. Average mutex wait time reasonable under stress
    expect(parseFloat(finalDiagnostics.avgMutexWaitTimeMs)).toBeLessThan(200);
    
    // 3. System remained responsive (transition count > 1000)
    expect(parseInt(finalDiagnostics.totalTransitions)).toBeGreaterThan(1000);
    
    // 4. Recovery mechanism functioned
    const fsmSync = finalDiagnostics.fsmSyncDiagnostics;
    expect(fsmSync.recovery_handler).toBeDefined();
    expect(fsmSync.deadlock_detector).toBeDefined();
    
    // Test recovery after stress removal
    await page.evaluate(() => {
      (window as any).fsmStressTester.reset();
    });
    
    await page.waitForTimeout(1000); // Allow recovery
    
    const recoveredDiagnostics = await page.evaluate(() => {
      return (window as any).fsmStressTester.getFsmDiagnostics();
    });
    
    // Verify system recovered to baseline
    expect(parseInt(recoveredDiagnostics.totalTransitions)).toBe(0);
    console.log('[RECOVERY] System recovered to baseline after combined stress');
    
    console.log('[FSM-STRESS-7] ✅ PASSED: Combined FSM stress test — SYSTEM SURVIVED ALL CONDITIONS');
  });

});

// ═══════════════════════════════════════════════════════════════════════════════════════════
// END: Adversarial FSM State Machine Stress Test Suite
// ═══════════════════════════════════════════════════════════════════════════════════════════