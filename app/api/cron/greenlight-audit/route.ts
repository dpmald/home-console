import { NextResponse, type NextRequest } from 'next/server';
import { cronGate } from '@/lib/cron';
import { greenlightSummary } from '@/lib/domain';
import { postReminder } from '@/lib/slack/reminders';
import { CHANNELS, mention } from '@/lib/slack/api';
import { greenlightBlocks } from '@/lib/slack/blocks';
import { addDays, todayISO } from '@/lib/time';

export const dynamic = 'force-dynamic';

/** Weekly, the evening before Greenlight pays out: reconcile Wesley's chores. */
export async function GET(req: NextRequest) {
  const gate = cronGate(req, {
    hour: Number(process.env.GREENLIGHT_AUDIT_HOUR ?? 18),
    weekday: process.env.GREENLIGHT_AUDIT_WEEKDAY ?? 'Fri',
  });
  if (!gate.ok) return NextResponse.json(gate.body, { status: gate.status });

  const end = todayISO();
  const start = addDays(end, -6);
  const summary = await greenlightSummary(start, end);
  const msg = await postReminder('greenlight-audit', end, {
    channel: CHANNELS.chores(),
    text: `${mention('daniela')} ${mention('warren')} Wesley's chore audit before Greenlight payout`,
    blocks: greenlightBlocks(summary),
  });
  return NextResponse.json(msg
    ? { ok: true, done: summary.done, total: summary.total }
    : { skipped: 'audit already reserved' });
}
