// Unit tests for the composer "+" menu (src/main/composer-menu.ts):
// every menu item must map to a real OpenBuddy function. A menu entry
// with no underlying feature (templates, presentations) is a dead
// entry and must never ship. v0.2.26: "Create image" is now real —
// the image_generate tool exists, so it is a wired action.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPOSER_MENU_ACTION_DESCRIPTIONS,
  COMPOSER_MENU_ITEMS,
} from '../../dist/main/composer-menu.js';

// The actions ChatView wires in runMenuAction. If this list changes, the
// wiring must change with it — that is the point of the test.
const WIRED_ACTIONS = ['upload', 'camera', 'web-search', 'email', 'calendar', 'image'];

test('composer-menu: every item maps to a wired action (no dead entries)', () => {
  const ids = COMPOSER_MENU_ITEMS.map((i) => i.id);
  assert.deepEqual([...ids].sort(), [...WIRED_ACTIONS].sort());
  for (const item of COMPOSER_MENU_ITEMS) {
    assert.equal(typeof COMPOSER_MENU_ACTION_DESCRIPTIONS[item.id], 'string');
    assert.ok(COMPOSER_MENU_ACTION_DESCRIPTIONS[item.id].length > 0);
  }
});

test('composer-menu: labels are unique, non-empty, and name no missing feature', () => {
  const labels = COMPOSER_MENU_ITEMS.map((i) => i.label);
  assert.equal(new Set(labels).size, labels.length);
  for (const label of labels) assert.ok(label.trim().length > 0);
  // Features OpenBuddy does not have must never appear in the menu.
  const forbidden = ['template', 'presentation', 'pdf'];
  for (const label of labels) {
    for (const word of forbidden) {
      assert.equal(label.toLowerCase().includes(word), false, `"${label}" must not promise ${word}`);
    }
  }
});
