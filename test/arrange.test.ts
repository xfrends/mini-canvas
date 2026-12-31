/** The guides an element sticks to while it is dragged, and lining up several. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { around, arranged, guidesFor, snap, unitsOf, type Box } from '../src/scripts/arrange.ts';

const canvas = { width: 1000, height: 800 }; // margin: 40
const box = (x: number, y: number, width: number, height: number): Box => ({ x, y, width, height });
const none = { dx: 0, dy: 0 };

test('a dragged box sticks to the canvas, its margin and other boxes', () => {
  assert.deepEqual(snap(box(4, 200, 100, 50), [], canvas, 6), { dx: -4, dy: 0 }, 'edge');
  assert.deepEqual(snap(box(453, 372, 100, 50), [], canvas, 6), { dx: -3, dy: 3 }, 'middle');
  assert.deepEqual(snap(box(37, 300, 100, 50), [], canvas, 6), { dx: 3, dy: 0 }, 'margin');
  const other = box(300, 100, 200, 60);
  assert.deepEqual(snap(box(297, 200, 90, 50), [other], canvas, 6), { dx: 3, dy: 0 }, 'left edges');
  assert.deepEqual(snap(box(357, 200, 90, 50), [other], canvas, 6), { dx: -2, dy: 0 }, 'middles');
  assert.deepEqual(snap(box(503, 163, 90, 50), [other], canvas, 6), { dx: -3, dy: -3 }, 'against its corner');
  assert.deepEqual(snap(box(290, 200, 90, 50), [other], canvas, 6), none, 'too far');
  assert.deepEqual(snap(box(397, 200, 90, 50), [other], canvas, 6), none, 'an edge does not stick to a middle');
});

test('while resizing only the edge that is pulled sticks', () => {
  const other = box(300, 100, 200, 60);
  assert.deepEqual(snap(box(100, 300, 197, 97), [other], canvas, 6, { hx: 1, hy: 0 }), { dx: 3, dy: 0 });
  assert.deepEqual(snap(box(297, 300, 80, 97), [other], canvas, 6, { hx: 1, hy: 1 }), none);
});

test('the guides reach from the box to what it lines up with', () => {
  const [guide, ...rest] = guidesFor(box(300, 400, 90, 50), [box(300, 100, 200, 60)], canvas);
  assert.equal(rest.length, 0);
  assert.deepEqual([guide!.axis, guide!.at, guide!.from, guide!.to], ['x', 300, 100, 450]);
  assert.deepEqual(guidesFor(box(310, 400, 90, 50), [box(300, 100, 200, 60)], canvas), []);
});

test('a card and what is inside it are lined up as one', () => {
  const [title, card, icon, other] = [box(120, 120, 80, 20), box(100, 100, 200, 100), box(120, 150, 30, 30), box(400, 130, 200, 100)];
  assert.deepEqual(unitsOf([title, card, icon, other]).map((unit) => unit.toSorted()), [[0, 1, 2], [3]]);
  assert.deepEqual(unitsOf([title, card, icon]), [[0], [1], [2]], 'one card: its inside is lined up');
});

test('lining up and equal spacing', () => {
  const boxes = [box(100, 100, 100, 40), box(250, 130, 50, 60), box(500, 90, 200, 20)];
  assert.deepEqual(around(boxes), box(100, 90, 600, 100));
  const x = (how: Parameters<typeof arranged>[1]) => arranged(boxes, how).map((at) => at.x);
  const y = (how: Parameters<typeof arranged>[1]) => arranged(boxes, how).map((at) => at.y);
  assert.deepEqual(x('left'), [100, 100, 100]);
  assert.deepEqual(x('right'), [600, 650, 500]);
  assert.deepEqual(x('center'), [350, 375, 300]);
  assert.deepEqual(y('middle'), [120, 110, 130]);
  assert.deepEqual(y('left'), [100, 130, 90], 'the other axis stays');
  assert.deepEqual(x('spread-x'), [100, 325, 500], 'gaps of 125 on both sides');
  assert.deepEqual(arranged(boxes.slice(0, 2), 'spread-x').map((at) => at.x), [100, 250], 'needs three');
});
