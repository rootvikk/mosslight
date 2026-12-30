import type { Graphics } from 'pixi.js';
import { sampleLogNormal } from './animalUtils.ts';
import { PAL_INT } from './palette.ts';
import { Rng, clamp } from './rng.ts';
import { riverPoint } from './world.ts';
import { sampleGust } from './wind.ts';
import type { Bounds, River, Vec2, World } from './types.ts';

export interface WildlifeFocus {
  x: number;
  y: number;
  sitting: boolean;
  chillFactor: number;
  daylightFactor?: number;
  inBoat?: boolean;
}

export interface WildlifeCallbacks {
  onWaterRipple?: (x: number, y: number, size: number, drift: number) => void;
}

type ButterflyState = 'flying' | 'perched';

interface Butterfly {
  x: number;
  y: number;
  homeX: number;
  homeY: number;
  sx: number;
  sy: number;
  cx: number;
  cy: number;
  tx: number;
  ty: number;
  u: number;
  flightDuration: number;
  state: ButterflyState;
  perchTimer: number;
  angle: number;
  flapPhase: number;
  flapSpeed: number;
  size: number;
  color: number;
  accent: number;
  isMoth: boolean;
  targetIsFlower: boolean;
  visitingPlayer: boolean;
  greetTimer: number;
}

type DragonflyState = 'darting' | 'hovering';

interface Dragonfly {
  x: number;
  y: number;
  homeIdx: number;
  sx: number;
  sy: number;
  cx: number;
  cy: number;
  tx: number;
  ty: number;
  u: number;
  flightDuration: number;
  state: DragonflyState;
  hoverTimer: number;
  angle: number;
  wingPhase: number;
  wingRate: number;
  size: number;
  bodyColor: number;
  hoverAnchorX: number;
  hoverAnchorY: number;
  nearLily: boolean;
}

interface Bird {
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
  angle: number;
  turnRate: number;
  altitude: number;
  size: number;
  flapPhase: number;
  flapRate: number;
  flapCycleTimer: number;
  flapping: boolean;
  color: number;
}

interface WaterStrider {
  x: number;
  y: number;
  homeIdx: number;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  u: number;
  dartDuration: number;
  state: 'rest' | 'dart';
  restTimer: number;
  angle: number;
  phase: number;
  size: number;
}

const BUTTERFLY_COLORS: ReadonlyArray<{ fill: number; accent: number; moth: boolean }> = [
  { fill: PAL_INT.bloom.white, accent: PAL_INT.inkSoft, moth: false },
  { fill: PAL_INT.bloom.pink, accent: 0xb77d89, moth: false },
  { fill: PAL_INT.bloom.gold, accent: 0xa8873c, moth: false },
  { fill: 0xe6dcc4, accent: 0x8e8068, moth: true },
  { fill: 0xd6c8ae, accent: 0x6d6252, moth: true },
];

const DRAGONFLY_COLORS = [0x567e75, 0x687f5a, 0x647687, 0x7b6b54] as const;

const CURIOUS_PERCH_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [-7, -48],
  [7, -48],
  [-14, -22],
  [14, -22],
  [-28, -4],
  [28, -4],
];

/**
 * Manages ambient micro-wildlife across the Mosslight meadow & river:
 * - Butterflies & moths fluttering along curved paths between flowers and bushes
 * - Dragonflies skimming along the river and hovering near lily pads
 * - Occasional birds gliding across the viewport with offset ground shadows
 */
export class WildlifeSystem {
  private readonly rng = new Rng(7331);
  private readonly world: World;
  private readonly river: River;
  private readonly worldW: number;
  private readonly worldH: number;
  private readonly callbacks: WildlifeCallbacks;
  private readonly flowers: Vec2[] = [];
  private readonly bushes: Vec2[] = [];
  private readonly lilies: Vec2[] = [];
  private readonly mushrooms: Vec2[] = [];

  private readonly butterflies: Butterfly[] = [];
  private readonly dragonflies: Dragonfly[] = [];
  private readonly birds: Bird[] = [];
  private readonly waterStriders: WaterStrider[] = [];
  private birdSpawnTimer = 1.8;
  private curiousTimer = 0.6;
  private lastDaylight = 1;
  private lastFocus: WildlifeFocus | undefined;

  constructor(world: World, callbacks: WildlifeCallbacks = {}) {
    this.world = world;
    this.river = world.river;
    this.worldW = world.W;
    this.worldH = world.H;
    this.callbacks = callbacks;

    for (const p of world.props) {
      if (p.type === 'flower') {
        this.flowers.push({ x: p.x, y: p.y - 8 * p.scale });
      } else if (p.type === 'bush') {
        this.bushes.push({ x: p.x, y: p.y - 16 * p.scale });
      } else if (p.type === 'lily') {
        this.lilies.push({ x: p.x, y: p.y });
      } else if (p.type === 'mushroom') {
        this.mushrooms.push({ x: p.x, y: p.y - 10 * p.scale });
      }
    }

    const dimRatio = Math.sqrt((world.W * world.H) / (2200 * 2200));
    const riverRatio = world.river.center.length / 220;
    this.initButterflies(Math.max(1, Math.round(3 * dimRatio)), Math.max(1, Math.round(3 * dimRatio)));
    this.initDragonflies(Math.max(1, Math.round(6 * riverRatio)));
    this.initWaterStriders(Math.max(4, Math.round(14 * riverRatio)));
  }

  private pickNightLightTarget(fromX: number, fromY: number, focus?: WildlifeFocus): Vec2 | null {
    let best: Vec2 | null = null;
    let bestDist = 460;

    if (this.world.lanterns) {
      for (const l of this.world.lanterns) {
        const lx = l.x + 22;
        const ly = l.y - 52;
        const d = Math.hypot(lx - fromX, ly - fromY);
        if (d < bestDist) {
          bestDist = d;
          best = { x: lx, y: ly };
        }
      }
    }

    if (focus && Math.hypot(focus.x - fromX, focus.y - 24 - fromY) < bestDist) {
      best = { x: focus.x, y: focus.y - 24 };
      bestDist = Math.hypot(best.x - fromX, best.y - fromY);
    }

    if (!best && this.mushrooms.length > 0) {
      for (let k = 0; k < 10; k++) {
        const m = this.mushrooms[Math.floor(this.rng.range(0, this.mushrooms.length))];
        const d = Math.hypot(m.x - fromX, m.y - fromY);
        if (d < bestDist) {
          bestDist = d;
          best = m;
        }
      }
    }

    if (!best) return null;
    const ang = this.rng.range(0, Math.PI * 2);
    const rad = this.rng.range(10, 38);
    return {
      x: clamp(best.x + Math.cos(ang) * rad, 40, this.worldW - 40),
      y: clamp(best.y + Math.sin(ang) * rad * 0.72, 40, this.worldH - 40),
    };
  }

  private pickNearbyPerch(
    fromX: number,
    fromY: number,
    homeX: number,
    homeY: number,
    isMoth = false,
    daylightFactor = 1,
    focus?: WildlifeFocus
  ): { pt: Vec2; isFlower: boolean } {
    if (isMoth && daylightFactor < 0.55 && this.rng.chance(0.74)) {
      const lit = this.pickNightLightTarget(fromX, fromY, focus);
      if (lit) {
        return { pt: lit, isFlower: false };
      }
    }

    const preferFlower = this.flowers.length > 0 && (this.bushes.length === 0 || this.rng.chance(0.68));
    const pool = preferFlower ? this.flowers : this.bushes;

    // Pull search center gently back toward home territory if the butterfly wandered far
    const distHome = Math.hypot(fromX - homeX, fromY - homeY);
    const pull = distHome > 340 ? 0.55 : 0.18;
    const refX = fromX + (homeX - fromX) * pull;
    const refY = fromY + (homeY - fromY) * pull;

    if (pool.length === 0) {
      return {
        pt: {
          x: clamp(refX + this.rng.range(-180, 180), 60, this.worldW - 60),
          y: clamp(refY + this.rng.range(-180, 180), 60, this.worldH - 60),
        },
        isFlower: false,
      };
    }

    // Sample candidates and pick one near ~190px from current pos without drifting far from home
    let best: Vec2 | null = null;
    let bestScore = Infinity;
    for (let k = 0; k < 18; k++) {
      const cand = pool[Math.floor(this.rng.range(0, pool.length))];
      const d = Math.hypot(cand.x - fromX, cand.y - fromY);
      if (d < 24 || d > 480) continue;
      const dHome = Math.hypot(cand.x - homeX, cand.y - homeY);
      const score = Math.abs(d - 190) + dHome * 0.45;
      if (score < bestScore) {
        bestScore = score;
        best = cand;
      }
    }

    if (!best) {
      return {
        pt: {
          x: clamp(refX + this.rng.range(-150, 150), 60, this.worldW - 60),
          y: clamp(refY + this.rng.range(-150, 150), 60, this.worldH - 60),
        },
        isFlower: false,
      };
    }

    const jitterX = this.rng.range(-8, 8);
    const jitterY = this.rng.range(-6, 4);
    return {
      pt: { x: best.x + jitterX, y: best.y + jitterY },
      isFlower: preferFlower,
    };
  }

  private startButterflyFlight(
    b: Butterfly,
    tx: number,
    ty: number,
    targetIsFlower: boolean,
    visitingPlayer: boolean,
    speedRange: readonly [number, number] = [48, 76],
  ): void {
    b.sx = b.x;
    b.sy = b.y;
    b.tx = tx;
    b.ty = ty;
    b.targetIsFlower = targetIsFlower;
    b.visitingPlayer = visitingPlayer;

    const dx = b.tx - b.sx;
    const dy = b.ty - b.sy;
    const dist = Math.hypot(dx, dy) || 1;
    const nx = -dy / dist;
    const ny = dx / dist;
    const curve = this.rng.range(-0.38, 0.38) * dist;

    b.cx = (b.sx + b.tx) * 0.5 + nx * curve;
    b.cy = (b.sy + b.ty) * 0.5 + ny * curve - this.rng.range(10, 32);
    b.u = 0;
    const sizeSpeed = Math.pow(b.size / 4.3, 0.22);
    b.flightDuration = clamp(dist / (this.rng.range(speedRange[0], speedRange[1]) * sizeSpeed), 0.7, 7.5);
    b.state = 'flying';
  }

  private assignButterflyFlight(b: Butterfly): void {
    b.greetTimer = 0;
    const next = this.pickNearbyPerch(
      b.x,
      b.y,
      b.homeX,
      b.homeY,
      b.isMoth,
      this.lastDaylight,
      this.lastFocus
    );
    this.startButterflyFlight(b, next.pt.x, next.pt.y, next.isFlower, false);
  }

  /**
   * Gently scatters perched butterflies/moths and hovering dragonflies near a
   * world disturbance (player hop, boat oar stroke, water splash, or bolting critter).
   */
  onDisturbance(wx: number, wy: number, radius: number, daylightFactor = 1): void {
    const rSq = radius * radius;
    for (const b of this.butterflies) {
      if (!b.isMoth && daylightFactor < 0.2) continue;
      if (b.state !== 'perched' || b.visitingPlayer) continue;
      const dx = b.x - wx;
      const dy = b.y - wy;
      if (dx * dx + dy * dy <= rSq) {
        this.assignButterflyFlight(b);
      }
    }
    if (daylightFactor >= 0.3) {
      for (const d of this.dragonflies) {
        if (d.state !== 'hovering') continue;
        const dx = d.x - wx;
        const dy = d.y - wy;
        if (dx * dx + dy * dy <= rSq) {
          this.assignDragonflyFlight(d);
        }
      }
    }
    if (daylightFactor >= 0.25) {
      for (const s of this.waterStriders) {
        if (s.state !== 'rest') continue;
        const dx = s.x - wx;
        const dy = s.y - wy;
        if (dx * dx + dy * dy <= rSq) {
          this.assignStriderDart(s, { x: wx, y: wy }, false);
        }
      }
    }
  }

  /**
   * Reacts when the player waves (`E`): nearby butterflies flutter closer to greet,
   * hovering dragonflies dart, and returns true if a visible bird can chirp back.
   */
  onPlayerWave(x: number, y: number, daylightFactor: number, bounds: Bounds): boolean {
    const candidates: Array<{ b: Butterfly; dist: number }> = [];
    for (const b of this.butterflies) {
      if (!b.isMoth && daylightFactor < 0.25) continue;
      const dist = Math.hypot(b.x - x, b.y - y);
      if (dist < 380) {
        candidates.push({ b, dist });
      }
    }
    candidates.sort((a, b) => a.dist - b.dist);

    let greeted = 0;
    for (const { b } of candidates) {
      if (greeted >= 3) break;
      const ang = this.rng.range(0, Math.PI * 2);
      const r = this.rng.range(24, 62);
      const tx = clamp(x + Math.cos(ang) * r, 40, this.worldW - 40);
      const ty = clamp(y - 26 + Math.sin(ang) * r * 0.65, 40, this.worldH - 40);
      b.greetTimer = 4.5;
      this.startButterflyFlight(b, tx, ty, true, false, [72, 105]);
      greeted++;
    }

    if (daylightFactor >= 0.3) {
      for (const d of this.dragonflies) {
        if (d.state === 'hovering' && Math.hypot(d.x - x, d.y - y) < 340) {
          this.assignDragonflyFlight(d);
        }
      }
    }

    if (daylightFactor < 0.18) return false;
    return this.birds.some(
      (bird) =>
        bird.x >= bounds.left - 90 &&
        bird.x <= bounds.right + 90 &&
        bird.y >= bounds.top - 90 &&
        bird.y <= bounds.bottom + 90
    );
  }

  /**
   * Nudges any butterfly, moth, or dragonfly tapped directly by the pointer.
   */
  onTapWorld(wx: number, wy: number, daylightFactor: number): boolean {
    for (const b of this.butterflies) {
      if (!b.isMoth && daylightFactor < 0.25) continue;
      if (Math.hypot(b.x - wx, b.y - wy) < 28) {
        this.assignButterflyFlight(b);
        return true;
      }
    }
    if (daylightFactor >= 0.3) {
      for (const d of this.dragonflies) {
        if (Math.hypot(d.x - wx, d.y - wy) < 28) {
          this.assignDragonflyFlight(d);
          return true;
        }
      }
    }
    if (daylightFactor >= 0.25) {
      for (const s of this.waterStriders) {
        if (Math.hypot(s.x - wx, s.y - wy) < 24) {
          this.assignStriderDart(s, { x: wx, y: wy }, true);
          return true;
        }
      }
    }
    return false;
  }

  private initWaterStriders(count: number): void {
    const n = this.river.center.length;
    const span = Math.max(1, n - 5);
    for (let k = 0; k < count; k++) {
      const homeIdx = clamp(2 + ((k + this.rng.range(0.15, 0.85)) / count) * span, 2, n - 3);
      const sideU = this.rng.chance(0.5) ? this.rng.range(0.13, 0.24) : this.rng.range(0.76, 0.87);
      const pt = riverPoint(this.river, homeIdx, sideU);
      if (!this.world.mask.at(pt.x, pt.y)) continue;
      this.waterStriders.push({
        x: pt.x,
        y: pt.y,
        homeIdx,
        sx: pt.x,
        sy: pt.y,
        tx: pt.x,
        ty: pt.y,
        u: 0,
        dartDuration: 0.24,
        state: 'rest',
        restTimer: this.rng.range(0.4, 2.0),
        angle: this.rng.range(0, Math.PI * 2),
        phase: this.rng.range(0, Math.PI * 2),
        size: this.rng.range(3.2, 4.4),
      });
    }
  }

  private assignStriderDart(s: WaterStrider, awayFrom?: Vec2, emitRipple = false): void {
    const n = this.river.center.length;
    const minI = Math.max(2, s.homeIdx - 8);
    const maxI = Math.min(n - 3, s.homeIdx + 8);
    let best: Vec2 | null = null;
    let bestScore = -Infinity;

    for (let attempt = 0; attempt < 10; attempt++) {
      const ang = this.rng.range(0, Math.PI * 2);
      const dist = this.rng.range(24, 52);
      const cx = s.x + Math.cos(ang) * dist;
      const cy = s.y + Math.sin(ang) * dist * 0.78;
      if (!this.world.mask.at(cx, cy)) continue;
      const homePt = riverPoint(this.river, clamp(s.homeIdx, minI, maxI), 0.5);
      const dHome = Math.hypot(cx - homePt.x, cy - homePt.y);
      let score = -dHome * 0.25;
      if (awayFrom) {
        score += Math.hypot(cx - awayFrom.x, cy - awayFrom.y) * 1.5;
      }
      if (score > bestScore) {
        bestScore = score;
        best = { x: cx, y: cy };
      }
    }

    if (!best) {
      s.restTimer = this.rng.range(0.7, 1.5);
      return;
    }

    s.sx = s.x;
    s.sy = s.y;
    s.tx = best.x;
    s.ty = best.y;
    s.u = 0;
    const d = Math.hypot(best.x - s.x, best.y - s.y);
    s.dartDuration = clamp(d / this.rng.range(125, 185), 0.16, 0.36);
    s.angle = Math.atan2(best.y - s.y, best.x - s.x);
    s.state = 'dart';
    if (emitRipple) {
      this.callbacks.onWaterRipple?.(s.x, s.y, 4.5, 0.35);
    }
  }

  private recruitCuriousButterfly(focus: WildlifeFocus): void {
    let activeVisitors = 0;
    for (const b of this.butterflies) {
      if (b.visitingPlayer) activeVisitors++;
    }
    if (activeVisitors >= 2) return;

    const daylight = focus.daylightFactor ?? 1;
    let best: Butterfly | null = null;
    let bestDist = 560;
    for (const b of this.butterflies) {
      if (b.visitingPlayer) continue;
      if (!b.isMoth && daylight < 0.25) continue;
      const dist = Math.hypot(b.x - focus.x, b.y - focus.y);
      if (dist < bestDist) {
        bestDist = dist;
        best = b;
      }
    }
    if (!best) return;

    const [ox, oy] = this.rng.pick(CURIOUS_PERCH_OFFSETS);
    this.startButterflyFlight(
      best,
      focus.x + ox + this.rng.range(-2, 2),
      focus.y + oy + this.rng.range(-2, 2),
      true,
      true,
    );
  }

  private initButterflies(cols: number, rows: number): void {
    const margin = 90;
    const cellW = (this.worldW - margin * 2) / cols;
    const cellH = (this.worldH - margin * 2) / rows;

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        // Stratified cell center with organic jitter so every region of the map is populated
        const cellX = margin + (gx + this.rng.range(0.2, 0.8)) * cellW;
        const cellY = margin + (gy + this.rng.range(0.2, 0.8)) * cellH;
        const initial = this.pickNearbyPerch(cellX, cellY, cellX, cellY);

        const swatch = this.rng.pick(BUTTERFLY_COLORS);
        const size = swatch.moth
          ? sampleLogNormal(this.rng, 3.75, 0.16, 2.9, 4.9)
          : sampleLogNormal(this.rng, 4.35, 0.18, 3.2, 5.8);
        const b: Butterfly = {
          x: initial.pt.x,
          y: initial.pt.y,
          homeX: cellX,
          homeY: cellY,
          sx: initial.pt.x,
          sy: initial.pt.y,
          cx: initial.pt.x,
          cy: initial.pt.y,
          tx: initial.pt.x,
          ty: initial.pt.y,
          u: 0,
          flightDuration: 2,
          state: 'flying',
          perchTimer: 0,
          angle: this.rng.range(0, Math.PI * 2),
          flapPhase: this.rng.range(0, Math.PI * 2),
          flapSpeed: this.rng.range(13, 17.5) * Math.sqrt(4.3 / size),
          size,
          color: swatch.fill,
          accent: swatch.accent,
          isMoth: swatch.moth,
          targetIsFlower: initial.isFlower,
          visitingPlayer: false,
          greetTimer: 0,
        };
        this.assignButterflyFlight(b);
        b.u = this.rng.range(0, 0.9);
        this.butterflies.push(b);
      }
    }
  }

  private pickRiverTarget(fromX: number, fromY: number, homeIdx: number): { pt: Vec2; nearLily: boolean } {
    if (this.dragonflies.length > 1 && this.rng.chance(0.18)) {
      for (const other of this.dragonflies) {
        const d = Math.hypot(other.x - fromX, other.y - fromY);
        if (d > 24 && d < 165) {
          return {
            pt: {
              x: other.x + this.rng.range(-18, 18),
              y: other.y + this.rng.range(-14, 14),
            },
            nearLily: false,
          };
        }
      }
    }

    if (this.lilies.length > 0 && this.rng.chance(0.5)) {
      let best: Vec2 | null = null;
      let bestScore = Infinity;
      for (const cand of this.lilies) {
        const d = Math.hypot(cand.x - fromX, cand.y - fromY);
        if (d < 20 || d > 320) continue;
        const score = Math.abs(d - 160);
        if (score < bestScore) {
          bestScore = score;
          best = cand;
        }
      }
      if (best) {
        return {
          pt: { x: best.x + this.rng.range(-12, 12), y: best.y + this.rng.range(-10, 8) },
          nearLily: true,
        };
      }
    }

    const n = this.river.center.length;
    const minI = Math.max(2, homeIdx - 14);
    const maxI = Math.min(n - 3, homeIdx + 14);
    let bestPt = riverPoint(this.river, this.rng.range(minI, maxI), this.rng.range(0.22, 0.78));
    let bestScore = Infinity;
    for (let k = 0; k < 8; k++) {
      const cand = riverPoint(this.river, this.rng.range(minI, maxI), this.rng.range(0.22, 0.78));
      const d = Math.hypot(cand.x - fromX, cand.y - fromY);
      if (d < 36) continue;
      const score = Math.abs(d - 220);
      if (score < bestScore) {
        bestScore = score;
        bestPt = cand;
      }
    }
    return { pt: { x: bestPt.x, y: bestPt.y }, nearLily: false };
  }

  private assignDragonflyFlight(d: Dragonfly): void {
    const next = this.pickRiverTarget(d.x, d.y, d.homeIdx);
    d.sx = d.x;
    d.sy = d.y;
    d.tx = next.pt.x;
    d.ty = next.pt.y;
    d.nearLily = next.nearLily;

    const dx = d.tx - d.sx;
    const dy = d.ty - d.sy;
    const dist = Math.hypot(dx, dy) || 1;
    const nx = -dy / dist;
    const ny = dx / dist;
    const arc = this.rng.range(-0.22, 0.22) * dist;

    d.cx = (d.sx + d.tx) * 0.5 + nx * arc;
    d.cy = (d.sy + d.ty) * 0.5 + ny * arc;
    d.u = 0;
    const sizeSpeed = Math.pow(d.size / 6.1, 0.2);
    d.flightDuration = clamp(dist / (this.rng.range(175, 290) * sizeSpeed), 0.45, 2.4);
    d.state = 'darting';
  }

  private initDragonflies(count: number): void {
    const n = this.river.center.length;
    const span = Math.max(1, n - 5);
    for (let i = 0; i < count; i++) {
      // Distribute evenly along the river from upstream to downstream
      const homeIdx = clamp(
        2 + ((i + this.rng.range(0.15, 0.85)) / count) * span,
        2,
        n - 3,
      );
      const p = riverPoint(this.river, homeIdx, this.rng.range(0.25, 0.75));
      const size = sampleLogNormal(this.rng, 6.1, 0.17, 4.5, 8.2);
      const d: Dragonfly = {
        x: p.x,
        y: p.y,
        homeIdx,
        sx: p.x,
        sy: p.y,
        cx: p.x,
        cy: p.y,
        tx: p.x,
        ty: p.y,
        u: 0,
        flightDuration: 1,
        state: 'darting',
        hoverTimer: 0,
        angle: this.rng.range(0, Math.PI * 2),
        wingPhase: this.rng.range(0, Math.PI * 2),
        wingRate: 44 * Math.sqrt(6.1 / size),
        size,
        bodyColor: this.rng.pick(DRAGONFLY_COLORS),
        hoverAnchorX: p.x,
        hoverAnchorY: p.y,
        nearLily: false,
      };
      this.assignDragonflyFlight(d);
      d.u = this.rng.range(0, 0.85);
      this.dragonflies.push(d);
    }
  }

  private spawnBird(bounds: Bounds): void {
    const w = bounds.right - bounds.left;
    const h = bounds.bottom - bounds.top;
    const margin = 110;
    const edge = Math.floor(this.rng.range(0, 4)); // 0: left, 1: right, 2: top, 3: bottom

    let x = 0;
    let y = 0;
    let baseAng = 0;
    if (edge === 0) {
      x = bounds.left - margin;
      y = this.rng.range(bounds.top + h * 0.12, bounds.bottom - h * 0.12);
      baseAng = this.rng.range(-0.48, 0.48);
    } else if (edge === 1) {
      x = bounds.right + margin;
      y = this.rng.range(bounds.top + h * 0.12, bounds.bottom - h * 0.12);
      baseAng = Math.PI + this.rng.range(-0.48, 0.48);
    } else if (edge === 2) {
      x = this.rng.range(bounds.left + w * 0.12, bounds.right - w * 0.12);
      y = bounds.top - margin;
      baseAng = Math.PI * 0.5 + this.rng.range(-0.48, 0.48);
    } else {
      x = this.rng.range(bounds.left + w * 0.12, bounds.right - w * 0.12);
      y = bounds.bottom + margin;
      baseAng = -Math.PI * 0.5 + this.rng.range(-0.48, 0.48);
    }

    const size = sampleLogNormal(this.rng, 13.2, 0.18, 9.5, 19.0);
    const sizeRatio = size / 13.2;
    const speed = this.rng.range(105, 165) * Math.pow(sizeRatio, 0.24);
    const turnRate = this.rng.range(-0.075, 0.075);
    const flockCount = this.birds.length === 0 && this.rng.chance(0.38) ? this.rng.int(2, 3) : 1;
    const perpX = -Math.sin(baseAng);
    const perpY = Math.cos(baseAng);
    const fwdX = Math.cos(baseAng);
    const fwdY = Math.sin(baseAng);

    for (let k = 0; k < flockCount; k++) {
      const birdSize = k === 0 ? size : clamp(size * this.rng.range(0.86, 1.08), 9.5, 18.5);
      const bRatio = birdSize / 13.2;
      const bSpeed = speed * (k === 0 ? 1 : this.rng.range(0.97, 1.03));
      const side = k % 2 === 0 ? 1 : -1;
      const backDist = k * this.rng.range(24, 38);
      const latDist = k === 0 ? 0 : side * this.rng.range(20, 34);
      const bx = x - fwdX * backDist + perpX * latDist;
      const by = y - fwdY * backDist + perpY * latDist;

      this.birds.push({
        x: bx,
        y: by,
        vx: fwdX * bSpeed,
        vy: fwdY * bSpeed,
        speed: bSpeed,
        angle: baseAng,
        turnRate,
        altitude: this.rng.range(52, 88) * Math.pow(bRatio, 0.22),
        size: birdSize,
        flapPhase: this.rng.range(0, Math.PI * 2),
        flapRate: 11.5 * Math.sqrt(13.2 / birdSize),
        flapCycleTimer: this.rng.range(1.2, 2.8) * Math.pow(bRatio, 0.25),
        flapping: this.rng.chance(0.65),
        color: this.rng.chance(0.5) ? PAL_INT.inkSoft : 0x4e463b,
      });
    }
  }

  update(dt: number, t: number, bounds: Bounds, focus?: WildlifeFocus): void {
    this.lastDaylight = focus?.daylightFactor ?? 1;
    this.lastFocus = focus;
    const sitting = Boolean(focus?.sitting);
    if (!sitting) {
      this.curiousTimer = 0.6;
      for (const b of this.butterflies) {
        if (b.visitingPlayer) {
          this.assignButterflyFlight(b);
        }
      }
    } else if (focus && focus.chillFactor > 0.75) {
      this.curiousTimer -= dt;
      if (this.curiousTimer <= 0) {
        this.curiousTimer = this.rng.range(1.2, 2.2);
        this.recruitCuriousButterfly(focus);
      }
    }

    // 1. Butterflies & moths
    for (const b of this.butterflies) {
      if (b.greetTimer > 0) {
        b.greetTimer = Math.max(0, b.greetTimer - dt);
      }
      if (b.state === 'perched') {
        b.perchTimer -= dt;
        b.flapPhase += dt * 3.2; // slow gentle wing breathing while perched
        if (b.perchTimer <= 0) {
          this.assignButterflyFlight(b);
        }
        continue;
      }

      b.u += dt / b.flightDuration;
      b.flapPhase += dt * b.flapSpeed;

      if (b.u >= 1) {
        b.x = b.tx;
        b.y = b.ty;
        const shouldPause = b.visitingPlayer || b.greetTimer > 0
          ? true
          : b.targetIsFlower
            ? this.rng.chance(0.78)
            : this.rng.chance(0.3);
        if (shouldPause) {
          b.state = 'perched';
          b.perchTimer = b.visitingPlayer
            ? this.rng.range(4.0, 8.5)
            : b.greetTimer > 0
              ? this.rng.range(1.2, 2.2)
              : b.targetIsFlower
                ? this.rng.range(1.8, 4.5)
                : this.rng.range(1.0, 2.2);
        } else {
          this.assignButterflyFlight(b);
        }
        continue;
      }

      const u = b.u;
      const inv = 1 - u;
      const prevX = b.x;
      const prevY = b.y;

      const bx = inv * inv * b.sx + 2 * inv * u * b.cx + u * u * b.tx;
      const by = inv * inv * b.sy + 2 * inv * u * b.cy + u * u * b.ty;

      // Subtle flutter wobble and gentle wind push that fades to 0 at endpoints
      const env = Math.sin(u * Math.PI);
      const g = sampleGust(bx, by, t);
      const wobbleX = Math.sin(t * 5.2 + b.flapPhase * 0.35) * 4.5 * env;
      const wobbleY = Math.cos(t * 6.4 + b.flapPhase * 0.4) * 3.5 * env;

      b.x = bx + wobbleX + g.vx * 0.08 * env;
      b.y = by + wobbleY + g.vy * 0.08 * env;

      const dx = b.x - prevX;
      const dy = b.y - prevY;
      if (dx * dx + dy * dy > 0.01) {
        b.angle = Math.atan2(dy, dx);
      }
    }

    // 2. Dragonflies
    for (const d of this.dragonflies) {
      d.wingPhase += dt * d.wingRate;
      if (d.state === 'hovering') {
        d.hoverTimer -= dt;
        d.x = d.hoverAnchorX + Math.sin(t * 14 + d.wingPhase * 0.1) * 1.4;
        d.y = d.hoverAnchorY + Math.cos(t * 11 + d.wingPhase * 0.13) * 1.1;
        if (d.hoverTimer <= 0) {
          this.assignDragonflyFlight(d);
        }
        continue;
      }

      d.u += dt / d.flightDuration;
      if (d.u >= 1) {
        d.x = d.tx;
        d.y = d.ty;
        d.hoverAnchorX = d.tx;
        d.hoverAnchorY = d.ty;
        d.state = 'hovering';
        d.hoverTimer = d.nearLily ? this.rng.range(1.1, 2.6) : this.rng.range(0.6, 1.5);
        const inView =
          d.x >= bounds.left && d.x <= bounds.right && d.y >= bounds.top && d.y <= bounds.bottom;
        if (inView && !d.nearLily && this.rng.chance(0.28)) {
          this.callbacks.onWaterRipple?.(d.x, d.y, 6.5, 0.45);
        }
        continue;
      }

      // Ease-out darting so they accelerate quickly and brake smoothly to hover
      const e = 1 - Math.pow(1 - d.u, 2.1);
      const inv = 1 - e;
      const prevX = d.x;
      const prevY = d.y;

      d.x = inv * inv * d.sx + 2 * inv * e * d.cx + e * e * d.tx;
      d.y = inv * inv * d.sy + 2 * inv * e * d.cy + e * e * d.ty;

      const dx = d.x - prevX;
      const dy = d.y - prevY;
      if (dx * dx + dy * dy > 0.01) {
        d.angle = Math.atan2(dy, dx);
      }
    }

    // 2b. Water striders along river eddies
    const daylightNow = focus?.daylightFactor ?? 1;
    if (daylightNow >= 0.25) {
      for (const s of this.waterStriders) {
        const inView =
          s.x >= bounds.left && s.x <= bounds.right && s.y >= bounds.top && s.y <= bounds.bottom;
        if (s.state === 'rest') {
          s.restTimer -= dt;
          s.x += Math.sin(t * 1.8 + s.phase) * 2.2 * dt;
          s.y += Math.cos(t * 1.4 + s.phase) * 1.4 * dt;
          if (s.restTimer <= 0) {
            this.assignStriderDart(s, undefined, inView);
          }
          continue;
        }

        s.u += dt / s.dartDuration;
        if (s.u >= 1) {
          s.x = s.tx;
          s.y = s.ty;
          s.state = 'rest';
          s.restTimer = this.rng.range(0.7, 2.2);
          if (inView) {
            this.callbacks.onWaterRipple?.(s.x, s.y, 4.0, 0.35);
          }
        } else {
          const e = 1 - Math.pow(1 - s.u, 2.2);
          s.x = s.sx + (s.tx - s.sx) * e;
          s.y = s.sy + (s.ty - s.sy) * e;
        }
      }
    }

    // 3. Birds
    this.birdSpawnTimer -= dt;
    if (this.birdSpawnTimer <= 0 && this.birds.length < 2) {
      this.birdSpawnTimer = this.rng.range(6.5, 13.0);
      this.spawnBird(bounds);
    }

    const pad = 220;
    for (let i = this.birds.length - 1; i >= 0; i--) {
      const bird = this.birds[i];
      if (bird.turnRate !== 0) {
        bird.angle += bird.turnRate * dt;
        bird.vx = Math.cos(bird.angle) * bird.speed;
        bird.vy = Math.sin(bird.angle) * bird.speed;
      }
      bird.x += bird.vx * dt;
      bird.y += bird.vy * dt;

      bird.flapCycleTimer -= dt;
      if (bird.flapCycleTimer <= 0) {
        bird.flapping = !bird.flapping;
        bird.flapCycleTimer = bird.flapping ? this.rng.range(0.9, 1.8) : this.rng.range(1.6, 3.2);
      }
      if (bird.flapping) {
        bird.flapPhase += dt * bird.flapRate;
      } else {
        // Gently settle wings toward glide arch
        bird.flapPhase += dt * 1.2;
      }

      if (
        bird.x < bounds.left - pad ||
        bird.x > bounds.right + pad ||
        bird.y < bounds.top - pad ||
        bird.y > bounds.bottom + pad
      ) {
        this.birds.splice(i, 1);
      }
    }
  }

  /**
   * Draws soft ground shadows for airborne birds (rendered below trees/props).
   */
  drawShadows(g: Graphics, bounds: Bounds, daylightFactor = 1): void {
    if (daylightFactor < 0.15) return;
    for (const bird of this.birds) {
      const sx = bird.x + bird.altitude * 0.52;
      const sy = bird.y + bird.altitude * 0.85;
      if (
        sx < bounds.left - 40 ||
        sx > bounds.right + 40 ||
        sy < bounds.top - 40 ||
        sy > bounds.bottom + 40
      ) {
        continue;
      }

      const cos = Math.cos(bird.angle);
      const sin = Math.sin(bird.angle);
      const flap = bird.flapping ? Math.sin(bird.flapPhase) : 0.25;
      const span = bird.size * (0.72 + 0.28 * Math.cos(flap * 0.8));

      // Soft outer shadow
      const wingBaseX = sx + (-bird.size * 0.15) * cos;
      const wingBaseY = sy + (-bird.size * 0.15) * sin;
      const lx = wingBaseX + sin * span;
      const ly = wingBaseY - cos * span;
      const rx = wingBaseX - sin * span;
      const ry = wingBaseY + cos * span;
      const fx = sx + bird.size * 0.48 * cos;
      const fy = sy + bird.size * 0.48 * sin;
      const bx = sx - bird.size * 0.45 * cos;
      const by = sy - bird.size * 0.45 * sin;

      g.poly([fx, fy, lx, ly, bx, by, rx, ry], true);
      g.fill({ color: PAL_INT.ink, alpha: 0.085 * daylightFactor });

      // Slightly denser core
      g.ellipse(sx, sy, bird.size * 0.42, span * 0.28);
      g.fill({ color: PAL_INT.ink, alpha: 0.065 * daylightFactor });
    }
  }

  /**
   * Draws butterflies/moths, dragonflies, and gliding birds (rendered above props).
   */
  draw(g: Graphics, bounds: Bounds, daylightFactor = 1): void {
    this.drawButterflies(g, bounds, daylightFactor);
    if (daylightFactor >= 0.25) {
      this.drawWaterStriders(g, bounds);
    }
    if (daylightFactor >= 0.3) {
      this.drawDragonflies(g, bounds);
    }
    if (daylightFactor >= 0.18) {
      this.drawBirds(g, bounds);
    }
  }

  private drawWaterStriders(g: Graphics, bounds: Bounds): void {
    for (const s of this.waterStriders) {
      if (
        s.x < bounds.left - 18 ||
        s.x > bounds.right + 18 ||
        s.y < bounds.top - 18 ||
        s.y > bounds.bottom + 18
      ) {
        continue;
      }

      const cos = Math.cos(s.angle);
      const sin = Math.sin(s.angle);
      const sz = s.size;

      // Tiny water shadow
      g.ellipse(s.x + 1, s.y + 3.5, sz * 0.55, sz * 0.2);
      g.fill({ color: PAL_INT.water.shade, alpha: 0.2 });

      // Four splayed rowing legs + delicate foot dimple highlights
      for (const side of [-1, 1] as const) {
        for (const fore of [-0.55, 0.55] as const) {
          const lx = s.x + (cos * fore * 0.9 - sin * side * 1.15) * sz;
          const ly = s.y + (sin * fore * 0.9 + cos * side * 1.15) * sz;
          g.moveTo(s.x + cos * fore * 0.25 * sz, s.y + sin * fore * 0.25 * sz);
          g.lineTo(lx, ly);
          g.stroke({ color: PAL_INT.inkSoft, width: 0.7, alpha: 0.65, cap: 'round' });
          g.circle(lx, ly, 0.9);
          g.fill({ color: PAL_INT.water.glint, alpha: 0.42 });
        }
      }

      // Slender olive-ink body
      g.moveTo(s.x - cos * sz * 0.6, s.y - sin * sz * 0.6);
      g.lineTo(s.x + cos * sz * 0.65, s.y + sin * sz * 0.65);
      g.stroke({ color: PAL_INT.ink, width: 1.35, alpha: 0.85, cap: 'round' });
    }
  }

  getSnapshot(): { waterStriders: number; dragonflies: number; butterflies: number } {
    return {
      waterStriders: this.waterStriders.length,
      dragonflies: this.dragonflies.length,
      butterflies: this.butterflies.length,
    };
  }

  private drawButterflies(g: Graphics, bounds: Bounds, daylightFactor: number): void {
    const butterflyFade = clamp((daylightFactor - 0.18) / 0.18, 0, 1);
    for (const b of this.butterflies) {
      const fadeAlpha = b.isMoth ? 1 : butterflyFade;
      if (fadeAlpha <= 0.02) continue;
      if (
        b.x < bounds.left - 24 ||
        b.x > bounds.right + 24 ||
        b.y < bounds.top - 24 ||
        b.y > bounds.bottom + 24
      ) {
        continue;
      }

      const cos = Math.cos(b.angle);
      const sin = Math.sin(b.angle);

      // Subtle airborne shadow when flying
      if (b.state === 'flying') {
        g.circle(b.x + 3, b.y + 8, b.size * 0.48);
        g.fill({ color: PAL_INT.ink, alpha: 0.09 * fadeAlpha });
      }

      const open = b.state === 'perched'
        ? 0.45 + 0.45 * Math.sin(b.flapPhase)
        : 0.22 + 0.78 * Math.abs(Math.sin(b.flapPhase));
      const wingSpan = b.size * open;
      const wingLen = b.size * (b.isMoth ? 0.92 : 1.05);

      const b0x = b.x + wingLen * 0.25 * cos;
      const b0y = b.y + wingLen * 0.25 * sin;
      const b1x = b.x - wingLen * 0.3 * cos;
      const b1y = b.y - wingLen * 0.3 * sin;
      const tAx = b.x + wingLen * 0.55 * cos;
      const tAy = b.y + wingLen * 0.55 * sin;
      const mAx = b.x - wingLen * 0.15 * cos;
      const mAy = b.y - wingLen * 0.15 * sin;
      const hAx = b.x - wingLen * 0.55 * cos;
      const hAy = b.y - wingLen * 0.55 * sin;

      for (const side of [-1, 1] as const) {
        const sw = side * wingSpan;
        const t0x = tAx - sw * 0.95 * sin;
        const t0y = tAy + sw * 0.95 * cos;
        const m0x = mAx - sw * 0.85 * sin;
        const m0y = mAy + sw * 0.85 * cos;
        const h0x = hAx - sw * 0.52 * sin;
        const h0y = hAy + sw * 0.52 * cos;

        g.poly([b0x, b0y, t0x, t0y, m0x, m0y, h0x, h0y, b1x, b1y], true);
        g.fill({ color: b.color, alpha: 0.88 * fadeAlpha });
        g.stroke({ color: b.accent, width: 0.65, alpha: 0.55 * fadeAlpha, cap: 'round', join: 'round' });
      }

      // Slender body
      const bodyStroke = 0.85 * clamp(b.size / 4.3, 0.78, 1.3);
      const headX = b.x + wingLen * 0.42 * cos;
      const headY = b.y + wingLen * 0.42 * sin;
      const tailX = b.x - wingLen * 0.45 * cos;
      const tailY = b.y - wingLen * 0.45 * sin;
      g.moveTo(headX, headY);
      g.lineTo(tailX, tailY);
      g.stroke({ color: b.accent, width: bodyStroke, alpha: 0.82 * fadeAlpha, cap: 'round' });
    }
  }

  private drawDragonflies(g: Graphics, bounds: Bounds): void {
    for (const d of this.dragonflies) {
      if (
        d.x < bounds.left - 24 ||
        d.x > bounds.right + 24 ||
        d.y < bounds.top - 24 ||
        d.y > bounds.bottom + 24
      ) {
        continue;
      }

      const cos = Math.cos(d.angle);
      const sin = Math.sin(d.angle);

      // Tiny water shadow beneath
      g.ellipse(d.x + 3, d.y + 9, d.size * 0.6, d.size * 0.16);
      g.fill({ color: PAL_INT.ink, alpha: 0.08 });

      // Shimmering translucent wings (two pairs)
      const shimmer = 0.72 + 0.28 * Math.sin(d.wingPhase);
      const wSpan = d.size * 1.15 * shimmer;
      const f0x = d.x + d.size * 0.2 * cos;
      const f0y = d.y + d.size * 0.2 * sin;
      const f1Ax = d.x + d.size * 0.08 * cos;
      const f1Ay = d.y + d.size * 0.08 * sin;
      const f2Ax = d.x - d.size * 0.12 * cos;
      const f2Ay = d.y - d.size * 0.12 * sin;
      const h0x = d.x + d.size * 0.05 * cos;
      const h0y = d.y + d.size * 0.05 * sin;
      const h1Ax = d.x - d.size * 0.18 * cos;
      const h1Ay = d.y - d.size * 0.18 * sin;
      const h2Ax = d.x - d.size * 0.32 * cos;
      const h2Ay = d.y - d.size * 0.32 * sin;

      for (const side of [-1, 1] as const) {
        const sw = side * wSpan;
        // Forewing
        const f1x = f1Ax - sw * sin;
        const f1y = f1Ay + sw * cos;
        const f2x = f2Ax - sw * 0.88 * sin;
        const f2y = f2Ay + sw * 0.88 * cos;
        g.poly([f0x, f0y, f1x, f1y, f2x, f2y], true);
        g.fill({ color: PAL_INT.water.glint, alpha: 0.45 });
        g.stroke({ color: d.bodyColor, width: 0.4, alpha: 0.28, cap: 'round' });

        // Hindwing
        const h1x = h1Ax - sw * 0.86 * sin;
        const h1y = h1Ay + sw * 0.86 * cos;
        const h2x = h2Ax - sw * 0.66 * sin;
        const h2y = h2Ay + sw * 0.66 * cos;
        g.poly([h0x, h0y, h1x, h1y, h2x, h2y], true);
        g.fill({ color: PAL_INT.water.light, alpha: 0.38 });
      }

      // Elongated body
      const sizeScale = clamp(d.size / 6.1, 0.78, 1.3);
      const noseX = d.x + d.size * 0.46 * cos;
      const noseY = d.y + d.size * 0.46 * sin;
      const tailX = d.x - d.size * 0.95 * cos;
      const tailY = d.y - d.size * 0.95 * sin;
      g.moveTo(noseX, noseY);
      g.lineTo(tailX, tailY);
      g.stroke({ color: d.bodyColor, width: 1.5 * sizeScale, alpha: 0.9, cap: 'round' });

      // Thorax glint
      const tx = d.x + d.size * 0.24 * cos;
      const ty = d.y + d.size * 0.24 * sin;
      g.circle(tx, ty, 1.3 * sizeScale);
      g.fill({ color: d.bodyColor, alpha: 0.95 });
    }
  }

  private drawBirds(g: Graphics, bounds: Bounds): void {
    for (const bird of this.birds) {
      if (
        bird.x < bounds.left - 40 ||
        bird.x > bounds.right + 40 ||
        bird.y < bounds.top - 40 ||
        bird.y > bounds.bottom + 40
      ) {
        continue;
      }

      const cos = Math.cos(bird.angle);
      const sin = Math.sin(bird.angle);
      const strokeScale = clamp(bird.size / 13.2, 0.78, 1.35);

      const flap = bird.flapping ? Math.sin(bird.flapPhase) : -0.2;
      const span = bird.size * (0.78 + 0.22 * Math.cos(flap * 0.85));
      const sweep = -bird.size * (0.32 - flap * 0.22);

      // Left & right curved wings
      const rootX = bird.x + bird.size * 0.1 * cos;
      const rootY = bird.y + bird.size * 0.1 * sin;
      const ctrlAx = bird.x + bird.size * 0.22 * cos;
      const ctrlAy = bird.y + bird.size * 0.22 * sin;
      const tipAx = bird.x + sweep * cos;
      const tipAy = bird.y + sweep * sin;

      for (const side of [-1, 1] as const) {
        const ss = side * span;
        const ctrlX = ctrlAx - ss * 0.55 * sin;
        const ctrlY = ctrlAy + ss * 0.55 * cos;
        const tipX = tipAx - ss * sin;
        const tipY = tipAy + ss * cos;
        g.moveTo(rootX, rootY);
        g.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
        g.stroke({ color: bird.color, width: 2.0 * strokeScale, alpha: 0.82, cap: 'round', join: 'round' });
      }

      // Small tapered body & tail
      const beakX = bird.x + bird.size * 0.42 * cos;
      const beakY = bird.y + bird.size * 0.42 * sin;
      const tailX = bird.x - bird.size * 0.46 * cos;
      const tailY = bird.y - bird.size * 0.46 * sin;
      g.moveTo(beakX, beakY);
      g.lineTo(tailX, tailY);
      g.stroke({ color: bird.color, width: 2.1 * strokeScale, alpha: 0.85, cap: 'round' });
    }
  }
}
