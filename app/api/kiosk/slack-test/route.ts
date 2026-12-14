import type { NextRequest } from 'next/server';
import { isBetaDeployment } from '@/lib/beta-deployment';
import { requireKioskRequest } from '@/lib/kiosk-auth';
import { CHANNELS, slackApi, SlackRejected, SLACK_IDS } from '@/lib/slack/api';
import { notificationTestBlocks } from '@/lib/slack/blocks';

// Best-effort protection against rapid repeats on this instance. Never reserve a real reminder.
let nextTestAt = 0;

export async function POST(req: NextRequest) {
  if (isBetaDeployment() || process.env.HOME_CONSOLE_GROCERY_DEVELOPMENT === '1'
    || process.env.VERCEL_ENV !== 'production') {
    return Response.json({ error: 'unavailable' }, { status: 404 });
  }
  const denied = requireKioskRequest(req, true);
  if (denied) return denied;

  // Only the morning briefing destination is allowed. Never fall back to a channel name.
  const channel = CHANNELS.logistics();
  if (!/^[CG][A-Z0-9]+$/.test(channel) || !process.env.SLACK_BOT_TOKEN?.trim()) {
    return Response.json({ error: 'configuration' }, { status: 503 });
  }
  if (nextTestAt > Date.now()) return Response.json({ error: 'recent' }, { status: 429 });
  nextTestAt = Date.now() + 30_000;

  const { warren, daniela } = SLACK_IDS();
  const interactive = Boolean(process.env.SLACK_SIGNING_SECRET?.trim() && warren && daniela && warren !== daniela);
  try {
    const receipt = await slackApi('chat.postMessage', {
      channel, text: 'Home Console notification test. No plans have changed.',
      blocks: notificationTestBlocks(interactive), unfurl_links: false, unfurl_media: false,
    }, AbortSignal.timeout(10_000));
    if (receipt.channel === channel && typeof receipt.ts === 'string' && /^\d+\.\d+$/.test(receipt.ts)) {
      return Response.json({ ok: true, interactive });
    }
  } catch (error) {
    if (error instanceof SlackRejected) {
      nextTestAt = 0;
      return Response.json({ error: 'rejected' }, { status: 502 });
    }
  }
  // A timeout or partial receipt can mean Slack already delivered the post.
  return Response.json({ error: 'unconfirmed' }, { status: 502 });
}
