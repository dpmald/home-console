import { NextResponse, type NextRequest } from 'next/server';
import { cronGate } from '@/lib/cron';
import { getKitchenState } from '@/lib/domain';
import { needsDinnerOwner } from '@/lib/family';
import { claimRun } from '@/lib/runs';
import { postReminder } from '@/lib/slack/reminders';
import { CHANNELS } from '@/lib/slack/api';
import { nudgeBlocks } from '@/lib/slack/blocks';
import { todayISO } from '@/lib/time';

export const dynamic = 'force-dynamic';

/** 2:00 PM — if nobody has claimed dinner, ping both parents. */
export async function GET(req: NextRequest) {
  const gate = cronGate(req, { hour: Number(process.env.DINNER_NUDGE_HOUR ?? 14) });
  if (!gate.ok) return NextResponse.json(gate.body, { status: gate.status });

  const date = todayISO();
  const state = await getKitchenState(date);
  if (!needsDinnerOwner(state.dinner)) {
    await claimRun('dinner-nudge-covered', date);
    return NextResponse.json({ skipped: 'dinner already covered' });
  }
  const msg = await postReminder('dinner-nudge', date, {
    channel: CHANNELS.food(), text: "Dinner still needs a cook", blocks: nudgeBlocks(state),
  });
  return NextResponse.json(msg ? { ok: true, ts: msg.ts } : { skipped: 'dinner nudge already reserved' });
}
