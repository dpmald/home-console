import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { NextRequest } from 'next/server';
import { GET as standup } from '../app/api/cron/daily-standup/route';
import { GET as dinner } from '../app/api/cron/dinner-nudge/route';
import { GET as pickup } from '../app/api/cron/pickup-nudge/route';
import { GET as audit } from '../app/api/cron/greenlight-audit/route';
import { POST as click } from '../app/api/slack/interactions/route';
import { choreReviewKey, greenlightSummary, markGreenlightVerified, claimDinner, cookFromBacklog, getKitchenState, setNotTonight } from '../lib/domain';
import type { BotRun } from '../lib/runs';
import type { DinnerRow, LogisticsEvent } from '../lib/types';
import { kitchenOverview } from '../lib/voice/context';
import { localHour } from '../lib/time';

const date = '2026-12-11'; // Friday, EST
const req = (token = 'test-cron') => new NextRequest('https://example.test/api/cron/test', {
  headers: { authorization: 'Bearer ' + token },
});
const event: LogisticsEvent = {
  id: 'p', title: 'Wesley pickup', logistics_type: 'pickup', source_calendar: 'family_google',
  external_event_id: 'test-p', assigned_parent: 'unassigned',
  start_time: date + 'T22:00:00Z', end_time: date + 'T22:30:00Z',
};

// Run the actual route, Supabase client and Slack adapters against synthetic HTTP only.
function family(t: TestContext, hour = 19) {
  const original = process.env;
  process.env = { ...original, CRON_SECRET: 'test-cron', SLACK_BOT_TOKEN: 'test-token',
    SLACK_USER_DANIELA: 'UD', SLACK_USER_WARREN: 'UW', SLACK_SIGNING_SECRET: 'test-signature',
    SLACK_CHANNEL_LOGISTICS: 'CLOG', SLACK_CHANNEL_CALENDAR: 'CCAL', SLACK_CHANNEL_CHORES: 'CCHO', SLACK_CHANNEL_FOOD: 'CFOOD',
    NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_SERVICE_ROLE_KEY: 'synthetic',
    HOME_CONSOLE_GROCERY_DEVELOPMENT: '1', HOME_CONSOLE_BETA_DEPLOYMENT: '0',
  };
  t.after(() => { process.env = original; });
  const instant = (h: number) => Date.parse(date + 'T' + h + ':15:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: instant(hour) });
  const dinnerRow: DinnerRow = { date, chef: 'unclaimed', status: 'unclaimed', unavailable: [],
    recipe_name: null, linked_backlog_id: null, claimed_via: null };
  const data = {
    at: (h: number) => t.mock.timers.setTime(instant(h)),
    dinner: dinnerRow, events: [{ ...event }], runs: new Map<string, BotRun>(),
    chores: [{ id: 'a', chore_title: 'Dishes', chore_date: date, completed: true, reward_cents: 0 },
      { id: 'b', chore_title: 'Sweep', chore_date: '2026-12-08', completed: true, reward_cents: 125 },
      { id: 'c', chore_title: 'Tidy', chore_date: date, completed: false, reward_cents: 50 }],
    posts: [] as { channel: string; thread_ts?: string; text: string; reply_broadcast?: boolean }[],
    replies: [] as { text: string; user: string; ts: string }[],
    reviewed: [] as string[], denied: false, failReceipt: false, rejectPost: false, loseResponse: false,
  };
  t.mock.method(globalThis, 'fetch', async (input: URL | string, init: RequestInit) => {
    const url = new URL(input);
    const { method } = init;
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const query = url.searchParams;
    const single = new Headers(init.headers).get('accept')?.includes('object');
    if (url.origin === 'https://slack.com') {
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-token');
      if (url.pathname === '/api/conversations.replies') {
        return Response.json(data.denied ? { ok: false, error: 'missing_scope' } : { ok: true, messages: data.replies });
      }
      if (url.pathname === '/api/chat.update') return Response.json({ ok: true });
      assert.equal(url.pathname, '/api/chat.postMessage');
      if (data.rejectPost) return Response.json({ ok: false, error: 'not_in_channel' });
      data.posts.push(body);
      if (data.loseResponse) throw new Error('connection reset');
      return Response.json({ ok: true, channel: body.channel, ts: '1000.00000' + data.posts.length });
    }
    assert.equal(url.origin, 'http://127.0.0.1:54321');
    switch (url.pathname) {
      case '/rest/v1/bot_runs': {
        const key = body.job ?? query.get('job')?.slice(3);
        if (method === 'GET') return Response.json([...data.runs.values()]);
        if (method === 'POST') {
          if (data.runs.has(key)) return Response.json([]);
          const row = { ...body, created_at: new Date().toISOString() };
          data.runs.set(key, row);
          return Response.json([row]);
        }
        if (method === 'DELETE') return Response.json(data.runs.delete(key));
        if (data.failReceipt) return Response.json({ message: 'receipt write failed' }, { status: 400 });
        return Response.json(Object.assign(data.runs.get(key)!, body));
      }
      case '/rest/v1/dinner_schedule':
        if (method === 'POST') Object.assign(data.dinner, body);
        return Response.json(single ? data.dinner : [data.dinner]);
      case '/rest/v1/fridge_backlog':
        return Response.json(single ? { id: 'kit', recipe_or_item_name: 'Soup' } : []);
      case '/rest/v1/family_logistics':
        if (method === 'PATCH') {
          assert.equal(query.get('assigned_parent'), 'eq.unassigned');
          Object.assign(data.events[0], body);
          return Response.json([{ id: data.events[0].id }]);
        }
        return Response.json(data.events);
      case '/rest/v1/wesley_chores':
        if (method === 'PATCH') {
          data.reviewed.push(query.get('id')!);
          return Response.json([]);
        }
        if (query.has('chore_date') && query.getAll('chore_date').length === 2) {
          assert.deepEqual(query.getAll('chore_date'), ['gte.2026-12-05', 'lte.2026-12-11']);
        }
        return Response.json(data.chores);
      case '/rest/v1/wesley_chore_templates':
      case '/rest/v1/grocery_items':
      case '/rest/v1/cart_proposals': return Response.json([]);
      default: throw new Error('Unexpected fetch ' + url.pathname);
    }
  });
  return data;
}

test('cron slots cover local hours in winter and summer and require the cron secret even for force', async t => {
  const { crons } = JSON.parse(readFileSync('vercel.json', 'utf8')) as { crons: { path: string; schedule: string }[] };
  for (const day of ['2026-12-11', '2026-07-10']) {
    for (const [job, hour] of [['daily-standup', 9], ['dinner-nudge', 14], ['pickup-nudge', 14],
      ['pickup-nudge', 16], ['greenlight-audit', 18]] as const) {
      const slots = crons.filter(c => c.path === '/api/cron/' + job);
      assert.equal(slots.filter(c => localHour(new Date(day + 'T' + c.schedule.split(' ')[1] + ':00:00Z')) === hour).length, 1);
    }
  }
  const f = family(t);
  for (const route of [standup, dinner, pickup, audit]) {
    const unauthorized = req('wrong');
    unauthorized.nextUrl.searchParams.set('force', '1');
    assert.equal((await route(unauthorized)).status, 401);
  }
  assert.ok((await (await standup(req())).json()).skipped);
  assert.ok((await (await audit(req())).json()).skipped);
  t.mock.timers.setTime(Date.parse('2026-12-12T23:15:00Z'));
  assert.ok((await (await audit(req())).json()).skipped);
  assert.equal(f.posts.length, 0);
});

test('9 AM briefing and voice keep tomorrow off today’s calendar without removing it from the wall', async t => {
  const f = family(t, 14);
  Object.assign(f.dinner, { chef: 'warren', status: 'planned' });
  f.events.push(
    { ...event, id: 'q', title: 'Tomorrow pickup', assigned_parent: 'warren',
      start_time: '2026-12-12T22:00:00Z', end_time: '2026-12-12T22:30:00Z' },
    { ...event, id: 'r', title: 'Tomorrow meeting', source_calendar: 'warren_outlook', logistics_type: 'late_office',
      start_time: '2026-12-12T22:00:00Z', end_time: '2026-12-13T01:00:00Z' },
    { ...event, id: 's', title: 'Late tonight', source_calendar: 'warren_outlook', logistics_type: 'late_office',
      start_time: '2026-12-12T00:00:00Z', end_time: '2026-12-12T02:00:00Z' });
  const wall = await getKitchenState(date);
  assert.equal(wall.events.length, 4);
  assert.equal(wall.lateTonight.length, 1);
  assert.ok(wall.conflicts.some(c => c.kind === 'clash'));
  assert.doesNotMatch(JSON.stringify(kitchenOverview(wall)), /Tomorrow/);
  await Promise.all([standup(req()), standup(req())]);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].channel, 'CLOG');
  assert.match(JSON.stringify(f.posts), /Late tonight.*logistics_assign/);
  assert.doesNotMatch(JSON.stringify(f.posts), /Tomorrow/);
});

test('recipe selection and a cook backing out still ping both parents and preserve the dish on reclaim', async t => {
  const f = family(t);
  await cookFromBacklog(date, 'kit', null, 'kiosk');
  assert.equal(f.dinner.status, 'planned');
  assert.equal(f.dinner.chef, 'unclaimed');
  await dinner(req());
  await claimDinner(date, 'warren', 'slack');
  assert.equal(f.dinner.linked_backlog_id, 'kit');
  await setNotTonight(date, 'warren', true, 'kiosk');
  await dinner(req());
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].channel, 'CFOOD');
  assert.match(JSON.stringify(f.posts), /<@UD> <@UW>.*Soup.*needs a cook/);
  assert.doesNotMatch(JSON.stringify(f.posts), /Dinner is sorted/);
  await cookFromBacklog(date, 'kit', 'warren', 'voice');
  assert.deepEqual(f.dinner.unavailable, []);
  for (const state of [{ chef: 'warren' }, { chef: 'takeout' }, { chef: 'unclaimed', status: 'cooked' }]) {
    Object.assign(f.dinner, state);
    assert.equal((await (await dinner(req())).json()).skipped, 'dinner already covered');
  }
});

test('Slack rejection can retry while lost receipts or uncertain delivery stay reserved', async t => {
  const f = family(t);
  f.rejectPost = true;
  await assert.rejects(dinner(req()), /not_in_channel/);
  assert.equal(f.runs.size, 0);
  f.rejectPost = false;
  f.failReceipt = true;
  await assert.rejects(dinner(req()), /receipt write failed/);
  assert.ok((await (await dinner(req())).json()).skipped);
  assert.equal(f.posts.length, 1);
  f.loseResponse = true;
  await assert.rejects(pickup(req()), /connection reset/);
  assert.ok((await (await pickup(req())).json()).skipped);
  assert.equal(f.posts.length, 2);
});

test('4 PM follow-up survives failed thread access and broadcasts at most once', async t => {
  const f = family(t);
  await pickup(req());
  f.at(21);
  f.denied = true;
  const result = await (await pickup(req())).json();
  assert.equal(result.repliesAvailable, false);
  assert.equal(result.followedUp, true);
  await pickup(req());
  assert.equal(f.posts.length, 2);
  assert.equal(f.posts[1].thread_ts, f.runs.get('pickup-nudge')?.slack_ts);
  assert.equal(f.posts[1].reply_broadcast, true);
  assert.equal(f.posts[1].channel, 'CCAL');
  assert.match(f.posts[1].text, /Wesley pickup.*\n.*Tap a name/);
  assert.ok(f.runs.get('pickup-nudge-4pm')?.slack_ts);
});

test('confirmed thread claims suppress follow-up, ignore unknown users and protect newer assignments', async t => {
  const f = family(t);
  await pickup(req());
  f.at(21);
  f.replies.push({ ts: '1001.1', user: 'stranger', text: 'I’ve got it' }, { ts: '1002.1', user: 'UW', text: 'I’ll get Wesley' });
  const result = await (await pickup(req())).json();
  assert.equal(result.followedUp, false);
  assert.equal(f.events[0].assigned_parent, 'warren');
  assert.match(f.posts[1].text, /Got it/);
  assert.ok(f.runs.has('pickup-nudge-4pm-covered'));
  assert.ok(!f.runs.has('pickup-nudge-4pm'));
});

test('a delayed vague reply cannot switch to a different child after a pickup ends', async t => {
  const f = family(t);
  f.events.push({ ...event, id: 'earlier', title: 'Lachlan pickup', start_time: date + 'T20:00:00Z', end_time: date + 'T20:30:00Z' });
  await pickup(req());
  f.at(21);
  f.replies.push({ ts: '1001.1', user: 'UW', text: 'I’ve got it' });
  assert.equal((await (await pickup(req())).json()).followedUp, true);
  assert.equal(f.events[0].assigned_parent, 'unassigned');
});

test('first pickup ping after 4 PM counts as the follow-up', async t => {
  const f = family(t, 21);
  await pickup(req());
  await pickup(req());
  assert.equal(f.posts.length, 1);
});

test('Friday audit includes the week, completed chores and rewards and never offers to reconcile an empty week', async t => {
  const f = family(t, 23);
  const result = await (await audit(req())).json();
  assert.deepEqual([result.done, result.total], [2, 3]);
  assert.equal(f.posts[0].channel, 'CCHO');
  assert.match(JSON.stringify(f.posts), /<@UD> <@UW>.*2\/3.*\$1.25 of \$1.75.*Sweep.*Dishes.*Tidy.*greenlight_verified/);
  await audit(req());
  assert.equal(f.posts.length, 1);
  f.runs.clear();
  f.chores = [];
  await audit(req());
  assert.match(JSON.stringify(f.posts[1]), /No chores were recorded/);
  assert.doesNotMatch(JSON.stringify(f.posts[1]), /greenlight_verified/);
});

test('an outdated Greenlight review cannot verify a newly completed paid chore', async t => {
  const f = family(t, 23);
  const start = '2026-12-05';
  const key = choreReviewKey(await greenlightSummary(start, date));
  f.chores[2].completed = true;
  assert.equal(await markGreenlightVerified(start, date, key), false);
  assert.deepEqual(f.reviewed, []);
  f.chores[2].completed = false;
  assert.equal(await markGreenlightVerified(start, date, key), true);
  assert.deepEqual(f.reviewed, ['in.(b,a)']);
});

test('signed Slack interactions require a known parent and configuration errors stay explicit', async t => {
  const f = family(t);
  const timestamp = String(Date.now() / 1000);
  const body = new URLSearchParams({ payload: JSON.stringify({ type: 'block_actions', user: { id: 'UX' },
    actions: [{ action_id: 'dinner_claim:warren', value: date }] }) }).toString();
  const signature = createHmac('sha256', 'test-signature').update('v0:' + timestamp + ':' + body).digest('hex');
  const response = await click(new NextRequest('https://example.test/api/slack/interactions', { method: 'POST', body,
    headers: { 'x-slack-request-timestamp': timestamp, 'x-slack-signature': 'v0=' + signature } }));
  assert.equal(response.status, 403);
  delete process.env.SLACK_BOT_TOKEN;
  await assert.rejects(dinner(req()), /SLACK_BOT_TOKEN missing/);
  assert.equal(f.runs.size, 0);
  assert.equal(f.dinner.chef, 'unclaimed');
});
