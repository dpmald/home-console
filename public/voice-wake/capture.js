// This mono worklet has two consumers over its lifetime. Standby sends batches
// only to the local keyword detector. After a hit the same microphone feeds RTP.
class WakeCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mode = 'detect';
    this.samples = new Float32Array(Math.round(sampleRate / 10));
    this.position = 0;
    this.history = new Float32Array(Math.ceil(sampleRate * 3));
    this.written = 0;
    this.read = 0;
    this.quiet = 0;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'hold' && this.mode === 'detect') this.hold(data.from);
      if (data.type === 'send' && this.mode === 'hold') this.mode = 'drain';
    };
  }

  fail() {
    this.mode = 'stopped';
    this.history = null;
    this.port.postMessage({ error: 'Kitchen could not keep the start of that request. Tap Talk and try again.' });
  }

  hold(from) {
    if (!Number.isSafeInteger(from) || from < 0 || from < this.written - this.history.length || from > this.written) {
      this.fail();
      return;
    }
    // Keep the start of the request even when setup stalls. Overflow must
    // discard the whole request instead of sending a partial household command.
    const pending = new Float32Array(Math.ceil(sampleRate * 10));
    const count = this.written - from;
    const start = from % this.history.length;
    const first = Math.min(count, this.history.length - start);
    pending.set(this.history.subarray(start, start + first));
    if (first < count) pending.set(this.history.subarray(0, count - first), first);
    this.history = pending;
    this.written = count;
    this.mode = 'hold';
  }

  append(channel) {
    const at = this.written % this.history.length;
    const first = Math.min(channel.length, this.history.length - at);
    this.history.set(channel.subarray(0, first), at);
    if (first < channel.length) this.history.set(channel.subarray(first), 0);
    this.written += channel.length;
  }

  detect(channel) {
    let cursor = 0;
    while (cursor < channel.length) {
      const count = Math.min(this.samples.length - this.position, channel.length - cursor);
      // Sherpaw rejects a whole batch if any PCM sample falls outside [-1, 1].
      for (let i = 0; i < count; i++) {
        this.samples[this.position + i] = Math.max(-1, Math.min(1, channel[cursor + i]));
      }
      cursor += count;
      this.position += count;
      if (this.position === this.samples.length) {
        this.port.postMessage(this.samples, [this.samples.buffer]);
        this.samples = new Float32Array(Math.round(sampleRate / 10));
        this.position = 0;
      }
    }
  }

  drain(output) {
    for (let i = 0; i < output.length; i++) {
      const index = Math.floor(this.read);
      const value = this.history[index % this.history.length];
      const backlog = this.written - this.read - (output.length - i);
      const step = 1 + Math.max(0, Math.min(0.08, backlog));
      const next = this.history[Math.min(index + 1, this.written - 1) % this.history.length];
      output[i] = value + (next - value) * (this.read - index);
      this.read = Math.min(this.written - (output.length - i - 1), this.read + step);
      // Preserve enough silence for both turn detectors. Catch up faster in
      // sustained quiet without skipping the next speech onset.
      this.quiet = Math.abs(output[i]) < 0.002 ? this.quiet + 1 : 0;
      if (this.quiet > sampleRate * 0.75) {
        for (let skip = 0; skip < 8 && this.written - this.read >= output.length - i; skip++) {
          if (Math.abs(this.history[Math.floor(this.read) % this.history.length]) >= 0.002) break;
          this.read++;
        }
      }
    }
    if (this.read >= this.written) {
      this.mode = 'live';
      this.history = null;
      this.port.postMessage({ type: 'drained' });
    }
  }

  process(inputs, outputs) {
    if (this.mode === 'stopped') return false;
    const channel = inputs[0]?.[0];
    const output = outputs[0]?.[0];
    if (!channel || !output) return true;
    if (this.mode === 'live') {
      output.set(channel);
      return true;
    }
    if (this.mode !== 'detect' && this.written - this.read + channel.length > this.history.length) {
      this.fail();
      return false;
    }
    this.append(channel);
    if (this.mode === 'detect') this.detect(channel);
    if (this.mode === 'drain') this.drain(output);
    return true;
  }
}

registerProcessor('kitchen-wake-capture', WakeCapture);
