import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { POST as pair } from '../app/api/kiosk/work-key/route';
import { POST as sync } from '../app/api/logistics/availability/route';
import { computeConflicts, eventsInRange } from '../lib/domain';
import { parseWorkSnapshot, workSchedule } from '../lib/work-availability';
import type { LogisticsEvent } from '../lib/types';

const capturedAt = '2026-03-07T18:00:00-05:00';
const now = Date.parse(capturedAt);
const busy = '2026-03-09T15:00:00-04:00|2026-03-09T16:00:00-04:00';

test('phone times keep offsets across DST and collapse overlapping blocks', () => {
  const lines = [busy, busy, '2026-03-09T19:15:00Z|2026-03-09T20:30:00Z',
    '2026-03-08T00:00:00-05:00|2026-03-09T00:00:00-04:00',
    '2026-03-14T00:00:00-04:00|2026-03-14T01:00:00-04:00'];
  const snapshot = parseWorkSnapshot({ capturedAt, busy: lines.join('\r\n') }, now);
  assert.deepEqual(snapshot?.blocks, [{ start_time: '2026-03-09T19:00:00.000Z', end_time: '2026-03-09T20:30:00.000Z' }]);
  assert.deepEqual(parseWorkSnapshot({ capturedAt, busy: 'EMPTY' }, now)?.blocks, []);
});

test('missing fields, meeting details, malformed or old snapshots are rejected whole', () => {
  for (const input of [null, {}, { capturedAt }, { busy }, { capturedAt, busy, title: 'Private' },
    ...['', ' ', 'EMPTY\n' + busy, busy + '|Private', busy + '\ninvalid', busy.replace('-04:00', ''),
      busy.split('|').reverse().join('|'), busy.replace('03-09', '02-30'), Array(401).fill(busy).join('\n')].map(busy => ({ busy, capturedAt }))]) {
    assert.equal(parseWorkSnapshot(input, now), null);
  }
  assert.equal(parseWorkSnapshot({ capturedAt, busy }, now + 16 * 60_000), null);
  assert.equal(parseWorkSnapshot({ capturedAt, busy }, now - 61_000), null);
});

test('a rotated, write-only phone key publishes complete snapshots and never displaces another feed', async t => {
  const original = process.env;
  process.env = { ...original, NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_SERVICE_ROLE_KEY: 'synthetic',
    KIOSK_ACCESS_TOKEN: 'device', KIOSK_HOME_NETWORK_IPS: '', HOME_CONSOLE_BETA_DEPLOYMENT: '0',
    HOME_CONSOLE_GROCERY_DEVELOPMENT: '0', VERCEL_ENV: 'production' };
  t.after(() => { process.env = original; });
  t.mock.timers.enable({ apis: ['Date'], now });
  const origin = 'https://kitchen.example.test';
  const normal: LogisticsEvent = { title: 'Personal', id: 'existing', source_calendar: 'warren_outlook',
    external_event_id: 'outlook:other', start_time: '2026-03-09T12:00:00Z', end_time: '2026-03-09T13:00:00Z',
    logistics_type: 'general', assigned_parent: 'warren' };
  const rows = [normal];
  const receipts = new Map<string, string>();
  let publicationFails = false;
  const writes: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin, 'http://127.0.0.1:54321');
    const q = url.searchParams;
    const body = init.body && JSON.parse(String(init.body));
    if (body) writes.push(body);
    if (url.pathname === '/rest/v1/bot_runs') {
      if (init.method === 'GET') {
        const run_key = receipts.get(q.get('job')!.slice(3));
        return Response.json(run_key ? [{ run_key }] : []);
      }
      if (init.method === 'POST') {
        if (publicationFails) return Response.json({ message: 'failed' }, { status: 400 });
        receipts.set(body.job, body.run_key);
      }
    } else {
      assert.equal(url.pathname, '/rest/v1/family_logistics');
      if (init.method === 'GET') return Response.json(rows);
      if (init.method === 'POST') {
        for (const row of body) {
          if (!rows.some(e => e.external_event_id === row.external_event_id)) rows.push({ ...row, id: String(rows.length) });
        }
      }
      if (init.method === 'DELETE') {
        assert.equal(q.get('source_calendar'), 'eq.warren_outlook');
        const [like, before] = q.getAll('external_event_id');
        assert.equal(like, 'like.iphone-work:%');
        assert.match(before, /^lt\.iphone-work:/);
        for (const row of [...rows]) {
          if (row.external_event_id.startsWith('iphone-work:') && row.external_event_id < before.slice(3)) rows.splice(rows.indexOf(row), 1);
        }
      }
    }
    return new Response(null, { status: 204 });
  });

  const mint = (cookie = 'kiosk_key=device', site = origin) =>
    pair(new NextRequest(origin + '/api/kiosk/work-key', { method: 'POST', headers: { cookie, origin: site } }));
  const post = (key: string, data: unknown) => sync(new Request(origin + '/api/logistics/availability', {
    method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify(data),
  }));
  assert.equal((await mint('')).status, 401);
  assert.equal((await mint(undefined, 'https://other.example.test')).status, 403);
  process.env.HOME_CONSOLE_BETA_DEPLOYMENT = '1';
  assert.equal((await mint()).status, 404);
  assert.equal((await post('device', {})).status, 404);
  process.env.HOME_CONSOLE_BETA_DEPLOYMENT = '0';
  const first = await mint();
  assert.match(first.headers.get('cache-control')!, /no-store/);
  const old = (await first.json()).key;
  const { key } = await (await mint()).json();
  assert.notEqual(old, key);
  for (const denied of [old, 'device', 'synthetic']) assert.equal((await post(denied, {})).status, 401);
  assert.equal((await post(key, { capturedAt, busy, title: 'Private' })).status, 400);
  assert.equal((await post(key, { capturedAt, busy: 'x'.repeat(33_000) })).status, 413);
  const data = { capturedAt, busy };
  assert.equal((await (await post(key, data)).json()).blocks, 1);
  assert.equal((await post(key, data)).status, 200);
  assert.equal(rows.length, 2);
  const read = () => eventsInRange('2026-03-09', '2026-03-09');
  const [, block] = await read();
  assert.equal(block.title, 'Warren — Busy');
  for (const logistics_type of ['pickup', 'appointment'] as const) {
    const family = { ...block, id: 'family', source_calendar: 'family_google' as const, title: 'Family event', logistics_type };
    assert.equal(computeConflicts([family, block])[0].kind, 'clash');
    assert.deepEqual(computeConflicts([{ ...family, assigned_parent: 'daniela' }, block]), []);
  }
  const moved = { capturedAt: new Date(now + 1000).toISOString(), busy: busy.replaceAll('03-09', '03-10') };
  publicationFails = true;
  assert.equal((await post(key, moved)).status, 503);
  assert.deepEqual(await read(), [normal, block]);
  publicationFails = false;
  assert.equal((await post(key, moved)).status, 200);
  assert.equal(rows.length, 2);
  assert.match(rows[1].start_time, /03-10/);
  assert.equal((await post(key, data)).status, 409);
  t.mock.timers.setTime(now + 17 * 3_600_000);
  assert.equal((await workSchedule()).status?.stale, true);
  assert.deepEqual(await read(), [normal]);
  assert.equal((await post(key, { capturedAt: new Date().toISOString(), busy: 'EMPTY' })).status, 200);
  assert.deepEqual(rows, [normal]);
  assert.equal((await workSchedule()).status?.stale, false);
  for (const secret of [key, old, 'Private']) assert.ok(!JSON.stringify(writes).includes(secret));
});
