export const REPLY_VOICES = ['marin', 'cedar', 'alloy', 'ash', 'ballad',
  'coral', 'echo', 'sage', 'shimmer', 'verse'] as const;
export type ReplyVoice = typeof REPLY_VOICES[number];

export const MIN_REPLY_SPEED = 0.25;
export const MAX_REPLY_SPEED = 1.5;
export const DEFAULT_REPLY_SPEED = 1;

export type TurnTiming = 'standard' | 'quick' | 'semantic';
export type ReplyOptions = { voice?: ReplyVoice; speed?: number; turnTiming?: TurnTiming };

export const VOICE_HEADER = 'x-kitchen-reply-voice';
export const SPEED_HEADER = 'x-kitchen-reply-speed';
export const TURN_TIMING_HEADER = 'x-kitchen-turn-timing';

export function isTurnTiming(value: unknown): value is TurnTiming {
  return value === 'standard' || value === 'quick' || value === 'semantic';
}

export function turnDetection(timing: TurnTiming = 'standard') {
  if (timing === 'semantic') {
    return { type: 'semantic_vad', eagerness: 'auto', interrupt_response: true } as const;
  }
  return { type: 'server_vad', silence_duration_ms: timing === 'quick' ? 500 : 700, interrupt_response: true } as const;
}

export function isReplyVoice(value: unknown): value is ReplyVoice {
  return typeof value === 'string' && REPLY_VOICES.some(voice => voice === value);
}

export function isReplySpeed(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= MIN_REPLY_SPEED && value <= MAX_REPLY_SPEED;
}
