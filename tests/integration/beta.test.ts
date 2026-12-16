import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync, fork } from 'node:child_process';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { checkGroceryFlow } from '../../scripts/grocery-ui-smoke';

test('disposable Beta kitchen', { timeout: 240000 }, async t => {
  const database = new URL(process.env.HOME_CONSOLE_PR_DATABASE_URL || '');
  assert.equal(database.host, '127.0.0.1:55442');
  assert.equal(database.pathname, '/home_console_pr_test');
  assert.equal(database.href, process.env.HOME_CONSOLE_GROCERY_DEV_DATABASE_URL);
  const deviceKey = process.env.KIOSK_ACCESS_TOKEN!;
  const server = fork('tests/integration/server.mjs', { execArgv: [], silent: false });
  const exited = once(server, 'exit');
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) server.kill();
    await exited;
  });
  const origin = await Promise.race([
    once(server, 'message').then(([value]) => String(value)),
    exited.then(() => { throw new Error('Beta test server exited before startup'); }),
  ]);

  await t.test('Beta screens and API boundaries', () => {
    execFileSync(process.execPath, ['scripts/beta-http-check.mjs', new URL(origin).port], {
      stdio: 'inherit', env: { ...process.env, HOME_CONSOLE_PR_DEVICE_KEY: deviceKey },
    });
  });

  await t.test('the grocery screen accepts a typed item and refreshes verified cart results automatically', async t => {
    const browser = await chromium.launch({ channel: 'chrome' });
    t.after(() => browser.close());
    const page = await browser.newPage({ hasTouch: true, viewport: { width: 1920, height: 1080 } });
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    assert.equal((await page.goto(origin + '/beta/groceries?key=' + deviceKey))?.status(), 200);
    await page.getByLabel('Item name').fill('Synthetic household turkey');
    await page.getByLabel('Quantity', { exact: true }).fill('1');
    await page.getByRole('button', { name: 'Add to shared list' }).tap();
    await page.getByRole('listitem').filter({ hasText: 'Synthetic household turkey' }).getByText('Pending').waitFor();

    await checkGroceryFlow(origin, deviceKey, process.env.HOME_CONSOLE_GROCERY_AGENT_KEY!);
    const verified = page.getByRole('listitem').filter({ hasText: 'SIMULATED-MILK' });
    // The display shows the matched product name, package and count, while IDs stay internal.
    await page.getByText(/Morton Williams Supermarket.*Synthetic milk \(1 carton\) × 2/).waitFor({ timeout: 20000 });
    assert.equal(await verified.count(), 0);
  });

  await t.test('a touch claim keeps the same cook and recipe after a page reload', async t => {
    const browser = await chromium.launch({ channel: 'chrome' });
    t.after(() => browser.close());
    const page = await browser.newPage({ hasTouch: true, viewport: { width: 1280, height: 720 } });
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const login = await page.goto(origin + '/beta?key=' + deviceKey);
    assert.equal(login?.status(), 200);
    const state = async () => {
      const response = await page.request.get(origin + '/api/kiosk');
      assert.equal(response.status(), 200);
      return (await response.json()).dinner;
    };
    assert.equal((await state()).chef, 'unclaimed');
    await page.getByRole('button', { name: /Dinner Hub/ }).last().tap();
    await page.getByRole('button', { name: /Warren.s cooking/i }).tap();
    const meal = 'Synthetic dinner for the reload test';
    await page.getByPlaceholder(/Charcuterie Board/).fill(meal);
    const saved = page.waitForResponse(r => r.url() === origin + '/api/kiosk' && r.request().method() === 'POST');
    await page.getByRole('button', { name: /Open Step-by-Step Recipe/ }).tap();
    const response = await saved;
    assert.equal(response.status(), 200, 'claim must be accepted by the API');
    assert.equal((await response.json()).dinner.chef, 'warren');
    assert.equal((await page.reload())?.status(), 200);
    await page.getByText('WARREN LEAD', { exact: true }).waitFor();
    await page.getByText(meal, { exact: true }).first().waitFor();
    const dinner = await state();
    assert.equal(dinner.chef, 'warren');
    assert.equal(dinner.recipe_name, meal);
    assert.equal(dinner.status, 'planned');
    assert.equal(dinner.claimed_via, 'kiosk');
  });

  await t.test('a held proposal adds nothing and a repeated approval adds the recipe only once', async () => {
    const { proposeCart, decideProposal } = await import('../../lib/cart');
    const { listBacklog } = await import('../../lib/domain');
    const input = { recipes: [{ name: 'Synthetic soup', ingredients: [{ name: 'carrot' }] }],
      include_household_requests: false };
    const held = (await proposeCart(input)).proposal;
    assert.equal(held.status, 'pending');
    assert.equal((await decideProposal(held.id, false, 'fixture')).status, 'rejected');
    assert.equal((await decideProposal(held.id, true, 'fixture')).status, 'rejected');
    assert.deepEqual(await listBacklog(), []);
    const next = (await proposeCart(input)).proposal;
    for (let i = 0; i < 2; i++) assert.equal((await decideProposal(next.id, true, 'fixture')).status, 'approved');
    assert.deepEqual((await listBacklog()).map(row => row.recipe_or_item_name), [input.recipes[0].name]);
  });

  await t.test('voice confirms saved chores and respects payout reconciliation', async () => {
    const { executeVoiceTool } = await import('../../lib/voice/execute');
    const { db, unwrap } = await import('../../lib/supabase/server');
    const { todayISO } = await import('../../lib/time');
    const chore = unwrap<{ id: string }>(await db().from('wesley_chores').insert({
      chore_date: todayISO(), chore_title: 'Synthetic voice chore', reward_cents: 25,
    }).select('id').single(), 'insert test chore');
    const setDone = (done: boolean) => executeVoiceTool('set_chore_done', { chore: chore.id, done });
    assert.equal(((await setDone(true)).result as { ok: boolean }).ok, true);
    const { greenlightSummary, choreReviewKey, markGreenlightVerified } = await import('../../lib/domain');
    const snapshot = await greenlightSummary(todayISO(), todayISO());
    assert.equal(await markGreenlightVerified(snapshot.start, snapshot.end, choreReviewKey(snapshot)), true);
    assert.equal(((await setDone(false)).result as { ok: boolean }).ok, false);
    const saved = unwrap<{ completed: boolean }>(await db().from('wesley_chores').select('completed')
      .eq('id', chore.id).single(), 'read test chore');
    assert.equal(saved.completed, true);
  });

  await t.test('a voice follow-up selects a saved meal and a fresh board read confirms the assignment', async () => {
    const { executeVoiceTool } = await import('../../lib/voice/execute');
    for (const name of ['Synthetic green curry', 'Synthetic red curry']) {
      const receipt = await executeVoiceTool('add_fridge_item', { name, location: 'freezer' });
      assert.deepEqual(receipt.result, { ok: true, added: name });
    }
    const board = async () => {
      const response = await fetch(origin + '/api/kiosk', { headers: { Authorization: 'Bearer ' + deviceKey } });
      assert.equal(response.status, 200);
      return response.json();
    };
    const previous = (await board()).dinner;
    const ambiguous = await executeVoiceTool('plan_fridge_meal', { item: 'curry', chef: 'daniela' });
    const clarification = ambiguous.result as { ok: boolean; needs_clarification: boolean; choices: { ref: string; label: string }[] };
    assert.equal(clarification.ok, false);
    assert.equal(clarification.needs_clarification, true);
    assert.deepEqual((await board()).dinner, previous);
    const selected = clarification.choices.find((c) => c.label.startsWith('Synthetic red curry'));
    assert.ok(selected);
    const receipt = await executeVoiceTool('plan_fridge_meal', { item: selected.ref, chef: 'daniela' });
    assert.equal((receipt.result as { ok: boolean }).ok, true);
    const saved = (await board()).dinner;
    assert.equal(saved.recipe_name, 'Synthetic red curry');
    assert.equal(saved.linked_backlog_id, selected.ref);
    assert.equal(saved.chef, 'daniela');
    assert.equal(saved.claimed_via, 'voice');

    const { setNotTonight, claimDinner } = await import('../../lib/domain');
    const { needsDinnerOwner } = await import('../../lib/family');
    await setNotTonight(saved.date, 'daniela', true, 'kiosk');
    const open = (await board()).dinner;
    assert.equal(needsDinnerOwner(open), true);
    assert.equal(open.linked_backlog_id, selected.ref);
    await claimDinner(saved.date, 'warren', 'kiosk');
    const reclaimed = (await board()).dinner;
    assert.equal(reclaimed.chef, 'warren');
    assert.equal(reclaimed.recipe_name, saved.recipe_name);
    assert.equal(reclaimed.linked_backlog_id, selected.ref);
  });

  await t.test('concurrent pickup claims only give one parent the assignment', async () => {
    const { assignLogistics } = await import('../../lib/domain');
    const { db, unwrap } = await import('../../lib/supabase/server');
    const { todayISO } = await import('../../lib/time');
    const start = new Date(Date.now() + 15 * 60_000);
    const row = unwrap<{ id: string }>(await db().from('family_logistics').insert({
      external_event_id: 'synthetic-pickup', source_calendar: 'family_google', title: 'Synthetic pickup',
      start_time: start.toISOString(), end_time: new Date(start.getTime() + 15 * 60_000).toISOString(),
      logistics_type: 'pickup', assigned_parent: 'unassigned',
    }).select('id').single(), 'insert test pickup');
    const parents = ['warren', 'daniela'] as const;
    const results = await Promise.all(parents.map(parent => assignLogistics(row.id, parent, todayISO(start))));
    assert.equal(results.filter(Boolean).length, 1);
    const saved = unwrap<{ assigned_parent: string }>(await db().from('family_logistics').select('assigned_parent')
      .eq('id', row.id).single(), 'read pickup');
    assert.equal(saved.assigned_parent, parents[results.indexOf(true)]);
  });

  await t.test('phone snapshots replace only staged iPhone rows in Postgres', async () => {
    const { db, unwrap } = await import('../../lib/supabase/server');
    const { authorizedWorkPhone, pairWorkPhone, parseWorkSnapshot, saveWorkSnapshot } = await import('../../lib/work-availability');
    const key = await pairWorkPhone();
    assert.ok(await authorizedWorkPhone(new Request('http://localhost', { headers: { authorization: 'Bearer ' + key } })));
    const time = (minute: number) => new Date(Date.UTC(2026, 2, 9, 17, minute)).toISOString();
    const publish = (minute: number, busy: string) => {
      const capturedAt = time(minute);
      const data = parseWorkSnapshot({ capturedAt, busy }, Date.parse(capturedAt));
      assert.ok(data);
      return saveWorkSnapshot(data);
    };
    const rows = async () => unwrap<{ title: string; start_time: string }[]>(await db().from('family_logistics')
      .select('title,start_time').like('external_event_id', 'iphone-work:%'), 'read phone blocks');
    assert.ok(await publish(0, time(30) + '|' + time(40)));
    assert.ok(await publish(1, time(40) + '|' + time(50)));
    assert.equal(await publish(0, 'EMPTY'), false);
    const moved = await rows();
    assert.equal(moved.length, 1);
    assert.equal(moved[0].title, 'Warren — Busy');
    assert.equal(Date.parse(moved[0].start_time), Date.parse(time(40)));
    assert.ok(await publish(2, 'EMPTY'));
    assert.deepEqual(await rows(), []);
    assert.ok(unwrap(await db().from('family_logistics').select('id')
      .eq('external_event_id', 'synthetic-pickup').single(), 'other feed preserved'));
  });
});
