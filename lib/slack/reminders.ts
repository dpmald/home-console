import { claimRun, releaseRun, saveRunMessage } from '../runs';
import { postMessage, postThreadReply, SlackRejected, SLACK_IDS } from './api';

export function reminderConfigIssues(): string[] {
  const problems: string[] = [];
  if (!process.env.CRON_SECRET?.trim()) problems.push('CRON_SECRET missing');
  if (!process.env.SLACK_BOT_TOKEN?.trim()) problems.push('SLACK_BOT_TOKEN missing');
  if (!process.env.SLACK_SIGNING_SECRET?.trim()) problems.push('SLACK_SIGNING_SECRET missing');
  const ids = SLACK_IDS();
  if (!ids.daniela) problems.push('SLACK_USER_DANIELA missing');
  if (!ids.warren) problems.push('SLACK_USER_WARREN missing');
  if (ids.daniela && ids.daniela === ids.warren) problems.push('Slack parent IDs must be distinct');
  return problems;
}

type Reminder = { channel: string; text: string } & (
  | { blocks: unknown[] }
  | { thread: string }
);

/** Reserve once across Vercel and n8n. Keep an uncertain result for inspection
 * instead of risking a second ping if Slack accepted it before a failure. */
export async function postReminder(job: string, date: string, message: Reminder) {
  const problems = reminderConfigIssues();
  if (problems.length) throw new Error(problems.join(', '));
  if (!await claimRun(job, date)) return null;
  const { channel, text } = message;
  let receipt;
  try {
    receipt = 'thread' in message
      ? await postThreadReply(channel, message.thread, text, true)
      : await postMessage(channel, text, message.blocks);
  } catch (error) {
    if (error instanceof SlackRejected) await releaseRun(job, date);
    throw error;
  }
  if (typeof receipt.channel !== 'string' || !receipt.channel || typeof receipt.ts !== 'string' || !receipt.ts) {
    throw new Error(`Slack receipt missing for ${job} on ${date}`);
  }
  await saveRunMessage(job, date, receipt.channel, receipt.ts);
  return receipt;
}
