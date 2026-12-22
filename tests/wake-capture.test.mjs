import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../public/voice-wake/capture.js', import.meta.url), 'utf8');

function capture() {
  const errors = [];
  let drained = 0;
  let processor;
  runInNewContext(source, {
    sampleRate: 1000,
    AudioWorkletProcessor: class {
      port = {
        postMessage: data => {
          if (data.error) errors.push(data.error);
          if (data.type === 'drained') drained++;
        },
      };
    },
    registerProcessor: (_, Processor) => { processor = new Processor(); },
  });
  return {
    errors,
    drained: () => drained,
    command: data => processor.port.onmessage({ data }),
    tick(value) {
      const input = new Float32Array(50).fill(value);
      const output = new Float32Array(50);
      processor.process([[input]], [[output]]);
      return Array.from(output);
    },
  };
}

test('wake handoff plays only the retained suffix in order and catches up to live audio', () => {
  const { tick, command, errors, drained } = capture();
  const silence = Array(50).fill(0);
  for (let i = 0; i < 59; i++) assert.deepEqual(tick(-1), silence);
  // The retained suffix crosses the 3000-sample ring boundary.
  for (let i = 0; i < 4; i++) assert.deepEqual(tick(0.25), silence);
  command({ type: 'hold', from: 2950 });
  for (let i = 0; i < 4; i++) assert.deepEqual(tick(0.5), silence);
  assert.equal(drained(), 0);
  command({ type: 'send' });
  const received = [];
  for (let i = 0; i < 4; i++) received.push(...tick(0.75));
  for (let i = 0; i < 40; i++) received.push(...tick(0));
  assert.equal(drained(), 1);
  assert.equal(received[0], 0.25);
  assert.ok(received.every(value => value >= 0));
  const markers = received.filter(value => [0.25, 0.5, 0.75].includes(value));
  assert.deepEqual(markers.filter((value, i) => value !== markers[i - 1]), [0.25, 0.5, 0.75]);
  // A follow-up must arrive immediately after sustained quiet.
  assert.deepEqual(tick(-0.5), Array(50).fill(-0.5));
  assert.equal(drained(), 1);
  assert.deepEqual(errors, []);
});

test('expired history and a connection that outlasts the buffer send no partial request', () => {
  for (const expired of [true, false]) {
    const { tick, command, errors, drained } = capture();
    const silence = Array(50).fill(0);
    for (let i = 0; i < 61; i++) assert.deepEqual(tick(0.25), silence);
    command({ type: 'hold', from: expired ? 0 : 3050 });
    if (!expired) {
      for (let i = 0; i < 201; i++) assert.deepEqual(tick(0.5), silence);
    }
    assert.equal(errors.length, 1);
    command({ type: 'send' });
    assert.deepEqual(tick(0.75), silence);
    assert.equal(drained(), 0);
  }
});
