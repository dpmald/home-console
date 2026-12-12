// Read-only. Use server environment variables. No kiosk data, message bodies,
// credentials, channel IDs or parent IDs are printed.
import { CHANNELS } from '../lib/slack/api';
import { reminderConfigIssues } from '../lib/slack/reminders';
import { getRuns } from '../lib/runs';
import { PICKUP_NUDGE } from '../lib/pickups';
import { addDays, localHour, localMinutes, localWeekday, todayISO, zonedTimeToUtc } from '../lib/time';

const date = process.argv[2] ?? addDays(todayISO(), -1);

function problem(message: string) {
  console.error(message);
  process.exitCode = 1;
}

async function check() {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || todayISO(zonedTimeToUtc(date)) !== date || date > todayISO()) {
    return problem('Use a valid family date through today (YYYY-MM-DD).');
  }
  if (process.env.HOME_CONSOLE_BETA_DEPLOYMENT === '1') return problem('Run on the family server, outside Beta.');
  console.log('Read-only coordination check for ' + date);
  for (const issue of reminderConfigIssues()) problem(issue);
  const jobs = [
    ['daily-standup', Number(process.env.STANDUP_HOUR ?? 9), CHANNELS.logistics()],
    ['dinner-nudge', Number(process.env.DINNER_NUDGE_HOUR ?? 14), CHANNELS.food()],
    [PICKUP_NUDGE.job, PICKUP_NUDGE.start() / 60, CHANNELS.calendar()],
    [PICKUP_NUDGE.followUpJob, PICKUP_NUDGE.followUp() / 60, CHANNELS.calendar()],
    ['greenlight-audit', Number(process.env.GREENLIGHT_AUDIT_HOUR ?? 18), CHANNELS.chores()],
  ] as const;
  for (const [job, , channel] of jobs) {
    if (!/^[CG][A-Z0-9]+$/.test(channel)) console.warn(job + ' uses a channel name. Set an ID for destination verification.');
  }
  const token = process.env.SLACK_BOT_TOKEN;
  if (token) {
    try {
      const auth = await fetch('https://slack.com/api/auth.test', {
        method: 'POST', headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(6000),
      });
      if (!auth.ok || (await auth.json()).ok !== true) problem('Slack rejected the bot token.');
      else {
        console.log('Slack accepted the bot token.');
        const scopes = auth.headers.get('x-oauth-scopes')?.split(',').map(scope => scope.trim());
        if (!scopes) console.warn('Slack did not report scopes.');
        else {
          if (!scopes.includes('chat:write')) problem('Slack is missing chat:write.');
          if (!scopes.some(s => s === 'channels:history' || s === 'groups:history')) problem('No Slack channel history scope for replies.');
        }
      }
    } catch { problem('Slack authentication check unavailable.'); }
  }
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return problem('Cannot check receipts without NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
  }
  const runs = await getRuns(jobs.flatMap(([job]) => [job, job + '-covered']), date);
  for (const [job, hour, channel] of jobs) {
    if (job === 'greenlight-audit' && localWeekday(zonedTimeToUtc(date)) !== (process.env.GREENLIGHT_AUDIT_WEEKDAY ?? 'Fri')) continue;
    const run = runs.find(row => row.job === job);
    if (run) {
      if (!run.slack_ts || !run.slack_channel) problem(job + ' reserved without confirmation. Inspect Slack before retrying.');
      else if (/^[CG][A-Z0-9]+$/.test(channel) && run.slack_channel !== channel) problem(job + ' receipt differs from configured channel.');
      else console.log(job + ' has a Slack receipt.');
    } else if (runs.some(row => row.job === job + '-covered')) {
      console.log(job + ' checked. No reminder needed.');
    } else if (job === PICKUP_NUDGE.followUpJob && runs.some(row => row.job === PICKUP_NUDGE.job &&
      row.slack_ts && localMinutes(new Date(row.created_at)) >= PICKUP_NUDGE.followUp())) {
      console.log(job + ' covered by a late first reminder.');
    } else if (date === todayISO() && localHour() <= hour) {
      console.log(job + ' scheduling window has not closed.');
    } else {
      problem(job + ' has no recorded check. Verify scheduler and logs.');
    }
  }
}
check().catch(() => problem('Could not complete check. Verify the date and server access to bot_runs.'));
