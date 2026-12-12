import { NextResponse, type NextRequest } from 'next/server';
import { hasBearer } from '@/lib/auth';
import { assignLogistics, getKitchenState } from '@/lib/domain';
import { NAMES } from '@/lib/family';
import { PICKUP_NUDGE, outstandingPickups, parseClaimReply, todaysPickups } from '@/lib/pickups';
import { claimRun, getRuns, saveRunMessage } from '@/lib/runs';
import {
  CHANNELS, SLACK_IDS, getThreadReplies, mention, parentFromSlackUser, postThreadReply, updateMessage,
} from '@/lib/slack/api';
import { esc, pickupNudgeBlocks } from '@/lib/slack/blocks';
import { postReminder } from '@/lib/slack/reminders';
import { refreshDinnerMessages } from '@/lib/slack/sync';
import { fmtTime, localMinutes, todayISO } from '@/lib/time';

export const dynamic = 'force-dynamic';

/**
 * Vercel covers the first ping and follow-up. Optional n8n polling
 * picks up replies between scheduled runs. Each call:
 *   1. ≥ 2 PM, no nudge yet, and a pickup is unclaimed → post the nudge (once/day).
 *   2. Nudge exists → read new thread replies and apply claims ("I've got it").
 *   3. ≥ 4 PM and still unclaimed → one follow-up ping (once/day, also shown in channel).
 * Outside 2 PM–7 PM it returns immediately.
 *
 * Testing: `?force=1` ignores the time window; `?followup=1` forces step 3.
 */
export async function GET(req: NextRequest) {
  if (!hasBearer(req, process.env.CRON_SECRET)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const qp = req.nextUrl.searchParams;
  const force = qp.get('force') === '1';
  const forceFollowUp = qp.get('followup') === '1';

  const now = new Date();
  const mins = localMinutes(now);
  if (!force && !forceFollowUp && (mins < PICKUP_NUDGE.start() || mins >= PICKUP_NUDGE.stop())) {
    return NextResponse.json({ skipped: 'outside pickup nudge window', localMinutes: mins });
  }

  const date = todayISO(now);
  const state = await getKitchenState(date);
  const open = () => outstandingPickups(todaysPickups(state.events, date), now);
  const runs = await getRuns([PICKUP_NUDGE.job, PICKUP_NUDGE.followUpJob, PICKUP_NUDGE.cursorJob], date);
  const main = runs.find((r) => r.job === PICKUP_NUDGE.job);

  // ── 1. First ping ────────────────────────────────────────────────
  const followUpDue = forceFollowUp || mins >= PICKUP_NUDGE.followUp();
  if (!main) {
    if (!open().length) {
      await claimRun(followUpDue ? 'pickup-nudge-4pm-covered' : 'pickup-nudge-covered', date);
      return NextResponse.json({ skipped: 'no remaining unclaimed pickups' });
    }
    const msg = await postReminder(PICKUP_NUDGE.job, date, {
      channel: CHANNELS.calendar(), text: 'Pickups still need an owner', blocks: pickupNudgeBlocks(state, now),
    });
    return NextResponse.json(msg
      ? { ok: true, posted: msg.ts, unclaimed: open().length }
      : { skipped: 'pickup nudge already reserved' });
  }
  if (!main.slack_channel || !main.slack_ts) {
    return NextResponse.json({ skipped: 'pickup delivery pending or unconfirmed' });
  }
  const channel = main.slack_channel;
  const thread = main.slack_ts;

  // ── 2. Read thread replies since last check ──────────────────────
  const cursor = runs.find((r) => r.job === PICKUP_NUDGE.cursorJob)?.slack_ts ?? thread;
  let repliesAvailable = true;
  const replies = await getThreadReplies(channel, thread, cursor).catch((error) => {
    // Lack of thread history permission must not disable button-based reminders.
    console.warn('Pickup replies unavailable', error);
    repliesAvailable = false;
    return [];
  });
  const applied: string[] = [];
  for (const m of replies) {
    if (m.bot_id || (m.subtype && m.subtype !== 'thread_broadcast')) continue;
    const author = parentFromSlackUser(m.user);
    if (!author) continue;
    // Resolve against the full day so a vague delayed reply cannot drift to another child.
    const claim = parseClaimReply(m.text ?? '', author, todaysPickups(state.events, date), SLACK_IDS());
    if (!claim) continue;

    const events = [];
    for (const e of open().filter((e) => claim.eventIds.includes(e.id))) {
      if (await assignLogistics(e.id, claim.parent, date)) {
        e.assigned_parent = claim.parent;
        events.push(e);
      }
    }
    if (!events.length) continue;
    const what = events.map((e) => `${fmtTime(e.start_time)} ${esc(e.title)}`).join(', ');
    await postThreadReply(channel, thread, `👍 Got it — *${what}* → ${NAMES[claim.parent]}.`)
      .catch(error => console.warn('Pickup acknowledgment unavailable', error));
    applied.push(`${what} → ${claim.parent}`);
  }
  if (replies.length) {
    await claimRun(PICKUP_NUDGE.cursorJob, date); // no-op if it already exists
    await saveRunMessage(PICKUP_NUDGE.cursorJob, date, channel, replies[replies.length - 1].ts);
  }
  if (applied.length) await refreshDinnerMessages(date); // re-render nudge + standup buttons

  // ── 3. 4 PM follow-up ────────────────────────────────────────────
  // When the first ping went out after 4, it already serves as the follow-up.
  const firstWasLate = localMinutes(new Date(main.created_at)) >= PICKUP_NUDGE.followUp();
  const due = followUpDue && !firstWasLate && !runs.some(r => r.job === PICKUP_NUDGE.followUpJob);
  const current = due ? await getKitchenState(date) : state;
  const stillOpen = outstandingPickups(todaysPickups(current.events, date), now);
  let followedUp = false;
  if (due) {
    // Refresh buttons if a pickup moved, disappeared or was claimed outside Slack.
    if (!applied.length) {
      await updateMessage(channel, thread, 'Pickup update', pickupNudgeBlocks(current, now))
        .catch(error => console.warn('Pickup message refresh failed', error));
    }
    if (stillOpen.length) {
      const list = stillOpen.map((e) => `• *${fmtTime(e.start_time)}* ${esc(e.title)}`).join('\n');
      const action = repliesAvailable ? 'Tap a name above to claim now.' : 'Tap a name above to claim. Thread replies are unavailable.';
      followedUp = !!await postReminder(PICKUP_NUDGE.followUpJob, date, {
        channel, thread,
        text: `⏰ ${mention('daniela')} ${mention('warren')} — still unclaimed:\n${list}\n${action}`,
      });
    } else {
      await claimRun('pickup-nudge-4pm-covered', date);
    }
  }

  return NextResponse.json({ ok: true, repliesAvailable, repliesRead: replies.length, applied, unclaimed: stillOpen.length, followedUp });
}
