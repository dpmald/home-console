import { wakeCaptureStart, wakeDetectorOptions, wakePhrase } from './wake-phrase';

// Up to 1.6s of pending 100-ms batches plus the retained wake suffix fit
// within the worklet's three-second standby history.
const MAX_PENDING_BATCHES = 16;

export interface WakeHandoff {
  stream: MediaStream;
  failure: AbortSignal;
  drained: Promise<void>;
  detectedAt: number;
  startSending: () => void;
  close: () => void;
}

/**
 * Keep all hardware voice-processing effects disabled during standby so
 * Chromium on Android (`AudioParameters::NO_EFFECTS`) stays in `MODE_NORMAL`
 * (Media volume) instead of locking the device in `MODE_IN_COMMUNICATION`.
 */
export const STANDBY_MIC_CONSTRAINTS: MediaTrackConstraints = {
  channelCount: 1,
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};

async function loadModelAsset(filename: string, signal: AbortSignal) {
  const response = await fetch(`/voice-wake/${filename}`, { signal, cache: 'force-cache' });
  if (!response.ok) throw new Error('The wake-word model could not load. Check the connection and try again.');
  return response;
}

async function loadDetector(signal: AbortSignal) {
  const [{ createKeywordSpotter }, data, metadata] = await Promise.all([
    import('@sherpaw/kws'),
    loadModelAsset('zipformer-4ca3ae0d.data', signal).then((r) => r.arrayBuffer()),
    loadModelAsset('zipformer-e7e22329.json', signal).then((r) => r.json()),
  ]);
  signal.throwIfAborted();
  return createKeywordSpotter({
    model: { data, metadata }, ...wakeDetectorOptions, maxPendingAudio: MAX_PENDING_BATCHES, signal,
  });
}

/** Resolves when local listening is ready. Abort also cancels a pending start. */
export async function startWakeListener(
  onWake: (handoff: WakeHandoff) => void,
  onError: (error: Error) => void,
  signal: AbortSignal,
): Promise<() => void> {
  signal.throwIfAborted();
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined'
    || typeof AudioWorkletNode === 'undefined' || typeof WebAssembly === 'undefined') {
    throw new Error('Hands-free voice needs microphone access and a recent browser on HTTPS.');
  }

  const context = new AudioContext();
  const lifetime = new AbortController();
  const detectorLifetime = new AbortController();
  const failure = new AbortController();
  let stream: MediaStream | undefined;
  let outgoing: MediaStreamAudioDestinationNode | undefined;
  let transferred = false;
  let source: MediaStreamAudioSourceNode | undefined;
  let capture: AudioWorkletNode | undefined;
  let resumeDeadline: ReturnType<typeof setTimeout> | undefined;
  let markDrained: (() => void) | undefined;
  const drained = new Promise<void>(resolve => { markDrained = resolve; });
  const stop = () => {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    detectorLifetime.abort();
    markDrained = undefined;
    signal.removeEventListener('abort', stopStandby);
    clearTimeout(resumeDeadline);
    stream?.getTracks().forEach((track) => track.stop());
    outgoing?.stream.getTracks().forEach(track => track.stop());
    source?.disconnect();
    capture?.port.close();
    capture?.disconnect();
    context.onstatechange = null;
    void context.close().catch(() => {});
  };
  const stopStandby = () => { if (!transferred) stop(); };
  const fail = (message: string) => {
    if (lifetime.signal.aborted) return;
    stop();
    const error = new Error(message);
    if (transferred) failure.abort(error);
    else onError(error);
  };
  signal.addEventListener('abort', stopStandby, { once: true });
  // getUserMedia has no abort option. Release a subsequently granted track even
  // if the user disabled listening while the browser permission sheet was open.
  const openMicrophone = async () => {
    const mic = await navigator.mediaDevices.getUserMedia({ audio: STANDBY_MIC_CONSTRAINTS });
    if (lifetime.signal.aborted) {
      mic.getTracks().forEach((track) => track.stop());
      lifetime.signal.throwIfAborted();
    }
    stream = mic;
    return mic;
  };

  try {
    // Initiate resume on the enable tap. A restored preference can encounter a
    // fresh browser autoplay gate, so give the UI a recoverable error in that case.
    const resume = new Promise<void>((resolve, reject) => {
      resumeDeadline = setTimeout(() => reject(new Error('Tap to enable hands-free audio on this device.')), 12000);
      context.resume().then(resolve, reject);
    });
    const cancelled = new Promise<never>((_, reject) => {
      lifetime.signal.addEventListener('abort', () => reject(lifetime.signal.reason), { once: true });
    });
    const setup = Promise.all([
      openMicrophone(), loadDetector(detectorLifetime.signal), context.audioWorklet.addModule('/voice-wake/capture.js?v=3'), resume,
    ]);
    const [mic, detector] = await Promise.race([setup, cancelled]);
    lifetime.signal.throwIfAborted();
    clearTimeout(resumeDeadline);
    if (context.state !== 'running' || !mic.active) throw new Error('The device microphone is paused. Tap to try again.');

    source = context.createMediaStreamSource(mic);
    capture = new AudioWorkletNode(context, 'kitchen-wake-capture', {
      channelCount: 1, channelCountMode: 'explicit', numberOfOutputs: 1, outputChannelCount: [1],
    });
    // A throttled WebView must not accumulate minutes of delayed kitchen audio.
    let pendingFrames = 0;
    let submittedSamples = 0;
    const listen = async (samples: Float32Array) => {
      if (pendingFrames >= MAX_PENDING_BATCHES) {
        fail('This device fell behind on wake detection. Tap to try again.');
        return;
      }
      pendingFrames++;
      submittedSamples += samples.length;
      const endOfBatch = submittedSamples;
      try {
        const hits = await detector.processAudio(samples, context.sampleRate);
        const hit = hits.find(hit => hit.label === wakePhrase.label);
        if (!hit || transferred || lifetime.signal.aborted) return;
        const from = wakeCaptureStart(endOfBatch, context.sampleRate, hit.timestamps);
        if (from === undefined) {
          fail('Kitchen could not locate the start of your request. Tap Talk and try again.');
          return;
        }
        const node = capture!;
        outgoing = context.createMediaStreamDestination();
        outgoing.channelCount = 1;
        node.connect(outgoing);
        node.disconnect(context.destination);
        node.port.postMessage({ type: 'hold', from });
        const detectedAt = performance.now();
        transferred = true;
        detectorLifetime.abort();
        signal.removeEventListener('abort', stopStandby);
        try {
          onWake({ stream: outgoing.stream, failure: failure.signal, drained, detectedAt,
            startSending: () => node.port.postMessage({ type: 'send' }), close: stop });
        } catch (error) {
          stop();
          throw error;
        }
      } catch {
        if (!detectorLifetime.signal.aborted) fail('Wake-word recognition stopped. Tap to try again.');
      } finally {
        pendingFrames--;
      }
    };
    capture.port.onmessage = (event: MessageEvent<Float32Array | { error?: string; type?: string }>) => {
      if (lifetime.signal.aborted) return;
      if (event.data instanceof Float32Array) {
        if (!transferred) void listen(event.data);
      } else if (event.data?.type === 'drained') {
        markDrained?.();
        markDrained = undefined;
      } else if (typeof event.data?.error === 'string') {
        fail(event.data.error);
      }
    };
    capture.onprocessorerror = () => fail('Audio capture stopped. Tap to try again.');
    mic.getAudioTracks().forEach((track) => {
      track.addEventListener('ended', () => fail('The microphone disconnected. Tap to try again.'), { once: true });
    });
    context.onstatechange = () => {
      if (context.state !== 'running') fail('Hands-free audio paused. Tap to try again.');
    };
    // The worklet writes silence to its output and forwards input only to the local worker.
    source.connect(capture).connect(context.destination);
    return stopStandby;
  } catch (error) {
    stop();
    throw error;
  }
}
