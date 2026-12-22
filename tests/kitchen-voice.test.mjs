import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { openKitchen } from './helpers/kiosk-browser.mjs';
import { prepareHandoffAudio } from './helpers/voice-handoff-audio.mjs';

test('one-breath Hey Kitchen audio, follow-ups and transient disconnect use the same conversation', async t => {
  const page = await openKitchen(t, { viewport: { width: 1920, height: 1080 } });
  await page.clock.install();
  const wakeAudio = readFileSync('tests/fixtures/voice-wake/hey-kitchen-quick.wav').toString('base64');
  const commandAudio = readFileSync('tests/fixtures/voice-wake/set-a-ten-minute-timer.wav').toString('base64');
  // Synthetic device audio, with real browser media tracks, acoustic model and WebRTC transport.
  await page.evaluate(() => {
    const tracks = [];
    const audio = new AudioContext();
    // Meter the signal sent to the speaker after volume control. The HTML
    // element carries the unattenuated input and must always stay muted.
    const connect = AudioNode.prototype.connect;
    const replyGains = new WeakSet();
    AudioNode.prototype.connect = function (node, ...rest) {
      const result = connect.call(this, node, ...rest);
      if (this instanceof MediaStreamAudioSourceNode && node instanceof GainNode) replyGains.add(node);
      if (replyGains.has(this) && node === this.context.destination) {
        const analyser = this.context.createAnalyser();
        connect.call(this, analyser);
        const samples = new Float32Array(analyser.fftSize);
        window.replyContext = this.context;
        window.measureReply = () => {
          analyser.getFloatTimeDomainData(samples);
          return Math.sqrt(samples.reduce((sum, value) => sum + value ** 2, 0) / samples.length);
        };
      }
      return result;
    };
    const microphones = [];
    const micConstraints = [];
    const overlapOnOpen = [];
    const messages = [];
    let clientPeer;
    const NativePeer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends NativePeer {
      constructor(config) {
        super(config);
        clientPeer = this;
      }
    };
    navigator.mediaDevices.getUserMedia = async constraints => {
      // Chromium Android only updates MODE_IN_COMMUNICATION when zero input
      // streams are open, so previous mic tracks must be ended before reopening.
      overlapOnOpen.push(tracks.some(track => track.readyState === 'live'));
      micConstraints.push(constraints?.audio ?? null);
      await audio.resume();
      const dest = audio.createMediaStreamDestination();
      microphones.push(dest);
      tracks.push(...dest.stream.getTracks());
      return dest.stream;
    };
    window.voiceFixture = {
      tracks, messages, microphones, micConstraints, overlapOnOpen, peers: [], audio, channel: null,
      createProviderPeer: () => new NativePeer(),
      replyReceiver: () => clientPeer.getReceivers().find(receiver => receiver.track.kind === 'audio'),
      setConnectionState(state) {
        Object.defineProperty(clientPeer, 'connectionState', { configurable: true, value: state });
        clientPeer.dispatchEvent(new Event('connectionstatechange'));
      },
    };
  });
  await page.evaluate(prepareHandoffAudio, { wake: wakeAudio, command: commandAudio });
  let sessions = 0;
  const replyOptions = [];
  await page.route('**/api/voice/session', async route => {
    sessions++;
    const headers = route.request().headers();
    replyOptions.push({ voice: headers['x-kitchen-reply-voice'], speed: headers['x-kitchen-reply-speed'],
      timing: headers['x-kitchen-turn-timing'] });
    const sdp = await page.evaluate(async offer => {
      const f = window.voiceFixture;
      const peer = f.createProviderPeer();
      f.peers.push(peer);
      if (f.peers.length === 1) peer.ontrack = event => f.observeProviderAudio(event.track);
      const output = f.audio.createMediaStreamDestination();
      const oscillator = f.audio.createOscillator();
      f.replyLevel = f.audio.createGain();
      oscillator.connect(f.replyLevel).connect(output);
      oscillator.start();
      oscillator.stop(f.audio.currentTime + 120);
      peer.ondatachannel = ({ channel }) => {
        f.channel = channel;
        channel.onmessage = event => f.messages.push(JSON.parse(event.data));
      };
      await peer.setRemoteDescription({ type: 'offer', sdp: offer });
      const transceiver = peer.getTransceivers().find(item => item.receiver.track.kind === 'audio');
      transceiver.direction = 'sendrecv';
      await transceiver.sender.replaceTrack(output.stream.getAudioTracks()[0]);
      await peer.setLocalDescription(await peer.createAnswer());
      if (peer.iceGatheringState !== 'complete') await new Promise(resolve => {
        peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === 'complete') resolve(); };
      });
      // Withhold the SDP answer until every word of the first command has
      // been spoken. Nothing on the incoming RTP stream can arrive until then.
      if (f.peers.length === 1) await f.commandFinished;
      return peer.localDescription.sdp;
    }, route.request().postData());
    await route.fulfill({ contentType: 'application/sdp', body: sdp });
  });
  async function provider(event) {
    await page.evaluate(value => window.voiceFixture.channel.send(JSON.stringify(value)), event);
  }
  async function tool(id, name, args, status = 'completed') {
    await provider({ type: 'response.done', response: { id: 'response_' + id, status, output: [
      { type: 'function_call', call_id: id, name, arguments: JSON.stringify(args) },
    ] } });
  }
  async function result(id) {
    await page.waitForFunction(id => window.voiceFixture.messages.some(m => m.item?.call_id === id), id);
    return page.evaluate(id => JSON.parse(window.voiceFixture.messages.find(m => m.item?.call_id === id).item.output), id);
  }
  const dock = page.locator('.hearth-dock');
  const launcher = dock.getByRole('button', { name: /Kitchen voice|Hey Kitchen on/i });
  const dialog = page.getByRole('dialog');
  const wake = dialog.getByRole('switch', { name: 'Hands-free wake' });
  const volume = dialog.getByRole('slider', { name: 'Reply volume' });
  const speed = dialog.getByRole('slider', { name: 'Reply speed' });
  const preset = dialog.getByRole('combobox', { name: 'Voice', exact: true });
  const timing = dialog.getByRole('combobox', { name: 'Turn timing' });

  await launcher.click();
  assert.equal(await wake.getAttribute('aria-checked'), 'false');
  assert.equal(await volume.inputValue(), '25');
  assert.equal(await speed.inputValue(), '1');
  assert.equal(await preset.inputValue(), '');
  assert.equal(await timing.inputValue(), 'standard');
  assert.equal(await page.evaluate(() => window.voiceFixture.tracks.length), 0);
  await wake.click();
  await dialog.getByText('Listening for “Hey Kitchen”').waitFor();
  await dialog.getByRole('button', { name: 'Close Kitchen voice' }).click();
  assert.equal(sessions, 0);
  await page.evaluate(() => window.voiceFixture.sayFullCommand());
  try {
    await dialog.getByRole('heading', { name: 'Listening' }).waitFor({ timeout: 15000 });
  } catch (error) {
    const state = await page.evaluate(() => ({
      microphones: window.voiceFixture.tracks.map(track => track.readyState),
      status: document.querySelector('[role=dialog] [role=status]')?.textContent,
      heading: document.querySelector('[role=dialog] h2')?.textContent,
    }));
    throw new Error(`Continuous wake failed; ${sessions} session request(s), device ${JSON.stringify(state)}`, { cause: error });
  }
  assert.equal(sessions, 1);
  assert.deepEqual(replyOptions[0], { voice: undefined, speed: undefined, timing: undefined });
  await preset.selectOption('cedar');
  await timing.selectOption('quick');
  for (let step = 0; step < 3; step++) await speed.press('ArrowLeft');
  assert.equal(await speed.inputValue(), '0.85');
  assert.deepEqual(await page.evaluate(() => window.voiceFixture.tracks.map(t => t.readyState)), ['live']);
  await page.waitForFunction(() => window.voiceFixture.receivedMarkers.includes(3), undefined, { timeout: 8000 });
  await page.evaluate(() => window.voiceFixture.sayFollowUp());
  await page.waitForFunction(() => window.voiceFixture.receivedMarkers.includes(4), undefined, { timeout: 8000 });
  assert.deepEqual(await page.evaluate(() => window.voiceFixture.receivedMarkers), [1, 2, 3, 4]);

  const trackActive = () => [...document.querySelectorAll('audio')].some(audio =>
    audio.srcObject?.getAudioTracks()[0] === window.voiceFixture.replyReceiver().track && audio.muted && !audio.paused);
  await page.waitForFunction(trackActive);
  await page.waitForFunction(() => window.measureReply?.() > 0.035 && window.measureReply() < 0.25, undefined, { timeout: 8000 });
  await volume.press('Home');
  assert.equal(await volume.getAttribute('aria-valuetext'), 'Muted');
  await page.waitForFunction(() => window.measureReply() < 0.005, undefined, { timeout: 8000 });
  await volume.press('ArrowRight');
  await volume.press('ArrowRight');
  assert.equal(await volume.inputValue(), '10');
  await page.waitForFunction(() => window.measureReply() > 0.02, undefined, { timeout: 8000 });

  await page.evaluate(() => window.voiceFixture.setConnectionState('disconnected'));
  await dialog.getByRole('button', { name: 'End conversation' }).waitFor();
  assert.equal(await page.evaluate(() => window.voiceFixture.tracks[0].readyState), 'live');
  await page.evaluate(() => window.voiceFixture.setConnectionState('connected'));
  await page.clock.fastForward(5000);

  await tool('timer1', 'set_timer', { seconds: 75, label: 'Pasta' });
  assert.equal((await result('timer1')).ok, true);
  await tool('timer1', 'set_timer', { seconds: 75, label: 'Pasta' });
  await tool('cancelled1', 'set_timer', { seconds: 10, label: 'Interrupted' }, 'cancelled');
  await tool('context1', 'get_console_context', {});
  const context = await result('context1');
  assert.equal(context.ok, true);
  assert.equal(context.timers.length, 1);
  assert.equal(context.timers[0].label, 'Pasta');
  assert.equal(await page.evaluate(() => window.voiceFixture.messages.filter(m => m.item?.call_id === 'timer1').length), 1);
  await tool('theme1', 'set_console_theme', { theme: 'dark' });
  assert.equal((await result('theme1')).ok, true);
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await tool('context2', 'get_console_context', {});
  assert.equal((await result('context2')).theme, 'dark');
  await page.getByRole('button', { name: 'Switch to Light mode' }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await provider({ type: 'response.output_audio_transcript.done', transcript: 'Your pasta timer is running.' });
  await dialog.getByText('Your pasta timer is running.').waitFor();
  await page.evaluate(() => { window.voiceFixture.replyLevel.gain.value = 0; });
  await page.waitForFunction(() => window.measureReply() < 0.001);
  await provider({ type: 'session.created', session: { audio: { input: {
    turn_detection: { type: 'server_vad', silence_duration_ms: 700 },
  } } } });
  await provider({ type: 'input_audio_buffer.speech_stopped' });
  await provider({ type: 'output_audio_buffer.started' });
  await dialog.getByRole('heading', { name: 'Speaking' }).waitFor();
  // After the opening wake turn drains and finishes, the raw standby mic closes
  // before the echo-cancelled conversation mic opens.
  await page.waitForFunction(() => window.voiceFixture.tracks.length === 2);
  assert.deepEqual(await page.evaluate(() => window.voiceFixture.tracks.map(t => t.readyState)), ['ended', 'live']);
  assert.deepEqual(await page.evaluate(() => window.voiceFixture.overlapOnOpen), [false, false]);
  assert.deepEqual(await page.evaluate(() => window.voiceFixture.micConstraints), [
    { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  ]);
  await page.evaluate(() => { window.voiceFixture.replyLevel.gain.value = 1; });
  const diagnostics = dialog.locator('details').filter({ hasText: 'Voice diagnostics' });
  await diagnostics.locator('summary').click();
  const metric = label => diagnostics.locator('dt', { hasText: label }).locator('+ dd');
  assert.equal(await page.evaluate(() => window.voiceFixture.replyReceiver().jitterBufferTarget), 120);
  assert.equal(await metric('Reply buffer target').textContent(), '120 ms');
  assert.equal(await metric('Reply output').textContent(), 'Direct');
  assert.match(await metric('Wake to ready').textContent(), /^\d+ ms$/);
  await metric('Speech end to local audio').filter({ hasText: /\d+ ms/ }).waitFor();
  assert.ok(parseInt(await metric('Speech end to reply stream').textContent(), 10) >= 700);
  // Lose local playback mid-reply without interrupting the peer. Verify fresh
  // audio after recovery, since an analyser can retain a pre-suspension frame.
  await page.evaluate(() => [...document.querySelectorAll('audio')].find(el => el.srcObject).pause());
  await page.waitForFunction(trackActive, undefined, { timeout: 3000 });
  await page.evaluate(() => window.replyContext.suspend());
  await metric('Audio suspensions').filter({ hasText: /^1$/ }).waitFor({ timeout: 3000 });
  await page.waitForFunction(() => window.replyContext.state === 'running', undefined, { timeout: 3000 });
  await page.evaluate(() => { window.voiceFixture.replyLevel.gain.value = 0; });
  await page.waitForFunction(() => window.measureReply() < 0.001);
  await page.evaluate(() => { window.voiceFixture.replyLevel.gain.value = 1; });
  await page.waitForFunction(() => window.measureReply() > 0.02);
  assert.equal(await metric('Speech interruptions').textContent(), '0');
  await provider({ type: 'input_audio_buffer.speech_started' });
  await dialog.getByRole('heading', { name: 'Listening' }).waitFor();
  await provider({ type: 'output_audio_buffer.cleared' });
  await metric('Speech interruptions').filter({ hasText: /^1$/ }).waitFor();
  await diagnostics.locator('summary').click();
  assert.equal(sessions, 1);

  await tool('grocery1', 'add_grocery_items', { items: [{ name: 'synthetic test item' }] });
  assert.equal((await result('grocery1')).ok, false); // Isolated route rejects the write.
  await tool('end1', 'end_session', {});
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('audio')].some(el => el.srcObject)), false);
  await dock.getByRole('button', { name: 'Hey Kitchen on' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.voiceFixture.tracks.map(t => t.readyState)), ['ended', 'ended', 'live']);
  assert.deepEqual(await page.evaluate(() => window.voiceFixture.overlapOnOpen), [false, false, false]);
  assert.deepEqual(await page.evaluate(() => window.voiceFixture.micConstraints[2]), {
    channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
  });

  await launcher.click();
  await wake.click();
  await page.waitForFunction(() => window.voiceFixture.tracks.every(t => t.readyState === 'ended'));
  assert.equal(await wake.getAttribute('aria-checked'), 'false');
  // Typed entry starts a new conversation without opening a microphone.
  // Simulate a WebView without Web Audio input that also rejects buffer writes.
  await page.evaluate(() => {
    AudioContext.prototype.createMediaStreamSource = () => { throw new DOMException('Unsupported', 'NotSupportedError'); };
    Object.defineProperty(RTCRtpReceiver.prototype, 'jitterBufferTarget', {
      configurable: true,
      set() { throw new DOMException('Unsupported', 'NotSupportedError'); },
    });
  });
  await dialog.getByRole('textbox').fill('Show my timers');
  await dialog.getByRole('button', { name: 'Send' }).click();
  await page.waitForFunction(() => window.voiceFixture.messages.some(m => m.item?.content?.[0]?.text === 'Show my timers'));
  assert.equal(sessions, 2);
  assert.deepEqual(replyOptions[1], { voice: 'cedar', speed: '0.85', timing: 'quick' });
  assert.equal(await metric('Reply buffer target').textContent(), 'Automatic');
  assert.equal(await metric('Reply output').textContent(), 'Player');
  assert.equal(await metric('Output underruns').textContent(), '—');
  await page.waitForFunction(() => [...document.querySelectorAll('audio')].some(audio =>
    audio.srcObject?.active && !audio.paused && !audio.muted && audio.volume === 0.1 && audio.currentTime > 0));
  await volume.press('Home');
  await page.waitForFunction(() => [...document.querySelectorAll('audio')].some(audio => audio.srcObject && audio.muted));
  await volume.press('ArrowRight');
  await volume.press('ArrowRight');
  assert.equal(await page.evaluate(() => window.voiceFixture.tracks.length), 3);
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = await dialog.boundingBox();
  assert.ok(panel.x >= 0 && panel.x + panel.width <= 390 && panel.y >= 0 && panel.y + panel.height <= 844);
  await page.evaluate(() => window.voiceFixture.setConnectionState('disconnected'));
  await dialog.getByRole('button', { name: 'End conversation' }).waitFor();
  await page.clock.fastForward(5000);
  await dialog.getByText(/Voice disconnected/).waitFor({ timeout: 8000 });
  await dialog.getByRole('button', { name: 'Talk', exact: true }).waitFor();
  assert.equal(sessions, 2);
  assert.equal(await page.evaluate(() => localStorage.getItem('home-console.wake.enabled')), '0');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.reload();
  await launcher.click();
  assert.equal(await volume.inputValue(), '10');
  assert.equal(await preset.inputValue(), 'cedar');
  assert.equal(await timing.inputValue(), 'quick');
  assert.equal(await speed.inputValue(), '0.85');
});

test('failed connection preserves a typed question and late mic permission cannot reopen a closed conversation', async t => {
  const page = await openKitchen(t, { viewport: { width: 1280, height: 720 } });
  const launcher = page.locator('.hearth-dock').getByRole('button', { name: 'Kitchen voice', exact: true });
  const dialog = page.getByRole('dialog');
  await launcher.click();
  const prompt = 'What is on the calendar?';
  await dialog.getByRole('textbox').fill(prompt);
  await dialog.getByRole('button', { name: 'Send' }).click();
  await dialog.getByText(/Kitchen voice is unavailable/).waitFor();
  assert.equal(await dialog.getByRole('textbox').inputValue(), prompt);

  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {
      window.grantTestMic = () => {
        const context = new AudioContext();
        const destination = context.createMediaStreamDestination();
        window.lateTrack = destination.stream.getAudioTracks()[0];
        resolve(destination.stream);
        void context.close();
      };
    });
  });
  await dialog.getByRole('button', { name: 'Talk', exact: true }).click();
  await page.waitForFunction(() => Boolean(window.grantTestMic));
  await dialog.getByRole('button', { name: 'Close Kitchen voice' }).click();
  await page.evaluate(() => window.grantTestMic());
  await page.waitForFunction(() => window.lateTrack.readyState === 'ended');
  assert.equal(await dialog.isVisible(), false);
});

test('closing or failing during wake handoff releases the original microphone', async t => {
  const page = await openKitchen(t, { viewport: { width: 1280, height: 720 } });
  const wake = readFileSync('tests/fixtures/voice-wake/hey-kitchen-quick.wav').toString('base64');
  await page.evaluate(async base64 => {
    const context = new AudioContext();
    const wakeWord = await context.decodeAudioData(Uint8Array.from(atob(base64), c => c.charCodeAt(0)).buffer);
    window.testMics = [];
    navigator.mediaDevices.getUserMedia = async () => {
      await context.resume();
      const input = context.createMediaStreamDestination();
      window.testMics.push(input);
      return input.stream;
    };
    window.wakeKitchen = () => {
      const source = context.createBufferSource();
      source.buffer = wakeWord;
      source.connect(window.testMics.at(-1));
      source.start();
    };
  }, wake);
  const launcher = page.locator('.hearth-dock').getByRole('button', { name: /Kitchen voice|Hey Kitchen on/ });
  const dialog = page.getByRole('dialog');
  let allowAnswer;
  const holdFirstAnswer = new Promise(resolve => { allowAnswer = resolve; });
  let attempts = 0;
  await page.route('**/api/voice/session', async route => {
    if (++attempts === 1) await holdFirstAnswer;
    await route.fulfill({ status: 503, body: '{}' });
  });
  await launcher.click();
  await dialog.getByRole('switch', { name: 'Hands-free wake' }).click();
  await dialog.getByText('Listening for “Hey Kitchen”').waitFor();
  async function beginHandoff() {
    const pending = page.waitForRequest('**/api/voice/session');
    await page.evaluate(() => window.wakeKitchen());
    await pending;
  }
  await beginHandoff();
  await dialog.getByRole('button', { name: 'Close Kitchen voice' }).click();
  allowAnswer();
  await launcher.filter({ hasText: /Hey Kitchen on/ }).waitFor();
  const trackStates = () => page.evaluate(() => window.testMics.map(mic => mic.stream.getAudioTracks()[0].readyState));
  assert.deepEqual(await trackStates(), ['ended', 'live']);
  assert.equal(await dialog.isVisible(), false);

  await beginHandoff();
  await dialog.getByText(/Kitchen voice is unavailable/).waitFor();
  assert.deepEqual(await trackStates(), ['ended', 'ended']);
  assert.equal(attempts, 2);
});
