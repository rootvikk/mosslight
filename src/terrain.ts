import { Container, Sprite, Texture } from 'pixi.js';
import { PAL } from './palette.ts';
import { blobPoints, closedPath, smoothstep, tuft, blade, TAU } from './brush.ts';
import { Rng, fbm, makeSimplexNoise, makeValueNoise, lerp, clamp, type Noise2D } from './rng.ts';
import { SpatialGrid } from './spatial.ts';
import type { Bounds, Prop, Vec2, World } from './types.ts';

export const CHUNK_SIZE = 512;
const FIELD_STEP = 4;
const GRID_DIM = CHUNK_SIZE / FIELD_STEP + 1;

type Rgb = readonly [number, number, number];

function hexToRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

const RGB = {
  grassBase: hexToRgb(PAL.grass.base),
  grassLight: hexToRgb(PAL.grass.light),
  grassDark: hexToRgb(PAL.grass.dark),
  grassDeep: hexToRgb(PAL.grass.deep),
  mossBase: hexToRgb(PAL.moss.base),
  mossHumus: hexToRgb(PAL.moss.humus),
  scrubBase: hexToRgb(PAL.scrub.base),
  scrubLight: hexToRgb(PAL.scrub.light),
  scrubDark: hexToRgb(PAL.scrub.dark),
  scrubSand: hexToRgb(PAL.scrub.sand),
  marshBase: hexToRgb(PAL.marsh.base),
  marshLight: hexToRgb(PAL.marsh.light),
  marshDark: hexToRgb(PAL.marsh.dark),
  dirtDark: hexToRgb(PAL.dirt.dark),
} as const;

function pixelDither(wx: number, wy: number): number {
  let h = (Math.imul(wx | 0, 374761393) + Math.imul(wy | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return ((h & 255) / 255 - 0.5) * 2.4;
}

interface DrawItem {
  draw: (ctx: CanvasRenderingContext2D) => void;
}

interface PathGridSample {
  x: number;
  y: number;
  r: number;
  fade: number;
  pathIdx: number;
}

interface OpenEndSample {
  x: number;
  y: number;
  s: number;
  halfW: number;
}

interface OpenEndFade {
  samples: OpenEndSample[];
  fadeLen: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  seedOffset: number;
}

function openSmoothPath(pts: readonly Vec2[]): Path2D {
  const p = new Path2D();
  if (pts.length === 0) return p;
  p.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 1) return p;
  if (pts.length === 2) {
    p.lineTo(pts[1].x, pts[1].y);
    return p;
  }
  p.lineTo((pts[0].x + pts[1].x) * 0.5, (pts[0].y + pts[1].y) * 0.5);
  for (let i = 1; i < pts.length - 1; i++) {
    const cur = pts[i];
    const nxt = pts[i + 1];
    p.quadraticCurveTo(cur.x, cur.y, (cur.x + nxt.x) * 0.5, (cur.y + nxt.y) * 0.5);
  }
  p.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
  return p;
}

function distToPolylineSq(pt: Vec2, poly: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i];
    const b = poly[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy || 1;
    const t = clamp(((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2, 0, 1);
    const px = a.x + dx * t - pt.x;
    const py = a.y + dy * t - pt.y;
    const d2 = px * px + py * py;
    if (d2 < best) best = d2;
  }
  return best;
}

function evaluateOpenEndKeep(end: OpenEndFade, wx: number, wy: number, noise: Noise2D): number {
  if (wx < end.minX || wx > end.maxX || wy < end.minY || wy > end.maxY) return 1;

  const samples = end.samples;
  let bestD2 = Infinity;
  let sProj = end.fadeLen;
  let halfW = samples[0].halfW;

  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy || 1;
    const t = clamp(((wx - a.x) * dx + (wy - a.y) * dy) / len2, 0, 1);
    const px = a.x + dx * t - wx;
    const py = a.y + dy * t - wy;
    const d2 = px * px + py * py;
    if (d2 < bestD2) {
      bestD2 = d2;
      sProj = lerp(a.s, b.s, t);
      halfW = lerp(a.halfW, b.halfW, t);
    }
  }

  const sNorm = sProj / end.fadeLen;
  if (sNorm >= 0.98) return 1;
  if (sNorm <= 0.08) return 0;

  const lat = Math.sqrt(bestD2) / Math.max(8, halfW);
  const u = smoothstep(0.08, 0.98, sNorm);
  const latCutStart = lerp(0.14, 1.55, u);
  const latCutEnd = lerp(0.62, 2.2, u);
  const latMask = smoothstep(latCutEnd, latCutStart, lat);

  const n1 = fbm(noise, wx * 0.02 + end.seedOffset, wy * 0.02 + end.seedOffset * 0.37, 2, 2.0, 0.5);
  const n2 = noise(wx * 0.052 + end.seedOffset * 0.7, wy * 0.052 + 11.3);
  const patch = n1 * 0.72 + n2 * 0.28;

  const base = u * latMask;
  const fadeWeight = (1 - u * u) * latMask;
  const eff = base + (patch - 0.5) * 0.52 * fadeWeight;
  const tipKill = smoothstep(0.08, 0.26, sNorm);
  return smoothstep(0.12, 0.82, eff) * tipKill;
}

interface ChunkCell {
  cx: number;
  cy: number;
  ox: number;
  oy: number;
  sprite: Sprite | null;
  baked: boolean;
}

export class TerrainLayer {
  readonly container = new Container();
  private readonly world: World;
  private readonly cols: number;
  private readonly rows: number;
  private readonly chunks: ChunkCell[] = [];
  private readonly pathSurfaceBuckets: DrawItem[][];
  private readonly pathFadeBuckets: OpenEndFade[][];
  private readonly pathBuckets: DrawItem[][];
  private readonly waterBuckets: DrawItem[][];
  private readonly bankBuckets: DrawItem[][];
  private readonly pathGrid: SpatialGrid<PathGridSample>;
  private readonly groundPropGrid: SpatialGrid<Prop>;
  private readonly warpNoiseA;
  private readonly warpNoiseB;
  private readonly broadNoise;
  private readonly midNoise;
  private readonly fineNoise;
  private readonly warmthNoise;
  private readonly endFadeNoise: Noise2D;
  private readonly gridR = new Float32Array(GRID_DIM * GRID_DIM);
  private readonly gridG = new Float32Array(GRID_DIM * GRID_DIM);
  private readonly gridB = new Float32Array(GRID_DIM * GRID_DIM);
  private readonly midBuf = new Float32Array(GRID_DIM * GRID_DIM);
  private readonly canopyBuf = new Float32Array(GRID_DIM * GRID_DIM);
  private readonly humusBuf = new Float32Array(GRID_DIM * GRID_DIM);
  private readonly fieldImageData = new ImageData(CHUNK_SIZE, CHUNK_SIZE);
  private readonly pathCanvas: HTMLCanvasElement;
  private readonly pathCtx: CanvasRenderingContext2D;
  private readonly detailSeed: number;
  private lastBounds: Bounds;
  private idleScheduled = false;
  private unbakedCount: number;
  private readonly visibleChunks: ChunkCell[] = [];

  constructor(world: World, rng: Rng, initialBounds: Bounds, detailSeed = 9001) {
    this.world = world;
    this.detailSeed = detailSeed;
    this.lastBounds = initialBounds;
    this.cols = Math.ceil(world.W / CHUNK_SIZE);
    this.rows = Math.ceil(world.H / CHUNK_SIZE);
    const total = this.cols * this.rows;
    this.unbakedCount = total;

    this.pathSurfaceBuckets = Array.from({ length: total }, () => []);
    this.pathFadeBuckets = Array.from({ length: total }, () => []);
    this.pathBuckets = Array.from({ length: total }, () => []);
    this.waterBuckets = Array.from({ length: total }, () => []);
    this.bankBuckets = Array.from({ length: total }, () => []);
    this.pathGrid = new SpatialGrid<PathGridSample>(256);
    this.groundPropGrid = new SpatialGrid<Prop>(256);

    this.pathCanvas = document.createElement('canvas');
    this.pathCanvas.width = CHUNK_SIZE;
    this.pathCanvas.height = CHUNK_SIZE;
    this.pathCtx = this.pathCanvas.getContext('2d')!;

    this.warpNoiseA = makeSimplexNoise((detailSeed ^ 0x13579bdf) >>> 0);
    this.warpNoiseB = makeSimplexNoise((detailSeed ^ 0x2468ace1) >>> 0);
    this.broadNoise = makeSimplexNoise((detailSeed ^ 0x369cf258) >>> 0);
    this.midNoise = makeSimplexNoise((detailSeed ^ 0x51a7b3c9) >>> 0);
    this.fineNoise = makeSimplexNoise((detailSeed ^ 0x6b2f19a3) >>> 0);
    this.warmthNoise = makeSimplexNoise((detailSeed ^ 0x7f4a2d15) >>> 0);
    this.endFadeNoise = makeSimplexNoise((detailSeed ^ 0x4d8c3e21) >>> 0);

    for (const p of world.props) {
      if (
        p.type === 'tree' ||
        p.type === 'bush' ||
        p.type === 'stone' ||
        p.type === 'stump'
      ) {
        this.groundPropGrid.insert(p.x, p.y, p);
      }
    }

    for (let cy = 0; cy < this.rows; cy++) {
      for (let cx = 0; cx < this.cols; cx++) {
        this.chunks.push({
          cx,
          cy,
          ox: cx * CHUNK_SIZE,
          oy: cy * CHUNK_SIZE,
          sprite: null,
          baked: false,
        });
      }
    }

    this.precomputePaths(rng);
    this.precomputeWater(rng);
    this.precomputeBanks(rng);

    // Synchronously bake initial viewport chunks around start
    const { minCx, maxCx, minCy, maxCy } = this.chunkRange(initialBounds, 128);
    for (let cy = minCy; cy <= maxCy; cy++) {
      const rowOffset = cy * this.cols;
      for (let cx = minCx; cx <= maxCx; cx++) {
        this.bakeChunk(this.chunks[rowOffset + cx]);
      }
    }
    this.updateVisibility(initialBounds);
    this.scheduleIdlePrebake();
  }

  private bucketInsert(
    buckets: DrawItem[][],
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    item: DrawItem
  ): void {
    const c0 = Math.max(0, Math.floor(minX / CHUNK_SIZE));
    const c1 = Math.min(this.cols - 1, Math.floor(maxX / CHUNK_SIZE));
    const r0 = Math.max(0, Math.floor(minY / CHUNK_SIZE));
    const r1 = Math.min(this.rows - 1, Math.floor(maxY / CHUNK_SIZE));
    for (let cy = r0; cy <= r1; cy++) {
      for (let cx = c0; cx <= c1; cx++) {
        buckets[cy * this.cols + cx].push(item);
      }
    }
  }

  private stampSmoothEllipse(
    buf: Float32Array,
    ox: number,
    oy: number,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    strength: number,
    organicWarp: number
  ): void {
    const gx0 = Math.max(0, Math.floor((cx - rx - ox) / FIELD_STEP));
    const gx1 = Math.min(GRID_DIM - 1, Math.ceil((cx + rx - ox) / FIELD_STEP));
    const gy0 = Math.max(0, Math.floor((cy - ry - oy) / FIELD_STEP));
    const gy1 = Math.min(GRID_DIM - 1, Math.ceil((cy + ry - oy) / FIELD_STEP));
    if (gx0 > gx1 || gy0 > gy1) return;

    const invRx2 = 1 / (rx * rx);
    const invRy2 = 1 / (ry * ry);

    for (let gy = gy0; gy <= gy1; gy++) {
      const wy = oy + gy * FIELD_STEP + 0.5;
      const dy = wy - cy;
      const dy2 = dy * dy * invRy2;
      const rowOffset = gy * GRID_DIM;
      for (let gx = gx0; gx <= gx1; gx++) {
        const wx = ox + gx * FIELD_STEP + 0.5;
        const dx = wx - cx;
        const d2 = dx * dx * invRx2 + dy2;
        if (d2 >= 1.25) continue;

        const idx = rowOffset + gx;
        const wob = organicWarp > 0 ? (this.midBuf[idx] - 0.5) * organicWarp : 0;
        const d2eff = d2 * (1 + wob);
        if (d2eff >= 1) continue;

        const f = 1 - d2eff;
        const w = f * f * f * strength;
        buf[idx] = 1 - (1 - buf[idx]) * (1 - w);
      }
    }
  }

  private paintGroundField(ctx: CanvasRenderingContext2D, ox: number, oy: number): void {
    this.canopyBuf.fill(0);
    this.humusBuf.fill(0);

    // Precompute mid-scale noise first so prop moss washes get organic silhouettes
    for (let gy = 0; gy < GRID_DIM; gy++) {
      const wy = oy + gy * FIELD_STEP + 0.5;
      const rowOffset = gy * GRID_DIM;
      for (let gx = 0; gx < GRID_DIM; gx++) {
        const wx = ox + gx * FIELD_STEP + 0.5;
        const warpX = wx + (this.warpNoiseA(wx * 0.0021, wy * 0.0021) - 0.5) * 140;
        const warpY = wy + (this.warpNoiseB(wx * 0.0021 + 31.7, wy * 0.0021 + 17.3) - 0.5) * 140;
        this.midBuf[rowOffset + gx] = fbm(
          this.midNoise,
          warpX * 0.0068 + 12.3,
          warpY * 0.0068 + 45.1,
          2,
          2.0,
          0.5
        );
      }
    }

    // Merge nearby tree/bush/stone/stump ground washes via smooth union
    const nearbyProps = this.groundPropGrid.queryBounds(
      { left: ox, right: ox + CHUNK_SIZE, top: oy, bottom: oy + CHUNK_SIZE },
      150
    );
    for (const p of nearbyProps) {
      if (p.type === 'tree') {
        const reg = this.world.regionAt ? this.world.regionAt(p.x, p.y) : 'meadow';
        const canopyStrength = reg === 'meadow' || reg === 'scrubland' ? 0.28 : 0.36;
        this.stampSmoothEllipse(
          this.canopyBuf,
          ox,
          oy,
          p.x + 5 * p.scale,
          p.y + 3 * p.scale,
          92 * p.scale,
          52 * p.scale,
          canopyStrength,
          0.26
        );
        this.stampSmoothEllipse(
          this.humusBuf,
          ox,
          oy,
          p.x + 2 * p.scale,
          p.y + 1 * p.scale,
          38 * p.scale,
          19 * p.scale,
          0.26,
          0.18
        );
      } else if (p.type === 'bush') {
        this.stampSmoothEllipse(
          this.canopyBuf,
          ox,
          oy,
          p.x + 2 * p.scale,
          p.y + 2 * p.scale,
          48 * p.scale,
          25 * p.scale,
          0.22,
          0.22
        );
      } else {
        const scaleMult = p.type === 'stump' ? 0.72 : 1;
        this.stampSmoothEllipse(
          this.humusBuf,
          ox,
          oy,
          p.x + 1.5 * p.scale,
          p.y + 1.5 * p.scale,
          36 * p.scale * scaleMult,
          19 * p.scale * scaleMult,
          0.2,
          0.18
        );
      }
    }

    // Evaluate smooth biome-blended base color + tonal swells on the 129x129 grid
    const getBiomeWeights = this.world.biomeWeightsAt;
    for (let gy = 0; gy < GRID_DIM; gy++) {
      const wy = oy + gy * FIELD_STEP + 0.5;
      const rowOffset = gy * GRID_DIM;
      for (let gx = 0; gx < GRID_DIM; gx++) {
        const wx = ox + gx * FIELD_STEP + 0.5;
        const idx = rowOffset + gx;

        const warpX = wx + (this.warpNoiseA(wx * 0.0021, wy * 0.0021) - 0.5) * 140;
        const warpY = wy + (this.warpNoiseB(wx * 0.0021 + 31.7, wy * 0.0021 + 17.3) - 0.5) * 140;

        const broad = fbm(this.broadNoise, warpX * 0.0022, warpY * 0.0022, 3, 2.0, 0.5);
        const mid = this.midBuf[idx];
        const fine = this.fineNoise(wx * 0.02 + 5.1, wy * 0.02 + 9.4);
        const warmth = smoothstep(
          0.28,
          0.72,
          this.warmthNoise(warpX * 0.0032 + 21.4, warpY * 0.0032 + 8.7)
        );

        const rawTone = broad * 0.64 + mid * 0.27 + fine * 0.09;
        const tone = smoothstep(0.28, 0.72, rawTone);

        // Meadow color
        let mR: number;
        let mG: number;
        let mB: number;
        if (tone < 0.5) {
          const t = tone * 2;
          mR = lerp(lerp(RGB.grassBase[0], RGB.grassDark[0], 0.58), RGB.grassBase[0], t);
          mG = lerp(lerp(RGB.grassBase[1], RGB.grassDark[1], 0.58), RGB.grassBase[1], t);
          mB = lerp(lerp(RGB.grassBase[2], RGB.grassDark[2], 0.58), RGB.grassBase[2], t);
        } else {
          const t = (tone - 0.5) * 2;
          mR = lerp(RGB.grassBase[0], lerp(RGB.grassBase[0], RGB.grassLight[0], 0.72), t);
          mG = lerp(RGB.grassBase[1], lerp(RGB.grassBase[1], RGB.grassLight[1], 0.72), t);
          mB = lerp(RGB.grassBase[2], lerp(RGB.grassBase[2], RGB.grassLight[2], 0.72), t);
        }
        mR += (warmth - 0.5) * 5;
        mG += (warmth - 0.5) * 3;
        mB -= (warmth - 0.5) * 4;

        // Woods color
        const wDipR = lerp(RGB.grassDark[0], RGB.mossBase[0], 0.5);
        const wDipG = lerp(RGB.grassDark[1], RGB.mossBase[1], 0.5);
        const wDipB = lerp(RGB.grassDark[2], RGB.mossBase[2], 0.5);
        const wMidR = lerp(RGB.grassBase[0], RGB.grassDark[0], 0.52);
        const wMidG = lerp(RGB.grassBase[1], RGB.grassDark[1], 0.52);
        const wMidB = lerp(RGB.grassBase[2], RGB.grassDark[2], 0.52);
        const wHiR = lerp(RGB.grassBase[0], RGB.grassLight[0], 0.3);
        const wHiG = lerp(RGB.grassBase[1], RGB.grassLight[1], 0.3);
        const wHiB = lerp(RGB.grassBase[2], RGB.grassLight[2], 0.3);
        const wt = tone < 0.5 ? tone * 2 : (tone - 0.5) * 2;
        const woR = tone < 0.5 ? lerp(wDipR, wMidR, wt) : lerp(wMidR, wHiR, wt);
        const woG = tone < 0.5 ? lerp(wDipG, wMidG, wt) : lerp(wMidG, wHiG, wt);
        const woB = tone < 0.5 ? lerp(wDipB, wMidB, wt) : lerp(wMidB, wHiB, wt);

        // Marsh color
        const maDipR = lerp(RGB.marshBase[0], RGB.marshDark[0], 0.55);
        const maDipG = lerp(RGB.marshBase[1], RGB.marshDark[1], 0.55);
        const maDipB = lerp(RGB.marshBase[2], RGB.marshDark[2], 0.55);
        const maMidR = lerp(RGB.marshBase[0], RGB.marshLight[0], 0.35);
        const maMidG = lerp(RGB.marshBase[1], RGB.marshLight[1], 0.35);
        const maMidB = lerp(RGB.marshBase[2], RGB.marshLight[2], 0.35);
        const maR = tone < 0.5 ? lerp(maDipR, maMidR, wt) : lerp(maMidR, RGB.marshLight[0], wt);
        const maG = tone < 0.5 ? lerp(maDipG, maMidG, wt) : lerp(maMidG, RGB.marshLight[1], wt);
        const maB = tone < 0.5 ? lerp(maDipB, maMidB, wt) : lerp(maMidB, RGB.marshLight[2], wt);

        // Scrubland color
        const sDipR = lerp(RGB.scrubBase[0], RGB.scrubDark[0], 0.65);
        const sDipG = lerp(RGB.scrubBase[1], RGB.scrubDark[1], 0.65);
        const sDipB = lerp(RGB.scrubBase[2], RGB.scrubDark[2], 0.65);
        const sHiR = lerp(RGB.scrubBase[0], RGB.scrubLight[0], 0.72);
        const sHiG = lerp(RGB.scrubBase[1], RGB.scrubLight[1], 0.72);
        const sHiB = lerp(RGB.scrubBase[2], RGB.scrubLight[2], 0.72);
        const sbR = tone < 0.5 ? lerp(sDipR, RGB.scrubBase[0], wt) : lerp(RGB.scrubBase[0], sHiR, wt);
        const sbG = tone < 0.5 ? lerp(sDipG, RGB.scrubBase[1], wt) : lerp(RGB.scrubBase[1], sHiG, wt);
        const sbB = tone < 0.5 ? lerp(sDipB, RGB.scrubBase[2], wt) : lerp(RGB.scrubBase[2], sHiB, wt);
        const scR = lerp(sbR, RGB.scrubSand[0], warmth * 0.45);
        const scG = lerp(sbG, RGB.scrubSand[1], warmth * 0.45);
        const scB = lerp(sbB, RGB.scrubSand[2], warmth * 0.45);

        const bw = getBiomeWeights
          ? getBiomeWeights(wx, wy)
          : { meadow: 1, woods: 0, marsh: 0, scrubland: 0 };

        let r = mR * bw.meadow + woR * bw.woods + maR * bw.marsh + scR * bw.scrubland;
        let g = mG * bw.meadow + woG * bw.woods + maG * bw.marsh + scG * bw.scrubland;
        let b = mB * bw.meadow + woB * bw.woods + maB * bw.marsh + scB * bw.scrubland;

        const canopy = this.canopyBuf[idx];
        if (canopy > 0.001) {
          const mossR = lerp(lerp(RGB.mossBase[0], RGB.grassDeep[0], 0.35), RGB.scrubDark[0], bw.scrubland);
          const mossG = lerp(lerp(RGB.mossBase[1], RGB.grassDeep[1], 0.35), RGB.scrubDark[1], bw.scrubland);
          const mossB = lerp(lerp(RGB.mossBase[2], RGB.grassDeep[2], 0.35), RGB.scrubDark[2], bw.scrubland);
          const blend = canopy * 0.52;
          r = lerp(r, mossR, blend);
          g = lerp(g, mossG, blend);
          b = lerp(b, mossB, blend);
        }

        const humus = this.humusBuf[idx];
        if (humus > 0.001) {
          const humR = lerp(lerp(RGB.mossHumus[0], RGB.grassDark[0], 0.42), RGB.dirtDark[0], bw.scrubland);
          const humG = lerp(lerp(RGB.mossHumus[1], RGB.grassDark[1], 0.42), RGB.dirtDark[1], bw.scrubland);
          const humB = lerp(lerp(RGB.mossHumus[2], RGB.grassDark[2], 0.42), RGB.dirtDark[2], bw.scrubland);
          const blend = humus * 0.42;
          r = lerp(r, humR, blend);
          g = lerp(g, humG, blend);
          b = lerp(b, humB, blend);
        }

        this.gridR[idx] = r;
        this.gridG[idx] = g;
        this.gridB[idx] = b;
      }
    }

    // Bilinearly upsample the 129x129 grid into 512x512 with micro-dithering to eliminate banding
    const data = this.fieldImageData.data;
    for (let py = 0; py < CHUNK_SIZE; py++) {
      const gy = py >> 2;
      const ty = (py & 3) * 0.25;
      const wy = oy + py;
      const row0 = gy * GRID_DIM;
      const row1 = row0 + GRID_DIM;
      const pxRowOffset = py * CHUNK_SIZE;

      for (let px = 0; px < CHUNK_SIZE; px++) {
        const gx = px >> 2;
        const tx = (px & 3) * 0.25;
        const wx = ox + px;

        const i00 = row0 + gx;
        const i10 = i00 + 1;
        const i01 = row1 + gx;
        const i11 = i01 + 1;

        const w00 = (1 - tx) * (1 - ty);
        const w10 = tx * (1 - ty);
        const w01 = (1 - tx) * ty;
        const w11 = tx * ty;

        const dither = pixelDither(wx, wy);
        const r = this.gridR[i00] * w00 + this.gridR[i10] * w10 + this.gridR[i01] * w01 + this.gridR[i11] * w11 + dither;
        const g = this.gridG[i00] * w00 + this.gridG[i10] * w10 + this.gridG[i01] * w01 + this.gridG[i11] * w11 + dither;
        const b = this.gridB[i00] * w00 + this.gridB[i10] * w10 + this.gridB[i01] * w01 + this.gridB[i11] * w11 + dither;

        const out = (pxRowOffset + px) << 2;
        data[out] = clamp(Math.round(r), 0, 255);
        data[out + 1] = clamp(Math.round(g), 0, 255);
        data[out + 2] = clamp(Math.round(b), 0, 255);
        data[out + 3] = 255;
      }
    }

    ctx.putImageData(this.fieldImageData, 0, 0);
  }

  private precomputePaths(rng: Rng): void {
    const paths = this.world.paths;
    if (!paths || paths.length === 0) return;

    const edgeNoise = makeValueNoise(7919);
    const ribbons: {
      pathIdx: number;
      path: Path2D;
      leftStroke: Path2D;
      rightStroke: Path2D;
      chunkIndices: number[];
      left: Vec2[];
      right: Vec2[];
      center: {
        x: number;
        y: number;
        tx: number;
        ty: number;
        nx: number;
        ny: number;
        ep: number;
      }[];
      width: number;
    }[] = [];

    const isJunctionPoint = (pt: Vec2, selfIdx: number): boolean => {
      for (let oi = 0; oi < paths.length; oi++) {
        if (oi === selfIdx) continue;
        const other = paths[oi];
        const thresh = other.width * 0.72;
        if (distToPolylineSq(pt, other.points) <= thresh * thresh) return true;
      }
      return false;
    };

    const registerOpenEndFade = (
      samples: OpenEndSample[],
      fadeLen: number,
      seedOffset: number
    ): void => {
      if (samples.length < 2) return;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const s of samples) {
        const pad = s.halfW * 1.45 + 18;
        if (s.x - pad < minX) minX = s.x - pad;
        if (s.y - pad < minY) minY = s.y - pad;
        if (s.x + pad > maxX) maxX = s.x + pad;
        if (s.y + pad > maxY) maxY = s.y + pad;
      }
      const fade: OpenEndFade = { samples, fadeLen, minX, minY, maxX, maxY, seedOffset };
      const c0 = Math.max(0, Math.floor(minX / CHUNK_SIZE));
      const c1 = Math.min(this.cols - 1, Math.floor(maxX / CHUNK_SIZE));
      const r0 = Math.max(0, Math.floor(minY / CHUNK_SIZE));
      const r1 = Math.min(this.rows - 1, Math.floor(maxY / CHUNK_SIZE));
      for (let cy = r0; cy <= r1; cy++) {
        for (let cx = c0; cx <= c1; cx++) {
          this.pathFadeBuckets[cy * this.cols + cx].push(fade);
        }
      }
    };

    for (let pi = 0; pi < paths.length; pi++) {
      const p = paths[pi];
      const dense: Vec2[] = [];
      for (let i = 0; i < p.points.length - 1; i++) {
        const a = p.points[i];
        const b = p.points[i + 1];
        const segLen = Math.hypot(b.x - a.x, b.y - a.y);
        const steps = Math.max(1, Math.ceil(segLen / 10));
        for (let s = 0; s < steps; s++) {
          const t = s / steps;
          dense.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
        }
      }
      if (p.points.length > 0) {
        dense.push(p.points[p.points.length - 1]);
      }
      if (dense.length < 2) continue;

      const arc = new Float64Array(dense.length);
      for (let i = 1; i < dense.length; i++) {
        arc[i] = arc[i - 1] + Math.hypot(dense[i].x - dense[i - 1].x, dense[i].y - dense[i - 1].y);
      }
      const totalLen = arc[dense.length - 1];
      const fadeLen = clamp(p.width * 3.4, 125, 160);
      const startIsJunction = isJunctionPoint(dense[0], pi);
      const endIsJunction = isJunctionPoint(dense[dense.length - 1], pi);

      const left: Vec2[] = [];
      const right: Vec2[] = [];
      const center: {
        x: number;
        y: number;
        tx: number;
        ty: number;
        nx: number;
        ny: number;
        ep: number;
      }[] = [];
      const baseHalf = p.width * 0.5;
      const halfWidths = new Float64Array(dense.length);

      for (let i = 0; i < dense.length; i++) {
        const cur = dense[i];
        const prev = dense[Math.max(0, i - 1)];
        const next = dense[Math.min(dense.length - 1, i + 1)];
        const dx = next.x - prev.x;
        const dy = next.y - prev.y;
        const len = Math.hypot(dx, dy) || 1;
        const tx = dx / len;
        const ty = dy / len;
        const nx = -ty;
        const ny = tx;

        const uStart = startIsJunction ? 1 : clamp(arc[i] / fadeLen, 0, 1);
        const uEnd = endIsJunction ? 1 : clamp((totalLen - arc[i]) / fadeLen, 0, 1);
        const ep = Math.min(uStart, uEnd);
        const widthScale = lerp(0.84, 1.0, smoothstep(0.05, 1.0, ep));
        const wobScale = lerp(0.75, 1.0, ep);

        const wobL =
          ((fbm(edgeNoise, cur.x * 0.008, cur.y * 0.008, 2) - 0.5) * (p.width * 0.24) +
            (fbm(edgeNoise, cur.x * 0.045, cur.y * 0.045, 2) - 0.5) * 9) *
          wobScale;
        const wobR =
          ((fbm(edgeNoise, cur.x * 0.008 + 53.1, cur.y * 0.008 + 19.7, 2) - 0.5) *
            (p.width * 0.24) +
            (fbm(edgeNoise, cur.x * 0.045 + 53.1, cur.y * 0.045 + 19.7, 2) - 0.5) * 9) *
          wobScale;

        const halfL = Math.max(p.width * 0.24, baseHalf * widthScale + wobL);
        const halfR = Math.max(p.width * 0.24, baseHalf * widthScale + wobR);
        halfWidths[i] = (halfL + halfR) * 0.5;

        left.push({ x: cur.x + nx * halfL, y: cur.y + ny * halfL });
        right.push({ x: cur.x - nx * halfR, y: cur.y - ny * halfR });
        center.push({ x: cur.x, y: cur.y, tx, ty, nx, ny, ep });

        this.pathGrid.insert(cur.x, cur.y, {
          x: cur.x,
          y: cur.y,
          r: Math.max(halfL, halfR) * 1.15,
          fade: ep,
          pathIdx: pi,
        });
      }

      if (!startIsJunction) {
        const samples: OpenEndSample[] = [];
        for (let i = 0; i < dense.length; i++) {
          samples.push({
            x: dense[i].x,
            y: dense[i].y,
            s: arc[i],
            halfW: halfWidths[i],
          });
          if (arc[i] >= fadeLen + 28) break;
        }
        registerOpenEndFade(samples, fadeLen, (pi * 2 + 1) * 37.3);
      }

      if (!endIsJunction) {
        const samples: OpenEndSample[] = [];
        for (let i = dense.length - 1; i >= 0; i--) {
          const s = totalLen - arc[i];
          samples.push({
            x: dense[i].x,
            y: dense[i].y,
            s,
            halfW: halfWidths[i],
          });
          if (s >= fadeLen + 28) break;
        }
        registerOpenEndFade(samples, fadeLen, (pi * 2 + 2) * 51.7);
      }

      const buildCap = (
        c: { x: number; y: number; tx: number; ty: number; nx: number; ny: number },
        dirSign: 1 | -1,
        capRadius: number
      ): Vec2[] => {
        const cap: Vec2[] = [];
        const steps = 4;
        for (let k = 1; k < steps; k++) {
          const ang = (k / steps) * Math.PI;
          const r =
            capRadius * (0.9 + (fbm(edgeNoise, c.x * 0.04 + k, c.y * 0.04, 2) - 0.5) * 0.22);
          const cos = Math.cos(ang) * dirSign;
          const sin = Math.sin(ang);
          cap.push({
            x: c.x + (c.nx * cos + c.tx * sin * dirSign) * r,
            y: c.y + (c.ny * cos + c.ty * sin * dirSign) * r,
          });
        }
        return cap;
      };

      const endCap = endIsJunction
        ? []
        : buildCap(center[center.length - 1], 1, halfWidths[dense.length - 1]);
      const startCap = startIsJunction ? [] : buildCap(center[0], -1, halfWidths[0]);
      const ring = [...left, ...endCap, ...right.slice().reverse(), ...startCap];
      const ribbonPath = closedPath(ring);
      const leftStroke = openSmoothPath(left);
      const rightStroke = openSmoothPath(right);

      const touched = new Set<number>();
      const pad = p.width * 0.8 + 20;
      for (const pt of ring) {
        const c0 = Math.max(0, Math.floor((pt.x - pad) / CHUNK_SIZE));
        const c1 = Math.min(this.cols - 1, Math.floor((pt.x + pad) / CHUNK_SIZE));
        const r0 = Math.max(0, Math.floor((pt.y - pad) / CHUNK_SIZE));
        const r1 = Math.min(this.rows - 1, Math.floor((pt.y + pad) / CHUNK_SIZE));
        for (let cy = r0; cy <= r1; cy++) {
          for (let cx = c0; cx <= c1; cx++) {
            touched.add(cy * this.cols + cx);
          }
        }
      }

      ribbons.push({
        pathIdx: pi,
        path: ribbonPath,
        leftStroke,
        rightStroke,
        chunkIndices: [...touched],
        left,
        right,
        center,
        width: p.width,
      });
    }

    // Pass 1 (surface canvas): Soft outer verge along path edges (never wrapping open tips)
    for (const r of ribbons) {
      const item: DrawItem = {
        draw(ctx) {
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';
          ctx.strokeStyle = PAL.dirt.edge;
          ctx.globalAlpha = 0.16;
          ctx.lineWidth = 12;
          ctx.stroke(r.leftStroke);
          ctx.stroke(r.rightStroke);
          ctx.globalAlpha = 0.34;
          ctx.lineWidth = 6;
          ctx.stroke(r.leftStroke);
          ctx.stroke(r.rightStroke);
          ctx.globalAlpha = 0.14;
          ctx.lineWidth = 1.1;
          ctx.stroke(r.leftStroke);
          ctx.stroke(r.rightStroke);
        },
      };
      for (const idx of r.chunkIndices) {
        this.pathSurfaceBuckets[idx].push(item);
      }
    }

    // Pass 2 (surface canvas): Continuous 100% opaque solid flat dirt base (seamless across junctions)
    for (const r of ribbons) {
      const item: DrawItem = {
        draw(ctx) {
          ctx.globalAlpha = 1;
          ctx.fillStyle = PAL.dirt.base;
          ctx.fill(r.path);
        },
      };
      for (const idx of r.chunkIndices) {
        this.pathSurfaceBuckets[idx].push(item);
      }
    }

    // Pass 3: Border grass tufts/pebbles + sparse hand-drawn ink details on top
    const drawPebble = (
      ctx: CanvasRenderingContext2D,
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      fill: string,
      fillAlpha: number,
      inkAlpha: number
    ): void => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, TAU);
      ctx.globalAlpha = fillAlpha;
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.globalAlpha = inkAlpha;
      ctx.strokeStyle = PAL.stone.dark;
      ctx.lineWidth = 0.65;
      ctx.stroke();
      ctx.restore();
    };

    const isInsideOtherPath = (x: number, y: number, selfIdx: number): boolean => {
      for (const s of this.pathGrid.queryRadius(x, y, 50)) {
        if (s.pathIdx === selfIdx) continue;
        const dx = s.x - x;
        const dy = s.y - y;
        const r = s.r * 0.9;
        if (dx * dx + dy * dy < r * r) return true;
      }
      return false;
    };

    for (const r of ribbons) {
      // Border tufts & pebbles along both edges (pulled gently inward across dissolving open ends)
      const scatterBorder = (pts: Vec2[]) => {
        for (let i = 1; i < pts.length - 1; i += 3) {
          const pt = pts[i];
          const c = r.center[i];
          if (this.world.mask.at(pt.x, pt.y)) continue;
          if (isInsideOtherPath(pt.x, pt.y, r.pathIdx)) continue;

          const ep = c.ep;
          const reg = this.world.regionAt ? this.world.regionAt(pt.x, pt.y) : 'meadow';
          const tuftColor =
            reg === 'scrubland'
              ? PAL.scrub.dark
              : reg === 'marsh'
                ? PAL.marsh.dark
                : rng.chance(0.35)
                  ? PAL.grass.deep
                  : PAL.grass.tuft;

          if (rng.chance(0.56)) {
            const inward = ep < 0.9 ? (1 - ep) * rng.range(0.1, 0.85) : 0;
            const tx = lerp(pt.x, c.x, inward) + rng.range(-3.5, 3.5);
            const ty = lerp(pt.y, c.y, inward) + rng.range(-3.5, 3.5);
            if (isInsideOtherPath(tx, ty, r.pathIdx)) continue;
            const size = rng.range(4.2, 8.2);
            const alpha = rng.range(0.45, 0.78) * lerp(0.75, 1.0, ep);
            const tuftSeed = rng.int(1, 0x7fffffff);
            this.bucketInsert(this.pathBuckets, tx - 14, ty - 14, tx + 14, ty + 14, {
              draw(ctx) {
                tuft(ctx, new Rng(tuftSeed), tx, ty, size, tuftColor, alpha);
              },
            });
          } else if (ep > 0.2 && rng.chance(0.35 * ep)) {
            const px = pt.x + rng.range(-3, 3);
            const py = pt.y + rng.range(-3, 3);
            const rx = rng.range(1.6, 3.6);
            const ry = rx * rng.range(0.55, 0.85);
            const rot = rng.range(-0.6, 0.6);
            const fill = rng.chance(0.5) ? PAL.stone.base : PAL.dirt.dark;
            const fa = rng.range(0.35, 0.55) * ep;
            const ia = rng.range(0.24, 0.42) * ep;
            this.bucketInsert(this.pathBuckets, px - 8, py - 8, px + 8, py + 8, {
              draw(ctx) {
                drawPebble(ctx, px, py, rx, ry, rot, fill, fa, ia);
              },
            });
          }
        }
      };

      scatterBorder(r.left);
      scatterBorder(r.right);

      // Sparse delicate ink-line details on the dirt surface
      for (let i = 3; i < r.center.length - 3; i += 4) {
        const c = r.center[i];
        if (this.world.mask.at(c.x, c.y)) continue;

        const ep = c.ep;
        const surfacePresence = smoothstep(0.2, 0.88, ep);
        const roll = rng.next();

        if (roll < 0.28 * surfacePresence) {
          // Tiny ink-outlined pebble or 2-pebble cluster
          const latScale = lerp(0.55, 1.0, ep);
          const lat = rng.range(-r.width * 0.34, r.width * 0.34) * latScale;
          const px = c.x + c.nx * lat + rng.range(-3, 3);
          const py = c.y + c.ny * lat + rng.range(-3, 3);
          const rx = rng.range(1.4, 3.0);
          const ry = rx * rng.range(0.55, 0.82);
          const rot = rng.range(-0.5, 0.5);
          const fill = rng.chance(0.55) ? PAL.dirt.dark : PAL.stone.light;
          const fa = rng.range(0.34, 0.52) * surfacePresence;
          const ia = rng.range(0.24, 0.4) * surfacePresence;
          const hasPair = rng.chance(0.35);
          const px2 = px + rng.range(3, 6) * rng.sign();
          const py2 = py + rng.range(-2.5, 2.5);
          const rx2 = rx * rng.range(0.55, 0.8);
          const ry2 = rx2 * 0.72;
          this.bucketInsert(this.pathBuckets, px - 12, py - 12, px + 12, py + 12, {
            draw(ctx) {
              drawPebble(ctx, px, py, rx, ry, rot, fill, fa, ia);
              if (hasPair) {
                drawPebble(ctx, px2, py2, rx2, ry2, -rot, fill, fa * 0.9, ia * 0.9);
              }
            },
          });
        } else if (roll < 0.46 * surfacePresence) {
          // Delicate hand-drawn dirt crack / scuff line
          const latScale = lerp(0.55, 1.0, ep);
          const lat = rng.range(-r.width * 0.32, r.width * 0.32) * latScale;
          const sx = c.x + c.nx * lat;
          const sy = c.y + c.ny * lat;
          const len = rng.range(7, 15);
          const ang = Math.atan2(c.ty, c.tx) + rng.range(-0.45, 0.45);
          const ex = sx + Math.cos(ang) * len;
          const ey = sy + Math.sin(ang) * len;
          const cx = (sx + ex) * 0.5 + rng.range(-2.5, 2.5);
          const cy = (sy + ey) * 0.5 + rng.range(-2.5, 2.5);
          const alpha = rng.range(0.18, 0.32) * surfacePresence;
          const strokeCol = rng.chance(0.6) ? PAL.dirt.edge : PAL.dirt.dark;
          this.bucketInsert(
            this.pathBuckets,
            Math.min(sx, ex) - 6,
            Math.min(sy, ey) - 6,
            Math.max(sx, ex) + 6,
            Math.max(sy, ey) + 6,
            {
              draw(ctx) {
                ctx.save();
                ctx.globalAlpha = alpha;
                ctx.strokeStyle = strokeCol;
                ctx.lineWidth = 0.75;
                ctx.lineCap = 'round';
                ctx.beginPath();
                ctx.moveTo(sx, sy);
                ctx.quadraticCurveTo(cx, cy, ex, ey);
                ctx.stroke();
                ctx.restore();
              },
            }
          );
        } else if (roll < 0.56) {
          // Faint wispy grass blade near the outer third (or creeping inward in the fade zone)
          const side = rng.sign();
          const minLat = ep < 0.75 ? r.width * 0.06 : r.width * 0.24;
          const lat = side * rng.range(minLat, r.width * 0.38);
          const bx = c.x + c.nx * lat;
          const by = c.y + c.ny * lat;
          if (isInsideOtherPath(bx, by, r.pathIdx)) continue;
          const lean = rng.range(-3.5, 3.5);
          const h = rng.range(4.5, 7.5);
          const alpha = rng.range(0.24, 0.42);
          const col = rng.chance(0.65) ? PAL.grass.tuft : PAL.inkSoft;
          this.bucketInsert(this.pathBuckets, bx - 10, by - 12, bx + 10, by + 6, {
            draw(ctx) {
              blade(ctx, bx, by, bx + lean, by - h, lean * 0.5, 0.95, col, alpha);
            },
          });
        }
      }
    }
  }

  private precomputeWater(rng: Rng): void {
    const { left, right, center } = this.world.river;
    const n = left.length;
    const riverRatio = center.length / 220;

    const inWater = (bias = 0) => {
      const i = rng.int(1, n - 2);
      let u = rng.range(0.08, 0.92);
      if (bias && rng.chance(bias)) {
        u = rng.chance(0.5) ? rng.range(0.04, 0.3) : rng.range(0.7, 0.96);
      }
      const a = left[i];
      const b = right[i];
      return {
        x: a.x + (b.x - a.x) * u,
        y: a.y + (b.y - a.y) * u,
        i,
        u,
        w: Math.hypot(b.x - a.x, b.y - a.y),
      };
    };

    const tangentAt = (i: number) => {
      const a = center[Math.max(0, i - 2)];
      const b = center[Math.min(n - 1, i + 2)];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l = Math.hypot(dx, dy) || 1;
      return { x: dx / l, y: dy / l };
    };

    // Broad painted depth bands
    for (let i = 0; i < Math.round(260 * riverRatio); i++) {
      const p = inWater(0.15);
      const rx = p.w * rng.range(0.2, 0.62);
      const ry = rx * rng.range(0.38, 0.85);
      const alpha = rng.range(0.045, 0.14);
      const color = rng.chance(0.58) ? PAL.water.deep : PAL.water.mid;
      const path = closedPath(blobPoints(rng, p.x, p.y, rx, ry, 0.28, 9));
      const pad = rx * 1.3;
      this.bucketInsert(this.waterBuckets, p.x - pad, p.y - pad, p.x + pad, p.y + pad, {
        draw(ctx) {
          ctx.globalAlpha = alpha;
          ctx.fillStyle = color;
          ctx.fill(path);
        },
      });
    }

    // Darker slow-current pools
    for (let i = 0; i < Math.round(150 * riverRatio); i++) {
      const p = inWater(0.25);
      const rx = p.w * rng.range(0.14, 0.4);
      const ry = rx * rng.range(0.32, 0.72);
      const alpha = rng.range(0.04, 0.11);
      const path = closedPath(blobPoints(rng, p.x, p.y, rx, ry, 0.24, 8));
      const pad = rx * 1.3;
      this.bucketInsert(this.waterBuckets, p.x - pad, p.y - pad, p.x + pad, p.y + pad, {
        draw(ctx) {
          ctx.globalAlpha = alpha;
          ctx.fillStyle = PAL.water.shade;
          ctx.fill(path);
        },
      });
    }

    // Soft inner shallows
    for (let i = 0; i < Math.round(170 * riverRatio); i++) {
      const p = inWater(0.85);
      const rx = p.w * rng.range(0.085, 0.26);
      const ry = rx * rng.range(0.4, 0.85);
      const alpha = rng.range(0.035, 0.09);
      const color = rng.chance(0.7) ? PAL.water.light : '#e6f4ee';
      const path = closedPath(blobPoints(rng, p.x, p.y, rx, ry, 0.32, 7));
      const pad = rx * 1.35;
      this.bucketInsert(this.waterBuckets, p.x - pad, p.y - pad, p.x + pad, p.y + pad, {
        draw(ctx) {
          ctx.globalAlpha = alpha;
          ctx.fillStyle = color;
          ctx.fill(path);
        },
      });
    }

    // Floating weed / submerged plant patches
    for (let i = 0; i < Math.round(45 * riverRatio); i++) {
      const p = inWater(0.35);
      const rx = rng.range(8, 24);
      const ry = rx * rng.range(0.35, 0.75);
      const alpha = rng.range(0.06, 0.15);
      const color = rng.chance(0.5) ? PAL.water.weed : '#7a9568';
      const path = closedPath(blobPoints(rng, p.x, p.y, rx, ry, 0.38, 8));
      const strands: { x: number; y: number; cx: number; cy: number; ex: number; ey: number }[] = [];
      const sc = rng.int(1, 3);
      for (let k = 0; k < sc; k++) {
        const x = p.x + rng.range(-rx * 0.3, rx * 0.3);
        const y = p.y + rng.range(-ry * 0.3, ry * 0.3);
        strands.push({
          x,
          y,
          cx: x + rng.range(-4, 4),
          cy: y - 5,
          ex: x + rng.range(-6, 6),
          ey: y - rng.range(8, 14),
        });
      }
      const pad = rx * 1.5;
      this.bucketInsert(this.waterBuckets, p.x - pad, p.y - pad, p.x + pad, p.y + pad, {
        draw(ctx) {
          ctx.globalAlpha = alpha;
          ctx.fillStyle = color;
          ctx.fill(path);
          ctx.globalAlpha = alpha * 0.7;
          ctx.strokeStyle = '#628056';
          ctx.lineWidth = 1;
          ctx.lineCap = 'round';
          for (const s of strands) {
            ctx.beginPath();
            ctx.moveTo(s.x, s.y);
            ctx.quadraticCurveTo(s.cx, s.cy, s.ex, s.ey);
            ctx.stroke();
          }
        },
      });
    }

    // Long current lines
    for (let i = 0; i < Math.round(52 * riverRatio); i++) {
      const p = inWater(0.2);
      const tg = tangentAt(p.i);
      const px = -tg.y;
      const py = tg.x;
      const len = rng.range(30, 84);
      const bow = rng.range(-7, 7);
      const alpha = rng.range(0.07, 0.16);
      const lw = rng.range(1.1, 1.9);
      const x0 = p.x - tg.x * len * 0.5;
      const y0 = p.y - tg.y * len * 0.5;
      const cx = p.x + px * bow;
      const cy = p.y + py * bow;
      const x1 = p.x + tg.x * len * 0.5;
      const y1 = p.y + tg.y * len * 0.5;
      const pad = len * 0.6;
      this.bucketInsert(this.waterBuckets, p.x - pad, p.y - pad, p.x + pad, p.y + pad, {
        draw(ctx) {
          ctx.globalAlpha = alpha;
          ctx.strokeStyle = PAL.water.light;
          ctx.lineWidth = lw;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.quadraticCurveTo(cx, cy, x1, y1);
          ctx.stroke();
        },
      });
    }

    // Caustic cell chains
    for (let c = 0; c < Math.round(54 * riverRatio); c++) {
      const startPt = inWater(1);
      let px = startPt.x;
      let py = startPt.y;
      const tg = tangentAt(startPt.i);
      let heading = Math.atan2(tg.y, tg.x) + rng.range(-0.7, 0.7);
      const steps = rng.int(3, 6);
      const alpha = rng.range(0.08, 0.2);
      const baseWidth = rng.range(0.9, 1.5);
      const segs: {
        x0: number;
        y0: number;
        cx: number;
        cy: number;
        x1: number;
        y1: number;
        a: number;
        color: string;
        lw: number;
      }[] = [];
      let minX = px;
      let maxX = px;
      let minY = py;
      let maxY = py;
      for (let s = 0; s < steps; s++) {
        const len = rng.range(8, 15);
        const nx = px + Math.cos(heading) * len;
        const ny = py + Math.sin(heading) * len;
        const bulge = rng.range(-4.2, 4.2);
        segs.push({
          x0: px,
          y0: py,
          cx: (px + nx) * 0.5 - Math.sin(heading) * bulge,
          cy: (py + ny) * 0.5 + Math.cos(heading) * bulge,
          x1: nx,
          y1: ny,
          a: alpha * rng.range(0.75, 1),
          color: rng.chance(0.25) ? PAL.water.glint : PAL.water.light,
          lw: baseWidth * rng.range(0.85, 1.15),
        });
        minX = Math.min(minX, nx);
        maxX = Math.max(maxX, nx);
        minY = Math.min(minY, ny);
        maxY = Math.max(maxY, ny);
        px = nx;
        py = ny;
        heading += rng.range(-1.1, 1.1);
      }
      this.bucketInsert(this.waterBuckets, minX - 8, minY - 8, maxX + 8, maxY + 8, {
        draw(ctx) {
          ctx.lineCap = 'round';
          for (const sg of segs) {
            ctx.globalAlpha = sg.a;
            ctx.strokeStyle = sg.color;
            ctx.lineWidth = sg.lw;
            ctx.beginPath();
            ctx.moveTo(sg.x0, sg.y0);
            ctx.quadraticCurveTo(sg.cx, sg.cy, sg.x1, sg.y1);
            ctx.stroke();
          }
        },
      });
    }

    // Hand-inked ripple marks
    for (let i = 0; i < Math.round(560 * riverRatio); i++) {
      const p = inWater(0.55);
      const x = p.x;
      const y = p.y;
      const roll = rng.next();
      const alpha = rng.range(0.1, 0.32);
      const color = rng.chance(0.72) ? PAL.water.light : PAL.water.glint;
      const lw = rng.range(0.8, 1.8);
      const path = new Path2D();

      if (roll < 0.42) {
        const len = rng.range(8, 28);
        const lift = rng.range(1.2, 4.2);
        const tilt = rng.range(-0.25, 0.25);
        path.moveTo(x - len / 2, y + tilt * len * 0.2);
        path.quadraticCurveTo(x, y - lift, x + len / 2, y - tilt * len * 0.2);
      } else if (roll < 0.66) {
        const r = rng.range(3.5, 9);
        const start = rng.range(0, TAU);
        const sweep = rng.range(Math.PI * 0.9, Math.PI * 1.8);
        const dir = rng.chance(0.5) ? 1 : -1;
        for (let s = 0; s <= 10; s++) {
          const t = s / 10;
          const a = start + dir * sweep * t;
          const rr = r * (0.55 + t * 0.55);
          const px = x + Math.cos(a) * rr;
          const py = y + Math.sin(a) * rr * 0.72;
          if (s === 0) path.moveTo(px, py);
          else path.lineTo(px, py);
        }
      } else if (roll < 0.84) {
        const r = rng.range(5, 13);
        const start = rng.range(0, TAU);
        const sweep = rng.range(Math.PI * 1.1, Math.PI * 1.85);
        const squash = rng.range(0.55, 0.85);
        for (let s = 0; s <= 10; s++) {
          const t = s / 10;
          const a = start + sweep * t;
          const rr = r * (0.85 + Math.sin(t * Math.PI) * 0.2);
          const px = x + Math.cos(a) * rr;
          const py = y + Math.sin(a) * rr * squash;
          if (s === 0) path.moveTo(px, py);
          else path.lineTo(px, py);
        }
      } else if (roll < 0.94) {
        const len = rng.range(10, 24);
        const lift = rng.range(1.5, 3.5);
        for (let k = 0; k < 2; k++) {
          const yy = y + k * rng.range(3, 5);
          const ll = len * (1 - k * 0.18);
          path.moveTo(x - ll / 2, yy);
          path.quadraticCurveTo(x, yy - lift, x + ll / 2, yy);
        }
      } else {
        const len = rng.range(3, 8);
        path.moveTo(x - len / 2, y);
        path.lineTo(x + len / 2, y + rng.range(-0.8, 0.8));
      }

      this.bucketInsert(this.waterBuckets, x - 20, y - 20, x + 20, y + 20, {
        draw(ctx) {
          ctx.globalAlpha = alpha;
          ctx.strokeStyle = color;
          ctx.lineWidth = lw;
          ctx.lineCap = 'round';
          ctx.stroke(path);
        },
      });
    }

    // Brighter caustic highlights near mid-stream
    for (let i = 0; i < Math.round(110 * riverRatio); i++) {
      const p = inWater(0.3);
      const r = rng.range(6, 16);
      const start = rng.range(0, TAU);
      const sweep = rng.range(Math.PI * 0.7, Math.PI * 1.4);
      const sq = rng.range(0.55, 0.8);
      const alpha = rng.range(0.05, 0.13);
      const lw = rng.range(0.8, 1.4);
      const path = new Path2D();
      for (let s = 0; s <= 8; s++) {
        const t = s / 8;
        const a = start + sweep * t;
        const px = p.x + Math.cos(a) * r;
        const py = p.y + Math.sin(a) * r * sq;
        if (s === 0) path.moveTo(px, py);
        else path.lineTo(px, py);
      }
      this.bucketInsert(this.waterBuckets, p.x - 20, p.y - 20, p.x + 20, p.y + 20, {
        draw(ctx) {
          ctx.globalAlpha = alpha;
          ctx.strokeStyle = '#f3fbf8';
          ctx.lineWidth = lw;
          ctx.lineCap = 'round';
          ctx.stroke(path);
        },
      });
    }
  }

  private precomputeBanks(rng: Rng): void {
    const edge = this.world.river.edge;
    for (let i = 0; i < edge.length; i += 2) {
      const pt = edge[i];
      if (pt.x < -20 || pt.y < -20 || pt.x > this.world.W + 20 || pt.y > this.world.H + 20) continue;
      if (!rng.chance(0.75)) continue;

      const hasMoss = rng.chance(0.5);
      const mossRx = rng.range(6, 14);
      const mossRy = rng.range(3, 6);
      const n = rng.int(2, 4);
      const blades: {
        x0: number;
        y0: number;
        x1: number;
        y1: number;
        bow: number;
        w: number;
        color: string;
        a: number;
      }[] = [];
      for (let b = 0; b < n; b++) {
        const inward = -pt.nx * rng.range(1, 6);
        const inwardY = -pt.ny * rng.range(1, 6);
        const len = rng.range(7, 16);
        blades.push({
          x0: pt.x + rng.range(-5, 5),
          y0: pt.y + rng.range(-2, 2),
          x1: pt.x + inward + rng.range(-3, 3),
          y1: pt.y + inwardY - len,
          bow: rng.range(-3, 3),
          w: rng.range(1.4, 2.4),
          color: rng.chance(0.4) ? PAL.grass.tuftLight : PAL.grass.tuft,
          a: rng.range(0.55, 0.9),
        });
      }

      this.bucketInsert(this.bankBuckets, pt.x - 24, pt.y - 26, pt.x + 24, pt.y + 18, {
        draw(ctx) {
          if (hasMoss) {
            ctx.save();
            ctx.translate(pt.x, pt.y + 2);
            ctx.scale(1, mossRy / mossRx);
            const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, mossRx);
            grad.addColorStop(0, 'rgba(147, 164, 79, 0.26)');
            grad.addColorStop(0.55, 'rgba(147, 164, 79, 0.12)');
            grad.addColorStop(1, 'rgba(147, 164, 79, 0)');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(0, 0, mossRx, 0, TAU);
            ctx.fill();
            ctx.restore();
          }
          for (const bl of blades) {
            blade(ctx, bl.x0, bl.y0, bl.x1, bl.y1, bl.bow, bl.w, bl.color, bl.a);
          }
        },
      });
    }
  }

  private dirtFadeAt(x: number, y: number): number {
    const near = this.pathGrid.queryRadius(x, y, 48);
    let maxCov = 0;
    for (const p of near) {
      const dx = p.x - x;
      const dy = p.y - y;
      const d2 = dx * dx + dy * dy;
      const r2 = p.r * p.r;
      if (d2 < r2) {
        const edgeCov = smoothstep(1.0, 0.72, Math.sqrt(d2) / p.r);
        const cov = p.fade * edgeCov;
        if (cov > maxCov) maxCov = cov;
      }
    }
    return maxCov;
  }

  private paintChunkDetail(
    ctx: CanvasRenderingContext2D,
    ox: number,
    oy: number,
    rng: Rng
  ): void {
    const count = Math.round(6500 * (CHUNK_SIZE / 1024) * (CHUNK_SIZE / 1024));
    for (let i = 0; i < count; i++) {
      const x = ox + rng.range(0, CHUNK_SIZE);
      const y = oy + rng.range(0, CHUNK_SIZE);
      if (x >= this.world.W || y >= this.world.H) continue;
      if (this.world.mask.at(x, y)) continue;

      const dirtCov = this.dirtFadeAt(x, y);
      if (dirtCov > 0 && rng.next() < dirtCov) {
        // Sparse tiny pebbles / grit specks on worn dirt paths (thinning out at fading ends)
        if (rng.chance(0.22 * dirtCov)) {
          ctx.globalAlpha = rng.range(0.16, 0.34) * dirtCov;
          ctx.fillStyle = rng.chance(0.5) ? PAL.dirt.dark : PAL.stone.base;
          ctx.beginPath();
          ctx.ellipse(x, y, rng.range(1, 2.5), rng.range(0.7, 1.6), 0, 0, TAU);
          ctx.fill();
        }
        continue;
      }

      const reg = this.world.regionAt ? this.world.regionAt(x, y) : 'meadow';
      const tuftColor =
        reg === 'scrubland'
          ? PAL.scrub.dark
          : reg === 'marsh'
            ? PAL.marsh.dark
            : PAL.grass.tuft;
      const dotColor =
        reg === 'scrubland'
          ? PAL.dirt.dark
          : reg === 'woods'
            ? PAL.moss.dark
            : PAL.grass.deep;

      const roll = rng.next();
      if (roll < 0.62) {
        tuft(ctx, rng, x, y, rng.range(3.5, 8), tuftColor, rng.range(0.25, 0.5));
      } else if (roll < 0.86) {
        ctx.globalAlpha = rng.range(0.2, 0.4);
        ctx.fillStyle = dotColor;
        ctx.beginPath();
        ctx.ellipse(x, y, rng.range(1, 2.6), rng.range(0.8, 1.8), 0, 0, TAU);
        ctx.fill();
      } else {
        ctx.globalAlpha = rng.range(0.18, 0.35);
        ctx.strokeStyle = tuftColor;
        ctx.lineWidth = 1.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + rng.range(-4, 4), y + rng.range(-3, 3));
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  private bakeChunk(cell: ChunkCell): void {
    if (cell.baked) return;
    cell.baked = true;
    this.unbakedCount--;

    const canvas = document.createElement('canvas');
    canvas.width = CHUNK_SIZE;
    canvas.height = CHUNK_SIZE;
    const ctx = canvas.getContext('2d')!;

    this.paintGroundField(ctx, cell.ox, cell.oy);

    ctx.save();
    ctx.translate(-cell.ox, -cell.oy);

    const idx = cell.cy * this.cols + cell.cx;
    const surfaceItems = this.pathSurfaceBuckets[idx];
    if (surfaceItems.length > 0) {
      this.pathCtx.clearRect(0, 0, CHUNK_SIZE, CHUNK_SIZE);
      this.pathCtx.save();
      this.pathCtx.translate(-cell.ox, -cell.oy);
      for (const item of surfaceItems) {
        item.draw(this.pathCtx);
      }
      this.pathCtx.restore();

      const fades = this.pathFadeBuckets[idx];
      for (const fade of fades) {
        const lx0 = Math.max(0, Math.floor(fade.minX - cell.ox));
        const ly0 = Math.max(0, Math.floor(fade.minY - cell.oy));
        const lx1 = Math.min(CHUNK_SIZE, Math.ceil(fade.maxX - cell.ox));
        const ly1 = Math.min(CHUNK_SIZE, Math.ceil(fade.maxY - cell.oy));
        const w = lx1 - lx0;
        const h = ly1 - ly0;
        if (w <= 0 || h <= 0) continue;

        const img = this.pathCtx.getImageData(lx0, ly0, w, h);
        const data = img.data;
        for (let py = 0; py < h; py++) {
          const wy = cell.oy + ly0 + py + 0.5;
          const rowOff = py * w;
          for (let px = 0; px < w; px++) {
            const out = (rowOff + px) << 2;
            const a = data[out + 3];
            if (a === 0) continue;
            const wx = cell.ox + lx0 + px + 0.5;
            const keep = evaluateOpenEndKeep(fade, wx, wy, this.endFadeNoise);
            if (keep < 1) {
              data[out + 3] = Math.round(a * keep);
            }
          }
        }
        this.pathCtx.putImageData(img, lx0, ly0);
      }

      ctx.drawImage(this.pathCanvas, cell.ox, cell.oy);
    }

    for (const item of this.pathBuckets[idx]) {
      item.draw(ctx);
    }
    ctx.globalAlpha = 1;

    // Water body with softly feathered bank shadow
    const path = this.world.river.path;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(88, 102, 58, 0.05)';
    ctx.lineWidth = 38;
    ctx.stroke(path);
    ctx.strokeStyle = 'rgba(88, 102, 58, 0.07)';
    ctx.lineWidth = 24;
    ctx.stroke(path);
    ctx.strokeStyle = 'rgba(88, 102, 58, 0.08)';
    ctx.lineWidth = 12;
    ctx.stroke(path);
    ctx.restore();

    ctx.fillStyle = PAL.water.base;
    ctx.fill(path);

    ctx.save();
    ctx.clip(path);
    for (const item of this.waterBuckets[idx]) {
      item.draw(ctx);
    }
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = PAL.water.light;
    ctx.lineWidth = 18;
    ctx.lineJoin = 'round';
    ctx.stroke(path);
    ctx.globalAlpha = 0.16;
    ctx.strokeStyle = '#e8f5ef';
    ctx.lineWidth = 6;
    ctx.stroke(path);
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = 'rgba(70, 95, 78, 0.28)';
    ctx.lineWidth = 3.2;
    ctx.lineJoin = 'round';
    ctx.stroke(path);
    ctx.strokeStyle = 'rgba(122, 152, 126, 0.28)';
    ctx.lineWidth = 1.2;
    ctx.stroke(path);
    ctx.restore();

    for (const item of this.bankBuckets[idx]) {
      item.draw(ctx);
    }
    ctx.globalAlpha = 1;

    const chunkSeed =
      (this.detailSeed ^ Math.imul(cell.cx, 73856093) ^ Math.imul(cell.cy, 19349663)) >>> 0;
    this.paintChunkDetail(ctx, cell.ox, cell.oy, new Rng(chunkSeed || 1));

    ctx.restore();

    const sprite = new Sprite(Texture.from(canvas));
    sprite.position.set(cell.ox, cell.oy);
    sprite.visible = false;
    cell.sprite = sprite;
    this.container.addChild(sprite);
  }

  private chunkRange(bounds: Bounds, pad: number): {
    minCx: number;
    maxCx: number;
    minCy: number;
    maxCy: number;
  } {
    return {
      minCx: Math.max(0, Math.ceil((bounds.left - pad) / CHUNK_SIZE) - 1),
      maxCx: Math.min(this.cols - 1, Math.floor((bounds.right + pad) / CHUNK_SIZE)),
      minCy: Math.max(0, Math.ceil((bounds.top - pad) / CHUNK_SIZE) - 1),
      maxCy: Math.min(this.rows - 1, Math.floor((bounds.bottom + pad) / CHUNK_SIZE)),
    };
  }

  private updateVisibility(bounds: Bounds): void {
    for (let i = 0; i < this.visibleChunks.length; i++) {
      const sp = this.visibleChunks[i].sprite;
      if (sp) sp.visible = false;
    }
    this.visibleChunks.length = 0;

    const { minCx, maxCx, minCy, maxCy } = this.chunkRange(bounds, 64);
    for (let cy = minCy; cy <= maxCy; cy++) {
      const rowOffset = cy * this.cols;
      for (let cx = minCx; cx <= maxCx; cx++) {
        const cell = this.chunks[rowOffset + cx];
        if (cell.sprite) {
          cell.sprite.visible = true;
          this.visibleChunks.push(cell);
        }
      }
    }
  }

  private findNearestUnbaked(bounds: Bounds, pad: number): ChunkCell | null {
    if (this.unbakedCount <= 0) return null;
    const vcx = (bounds.left + bounds.right) * 0.5;
    const vcy = (bounds.top + bounds.bottom) * 0.5;
    let best: ChunkCell | null = null;
    let bestD2 = Infinity;

    const { minCx, maxCx, minCy, maxCy } = this.chunkRange(bounds, pad);
    for (let cy = minCy; cy <= maxCy; cy++) {
      const rowOffset = cy * this.cols;
      for (let cx = minCx; cx <= maxCx; cx++) {
        const cell = this.chunks[rowOffset + cx];
        if (cell.baked) continue;
        const dx = cell.ox + CHUNK_SIZE * 0.5 - vcx;
        const dy = cell.oy + CHUNK_SIZE * 0.5 - vcy;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = cell;
        }
      }
    }
    return best;
  }

  private scheduleIdlePrebake(): void {
    if (this.idleScheduled || this.unbakedCount <= 0) return;
    if (!this.findNearestUnbaked(this.lastBounds, CHUNK_SIZE * 1.5)) return;
    this.idleScheduled = true;

    const run = (deadline?: { timeRemaining: () => number; didTimeout: boolean }) => {
      this.idleScheduled = false;
      const next = this.findNearestUnbaked(this.lastBounds, CHUNK_SIZE * 1.5);
      if (next && (!deadline || deadline.didTimeout || deadline.timeRemaining() > 4)) {
        this.bakeChunk(next);
        this.updateVisibility(this.lastBounds);
      }
      if (this.unbakedCount > 0 && this.findNearestUnbaked(this.lastBounds, CHUNK_SIZE * 1.5)) {
        this.scheduleIdlePrebake();
      }
    };

    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(run, { timeout: 120 });
    } else {
      setTimeout(() => run(), 32);
    }
  }

  update(bounds: Bounds): void {
    this.lastBounds = bounds;
    if (this.unbakedCount > 0) {
      // Synchronously bake at most 1 unbaked chunk per frame if it is within visible margin
      const urgent = this.findNearestUnbaked(bounds, 64);
      if (urgent) {
        this.bakeChunk(urgent);
      } else {
        this.scheduleIdlePrebake();
      }
    }
    this.updateVisibility(bounds);
  }
}
