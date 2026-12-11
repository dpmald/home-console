export const REPLY_VOICES = ['marin', 'cedar', 'alloy', 'ash', 'ballad',
  'coral', 'echo', 'sage', 'shimmer', 'verse'] as const;
export type ReplyVoice = typeof REPLY_VOICES[number];

export const MIN_REPLY_SPEED = 0.25;
export const MAX_REPLY_SPEED = 1.5;
export const DEFAULT_REPLY_SPEED = 1;

export type ReplyOptions = { voice?: ReplyVoice; speed?: number };

export const VOICE_HEADER = 'x-kitchen-reply-voice';
export const SPEED_HEADER = 'x-kitchen-reply-speed';

export function isReplyVoice(value: unknown): value is ReplyVoice {
  return typeof value === 'string' && REPLY_VOICES.some(voice => voice === value);
}

export function isReplySpeed(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= MIN_REPLY_SPEED && value <= MAX_REPLY_SPEED;
}
