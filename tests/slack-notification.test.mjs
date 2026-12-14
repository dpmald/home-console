import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openKitchen } from './helpers/kiosk-browser.mjs';

test('an unlocked kitchen sends a single test and a signed parent tap updates just that post', async t => {
  const page = await openKitchen(t, { viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(7000);
  const origin = new URL(page.url()).origin;
  const date = '2026-12-14';
  const kitchen = {
    date, lateTonight: [], groceries: [], orders: [], chores: [], events: [], conflicts: [], backlog: [],
    dinner: { date, chef: 'unclaimed', status: 'unclaimed', unavailable: [] },
  };
  await page.route('**/api/kiosk', route => route.fulfill({ json: kitchen }));
  const trigger = page.getByRole('button', { name: 'Slack notifications' });
  const dialog = page.getByRole('dialog', { name: /Slack/i });
  const send = dialog.getByRole('button', { name: 'Send test notification' });
  await page.locator('.hearth-dock').getByRole('button', { name: /Chores & Schedule/ }).tap();
  assert.equal(await trigger.count(), 0, 'hide live integrations in the demo');
  await page.waitForFunction(() => typeof window.onFullyScreenOn === 'function');
  await page.evaluate(() => window.onFullyScreenOn());
  await trigger.tap();
  await dialog.getByRole('button', { name: 'Cancel' }).tap();
  await dialog.waitFor({ state: 'hidden' });

  // Exercise the built routes locally, with all Slack network traffic intercepted in the server.
  const posts = [];
  const updates = [];
  const channel = 'CSYNTHETIC';
  const ts = '1797209100.123456';
  let release;
  const paused = new Promise(resolve => { release = resolve; });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const message = JSON.parse(init.body);
    if (url === 'https://slack.com/api/chat.update') {
      updates.push(message);
    } else {
      assert.equal(url, 'https://slack.com/api/chat.postMessage');
      posts.push(message);
      await paused;
    }
    return Response.json({ ok: true, channel, ts });
  });
  Object.assign(process.env, {
    VERCEL_ENV: 'production', HOME_CONSOLE_GROCERY_DEVELOPMENT: '0', KIOSK_ACCESS_TOKEN: 'device',
    SLACK_BOT_TOKEN: 'xoxb-synthetic', SLACK_CHANNEL_LOGISTICS: channel, SLACK_SIGNING_SECRET: 'test-signing',
    SLACK_USER_WARREN: 'UA', SLACK_USER_DANIELA: 'UB',
  });
  await page.context().addCookies([{ name: 'kiosk_key', value: 'device', url: origin }]);
  await page.route('**/api/kiosk/slack-test', route => route.continue());
  await trigger.tap();
  await send.tap();
  const sending = dialog.getByRole('button', { name: 'Sending…' });
  assert.ok(await sending.isDisabled());
  await sending.evaluate(el => el.click());
  release();
  await dialog.getByText('Test sent to Slack').waitFor();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].channel, channel);
  const action = posts[0].blocks[1].elements[0];
  assert.equal(action.text.text, 'Confirm test');
  const tap = async user => {
    const raw = new URLSearchParams({ payload: JSON.stringify({
      type: 'block_actions', user: { id: user }, channel: { id: channel }, message: { ts }, actions: [action],
    }) }).toString();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', 'test-signing').update('v0:' + timestamp + ':' + raw).digest('hex');
    return page.request.post(origin + '/api/slack/interactions', { data: raw,
      headers: { 'x-slack-request-timestamp': timestamp, 'x-slack-signature': 'v0=' + signature } });
  };
  assert.equal((await tap('UOTHER')).status(), 403);
  assert.equal((await tap('UA')).status(), 200);
  // The acknowledgment can arrive before Next's after() callback updates Slack.
  for (let i = 0; i < 100 && !updates.length; i++) await delay(25);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].channel, channel);
  assert.equal(updates[0].ts, ts);
  assert.match(updates[0].text, /Test confirmed/);

  await dialog.getByRole('button', { name: 'Done' }).tap();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/kiosk/slack-test', route => route.abort());
  await trigger.tap();
  const box = await send.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.height >= 44);
  await send.tap();
  await dialog.getByText(/Delivery is uncertain/).waitFor();
  assert.equal(await send.count(), 0);
  assert.equal(posts.length, 1);
});
