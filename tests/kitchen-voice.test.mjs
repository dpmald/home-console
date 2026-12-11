import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { openKitchen } from './helpers/kiosk-browser.mjs';

test('Hey Kitchen handles follow-ups and a brief disconnect in the same conversation', async t => {
  const page = await openKitchen(t, { viewport: { width: 1920, height: 1080 } });
  await page.clock.install();
  const wakeAudio = readFileSync('tests/fixtures/voice-wake/hey-kitchen.wav').toString('base64');
  // Synthetic device audio, with real browser media tracks, acoustic model and WebRTC transport.
  await page.evaluate(() => {
    const tracks = [];
    const audio = new AudioContext();
    const microphones = [];
    const messages = [];
    let clientPeer;
    const NativePeer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends NativePeer {
      constructor(config) {
        super(config);
        clientPeer = this;
      }
    };
    navigator.mediaDevices.getUserMedia = async () => {
      await audio.resume();
      const dest = audio.createMediaStreamDestination();
      microphones.push(dest);
      tracks.push(...dest.stream.getTracks());
      return dest.stream;
    };
    window.voiceFixture = {
      tracks, messages, peers: [], audio, channel: null,
      createProviderPeer: () => new NativePeer(),
      setConnectionState(state) {
        Object.defineProperty(clientPeer, 'connectionState', { configurable: true, value: state });
        clientPeer.dispatchEvent(new Event('connectionstatechange'));
      },
      async speak(base64) {
        const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
        const source = audio.createBufferSource();
        source.buffer = await audio.decodeAudioData(bytes.buffer);
        source.connect(microphones.at(-1));
        source.start();
      },
    };
  });
  let sessions = 0;
  const replyOptions = [];
  await page.route('**/api/voice/session', async route => {
    sessions++;
    const headers = route.request().headers();
    replyOptions.push({ voice: headers['x-kitchen-reply-voice'], speed: headers['x-kitchen-reply-speed'] });
    const sdp = await page.evaluate(async offer => {
      const f = window.voiceFixture;
      const peer = f.createProviderPeer();
      f.peers.push(peer);
      const output = f.audio.createMediaStreamDestination();
      const oscillator = f.audio.createOscillator();
      oscillator.connect(output);
      oscillator.start();
      oscillator.stop(f.audio.currentTime + 30);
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

  await launcher.click();
  assert.equal(await wake.getAttribute('aria-checked'), 'false');
  assert.equal(await volume.inputValue(), '25');
  assert.equal(await speed.inputValue(), '1');
  assert.equal(await preset.inputValue(), '');
  assert.equal(await page.evaluate(() => window.voiceFixture.tracks.length), 0);
  await wake.click();
  await dialog.getByText('Listening for “Hey Kitchen”').waitFor();
  await dialog.getByRole('button', { name: 'Close Kitchen voice' }).click();
  assert.equal(sessions, 0);
  await page.evaluate(audio => window.voiceFixture.speak(audio), wakeAudio);
  await dialog.getByRole('heading', { name: 'Listening' }).waitFor();
  assert.equal(sessions, 1);
  assert.deepEqual(replyOptions[0], { voice: undefined, speed: undefined });
  await preset.selectOption('cedar');
  for (let step = 0; step < 3; step++) await speed.press('ArrowLeft');
  assert.equal(await speed.inputValue(), '0.85');
  assert.deepEqual(await page.evaluate(() => window.voiceFixture.tracks.map(t => t.readyState)), ['ended', 'live']);

  await page.waitForFunction(() => [...document.querySelectorAll('audio')].some(audio => audio.srcObject));
  await page.evaluate(() => {
    const reply = [...document.querySelectorAll('audio')].find(element => element.srcObject);
    const context = window.voiceFixture.audio;
    const analyser = context.createAnalyser();
    const silent = context.createGain();
    silent.gain.value = 0;
    context.createMediaStreamSource(reply.srcObject).connect(analyser).connect(silent).connect(context.destination);
    const samples = new Float32Array(analyser.fftSize);
    window.measureReply = () => {
      analyser.getFloatTimeDomainData(samples);
      return Math.sqrt(samples.reduce((sum, value) => sum + value ** 2, 0) / samples.length);
    };
  });
  await page.waitForFunction(() => window.measureReply() > 0.035 && window.measureReply() < 0.25, undefined, { timeout: 8000 });
  await volume.press('Home');
  assert.equal(await volume.getAttribute('aria-valuetext'), 'Muted');
  await page.waitForFunction(() => window.measureReply() < 0.005, undefined, { timeout: 8000 });
  await volume.press('ArrowRight');
  await volume.press('ArrowRight');
  assert.equal(await volume.inputValue(), '10');
  await page.waitForFunction(() => window.measureReply() > 0.02, undefined, { timeout: 8000 });

  await page.evaluate(() => window.voiceFixture.setConnectionState('disconnected'));
  await dialog.getByRole('button', { name: 'End conversation' }).waitFor();
  assert.equal(await page.evaluate(() => window.voiceFixture.tracks[1].readyState), 'live');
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
  await provider({ type: 'output_audio_buffer.started' });
  await dialog.getByRole('heading', { name: 'Speaking' }).waitFor();
  await provider({ type: 'input_audio_buffer.speech_started' });
  await dialog.getByRole('heading', { name: 'Listening' }).waitFor();
  assert.equal(sessions, 1);

  await tool('grocery1', 'add_grocery_items', { items: [{ name: 'synthetic test item' }] });
  assert.equal((await result('grocery1')).ok, false); // Isolated route rejects the write.
  await tool('end1', 'end_session', {});
  await dialog.waitFor({ state: 'hidden' });
  await dock.getByRole('button', { name: 'Hey Kitchen on' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.voiceFixture.tracks.map(t => t.readyState)), ['ended', 'ended', 'live']);

  await launcher.click();
  await wake.click();
  await page.waitForFunction(() => window.voiceFixture.tracks.every(t => t.readyState === 'ended'));
  assert.equal(await wake.getAttribute('aria-checked'), 'false');
  // Typed entry starts a new conversation without opening a microphone.
  await dialog.getByRole('textbox').fill('Show my timers');
  await dialog.getByRole('button', { name: 'Send' }).click();
  await page.waitForFunction(() => window.voiceFixture.messages.some(m => m.item?.content?.[0]?.text === 'Show my timers'));
  assert.equal(sessions, 2);
  assert.deepEqual(replyOptions[1], { voice: 'cedar', speed: '0.85' });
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
