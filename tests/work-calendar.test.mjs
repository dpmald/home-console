import assert from 'node:assert/strict';
import test from 'node:test';
import { openKitchen } from './helpers/kiosk-browser.mjs';

test('phone and wall show work hours and keep the key out of the shortcut generator', async t => {
  const page = await openKitchen(t, { viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(8000);
  const date = '2026-12-14';
  const kitchen = {
    date, lateTonight: [], groceries: [], orders: [], chores: [], conflicts: [], backlog: [],
    events: [{ id: 'a', title: 'Warren — Busy', external_event_id: 'iphone-work:sample:0',
      source_calendar: 'warren_outlook', logistics_type: 'general', assigned_parent: 'warren',
      start_time: date + 'T19:00:00Z', end_time: date + 'T20:30:00Z' }],
    workSync: { syncedAt: date + 'T18:00:00Z', stale: false },
    dinner: { date, chef: 'unclaimed', status: 'unclaimed', unavailable: [] },
  };
  await page.route('**/api/kiosk', route => route.fulfill({ json: kitchen }));
  let requests = 0;
  await page.route('**/api/kiosk/work-key', route => {
    requests++;
    return route.fulfill({ json: { key: 'synthetic-test-key' } });
  });
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.saved = text; } } });
  });
  await page.locator('.hearth-dock').getByRole('button', { name: /Chores & Schedule/ }).tap();
  const trigger = page.getByRole('button', { name: 'Work calendar' });
  assert.equal(await trigger.count(), 0);
  await page.waitForFunction(() => typeof window.onFullyScreenOn === 'function');
  await page.evaluate(() => window.onFullyScreenOn());
  await page.getByText(/Until 3:30 PM/).waitFor();
  await trigger.tap();
  const dialog = page.getByRole('dialog', { name: /work calendar/i });
  await dialog.getByRole('button', { name: 'Done' }).tap();
  await page.setViewportSize({ width: 390, height: 844 });
  await trigger.tap();
  const copy = dialog.getByRole('button', { name: 'Copy shortcut instructions' });
  const box = await copy.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.height >= 44);
  await copy.tap();
  const instructions = await page.evaluate(() => window.saved);
  assert.ok(instructions.includes(new URL(page.url()).origin + '/api/logistics/availability'));
  assert.match(instructions, /Bearer REPLACE_ME/);
  assert.match(instructions, /capturedAt/);
  assert.doesNotMatch(instructions, /synthetic-test-key/);
  await dialog.getByRole('button', { name: 'Set up iPhone key' }).tap();
  assert.equal(requests, 0);
  await dialog.getByRole('button', { name: 'Create new key' }).tap();
  await dialog.getByRole('button', { name: 'Copy key' }).tap();
  assert.equal(await page.evaluate(() => window.saved), 'synthetic-test-key');
  assert.equal(requests, 1);
  await dialog.getByRole('button', { name: 'Done' }).tap();
  kitchen.events = [];
  kitchen.workSync.stale = true;
  await page.evaluate(() => window.onFullyScreenOn());
  await page.getByRole('button', { name: 'Work calendar overdue' }).tap();
  await dialog.getByText(/Busy times are hidden/).waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Copy key' }).count(), 0);
});
