import { dayBoundsUTC } from './time';
import type { Assignee, DinnerRow, KitchenState, LogisticsEvent, LogisticsType, Parent, SourceCalendar } from './types';

export const PHONE_BLOCK_PREFIX = 'iphone-work:';
export function isPhoneBlock(event: LogisticsEvent) {
  return event.source_calendar === 'warren_outlook' && event.external_event_id.startsWith(PHONE_BLOCK_PREFIX);
}

export const NAMES: Record<Parent, string> = { daniela: 'Daniela', warren: 'Warren' };
export const KID = 'Wesley';
export const KIDS = ['Wesley', 'Lachlan'] as const;
export const PARENTS: Parent[] = ['daniela', 'warren'];

// The wall shows two days. Briefings should only include events overlapping
// this family day and warnings that belong to those events.
export function todaysLogistics(state: KitchenState) {
  const [start, end] = dayBoundsUTC(state.date);
  const events = state.events.filter(e =>
    Date.parse(e.start_time) < end.getTime() && Date.parse(e.end_time) > start.getTime());
  const ids = new Set(events.map(e => e.id));
  const conflicts = state.conflicts.filter(c => c.eventId === null || ids.has(c.eventId));
  return { events, conflicts };
}

export const isParent = (x: unknown): x is Parent => x === 'daniela' || x === 'warren';

// Choosing a recipe and agreeing to cook it are separate decisions.
export function needsDinnerOwner(dinner: Pick<DinnerRow, 'status' | 'chef'>): boolean {
  return dinner.status !== 'cooked' && dinner.chef === 'unclaimed';
}

export function ownerOfCalendar(src: SourceCalendar): Parent | null {
  if (src === 'warren_outlook') return 'warren';
  if (src === 'daniela_google') return 'daniela';
  return null;
}

export const SOURCE_LABEL: Record<SourceCalendar, string> = {
  warren_outlook: "Warren's Outlook",
  daniela_google: "Daniela's Google",
  family_google: 'Family Calendar',
  manual: 'Added manually',
};

/**
 * Claims are reserved for items on the Family Calendar (such as Wesley & Lachlan's
 * M–F school dropoffs and pickups), not personal events on Daniela's or Warren's calendars.
 */
export function isClaimableLogistics(ev: {
  source_calendar: SourceCalendar;
  logistics_type: LogisticsType;
}): boolean {
  return ev.source_calendar === 'family_google' && ev.logistics_type === 'pickup';
}

export function isSchoolLogisticsEvent(ev: {
  title: string;
  description?: string | null;
  logistics_type: LogisticsType;
  source_calendar: SourceCalendar;
}): boolean {
  if (ev.logistics_type === 'pickup') return true;
  const hay = `${ev.title} ${ev.description ?? ''}`.toLowerCase();
  return /\b(school|dropoff|drop-off|drop off|pickup|pick-up|pick up|goddard|nycps|wesley|lachlan|recess|dismissal)\b/.test(
    hay,
  );
}

export function formatClaimedDescription(
  existingDesc: string | null | undefined,
  title: string,
  parent: Assignee,
): string {
  const cleaned = (existingDesc ?? '')
    .replace(/\s*(?:Claimed by (?:Daniela|Warren)\.?|Unclaimed\.?)\s*$/i, '')
    .trim();
  const base = cleaned || `School logistics — ${title}.`;
  const normalizedBase = /[.!?]$/.test(base) ? base : `${base}.`;
  const claimLine =
    parent === 'unassigned' ? 'Unclaimed.' : `Claimed by ${NAMES[parent]}.`;
  return `${normalizedBase} ${claimLine}`;
}
