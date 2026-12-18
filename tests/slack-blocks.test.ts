import assert from 'node:assert/strict';
import test from 'node:test';
import { dinnerBlocks, dinnerLine } from '../lib/slack/blocks';
import type { DinnerRow, KitchenState } from '../lib/types';

function makeDinner(overrides: Partial<DinnerRow> = {}): DinnerRow {
  return {
    date: '2026-12-18',
    chef: 'unclaimed',
    recipe_name: null,
    linked_backlog_id: null,
    status: 'unclaimed',
    unavailable: [],
    claimed_via: null,
    ...overrides,
  };
}

function makeState(dinner: DinnerRow): KitchenState {
  return {
    date: dinner.date,
    dinner,
    events: [],
    backlog: [],
    chores: [],
    groceries: [],
    conflicts: [],
    lateTonight: [],
    orders: [],
  };
}

test('dinnerLine uses parent-specific cooking emojis for Daniela and Warren', () => {
  assert.equal(
    dinnerLine(makeDinner({ chef: 'daniela', status: 'planned' })),
    '👩‍🍳💕 *Daniela* is cooking tonight.',
  );
  assert.equal(
    dinnerLine(makeDinner({ chef: 'warren', status: 'planned', recipe_name: 'Tacos' })),
    '👨‍🍳☠️ *Warren* is cooking *Tacos*.',
  );
  assert.equal(
    dinnerLine(makeDinner({ chef: 'daniela', status: 'cooked', recipe_name: 'Pasta' })),
    '✅ *Daniela* cooked *Pasta*.',
  );
  assert.equal(
    dinnerLine(makeDinner({ chef: 'takeout', status: 'planned' })),
    '🥡 Takeout / fend for yourselves tonight.',
  );
});

test('dinnerBlocks uses Slack shortcodes in cooking buttons without raw ZWJ sequences', () => {
  const blocks = dinnerBlocks(makeState(makeDinner({ chef: 'daniela', status: 'planned' })));
  const actions = blocks.find((b) => b.block_id === 'dinner_actions') as
    | { elements: Array<{ action_id: string; style?: string; text: { type: string; text: string; emoji?: boolean } }> }
    | undefined;
  assert.ok(actions, 'expected dinner_actions block');

  const danielaBtn = actions.elements.find((e) => e.action_id === 'dinner_claim:daniela');
  const warrenBtn = actions.elements.find((e) => e.action_id === 'dinner_claim:warren');
  assert.ok(danielaBtn, 'expected Daniela button');
  assert.ok(warrenBtn, 'expected Warren button');

  assert.equal(danielaBtn.text.type, 'plain_text');
  assert.equal(danielaBtn.text.emoji, true);
  assert.equal(danielaBtn.text.text, ":female-cook: :two_hearts: Daniela's cooking");
  assert.equal(danielaBtn.style, 'primary');

  assert.equal(warrenBtn.text.type, 'plain_text');
  assert.equal(warrenBtn.text.emoji, true);
  assert.equal(warrenBtn.text.text, ":male-cook: :skull_and_crossbones: Warren's cooking");
  assert.equal(warrenBtn.style, undefined);

  // Guard against raw ZWJ sequences in button labels, which Slack iOS splits into separate icons.
  assert.doesNotMatch(danielaBtn.text.text, /\u200d/);
  assert.doesNotMatch(warrenBtn.text.text, /\u200d/);
});
