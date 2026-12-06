import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { GET as unlockForm } from '../app/unlock/route';
import { requireKioskRequest } from '../lib/kiosk-auth';
import { middleware } from '../middleware';

const origin = 'https://kitchen.example.test';
const ipv4 = '198.51.100.42';
const ipv6 = '2001:db8::42';
const request = (path: string, headers: HeadersInit = {}, method = 'GET') =>
  new NextRequest(origin + path, { headers, method });
const vercelIp = (address: string) => ({ 'x-vercel-forwarded-for': address });

test('family production recognizes only the configured exact Vercel addresses', t => {
  const env: Record<string, string | undefined> = process.env;
  for (const [name, value] of Object.entries({
    NODE_ENV: 'production', VERCEL: '1', VERCEL_ENV: 'production', KIOSK_ACCESS_TOKEN: 'synthetic-test-key',
    KIOSK_HOME_NETWORK_IPS: `${ipv4}, ${ipv6}, 100.64.0.2`, HOME_CONSOLE_BETA_DEPLOYMENT: '',
    HOME_CONSOLE_GROCERY_DEVELOPMENT: '',
  })) {
    const previous = env[name];
    t.after(() => { if (previous === undefined) delete env[name]; else env[name] = previous; });
    env[name] = value;
  }

  for (const address of [ipv4, '2001:0DB8:0:0:0:0:0:0042']) {
    const headers = vercelIp(address);
    const home = middleware(request('/', headers));
    assert.equal(home.headers.get('x-middleware-next'), '1');
    assert.equal(home.headers.get('cache-control'), 'private, no-store');
    assert.equal(home.headers.get('set-cookie'), null);
    assert.equal(unlockForm(request('/unlock', headers)).headers.get('location'), origin + '/');
    assert.equal(middleware(request('/api/voice/session', { ...headers, origin }, 'POST')).headers.get('x-middleware-next'), '1');
    assert.equal(requireKioskRequest(request('/api/voice/session', { ...headers, origin }, 'POST'), true), null);
    assert.equal(requireKioskRequest(request('/api/voice/session', headers, 'POST'), true)?.status, 403);
    assert.equal(requireKioskRequest(request('/api/voice/session', { ...headers, origin: 'https://another.test' }, 'POST'), true)?.status, 403);
  }

  for (const headers of [
    {}, vercelIp('198.51.100.43'), vercelIp(`${ipv4}, 198.51.100.43`), vercelIp('100.64.0.2'),
    { 'x-forwarded-for': ipv4, 'x-real-ip': ipv4 },
  ] as HeadersInit[]) {
    assert.equal(middleware(request('/', headers)).headers.get('location'), origin + '/unlock');
    assert.equal(middleware(request('/api/kiosk', headers)).status, 401);
    assert.equal(requireKioskRequest(request('/api/kiosk', headers))?.status, 401);
  }

  assert.equal(middleware(request('/?key=synthetic-test-key')).headers.get('location'), origin + '/');
  const trusted = vercelIp(ipv4);
  for (const [name, disabledValue] of [
    ['VERCEL', ''], ['VERCEL_ENV', 'preview'], ['HOME_CONSOLE_BETA_DEPLOYMENT', '1'],
    ['HOME_CONSOLE_GROCERY_DEVELOPMENT', '1'], ['KIOSK_HOME_NETWORK_IPS', ''],
  ]) {
    const original = env[name];
    env[name] = disabledValue;
    assert.equal(middleware(request('/', trusted)).headers.get('location'), origin + '/unlock', name);
    assert.equal(requireKioskRequest(request('/api/kiosk', trusted))?.status, 401, name);
    env[name] = original;
  }
  env.KIOSK_ACCESS_TOKEN = '';
  assert.equal(requireKioskRequest(request('/api/voice/session', { ...trusted, origin }, 'POST'), true)?.status, 503);
});
