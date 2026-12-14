import assert from 'node:assert/strict';
import test from 'node:test';
import { configureReplyBuffer } from '../lib/voice/conversation';
import { observeConversation, type VoiceDiagnostics } from '../lib/voice/diagnostics';

function fixture(wakeDetectedAt?: number) {
  let time = 0;
  let latest: VoiceDiagnostics = { interruptions: 0 };
  const observer = observeConversation(value => { latest = value; }, wakeDetectedAt, () => time);
  return { observer, at: (ms: number) => { time = ms; }, latest: () => latest };
}

const vadEvent = (type: string, silence_duration_ms?: number) => ({
  type: 'session.updated',
  session: { audio: { input: { turn_detection: { type, silence_duration_ms } } } },
});

test('reply buffering reads back the target and falls back when a browser lacks or rejects control', () => {
  const supported = { jitterBufferTarget: null as number | null };
  assert.equal(configureReplyBuffer(supported), 120);
  assert.equal(supported.jitterBufferTarget, 120);

  const unsupported = {};
  assert.equal(configureReplyBuffer(unsupported), null);
  assert.equal('jitterBufferTarget' in unsupported, false);
  assert.equal(configureReplyBuffer({
    set jitterBufferTarget(_value: number) { throw new Error('Read-only receiver'); },
  }), null);
  assert.equal(configureReplyBuffer({
    get jitterBufferTarget() { return null; },
    set jitterBufferTarget(_value: number | null) { /* Ignored by the browser. */ },
  }), null);
});

test('voice diagnostics time a wake and a spoken turn using the negotiated silence duration', () => {
  const f = fixture(10);
  f.at(660);
  f.observer.ready();
  f.observer.event(vadEvent('server_vad', 500));
  f.at(1000);
  f.observer.event({ type: 'input_audio_buffer.speech_stopped' });
  f.at(1200);
  f.observer.event({ type: 'output_audio_buffer.started' });
  assert.equal(f.latest().wakeToReadyMs, 650);
  assert.equal(f.latest().replyStreamMs, 700);
  assert.equal(f.latest().localAudioMs, undefined);
  f.observer.event({ type: 'output_audio_buffer.cleared' });
  assert.equal(f.latest().interruptions, 1);
  f.observer.close();
});

test('semantic turn timing uses the observed endpoint and requires a spoken turn', () => {
  const f = fixture();
  f.observer.ready();
  f.observer.event(vadEvent('server_vad', 700));
  f.observer.event(vadEvent('semantic_vad'));
  f.observer.event({ type: 'output_audio_buffer.started' });
  assert.equal(f.latest().replyStreamMs, undefined);
  f.at(1250);
  f.observer.event({ type: 'input_audio_buffer.speech_stopped' });
  f.at(1550);
  f.observer.event({ type: 'output_audio_buffer.started' });
  assert.equal(f.latest().wakeToReadyMs, undefined);
  assert.equal(f.latest().replyStreamMs, 300);
  assert.equal(f.latest().silenceWindowMs, undefined);
  f.observer.close();
});

test('speaker stats count only this call and stay separate from speech interruptions', () => {
  const stats = { underrunEvents: 9 };
  const output = { context: { playbackStats: stats } } as unknown as AudioNode;
  const f = fixture();
  try {
    f.observer.track({} as RTCRtpReceiver, output, 120);
    assert.equal(f.latest().outputUnderruns, 0);
    stats.underrunEvents += 2;
    f.observer.suspended();
    f.observer.event({ type: 'output_audio_buffer.stopped' });
    assert.equal(f.latest().outputUnderruns, 2);
    assert.equal(f.latest().audioSuspensions, 1);
    assert.equal(f.latest().interruptions, 0);
  } finally { f.observer.close(); }
});

test('restricted local counters do not disable packet diagnostics', async () => {
  const output = { context: { get playbackStats() { throw new Error('Restricted'); } } } as unknown as AudioNode;
  const f = fixture();
  try {
    f.observer.track({ getStats: async () => [
      { type: 'inbound-rtp', kind: 'audio', packetsLost: 1 },
    ] } as unknown as RTCRtpReceiver, output, null);
    await Promise.resolve();
    assert.equal(f.latest().outputUnderruns, undefined);
    assert.equal(f.latest().packetsLost, 1);
  } finally { f.observer.close(); }
});

test('local audio may arrive before the stream event; absent network counters stay unavailable', async () => {
  const f = fixture();
  let level = 0;
  const analyser = {
    context: { state: 'running' },
    getFloatTimeDomainData: (levels: Float32Array) => levels.fill(level),
    disconnect() {},
  };
  const source = { context: { createAnalyser: () => analyser }, connect() {} } as unknown as AudioNode;
  const receiver = { getStats: async () => [
    { type: 'outbound-rtp', kind: 'audio', packetsLost: 99 },
    { type: 'inbound-rtp', kind: 'audio', packetsLost: 2, concealedSamples: 480 },
  ] } as unknown as RTCRtpReceiver;
  try {
    f.observer.track(receiver, source, null);
    assert.equal(f.latest().playbackPath, 'direct');
    assert.equal(f.latest().outputUnderruns, undefined);
    assert.equal(f.latest().replyBufferTargetMs, null);
    await Promise.resolve();
    assert.equal(f.latest().packetsLost, 2);
    assert.equal(f.latest().concealedSamples, 480);
    assert.equal(f.latest().packetsDiscarded, undefined);
    f.observer.event(vadEvent('server_vad', 700));
    f.at(1000);
    f.observer.event({ type: 'input_audio_buffer.speech_stopped' });
    f.at(1030);
    level = 0.2;
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(f.latest().localAudioMs, undefined);
    f.at(1060);
    f.observer.event({ type: 'output_audio_buffer.started' });
    assert.equal(f.latest().localAudioMs, 730);
    assert.equal(f.latest().replyStreamMs, 760);
    // Local audio still contains a previous reply even though its stream ended.
    f.observer.event({ type: 'output_audio_buffer.stopped' });
    f.observer.event({ type: 'input_audio_buffer.speech_started' });
    f.observer.event({ type: 'input_audio_buffer.speech_stopped' });
    f.observer.event({ type: 'output_audio_buffer.started' });
    assert.equal(f.latest().localAudioMs, undefined);
  } finally { f.observer.close(); }
});
