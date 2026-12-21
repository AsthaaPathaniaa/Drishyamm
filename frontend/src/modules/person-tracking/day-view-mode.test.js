import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CARDS, GRID, DAY_VIEW_KEY, DEFAULT_DAY_VIEW,
  offersViewChoice, readViewMode, writeViewMode,
} from './day-view-mode.js';

/** A store that behaves like localStorage, including the ways it refuses. */
function store(initial = {}, { blocked = false } = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) { if (blocked) throw new Error('blocked'); return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { if (blocked) throw new Error('blocked'); map.set(k, String(v)); },
    read: (k) => (map.has(k) ? map.get(k) : null),
  };
}

test('cards is the default, and it is what an empty store gives', () => {
  assert.equal(DEFAULT_DAY_VIEW, CARDS);
  assert.equal(readViewMode(store()), CARDS);
});

test('a chosen mode is remembered', () => {
  const s = store();
  assert.equal(writeViewMode(GRID, s), true);
  assert.equal(s.read(DAY_VIEW_KEY), GRID);
  assert.equal(readViewMode(s), GRID);
});

test('a value nobody recognises costs the preference and nothing else', () => {
  // Written by a later build, or edited by hand. The page must open on cards,
  // not on a blank layout or an exception.
  assert.equal(readViewMode(store({ [DAY_VIEW_KEY]: 'timeline' })), CARDS);
  assert.equal(readViewMode(store({ [DAY_VIEW_KEY]: '' })), CARDS);
  assert.equal(writeViewMode('timeline', store()), false, 'and it is never written');
});

test('blocked storage is a preference lost, not a page lost', () => {
  // Private mode, or policy. Both calls must answer rather than throw.
  assert.equal(readViewMode(store({}, { blocked: true })), CARDS);
  assert.equal(writeViewMode(GRID, store({}, { blocked: true })), false);
  assert.equal(readViewMode(null), CARDS);
});

test('the switch is offered only when there is something to lay out', () => {
  // A control that changes nothing visible teaches the operator it does
  // nothing, and they stop looking at it when it matters.
  assert.equal(offersViewChoice(0), false);
  assert.equal(offersViewChoice(1), false);
  assert.equal(offersViewChoice(2), true);
  assert.equal(offersViewChoice(undefined), false);
});
