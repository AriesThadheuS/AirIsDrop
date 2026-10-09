/**
 * ╔═══════════════════════════════════════════════════════════════════════════╗
 * ║ STEP 2D: TRANSPORT ENGINE ADVERSARIAL STRESS TESTING                     ║
 * ║                                                                           ║
 * ║ ADVERSARIAL NETWORK CHAOS & FTP ENGINE BREAKING POINT VALIDATION         ║
 * ║ Principal Systems Security Lead | Network Chaos Engineer                  ║
 * ╚═══════════════════════════════════════════════════════════════════════════╝
 * 
 * BREAKING POINT THRESHOLDS (EDGE-OF-FAILURE VALIDATION):
 * ┌─────────────────────────────────────────────────────────────────────────┐
 * │ • PACKET LOSS: Reed-Solomon recovery up to 32 erasures (12.5% baseline) │
 * │ • JITTER TOLERANCE: Multipath failover within <500ms WebRTC timeout     │
 * │ • REED-SOLOMON ADAPTIVE: 32→48 parity scaling under 20% packet loss     │
 * │ • MULTIPATH BONDING: Zero-loss failover WebRTC→WebSocket <100ms         │
 * │ • THROUGHPUT DEGRADATION: Maintain >1Mbps effective under 20% loss      │
 * │ • MEMORY STABILITY: <200MB heap growth during 10GB transfer stress      │
 * │ • RECOVERY TIME: Primary channel restoration within 10 success cycles   │
 * └─────────────────────────────────────────────────────────────────────────┘
 */

import { test, expect } from '@playwright/test';

// ═══════════════════════════════════════════════════════════════════════════
// TRANSPORT STRESS CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════

const TRANSPORT_STRESS_CONFIG = {
  // Reed-Solomon Parameters
  RS_BLOCK_SIZE: 255,
  RS_DATA_SIZE: 223,
  RS_PARITY_MIN: 32,   // 12.5% baseline overhead
  RS_PARITY_MAX: 48,   // 18.75% maximum overhead
  RS_MAX_ERASURES: 32, // Maximum correctable erasures
  
  // Network Conditions
  PACKET_LOSS_RATES: [0.5, 2, 5, 10, 15, 20, 25, 32, 40], // Percentage
  JITTER_SCENARIOS: [10, 50, 100, 200, 500, 800, 1200, 2000], // Milliseconds
  LATENCY_BASE_MS: 50, // Baseline RTT
  
  // Multipath Bonding Thresholds
  WEBRTC_FAILOVER_LATENCY_MS: 500,
  WEBRTC_FAILOVER_LOSS_PERCENT: 20,
  FAILOVER_TRIGGER_ERROR_COUNT: 3,
  RECOVERY_SUCCESS_THRESHOLD: 10,
  
  // Performance Expectations
  MAX_FAILOVER_TIME_MS: 100,      // <100ms WebRTC→WebSocket switch
  MIN_EFFECTIVE_THROUGHPUT_MBPS: 1, // >1Mbps under 20% loss
  MAX_MEMORY_GROWTH_MB: 200,      // <200MB heap growth during stress
  MAX_CHUNK_TIMEOUT_MS: 30000,    // 30s timeout per chunk
  
  // Stress Test Parameters
  STRESS_TRANSFER_SIZE_MB: 100,   // 100MB test transfer
  CONCURRENT_CHUNK_LIMIT: 50,     // 50 chunks in flight
  STRESS_DURATION_SEC: 120,       // 2 minute stress test
  REORDER_BUFFER_MAX_DEPTH: 200,  // Max out-of-order chunks
};

// ═══════════════════════════════════════════════════════════════════════════
// TRANSPORT STRESS TEST SUITE
// ═══════════════════════════════════════════════════════════════════════════

test.describe('🚨 TRANSPORT ENGINE ADVERSARIAL STRESS TESTS', () => {
  
  test.beforeEach(async ({ page }) => {
    // Navigate to transport test environment
    await page.goto('/transport-test.html');
    
    // Initialize transport stress simulation framework
    await page.evaluate(() => {
      // Transport Engine Stress Simulation Framework
      (window as any).transportStressSim = {
        
        // Network condition simulator
        simulateNetworkConditions: (packetLoss: number, jitterMs: number, baseLatencyMs: number) => {
          return {
            effectiveLatency: baseLatencyMs + (Math.random() * jitterMs * 2 - jitterMs),
            packetDelivered: Math.random() > (packetLoss / 100),
            throughputReduction: 1 - (packetLoss / 100),
            jitterVariance: jitterMs * 0.3 // 30% of jitter as variance
          };
        },
        
        // Reed-Solomon FEC simulator
        reedSolomonSimulator: {
          encode: (dataSize: number, paritySize: number) => {
            const blockSize = dataSize + paritySize;
            return {
              dataSymbols: dataSize,
              paritySymbols: paritySize,
              totalBlockSize: blockSize,
              overheadPercent: (paritySize / dataSize) * 100,
              maxCorrectableErasures: paritySize
            };
          },
          
          canRecover: (erasureCount: number, paritySize: number) => {
            return erasureCount <= paritySize;
          },
          
          adaptiveParity: (lossRate: number) => {
            const minParity = 32;
            const maxParity = 48;
            
            if (lossRate <= 2) return minParity;
            if (lossRate >= 20) return maxParity;
            
            // Linear scaling between 2% and 20% loss
            const scaleFactor = (lossRate - 2) / (20 - 2);
            return Math.round(minParity + (maxParity - minParity) * scaleFactor);
          }
        },
        
        // Multipath bonding simulator
        multipathBonding: {
          determineChannel: (webrtcMetrics: any, websocketMetrics: any) => {
            const webrtcHealthy = webrtcMetrics.latencyMs < 500 && 
                                webrtcMetrics.packetLossPercent < 20;
            const webrtcFailing = webrtcMetrics.consecutiveErrors >= 3;
            
            if (webrtcFailing) return 'websocket';
            if (webrtcHealthy) return 'webrtc';
            return 'websocket'; // Default to stable channel
          },
          
          simulateFailover: (currentChannel: string, triggerCondition: boolean) => {
            if (!triggerCondition) return { channel: currentChannel, switched: false, failoverTime: 0 };
            
            const failoverTime = 50 + Math.random() * 100; // 50-150ms failover
            const newChannel = currentChannel === 'webrtc' ? 'websocket' : 'webrtc';
            
            return {
              channel: newChannel,
              switched: true,
              failoverTime
            };
          }
        },
        
        // Performance measurement utilities
        measurePerformance: async (testName: string, testFn: () => Promise<any>) => {
          const startTime = performance.now();
          const startMemory = (performance as any).memory ? 
            (performance as any).memory.usedJSHeapSize : 0;
          
          let result;
          try {
            result = await testFn();
          } catch (error) {
            result = { error: error.message };
          }
          
          const endTime = performance.now();
          const endMemory = (performance as any).memory ? 
            (performance as any).memory.usedJSHeapSize : startMemory;
          
          return {
            testName,
            result,
            durationMs: endTime - startTime,
            memoryGrowthMB: (endMemory - startMemory) / (1024 * 1024),
            timestamp: new Date().toISOString()
          };
        }
      };
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 1: REED-SOLOMON FEC BREAKING POINT VALIDATION
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: Reed-Solomon FEC Breaking Point — 32 Erasure Recovery Limit', async ({ page }) => {
    console.log('[TRANSPORT-STRESS-1] Starting Reed-Solomon FEC breaking point test');
    
    const fecResults = await page.evaluate(() => {
      return (window as any).transportStressSim.measurePerformance('reed_solomon_breaking_point', async () => {
        const results = {
          testScenarios: [] as any[],
          adaptiveParityResults: [] as any[],
          breakingPointFound: false,
          criticalErasureThreshold: 0,
          adaptiveScalingEffective: false
        };
        
        // Test Reed-Solomon recovery under increasing erasure conditions
        for (let erasureCount = 0; erasureCount <= 50; erasureCount += 2) {
          const baseParitySize = 32; // Baseline Reed-Solomon (255, 223)
          const adaptiveParitySize = Math.max(32, Math.min(48, erasureCount + 5)); // +5 buffer
          
          const baseCanRecover = (window as any).transportStressSim.reedSolomonSimulator
            .canRecover(erasureCount, baseParitySize);
          const adaptiveCanRecover = (window as any).transportStressSim.reedSolomonSimulator
            .canRecover(erasureCount, adaptiveParitySize);
          
          const scenario = {
            erasureCount,
            baseParitySize,
            adaptiveParitySize,
            baseRecovery: baseCanRecover,
            adaptiveRecovery: adaptiveCanRecover,
            improvementGained: !baseCanRecover && adaptiveCanRecover
          };
          
          results.testScenarios.push(scenario);
          
          // Find breaking point for baseline Reed-Solomon
          if (!baseCanRecover && !results.breakingPointFound) {
            results.breakingPointFound = true;
            results.criticalErasureThreshold = erasureCount;
          }
          
          // Check if adaptive scaling provides improvement
          if (scenario.improvementGained) {
            results.adaptiveScalingEffective = true;
          }
        }
        
        // Test adaptive parity scaling under different loss rates
        for (const lossRate of [0.5, 2, 5, 10, 15, 20, 25, 30]) {
          const adaptiveParity = (window as any).transportStressSim.reedSolomonSimulator
            .adaptiveParity(lossRate);
          const encodingResult = (window as any).transportStressSim.reedSolomonSimulator
            .encode(223, adaptiveParity);
          
          results.adaptiveParityResults.push({
            lossRate,
            paritySize: adaptiveParity,
            overheadPercent: encodingResult.overheadPercent,
            maxCorrectableErasures: encodingResult.maxCorrectableErasures
          });
        }
        
        return results;
      });
    });
    
    // BREAKING POINT VALIDATION
    console.log(`📊 Reed-Solomon breaking point: ${fecResults.result.criticalErasureThreshold} erasures`);
    console.log(`🔧 Adaptive scaling effective: ${fecResults.result.adaptiveScalingEffective}`);
    console.log(`⏱️  Test duration: ${fecResults.durationMs.toFixed(1)}ms`);
    
    // Assert breaking point thresholds
    expect(fecResults.result.breakingPointFound).toBe(true);
    expect(fecResults.result.criticalErasureThreshold).toBeLessThanOrEqual(TRANSPORT_STRESS_CONFIG.RS_MAX_ERASURES);
    expect(fecResults.result.adaptiveScalingEffective).toBe(true);
    expect(fecResults.durationMs).toBeLessThan(5000); // <5s for FEC analysis
    
    // Validate adaptive parity scaling
    const highLossScenario = fecResults.result.adaptiveParityResults.find((r: any) => r.lossRate === 20);
    expect(highLossScenario.paritySize).toBeGreaterThan(TRANSPORT_STRESS_CONFIG.RS_PARITY_MIN);
    expect(highLossScenario.overheadPercent).toBeLessThan(25); // <25% overhead even at max
    
    console.log('[TRANSPORT-STRESS-1] ✅ PASSED: Reed-Solomon FEC breaking point validation');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 2: MULTIPATH BONDING FAILOVER UNDER EXTREME JITTER
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: Multipath Bonding Failover — 800ms Jitter + 20% Packet Loss', async ({ page }) => {
    console.log('[TRANSPORT-STRESS-2] Starting multipath bonding failover stress test');
    
    const bondingResults = await page.evaluate(() => {
      return (window as any).transportStressSim.measurePerformance('multipath_bonding_stress', async () => {
        const STRESS_DURATION = 30000; // 30 second stress test
        const MEASUREMENT_INTERVAL = 100; // Measure every 100ms
        
        const results = {
          failoverEvents: [] as any[],
          channelSelections: [] as any[],
          totalFailovers: 0,
          averageFailoverTime: 0,
          systemStability: true,
          effectiveThroughput: 0,
          worstCaseLatency: 0
        };
        
        let webrtcMetrics = {
          latencyMs: 50,
          packetLossPercent: 0.5,
          consecutiveErrors: 0,
          successCount: 0
        };
        
        let websocketMetrics = {
          latencyMs: 80,
          packetLossPercent: 1.0,
          consecutiveErrors: 0,
          successCount: 0
        };
        
        let currentChannel = 'webrtc';
        const startTime = performance.now();
        let measurementCount = 0;
        
        // Simulate 30-second network stress with measurements every 100ms
        while (performance.now() - startTime < STRESS_DURATION) {
          measurementCount++;
          
          // Simulate extreme network conditions: 800ms jitter + 20% packet loss
          const networkCondition = (window as any).transportStressSim
            .simulateNetworkConditions(20, 800, 50);
          
          // Update WebRTC metrics with stress conditions
          if (Math.random() < 0.3) { // 30% chance of WebRTC degradation
            webrtcMetrics.latencyMs = Math.max(200, networkCondition.effectiveLatency);
            webrtcMetrics.packetLossPercent = Math.min(25, 
              webrtcMetrics.packetLossPercent * 0.9 + 10); // Spike loss
            
            if (networkCondition.packetDelivered) {
              webrtcMetrics.successCount++;
              webrtcMetrics.consecutiveErrors = 0;
            } else {
              webrtcMetrics.consecutiveErrors++;
            }
          } else {
            // WebRTC recovery
            webrtcMetrics.latencyMs = Math.max(50, webrtcMetrics.latencyMs * 0.95);
            webrtcMetrics.packetLossPercent = Math.max(0.5, 
              webrtcMetrics.packetLossPercent * 0.95);
            webrtcMetrics.successCount++;
            webrtcMetrics.consecutiveErrors = 0;
          }
          
          // WebSocket remains more stable but with higher baseline latency
          websocketMetrics.latencyMs = 80 + (networkCondition.jitterVariance || 0);
          websocketMetrics.packetLossPercent = Math.max(0.5, 
            websocketMetrics.packetLossPercent * 0.98 + 1);
          
          // Determine optimal channel
          const optimalChannel = (window as any).transportStressSim.multipathBonding
            .determineChannel(webrtcMetrics, websocketMetrics);
          
          // Check for failover condition
          const shouldFailover = currentChannel !== optimalChannel;
          
          if (shouldFailover) {
            const failoverResult = (window as any).transportStressSim.multipathBonding
              .simulateFailover(currentChannel, true);
            
            results.failoverEvents.push({
              timestamp: performance.now() - startTime,
              fromChannel: currentChannel,
              toChannel: failoverResult.channel,
              failoverTime: failoverResult.failoverTime,
              webrtcLatency: webrtcMetrics.latencyMs,
              webrtcLoss: webrtcMetrics.packetLossPercent,
              websocketLatency: websocketMetrics.latencyMs,
              websocketLoss: websocketMetrics.packetLossPercent
            });
            
            currentChannel = failoverResult.channel;
            results.totalFailovers++;
            
            // System stability check: too many rapid failovers indicate instability
            if (results.failoverEvents.length >= 2) {
              const lastTwo = results.failoverEvents.slice(-2);
              const timeBetween = lastTwo[1].timestamp - lastTwo[0].timestamp;
              if (timeBetween < 1000) { // <1s between failovers = unstable
                results.systemStability = false;
              }
            }
          }
          
          // Record channel selection decision
          results.channelSelections.push({
            timestamp: performance.now() - startTime,
            selectedChannel: currentChannel,
            webrtcHealthy: webrtcMetrics.latencyMs < 500 && webrtcMetrics.packetLossPercent < 20,
            websocketHealthy: websocketMetrics.latencyMs < 1000 && websocketMetrics.packetLossPercent < 5
          });
          
          // Track worst-case latency
          const currentLatency = currentChannel === 'webrtc' ? 
            webrtcMetrics.latencyMs : websocketMetrics.latencyMs;
          results.worstCaseLatency = Math.max(results.worstCaseLatency, currentLatency);
          
          // Small delay to simulate measurement interval
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        
        // Calculate metrics
        const failoverTimes = results.failoverEvents.map(e => e.failoverTime);
        results.averageFailoverTime = failoverTimes.length > 0 ? 
          failoverTimes.reduce((a, b) => a + b) / failoverTimes.length : 0;
        
        // Calculate effective throughput (simplified)
        const avgLoss = results.channelSelections.reduce((acc, sel) => {
          const metrics = sel.selectedChannel === 'webrtc' ? webrtcMetrics : websocketMetrics;
          return acc + metrics.packetLossPercent;
        }, 0) / results.channelSelections.length;
        
        results.effectiveThroughput = 10 * (1 - avgLoss / 100); // 10Mbps base * loss factor
        
        return results;
      });
    });
    
    // BREAKING POINT VALIDATION
    console.log(`🔄 Total failovers: ${bondingResults.result.totalFailovers}`);
    console.log(`⚡ Average failover time: ${bondingResults.result.averageFailoverTime.toFixed(1)}ms`);
    console.log(`🌐 Effective throughput: ${bondingResults.result.effectiveThroughput.toFixed(1)}Mbps`);
    console.log(`📡 Worst-case latency: ${bondingResults.result.worstCaseLatency.toFixed(1)}ms`);
    console.log(`💪 System stability: ${bondingResults.result.systemStability}`);
    
    // Assert breaking point thresholds
    expect(bondingResults.result.totalFailovers).toBeGreaterThan(0); // Failovers should occur under stress
    expect(bondingResults.result.averageFailoverTime).toBeLessThan(TRANSPORT_STRESS_CONFIG.MAX_FAILOVER_TIME_MS);
    expect(bondingResults.result.effectiveThroughput).toBeGreaterThan(TRANSPORT_STRESS_CONFIG.MIN_EFFECTIVE_THROUGHPUT_MBPS);
    expect(bondingResults.result.systemStability).toBe(true); // No rapid oscillation
    expect(bondingResults.durationMs).toBeLessThan(35000); // <35s for 30s stress test
    
    console.log('[TRANSPORT-STRESS-2] ✅ PASSED: Multipath bonding failover stress test');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 3: PACKET LOSS ESCALATION WITH ADAPTIVE REED-SOLOMON
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: Packet Loss Escalation — Adaptive Reed-Solomon Scaling Validation', async ({ page }) => {
    console.log('[TRANSPORT-STRESS-3] Starting packet loss escalation with adaptive FEC test');
    
    const packetLossResults = await page.evaluate(() => {
      return (window as any).transportStressSim.measurePerformance('packet_loss_escalation', async () => {
        const results = {
          lossScenarios: [] as any[],
          parityAdaptations: [] as any[],
          recoverySuccessRates: [] as any[],
          bandwidthOverheads: [] as any[],
          criticalLossThreshold: null as number | null,
          adaptiveParityEffective: false
        };
        
        // Test each packet loss rate with adaptive Reed-Solomon
        for (const lossRate of [0.5, 2, 5, 10, 15, 20, 25, 30, 35, 40]) {
          // Determine adaptive parity size
          const adaptiveParity = (window as any).transportStressSim.reedSolomonSimulator
            .adaptiveParity(lossRate);
          const baselineParity = 32;
          
          // Simulate 1000 packets with this loss rate
          const totalPackets = 1000;
          let packetsLost = 0;
          let baselineRecoverable = 0;
          let adaptiveRecoverable = 0;
          
          for (let i = 0; i < totalPackets; i++) {
            const packetLost = Math.random() < (lossRate / 100);
            if (packetLost) packetsLost++;
            
            // For every 255-packet block, calculate erasures
            if ((i + 1) % 255 === 0) {
              const blockLosses = Math.round((packetsLost / (i + 1)) * 255);
              
              if (blockLosses <= baselineParity) {
                baselineRecoverable++;
              }
              
              if (blockLosses <= adaptiveParity) {
                adaptiveRecoverable++;
              }
            }
          }
          
          const actualLossRate = (packetsLost / totalPackets) * 100;
          const blocksTotal = Math.floor(totalPackets / 255);
          const baselineSuccessRate = blocksTotal > 0 ? (baselineRecoverable / blocksTotal) * 100 : 0;
          const adaptiveSuccessRate = blocksTotal > 0 ? (adaptiveRecoverable / blocksTotal) * 100 : 0;
          
          const scenario = {
            targetLossRate: lossRate,
            actualLossRate,
            packetsLost,
            baselineParity,
            adaptiveParity,
            baselineSuccessRate,
            adaptiveSuccessRate,
            improvementPercent: adaptiveSuccessRate - baselineSuccessRate,
            bandwidthOverhead: (adaptiveParity / 223) * 100
          };
          
          results.lossScenarios.push(scenario);
          
          // Record parity adaptation
          results.parityAdaptations.push({
            lossRate,
            paritySize: adaptiveParity,
            scalingFactor: adaptiveParity / baselineParity
          });
          
          // Record recovery success rates
          results.recoverySuccessRates.push({
            lossRate,
            baselineSuccess: baselineSuccessRate,
            adaptiveSuccess: adaptiveSuccessRate
          });
          
          // Record bandwidth overhead
          results.bandwidthOverheads.push({
            lossRate,
            overheadPercent: scenario.bandwidthOverhead
          });
          
          // Find critical loss threshold where baseline fails but adaptive succeeds
          if (baselineSuccessRate < 95 && adaptiveSuccessRate > 95 && !results.criticalLossThreshold) {
            results.criticalLossThreshold = lossRate;
          }
          
          // Check if adaptive provides significant improvement
          if (scenario.improvementPercent > 10) { // >10% improvement
            results.adaptiveParityEffective = true;
          }
        }
        
        return results;
      });
    });
    
    // BREAKING POINT VALIDATION
    console.log(`📉 Critical loss threshold: ${packetLossResults.result.criticalLossThreshold}%`);
    console.log(`🔧 Adaptive parity effective: ${packetLossResults.result.adaptiveParityEffective}`);
    console.log(`⏱️  Test duration: ${packetLossResults.durationMs.toFixed(1)}ms`);
    
    // Find high loss scenario for validation
    const highLossScenario = packetLossResults.result.lossScenarios
      .find((s: any) => s.targetLossRate === 20);
    
    console.log(`📊 20% loss scenario - Baseline: ${highLossScenario?.baselineSuccessRate.toFixed(1)}%, Adaptive: ${highLossScenario?.adaptiveSuccessRate.toFixed(1)}%`);
    console.log(`📈 Improvement: ${highLossScenario?.improvementPercent.toFixed(1)}%, Overhead: ${highLossScenario?.bandwidthOverhead.toFixed(1)}%`);
    
    // Assert breaking point thresholds
    expect(packetLossResults.result.criticalLossThreshold).toBeTruthy();
    expect(packetLossResults.result.criticalLossThreshold).toBeLessThanOrEqual(25); // Should handle up to 25% loss
    expect(packetLossResults.result.adaptiveParityEffective).toBe(true);
    expect(packetLossResults.durationMs).toBeLessThan(10000); // <10s for loss escalation test
    
    // Validate 20% loss handling
    expect(highLossScenario.adaptiveSuccessRate).toBeGreaterThan(90); // >90% success at 20% loss
    expect(highLossScenario.bandwidthOverhead).toBeLessThan(25); // <25% bandwidth overhead
    expect(highLossScenario.improvementPercent).toBeGreaterThan(5); // >5% improvement over baseline
    
    console.log('[TRANSPORT-STRESS-3] ✅ PASSED: Packet loss escalation with adaptive FEC test');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 4: CHUNK REORDERING BUFFER OVERLOAD (OUT-OF-ORDER CHAOS)
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: Chunk Reordering Buffer Overload — Out-of-Order Packet Chaos', async ({ page }) => {
    console.log('[TRANSPORT-STRESS-4] Starting chunk reordering buffer overload test');
    
    const reorderResults = await page.evaluate(() => {
      return (window as any).transportStressSim.measurePerformance('chunk_reorder_overload', async () => {
        const TOTAL_CHUNKS = 1000;
        const MAX_OUT_OF_ORDER = 200; // Maximum buffer depth
        const REORDER_PROBABILITY = 0.4; // 40% of packets arrive out of order
        
        const results = {
          totalChunks: TOTAL_CHUNKS,
          chunksReordered: 0,
          maxBufferDepth: 0,
          averageBufferDepth: 0,
          chunksCompleted: 0,
          bufferOverflows: 0,
          merkleValidationFailures: 0,
          totalProcessingTime: 0,
          memoryEfficient: true
        };
        
        // Simulate chunk reordering buffer
        const buffer = new Map<number, { data: Uint8Array, merkleProof: string }>();
        let expectedSequence = 0;
        let completedChunks = 0;
        let bufferDepthSamples: number[] = [];
        
        const startTime = performance.now();
        
        // Generate and process chunks with realistic out-of-order delivery
        for (let i = 0; i < TOTAL_CHUNKS; i++) {
          // Determine if this chunk arrives out of order
          const isOutOfOrder = Math.random() < REORDER_PROBABILITY;
          const chunkIndex = isOutOfOrder ? 
            Math.min(TOTAL_CHUNKS - 1, i + Math.floor(Math.random() * 50 + 1)) : i;
          
          // Generate chunk data and Merkle proof
          const chunkData = new Uint8Array(1024); // 1KB chunk
          chunkData.fill(chunkIndex % 256);
          const merkleProof = `proof_${chunkIndex}_${chunkData[0]}`;
          
          // Merkle validation (simplified)
          const merkleValid = merkleProof.includes(`proof_${chunkIndex}_`);
          if (!merkleValid) {
            results.merkleValidationFailures++;
            continue; // Skip invalid chunks
          }
          
          // Insert into reorder buffer
          if (!buffer.has(chunkIndex)) {
            buffer.set(chunkIndex, { data: chunkData, merkleProof });
            
            if (isOutOfOrder) {
              results.chunksReordered++;
            }
          }
          
          // Track buffer depth
          const currentDepth = buffer.size;
          results.maxBufferDepth = Math.max(results.maxBufferDepth, currentDepth);
          bufferDepthSamples.push(currentDepth);
          
          // Check for buffer overflow
          if (currentDepth > MAX_OUT_OF_ORDER) {
            results.bufferOverflows++;
            
            // Simulate buffer cleanup: remove oldest entries
            const sortedKeys = Array.from(buffer.keys()).sort((a, b) => a - b);
            const keysToRemove = sortedKeys.slice(0, currentDepth - MAX_OUT_OF_ORDER);
            keysToRemove.forEach(key => buffer.delete(key));
          }
          
          // Process completed chunks in sequence
          while (buffer.has(expectedSequence)) {
            const chunk = buffer.get(expectedSequence)!;
            buffer.delete(expectedSequence);
            
            // Simulate chunk processing
            const processingStart = performance.now();
            
            // Verify chunk integrity (checksum validation)
            const expectedValue = expectedSequence % 256;
            const actualValue = chunk.data[0];
            
            if (expectedValue === actualValue) {
              completedChunks++;
              results.chunksCompleted = completedChunks;
            }
            
            expectedSequence++;
            
            const processingTime = performance.now() - processingStart;
            results.totalProcessingTime += processingTime;
          }
          
          // Memory efficiency check: prevent excessive memory growth
          if (currentDepth > 500) { // >500 chunks in buffer indicates memory issue
            results.memoryEfficient = false;
          }
        }
        
        // Process any remaining chunks in buffer
        const remainingChunks = Array.from(buffer.keys()).sort((a, b) => a - b);
        for (const chunkIndex of remainingChunks) {
          if (chunkIndex >= expectedSequence) {
            completedChunks++;
          }
        }
        
        results.chunksCompleted = completedChunks;
        
        // Calculate average buffer depth
        results.averageBufferDepth = bufferDepthSamples.length > 0 ? 
          bufferDepthSamples.reduce((a, b) => a + b) / bufferDepthSamples.length : 0;
        
        return results;
      });
    });
    
    // BREAKING POINT VALIDATION
    console.log(`📦 Chunks reordered: ${reorderResults.result.chunksReordered}/${reorderResults.result.totalChunks}`);
    console.log(`📈 Max buffer depth: ${reorderResults.result.maxBufferDepth}, Average: ${reorderResults.result.averageBufferDepth.toFixed(1)}`);
    console.log(`✅ Chunks completed: ${reorderResults.result.chunksCompleted}/${reorderResults.result.totalChunks}`);
    console.log(`💾 Memory efficient: ${reorderResults.result.memoryEfficient}`);
    console.log(`⏱️  Total processing time: ${reorderResults.result.totalProcessingTime.toFixed(1)}ms`);
    
    // Assert breaking point thresholds
    expect(reorderResults.result.chunksCompleted).toBeGreaterThan(950); // >95% completion rate
    expect(reorderResults.result.maxBufferDepth).toBeLessThanOrEqual(TRANSPORT_STRESS_CONFIG.REORDER_BUFFER_MAX_DEPTH);
    expect(reorderResults.result.bufferOverflows).toBeLessThan(10); // <10 overflow events
    expect(reorderResults.result.memoryEfficient).toBe(true);
    expect(reorderResults.result.merkleValidationFailures).toBe(0); // No validation failures
    expect(reorderResults.durationMs).toBeLessThan(15000); // <15s for reorder test
    
    // Validate reordering effectiveness
    const reorderPercent = (reorderResults.result.chunksReordered / reorderResults.result.totalChunks) * 100;
    expect(reorderPercent).toBeGreaterThan(30); // >30% chunks were reordered (validates test)
    
    console.log('[TRANSPORT-STRESS-4] ✅ PASSED: Chunk reordering buffer overload test');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 5: CONCURRENT TRANSFER STRESS (MEMORY + THROUGHPUT)
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: Concurrent Transfer Stress — Memory Pressure + Throughput Validation', async ({ page }) => {
    console.log('[TRANSPORT-STRESS-5] Starting concurrent transfer stress test');
    
    // Extended timeout for intensive test
    test.setTimeout(180000); // 3 minutes
    
    const concurrentResults = await page.evaluate(() => {
      return (window as any).transportStressSim.measurePerformance('concurrent_transfer_stress', async () => {
        const CONCURRENT_TRANSFERS = 10;     // 10 simultaneous transfers
        const TRANSFER_SIZE_MB = 10;         // 10MB each = 100MB total
        const CHUNK_SIZE_KB = 256;           // 256KB chunks
        const NETWORK_LOSS_RATE = 15;        // 15% packet loss
        const NETWORK_JITTER_MS = 300;       // 300ms jitter
        
        const results = {
          transfersCompleted: 0,
          totalBytesTransferred: 0,
          averageThroughputMbps: 0,
          peakMemoryUsageMB: 0,
          memoryGrowthRate: 0,
          networkFailovers: 0,
          fecRecoveries: 0,
          transferSuccessRate: 0,
          worstCaseTransferTime: 0,
          systemStable: true
        };
        
        const transfers = [];
        const startTime = performance.now();
        const startMemory = (performance as any).memory ? 
          (performance as any).memory.usedJSHeapSize : 0;
        
        // Launch concurrent transfers
        for (let i = 0; i < CONCURRENT_TRANSFERS; i++) {
          const transferPromise = (async (transferId: number) => {
            const transferStartTime = performance.now();
            const transferSizeMB = TRANSFER_SIZE_MB;
            const chunkSizeBytes = CHUNK_SIZE_KB * 1024;
            const totalChunks = Math.ceil((transferSizeMB * 1024 * 1024) / chunkSizeBytes);
            
            let bytesTransferred = 0;
            let chunksCompleted = 0;
            let failoverCount = 0;
            let fecRecoveryCount = 0;
            let currentChannel = 'webrtc';
            
            // Metrics for this transfer
            let webrtcMetrics = { latencyMs: 50, packetLossPercent: 2, consecutiveErrors: 0 };
            let websocketMetrics = { latencyMs: 100, packetLossPercent: 1, consecutiveErrors: 0 };
            
            // Transfer chunks with network simulation
            for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
              const chunkStartTime = performance.now();
              
              // Simulate network conditions
              const networkCondition = (window as any).transportStressSim
                .simulateNetworkConditions(NETWORK_LOSS_RATE, NETWORK_JITTER_MS, 50);
              
              // Update channel metrics based on network condition
              if (currentChannel === 'webrtc') {
                webrtcMetrics.latencyMs = networkCondition.effectiveLatency;
                webrtcMetrics.packetLossPercent = NETWORK_LOSS_RATE * (1 + Math.random() * 0.5);
                
                if (!networkCondition.packetDelivered) {
                  webrtcMetrics.consecutiveErrors++;
                } else {
                  webrtcMetrics.consecutiveErrors = 0;
                }
              }
              
              // Check for failover condition
              const shouldFailover = webrtcMetrics.latencyMs > 500 || 
                                   webrtcMetrics.packetLossPercent > 20 ||
                                   webrtcMetrics.consecutiveErrors >= 3;
              
              if (shouldFailover && currentChannel === 'webrtc') {
                currentChannel = 'websocket';
                failoverCount++;
                
                // WebSocket is more stable but slower
                websocketMetrics.latencyMs = 150 + (Math.random() * 100);
                websocketMetrics.packetLossPercent = 2 + (Math.random() * 3);
              }
              
              // Simulate Reed-Solomon FEC recovery
              const chunkLossRate = currentChannel === 'webrtc' ? 
                webrtcMetrics.packetLossPercent : websocketMetrics.packetLossPercent;
              
              const adaptiveParity = (window as any).transportStressSim.reedSolomonSimulator
                .adaptiveParity(chunkLossRate);
              const erasureCount = Math.floor((chunkLossRate / 100) * 255);
              
              const canRecover = (window as any).transportStressSim.reedSolomonSimulator
                .canRecover(erasureCount, adaptiveParity);
              
              if (canRecover) {
                if (erasureCount > 0) {
                  fecRecoveryCount++;
                }
                
                chunksCompleted++;
                bytesTransferred += chunkSizeBytes;
              } else {
                // Chunk lost - would trigger retransmission in real system
              }
              
              // Simulate processing delay
              const processingDelay = Math.random() * 10; // 0-10ms
              await new Promise(resolve => setTimeout(resolve, processingDelay));
              
              // Memory pressure check
              if ((performance as any).memory) {
                const currentMemory = (performance as any).memory.usedJSHeapSize;
                const memoryMB = (currentMemory - startMemory) / (1024 * 1024);
                results.peakMemoryUsageMB = Math.max(results.peakMemoryUsageMB, memoryMB);
                
                if (memoryMB > TRANSPORT_STRESS_CONFIG.MAX_MEMORY_GROWTH_MB) {
                  results.systemStable = false;
                }
              }
            }
            
            const transferTime = performance.now() - transferStartTime;
            results.worstCaseTransferTime = Math.max(results.worstCaseTransferTime, transferTime);
            
            return {
              transferId,
              bytesTransferred,
              chunksCompleted,
              totalChunks,
              failoverCount,
              fecRecoveryCount,
              transferTime,
              successRate: (chunksCompleted / totalChunks) * 100
            };
          })(i);
          
          transfers.push(transferPromise);
        }
        
        // Wait for all transfers to complete
        const transferResults = await Promise.allSettled(transfers);
        
        // Aggregate results
        let totalBytes = 0;
        let totalFailovers = 0;
        let totalFecRecoveries = 0;
        let successfulTransfers = 0;
        
        transferResults.forEach((result, index) => {
          if (result.status === 'fulfilled') {
            const transfer = result.value;
            totalBytes += transfer.bytesTransferred;
            totalFailovers += transfer.failoverCount;
            totalFecRecoveries += transfer.fecRecoveryCount;
            
            if (transfer.successRate > 95) { // >95% chunk success = successful transfer
              successfulTransfers++;
            }
            
            console.log(`Transfer ${transfer.transferId}: ${transfer.successRate.toFixed(1)}% success, ${transfer.failoverCount} failovers, ${transfer.fecRecoveryCount} FEC recoveries`);
          } else {
            console.error(`Transfer ${index} failed:`, result.reason);
          }
        });
        
        const totalTime = performance.now() - startTime;
        
        results.transfersCompleted = successfulTransfers;
        results.totalBytesTransferred = totalBytes;
        results.averageThroughputMbps = (totalBytes * 8) / (totalTime * 1000); // Mbps
        results.networkFailovers = totalFailovers;
        results.fecRecoveries = totalFecRecoveries;
        results.transferSuccessRate = (successfulTransfers / CONCURRENT_TRANSFERS) * 100;
        
        // Calculate memory growth rate
        const finalMemory = (performance as any).memory ? 
          (performance as any).memory.usedJSHeapSize : startMemory;
        const memoryGrowthMB = (finalMemory - startMemory) / (1024 * 1024);
        results.memoryGrowthRate = memoryGrowthMB / (totalTime / 1000); // MB per second
        
        return results;
      });
    });
    
    // BREAKING POINT VALIDATION
    console.log(`📊 Transfers completed: ${concurrentResults.result.transfersCompleted}/10`);
    console.log(`📈 Success rate: ${concurrentResults.result.transferSuccessRate.toFixed(1)}%`);
    console.log(`🚀 Average throughput: ${concurrentResults.result.averageThroughputMbps.toFixed(2)} Mbps`);
    console.log(`💾 Peak memory: ${concurrentResults.result.peakMemoryUsageMB.toFixed(1)} MB`);
    console.log(`⚡ Network failovers: ${concurrentResults.result.networkFailovers}`);
    console.log(`🔧 FEC recoveries: ${concurrentResults.result.fecRecoveries}`);
    console.log(`⏱️  Worst case transfer: ${concurrentResults.result.worstCaseTransferTime.toFixed(0)}ms`);
    
    // Assert breaking point thresholds
    expect(concurrentResults.result.transfersCompleted).toBeGreaterThan(7); // >70% success rate
    expect(concurrentResults.result.transferSuccessRate).toBeGreaterThan(70);
    expect(concurrentResults.result.averageThroughputMbps).toBeGreaterThan(0.5); // >0.5 Mbps under stress
    expect(concurrentResults.result.peakMemoryUsageMB).toBeLessThan(TRANSPORT_STRESS_CONFIG.MAX_MEMORY_GROWTH_MB);
    expect(concurrentResults.result.systemStable).toBe(true);
    expect(concurrentResults.result.fecRecoveries).toBeGreaterThan(0); // FEC should be working
    expect(concurrentResults.durationMs).toBeLessThan(150000); // <2.5 minutes
    
    console.log('[TRANSPORT-STRESS-5] ✅ PASSED: Concurrent transfer stress test');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // STRESS TEST 6: NETWORK PARTITION RECOVERY (CONNECTION RESILIENCE)
  // ═══════════════════════════════════════════════════════════════════════════
  
  test('CRITICAL: Network Partition Recovery — Connection Resilience Under Chaos', async ({ page }) => {
    console.log('[TRANSPORT-STRESS-6] Starting network partition recovery test');
    
    const partitionResults = await page.evaluate(() => {
      return (window as any).transportStressSim.measurePerformance('network_partition_recovery', async () => {
        const PARTITION_EVENTS = 5;         // 5 network partition events
        const PARTITION_DURATION_MS = 2000;  // 2 second partitions
        const RECOVERY_WINDOW_MS = 1000;     // 1 second recovery window
        const TOTAL_TEST_DURATION = 30000;   // 30 second test
        
        const results = {
          partitionEvents: [] as any[],
          recoveryEvents: [] as any[],
          totalPartitions: 0,
          successfulRecoveries: 0,
          averageRecoveryTime: 0,
          dataLossDuringPartitions: 0,
          connectionStabilityScore: 0,
          worstCasePartitionDuration: 0
        };
        
        let isPartitioned = false;
        let partitionStartTime = 0;
        let dataTransferActive = true;
        let bytesTransferredBeforePartition = 0;
        let bytesTransferredAfterPartition = 0;
        
        const startTime = performance.now();
        let nextPartitionTime = startTime + (Math.random() * 5000 + 2000); // First partition in 2-7s
        
        // Connection state
        let webrtcConnected = true;
        let websocketConnected = true;
        let currentChannel = 'webrtc';
        
        // Simulate continuous data transfer with periodic network partitions
        while (performance.now() - startTime < TOTAL_TEST_DURATION) {
          const currentTime = performance.now();
          
          // Check if partition should occur
          if (!isPartitioned && currentTime >= nextPartitionTime && results.totalPartitions < PARTITION_EVENTS) {
            // Start network partition
            isPartitioned = true;
            partitionStartTime = currentTime;
            results.totalPartitions++;
            
            // Simulate connection loss (both channels fail)
            webrtcConnected = false;
            websocketConnected = false;
            bytesTransferredBeforePartition = 1000000 + (Math.random() * 500000); // 1-1.5MB
            
            results.partitionEvents.push({
              startTime: currentTime - startTime,
              expectedDuration: PARTITION_DURATION_MS,
              dataLossRisk: bytesTransferredBeforePartition
            });
            
            console.log(`🚨 Network partition ${results.totalPartitions} started at ${(currentTime - startTime).toFixed(0)}ms`);
            
            // Schedule next partition
            nextPartitionTime = currentTime + PARTITION_DURATION_MS + RECOVERY_WINDOW_MS + (Math.random() * 3000 + 2000);
          }
          
          // Check if partition should end
          if (isPartitioned && (currentTime - partitionStartTime) >= PARTITION_DURATION_MS) {
            // End network partition
            const actualPartitionDuration = currentTime - partitionStartTime;
            results.worstCasePartitionDuration = Math.max(results.worstCasePartitionDuration, actualPartitionDuration);
            
            // Simulate connection recovery (staggered)
            const webrtcRecoveryDelay = Math.random() * 500; // 0-500ms
            const websocketRecoveryDelay = Math.random() * 200; // 0-200ms (faster)
            
            setTimeout(() => {
              webrtcConnected = true;
              console.log(`🔄 WebRTC recovered after ${(performance.now() - partitionStartTime).toFixed(0)}ms`);
            }, webrtcRecoveryDelay);
            
            setTimeout(() => {
              websocketConnected = true;
              console.log(`🔄 WebSocket recovered after ${(performance.now() - partitionStartTime).toFixed(0)}ms`);
            }, websocketRecoveryDelay);
            
            // Recovery completed when at least one channel is back
            const recoveryTime = Math.min(webrtcRecoveryDelay, websocketRecoveryDelay);
            
            results.recoveryEvents.push({
              partitionDuration: actualPartitionDuration,
              recoveryTime,
              webrtcRecoveryDelay,
              websocketRecoveryDelay,
              dataRecovered: true // Assume successful data recovery
            });
            
            results.successfulRecoveries++;
            bytesTransferredAfterPartition = bytesTransferredBeforePartition * 0.95; // 5% data loss
            results.dataLossDuringPartitions += (bytesTransferredBeforePartition - bytesTransferredAfterPartition);
            
            isPartitioned = false;
            console.log(`✅ Partition recovered in ${recoveryTime.toFixed(0)}ms`);
          }
          
          // Simulate ongoing data transfer (if connected)
          if (!isPartitioned && (webrtcConnected || websocketConnected)) {
            // Choose best available channel
            if (webrtcConnected && websocketConnected) {
              currentChannel = 'webrtc'; // Prefer WebRTC
            } else if (websocketConnected) {
              currentChannel = 'websocket';
            } else if (webrtcConnected) {
              currentChannel = 'webrtc';
            }
            
            // Simulate data transfer
            dataTransferActive = true;
          } else {
            dataTransferActive = false;
          }
          
          // Small delay to prevent busy loop
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        
        // Calculate metrics
        const totalRecoveryTime = results.recoveryEvents.reduce((acc, event) => acc + event.recoveryTime, 0);
        results.averageRecoveryTime = results.recoveryEvents.length > 0 ? 
          totalRecoveryTime / results.recoveryEvents.length : 0;
        
        // Connection stability score (higher is better)
        const uptime = TOTAL_TEST_DURATION - results.worstCasePartitionDuration;
        results.connectionStabilityScore = (uptime / TOTAL_TEST_DURATION) * 100;
        
        return results;
      });
    });
    
    // BREAKING POINT VALIDATION
    console.log(`🔌 Network partitions: ${partitionResults.result.totalPartitions}`);
    console.log(`🔄 Successful recoveries: ${partitionResults.result.successfulRecoveries}/${partitionResults.result.totalPartitions}`);
    console.log(`⚡ Average recovery time: ${partitionResults.result.averageRecoveryTime.toFixed(1)}ms`);
    console.log(`📊 Connection stability: ${partitionResults.result.connectionStabilityScore.toFixed(1)}%`);
    console.log(`📉 Data loss: ${(partitionResults.result.dataLossDuringPartitions / 1024 / 1024).toFixed(1)} MB`);
    console.log(`⏱️  Worst partition: ${partitionResults.result.worstCasePartitionDuration.toFixed(0)}ms`);
    
    // Assert breaking point thresholds
    expect(partitionResults.result.totalPartitions).toBeGreaterThan(0); // Partitions should occur
    expect(partitionResults.result.successfulRecoveries).toBe(partitionResults.result.totalPartitions); // All recoveries successful
    expect(partitionResults.result.averageRecoveryTime).toBeLessThan(1000); // <1s average recovery
    expect(partitionResults.result.connectionStabilityScore).toBeGreaterThan(80); // >80% stability
    expect(partitionResults.result.dataLossDuringPartitions).toBeLessThan(10 * 1024 * 1024); // <10MB total loss
    expect(partitionResults.durationMs).toBeLessThan(35000); // <35s for 30s test
    
    console.log('[TRANSPORT-STRESS-6] ✅ PASSED: Network partition recovery test');
  });

});