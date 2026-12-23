'use strict';

/**
 * ============================================================
 * AirIsDrop — P1-A5: Bounded Webhook Retry Queue & DLQ
 * ============================================================
 * Idempotent, bounded retry queue with exponential backoff + jitter
 * and Dead-Letter Queue (DLQ) for transient webhook processing errors.
 *
 * Features:
 *   - Bounded queue capacity (prevents memory exhaustion under storms)
 *   - Dedupe / in-flight lease guard keyed by gateway:order_id:payment_id:event_type
 *   - Exponential backoff with +/- 20% jitter
 *   - Dead-letter capture after maxAttempts
 *   - Clean shutdown support via stop()
 * ============================================================
 */

class WebhookRetryQueue {
  /**
   * @param {object} [opts]
   * @param {number} [opts.maxAttempts=5]
   * @param {number} [opts.baseDelayMs=1000]
   * @param {number} [opts.maxDelayMs=60000]
   * @param {number} [opts.maxQueueSize=500]
   * @param {number} [opts.maxDlqSize=200]
   * @param {function} [opts.randomFn=Math.random]
   */
  constructor(opts = {}) {
    this.maxAttempts = opts.maxAttempts ?? 5;
    this.baseDelayMs = opts.baseDelayMs ?? 1000;
    this.maxDelayMs = opts.maxDelayMs ?? 60000;
    this.maxQueueSize = opts.maxQueueSize ?? 500;
    this.maxDlqSize = opts.maxDlqSize ?? 200;
    this.randomFn = opts.randomFn || Math.random;

    this._pending = new Map();  // dedupeKey -> { job, attempts, timer, lastError }
    this._inFlight = new Set(); // dedupeKey currently executing
    this._dlq = [];
    this._stopped = false;
  }

  /**
   * Build deterministic idempotency/dedupe key for a webhook event.
   */
  static buildDedupeKey(payload = {}) {
    return [
      payload.gateway || 'unknown',
      payload.order_id || 'no-order',
      payload.payment_id || 'no-payment',
      payload.event_type || 'no-event',
    ].join(':');
  }

  /**
   * Compute exponential backoff with jitter: base * 2^(attempt-1) +/- 20%.
   */
  computeDelayMs(attempt) {
    const exp = Math.min(this.maxDelayMs, this.baseDelayMs * Math.pow(2, Math.max(0, attempt - 1)));
    const jitterFactor = 0.8 + (this.randomFn() * 0.4); // [0.8, 1.2)
    return Math.max(10, Math.round(exp * jitterFactor));
  }

  /**
   * Enqueue a webhook event for retry on transient failure.
   * @param {object} payload - Validated webhook payload
   * @param {function(object): Promise<any>} processorFn
   * @param {string} [initialError='transient_error']
   * @returns {{ accepted: boolean, deduped?: boolean, reason?: string, key: string, delayMs?: number }}
   */
  enqueue(payload, processorFn, initialError = 'transient_error') {
    if (this._stopped) {
      return { accepted: false, reason: 'QUEUE_STOPPED', key: WebhookRetryQueue.buildDedupeKey(payload) };
    }

    const key = WebhookRetryQueue.buildDedupeKey(payload);
    if (this._pending.has(key) || this._inFlight.has(key)) {
      return { accepted: true, deduped: true, key };
    }

    if (this._pending.size >= this.maxQueueSize) {
      return { accepted: false, reason: 'QUEUE_FULL', key };
    }

    const entry = {
      key,
      payload,
      processorFn,
      attempts: 0,
      lastError: initialError,
      enqueuedAt: new Date().toISOString(),
      timer: null,
    };

    this._pending.set(key, entry);
    const delayMs = this._scheduleNext(entry);
    return { accepted: true, deduped: false, key, delayMs };
  }

  _scheduleNext(entry) {
    if (this._stopped) return 0;
    const nextAttempt = entry.attempts + 1;
    const delayMs = this.computeDelayMs(nextAttempt);

    entry.timer = setTimeout(() => {
      this._executeEntry(entry).catch(() => {});
    }, delayMs);
    if (entry.timer.unref) entry.timer.unref();
    return delayMs;
  }

  async _executeEntry(entry) {
    if (this._stopped) return;
    if (this._inFlight.has(entry.key)) return;

    this._inFlight.add(entry.key);
    entry.attempts += 1;

    try {
      await entry.processorFn(entry.payload);
      // Success: remove from pending
      this._pending.delete(entry.key);
    } catch (err) {
      entry.lastError = err?.message || String(err);
      if (entry.attempts >= this.maxAttempts) {
        this._pending.delete(entry.key);
        this._pushDlq({
          key: entry.key,
          order_id: entry.payload?.order_id,
          gateway: entry.payload?.gateway,
          event_type: entry.payload?.event_type,
          attempts: entry.attempts,
          lastError: entry.lastError,
          failedAt: new Date().toISOString(),
        });
      } else if (!this._stopped) {
        this._scheduleNext(entry);
      }
    } finally {
      this._inFlight.delete(entry.key);
    }
  }

  _pushDlq(record) {
    if (this._dlq.length >= this.maxDlqSize) {
      this._dlq.shift();
    }
    this._dlq.push(record);
    console.error(JSON.stringify({
      level: 'ERROR',
      timestamp: record.failedAt,
      service: 'airisdrop-api',
      component: 'webhookRetryQueue',
      event: 'WEBHOOK_DLQ',
      key: record.key,
      attempts: record.attempts,
      errorMessage: record.lastError,
    }));
  }

  getDeadLetters() {
    return this._dlq.slice();
  }

  getStats() {
    return {
      pending: this._pending.size,
      inFlight: this._inFlight.size,
      dlq: this._dlq.length,
      stopped: this._stopped,
    };
  }

  stop() {
    this._stopped = true;
    for (const entry of this._pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    this._pending.clear();
  }
}

const defaultWebhookQueue = new WebhookRetryQueue();

module.exports = {
  WebhookRetryQueue,
  defaultWebhookQueue,
};
