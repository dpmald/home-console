// Pure helpers for the 2 PM / 4 PM "pickups still unclaimed" Slack nudge.
// No DB or Slack calls here, so this is safe to import from blocks.ts.
import { KIDS, NAMES, PARENTS, isClaimableLogistics } from './family';
import { todayISO } from './time';
import type { LogisticsEvent, Parent } from './types';

export const PICKUP_NUDGE = {
  job: 'pickup-nudge',
  followUpJob: 'pickup-nudge-4pm',
  cursorJob: 'pickup-nudge-cursor',
  /** Local times, minutes since midnight. */
  start: () => Number(process.env.PICKUP_NUDGE_HOUR ?? 14) * 60,
  followUp: () => Number(process.env.PICKUP_FOLLOWUP_HOUR ?? 16) * 60,
  /** Stop posting/reading replies after this. */
  stop: () => Number(process.env.PICKUP_NUDGE_STOP_HOUR ?? 19) * 60,
};

/** Family-calendar pickups that start on `date` (eventsForDate also returns tomorrow). */
export function todaysPickups(events: LogisticsEvent[], date: string): LogisticsEvent[] {
  return events.filter((e) => isClaimableLogistics(e) && todayISO(new Date(e.start_time)) === date);
}

/** Unassigned pickups that haven't finished yet. */
export function outstandingPickups(pickups: LogisticsEvent[], now = new Date()): LogisticsEvent[] {
  return pickups.filter((e) => e.assigned_parent === 'unassigned' && Date.parse(e.end_time) > now.getTime());
}

export interface ReplyClaim {
  parent: Parent;
  eventIds: string[];
}

// Accept complete commitments only. A fragment like "I have" inside a
// question, refusal or scheduling discussion must never claim a pickup.
const SELF_CLAIM = /^(?:i(?:'?ve| have)? got|i have|i(?:'?ll| will| can) (?:get|grab|do|take|pick up)|i(?:'?m| am) (?:getting|grabbing|doing|taking|picking up)|got) (.+)$/i;
const PARENT_CLAIM = /^(\w+|<@\w+>)(?: has|'s got| is (?:getting|grabbing|doing|taking|picking up)) (.+)$/i;
const SHORT_CLAIM = /^(?:me|mine|i can|i will|i(?:'?m| am) on it|on it|will do)$/i;

/**
 * Turn a free-text thread reply into a claim.
 * "I've got it" requires a single-pickup day. "I'll grab both" requires two.
 * When the child or parent is ambiguous, leave the buttons available.
 */
export function parseClaimReply(
  text: string,
  author: Parent,
  pickups: LogisticsEvent[],
  slackIds: Partial<Record<Parent, string>> = {},
): ReplyClaim | null {
  if (!pickups.length) return null;
  const t = text.trim().replace(/[’‘]/g, "'").replace(/ +/g, ' ').replace(/[.!]+$/, '');
  let parent: Parent = author;
  let target = SHORT_CLAIM.test(t) ? 'it' : SELF_CLAIM.exec(t)?.[1];
  if (!target) {
    const named = PARENT_CLAIM.exec(t);
    if (!named) return null;
    const matches = PARENTS.filter((p) =>
      NAMES[p].toLowerCase() === named[1].toLowerCase() || (slackIds[p] && named[1] === `<@${slackIds[p]}>`));
    if (matches.length !== 1) return null;
    parent = matches[0];
    target = named[2];
  }

  let targets = pickups;
  if (/^(?:it|this|him|her|(?:the )?pickup)$/i.test(target)) {
    if (targets.length !== 1) return null;
  } else if (/^both(?: kids| pickups| of them)?$/i.test(target)) {
    if (targets.length !== 2) return null;
  } else if (!/^all(?: pickups| of them)?$/i.test(target)) {
    const child = KIDS.find((kid) => kid.toLowerCase() === target.toLowerCase());
    if (!child) return null;
    targets = [];
    for (const e of pickups) {
      const names = KIDS.filter((kid) => new RegExp(`\\b${kid}\\b`, 'i').test(`${e.title} ${e.description ?? ''}`));
      if (!names.includes(child)) continue;
      if (names.length > 1 || targets.length) return null;
      targets.push(e);
    }
    if (!targets.length) return null;
  }
  return { parent, eventIds: targets.map((e) => e.id) };
}
