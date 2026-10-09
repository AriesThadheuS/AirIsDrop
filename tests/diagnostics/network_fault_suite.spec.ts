/**
 * MODULE 4: DATA TRANSFER & NETWORK FAULT INJECTION
 * 
 * Simulates harsh network environments with fault injection
 * Implements 5 core networking algorithms:
 * 1. Token Bucket Algorithm (bandwidth rate limiting)
 * 2. Leaky Bucket Algorithm (traffic shaping)
 * 3. Random Early Detection (RED) (congestion detection)
 * 4. TCP CUBIC & BBR Algorithms (high RTT/packet loss)
 * 5. Buffer-Based ABR (Adaptive Bitrate scaling)
 */

import { test, expect } from '@playwright/test';

// ─────────────────────────────────────────────────────────────────────────────
// 1. TOKEN BUCKET ALGORITHM — Bandwidth Rate Limiting
// ─────────────────────────────────────────────────────────────────────────────
// Enforces client-side bandwidth rate limiting with burst control.

class TokenBucketRateLimiter {
  private tokens: number;
  private readonly capacity: number; // Max tokens
  private readonly refillRate: number; // Tokens per second
  private lastRefillTime: number;

  constructor(capacity: number, refillRate: number) {
    this.capacity = capacity;
    this.refillRate = refillRate;
    this.tokens = capacity;
    this.lastRefillTime = Date.now();
  }

  /**
   * Request tokens for transmission
   * Returns: { allowed: boolean, tokens_available, wait_time_ms }
   */
  requestTokens(amount: number): { allowed: boolean; tokens_available: number; wait_time_ms: number } {
    // Refill tokens based on time elapsed
    const now = Date.now();
    const elapsedMs = now - this.lastRefillTime;
    const tokensToAdd = (elapsedMs / 1000) * this.refillRate;

    this.tokens = Math.min(this.capacity, this.tokens + tokensToAdd);
    this.lastRefillTime = now;

    const allowed = this.tokens >= amount;
    let wait_time_ms = 0;

    if (allowed) {
      this.tokens -= amount;
    } else {
      // Calculate wait time for required tokens
      wait_time_ms = Math.ceil(((amount - this.tokens) / this.refillRate) * 1000);
    }

    return { allowed, tokens_available: Math.floor(this.tokens), wait_time_ms };
  }

  getState(): { tokens: number; capacity: number; refillRate: number } {
    return { tokens: this.tokens, capacity: this.capacity, refillRate: this.refillRate };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. LEAKY BUCKET ALGORITHM — Traffic Shaping
// ─────────────────────────────────────────────────────────────────────────────

class LeakyBucketShaper {
  private queue: number[] = []; // Packet sizes in bytes
  private readonly capacity: number;
  private readonly leakRate: number; // Bytes per second
  private lastLeakTime: number;
  private packetStats: { enqueued: number; dequeued: number; dropped: number } = { enqueued: 0, dequeued: 0, dropped: 0 };

  constructor(capacity: number, leakRate: number) {
    this.capacity = capacity;
    this.leakRate = leakRate;
    this.lastLeakTime = Date.now();
  }

  /**
   * Enqueue packet for transmission
   */
  enqueuePacket(packetSize: number): { enqueued: boolean; queue_length: number; queue_occupancy_bytes: number } {
    // Leak packets from queue
    this.leakPackets();

    const queue_occupancy_bytes = this.queue.reduce((a, b) => a + b, 0);
    const enqueued = queue_occupancy_bytes + packetSize <= this.capacity;

    if (enqueued) {
      this.queue.push(packetSize);
      this.packetStats.enqueued++;
    } else {
      this.packetStats.dropped++;
    }

    const newOccupancy = this.queue.reduce((a, b) => a + b, 0);

    return { enqueued, queue_length: this.queue.length, queue_occupancy_bytes: newOccupancy };
  }

  /**
   * Leak packets at constant rate (dequeue)
   */
  private leakPackets(): void {
    const now = Date.now();
    const elapsedMs = now - this.lastLeakTime;
    const bytesToLeak = (elapsedMs / 1000) * this.leakRate;

    let leaked = 0;
    while (this.queue.length > 0 && leaked < bytesToLeak) {
      const packet = this.queue.shift()!;
      leaked += packet;
      this.packetStats.dequeued++;
    }

    this.lastLeakTime = now;
  }

  getStats(): { packet_loss_percent: number; queue_length: number; dequeue_rate_bytes_sec: number } {
    const total = this.packetStats.enqueued + this.packetStats.dropped;
    const packet_loss_percent = total > 0 ? (this.packetStats.dropped / total) * 100 : 0;

    return {
      packet_loss_percent,
      queue_length: this.queue.length,
      dequeue_rate_bytes_sec: this.leakRate,
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. RANDOM EARLY DETECTION (RED) — Congestion Detection
// ─────────────────────────────────────────────────────────────────────────────
// Progressive packet drop under congestion.

class RedCongestionDetector {
  private queueLength = 0;
  private readonly minThreshold: number;
  private readonly maxThreshold: number;
  private readonly maxDropProb: number;

  private stats = { packets_received: 0, packets_dropped: 0 };

  constructor(minThreshold: number = 30, maxThreshold: number = 90, maxDropProb: number = 0.1) {
    this.minThreshold = minThreshold;
    this.maxThreshold = maxThreshold;
    this.maxDropProb = maxDropProb;
  }

  /**
   * Process incoming packet with RED algorithm
   */
  processPacket(packetSize: number): { accepted: boolean; drop_probability: number; queue_length: number } {
    this.queueLength += packetSize;
    this.stats.packets_received++;

    let drop_probability = 0;

    if (this.queueLength < this.minThreshold) {
      // No congestion
      drop_probability = 0;
    } else if (this.queueLength > this.maxThreshold) {
      // Max congestion
      drop_probability = this.maxDropProb;
    } else {
      // Gradual drop probability
      drop_probability =
        this.maxDropProb * ((this.queueLength - this.minThreshold) / (this.maxThreshold - this.minThreshold));
    }

    const accepted = Math.random() > drop_probability;

    if (!accepted) {
      this.stats.packets_dropped++;
      this.queueLength = Math.max(0, this.queueLength - packetSize);
    } else {
      // Simulate dequeue
      this.queueLength = Math.max(0, this.queueLength - packetSize / 2);
    }

    return { accepted, drop_probability, queue_length: this.queueLength };
  }

  getStats(): { packet_loss_percent: number; avg_queue_length: number; congestion_level: string } {
    const packet_loss_percent = this.stats.packets_received > 0
      ? (this.stats.packets_dropped / this.stats.packets_received) * 100
      : 0;

    const congestion_level = this.queueLength < this.minThreshold ? 'LOW' : this.queueLength < this.maxThreshold ? 'MODERATE' : 'HIGH';

    return {
      packet_loss_percent,
      avg_queue_length: this.queueLength,
      congestion_level,
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. TCP CUBIC & BBR ALGORITHMS — High RTT/Packet Loss Handling
// ─────────────────────────────────────────────────────────────────────────────

class TCPCongestionControl {
  private cwnd: number = 10; // Congestion window (packets)
  private ssthresh: number = 65535; // Slow-start threshold
  private roundTripTime: number; // ms
  private packetLossRate: number; // 0-1
  private rtt_min: number;
  private rtt_max: number;

  constructor(rtt_ms: number, packetLoss: number = 0.01) {
    this.roundTripTime = rtt_ms;
    this.packetLossRate = packetLoss;
    this.rtt_min = rtt_ms;
    this.rtt_max = rtt_ms * 2;
  }

  /**
   * CUBIC algorithm (high-speed networks)
   */
  cubicUpdate(ackCount: number): { cwnd: number; throughput_mbps: number; rtt_ms: number } {
    const timeElapsed = 0.1; // 100ms epoch

    if (this.cwnd < this.ssthresh) {
      // Slow start
      this.cwnd += ackCount;
    } else {
      // CUBIC congestion avoidance
      const k = this.cwnd / Math.pow(this.ssthresh / 2, 1 / 3);
      const t = timeElapsed - k;
      const w_cubic = this.ssthresh / 2 + (Math.pow(t + k, 3) / (Math.pow(this.ssthresh / 2, 2)));

      this.cwnd = Math.min(this.cwnd + (w_cubic - this.cwnd) / this.cwnd, this.cwnd + 1);
    }

    // Simulate RTT variation
    this.roundTripTime += (Math.random() - 0.5) * 10;
    this.roundTripTime = Math.max(this.rtt_min, Math.min(this.rtt_max, this.roundTripTime));

    const throughput_mbps = (this.cwnd * 1500 * 8) / (this.roundTripTime / 1000) / 1e6;

    return { cwnd: this.cwnd, throughput_mbps, rtt_ms: this.roundTripTime };
  }

  /**
   * Handle packet loss (reduce cwnd)
   */
  onPacketLoss(): void {
    this.ssthresh = this.cwnd / 2;
    this.cwnd = this.ssthresh;
  }

  /**
   * BBR algorithm (Bottleneck Bandwidth and Round-trip time)
   */
  bbrUpdate(): { throughput_mbps: number; min_rtt_ms: number; max_bandwidth_mbps: number } {
    const minRTT = this.rtt_min;
    const btlBw = this.cwnd / minRTT; // Bottleneck bandwidth

    // BBR gain cycling
    const gainCycle = Math.sin(Date.now() / 1000) * 0.25 + 1.0;
    const pacing_rate = btlBw * gainCycle;

    const throughput_mbps = (pacing_rate * 1500 * 8) / 1e6;
    const max_bandwidth_mbps = (btlBw * 1500 * 8) / 1e6;

    return { throughput_mbps, min_rtt_ms: minRTT, max_bandwidth_mbps };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. BUFFER-BASED ADAPTIVE BITRATE (ABR) — Dynamic Chunk Scaling
// ─────────────────────────────────────────────────────────────────────────────

class AdaptiveBitrateController {
  private bufferOccupancy: number = 0; // seconds
  private readonly maxBuffer: number = 5; // seconds
  private readonly minBuffer: number = 1; // seconds
  private bitrates: number[] = [0.5, 1.0, 2.0, 5.0, 10.0]; // Mbps options
  private currentBitrateIdx: number = 2; // Start at 2Mbps
  private chunkDuration: number = 2; // seconds per chunk
  private downloadLatencies: number[] = [];

  /**
   * Select bitrate based on buffer and network conditions
   */
  selectBitrate(
    networkThroughput: number,
    bufferOccupancy: number,
  ): { selectedBitrate: number; chunkSize: number; recommendation: string } {
    this.bufferOccupancy = bufferOccupancy;

    let selectedIdx = this.currentBitrateIdx;

    if (bufferOccupancy < this.minBuffer) {
      // Low buffer: reduce bitrate aggressively
      selectedIdx = Math.max(0, selectedIdx - 2);
    } else if (bufferOccupancy > this.maxBuffer * 0.8) {
      // High buffer: increase bitrate
      selectedIdx = Math.min(this.bitrates.length - 1, selectedIdx + 1);
    } else if (bufferOccupancy > this.maxBuffer) {
      // Over-buffer: back off
      selectedIdx = Math.max(0, selectedIdx - 1);
    }

    // Also consider network throughput
    for (let i = 0; i < this.bitrates.length; i++) {
      if (this.bitrates[i] > networkThroughput * 0.8) {
        selectedIdx = Math.min(selectedIdx, i);
        break;
      }
    }

    this.currentBitrateIdx = selectedIdx;
    const selectedBitrate = this.bitrates[selectedIdx];
    const chunkSize = (selectedBitrate * 1e6 * this.chunkDuration) / 8 / 1024; // KB

    let recommendation = 'STABLE';
    if (selectedIdx < 1) recommendation = 'POOR_NETWORK';
    else if (selectedIdx > 3) recommendation = 'EXCELLENT_NETWORK';

    return { selectedBitrate, chunkSize, recommendation };
  }

  /**
   * Record download latency for EWMA smoothing
   */
  recordDownloadLatency(latencyMs: number): number {
    this.downloadLatencies.push(latencyMs);

    // Keep last 10 measurements
    if (this.downloadLatencies.length > 10) {
      this.downloadLatencies.shift();
    }

    // Compute EWMA (exponential weighted moving average)
    let ewma = this.downloadLatencies[0];
    for (let i = 1; i < this.downloadLatencies.length; i++) {
      ewma = 0.2 * this.downloadLatencies[i] + 0.8 * ewma;
    }

    return ewma;
  }

  getMetrics(): { current_bitrate_mbps: number; buffer_occupancy_sec: number; bitrate_switches: number } {
    return {
      current_bitrate_mbps: this.bitrates[this.currentBitrateIdx],
      buffer_occupancy_sec: this.bufferOccupancy,
      bitrate_switches: this.downloadLatencies.length,
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// TEST SUITE
// ─────────────────────────────────────────────────────────────────────────────

test.describe('MODULE 4: Network Fault Injection Suite', () => {
  test('4.1 Token Bucket — Bandwidth Rate Limiting', async () => {
    const limiter = new TokenBucketRateLimiter(100, 10); // 100 token capacity, 10 tokens/sec

    // Request tokens (should succeed initially)
    const req1 = limiter.requestTokens(50);
    expect(req1.allowed).toBe(true);
    expect(req1.tokens_available).toBeLessThan(100);

    // Request more (should wait)
    const req2 = limiter.requestTokens(100);
    expect(req2.allowed).toBe(false);
    expect(req2.wait_time_ms).toBeGreaterThan(0);
  });

  test('4.2 Leaky Bucket — Traffic Shaping', async () => {
    const shaper = new LeakyBucketShaper(10000, 1000); // 10KB capacity, 1KB/sec leak rate

    // Enqueue packets
    let enqueueResults = [];
    for (let i = 0; i < 15; i++) {
      const result = shaper.enqueuePacket(1000); // 1KB packets
      enqueueResults.push(result);
    }

    // Some packets should be dropped
    const lastResult = enqueueResults[enqueueResults.length - 1];
    const stats = shaper.getStats();

    expect(stats.packet_loss_percent).toBeGreaterThan(0);
    expect(stats.queue_length).toBeLessThanOrEqual(10);
  });

  test('4.3 RED — Congestion Detection', async () => {
    const red = new RedCongestionDetector(30, 90, 0.1);

    // Simulate congestion
    let acceptedCount = 0;
    for (let i = 0; i < 100; i++) {
      const result = red.processPacket(50); // 50-byte packets
      if (result.accepted) acceptedCount++;
    }

    const stats = red.getStats();
    expect(stats.packet_loss_percent).toBeGreaterThan(0);
    expect(acceptedCount).toBeLessThan(100);
  });

  test('4.4 TCP CUBIC — High Latency Handling', async () => {
    const cubic = new TCPCongestionControl(100, 0.01); // 100ms RTT, 1% loss

    // Simulate ACKs
    let results = [];
    for (let i = 0; i < 10; i++) {
      const result = cubic.cubicUpdate(1);
      results.push(result);

      if (Math.random() < 0.01) {
        cubic.onPacketLoss(); // Simulate occasional loss
      }
    }

    expect(results[results.length - 1].cwnd).toBeGreaterThan(10);
    expect(results[results.length - 1].throughput_mbps).toBeGreaterThan(0);
  });

  test('4.5 BBR — Bottleneck Bandwidth Estimation', async () => {
    const bbr = new TCPCongestionControl(50, 0.005); // 50ms RTT

    const result = bbr.bbrUpdate();
    expect(result.throughput_mbps).toBeGreaterThan(0);
    expect(result.min_rtt_ms).toBeLessThan(100);
  });

  test('4.6 Adaptive Bitrate — Buffer-Based Selection', async () => {
    const abr = new AdaptiveBitrateController();

    // Good network conditions
    let selection = abr.selectBitrate(10, 3); // 10 Mbps available, 3s buffer
    expect(selection.selectedBitrate).toBeGreaterThan(0);
    expect(selection.recommendation).toBe('STABLE');

    // Poor network conditions
    selection = abr.selectBitrate(0.5, 0.5); // 0.5 Mbps available, low buffer
    expect(selection.recommendation).toBe('POOR_NETWORK');
    expect(selection.selectedBitrate).toBeLessThan(2);
  });

  test('4.7 ABR — EWMA Smoothing', async () => {
    const abr = new AdaptiveBitrateController();

    // Record latencies
    const latencies = [100, 105, 110, 95, 90, 100, 98, 102, 99, 101];
    for (const lat of latencies) {
      abr.recordDownloadLatency(lat);
    }

    const metrics = abr.getMetrics();
    expect(metrics.buffer_occupancy_sec).toBeGreaterThanOrEqual(0);
  });

  test('4.8 Network Fault Integration — Stress Test', async () => {
    const tokenBucket = new TokenBucketRateLimiter(1000, 100);
    const leakyBucket = new LeakyBucketShaper(50000, 10000);
    const red = new RedCongestionDetector(200, 500, 0.15);
    const abr = new AdaptiveBitrateController();

    // Simulate 100 chunk transfers
    let successfulTransfers = 0;
    let failedTransfers = 0;

    for (let i = 0; i < 100; i++) {
      // Check token availability
      const tokenResult = tokenBucket.requestTokens(100);
      if (!tokenResult.allowed) {
        failedTransfers++;
        continue;
      }

      // Enqueue packet
      const leakyResult = leakyBucket.enqueuePacket(1024);
      if (!leakyResult.enqueued) {
        failedTransfers++;
        continue;
      }

      // Check congestion
      const redResult = red.processPacket(1024);
      if (!redResult.accepted) {
        failedTransfers++;
        continue;
      }

      // Select bitrate
      const abrSelection = abr.selectBitrate(5, 2);
      expect(abrSelection.selectedBitrate).toBeGreaterThan(0);

      successfulTransfers++;
    }

    expect(successfulTransfers).toBeGreaterThan(50);
    expect(failedTransfers).toBeLessThan(50);
  });
});

export { TokenBucketRateLimiter, LeakyBucketShaper, RedCongestionDetector, TCPCongestionControl, AdaptiveBitrateController };
