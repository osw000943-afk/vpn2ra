'use strict';

class BufferOverflowError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BufferOverflowError';
    this.code = code;
  }
}

class BufferPool {
  constructor(classes = [256, 1024, 4096, 16384, 65536], maxPerClass = 64) {
    this.classes = classes.slice().sort((a, b) => a - b);
    this.maxPerClass = maxPerClass;
    this.free = new Map(this.classes.map((size) => [size, []]));
    this.stats = { acquired: 0, released: 0, reused: 0, allocated: 0 };
  }

  acquire(size) {
    const bucket = this.free.get(size);
    if (!bucket) return Buffer.allocUnsafe(size);
    const cached = bucket.pop();
    if (cached) {
      this.stats.acquired += 1;
      this.stats.reused += 1;
      return cached;
    }
    this.stats.acquired += 1;
    this.stats.allocated += 1;
    return Buffer.allocUnsafe(size);
  }

  release(buffer) {
    if (!Buffer.isBuffer(buffer)) return;
    const bucket = this.free.get(buffer.byteLength);
    if (!bucket || bucket.length >= this.maxPerClass) return;
    if (buffer.byteLength <= 1024) buffer.fill(0);
    bucket.push(buffer);
    this.stats.released += 1;
  }

  snapshot() {
    return {
      ...this.stats,
      cached: Array.from(this.free.entries()).reduce((sum, [, list]) => sum + list.length, 0)
    };
  }
}

class TransportBufferManager {
  constructor(options = {}) {
    this.maxBytes = Math.max(1, Number(options.maxBytes) || 1048576);
    this.maxFrames = Math.max(1, Number(options.maxFrames) || 64);
    this.highWaterBytes = Math.max(1, Math.floor(this.maxBytes * (options.highWaterRatio || 0.5)));
    this.frames = [];
    this.queuedBytes = 0;
    this.overflows = 0;
    this.dropped = 0;
  }

  get size() {
    return this.frames.length;
  }

  get bytes() {
    return this.queuedBytes;
  }

  get highWater() {
    return this.highWaterBytes;
  }

  aboveHighWater() {
    return this.queuedBytes >= this.highWaterBytes;
  }

  enqueue(buffer, meta = null) {
    if (!Buffer.isBuffer(buffer)) throw new BufferOverflowError('invalid_buffer', 'queued item must be a Buffer');
    const nextBytes = this.queuedBytes + buffer.byteLength;
    if (this.frames.length + 1 > this.maxFrames || nextBytes > this.maxBytes) {
      this.overflows += 1;
      throw new BufferOverflowError('queue_overflow', `queue limit reached: ${this.frames.length + 1}/${this.maxFrames} frames, ${nextBytes}/${this.maxBytes} bytes`);
    }
    this.frames.push({ buffer, meta });
    this.queuedBytes = nextBytes;
    return true;
  }

  dequeue() {
    const item = this.frames.shift();
    if (!item) return null;
    this.queuedBytes -= item.buffer.byteLength;
    return item;
  }

  pushFront(item) {
    this.frames.unshift(item);
    this.queuedBytes += item.buffer.byteLength;
  }

  clear(reason = 'cleared') {
    this.dropped += this.frames.length;
    this.frames.length = 0;
    this.queuedBytes = 0;
    return reason;
  }

  snapshot() {
    return {
      frames: this.frames.length,
      bytes: this.queuedBytes,
      maxFrames: this.maxFrames,
      maxBytes: this.maxBytes,
      highWaterBytes: this.highWaterBytes,
      overflows: this.overflows,
      dropped: this.dropped,
      aboveHighWater: this.aboveHighWater()
    };
  }
}

module.exports = {
  TransportBufferManager,
  BufferPool,
  BufferOverflowError
};
