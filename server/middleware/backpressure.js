/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Backpressure Manager — Dynamic Flow Control
 * 
 * Purpose: Prevent WebSocket event loop saturation by monitoring write buffer
 * depth and throttling under high load.
 * 
 * Problem Addressed:
 *   At 82K+ concurrent VUs, write queue backs up faster than drain rate
 *   → Event loop latency spikes to 250ms+
 *   → User-visible stalls and dropped connections
 * 
 * Solution:
 *   Monitor aggregate buffer size across all connections
 *   When buffer > highWaterMark: throttle new writes (backpressure)
 *   When buffer < lowWaterMark: resume writes (drain)
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

const EventEmitter = require('events');

class BackpressureManager extends EventEmitter {
  /**
   * @param {number} highWaterMark - Threshold (bytes) to trigger backpressure
   *                                 Default: 16MB (reasonable for 85K VUs)
   */
  constructor(highWaterMark = 16 * 1024 * 1024) {
    super();
    
    this.highWaterMark = highWaterMark;
    this.lowWaterMark = highWaterMark * 0.5;  // Resume at 50%
    
    this.currentLoad = 0;
    this.peakLoad = 0;
    this.pendingWrites = 0;
    this.throttledClients = new Set();
    
    this.metrics = {
      totalWrites: 0,
      totalBytesQueued: 0,
      pressureEvents: 0,
      drainEvents: 0,
      avgLoad: 0,
    };
  }

  /**
   * Called when data is queued for write (before sending to socket)
   * @param {number} bytes - Size of data being queued
   * @returns {boolean} true = write OK, false = apply backpressure
   */
  addLoad(bytes) {
    this.currentLoad += bytes;
    this.pendingWrites++;
    
    this.metrics.totalWrites++;
    this.metrics.totalBytesQueued += bytes;

    // Update peak
    if (this.currentLoad > this.peakLoad) {
      this.peakLoad = this.currentLoad;
    }

    // Check if we exceeded threshold
    if (this.currentLoad > this.highWaterMark) {
      if (!this.isPressured()) {
        this.metrics.pressureEvents++;
        this.emit('pressured', {
          load: this.currentLoad,
          threshold: this.highWaterMark,
          utilization: (this.currentLoad / this.highWaterMark) * 100,
        });
      }
      return false;  // Signal: APPLY BACKPRESSURE
    }

    return true;  // Signal: OK to write
  }

  /**
   * Called when data is flushed from write buffer (drain event)
   * @param {number} bytes - Size of data drained
   * @returns {boolean} true = resumed, false = still pressured
   */
  drainLoad(bytes) {
    this.currentLoad = Math.max(0, this.currentLoad - bytes);
    this.pendingWrites = Math.max(0, this.pendingWrites - 1);

    // Check if we dropped below resume threshold
    if (this.currentLoad < this.lowWaterMark) {
      if (this.isPressured()) {
        this.metrics.drainEvents++;
        this.emit('drain', {
          load: this.currentLoad,
          utilization: (this.currentLoad / this.highWaterMark) * 100,
        });
      }
      return true;  // Signal: RESUME WRITES
    }

    return false;
  }

  /**
   * Get current load status
   * @returns {object} Current metrics
   */
  getLoad() {
    return {
      currentLoad: this.currentLoad,
      currentLoadMB: (this.currentLoad / 1024 / 1024).toFixed(2),
      peakLoad: this.peakLoad,
      peakLoadMB: (this.peakLoad / 1024 / 1024).toFixed(2),
      highWaterMark: this.highWaterMark,
      highWaterMarkMB: (this.highWaterMark / 1024 / 1024).toFixed(2),
      pendingWrites: this.pendingWrites,
      utilization: ((this.currentLoad / this.highWaterMark) * 100).toFixed(1),
      isPressured: this.isPressured(),
      throttledClients: this.throttledClients.size,
    };
  }

  /**
   * Check if currently pressured
   * @returns {boolean}
   */
  isPressured() {
    return this.currentLoad > this.highWaterMark;
  }

  /**
   * Get aggregate metrics
   * @returns {object} Cumulative statistics
   */
  getMetrics() {
    return {
      ...this.metrics,
      avgLoad: this.metrics.totalWrites > 0
        ? (this.metrics.totalBytesQueued / this.metrics.totalWrites / 1024).toFixed(2)
        : 0,
      avgLoadKB: this.metrics.avgLoad,
    };
  }

  /**
   * Reset peak for new measurement window
   */
  resetPeak() {
    this.peakLoad = this.currentLoad;
  }

  /**
   * Mark a client as throttled (for visibility)
   * @param {string} clientId - Session or IP
   */
  throttleClient(clientId) {
    this.throttledClients.add(clientId);
  }

  /**
   * Resume a throttled client
   * @param {string} clientId
   */
  resumeClient(clientId) {
    this.throttledClients.delete(clientId);
  }
}

module.exports = BackpressureManager;
