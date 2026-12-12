import { NextResponse, type NextRequest } from 'next/server';
import { cronGate } from '@/lib/cron';
import { getKitchenState } from '@/lib/domain';
import { postReminder } from '@/lib/slack/reminders';
import { CHANNELS } from '@/lib/slack/api';
import { standupBlocks } from '@/lib/slack/blocks';
import { fmtDay, todayISO } from '@/lib/time';

export const dynamic = 'force-dynamic';

/** 9:00 AM — logistics + conflicts + "who's cooking tonight?" */
export async function GET(req: NextRequest) {
  const gate = cronGate(req, { hour: Number(process.env.STANDUP_HOUR ?? 9) });
  if (!gate.ok) return NextResponse.json(gate.body, { status: gate.status });

  const date = todayISO();
  const state = await getKitchenState(date);
  const msg = await postReminder('daily-standup', date, {
    channel: CHANNELS.logistics(), text: `Daily standup — ${fmtDay(date)}`, blocks: standupBlocks(state),
  });
  return NextResponse.json(msg ? { ok: true, ts: msg.ts } : { skipped: 'standup already reserved' });
}
