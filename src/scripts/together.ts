/**
 * Resizing and turning several elements (a group, or a selection) as if they were one picture:
 * everything keeps its place, proportions and thickness relative to the rest.
 */
import type { Box } from './arrange.ts';
import type { CanvasElement } from './render.ts';
import { normalTurn, turnOf, turnPoint } from './turn.ts';

type Size = { width: number; height: number };
const MIN = 10;
const round = (n: number) => Math.round(n * 100) / 100;

/** How much larger pulling a corner of `frame` by (dx, dy) makes it; it stays on the canvas. */
export function scaleBy(frame: Box, corner: { hx: number; hy: number }, dx: number, dy: number, canvas: Size): number {
  const { x, y, width: w, height: h } = frame;
  const wanted = ((w + corner.hx * dx) * w + (h + corner.hy * dy) * h) / (w * w + h * h);
  const roomX = corner.hx > 0 ? canvas.width - x : x + w;
  const roomY = corner.hy > 0 ? canvas.height - y : y + h;
  const most = Math.max(1, Math.min(roomX / w, roomY / h));
  const least = Math.min(1, MIN / Math.min(w, h));
  return Math.min(most, Math.max(least, wanted));
}

/** Elements `scale` times as large, seen from the point (ax, ay), which stays where it is. */
export function scaledTogether(elements: CanvasElement[], scale: number, ax: number, ay: number, canvas: Size): CanvasElement[] {
  return elements.map((el) => {
    const box = { x: round(ax + (el.x - ax) * scale), y: round(ay + (el.y - ay) * scale), width: round(el.width * scale), height: round(el.height * scale) };
    if (turnOf(el) === 0) {
      // Rounding must not push an edge off the canvas.
      box.x = Math.max(0, box.x);
      box.y = Math.max(0, box.y);
      box.width = Math.min(box.width, canvas.width - box.x);
      box.height = Math.min(box.height, canvas.height - box.y);
    }
    const { glow, shadow, corners } = el.effects ?? {};
    return {
      ...el,
      ...box,
      radius: round(el.radius * scale),
      strokeWidth: round(Math.min(200, Math.max(0.5, el.strokeWidth * scale))),
      ...(el.borderWidth ? { borderWidth: round(Math.min(200, el.borderWidth * scale)) } : {}),
      ...(el.keyframes?.length ? { keyframes: el.keyframes.map((key) => ({ ...key, ...(key.dx === undefined ? {} : { dx: round(key.dx * scale) }), ...(key.dy === undefined ? {} : { dy: round(key.dy * scale) }) })) } : {}),
      ...(el.effects
        ? {
            effects: {
              ...(glow ? { glow: { ...glow, reach: round(glow.reach * scale) } } : {}),
              ...(shadow ? { shadow: { ...shadow, blur: round(shadow.blur * scale) } } : {}),
              ...(corners ? { corners: { ...corners, stroke: round(corners.stroke * scale), gap: round(corners.gap * scale) } } : {}),
            },
          }
        : {}),
    };
  });
}

/** Elements turned by `degrees` around the middle of `frame`. */
export function turnedTogether(elements: CanvasElement[], frame: Box, degrees: number): CanvasElement[] {
  const [cx, cy] = [frame.x + frame.width / 2, frame.y + frame.height / 2];
  return elements.map((el) => {
    const middle = turnPoint(el.x + el.width / 2, el.y + el.height / 2, degrees, cx, cy);
    return { ...el, x: round(middle.x - el.width / 2), y: round(middle.y - el.height / 2), rotation: normalTurn(turnOf(el) + degrees) };
  });
}
