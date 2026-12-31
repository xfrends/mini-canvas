/**
 * Turned elements. An element's box (x, y, width, height) is where it would be if it were not
 * turned; `rotation` turns it around the middle of that box, in degrees clockwise.
 */
interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Turnable = Box & { type?: string; rotation?: number };

/** A clip is played by the browser and ffmpeg, upright; a connector goes where its two elements are. */
export const canTurn = (el: { type?: string }): boolean => el.type !== 'video' && el.type !== 'connector';

/** How far an element is turned: -180..180 degrees, 0 = upright. */
export function turnOf(el: { type?: string; rotation?: number }): number {
  return el.rotation && canTurn(el) ? normalTurn(el.rotation) : 0;
}

/** The same direction as an angle over -180 up to 180, in tenths of a degree. */
export function normalTurn(degrees: number): number {
  const turn = (((degrees % 360) + 540) % 360) - 180;
  return Math.round((turn === -180 ? 180 : turn) * 10) / 10 || 0;
}

/** A point (or, around 0,0, a distance) turned clockwise. */
export function turnPoint(x: number, y: number, degrees: number, cx = 0, cy = 0): { x: number; y: number } {
  if (degrees === 0) return { x, y };
  const angle = (degrees * Math.PI) / 180;
  const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
  return { x: cx + (x - cx) * cos - (y - cy) * sin, y: cy + (x - cx) * sin + (y - cy) * cos };
}

/** Where a point of the canvas is on the element before it was turned: to compare it with its box. */
export const unturned = (el: Turnable, x: number, y: number) => turnPoint(x, y, -turnOf(el), el.x + el.width / 2, el.y + el.height / 2);

/** The upright box around an element as it is seen. `part` = a part of its box (default: all of it). */
export function turnedBox(el: Turnable, part: Box = el): Box {
  const turn = turnOf(el);
  if (turn === 0) return { x: part.x, y: part.y, width: part.width, height: part.height };
  const middle = turnPoint(part.x + part.width / 2, part.y + part.height / 2, turn, el.x + el.width / 2, el.y + el.height / 2);
  const angle = (turn * Math.PI) / 180;
  const [sin, cos] = [Math.abs(Math.sin(angle)), Math.abs(Math.cos(angle))];
  const width = part.width * cos + part.height * sin;
  const height = part.width * sin + part.height * cos;
  return { x: middle.x - width / 2, y: middle.y - height / 2, width, height };
}

/** The SVG `transform` that turns something around the middle of a box. */
export const turnTransform = (box: Box, degrees: number): string => `rotate(${degrees} ${box.x + box.width / 2} ${box.y + box.height / 2})`;
