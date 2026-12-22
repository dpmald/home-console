import { CLIENT_TOOL_NAMES } from './tools';
import type { WakeHandoff } from './wake';
import { voiceResultSucceeded } from './request';
import { observeConversation, type VoiceDiagnostics } from './diagnostics';
import { DEFAULT_REPLY_SPEED, VOICE_HEADER, SPEED_HEADER, TURN_TIMING_HEADER, type ReplyOptions } from './reply-options';

export type ConversationStatus = 'connecting' | 'listening' | 'typing' | 'speaking';
export type VoiceClientTool = (name: string, args: Record<string, unknown>) => unknown | Promise<unknown>;

interface Callbacks {
  onStatus: (state: ConversationStatus) => void;
  onCaption: (text: string) => void;
  onDiagnostics: (snapshot: VoiceDiagnostics) => void;
  wakeDetectedAt?: number;
  onClientTool: VoiceClientTool;
  onServerToolDone: (name: string) => void;
  onEnded: (message?: string) => void;
  onReady: () => void;
}

const UNCONFIRMED = 'The console could not confirm this action. Check the screen before trying it again.';
const DISCONNECTED = 'Voice disconnected. Check the screen before retrying a change.';
const DISCONNECT_GRACE_MS = 5000;
const REPLY_BUFFER_TARGET_MS = 120;

export const CONVERSATION_MIC_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

/** Request a playout cushion for late packets and report the browser's accepted target. */
export function configureReplyBuffer(receiver: { jitterBufferTarget?: number | null }): number | null {
  if (!('jitterBufferTarget' in receiver)) return null;
  try {
    receiver.jitterBufferTarget = REPLY_BUFFER_TARGET_MS;
    return receiver.jitterBufferTarget ?? null;
  } catch {
    // Some WebViews expose the property but reject changes. Keep automatic playback.
    return null;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Owns one peer, its media and the requests made during one conversation. */
export function createConversation(
  audio: HTMLAudioElement,
  callbacks: Callbacks,
  audioContext: AudioContext | null,
  initialVolume: number,
) {
  const controller = new AbortController();
  const signal = controller.signal;
  let peer: RTCPeerConnection | undefined;
  let channel: RTCDataChannel | undefined;
  let mic: MediaStream | undefined;
  let wakeInput: WakeHandoff | undefined;
  let wakeDrained = false;
  let wantsWakeMicUpgrade = false;
  let wakeMicUpgrading = false;
  let wakeCaptureFailed: (() => void) | undefined;
  let sender: RTCRtpSender | undefined;
  let micPending = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let disconnectDeadline: ReturnType<typeof setTimeout> | undefined;
  let responseActive = false;
  let replyPending = false;
  let playing = false;
  let hearingSpeech = false;
  let ending = false;
  let replyVolume = initialVolume;
  let replySource: MediaStreamAudioSourceNode | undefined;
  let replyGain: GainNode | undefined;
  const completedCalls = new Set<string>();
  const diagnostics = observeConversation(callbacks.onDiagnostics, callbacks.wakeDetectedAt);

  function setReplyVolume(volume: number) {
    replyVolume = volume;
    if (replyGain && audioContext) {
      if (volume === 0) replyGain.gain.setValueAtTime(0, audioContext.currentTime);
      else replyGain.gain.setTargetAtTime(volume, audioContext.currentTime, 0.025);
    }
    // With direct output the element only keeps the raw WebRTC track flowing in Chromium.
    audio.muted = !!replyGain || volume === 0;
    audio.volume = replyGain ? 0 : volume;
  }

  function recoverPlayback(event?: Event) {
    if (!replyGain || !audioContext || signal.aborted || document.hidden) return;
    if (audioContext.state !== 'running' && audioContext.state !== 'closed') {
      if (event?.type === 'statechange') diagnostics.suspended();
      void audioContext.resume().catch(() => {});
    }
    if (audio.paused && audio.srcObject) void audio.play().catch(() => {});
  }

  function close() {
    if (signal.aborted) return;
    controller.abort();
    diagnostics.close();
    clearTimeout(deadline);
    clearTimeout(disconnectDeadline);
    wakeInput?.close();
    wakeInput = undefined;
    wakeCaptureFailed = undefined;
    mic?.getTracks().forEach(track => track.stop());
    channel?.close();
    peer?.close();
    audio.pause();
    audio.srcObject = null;
    replySource?.disconnect();
    replyGain?.disconnect();
  }

  function end(message?: string) {
    if (signal.aborted) return;
    close();
    callbacks.onEnded(message);
  }

  function idle() {
    clearTimeout(deadline);
    if (!hearingSpeech && !playing) deadline = setTimeout(() => end(), 90_000);
  }

  function send(payload: Record<string, unknown>) {
    if (!signal.aborted && channel?.readyState === 'open') channel.send(JSON.stringify(payload));
  }

  function requestReply() {
    if (responseActive) {
      replyPending = true;
      return;
    }
    responseActive = true;
    replyPending = false;
    send({ type: 'response.create' });
  }

  function sendText(text: string) {
    if (channel?.readyState !== 'open' || signal.aborted) return false;
    send({ type: 'conversation.item.create', item: {
      type: 'message', role: 'user', content: [{ type: 'input_text', text: text.slice(0, 1500) }],
    } });
    requestReply();
    idle();
    return true;
  }

  async function enableMicrophone() {
    if (mic || micPending || signal.aborted || ending) return;
    micPending = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: CONVERSATION_MIC_CONSTRAINTS });
      if (signal.aborted || ending) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      mic = stream;
      try {
        const track = stream.getAudioTracks()[0];
        if (!track || !sender) throw new Error('Microphone unavailable');
        track.onended = () => end('Microphone disconnected. Reconnect it and tap Talk.');
        await sender.replaceTrack(track);
      } catch (error) {
        stream.getTracks().forEach(track => track.stop());
        mic = undefined;
        throw error;
      }
      if (!signal.aborted && channel?.readyState === 'open' && !playing) callbacks.onStatus('listening');
    } finally {
      micPending = false;
    }
  }

  async function upgradeWakeMicrophone() {
    if (!wakeInput || !wakeDrained || wakeMicUpgrading || signal.aborted || ending) return;
    wakeMicUpgrading = true;
    const handoff = wakeInput;
    wakeInput = undefined;
    if (wakeCaptureFailed) {
      handoff.failure.removeEventListener('abort', wakeCaptureFailed);
      wakeCaptureFailed = undefined;
    }
    // Release the raw standby input stream BEFORE opening the echo-cancelled
    // conversation mic so Android's AudioManagerAndroid sees zero open inputs
    // and enables hardware echo cancellation only for the active conversation.
    handoff.close();
    mic = undefined;
    try {
      await enableMicrophone();
      recoverPlayback();
    } catch {
      if (!signal.aborted && !ending) end('Microphone disconnected. Reconnect it and tap Talk.');
    } finally {
      wakeMicUpgrading = false;
    }
  }

  function maybeUpgradeWakeMicrophone() {
    if (!wakeInput || wakeMicUpgrading || signal.aborted || ending) return;
    wantsWakeMicUpgrade = true;
    if (wakeDrained) void upgradeWakeMicrophone();
  }

  async function execute(call: Record<string, unknown>) {
    const name = call.name;
    const id = call.call_id;
    if (typeof name !== 'string' || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id) || completedCalls.has(id)) return false;
    completedCalls.add(id);
    let result: unknown;
    try {
      if (typeof call.arguments !== 'string' || call.arguments.length > 32768) throw new Error();
      const args: unknown = JSON.parse(call.arguments || '{}');
      if (!record(args)) throw new Error();
      if (name === 'end_session') {
        ending = true;
        wakeInput?.close();
        if (playing) {
          mic?.getTracks().forEach(track => track.stop());
          clearTimeout(deadline);
          deadline = setTimeout(() => end(), 4000);
        } else end();
        return false;
      }
      if (CLIENT_TOOL_NAMES.has(name)) {
        result = await callbacks.onClientTool(name, args);
      } else {
        const res = await fetch('/api/voice/tool', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, args, call_id: id }), signal,
        });
        const data: unknown = await res.json();
        result = record(data) ? data.result : null;
        if (!res.ok) throw new Error();
        if (!voiceResultSucceeded(result)) {
          if (!record(result) || result.ok !== false || result.needs_clarification !== true) throw new Error();
          result = { ok: false, needs_clarification: true,
            message: String(result.message || 'Which one did you mean?').slice(0, 250),
            choices: Array.isArray(result.choices) ? result.choices.slice(0, 12).filter(record).map(choice => ({
              ref: String(choice.ref ?? '').slice(0, 100), label: String(choice.label ?? '').slice(0, 200),
            })) : [],
          };
        } else if (!signal.aborted) {
          callbacks.onServerToolDone(name);
        }
      }
      if (!record(result)) throw new Error();
    } catch {
      const error = name === 'post_developer_feedback'
        ? 'Slack did not confirm the backlog post. Check the channel before retrying.' : UNCONFIRMED;
      result = { ok: false, error };
      if (!signal.aborted) callbacks.onCaption(error);
    }
    send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: id, output: JSON.stringify(result) } });
    return true;
  }

  async function onMessage(event: MessageEvent) {
    if (signal.aborted || typeof event.data !== 'string' || event.data.length > 2_000_000) return;
    let msg: unknown;
    try { msg = JSON.parse(event.data); } catch { return; }
    if (!record(msg)) return;
    diagnostics.event(msg);
    if (ending) {
      if (msg.type === 'output_audio_buffer.stopped' || msg.type === 'output_audio_buffer.cleared') end();
      return;
    }
    switch (msg.type) {
      case 'response.created':
        responseActive = true;
        maybeUpgradeWakeMicrophone();
        break;
      case 'output_audio_buffer.started':
        maybeUpgradeWakeMicrophone();
        // A previous resume may have been blocked while the device was busy.
        recoverPlayback();
        playing = true;
        callbacks.onStatus('speaking');
        break;
      case 'input_audio_buffer.speech_started':
        hearingSpeech = true;
        callbacks.onStatus(mic || micPending || wakeMicUpgrading ? 'listening' : 'typing');
        break;
      case 'output_audio_buffer.cleared':
      case 'output_audio_buffer.stopped':
        playing = false;
        callbacks.onStatus(mic || micPending || wakeMicUpgrading ? 'listening' : 'typing');
        break;
      case 'input_audio_buffer.speech_stopped':
        hearingSpeech = false;
        maybeUpgradeWakeMicrophone();
        break;
      case 'response.output_audio_transcript.done':
      case 'response.output_text.done': {
        const caption = msg.transcript ?? msg.text;
        if (typeof caption === 'string') callbacks.onCaption(caption.slice(0, 1800));
        break;
      }
      case 'response.done': {
        const response = msg.response;
        if (!record(response)) return;
        responseActive = false;
        if (response.status === 'failed') {
          end('Voice could not finish the reply. Check any requested change before retrying.');
          return;
        }
        let hasNewOutput = false;
        if (response.status === 'completed' && Array.isArray(response.output)) {
          // Execute in order and request one follow-up after every tool result is in the conversation.
          // A cancelled partial response must never change household data.
          for (const item of response.output) {
            if (signal.aborted || ending) return;
            if (record(item) && item.type === 'function_call') hasNewOutput = await execute(item) || hasNewOutput;
          }
        }
        if (!signal.aborted && !ending && (hasNewOutput || replyPending)) requestReply();
        break;
      }
      case 'error':
        if (record(msg.error) && msg.error.code === 'conversation_already_has_active_response') {
          responseActive = true;
          replyPending = true;
          break;
        }
        end('Voice lost the conversation. Check any requested change before retrying.');
        return;
      default:
        return;
    }
    if (!signal.aborted && !ending) idle();
  }

  async function start(useMic: boolean, firstText?: string, reply: ReplyOptions = {}, handoff?: WakeHandoff) {
    let failure = 'Voice could not connect. Check your connection and try again.';
    wakeInput = handoff;
    try {
      if (handoff) {
        wakeCaptureFailed = () => end(handoff.failure.reason?.message || 'Microphone disconnected. Tap Talk to retry.');
        if (handoff.failure.aborted) { wakeCaptureFailed(); return; }
        handoff.failure.addEventListener('abort', wakeCaptureFailed, { once: true, signal });
        void handoff.drained.then(() => {
          if (signal.aborted || wakeInput !== handoff) return;
          wakeDrained = true;
          if (wantsWakeMicUpgrade) void upgradeWakeMicrophone();
        });
      }
      deadline = setTimeout(() => end('Voice took too long to connect. Tap Talk to retry.'), 30_000);
      peer = new RTCPeerConnection();
      peer.ontrack = event => {
        if (signal.aborted || event.track.kind !== 'audio') return;
        const bufferTargetMs = configureReplyBuffer(event.receiver);
        const stream = new MediaStream([event.track]);
        if (audioContext?.state === 'running') {
          // Keep hardware-independent volume, but avoid a second MediaStream and player
          // that can skip ahead while WebRTC and the gain node keep producing audio.
          try {
            replySource = audioContext.createMediaStreamSource(stream);
            replyGain = audioContext.createGain();
            replyGain.gain.value = replyVolume;
            replySource.connect(replyGain).connect(audioContext.destination);
          } catch {
            replySource?.disconnect();
            replyGain?.disconnect();
            replySource = undefined;
            replyGain = undefined;
          }
          if (replyGain) {
            audioContext.addEventListener('statechange', recoverPlayback, { signal });
            audio.addEventListener('pause', recoverPlayback, { signal });
          }
        }
        setReplyVolume(replyVolume);
        audio.srcObject = stream;
        diagnostics.track(event.receiver, replyGain, bufferTargetMs);
        void audio.play().catch(() => end('Allow audio playback on this console, then tap Talk.'));
      };
      peer.onconnectionstatechange = () => {
        if (signal.aborted) return;
        switch (peer?.connectionState) {
          case 'disconnected':
            // A temporary WebRTC disconnect can recover on the same peer.
            disconnectDeadline ??= setTimeout(() => end(DISCONNECTED), DISCONNECT_GRACE_MS);
            break;
          case 'connected':
            clearTimeout(disconnectDeadline);
            disconnectDeadline = undefined;
            break;
          case 'failed':
            end(DISCONNECTED);
            break;
        }
      };
      sender = peer.addTransceiver('audio', { direction: 'sendrecv' }).sender;
      if (handoff) {
        mic = handoff.stream;
        await sender.replaceTrack(mic.getAudioTracks()[0]);
        if (signal.aborted) return;
      } else if (useMic) {
        failure = 'Allow microphone access in this browser, then tap Talk. You can also type a question.';
        await enableMicrophone();
        if (signal.aborted) return;
      }
      failure = 'Voice could not connect. Check your connection and try again.';
      channel = peer.createDataChannel('oai-events');
      channel.onclose = () => end('The voice connection closed. Tap Talk to reconnect.');
      channel.onerror = () => end('The voice connection was interrupted. Check the screen before retrying.');
      channel.onmessage = event => { void onMessage(event).catch(() => end('Voice could not finish this turn.')); };
      channel.onopen = () => {
        if (signal.aborted) return;
        handoff?.startSending();
        callbacks.onStatus(mic ? 'listening' : 'typing');
        callbacks.onReady();
        diagnostics.ready();
        idle();
        if (firstText) sendText(firstText);
      };
      const offer = await peer.createOffer();
      if (signal.aborted) return;
      await peer.setLocalDescription(offer);
      if (signal.aborted) return;
      const headers = new Headers({ 'Content-Type': 'application/sdp' });
      if (reply.voice) headers.set(VOICE_HEADER, reply.voice);
      if (reply.turnTiming) headers.set(TURN_TIMING_HEADER, reply.turnTiming);
      if (reply.speed !== undefined && reply.speed !== DEFAULT_REPLY_SPEED) headers.set(SPEED_HEADER, String(reply.speed));
      const answer = await fetch('/api/voice/session', { method: 'POST', headers, body: offer.sdp, signal });
      if (!answer.ok) {
        if (answer.status === 401 || answer.status === 403) failure = 'Unlock this console to use Kitchen voice.';
        if (answer.status === 503) failure = 'Kitchen voice is unavailable. Check the console’s Realtime configuration and connection.';
        throw new Error();
      }
      const sdp = await answer.text();
      if (!signal.aborted) await peer.setRemoteDescription({ type: 'answer', sdp });
    } catch {
      end(failure);
    }
  }

  return { start, close, sendText, enableMicrophone, setReplyVolume };
}
