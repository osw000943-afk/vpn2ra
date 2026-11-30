'use strict';

class FrameError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FrameError';
    this.code = code;
  }
}

class BinaryFrameEncoder {
  constructor(maxFrameBytes = 1048576) {
    this.maxFrameBytes = maxFrameBytes;
  }

  encode(payload) {
    if (typeof payload === 'string') throw new FrameError('text_frame_rejected', 'text payloads are not allowed on a binary transport');
    let buffer;
    if (Buffer.isBuffer(payload)) {
      buffer = payload;
    } else if (payload instanceof ArrayBuffer) {
      buffer = Buffer.from(payload);
    } else if (ArrayBuffer.isView(payload)) {
      buffer = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
    } else {
      throw new FrameError('invalid_payload', 'payload must be Buffer, ArrayBuffer or ArrayBufferView');
    }
    if (buffer.byteLength > this.maxFrameBytes) {
      throw new FrameError('frame_too_large', `frame ${buffer.byteLength} exceeds ${this.maxFrameBytes}`);
    }
    return buffer;
  }

  encodeMany(chunks) {
    if (!Array.isArray(chunks)) throw new FrameError('invalid_payload', 'chunks must be an array');
    return chunks.map((chunk) => this.encode(chunk));
  }
}

class BinaryFrameDecoder {
  constructor(maxFrameBytes = 1048576) {
    this.maxFrameBytes = maxFrameBytes;
    this.fragments = [];
    this.fragmentBytes = 0;
  }

  decode(data, isBinary = true) {
    if (isBinary === false) throw new FrameError('text_frame_rejected', 'text frames are not accepted');
    if (Array.isArray(data)) return this.decodeFragments(data);
    const buffer = this.toBuffer(data);
    if (buffer.byteLength > this.maxFrameBytes) {
      throw new FrameError('frame_too_large', `frame ${buffer.byteLength} exceeds ${this.maxFrameBytes}`);
    }
    return buffer;
  }

  pushFragment(data) {
    const buffer = this.toBuffer(data);
    this.fragmentBytes += buffer.byteLength;
    if (this.fragmentBytes > this.maxFrameBytes) {
      this.reset();
      throw new FrameError('frame_too_large', `fragmented frame ${this.fragmentBytes} exceeds ${this.maxFrameBytes}`);
    }
    this.fragments.push(buffer);
    return this.fragmentBytes;
  }

  flushFragments() {
    if (this.fragments.length === 0) return Buffer.alloc(0);
    const merged = this.fragments.length === 1 ? this.fragments[0] : Buffer.concat(this.fragments, this.fragmentBytes);
    this.reset();
    if (merged.byteLength > this.maxFrameBytes) {
      throw new FrameError('frame_too_large', `frame ${merged.byteLength} exceeds ${this.maxFrameBytes}`);
    }
    return merged;
  }

  reset() {
    this.fragments.length = 0;
    this.fragmentBytes = 0;
  }

  decodeFragments(list) {
    let total = 0;
    const buffers = [];
    for (const item of list) {
      const buffer = this.toBuffer(item);
      total += buffer.byteLength;
      if (total > this.maxFrameBytes) {
        throw new FrameError('frame_too_large', `frame ${total} exceeds ${this.maxFrameBytes}`);
      }
      buffers.push(buffer);
    }
    if (buffers.length === 1) return buffers[0];
    return Buffer.concat(buffers, total);
  }

  toBuffer(data) {
    if (Buffer.isBuffer(data)) return data;
    if (data instanceof ArrayBuffer) return Buffer.from(data);
    if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    throw new FrameError('invalid_payload', 'binary frame must be Buffer, ArrayBuffer or ArrayBufferView');
  }
}

module.exports = {
  BinaryFrameEncoder,
  BinaryFrameDecoder,
  FrameError
};
