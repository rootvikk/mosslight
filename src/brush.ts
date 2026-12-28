import { PAL } from './palette.ts';
import type { Rng } from './rng.ts';
import type { Vec2 } from './types.ts';

export const TAU = Math.PI * 2;

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// A closed loop of jittered points around an ellipse — the base of every
// organic shape in the scene (bushes, rocks, patches, pools).
export function blobPoints(
  rng: Rng,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  wobble = 0.16,
  count = 12
): Vec2[] {
  const pts: Vec2[] = [];
  const phase = rng.range(0, TAU);
  for (let i = 0; i < count; i++) {
    const a = phase + (i / count) * TAU;
    const k = 1 + rng.range(-wobble, wobble);
    pts.push({ x: cx + Math.cos(a) * rx * k, y: cy + Math.sin(a) * ry * k });
  }
  return pts;
}

// Smooth closed curve through points (quadratic through midpoints).
// This is what turns jittered polygons into hand-drawn blobs.
export function closedPath(pts: Vec2[]): Path2D {
  const p = new Path2D();
  const n = pts.length;
  const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const start = mid(pts[n - 1], pts[0]);
  p.moveTo(start.x, start.y);
  for (let i = 0; i < n; i++) {
    const cur = pts[i];
    const nxt = pts[(i + 1) % n];
    const m = mid(cur, nxt);
    p.quadraticCurveTo(cur.x, cur.y, m.x, m.y);
  }
  p.closePath();
  return p;
}

export function polyPath(pts: Vec2[], close = true): Path2D {
  const p = new Path2D();
  pts.forEach((pt, i) => (i ? p.lineTo(pt.x, pt.y) : p.moveTo(pt.x, pt.y)));
  if (close) p.closePath();
  return p;
}

// A tapered grass blade / stem. `bend` pushes the control point sideways so
// the blade curves like it was flicked with a brush.
export function blade(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  bend: number,
  width: number,
  color: string,
  alpha = 1
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.quadraticCurveTo((x1 + x2) / 2 + bend, (y1 + y2) / 2, x2, y2);
  ctx.stroke();
  ctx.restore();
}

// Small tuft of blades growing from (x, y). Used both baked into the terrain
// and inside prop sprites.
export function tuft(
  ctx: CanvasRenderingContext2D,
  rng: Rng,
  x: number,
  y: number,
  size: number,
  color: string,
  alpha = 0.85
): void {
  const n = rng.int(2, 4);
  for (let i = 0; i < n; i++) {
    const lean = rng.range(-0.55, 0.55) * size;
    const len = size * rng.range(0.65, 1.1);
    blade(
      ctx,
      x + rng.range(-size * 0.25, size * 0.25),
      y,
      x + lean,
      y - len,
      lean * 0.5,
      Math.max(1, size * 0.11),
      color,
      alpha
    );
  }
}

// Soft contact shadow blob under a prop.
export function softShadow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  alpha = 0.15
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = '#5f6b38';
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
  ctx.restore();
}

// Paper-grain tile (grey noise) used as an overlay across the whole frame.
export function makeGrainCanvas(rng: Rng, size = 512): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const img = g.createImageData(size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 128 + (rng.next() - 0.5) * 54;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);

  // a few long paper fibres
  g.globalAlpha = 0.08;
  g.strokeStyle = '#ffffff';
  g.lineWidth = 1;
  for (let i = 0; i < 26; i++) {
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + rng.range(-70, 70), y + rng.range(-18, 18));
    g.stroke();
  }
  return c;
}

export function ink(
  ctx: CanvasRenderingContext2D,
  path: Path2D,
  color: string = PAL.ink,
  width = 3,
  alpha = 1
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke(path);
  ctx.restore();
}
