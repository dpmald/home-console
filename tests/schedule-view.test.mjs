import assert from 'node:assert/strict';
import test from 'node:test';
import { openKitchen } from './helpers/kiosk-browser.mjs';

test('Ambient and bottom dock open the same unified Schedule view without chores or placeholders', async (t) => {
  const page = await openKitchen(t, { viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(8000);
  const date = '2026-12-18';
  const kitchen = {
    date,
    lateTonight: [],
    groceries: [],
    orders: [],
    chores: [
      { id: 'c1', chore_title: 'Read', chore_date: date, completed: false, reward_cents: 0 },
    ],
    conflicts: [],
    backlog: [],
    events: [
      {
        id: 'all-day-1',
        title: 'School Spirit Day',
        source_calendar: 'family_google',
        logistics_type: 'general',
        assigned_parent: 'unassigned',
        start_time: `${date}T05:00:00Z`,
        end_time: '2026-12-19T05:00:00Z',
      },
      {
        id: 'timed-1',
        title: 'Winter Concert',
        source_calendar: 'family_google',
        logistics_type: 'general',
        assigned_parent: 'unassigned',
        start_time: `${date}T14:00:00Z`,
        end_time: `${date}T15:30:00Z`,
      },
    ],
    dinner: { date, chef: 'unclaimed', status: 'unclaimed', unavailable: [] },
  };
  await page.route('**/api/kiosk', (route) => route.fulfill({ json: kitchen }));

  await page.waitForFunction(() => typeof window.onFullyScreenOn === 'function');
  await page.evaluate(() => window.onFullyScreenOn());

  // Ambient callout formats all-day events as ALL DAY and omits retired evening placeholders.
  await page.getByText('ALL DAY • School Spirit Day').waitFor();
  assert.doesNotMatch(await page.locator('main').innerText(), /Wind-down 8:30|EVENING ROUTINE|0\/1 Done|12:00 AM • School Spirit Day/i);

  const dock = page.locator('.hearth-dock');
  const scheduleTab = dock.getByRole('button', { name: /^Schedule$/ });
  await scheduleTab.waitFor();
  assert.equal(await dock.getByRole('button', { name: /Chores/ }).count(), 0);

  // Tapping "View Family Schedule" from Ambient opens the single unified Schedule view.
  await page.getByText('View Family Schedule').tap();
  const scheduleRegion = page.getByRole('region', { name: 'Family schedule' });
  await scheduleRegion.waitFor();
  assert.equal(await scheduleTab.getAttribute('aria-current'), 'page');
  await scheduleRegion.getByText('School Spirit Day').waitFor();
  await scheduleRegion.getByText('Winter Concert').waitFor();

  const textFromAmbient = await page.locator('main').innerText();
  assert.doesNotMatch(textFromAmbient, /Wesley.?s Chores|EXPAND DINNER|EXPAND CHORES|EXPAND PANTRY|SAT GATE|FRIDGE BACKLOG/i);

  // Returning to Ambient and opening Schedule from the bottom dock renders the exact same view.
  await dock.getByRole('button', { name: /Ambient/ }).tap();
  await scheduleTab.tap();
  await scheduleRegion.waitFor();
  assert.equal(await page.locator('main').innerText(), textFromAmbient);

  // Filtering to an empty slice offers a one-tap reset back to all events.
  await scheduleRegion.getByRole('button', { name: 'Daniela' }).tap();
  await scheduleRegion.getByText('No calendar events match this filter.').waitFor();
  await scheduleRegion.getByRole('button', { name: 'Show all events' }).tap();
  await scheduleRegion.getByText('Winter Concert').waitFor();
});
