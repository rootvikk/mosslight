import { Assets, Texture } from 'pixi.js';
import { PAL } from './palette.ts';
import { Rng } from './rng.ts';
import { TAU, closedPath, blade, softShadow, tuft } from './brush.ts';
import type { PropType, SpriteAtlas, SpriteFrame } from './types.ts';

// Sprites are pre-rendered once at 2x and uploaded as PixiJS textures.
// Origin is bottom-centre (anchor 0.5, 1), so props depth-sort by base y.

const SS = 2;

function makeSprite(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  tint: string | null
): SpriteFrame {
  const c = document.createElement('canvas');
  c.width = Math.ceil(w * SS);
  c.height = Math.ceil(h * SS);
  const ctx = c.getContext('2d')!;
  ctx.scale(SS, SS);
  ctx.translate(w / 2, h - 2);
  draw(ctx);

  if (tint) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.globalCompositeOperation = 'source-over';
  }
  return { texture: Texture.from(c), w, h, flip: false };
}

const TINTS: readonly (string | null)[] = [
  null,
  'rgba(255, 240, 170, 0.10)',
  'rgba(180, 220, 190, 0.10)',
  'rgba(255, 255, 255, 0.07)',
  'rgba(120, 140, 90, 0.09)',
];

function stroke(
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

/* --------------------------------------------------------- imported props */

interface ImportedSpec {
  src: string;
  w: number;
  h: number;
  flip: boolean;
}

const spriteUrl = (stem: string): string =>
  new URL(`../assets/${stem}-sprite.png`, import.meta.url).href;

const IMPORTED_SPRITES: Record<
  'tree' | 'bush' | 'plant' | 'stone' | 'log' | 'mushroom',
  ImportedSpec[]
> = {
  tree: [
    { src: spriteUrl('tree-type1'), w: 124, h: 152, flip: false },
    { src: spriteUrl('tree-type2'), w: 114, h: 138, flip: false },
    { src: spriteUrl('tree-type3'), w: 138, h: 156, flip: false },
    { src: spriteUrl('tree-type4'), w: 152, h: 167, flip: false },
    { src: spriteUrl('tree-type1'), w: 124, h: 152, flip: true },
    { src: spriteUrl('tree-type2'), w: 114, h: 138, flip: true },
    { src: spriteUrl('tree-type3'), w: 138, h: 156, flip: true },
    { src: spriteUrl('tree-type4'), w: 152, h: 167, flip: true },
  ],
  bush: [
    { src: spriteUrl('bush1'), w: 178, h: 138, flip: false },
    { src: spriteUrl('bush2'), w: 136, h: 99, flip: false },
    { src: spriteUrl('bush3'), w: 196, h: 135, flip: false },
    { src: spriteUrl('bush4'), w: 184, h: 138, flip: false },
    { src: spriteUrl('bush1'), w: 178, h: 138, flip: true },
    { src: spriteUrl('bush2'), w: 136, h: 99, flip: true },
    { src: spriteUrl('bush3'), w: 196, h: 135, flip: true },
    { src: spriteUrl('bush4'), w: 184, h: 138, flip: true },
  ],
  plant: [
    { src: spriteUrl('plant1'), w: 88, h: 93, flip: false },
    { src: spriteUrl('plant2'), w: 106, h: 142, flip: false },
    { src: spriteUrl('plant3'), w: 98, h: 101, flip: false },
    { src: spriteUrl('plant4'), w: 100, h: 101, flip: false },
    { src: spriteUrl('plant5'), w: 92, h: 76, flip: false },
    { src: spriteUrl('plant1'), w: 88, h: 93, flip: true },
    { src: spriteUrl('plant2'), w: 106, h: 142, flip: true },
    { src: spriteUrl('plant3'), w: 98, h: 101, flip: true },
    { src: spriteUrl('plant4'), w: 100, h: 101, flip: true },
    { src: spriteUrl('plant5'), w: 92, h: 76, flip: true },
  ],
  stone: [
    { src: spriteUrl('stone1'), w: 94, h: 83, flip: false },
    { src: spriteUrl('stone2'), w: 74, h: 61, flip: false },
    { src: spriteUrl('stone3'), w: 130, h: 113, flip: false },
    { src: spriteUrl('stone1'), w: 94, h: 83, flip: true },
    { src: spriteUrl('stone2'), w: 74, h: 61, flip: true },
    { src: spriteUrl('stone3'), w: 130, h: 113, flip: true },
  ],
  log: [
    { src: spriteUrl('log1'), w: 132, h: 101, flip: false },
    { src: spriteUrl('log1'), w: 132, h: 101, flip: true },
  ],
  mushroom: [
    { src: spriteUrl('mushroom1'), w: 80, h: 69, flip: false },
    { src: spriteUrl('mushroom1'), w: 80, h: 69, flip: true },
  ],
};

async function buildImportedSprites(specs: ImportedSpec[]): Promise<SpriteFrame[]> {
  const unique = [...new Set(specs.map((t) => t.src))];
  const loaded = await Promise.all(unique.map((src) => Assets.load<Texture>(src)));
  const bySrc = new Map<string, Texture>(unique.map((src, i) => [src, loaded[i]]));

  return specs.map((t) => ({
    texture: bySrc.get(t.src)!,
    w: t.w,
    h: t.h,
    flip: t.flip,
  }));
}

export interface BoatSprites {
  idle: SpriteFrame;
  rowing: SpriteFrame;
  paddle: SpriteFrame;
}

export async function loadBoatSprites(): Promise<BoatSprites> {
  const [idleTex, rowingTex, paddleTex] = await Promise.all([
    Assets.load<Texture>(spriteUrl('boat')),
    Assets.load<Texture>(spriteUrl('boat-rowing')),
    Assets.load<Texture>(spriteUrl('paddle')),
  ]);
  return {
    idle: { texture: idleTex, w: 157, h: 81, flip: false },
    rowing: { texture: rowingTex, w: 157, h: 81, flip: false },
    paddle: { texture: paddleTex, w: 51, h: 12, flip: false },
  };
}

/* ---------------------------------------------------------------- pebbles */

function drawPebble(ctx: CanvasRenderingContext2D, rng: Rng): void {
  const w = 26;
  const h = 16;
  const pts = [];
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * TAU;
    const k = 1 + rng.range(-0.2, 0.2);
    pts.push({ x: Math.cos(a) * w * 0.5 * k, y: Math.sin(a) * h * 0.5 * k - h * 0.4 });
  }
  const p = closedPath(pts);
  ctx.fillStyle = PAL.stone.base;
  ctx.fill(p);
  stroke(ctx, p, PAL.ink, 2.2);
}

/* ------------------------------------------------------------------ water */

function drawReed(ctx: CanvasRenderingContext2D, rng: Rng): void {
  const stems = rng.int(2, 4);
  for (let i = 0; i < stems; i++) {
    const bx = rng.range(-16, 16);
    const topY = -rng.range(46, 84);
    const bend = rng.range(-9, 9);
    blade(ctx, bx, 0, bx + bend, topY, bend * 1.4, 2.6, PAL.grass.tuft, 0.95);

    ctx.save();
    ctx.translate(bx + bend, topY);
    ctx.rotate(bend * 0.03);
    const head = new Path2D();
    head.ellipse(0, 0, 3.6, 10, 0, 0, TAU);
    ctx.fillStyle = '#8d6a4c';
    ctx.fill(head);
    stroke(ctx, head, PAL.ink, 1.6);
    ctx.restore();
  }

  for (let i = 0; i < 3; i++) {
    const dir = rng.sign();
    blade(
      ctx,
      rng.range(-6, 6),
      0,
      dir * rng.range(14, 30),
      -rng.range(16, 38),
      dir * 10,
      3.2,
      PAL.leaf.dark,
      0.9
    );
  }
}

function drawLily(ctx: CanvasRenderingContext2D, rng: Rng): void {
  const rx = rng.range(13, 17.5);
  const ry = rx * rng.range(0.62, 0.68);
  const gap = rng.range(0.42, 0.72);
  const start = rng.range(0, TAU);
  const a0 = start + gap / 2;
  const a1 = start + TAU - gap / 2;

  ctx.save();
  // Centered in the 48x38 sprite canvas (makeSprite translates to w/2, h-2)
  ctx.translate(0, -17);

  const buildPadPath = (ox: number, oy: number, sx: number, sy: number): Path2D => {
    const p = new Path2D();
    p.ellipse(ox, oy, rx * sx, ry * sy, 0, a0, a1);
    p.lineTo(ox, oy);
    p.closePath();
    return p;
  };

  // Soft water-contact rim shadow underneath
  const shadow = buildPadPath(0, 1.8, 1.03, 1.04);
  ctx.fillStyle = PAL.water.shade;
  ctx.globalAlpha = 0.28;
  ctx.fill(shadow);
  ctx.globalAlpha = 1;

  // Main pad silhouette with smooth ink-and-wash gradient
  const pad = buildPadPath(0, 0, 1, 1);
  const grad = ctx.createLinearGradient(-rx * 0.6, -ry, rx * 0.6, ry);
  grad.addColorStop(0, PAL.leaf.light);
  grad.addColorStop(0.55, PAL.leaf.base);
  grad.addColorStop(1, PAL.leaf.dark);
  ctx.fillStyle = grad;
  ctx.fill(pad);

  // Subtle inner rim highlight on upper edge
  ctx.save();
  ctx.clip(pad);
  ctx.strokeStyle = PAL.leaf.light;
  ctx.lineWidth = 1.6;
  ctx.globalAlpha = 0.45;
  ctx.beginPath();
  ctx.ellipse(0, 0.8, rx * 0.92, ry * 0.9, 0, a0 + 0.15, a1 - 0.15);
  ctx.stroke();
  ctx.restore();

  // Chunky, soft dark-olive outline matching Mosslight foliage
  stroke(ctx, pad, PAL.leaf.deep, 1.8, 0.82);

  // Delicate radiating veins
  ctx.save();
  ctx.strokeStyle = PAL.leaf.light;
  ctx.lineWidth = 1.0;
  ctx.lineCap = 'round';
  ctx.globalAlpha = 0.45;
  const veinCount = 4;
  for (let i = 0; i < veinCount; i++) {
    const frac = (i + 0.7) / (veinCount + 0.4);
    const va = a0 + (a1 - a0) * frac;
    const len = 0.72 + (i % 2) * 0.08;
    ctx.beginPath();
    ctx.moveTo(Math.cos(va) * 2.2, Math.sin(va) * 1.4);
    ctx.quadraticCurveTo(
      Math.cos(va + 0.08) * rx * len * 0.52,
      Math.sin(va + 0.08) * ry * len * 0.52,
      Math.cos(va) * rx * len,
      Math.sin(va) * ry * len
    );
    ctx.stroke();
  }
  ctx.restore();

  // Occasional small water-lily bud nestled near the center
  if (rng.chance(0.28)) {
    const bx = -Math.cos(start) * rx * 0.22;
    const by = -Math.sin(start) * ry * 0.22 - 1.5;
    const bloomColor = rng.chance(0.5) ? PAL.bloom.white : PAL.bloom.pink;

    ctx.save();
    ctx.translate(bx, by);
    // Tiny shadow under bud
    ctx.fillStyle = PAL.leaf.deep;
    ctx.globalAlpha = 0.28;
    ctx.beginPath();
    ctx.ellipse(0, 1.8, 4.2, 2.4, 0, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 1;

    for (const [ox, oy, rot, s] of [
      [-2.1, -0.6, -0.35, 0.85],
      [2.1, -0.6, 0.35, 0.85],
      [0, -1.6, 0, 1],
    ] as const) {
      const petal = new Path2D();
      petal.ellipse(ox, oy, 2.4 * s, 3.2 * s, rot, 0, TAU);
      ctx.fillStyle = bloomColor;
      ctx.fill(petal);
      stroke(ctx, petal, PAL.inkSoft, 1.0, 0.75);
    }
    ctx.restore();
  }

  ctx.restore();
}

/* ----------------------------------------------------------------- ground */

function drawFlowerHead(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: string,
  rng: Rng
): void {
  const petals = 5;
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * TAU + rng.range(-0.1, 0.1);
    ctx.beginPath();
    ctx.ellipse(x + Math.cos(a) * r * 0.62, y + Math.sin(a) * r * 0.62, r * 0.46, r * 0.34, a, 0, TAU);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = PAL.inkSoft;
    ctx.lineWidth = 0.9;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.beginPath();
  ctx.arc(x, y, r * 0.3, 0, TAU);
  ctx.fillStyle = PAL.bloom.gold;
  ctx.fill();
}

function drawFlower(ctx: CanvasRenderingContext2D, rng: Rng): void {
  const count = rng.int(3, 5);
  const color = rng.pick([PAL.bloom.white, PAL.bloom.white, PAL.bloom.pink]);
  for (let i = 0; i < count; i++) {
    const bx = rng.range(-14, 14);
    const topY = -rng.range(16, 34);
    const sway = rng.range(-5, 5);
    blade(ctx, bx, 0, bx + sway, topY, sway * 0.8, 1.6, PAL.grass.tuft, 0.9);
    drawFlowerHead(ctx, bx + sway, topY, rng.range(4, 5.6), color, rng);
  }
  tuft(ctx, rng, rng.range(-8, 8), 0, 8, PAL.grass.tuft, 0.4);
}

function drawStump(ctx: CanvasRenderingContext2D): void {
  const w = 62;
  const h = 54;
  softShadow(ctx, 0, -1, 30, 8, 0.16);
  const topY = -h * 0.6;

  const body = new Path2D();
  body.moveTo(-w * 0.33, 0);
  body.quadraticCurveTo(-w * 0.42, topY * 0.5, -w * 0.37, topY);
  body.lineTo(w * 0.37, topY);
  body.quadraticCurveTo(w * 0.42, topY * 0.5, w * 0.33, 0);
  body.closePath();
  ctx.fillStyle = PAL.wood.base;
  ctx.fill(body);
  stroke(ctx, body, PAL.ink, 3);

  const top = new Path2D();
  top.ellipse(0, topY, w * 0.37, h * 0.15, 0, 0, TAU);
  ctx.fillStyle = PAL.wood.light;
  ctx.fill(top);
  stroke(ctx, top, PAL.ink, 2.6);

  const ring = new Path2D();
  ring.ellipse(0, topY, w * 0.2, h * 0.08, 0, 0, TAU);
  stroke(ctx, ring, PAL.wood.dark, 1.8, 0.7);

  ctx.save();
  ctx.globalAlpha = 0.45;
  ctx.strokeStyle = PAL.wood.dark;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(-w * 0.16, -2);
  ctx.quadraticCurveTo(-w * 0.2, topY * 0.55, -w * 0.15, topY * 0.9);
  ctx.moveTo(w * 0.14, -2);
  ctx.quadraticCurveTo(w * 0.19, topY * 0.5, w * 0.13, topY * 0.9);
  ctx.stroke();
  ctx.restore();
}

/* ------------------------------------------------------------------ build */

interface ProceduralSpec {
  w: number;
  h: number;
  draw: (ctx: CanvasRenderingContext2D, rng: Rng) => void;
}

const SPECS: Record<'pebble' | 'reed' | 'lily' | 'flower' | 'stump', ProceduralSpec> = {
  pebble: { w: 32, h: 20, draw: drawPebble },
  reed: { w: 80, h: 100, draw: drawReed },
  lily: { w: 48, h: 38, draw: drawLily },
  flower: { w: 58, h: 50, draw: drawFlower },
  stump: { w: 72, h: 60, draw: drawStump },
};

export const VARIANTS = 4;

export const SWAY: Record<PropType, number> = {
  tree: 0.008,
  bush: 0.012,
  plant: 0.02,
  stone: 0,
  pebble: 0,
  reed: 0.055,
  lily: 0.02,
  flower: 0.06,
  stump: 0,
  log: 0,
  mushroom: 0.015,
};

export async function buildSprites(): Promise<SpriteAtlas> {
  const out = {} as SpriteAtlas;
  let seed = 7717;
  for (const [type, spec] of Object.entries(SPECS) as [keyof typeof SPECS, ProceduralSpec][]) {
    out[type] = [];
    for (let i = 0; i < VARIANTS; i++) {
      const rng = new Rng(seed++);
      out[type].push(
        makeSprite(spec.w, spec.h, (ctx) => spec.draw(ctx, rng), TINTS[i % TINTS.length])
      );
    }
  }
  for (const [type, specs] of Object.entries(IMPORTED_SPRITES) as [
    keyof typeof IMPORTED_SPRITES,
    ImportedSpec[],
  ][]) {
    out[type] = await buildImportedSprites(specs);
  }
  return out;
}
