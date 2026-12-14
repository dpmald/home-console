/** Diagnostics for one conversation. All times are measured on this device. */
export interface VoiceDiagnostics {
  wakeToReadyMs?: number;
  silenceWindowMs?: number;
  replyStreamMs?: number;
  localAudioMs?: number;
  replyBufferTargetMs?: number | null;
  playbackPath?: 'direct' | 'player';
  outputUnderruns?: number;
  audioSuspensions?: number;
  interruptions: number;
  packetsLost?: number;
  packetsDiscarded?: number;
  concealedSamples?: number;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function readUnderruns(context: BaseAudioContext | undefined) {
  try {
    // Optional on Android WebViews. Never report an unsupported counter as zero.
    const stats = (context as { playbackStats?: { underrunEvents: number } } | undefined)?.playbackStats;
    if (stats && Number.isFinite(stats.underrunEvents)) return stats.underrunEvents;
  } catch { /* Playback diagnostics may be restricted. */ }
}

export function observeConversation(
  publish: (snapshot: VoiceDiagnostics) => void,
  wakeDetectedAt?: number,
  now = () => performance.now(),
) {
  const snapshot: VoiceDiagnostics = { interruptions: 0 };
  let closed = false;
  let silenceWindowMs: number | undefined;
  let turnEndedAt: number | undefined;
  let firstLocalAudioMs: number | undefined;
  let localTimingUnavailable = false;
  let streaming = false;
  let analyser: AnalyserNode | undefined;
  let localPoll: ReturnType<typeof setInterval> | undefined;
  let statsPoll: ReturnType<typeof setInterval> | undefined;
  let readStats: (() => Promise<void>) | undefined;
  const levels = new Float32Array(512);
  const emit = () => { if (!closed) publish({ ...snapshot }); };
  emit();

  function stopLocalPoll() {
    clearInterval(localPoll);
    localPoll = undefined;
  }

  function observeLocalAudio() {
    if (localTimingUnavailable || !analyser || turnEndedAt === undefined) return;
    const startedAt = now();
    let heardQuiet = false;
    const sample = () => {
      if (now() - startedAt > 10000) { stopLocalPoll(); return; }
      if (!analyser || analyser.context.state !== 'running') return;
      analyser.getFloatTimeDomainData(levels);
      const active = levels.some(value => Math.abs(value) >= 0.001);
      levels.fill(0);
      if (!active) {
        heardQuiet = true;
        return;
      }
      if (!heardQuiet) {
        // Already playing at the first observation: its onset may be a previous reply.
        // A later syllable would give a misleading first-audio time.
        localTimingUnavailable = true;
        stopLocalPoll();
        return;
      }
      if (turnEndedAt !== undefined) {
        firstLocalAudioMs = Math.round(now() - turnEndedAt);
        stopLocalPoll();
        // Media and control events arrive on different channels. Confirm this
        // sample belongs to a reply once the provider announces the stream.
        if (snapshot.replyStreamMs !== undefined) {
          snapshot.localAudioMs = firstLocalAudioMs;
          emit();
        }
      }
    };
    stopLocalPoll();
    localPoll = setInterval(sample, 30);
    sample();
  }

  return {
    ready() {
      if (wakeDetectedAt !== undefined) {
        snapshot.wakeToReadyMs = Math.round(now() - wakeDetectedAt);
        emit();
      }
    },
    suspended() {
      snapshot.audioSuspensions = (snapshot.audioSuspensions ?? 0) + 1;
      emit();
    },
    track(receiver: RTCRtpReceiver, output: AudioNode | undefined, bufferTargetMs: number | null) {
      snapshot.replyBufferTargetMs = bufferTargetMs;
      snapshot.playbackPath = output ? 'direct' : 'player';
      snapshot.audioSuspensions = output ? 0 : undefined;
      // VoiceOrb reuses its AudioContext across calls. Subtract the pre-call total.
      const baseline = readUnderruns(output?.context);
      snapshot.outputUnderruns = baseline === undefined ? undefined : 0;
      emit();
      if (output) {
        try {
          analyser = output.context.createAnalyser();
          analyser.fftSize = levels.length;
          output.connect(analyser);
        } catch { /* Some WebViews only support media element playback. */ }
      }
      let busy = false;
      readStats = async () => {
        if (busy || closed) return;
        if (baseline !== undefined) {
          const total = readUnderruns(output?.context);
          const count = total === undefined || total < baseline ? undefined : total - baseline;
          if (count !== snapshot.outputUnderruns) {
            snapshot.outputUnderruns = count;
            emit();
          }
        }
        if (typeof receiver.getStats !== 'function') return;
        busy = true;
        try {
          const report = await receiver.getStats();
          if (closed) return;
          report.forEach(stat => {
            if (stat.type !== 'inbound-rtp' || (stat.kind ?? stat.mediaType) !== 'audio') return;
            let changed = false;
            for (const key of ['packetsLost', 'packetsDiscarded', 'concealedSamples'] as const) {
              if (Number.isFinite(stat[key]) && snapshot[key] !== stat[key]) {
                snapshot[key] = stat[key];
                changed = true;
              }
            }
            if (changed) emit();
          });
        } catch { /* Stats are optional on older devices and while a receiver closes. */ }
        finally { busy = false; }
      };
      clearInterval(statsPoll);
      statsPoll = setInterval(readStats, 2500);
      void readStats();
    },
    event(msg: Record<string, unknown>) {
      switch (msg.type) {
        case 'session.created':
        case 'session.updated': {
          const audio = object(msg.session) && msg.session.audio;
          const input = object(audio) && audio.input;
          const vad = object(input) && input.turn_detection;
          silenceWindowMs = object(vad) && vad.type === 'server_vad' && typeof vad.silence_duration_ms === 'number'
            ? vad.silence_duration_ms : undefined;
          break;
        }
        case 'input_audio_buffer.speech_started':
          turnEndedAt = undefined;
          stopLocalPoll();
          break;
        case 'input_audio_buffer.speech_stopped':
          // This event includes the silence needed to detect the end of a turn.
          // Semantic VAD has no fixed window, so report elapsed time since the event.
          turnEndedAt = now() - (silenceWindowMs ?? 0);
          firstLocalAudioMs = undefined;
          localTimingUnavailable = streaming;
          snapshot.silenceWindowMs = silenceWindowMs;
          snapshot.replyStreamMs = undefined;
          snapshot.localAudioMs = undefined;
          stopLocalPoll();
          observeLocalAudio();
          emit();
          break;
        case 'output_audio_buffer.started':
          streaming = true;
          if (turnEndedAt !== undefined && snapshot.replyStreamMs === undefined) {
            snapshot.replyStreamMs = Math.round(now() - turnEndedAt);
            snapshot.localAudioMs = firstLocalAudioMs;
            if (firstLocalAudioMs === undefined && localPoll === undefined) observeLocalAudio();
            emit();
          }
          break;
        case 'output_audio_buffer.cleared':
          // The client never sends an explicit clear. Realtime cleared a reply for detected speech.
          snapshot.interruptions++;
          streaming = false;
          stopLocalPoll();
          void readStats?.();
          emit();
          break;
        case 'output_audio_buffer.stopped':
          streaming = false;
          void readStats?.();
          break;
      }
    },
    close() {
      closed = true;
      stopLocalPoll();
      clearInterval(statsPoll);
      analyser?.disconnect();
      analyser = undefined;
    },
  };
}
