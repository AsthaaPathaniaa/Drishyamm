import test from 'node:test';
import assert from 'node:assert/strict';
import { WATCH_LEVEL_VALUES, alertWatchName, isWatchlistLevel } from './watch-level.js';

test('the levels are exactly the three the backend accepts', () => {
  assert.deepEqual(WATCH_LEVEL_VALUES, ['none', 'watchlist', 'blacklist']);
});

test('a watchlist alert is called Watchlist', () => {
  assert.equal(alertWatchName('watchlist'), 'Watchlist');
  assert.equal(alertWatchName('WATCHLIST'), 'Watchlist');
  assert.equal(isWatchlistLevel('watchlist'), true);
});

test('a blacklist alert is called Blacklist', () => {
  assert.equal(alertWatchName('blacklist'), 'Blacklist');
  assert.equal(isWatchlistLevel('blacklist'), false);
});

test('an alert with NO level stays Blacklist, so old alerts are not softened', () => {
  for (const level of [null, undefined, '', 'none', 'rubbish', 0, false]) {
    assert.equal(alertWatchName(level), 'Blacklist', `level ${String(level)}`);
    assert.equal(isWatchlistLevel(level), false);
  }
});
