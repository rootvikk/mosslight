import { Assets, Rectangle, Texture } from 'pixi.js';
import { PAL } from './palette.ts';
import { Rng } from './rng.ts';
import { TAU, closedPath, blade, tuft } from './brush.ts';
import type { PropType, SpriteAtlas, SpriteFrame } from './types.ts';

// Sprites are pre-rendered once at 2x and uploaded as PixiJS textures.
// Origin is bottom-centre (anchor 0.5, 1), so props depth-sort by base y.

const SS = 2;
const ATLAS_PAD = 4;
const ATLAS_WIDTH = 1024;

function renderSpriteToContext(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  w: number,
  h: number,
  pw: number,
  ph: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  tint: string | null
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(ox, oy, pw, ph);
  ctx.clip();
  ctx.translate(ox, oy);
  ctx.scale(SS, SS);
  ctx.translate(w / 2, h - 2);
  draw(ctx);

  if (tint) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = tint;
    ctx.fillRect(ox, oy, pw, ph);
    ctx.globalCompositeOperation = 'source-over';
  }
  ctx.restore();
}

function makeStandaloneSprite(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  tint: string | null
): SpriteFrame {
  const pw = Math.ceil(w * SS);
  const ph = Math.ceil(h * SS);
  const c = document.createElement('canvas');
  c.width = pw;
  c.height = ph;
  const ctx = c.getContext('2d')!;
  renderSpriteToContext(ctx, 0, 0, w, h, pw, ph, draw, tint);
  return { texture: Texture.from(c), w, h, flip: false };
}

function hasOpaquePerimeter(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  pw: number,
  ph: number
): boolean {
  const data = ctx.getImageData(ox, oy, pw, ph).data;
  for (let x = 0; x < pw; x++) {
    if (data[x * 4 + 3] !== 0 || data[((ph - 1) * pw + x) * 4 + 3] !== 0) {
      return true;
    }
  }
  for (let y = 1; y < ph - 1; y++) {
    if (data[y * pw * 4 + 3] !== 0 || data[(y * pw + pw - 1) * 4 + 3] !== 0) {
      return true;
    }
  }
  return false;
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
  new URL(`../assets/sprites/${stem}-sprite.png`, import.meta.url).href;

const IMPORTED_SPRITES: Record<
  'tree' | 'bush' | 'plant' | 'stone' | 'mushroom' | 'stump',
  ImportedSpec[]
> = {
  tree: [
    { src: spriteUrl('tree-type1'), w: 130, h: 156, flip: false },
    { src: spriteUrl('tree-type2'), w: 126, h: 143, flip: false },
    { src: spriteUrl('tree-type3'), w: 143, h: 168, flip: false },
    { src: spriteUrl('tree-type4'), w: 154, h: 167, flip: false },
    { src: spriteUrl('tree-type1'), w: 130, h: 156, flip: true },
    { src: spriteUrl('tree-type2'), w: 126, h: 143, flip: true },
    { src: spriteUrl('tree-type3'), w: 143, h: 168, flip: true },
    { src: spriteUrl('tree-type4'), w: 154, h: 167, flip: true },
  ],
  bush: [
    { src: spriteUrl('bush1'), w: 178, h: 139, flip: false },
    { src: spriteUrl('bush2'), w: 136, h: 89, flip: false },
    { src: spriteUrl('bush3'), w: 193, h: 136, flip: false },
    { src: spriteUrl('bush4'), w: 169, h: 139, flip: false },
    { src: spriteUrl('bush1'), w: 178, h: 139, flip: true },
    { src: spriteUrl('bush2'), w: 136, h: 89, flip: true },
    { src: spriteUrl('bush3'), w: 193, h: 136, flip: true },
    { src: spriteUrl('bush4'), w: 169, h: 139, flip: true },
  ],
  plant: [
    { src: spriteUrl('plant1'), w: 85, h: 98, flip: false },
    { src: spriteUrl('plant2'), w: 113, h: 129, flip: false },
    { src: spriteUrl('plant3'), w: 108, h: 86, flip: false },
    { src: spriteUrl('plant4'), w: 90, h: 97, flip: false },
    { src: spriteUrl('plant5'), w: 85, h: 82, flip: false },
    { src: spriteUrl('plant1'), w: 85, h: 98, flip: true },
    { src: spriteUrl('plant2'), w: 113, h: 129, flip: true },
    { src: spriteUrl('plant3'), w: 108, h: 86, flip: true },
    { src: spriteUrl('plant4'), w: 90, h: 97, flip: true },
    { src: spriteUrl('plant5'), w: 85, h: 82, flip: true },
  ],
  stone: [
    { src: spriteUrl('stone1'), w: 104, h: 77, flip: false },
    { src: spriteUrl('stone2'), w: 86, h: 61, flip: false },
    { src: spriteUrl('stone3'), w: 130, h: 113, flip: false },
    { src: spriteUrl('stone1'), w: 104, h: 77, flip: true },
    { src: spriteUrl('stone2'), w: 86, h: 61, flip: true },
    { src: spriteUrl('stone3'), w: 130, h: 113, flip: true },
  ],
  mushroom: [
    { src: spriteUrl('mushroom1'), w: 80, h: 69, flip: false },
    { src: spriteUrl('mushroom1'), w: 80, h: 69, flip: true },
  ],
  stump: [
    { src: spriteUrl('stump1'), w: 50, h: 53, flip: false },
    { src: spriteUrl('stump1'), w: 50, h: 53, flip: true },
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

export async function loadLanternSprite(): Promise<SpriteFrame> {
  const texture = await Assets.load<Texture>(spriteUrl('lantern'));
  return { texture, w: 79, h: 111, flip: false };
}

/**
 * Generates 2× open water-lily blossom textures (pink and cream-white)
 * used when lily pads bloom interactively in the pond/river.
 */
export function createLilyBloomTextures(): Texture[] {
  const colors = [
    { petal: PAL.bloom.pink, outline: '#b57b88' },
    { petal: PAL.bloom.white, outline: '#b8b09c' },
  ] as const;

  return colors.map(({ petal, outline }) => {
    const size = 34;
    const c = document.createElement('canvas');
    c.width = size * SS;
    c.height = size * SS;
    const ctx = c.getContext('2d')!;
    ctx.scale(SS, SS);
    ctx.translate(size * 0.5, size * 0.5);

    // Subtle blossom shadow
    ctx.fillStyle = PAL.leaf.deep;
    ctx.globalAlpha = 0.24;
    ctx.beginPath();
    ctx.ellipse(0, 2.2, 8.2, 5.2, 0, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 1;

    // 6 layered rounded petals matching drawLily bud language
    const petals = 6;
    for (let i = 0; i < petals; i++) {
      const a = (i / petals) * TAU - Math.PI * 0.5;
      const px = Math.cos(a) * 4.4;
      const py = Math.sin(a) * 3.1;
      const p = new Path2D();
      p.ellipse(px, py, 3.0, 4.4, a + Math.PI * 0.5, 0, TAU);
      ctx.fillStyle = petal;
      ctx.fill(p);
      stroke(ctx, p, outline, 0.9, 0.82);
    }

    // Warm golden center
    ctx.beginPath();
    ctx.ellipse(0, 0, 3.1, 2.3, 0, 0, TAU);
    ctx.fillStyle = PAL.bloom.gold;
    ctx.fill();
    ctx.strokeStyle = '#a8873c';
    ctx.lineWidth = 0.75;
    ctx.stroke();

    return Texture.from(c);
  });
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
  stroke(ctx, p, '#787062', 1.35, 0.85);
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
    stroke(ctx, head, '#5d422c', 1.05, 0.85);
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

  // Soft dark-olive outline matching Mosslight foliage
  stroke(ctx, pad, PAL.leaf.deep, 1.3, 0.78);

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

    const petalOutline = bloomColor === PAL.bloom.pink ? '#b57b88' : '#b8b09c';
    for (const [ox, oy, rot, s] of [
      [-2.1, -0.6, -0.35, 0.85],
      [2.1, -0.6, 0.35, 0.85],
      [0, -1.6, 0, 1],
    ] as const) {
      const petal = new Path2D();
      petal.ellipse(ox, oy, 2.4 * s, 3.2 * s, rot, 0, TAU);
      ctx.fillStyle = bloomColor;
      ctx.fill(petal);
      stroke(ctx, petal, petalOutline, 0.75, 0.75);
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
    ctx.globalAlpha = 0.48;
    ctx.strokeStyle = color === PAL.bloom.pink ? '#b57b88' : '#b8b09c';
    ctx.lineWidth = 0.7;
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

/* ------------------------------------------------------------------ build */

interface ProceduralSpec {
  w: number;
  h: number;
  draw: (ctx: CanvasRenderingContext2D, rng: Rng) => void;
}

const SPECS: Record<'pebble' | 'reed' | 'lily' | 'flower', ProceduralSpec> = {
  pebble: { w: 32, h: 20, draw: drawPebble },
  reed: { w: 80, h: 100, draw: drawReed },
  lily: { w: 48, h: 38, draw: drawLily },
  flower: { w: 58, h: 50, draw: drawFlower },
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
  mushroom: 0.015,
};

export async function buildSprites(): Promise<SpriteAtlas> {
  const out = {} as SpriteAtlas;
  let seed = 7717;

  interface PlannedProcedural {
    type: keyof typeof SPECS;
    spec: ProceduralSpec;
    variantSeed: number;
    tint: string | null;
    pw: number;
    ph: number;
    ox: number;
    oy: number;
    standalone: SpriteFrame | null;
  }

  const planned: PlannedProcedural[] = [];
  let cursorX = ATLAS_PAD;
  let cursorY = ATLAS_PAD;
  let rowH = 0;

  for (const [type, spec] of Object.entries(SPECS) as [keyof typeof SPECS, ProceduralSpec][]) {
    out[type] = [];
    for (let i = 0; i < VARIANTS; i++) {
      const pw = Math.ceil(spec.w * SS);
      const ph = Math.ceil(spec.h * SS);
      if (cursorX + pw + ATLAS_PAD > ATLAS_WIDTH) {
        cursorX = ATLAS_PAD;
        cursorY += rowH + ATLAS_PAD;
        rowH = 0;
      }
      planned.push({
        type,
        spec,
        variantSeed: seed++,
        tint: TINTS[i % TINTS.length],
        pw,
        ph,
        ox: cursorX,
        oy: cursorY,
        standalone: null,
      });
      cursorX += pw + ATLAS_PAD;
      if (ph > rowH) rowH = ph;
    }
  }

  const atlasHeight = cursorY + rowH + ATLAS_PAD;
  const atlasCanvas = document.createElement('canvas');
  atlasCanvas.width = ATLAS_WIDTH;
  atlasCanvas.height = atlasHeight;
  const ctx = atlasCanvas.getContext('2d')!;
  let atlasCount = 0;

  for (const entry of planned) {
    const { spec, variantSeed, tint, pw, ph, ox, oy } = entry;
    renderSpriteToContext(
      ctx,
      ox,
      oy,
      spec.w,
      spec.h,
      pw,
      ph,
      (c) => spec.draw(c, new Rng(variantSeed)),
      tint
    );
    // Only keep sprites with completely transparent 1px perimeters in the shared atlas
    // so linear sampling near edges behaves identically to standalone clamp-to-edge textures.
    if (hasOpaquePerimeter(ctx, ox, oy, pw, ph)) {
      ctx.clearRect(ox, oy, pw, ph);
      entry.standalone = makeStandaloneSprite(
        spec.w,
        spec.h,
        (c) => spec.draw(c, new Rng(variantSeed)),
        tint
      );
    } else {
      atlasCount++;
    }
  }

  const atlasSource = atlasCount > 0 ? Texture.from(atlasCanvas).source : null;
  for (const entry of planned) {
    if (entry.standalone) {
      out[entry.type].push(entry.standalone);
    } else {
      out[entry.type].push({
        texture: new Texture({
          source: atlasSource!,
          frame: new Rectangle(entry.ox, entry.oy, entry.pw, entry.ph),
        }),
        w: entry.spec.w,
        h: entry.spec.h,
        flip: false,
      });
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
