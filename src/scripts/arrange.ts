/**
 * Where elements go in relation to each other: the guides an element sticks to while it is dragged,
 * and lining up or spacing several of them. Only numbers in, numbers out; editor.ts does the rest.
 */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A line to show while dragging: `at` on its own axis, drawn from `from` to `to` along the other. */
export interface Guide {
  axis: 'x' | 'y';
  at: number;
  from: number;
  to: number;
  /** The line belongs to the safe margin, not to an element or the canvas itself. */
  margin?: boolean;
}

/** Middles line up with middles and edges with edges: with every mix of them a drag would stick everywhere. */
type Line = Guide & { middle: boolean };

/** Share of the shorter canvas side kept free at the edges: the margin the agent designs with too. */
const MARGIN = 0.05;

/** The smallest box around all of them. */
export function around(boxes: readonly Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
  };
}

type Axis = 'x' | 'y';
const SIZE = { x: 'width', y: 'height' } as const;
const OTHER = { x: 'y', y: 'x' } as const;

/** Everything there is to stick to on one axis. */
function linesOf(axis: Axis, others: readonly Box[], canvas: { width: number; height: number }): Line[] {
  const across = OTHER[axis];
  const [size, length] = [canvas[SIZE[axis]], canvas[SIZE[across]]];
  const margin = Math.round(Math.min(canvas.width, canvas.height) * MARGIN);
  return [
    ...[0, 0.5, 1].map((share) => ({ axis, at: size * share, from: 0, to: length, middle: share === 0.5 })),
    ...[margin, size - margin].map((at) => ({ axis, at, from: 0, to: length, margin: true, middle: false })),
    ...others.flatMap((b) => [0, 0.5, 1].map((share) => ({ axis, at: b[axis] + b[SIZE[axis]] * share, from: b[across], to: b[across] + b[SIZE[across]], middle: share === 0.5 }))),
  ];
}

/**
 * How far to shift `box` so that one of its `points` (shares of its size: 0 = left/top edge,
 * 0.5 = middle, 1 = right/bottom edge) lands on the nearest line within `reach`; 0 if none is near.
 */
function nearest(axis: Axis, box: Box, points: readonly number[], lines: readonly Line[], reach: number): number {
  let best = Infinity;
  for (const share of points) {
    for (const line of lines) {
      if (line.middle !== (share === 0.5)) continue;
      const shift = line.at - (box[axis] + box[SIZE[axis]] * share);
      if (Math.abs(shift) <= reach && Math.abs(shift) < Math.abs(best) - 1e-6) best = shift;
    }
  }
  return best === Infinity ? 0 : best;
}

/** The lines `box` touches now with one of its `points`, long enough to reach both the box and what it lines up with. */
function touching(axis: Axis, box: Box, points: readonly number[], lines: readonly Line[]): Guide[] {
  const across = OTHER[axis];
  const found = new Map<number, Guide>();
  for (const share of points) {
    const at = box[axis] + box[SIZE[axis]] * share;
    for (const line of lines) {
      if (line.middle !== (share === 0.5) || Math.abs(line.at - at) > 0.51) continue; // positions are saved as whole pixels
      const key = Math.round(line.at);
      const same = found.get(key);
      const reaching = { ...line, from: Math.min(line.from, box[across]), to: Math.max(line.to, box[across] + box[SIZE[across]]) };
      found.set(key, same ? { ...same, from: Math.min(same.from, reaching.from), to: Math.max(same.to, reaching.to), margin: same.margin && line.margin } : reaching);
    }
  }
  return [...found.values()];
}

/** Which sides of the box follow the pointer: all of it (a move), or the edges a handle pulls (-1, 0 or 1 per axis). */
export interface Pull {
  hx: -1 | 0 | 1;
  hy: -1 | 0 | 1;
}

/**
 * Let a dragged box stick to the canvas and `others`: its edges to edges and the margin, its
 * middle to middles. Returns the shift per axis: of the whole box, or with `pull` of the edges being pulled.
 */
export function snap(box: Box, others: readonly Box[], canvas: { width: number; height: number }, reach: number, pull?: Pull): { dx: number; dy: number } {
  const shift = (axis: Axis, side: number | undefined) => {
    if (side === 0) return 0;
    return nearest(axis, box, side === undefined ? [0, 0.5, 1] : [side === -1 ? 0 : 1], linesOf(axis, others, canvas), reach);
  };
  return { dx: shift('x', pull?.hx), dy: shift('y', pull?.hy) };
}

/** The guides to show for a box where it is now. */
export function guidesFor(box: Box, others: readonly Box[], canvas: { width: number; height: number }, pull?: Pull): Guide[] {
  const on = (axis: Axis, side: number | undefined) =>
    side === 0 ? [] : touching(axis, box, side === undefined ? [0, 0.5, 1] : [side === -1 ? 0 : 1], linesOf(axis, others, canvas));
  return [...on('x', pull?.hx), ...on('y', pull?.hy)];
}

export type Arrangement = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom' | 'spread-x' | 'spread-y';

/**
 * What is lined up as one: a box together with everything inside it (a card and its text, a circle
 * and its number), as lists of indexes with the outer box first. Boxes that are all inside a single
 * one are lined up one by one instead: then it is about the inside of that card.
 */
export function unitsOf(boxes: readonly Box[]): number[][] {
  const area = (b: Box) => b.width * b.height;
  const inside = (b: Box, o: Box) => b.x >= o.x - 1 && b.y >= o.y - 1 && b.x + b.width <= o.x + o.width + 1 && b.y + b.height <= o.y + o.height + 1;
  const units: number[][] = [];
  for (const i of boxes.map((_, index) => index).sort((a, b) => area(boxes[b]!) - area(boxes[a]!))) {
    const outer = units.find(([o]) => inside(boxes[i]!, boxes[o!]!));
    if (outer) outer.push(i);
    else units.push([i]);
  }
  return units.length > 1 ? units : boxes.map((_, i) => [i]);
}

/** The new top-left corners that line boxes up with the box around them all, or give them equal gaps (3 or more). */
export function arranged(boxes: readonly Box[], how: Arrangement, whole = around(boxes)): { x: number; y: number }[] {
  const at = boxes.map(({ x, y }) => ({ x, y }));
  if (how === 'spread-x' || how === 'spread-y') {
    if (boxes.length < 3) return at;
    const axis = how === 'spread-x' ? 'x' : 'y';
    const size = SIZE[axis];
    // In reading order by their middles; the first and the last stay where they are.
    const order = boxes.map((_, i) => i).sort((a, b) => boxes[a]![axis] + boxes[a]![size] / 2 - (boxes[b]![axis] + boxes[b]![size] / 2));
    const [first, last] = [boxes[order[0]!]!, boxes[order.at(-1)!]!];
    const between = order.slice(1, -1).reduce((sum, i) => sum + boxes[i]![size], 0);
    const gap = (last[axis] - (first[axis] + first[size]) - between) / (order.length - 1);
    let next = first[axis] + first[size] + gap;
    for (const i of order.slice(1, -1)) {
      at[i]![axis] = Math.round(next);
      next += boxes[i]![size] + gap;
    }
    return at;
  }
  const [axis, share] = ({ left: ['x', 0], center: ['x', 0.5], right: ['x', 1], top: ['y', 0], middle: ['y', 0.5], bottom: ['y', 1] } as const)[how];
  const size = SIZE[axis];
  boxes.forEach((b, i) => (at[i]![axis] = Math.round((whole[axis] + (whole[size] - b[size]) * share) * 100) / 100));
  return at;
}
