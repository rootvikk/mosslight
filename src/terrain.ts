import { Container, Sprite, Texture } from 'pixi.js';
import { PAL } from './palette.ts';
import { blobPoints, closedPath, tuft, blade, TAU } from './brush.ts';
import { Rng, fbm, makeValueNoise } from './rng.ts';
import { SpatialGrid } from './spatial.ts';
import type { Bounds, Vec2, World } from './types.ts';

export const CHUNK_SIZE = 512;

interface DrawItem {
  draw: (ctx: CanvasRenderingContext2D) => void;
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
  private readonly grassBuckets: DrawItem[][];
  private readonly pathBuckets: DrawItem[][];
  private readonly waterBuckets: DrawItem[][];
  private readonly bankBuckets: DrawItem[][];
  private readonly pathGrid: SpatialGrid<{ x: number; y: number; r: number }>;
  private readonly detailSeed: number;
  private lastBounds: Bounds;
  private idleScheduled = false;

  constructor(world: World, rng: Rng, initialBounds: Bounds, detailSeed = 9001) {
    this.world = world;
    this.detailSeed = detailSeed;
    this.lastBounds = initialBounds;
    this.cols = Math.ceil(world.W / CHUNK_SIZE);
    this.rows = Math.ceil(world.H / CHUNK_SIZE);
    const total = this.cols * this.rows;

    this.grassBuckets = Array.from({ length: total }, () => []);
    this.pathBuckets = Array.from({ length: total }, () => []);
    this.waterBuckets = Array.from({ length: total }, () => []);
    this.bankBuckets = Array.from({ length: total }, () => []);
    this.pathGrid = new SpatialGrid<{ x: number; y: number; r: number }>(256);

    if (world.paths) {
      for (const p of world.paths) {
        const pts = p.points;
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i];
          const b = pts[Math.min(i + 1, pts.length - 1)];
          const segLen = Math.hypot(b.x - a.x, b.y - a.y);
          const steps = Math.max(1, Math.ceil(segLen / 14));
          for (let s = 0; s < steps; s++) {
            const t = s / steps;
            const px = a.x + (b.x - a.x) * t;
            const py = a.y + (b.y - a.y) * t;
            this.pathGrid.insert(px, py, { x: px, y: py, r: p.width * 0.58 });
          }
        }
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

    this.precomputeGrass(rng);
    this.precomputeClusterGround(rng);
    this.precomputePaths(rng);
    this.precomputeWater(rng);
    this.precomputeBanks(rng);

    // Synchronously bake initial viewport chunks around start
    for (const cell of this.chunks) {
      if (this.intersects(cell, initialBounds, 128)) {
        this.bakeChunk(cell);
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

  private precomputeGrass(rng: Rng): void {
    const areaRatio = (this.world.W * this.world.H) / (2200 * 2200);
    const patchCount = Math.round(920 * areaRatio);
    for (let i = 0; i < patchCount; i++) {
      const cx = rng.range(0, this.world.W);
      const cy = rng.range(0, this.world.H);
      const rx = rng.range(80, 340);
      const ry = rx * rng.range(0.45, 0.9);
      const reg = this.world.regionAt ? this.world.regionAt(cx, cy) : 'meadow';
      const tone =
        reg === 'woods'
          ? rng.pick([PAL.grass.dark, PAL.grass.deep, PAL.moss.base, PAL.grass.dark])
          : reg === 'marsh'
            ? rng.pick([PAL.marsh.base, PAL.marsh.dark, PAL.marsh.light, PAL.grass.deep])
            : reg === 'scrubland'
              ? rng.pick([PAL.scrub.base, PAL.scrub.light, PAL.scrub.dark, PAL.scrub.sand])
              : rng.pick([PAL.grass.light, PAL.grass.light, PAL.grass.base, PAL.grass.dark]);
      const alpha = reg === 'meadow' ? rng.range(0.08, 0.22) : rng.range(0.14, 0.34);
      const path = closedPath(blobPoints(rng, cx, cy, rx, ry, 0.24, 9));
      const pad = rx * 1.3;
      this.bucketInsert(this.grassBuckets, cx - pad, cy - pad, cx + pad, cy + pad, {
        draw(ctx) {
          ctx.globalAlpha = alpha;
          ctx.fillStyle = tone;
          ctx.fill(path);
        },
      });
    }

    const clumpCount = Math.round(1600 * areaRatio);
    for (let i = 0; i < clumpCount; i++) {
      const cx = rng.range(0, this.world.W);
      const cy = rng.range(0, this.world.H);
      const rx = rng.range(16, 62);
      const ry = rx * rng.range(0.5, 0.9);
      const alpha = rng.range(0.06, 0.15);
      const reg = this.world.regionAt ? this.world.regionAt(cx, cy) : 'meadow';
      const color =
        reg === 'woods'
          ? rng.chance(0.75)
            ? PAL.grass.dark
            : PAL.grass.deep
          : reg === 'marsh'
            ? rng.chance(0.65)
              ? PAL.marsh.dark
              : PAL.grass.deep
            : reg === 'scrubland'
              ? rng.chance(0.6)
                ? PAL.scrub.sand
                : PAL.scrub.dark
              : rng.chance(0.65)
                ? PAL.grass.dark
                : PAL.grass.light;
      const path = closedPath(blobPoints(rng, cx, cy, rx, ry, 0.3, 7));
      const pad = rx * 1.35;
      this.bucketInsert(this.grassBuckets, cx - pad, cy - pad, cx + pad, cy + pad, {
        draw(ctx) {
          ctx.globalAlpha = alpha;
          ctx.fillStyle = color;
          ctx.fill(path);
        },
      });
    }
  }

  private precomputeClusterGround(rng: Rng): void {
    const shadowColor = '#2e351f';
    for (const p of this.world.props) {
      if (p.type === 'tree') {
        const reg = this.world.regionAt ? this.world.regionAt(p.x, p.y) : 'meadow';
        const rx = rng.range(58, 88) * p.scale;
        const ry = rx * rng.range(0.5, 0.65);
        const cx = p.x + rng.range(-6, 6);
        const cy = p.y + rng.range(0, 6);
        const outerColor =
          reg === 'scrubland' ? PAL.scrub.dark : reg === 'marsh' ? PAL.marsh.dark : PAL.moss.dark;
        const innerColor = reg === 'scrubland' ? PAL.dirt.dark : PAL.moss.humus;
        const outerAlpha = reg === 'meadow' ? rng.range(0.24, 0.34) : rng.range(0.3, 0.44);
        const innerAlpha = rng.range(0.2, 0.32);
        const outerPath = closedPath(blobPoints(rng, cx, cy, rx, ry, 0.28, 8));
        const innerPath = closedPath(blobPoints(rng, cx, cy + 2, rx * 0.56, ry * 0.52, 0.24, 7));

        // Soft canopy + trunk contact oval shadow
        const shRx = 46 * p.scale;
        const shRy = 22 * p.scale;
        const trunkRx = 20 * p.scale;
        const trunkRy = 10 * p.scale;
        const pad = rx * 1.35;
        this.bucketInsert(this.grassBuckets, cx - pad, cy - pad, cx + pad, cy + pad, {
          draw(ctx) {
            ctx.globalAlpha = outerAlpha;
            ctx.fillStyle = outerColor;
            ctx.fill(outerPath);
            ctx.globalAlpha = innerAlpha;
            ctx.fillStyle = innerColor;
            ctx.fill(innerPath);

            ctx.globalAlpha = 0.16;
            ctx.fillStyle = shadowColor;
            ctx.beginPath();
            ctx.ellipse(p.x + 5, p.y + 2, shRx, shRy, 0, 0, TAU);
            ctx.fill();

            ctx.globalAlpha = 0.22;
            ctx.beginPath();
            ctx.ellipse(p.x + 2, p.y + 1, trunkRx, trunkRy, 0, 0, TAU);
            ctx.fill();
          },
        });
      } else if (p.type === 'bush') {
        const rx = 38 * p.scale;
        const ry = 18 * p.scale;
        const mossPath = closedPath(blobPoints(rng, p.x, p.y + 2, rx * 1.25, ry * 1.3, 0.25, 7));
        const pad = rx * 1.6;
        this.bucketInsert(this.grassBuckets, p.x - pad, p.y - pad, p.x + pad, p.y + pad, {
          draw(ctx) {
            ctx.globalAlpha = 0.2;
            ctx.fillStyle = PAL.moss.dark;
            ctx.fill(mossPath);

            ctx.globalAlpha = 0.18;
            ctx.fillStyle = shadowColor;
            ctx.beginPath();
            ctx.ellipse(p.x + 3, p.y + 1, rx, ry, 0, 0, TAU);
            ctx.fill();
          },
        });
      } else if (p.type === 'stone' || p.type === 'log' || p.type === 'stump') {
        const scaleMult = p.type === 'stump' ? 0.68 : 1;
        const rx = rng.range(30, 46) * p.scale * scaleMult;
        const ry = rx * 0.52;
        const path = closedPath(blobPoints(rng, p.x, p.y + 2, rx * 1.15, ry * 1.15, 0.24, 7));
        const pad = rx * 1.4;
        this.bucketInsert(this.grassBuckets, p.x - pad, p.y - pad, p.x + pad, p.y + pad, {
          draw(ctx) {
            ctx.globalAlpha = 0.22;
            ctx.fillStyle = PAL.dirt.dark;
            ctx.fill(path);

            ctx.globalAlpha = 0.2;
            ctx.fillStyle = shadowColor;
            ctx.beginPath();
            ctx.ellipse(p.x + 2, p.y + 1, rx * 0.85, ry * 0.82, 0, 0, TAU);
            ctx.fill();
          },
        });
      }
    }
  }

  private precomputePaths(rng: Rng): void {
    const paths = this.world.paths;
    if (!paths || paths.length === 0) return;

    const edgeNoise = makeValueNoise(7919);
    const ribbons: {
      path: Path2D;
      chunkIndices: number[];
      left: Vec2[];
      right: Vec2[];
      center: { x: number; y: number; tx: number; ty: number; nx: number; ny: number }[];
      width: number;
    }[] = [];

    for (const p of paths) {
      const dense: Vec2[] = [];
      for (let i = 0; i < p.points.length - 1; i++) {
        const a = p.points[i];
        const b = p.points[i + 1];
        const segLen = Math.hypot(b.x - a.x, b.y - a.y);
        const steps = Math.max(1, Math.ceil(segLen / 14));
        for (let s = 0; s < steps; s++) {
          const t = s / steps;
          dense.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
        }
      }
      if (p.points.length > 0) {
        dense.push(p.points[p.points.length - 1]);
      }
      if (dense.length < 2) continue;

      const left: Vec2[] = [];
      const right: Vec2[] = [];
      const center: { x: number; y: number; tx: number; ty: number; nx: number; ny: number }[] = [];
      const baseHalf = p.width * 0.5;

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

        const wobL =
          (fbm(edgeNoise, cur.x * 0.008, cur.y * 0.008, 2) - 0.5) * (p.width * 0.24) +
          (fbm(edgeNoise, cur.x * 0.045, cur.y * 0.045, 2) - 0.5) * 9;
        const wobR =
          (fbm(edgeNoise, cur.x * 0.008 + 53.1, cur.y * 0.008 + 19.7, 2) - 0.5) *
            (p.width * 0.24) +
          (fbm(edgeNoise, cur.x * 0.045 + 53.1, cur.y * 0.045 + 19.7, 2) - 0.5) * 9;

        const halfL = Math.max(p.width * 0.3, baseHalf + wobL);
        const halfR = Math.max(p.width * 0.3, baseHalf + wobR);

        left.push({ x: cur.x + nx * halfL, y: cur.y + ny * halfL });
        right.push({ x: cur.x - nx * halfR, y: cur.y - ny * halfR });
        center.push({ x: cur.x, y: cur.y, tx, ty, nx, ny });
      }

      // Rounded organic end caps
      const buildCap = (
        c: { x: number; y: number; tx: number; ty: number; nx: number; ny: number },
        dirSign: 1 | -1
      ): Vec2[] => {
        const cap: Vec2[] = [];
        const steps = 4;
        for (let k = 1; k < steps; k++) {
          const ang = (k / steps) * Math.PI;
          const r =
            baseHalf * (0.9 + (fbm(edgeNoise, c.x * 0.04 + k, c.y * 0.04, 2) - 0.5) * 0.22);
          const cos = Math.cos(ang) * dirSign;
          const sin = Math.sin(ang);
          cap.push({
            x: c.x + (c.nx * cos + c.tx * sin * dirSign) * r,
            y: c.y + (c.ny * cos + c.ty * sin * dirSign) * r,
          });
        }
        return cap;
      };

      const endCap = buildCap(center[center.length - 1], 1);
      const startCap = buildCap(center[0], -1);
      const ring = [...left, ...endCap, ...right.slice().reverse(), ...startCap];
      const ribbonPath = closedPath(ring);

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
        path: ribbonPath,
        chunkIndices: [...touched],
        left,
        right,
        center,
        width: p.width,
      });
    }

    // Pass 1: Soft outer verge & faint contour beneath all paths
    for (const r of ribbons) {
      const item: DrawItem = {
        draw(ctx) {
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';
          ctx.globalAlpha = 0.46;
          ctx.strokeStyle = PAL.dirt.edge;
          ctx.lineWidth = 6;
          ctx.stroke(r.path);
          ctx.globalAlpha = 0.14;
          ctx.strokeStyle = PAL.inkSoft;
          ctx.lineWidth = 1.6;
          ctx.stroke(r.path);
        },
      };
      for (const idx of r.chunkIndices) {
        this.pathBuckets[idx].push(item);
      }
    }

    // Pass 2: Continuous 100% opaque solid flat dirt base (seamless across junctions)
    for (const r of ribbons) {
      const item: DrawItem = {
        draw(ctx) {
          ctx.globalAlpha = 1;
          ctx.fillStyle = PAL.dirt.base;
          ctx.fill(r.path);
        },
      };
      for (const idx of r.chunkIndices) {
        this.pathBuckets[idx].push(item);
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
      ctx.strokeStyle = PAL.inkSoft;
      ctx.lineWidth = 0.9;
      ctx.stroke();
      ctx.restore();
    };

    for (const r of ribbons) {
      // Border tufts & pebbles along both edges
      const scatterBorder = (pts: Vec2[]) => {
        for (let i = 1; i < pts.length - 1; i += 2) {
          const pt = pts[i];
          if (this.world.mask.at(pt.x, pt.y)) continue;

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
            const tx = pt.x + rng.range(-3.5, 3.5);
            const ty = pt.y + rng.range(-3.5, 3.5);
            const size = rng.range(4.2, 8.2);
            const alpha = rng.range(0.45, 0.78);
            const tuftSeed = rng.int(1, 0x7fffffff);
            this.bucketInsert(this.pathBuckets, tx - 14, ty - 14, tx + 14, ty + 14, {
              draw(ctx) {
                tuft(ctx, new Rng(tuftSeed), tx, ty, size, tuftColor, alpha);
              },
            });
          } else if (rng.chance(0.35)) {
            const px = pt.x + rng.range(-3, 3);
            const py = pt.y + rng.range(-3, 3);
            const rx = rng.range(1.6, 3.6);
            const ry = rx * rng.range(0.55, 0.85);
            const rot = rng.range(-0.6, 0.6);
            const fill = rng.chance(0.5) ? PAL.stone.base : PAL.dirt.dark;
            const fa = rng.range(0.35, 0.55);
            const ia = rng.range(0.24, 0.42);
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
      for (let i = 2; i < r.center.length - 2; i += 3) {
        const c = r.center[i];
        if (this.world.mask.at(c.x, c.y)) continue;

        const roll = rng.next();
        if (roll < 0.28) {
          // Tiny ink-outlined pebble or 2-pebble cluster
          const lat = rng.range(-r.width * 0.34, r.width * 0.34);
          const px = c.x + c.nx * lat + rng.range(-3, 3);
          const py = c.y + c.ny * lat + rng.range(-3, 3);
          const rx = rng.range(1.4, 3.0);
          const ry = rx * rng.range(0.55, 0.82);
          const rot = rng.range(-0.5, 0.5);
          const fill = rng.chance(0.55) ? PAL.dirt.dark : PAL.stone.light;
          const fa = rng.range(0.34, 0.52);
          const ia = rng.range(0.24, 0.4);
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
        } else if (roll < 0.46) {
          // Delicate hand-drawn dirt crack / scuff line
          const lat = rng.range(-r.width * 0.32, r.width * 0.32);
          const sx = c.x + c.nx * lat;
          const sy = c.y + c.ny * lat;
          const len = rng.range(7, 15);
          const ang = Math.atan2(c.ty, c.tx) + rng.range(-0.45, 0.45);
          const ex = sx + Math.cos(ang) * len;
          const ey = sy + Math.sin(ang) * len;
          const cx = (sx + ex) * 0.5 + rng.range(-2.5, 2.5);
          const cy = (sy + ey) * 0.5 + rng.range(-2.5, 2.5);
          const alpha = rng.range(0.18, 0.32);
          const strokeCol = rng.chance(0.6) ? PAL.inkSoft : PAL.dirt.dark;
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
                ctx.lineWidth = 0.95;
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
          // Faint wispy grass blade near the outer third of the path
          const side = rng.sign();
          const lat = side * rng.range(r.width * 0.24, r.width * 0.38);
          const bx = c.x + c.nx * lat;
          const by = c.y + c.ny * lat;
          const lean = rng.range(-3.5, 3.5);
          const h = rng.range(4.5, 7.5);
          const alpha = rng.range(0.24, 0.4);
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
            ctx.globalAlpha = 0.25;
            ctx.fillStyle = PAL.grass.deep;
            ctx.beginPath();
            ctx.ellipse(pt.x, pt.y + 2, mossRx, mossRy, 0, 0, TAU);
            ctx.fill();
          }
          for (const bl of blades) {
            blade(ctx, bl.x0, bl.y0, bl.x1, bl.y1, bl.bow, bl.w, bl.color, bl.a);
          }
        },
      });
    }
  }

  private isOnDirtPath(x: number, y: number): boolean {
    const near = this.pathGrid.queryRadius(x, y, 48);
    for (const p of near) {
      const dx = p.x - x;
      const dy = p.y - y;
      if (dx * dx + dy * dy < p.r * p.r) return true;
    }
    return false;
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

      if (this.isOnDirtPath(x, y)) {
        // Sparse tiny pebbles / grit specks on worn dirt paths
        if (rng.chance(0.22)) {
          ctx.globalAlpha = rng.range(0.16, 0.34);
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

    const canvas = document.createElement('canvas');
    canvas.width = CHUNK_SIZE;
    canvas.height = CHUNK_SIZE;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = PAL.grass.base;
    ctx.fillRect(0, 0, CHUNK_SIZE, CHUNK_SIZE);

    ctx.save();
    ctx.translate(-cell.ox, -cell.oy);

    const idx = cell.cy * this.cols + cell.cx;
    for (const item of this.grassBuckets[idx]) {
      item.draw(ctx);
    }
    for (const item of this.pathBuckets[idx]) {
      item.draw(ctx);
    }
    ctx.globalAlpha = 1;

    // Water body
    const path = this.world.river.path;
    ctx.save();
    ctx.strokeStyle = 'rgba(88, 102, 58, 0.16)';
    ctx.lineWidth = 26;
    ctx.lineJoin = 'round';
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
    cell.sprite = sprite;
    this.container.addChild(sprite);
  }

  private intersects(cell: ChunkCell, bounds: Bounds, pad: number): boolean {
    return (
      cell.ox + CHUNK_SIZE >= bounds.left - pad &&
      cell.ox <= bounds.right + pad &&
      cell.oy + CHUNK_SIZE >= bounds.top - pad &&
      cell.oy <= bounds.bottom + pad
    );
  }

  private updateVisibility(bounds: Bounds): void {
    for (const cell of this.chunks) {
      if (cell.sprite) {
        cell.sprite.visible = this.intersects(cell, bounds, 64);
      }
    }
  }

  private findNearestUnbaked(bounds: Bounds, pad: number): ChunkCell | null {
    const vcx = (bounds.left + bounds.right) * 0.5;
    const vcy = (bounds.top + bounds.bottom) * 0.5;
    let best: ChunkCell | null = null;
    let bestD2 = Infinity;

    for (const cell of this.chunks) {
      if (cell.baked) continue;
      if (!this.intersects(cell, bounds, pad)) continue;
      const dx = cell.ox + CHUNK_SIZE * 0.5 - vcx;
      const dy = cell.oy + CHUNK_SIZE * 0.5 - vcy;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = cell;
      }
    }
    return best;
  }

  private scheduleIdlePrebake(): void {
    if (this.idleScheduled) return;
    if (!this.findNearestUnbaked(this.lastBounds, CHUNK_SIZE * 1.5)) return;
    this.idleScheduled = true;

    const run = (deadline?: { timeRemaining: () => number; didTimeout: boolean }) => {
      this.idleScheduled = false;
      const next = this.findNearestUnbaked(this.lastBounds, CHUNK_SIZE * 1.5);
      if (next && (!deadline || deadline.didTimeout || deadline.timeRemaining() > 4)) {
        this.bakeChunk(next);
        this.updateVisibility(this.lastBounds);
      }
      if (this.findNearestUnbaked(this.lastBounds, CHUNK_SIZE * 1.5)) {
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
    // Synchronously bake at most 1 unbaked chunk per frame if it is within visible margin
    const urgent = this.findNearestUnbaked(bounds, 64);
    if (urgent) {
      this.bakeChunk(urgent);
    } else {
      this.scheduleIdlePrebake();
    }
    this.updateVisibility(bounds);
  }
}
