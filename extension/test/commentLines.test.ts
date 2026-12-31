import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLines } from '../lib/commentLines.ts';

test('reads the lines a comment was left on from both GitHub layouts', () => {
  assert.deepEqual(parseLines('Comment on line R41'), { side: 'new', startLine: 41, endLine: 41 });
  assert.deepEqual(parseLines('Comment on line L7'), { side: 'old', startLine: 7, endLine: 7 });
  assert.deepEqual(parseLines('Comment on lines R15 to R30'), { side: 'new', startLine: 15, endLine: 30 });
  assert.deepEqual(parseLines('+164 to +168'), { side: 'new', startLine: 164, endLine: 168 });
  assert.deepEqual(parseLines('-9 to -4'), { side: 'old', startLine: 4, endLine: 9 });
});

test('a range over two sides falls back to its last line', () => {
  assert.deepEqual(parseLines('Comment on lines L10 to R14'), { side: 'new', startLine: 14, endLine: 14 });
});

test('anything else has no lines', () => {
  for (const text of ['', 'undefined to undefined', 'Comment on file', 'line up 3 to 4']) assert.equal(parseLines(text), null);
});
