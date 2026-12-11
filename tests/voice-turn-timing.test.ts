import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { turnDetection } from '../lib/voice/reply-options';

// Compare only the fixed silence windows. OpenAI classifies speech remotely.
// This fixture has clean synthesized speech, so use RMS to mark its quiet frames.
const wav = readFileSync('tests/fixtures/voice-wake/set-a-ten-minute-timer.wav');
const data = wav.indexOf('data') + 8;
const sampleRate = wav.readUInt32LE(wav.indexOf('fmt ') + 12);
assert.equal(sampleRate, 16000);
const frameMs = 20;
const frameSize = sampleRate * frameMs / 1000;
const frames: boolean[] = [];
for (let i = data; i + frameSize * 2 <= data + wav.readUInt32LE(data - 4); i += frameSize * 2) {
  let energy = 0;
  for (let j = 0; j < frameSize; j++) energy += (wav.readInt16LE(i + j * 2) / 32768) ** 2;
  frames.push(Math.sqrt(energy / frameSize) > 0.004);
}
const spoken = frames.slice(frames.indexOf(true), frames.lastIndexOf(true) + 1);

function endpoints(input: boolean[], silenceMs: number) {
  let quietMs = 0;
  let speaking = false;
  const ends: number[] = [];
  for (const [i, voiced] of input.entries()) {
    if (voiced) {
      speaking = true;
      quietMs = 0;
    } else if (speaking) {
      quietMs += frameMs;
      if (quietMs >= silenceMs) {
        ends.push((i + 1) * frameMs);
        speaking = false;
      }
    }
  }
  return ends;
}

test('fixed turn timing replays a short command and a mid-command hesitation', () => {
  // Insert the hesitation at a quiet gap between two voiced parts of the recording.
  let gap = spoken.indexOf(false, Math.floor(spoken.length / 2));
  assert.ok(gap > 0 && spoken.indexOf(true, gap) > gap);
  while (gap > 0 && !spoken[gap - 1]) gap--;
  const nextWord = spoken.indexOf(true, gap);
  for (const mode of ['quick', 'standard'] as const) {
    const policy = turnDetection(mode);
    assert.equal(policy.type, 'server_vad');
    for (const pause of [0, 300, 600, 900]) {
      const command = pause === 0 ? spoken : [
        ...spoken.slice(0, gap), ...Array(pause / frameMs).fill(false), ...spoken.slice(nextWord),
      ];
      const ends = endpoints([...command, ...Array(50).fill(false)], policy.silence_duration_ms);
      assert.equal(ends.length, pause === 900 || (mode === 'quick' && pause === 600) ? 2 : 1,
        mode + ' with ' + pause + ' ms pause');
      assert.equal(ends.at(-1)! - command.length * frameMs, mode === 'quick' ? 500 : 700);
    }
  }
});
