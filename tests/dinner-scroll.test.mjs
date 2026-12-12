import assert from 'node:assert/strict';
import test from 'node:test';
import { openKitchen } from './helpers/kiosk-browser.mjs';

// Run with npm run test:dinner-scroll, using the offline build and installed Chrome.
test('the kitchen supports Dinner Hub touch navigation and opens shared grocery requests on the configured Beta', async (t) => {
  const page = await openKitchen(t, { viewport: { width: 1280, height: 720 } });
  const origin = new URL(page.url()).origin;
  const touch = await page.context().newCDPSession(page);
  async function swipeUp(panel, inset = 12) {
    const box = await panel.boundingBox();
    const x = box.x + inset;
    const y = box.y + box.height * 0.8;
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let step = 1; step <= 8; step++) {
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ x, y: y - box.height * 0.55 * step / 8 }],
      });
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForFunction(el => el.scrollTop > 0, await panel.elementHandle());
  }
  const top = panel => panel.evaluate(el => el.scrollTop);
  const dock = page.locator('.hearth-dock');
  const guide = page.getByRole('region', { name: 'Dinner guide' });
  const rail = page.getByRole('complementary', { name: 'Dinner shortcuts' });

  await page.getByRole('button', { name: /Dinner Hub/ }).last().tap();
  const listLink = page.getByRole('link', { name: 'Shared grocery list' });
  const expectedListUrl = 'https://beta.example.test/beta/groceries';
  assert.equal(await rail.getByRole('link', { name: 'Shared grocery list' }).getAttribute('href'), expectedListUrl);
  const dockY = (await dock.boundingBox()).y;
  await swipeUp(guide);
  assert.equal(await top(rail), 0);
  await swipeUp(rail);
  assert.equal((await dock.boundingBox()).y, dockY);

  await guide.getByRole('button', { name: /Warren.s cooking/i }).tap();
  const openRecipe = guide.getByRole('button', { name: /Open Step-by-Step Recipe/i });
  await openRecipe.waitFor();
  assert.equal(await top(guide), 0);
  await swipeUp(guide);
  await openRecipe.tap();
  const tips = guide.getByRole('button', { name: /Tips & Photo View/i });
  await tips.waitFor();
  assert.equal(await top(guide), 0);
  await swipeUp(guide);
  await swipeUp(guide);
  await page.waitForFunction(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 1, await guide.elementHandle());
  const lists = guide.locator('div[style*="overflow-y: auto"]');
  assert.equal(await lists.count(), 2);
  for (const list of await lists.all()) {
    await swipeUp(list, 45);
  }
  await tips.tap();
  await guide.getByRole('button', { name: /Step-by-Step Guide/i }).waitFor();
  assert.equal(await top(guide), 0);
  await swipeUp(guide);
  assert.equal((await dock.boundingBox()).y, dockY);

  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(origin);
  await dock.getByRole('button', { name: /Chores & Schedule/ }).tap();
  const pantry = page.getByText(/^Kitchen-only pantry list/);
  const pantryItem = page.getByRole('textbox', { name: 'Kitchen pantry item' });
  assert.equal(await pantryItem.isVisible(), false);
  await pantry.tap();
  assert.equal(await pantryItem.count(), 0);
  assert.equal(await listLink.getAttribute('target'), '_top');
  assert.equal(await listLink.getAttribute('referrerpolicy'), 'no-referrer');
  await page.route(expectedListUrl, route => route.fulfill({ contentType: 'text/html', body: '<h1>Beta grocery fixture</h1>' }));
  await listLink.tap();
  await page.waitForURL(expectedListUrl);

  // Disabling Beta still leaves the regular pantry form usable.
  process.env.HOME_CONSOLE_BETA_URL = 'off';
  await page.goto(origin);
  await dock.getByRole('button', { name: /Chores & Schedule/ }).tap();
  assert.equal(await listLink.count(), 0);
  assert.equal(await pantryItem.isVisible(), true);
});

test('a planned meal still needs a cook until a claim is saved', async (t) => {
  const page = await openKitchen(t, { viewport: { width: 1920, height: 1080 } });
  const guide = page.getByRole('region', { name: 'Dinner guide' });
  const meal = 'Black bean bowls';
  const date = '2026-12-12';
  const kitchen = {
    date, lateTonight: [], groceries: [], orders: [], chores: [],
    events: [{ id: 'one', title: 'School pickup', source_calendar: 'family_google', logistics_type: 'pickup',
      start_time: new Date(Date.now() + 3600000).toISOString(), end_time: new Date(Date.now() + 5400000).toISOString(),
      assigned_parent: 'warren' }],
    conflicts: [{ eventId: 'one', kind: 'clash', message: 'Warren has a meeting during school pickup.' }],
    backlog: [{ id: 'kit', recipe_or_item_name: meal, key_perishables: [], delivery_date: date, location: 'fridge' }],
    dinner: { date, chef: 'unclaimed', status: 'planned', linked_backlog_id: 'kit', recipe_name: meal, unavailable: [] },
  };
  const posts = [];
  await page.route('**/api/kiosk', route => {
    if (route.request().method() === 'POST') {
      const action = route.request().postDataJSON();
      posts.push(action);
      if (posts.length === 1) return route.fulfill({ status: 503, json: {} });
      if (action.type === 'not_tonight') {
        kitchen.dinner.unavailable = [action.parent];
        kitchen.dinner.chef = 'unclaimed';
      } else kitchen.dinner.chef = action.chef;
    }
    return route.fulfill({ json: kitchen });
  });

  // The Cozyla wake callback refreshes the board from the synthetic saved kitchen.
  await page.waitForFunction(() => typeof window.onFullyScreenOn === 'function');
  await page.evaluate(() => window.onFullyScreenOn());
  await page.getByRole('heading', { name: meal }).waitFor();
  await page.locator('.hearth-dock').getByRole('button', { name: /Dinner Hub/ }).tap();
  await guide.getByText('Needs a cook').waitFor();
  assert.doesNotMatch(await page.locator('main').innerText(), /Owner: Daniela|ALL SET|Tonight Claimed/i);

  assert.doesNotMatch(await page.locator('main').innerText(), /Wed: Warren Cooking|wild salmon fillets/i);
  await guide.getByRole('button', { name: 'Daniela cooks' }).tap();
  await page.getByText(/Could not confirm the save/).waitFor();
  assert.ok(await guide.getByText('Needs a cook').isVisible());
  await guide.getByRole('button', { name: 'Warren cooks' }).tap();
  await guide.getByText(/Owner: Warren/).waitFor();
  assert.equal(await page.getByText(/Could not confirm the save/).count(), 0);
  assert.ok(await guide.getByRole('heading', { name: meal }).isVisible());
  await page.locator('.hearth-dock').getByRole('button', { name: /Chores & Schedule/ }).tap();
  await page.getByText('Warren has a meeting during school pickup.').waitFor();
  await page.getByRole('button', { name: 'Warren can’t cook tonight' }).tap();
  await page.getByRole('button', { name: 'Warren can cook again' }).waitFor();
  await page.locator('.hearth-dock').getByRole('button', { name: /Dinner Hub/ }).tap();
  await guide.getByText('Needs a cook').waitFor();
  assert.ok(await guide.getByRole('heading', { name: meal }).isVisible());
  assert.deepEqual(posts, [
    { type: 'claim_dinner', chef: 'daniela' },
    { type: 'claim_dinner', chef: 'warren' },
    { type: 'not_tonight', parent: 'warren', unavailable: true },
  ]);
});
