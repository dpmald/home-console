import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { safeEqual } from './auth';
import { isBetaDeployment } from './beta-deployment';
import { isPhoneBlock, PHONE_BLOCK_PREFIX as PREFIX } from './family';
import { db, unwrap } from './supabase/server';
import { addDays, isAllDay, todayISO, zonedTimeToUtc } from './time';
import type { LogisticsEvent } from './types';

const PAIR = 'iphone-work-pair';
const SYNC = 'iphone-work-sync';
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const hour = 3_600_000;

export function workSyncEnabled() {
  return process.env.VERCEL_ENV === 'production' && !isBetaDeployment()
    && process.env.HOME_CONSOLE_GROCERY_DEVELOPMENT !== '1';
}

// Pairing receipts store only a fingerprint. Only the newest pairing can send a snapshot.
export async function pairWorkPhone() {
  const key = 'work_' + randomBytes(32).toString('hex');
  unwrap(await db().from('bot_runs').insert({ job: PAIR, run_key: digest(key) }), 'pair phone');
  return key;
}

async function latestRun(job: string, order: 'created_at' | 'run_key') {
  const rows = unwrap<{ run_key: string }[]>(await db().from('bot_runs').select('run_key')
    .eq('job', job).order(order, { ascending: false }).limit(1), 'work sync receipt');
  return rows[0]?.run_key;
}

export async function authorizedWorkPhone(req: Request) {
  const key = req.headers.get('authorization')?.match(/^Bearer (work_[0-9a-f]{64})$/)?.[1];
  return !!key && safeEqual(digest(key), await latestRun(PAIR, 'created_at') ?? '');
}

const timestamp = z.iso.datetime({ offset: true });
const envelope = z.strictObject({ capturedAt: timestamp, busy: z.string().min(1) });
const interval = z.tuple([timestamp, timestamp]);
type Block = { start_time: string; end_time: string };

// Validate the entire snapshot before touching the previous one. A blank field never clears it.
export function parseWorkSnapshot(value: unknown, now = Date.now()) {
  const parsed = envelope.safeParse(value);
  if (!parsed.success) return null;
  const { capturedAt, busy } = parsed.data;
  const captured = Date.parse(capturedAt);
  if (!Number.isFinite(captured) || captured < now - 15 * 60_000 || captured > now + 60_000) return null;
  const today = todayISO(new Date(captured));
  const horizon = zonedTimeToUtc(addDays(today, 7)).getTime();
  const lines = busy === 'EMPTY' ? [] : busy.trim().split(/\r?\n/);
  if (lines.length > 400) return null;
  const blocks: Block[] = [];
  for (const line of lines) {
    const pair = interval.safeParse(line.split('|').map(part => part.trim()));
    if (!pair.success) return null;
    const [start, end] = pair.data.map(s => Date.parse(s));
    if (!(end > start) || start < captured - 48 * hour || start > captured + 8 * 24 * hour) return null;
    const start_time = new Date(start).toISOString();
    const end_time = new Date(end).toISOString();
    if (end <= captured || start >= horizon || isAllDay(start_time, end_time)) continue;
    blocks.push({ start_time, end_time });
  }
  blocks.sort((a, b) => a.start_time.localeCompare(b.start_time));
  const merged: Block[] = [];
  for (const block of blocks) {
    const last = merged.at(-1);
    if (last && last.end_time >= block.start_time && !isAllDay(last.start_time, block.end_time)) {
      if (block.end_time > last.end_time) last.end_time = block.end_time;
    } else merged.push(block);
  }
  const version = captured + '-' + digest(JSON.stringify(merged)).slice(0, 16);
  return { captured, version, blocks: merged };
}

export async function saveWorkSnapshot(snapshot: NonNullable<ReturnType<typeof parseWorkSnapshot>>) {
  const { captured, version, blocks } = snapshot;
  const previous = await latestRun(SYNC, 'run_key');
  if (previous === version) return true;
  if (previous && Number(previous.split('-')[0]) >= captured) return false;

  // Stage a complete generation in one statement. Publish its receipt last, including
  // for zero blocks. Readers only use the greatest published version, even across retries.
  if (blocks.length) {
    const rows = blocks.map((block, index) => ({
      ...block, external_event_id: PREFIX + version + ':' + index,
      source_calendar: 'warren_outlook', title: 'Warren — Busy',
      assigned_parent: 'warren', logistics_type: 'general',
    }));
    unwrap(await db().from('family_logistics').upsert(rows, {
      onConflict: 'external_event_id', ignoreDuplicates: true,
    }), 'stage work times');
  }
  unwrap(await db().from('bot_runs').upsert({ job: SYNC, run_key: version }, {
    onConflict: 'job,run_key', ignoreDuplicates: true,
  }), 'publish work times');

  // An interrupted cleanup cannot republish an old event. Retry it on the next sync.
  const cleanup = await Promise.all([
    db().from('family_logistics').delete().eq('source_calendar', 'warren_outlook')
      .like('external_event_id', PREFIX + '%').lt('external_event_id', PREFIX + version),
    db().from('bot_runs').delete().eq('job', SYNC).lt('run_key', version),
  ]);
  if (cleanup.some(result => result.error)) console.warn('Work calendar cleanup needs another sync');
  return true;
}

export async function workSchedule() {
  if (!workSyncEnabled()) return { status: undefined, include: (e: LogisticsEvent) => !isPhoneBlock(e) };
  const version = await latestRun(SYNC, 'run_key');
  const captured = version ? Number(version.split('-')[0]) : null;
  const stale = captured !== null && Date.now() - captured > 16 * hour;
  return {
    status: { syncedAt: captured ? new Date(captured).toISOString() : null, stale },
    include: (e: LogisticsEvent) => !isPhoneBlock(e)
      || (!!version && !stale && e.external_event_id.startsWith(PREFIX + version + ':')),
  };
}
