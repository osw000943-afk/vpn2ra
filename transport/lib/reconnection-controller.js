'use strict';

class ReconnectionController {
  constructor(options = {}) {
    this.enabled = options.enabled !== false;
    // 0 means retry indefinitely with a capped delay; any positive value is
    // a hard cap. Both are valid deployment policies.
    this.maxAttempts = Math.max(0, Number(options.maxAttempts));
    this.baseDelayMs = Math.max(1, Number(options.baseDelayMs) || 500);
    this.maxDelayMs = Math.max(this.baseDelayMs, Number(options.maxDelayMs) || 30000);
    this.jitter = Math.min(0.99, Math.max(0, Number(options.jitter) || 0));
    this.timerFn = options.timerFn || ((fn, ms) => setTimeout(fn, ms));
    this.clearFn = options.clearFn || ((handle) => clearTimeout(handle));
    this.attempts = 0;
    this.cancelled = false;
    this.timer = null;
    this.lastDelayMs = null;
  }

  reset() {
    this.attempts = 0;
    this.lastDelayMs = null;
  }

  cancel() {
    this.cancelled = true;
    if (this.timer !== null) {
      this.clearFn(this.timer);
      this.timer = null;
    }
  }

  resume() {
    this.cancelled = false;
  }

  shouldReconnect() {
    if (!this.enabled || this.cancelled) return false;
    return this.maxAttempts === 0 || this.attempts < this.maxAttempts;
  }

  nextDelay() {
    const exponential = Math.min(this.maxDelayMs, this.baseDelayMs * (2 ** Math.min(this.attempts, 20)));
    const factor = 1 + (Math.random() * 2 - 1) * this.jitter;
    const delay = Math.round(Math.min(this.maxDelayMs, Math.max(1, exponential * factor)));
    this.attempts += 1;
    this.lastDelayMs = delay;
    return delay;
  }

  schedule(connectFn) {
    if (!this.shouldReconnect()) return false;
    // An error and a close can fire for the same failed open(). Without this
    // guard both schedule a timer and the first handle is leaked.
    if (this.timer !== null) this.clearFn(this.timer);
    const delay = this.nextDelay();
    this.timer = this.timerFn(() => {
      this.timer = null;
      if (!this.cancelled) Promise.resolve().then(() => connectFn(delay, this.attempts));
    }, delay);
    if (this.timer && typeof this.timer.unref === 'function') this.timer.unref();
    return true;
  }

  snapshot() {
    return {
      enabled: this.enabled,
      attempts: this.attempts,
      maxAttempts: this.maxAttempts,
      baseDelayMs: this.baseDelayMs,
      maxDelayMs: this.maxDelayMs,
      jitter: this.jitter,
      cancelled: this.cancelled,
      pending: this.timer !== null,
      lastDelayMs: this.lastDelayMs
    };
  }
}

module.exports = { ReconnectionController };
