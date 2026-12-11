import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createKeywordSpotter } from '@sherpaw/kws/node';
import { wakeCaptureStart, wakeDetectorOptions } from '../lib/voice/wake-phrase';

// Synthetic 16 kHz mono PCM clips rendered with Windows Speech (David and Zira).
// These files exercise real inference without needing a mic, account or network.
async function readClip(name: string) {
  const wav = await readFile(`tests/fixtures/voice-wake/${name}.wav`);
  const data = wav.indexOf('data') + 8;
  const sampleCount = wav.readUInt32LE(data - 4) / 2;
  const samples = new Float32Array(sampleCount + 16000); // Drain the streaming decoder.
  for (let i = 0; i < sampleCount; i++) samples[i] = wav.readInt16LE(data + i * 2) / 32768;
  return samples;
}

function spokenSection(samples: Float32Array) {
  const first = samples.findIndex(value => Math.abs(value) > 0.006);
  let last = samples.length - 1;
  while (last > first && Math.abs(samples[last]) <= 0.006) last--;
  return samples.slice(Math.max(0, first - 192), last + 192);
}

test('offline English model recognizes Hey Kitchen and rejects a similar sounding phrase', async (t) => {
  const detector = await createKeywordSpotter({
    model: {
      data: await readFile('public/voice-wake/zipformer-4ca3ae0d.data'),
      metadata: JSON.parse(await readFile('public/voice-wake/zipformer-e7e22329.json', 'utf8')),
    },
    ...wakeDetectorOptions,
  });
  t.after(() => detector.dispose());

  for (const [name, expected] of [['hey-chicken', []], ['hey-kitchen', ['Hey Kitchen']]] as const) {
    await detector.reset();
    const clip = await readClip(name);
    const detected = [];
    for (let i = 0; i < clip.length; i += 1600) {
      const hits = await detector.processAudio(clip.subarray(i, i + 1600), 16000);
      detected.push(...hits.map((hit) => hit.label));
    }
    assert.deepEqual(detected, expected, name);
  }

  const rate = 16000;
  const wake = spokenSection(await readClip('hey-kitchen'));
  const command = spokenSection(await readClip('set-a-ten-minute-timer'));
  // Changing speech pace and its start relative to the 100 ms input batches
  // changes the decoder's reporting lag. Retain the first word in each case.
  const cases = [[1, 600, 0], [1.15, 400, 0], [1.25, 400, 0], [1.25, 440, 0],
    [1, 520, 40], [1, 530, 40], [1, 540, 40]] as const;
  for (const [speed, offsetMs, gapMs] of cases) {
    await detector.reset();
    const wakeAt = offsetMs * 16;
    const wakeEnd = wakeAt + Math.floor(wake.length / speed);
    const commandAt = wakeEnd + gapMs * 16;
    const utterance = new Float32Array(commandAt + command.length + rate);
    for (let i = wakeAt; i < wakeEnd; i++) utterance[i] = wake[Math.floor((i - wakeAt) * speed)];
    utterance.set(command, commandAt);
    let start: number | undefined;
    for (let i = 0; i < utterance.length; i += 1600) {
      const frame = utterance.subarray(i, i + 1600);
      const [hit] = await detector.processAudio(frame, rate);
      if (!hit) continue;
      start = wakeCaptureStart(i + frame.length, rate, hit.timestamps);
      break;
    }
    assert.ok(start !== undefined && start >= wakeAt && start <= commandAt,
      `speed ${speed}, onset ${offsetMs} ms: handoff sample ${start} should lie in [${wakeAt}, ${commandAt}]`);
  }

  const similar = spokenSection(await readClip('hey-chicken'));
  for (const lead of [similar, new Float32Array(0)]) {
    await detector.reset();
    const start = 530 * 16;
    const utterance = new Float32Array(start + lead.length + 640 + command.length + rate);
    utterance.set(lead, start);
    utterance.set(command, start + lead.length + 640);
    for (let i = 0; i < utterance.length; i += 1600) {
      assert.deepEqual(await detector.processAudio(utterance.subarray(i, i + 1600), rate), []);
    }
  }
});

test('the wake handoff requires usable matched token timing', () => {
  for (const times of [[], [0.2], [0, 0, 0, 0, 0, 0, 0], [0, 0.1, 0.2, NaN, 0.4, 0.5, 0.6]]) {
    assert.equal(wakeCaptureStart(16000, 16000, times), undefined);
  }
});
