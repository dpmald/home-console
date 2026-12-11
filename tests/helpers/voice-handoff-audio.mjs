// Runs inside the test browser. The markers identify the beginning, middle and
// end of real synthetic speech after it passes through Opus and the remote peer.
export async function prepareHandoffAudio({ wake, command }) {
  const fixture = window.voiceFixture;
  const context = fixture.audio;
  const rate = context.sampleRate;
  const frequencies = [850, 1700, 2650, 3800, 5300];

  async function decodeSpeech(base64) {
    const bytes = Uint8Array.from(atob(base64), value => value.charCodeAt(0));
    const audio = await context.decodeAudioData(bytes.buffer);
    const data = audio.getChannelData(0);
    const first = data.findIndex(sample => Math.abs(sample) > 0.006);
    const last = data.findLastIndex(sample => Math.abs(sample) > 0.006);
    return data.slice(Math.max(0, first - rate * 0.012), last + rate * 0.012);
  }
  const wakeSamples = await decodeSpeech(wake);
  const commandSamples = await decodeSpeech(command);
  function addMarker(samples, offset, marker) {
    const length = Math.round(0.14 * rate);
    for (let i = 0; i < length; i++) {
      const fade = Math.min(1, i / (rate * 0.01), (length - i) / (rate * 0.01));
      samples[offset + i] += 0.32 * fade * Math.sin(2 * Math.PI * frequencies[marker] * i / rate);
    }
  }
  function play(samples) {
    const buffer = context.createBuffer(1, samples.length, rate);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(fixture.microphones.at(-1));
    const done = new Promise(resolve => { source.onended = resolve; });
    source.start();
    return done;
  }
  fixture.sayFullCommand = () => {
    const wakeAt = Math.round(rate * 0.4);
    const commandAt = wakeAt + wakeSamples.length + Math.round(rate * 0.04);
    const samples = new Float32Array(commandAt + commandSamples.length);
    samples.set(wakeSamples, wakeAt);
    samples.set(commandSamples, commandAt);
    addMarker(samples, 0, 0); // Sentinel in room sound before the wake word.
    addMarker(samples, commandAt, 1);
    addMarker(samples, commandAt + Math.floor(commandSamples.length / 2), 2);
    addMarker(samples, samples.length - Math.ceil(rate * 0.15), 3);
    fixture.commandFinished = play(samples);
  };
  fixture.sayFollowUp = () => {
    const samples = new Float32Array(Math.ceil(rate * 0.25));
    addMarker(samples, 0, 4);
    return play(samples);
  };
  fixture.receivedMarkers = [];
  fixture.observeProviderAudio = track => {
    const stream = new MediaStream([track]);
    const sink = new Audio();
    sink.muted = true;
    sink.srcObject = stream;
    void sink.play();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0;
    source.connect(analyser);
    const bins = new Float32Array(analyser.frequencyBinCount);
    let lastMarker = -1;
    let matches = 0;
    function inspect() {
      if (track.readyState === 'ended') return;
      analyser.getFloatFrequencyData(bins);
      const peak = Math.max(...bins);
      const hz = bins.indexOf(peak) * rate / analyser.fftSize;
      // Consecutive strong, narrow-band frames distinguish an inserted tone
      // from speech harmonics. Allow pitch drift while buffered audio catches up.
      const marker = peak < -33 ? -1 : frequencies.findIndex(f => hz >= f * 0.95 && hz <= f * 1.12);
      matches = marker === lastMarker ? matches + 1 : 1;
      if (marker >= 0 && matches === 2 && fixture.receivedMarkers.at(-1) !== marker) {
        fixture.receivedMarkers.push(marker);
      }
      lastMarker = marker;
      requestAnimationFrame(inspect);
    }
    inspect();
  };
}
