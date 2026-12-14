import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { NextRequest } from 'next/server';
import { POST } from '../app/api/kiosk/slack-test/route';

const origin = 'https://kitchen.example.test';
const headers = { origin, cookie: 'kiosk_key=test-device' };
const receipt = { ok: true, channel: 'CTEST', ts: '1797209100.123456' };
const send = (init: Pick<RequestInit, 'headers' | 'body'> = {}) => POST(new NextRequest(origin + '/api/kiosk/slack-test', {
  method: 'POST', headers, ...init,
}));

function prepare(t: TestContext) {
  const previous = process.env;
  process.env = {
    ...previous, KIOSK_ACCESS_TOKEN: 'test-device', VERCEL_ENV: 'production', KIOSK_HOME_NETWORK_IPS: '',
    HOME_CONSOLE_GROCERY_DEVELOPMENT: '0', HOME_CONSOLE_BETA_DEPLOYMENT: '0', SLACK_CHANNEL_LOGISTICS: 'CTEST',
    SLACK_BOT_TOKEN: 'xoxb-test', SLACK_USER_DANIELA: 'UA', SLACK_USER_WARREN: 'UB', SLACK_SIGNING_SECRET: 'signed',
  };
  t.after(() => { process.env = previous; });
}

test('only an unlocked family kitchen can request a Slack test', async t => {
  prepare(t);
  const network = t.mock.method(globalThis, 'fetch', async () => Response.json(receipt));
  assert.equal((await send({ headers: { origin } })).status, 401);
  assert.equal((await send({ headers: { cookie: headers.cookie } })).status, 403);
  assert.equal((await send({ headers: { ...headers, origin: 'https://other.test' } })).status, 403);
  assert.equal((await send({ headers: { ...headers, 'sec-fetch-site': 'cross-site' } })).status, 403);
  for (const [name, value] of Object.entries({
    HOME_CONSOLE_BETA_DEPLOYMENT: '1', HOME_CONSOLE_GROCERY_DEVELOPMENT: '1', VERCEL_ENV: 'preview',
    SLACK_BOT_TOKEN: '', SLACK_CHANNEL_LOGISTICS: '#not-an-id', KIOSK_ACCESS_TOKEN: '',
  })) {
    const before = process.env[name];
    process.env[name] = value;
    assert.equal((await send()).ok, false, name);
    process.env[name] = before;
  }
  delete process.env.SLACK_CHANNEL_LOGISTICS;
  assert.equal((await send()).status, 503);
  assert.equal(network.mock.callCount(), 0);
});

test('fixed Slack test ignores overrides, checks the receipt and suppresses rapid duplicates', async t => {
  prepare(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const network = t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    assert.equal(input, 'https://slack.com/api/chat.postMessage');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer xoxb-test');
    const message = JSON.parse(String(init.body));
    assert.equal(message.channel, 'CTEST');
    assert.match(message.text, /notification test/);
    assert.doesNotMatch(String(init.body), /injected|@channel|xoxb-test|test-device/);
    return Response.json(receipt);
  });
  const first = send({ body: JSON.stringify({ text: 'injected', channel: 'COTHER' }) });
  assert.equal((await send()).status, 429);
  assert.deepEqual(await (await first).json(), { ok: true, interactive: true });
  assert.equal(network.mock.callCount(), 1);
  assert.match(String(network.mock.calls[0].arguments[1]?.body), /notification_test/);
  t.mock.timers.tick(30_001);
  delete process.env.SLACK_SIGNING_SECRET;
  assert.deepEqual(await (await send()).json(), { ok: true, interactive: false });
  assert.doesNotMatch(String(network.mock.calls[1].arguments[1]?.body), /notification_test/);
});

test('Slack rejections and uncertain responses are distinct, sanitized and never retried', async t => {
  prepare(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 120_000 });
  const replies = [
    Response.json({ ok: false, error: 'private error' }),
    Response.json({ ...receipt, ts: '' }),
    Response.json({ ...receipt, channel: 'COTHER' }),
    Response.json(receipt, { status: 502 }),
  ];
  const network = t.mock.method(globalThis, 'fetch', async () => {
    const response = replies.shift();
    if (!response) throw new Error('lost response with private details');
    return response;
  });
  assert.deepEqual(await (await send()).json(), { error: 'rejected' });
  for (let i = 0; i < 4; i++) {
    const response = await send();
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: 'unconfirmed' });
    assert.equal((await send()).status, 429);
    t.mock.timers.tick(30_001);
  }
  assert.equal(network.mock.callCount(), 5);
});
