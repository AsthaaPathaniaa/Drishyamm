/**
 * The last resort must be the rung that adapts, not the one that cannot.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { hlsRungQuality } from './ladder.js';

test('a hand-off from a faster rung asks for the master playlist', () => {
  // THE DEFECT: 'high' means the backend never starts the sub path, so there is
  // no master playlist and the fallback rung has no bitrate adaptation at all.
  assert.equal(hlsRungQuality('high', true), 'auto');
});

test('a surface that asked for HLS directly keeps the quality it asked for', () => {
  // Not a hand-off: /live-hls and quality='low' tiles chose HLS on purpose, and
  // 'low' in particular must stay low -- it is what keeps a grid tile off the
  // camera's main channel.
  assert.equal(hlsRungQuality('high', false), 'high');
  assert.equal(hlsRungQuality('low', false), 'low');
  assert.equal(hlsRungQuality('low', true), 'low');
  assert.equal(hlsRungQuality('auto', false), 'auto');
  assert.equal(hlsRungQuality('auto', true), 'auto');
});
