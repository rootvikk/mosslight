import type { Graphics } from 'pixi.js';
import { sampleGaussian, sampleLogNormal } from './animalUtils.ts';
import { PAL_INT } from './palette.ts';
import { Rng, clamp, lerp } from './rng.ts';
import { SpatialGrid } from './spatial.ts';
import { nearestRiverCoords, riverCurrentAt, riverPoint } from './world.ts';
import type { TimeLighting } from './timecycle.ts';
import type { Bounds, Prop, River, RiverEdgePoint, Vec2, World } from './types.ts';

interface PropWake {
  x: number;
  y: number;
  /** Downstream unit vector */
  fx: number;
  fy: number;
  /** Cross-stream unit vector */
  nx: number;
  ny: number;
  radius: number;
  phase: number;
  strength: number;
  hasEddy: boolean;
}

interface RiverFish {
  i0: number;
  u: number;
  /** River indices per second (negative = swimming upstream, positive = downstream) */
  flow: number;
  uAmp: number;
  uFreq: number;
  phase: number;
  len: number;
  width: number;
  tailFreq: number;
  alpha: number;
  iOffset: number;
  uOffset: number;
  burstI: number;
  burstU: number;
  burstTimer: number;
  nibbleTimer: number;
  nibbleActive: number;
}

interface LeapingFish {
  sx: number;
  sy: number;
  ex: number;
  ey: number;
  age: number;
  duration: number;
  peakH: number;
  size: number;
  enteredSplash: boolean;
}

interface SwimWake {
  x: number;
  y: number;
  fx: number;
  fy: number;
  nx: number;
  ny: number;
  size: number;
  age: number;
  life: number;
}

interface SkippedPebble {
  sx: number;
  sy: number;
  ex: number;
  ey: number;
  age: number;
  hopDur: number;
  peakH: number;
  dirX: number;
  dirY: number;
  hopDist: number;
  skipCount: number;
  maxSkips: number;
  sank: boolean;
  fadeAge: number;
}

interface RiverMist {
  i: number;
  u: number;
  rx: number;
  ry: number;
  speedScale: number;
  phase: number;
  alpha: number;
}

export interface WaterLifeCallbacks {
  onSurfaceRipple?: (x: number, y: number, size?: number, drift?: number) => void;
  onSplash?: (x: number, y: number, count: number, kind: 'leap' | 'skip', skipStep?: number) => void;
  onSkipLand?: (x: number, y: number, skips: number, sankInWater: boolean) => void;
  onDisturbWildlife?: (x: number, y: number, radius: number) => void;
}

export interface WaterLifeSnapshot {
  skippedPebbles: number;
  leapingFish: number;
  totalSkipsLaunched: number;
}

const FISH_COLOR = 0x3a5951;
const LEAP_HIGHLIGHT = PAL_INT.water.glint;

/**
 * Computes predicted water-skip bounce points from `origin` along `dir` for
 * both the slingshot trajectory preview and pebble launch validation.
 */
export function simulateSkipArc(
  world: World,
  originX: number,
  originY: number,
  dirX: number,
  dirY: number,
  power: number
): { entryDist: number | null; bounces: Vec2[]; maxSkips: number } {
  const len = Math.hypot(dirX, dirY) || 1;
  const nx = dirX / len;
  const ny = dirY / len;
  const p = clamp(power, 0.2, 1.0);
  const maxSkips = 2 + Math.round(p * 5);

  let entryDist: number | null = null;
  for (let d = 8; d <= 185; d += 8) {
    if (world.mask.at(originX + nx * d, originY + ny * d)) {
      entryDist = d;
      break;
    }
  }
  if (entryDist === null) {
    return { entryDist: null, bounces: [], maxSkips: 0 };
  }

  const bounces: Vec2[] = [];
  let curDist = entryDist + 24 + p * 42;
  let hopLen = 46 + p * 46;

  // Step slightly back toward water edge if first landing overshot a narrow channel
  if (!world.mask.at(originX + nx * curDist, originY + ny * curDist)) {
    curDist = entryDist + 10;
  }

  for (let s = 0; s < maxSkips; s++) {
    const bx = originX + nx * curDist;
    const by = originY + ny * curDist;
    if (!world.mask.at(bx, by)) break;
    bounces.push({ x: bx, y: by });
    hopLen *= 0.74;
    if (hopLen < 14) break;
    curDist += hopLen;
  }

  return { entryDist, bounces, maxSkips };
}

/**
 * Manages living-water details along the river:
 * - Subsurface fish silhouettes & occasional leaping fish arcs
 * - Shoreline lapping foam, prop V-wakes, and swirling rock eddies
 * - Morning/evening river mist and night moonlight/lantern water reflections
 * - Interactive skipping pebbles
 */
export class WaterLife {
  private readonly world: World;
  private readonly river: River;
  private readonly wakes: PropWake[] = [];
  private readonly wakeGrid = new SpatialGrid<PropWake>(256);
  private readonly wakeScratch: PropWake[] = [];
  private readonly swimWakes: SwimWake[] = [];
  private readonly fish: RiverFish[] = [];
  private readonly leaps: LeapingFish[] = [];
  private readonly pebbles: SkippedPebble[] = [];
  private readonly mists: RiverMist[] = [];
  private readonly rng: Rng;
  private leapTimer = 3.2;
  private leapCooldown = 0;
  private totalSkipsLaunched = 0;

  constructor(world: World, seed = 2026) {
    this.world = world;
    this.river = world.river;
    this.rng = new Rng(seed);
    this.initWakes(world);
    this.initFish(this.rng);
    this.initMist(this.rng);
  }

  private initWakes(world: World): void {
    const center = world.river.center;
    const n = center.length;

    const nearestCenterIndex = (x: number, y: number): { idx: number; distSq: number } => {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < n; i++) {
        const dx = center[i].x - x;
        const dy = center[i].y - y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist) {
          bestDist = d2;
          bestIdx = i;
        }
      }
      return { idx: bestIdx, distSq: bestDist };
    };

    const findWaterAnchor = (p: Prop): { x: number; y: number } | null => {
      if (p.type === 'lily') {
        return { x: p.x, y: p.y };
      }
      if (p.type !== 'reed' && p.type !== 'stone') {
        return null;
      }
      if (world.mask.at(p.x, p.y)) {
        return { x: p.x, y: p.y };
      }
      // Check if a bank-side reed or stone is right against the water edge
      const probeR = p.type === 'stone' ? 18 : 16;
      let sumX = 0;
      let sumY = 0;
      let hits = 0;
      for (let k = 0; k < 8; k++) {
        const ang = (k / 8) * Math.PI * 2;
        const wx = p.x + Math.cos(ang) * probeR;
        const wy = p.y + Math.sin(ang) * probeR;
        if (world.mask.at(wx, wy)) {
          sumX += wx;
          sumY += wy;
          hits++;
        }
      }
      if (hits === 0) return null;
      return {
        x: p.x * 0.35 + (sumX / hits) * 0.65,
        y: p.y * 0.35 + (sumY / hits) * 0.65,
      };
    };

    for (const p of world.props) {
      const anchor = findWaterAnchor(p);
      if (!anchor) continue;

      const { idx } = nearestCenterIndex(anchor.x, anchor.y);
      const a = center[Math.max(0, idx - 1)];
      const b = center[Math.min(n - 1, idx + 1)];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const fx = dx / len;
      const fy = dy / len;

      const baseRadius =
        p.type === 'lily' ? 10 * p.scale : p.type === 'stone' ? 12 * p.scale : 7.5 * p.scale;

      const wake: PropWake = {
        x: anchor.x,
        y: anchor.y,
        fx,
        fy,
        nx: -fy,
        ny: fx,
        radius: baseRadius,
        phase: p.phase,
        strength: p.type === 'lily' ? 0.95 : p.type === 'stone' ? 1.0 : 0.72,
        hasEddy: p.type === 'stone' || p.type === 'reed',
      };
      this.wakes.push(wake);
      this.wakeGrid.insert(wake.x, wake.y, wake);
    }
  }

  private initFish(rng: Rng): void {
    const n = this.river.left.length;
    const riverRatio = this.river.center.length / 220;
    const count = Math.round(18 * riverRatio);
    for (let k = 0; k < count; k++) {
      const prev = this.fish.length > 0 ? this.fish[this.fish.length - 1] : null;
      const joinSchool = prev !== null && k % 4 === 1;
      const upstream = joinSchool ? prev.flow < 0 : rng.chance(0.62);
      // Concentrate extra fish in the lower-mid Wide Lily Pond (~0.58..0.72 of river)
      const inPond = k % 3 === 0;
      const i0 = joinSchool
        ? clamp(prev.i0 + rng.range(-1.4, 1.4), 4, n - 4)
        : inPond
          ? rng.range(n * 0.58, n * 0.72)
          : rng.range(4, n - 4);
      const len = sampleLogNormal(rng, 14.0, 0.22, 9.2, 23.0);
      const sizeRatio = len / 14.0;
      const plumpness = clamp(sampleGaussian(rng, 1, 0.065), 0.86, 1.16);
      const width = Math.pow(sizeRatio, 0.92) * 3.35 * plumpness;
      const baseFlow = joinSchool
        ? Math.abs(prev.flow) * rng.range(0.95, 1.05) * (upstream ? -1 : 1)
        : (upstream ? -rng.range(0.45, 1.05) : rng.range(0.35, 0.85)) * Math.pow(sizeRatio, 0.25);
      this.fish.push({
        i0,
        u: joinSchool ? clamp(prev.u + rng.range(-0.07, 0.07), 0.22, 0.78) : rng.range(0.24, 0.76),
        flow: baseFlow,
        uAmp: rng.range(0.03, 0.09),
        uFreq: rng.range(0.35, 0.75) * Math.pow(sizeRatio, -0.25),
        phase: rng.range(0, Math.PI * 2),
        len,
        width,
        tailFreq: 7.6 * Math.sqrt(14.0 / len) * rng.range(0.9, 1.1),
        alpha: clamp(rng.range(0.16, 0.25) * (0.88 + 0.16 * sizeRatio), 0.14, 0.29),
        iOffset: 0,
        uOffset: 0,
        burstI: 0,
        burstU: 0,
        burstTimer: 0,
        nibbleTimer: rng.range(2.5, 9.5),
        nibbleActive: 0,
      });
    }
  }

  private initMist(rng: Rng): void {
    const n = this.river.center.length;
    const count = Math.round(42 * (n / 220));
    for (let k = 0; k < count; k++) {
      this.mists.push({
        i: rng.range(2, n - 3),
        u: rng.range(0.2, 0.8),
        rx: rng.range(36, 78),
        ry: rng.range(14, 28),
        speedScale: rng.range(0.45, 0.9),
        phase: rng.range(0, Math.PI * 2),
        alpha: rng.range(0.04, 0.085),
      });
    }
  }

  /** Record a fading V-shaped wake chevron from a swimming duck or water creature. */
  addSwimWake(x: number, y: number, hx: number, hy: number, sizeScale = 1): void {
    if (this.swimWakes.length >= 44) this.swimWakes.shift();
    this.swimWakes.push({
      x,
      y,
      fx: hx,
      fy: hy,
      nx: -hy,
      ny: hx,
      size: 9 * sizeScale,
      age: 0,
      life: 0.78,
    });
  }

  /** Spawns a parabolic leaping fish arc between two nearby river water points. */
  spawnFishLeap(sx: number, sy: number, callbacks?: WaterLifeCallbacks): boolean {
    if (this.leaps.length >= 4 || !this.world.mask.at(sx, sy)) return false;
    const rc = nearestRiverCoords(this.river, sx, sy);
    const cur = riverCurrentAt(this.river, rc.i, rc.u);
    const baseAng = Math.atan2(cur.ty, cur.tx) + this.rng.range(-1.2, 1.2);
    const dist = this.rng.range(26, 48);
    const ex = sx + Math.cos(baseAng) * dist;
    const ey = sy + Math.sin(baseAng) * dist * 0.72;
    if (!this.world.mask.at(ex, ey)) return false;

    this.leaps.push({
      sx,
      sy,
      ex,
      ey,
      age: 0,
      duration: this.rng.range(0.48, 0.68),
      peakH: this.rng.range(16, 28),
      size: this.rng.range(9.5, 13.5),
      enteredSplash: false,
    });
    callbacks?.onSurfaceRipple?.(sx, sy, 8.5, 0.6);
    callbacks?.onSplash?.(sx, sy, 4, 'leap');
    return true;
  }

  /** Launches a skipping flat pebble from `origin` toward `dir` using slingshot `power`. */
  launchSkippedPebble(
    originX: number,
    originY: number,
    dirX: number,
    dirY: number,
    power: number,
    callbacks?: WaterLifeCallbacks
  ): boolean {
    const len = Math.hypot(dirX, dirY);
    if (len < 1e-4) return false;
    const nx = dirX / len;
    const ny = dirY / len;
    const p = clamp(power, 0.2, 1.0);
    const sim = simulateSkipArc(this.world, originX, originY, nx, ny, p);

    this.totalSkipsLaunched++;
    if (sim.entryDist === null || sim.bounces.length === 0) {
      // Short gentle toss onto dry ground if player aimed away from water
      const tossDist = 42 + p * 30;
      const ex = clamp(originX + nx * tossDist, 40, this.world.W - 40);
      const ey = clamp(originY + ny * tossDist, 40, this.world.H - 40);
      this.pebbles.push({
        sx: originX,
        sy: originY - 12,
        ex,
        ey,
        age: 0,
        hopDur: 0.28,
        peakH: 18,
        dirX: nx,
        dirY: ny,
        hopDist: tossDist,
        skipCount: 0,
        maxSkips: 0,
        sank: false,
        fadeAge: 0,
      });
      return true;
    }

    const first = sim.bounces[0];
    const firstDist = Math.hypot(first.x - originX, first.y - (originY - 12));
    this.pebbles.push({
      sx: originX,
      sy: originY - 12,
      ex: first.x,
      ey: first.y,
      age: 0,
      hopDur: clamp(firstDist / (290 + p * 180), 0.16, 0.34),
      peakH: 18 + p * 14,
      dirX: nx,
      dirY: ny,
      hopDist: 46 + p * 46,
      skipCount: 0,
      maxSkips: sim.maxSkips,
      sank: false,
      fadeAge: 0,
    });
    callbacks?.onDisturbWildlife?.(originX, originY, 70);
    return true;
  }

  update(
    dt: number,
    t = 0,
    bounds?: Bounds,
    callbacksOrRipple?: WaterLifeCallbacks | ((x: number, y: number) => void),
    lighting?: TimeLighting
  ): void {
    const callbacks: WaterLifeCallbacks | undefined =
      typeof callbacksOrRipple === 'function'
        ? { onSurfaceRipple: callbacksOrRipple }
        : callbacksOrRipple;

    this.leapCooldown = Math.max(0, this.leapCooldown - dt);

    for (let i = this.swimWakes.length - 1; i >= 0; i--) {
      this.swimWakes[i].age += dt;
      if (this.swimWakes[i].age >= this.swimWakes[i].life) {
        this.swimWakes.splice(i, 1);
      }
    }

    for (const f of this.fish) {
      f.nibbleActive = Math.max(0, f.nibbleActive - dt);
      if (f.burstTimer > 0) {
        f.burstTimer = Math.max(0, f.burstTimer - dt);
        const decay = Math.exp(-dt * 2.4);
        f.iOffset += f.burstI * dt;
        f.uOffset = clamp(f.uOffset + f.burstU * dt, -0.35, 0.35);
        f.burstI *= decay;
        f.burstU *= decay;
      } else if (f.uOffset !== 0) {
        f.uOffset *= Math.exp(-dt * 0.6);
        if (Math.abs(f.uOffset) < 0.001) f.uOffset = 0;
      }

      if (bounds && callbacks?.onSurfaceRipple) {
        f.nibbleTimer -= dt;
        if (f.nibbleTimer <= 0) {
          f.nibbleTimer = this.rng.range(4.8, 10.5);
          if (f.burstTimer <= 0) {
            const iCur = f.i0 + f.iOffset + t * f.flow;
            const uCur = clamp(f.u + f.uOffset + Math.sin(t * f.uFreq + f.phase) * f.uAmp, 0.16, 0.84);
            const p = riverPoint(this.river, iCur, uCur);
            if (p.w >= 32 && p.x >= bounds.left && p.x <= bounds.right && p.y >= bounds.top && p.y <= bounds.bottom) {
              f.nibbleActive = 0.55;
              callbacks.onSurfaceRipple(p.x, p.y);
            }
          }
        }
      }
    }

    // Periodic ambient fish leaps (livelier at morning & evening)
    if (bounds) {
      const duskBonus = lighting && (lighting.phase === 'morning' || lighting.phase === 'evening') ? 1.45 : 1.0;
      this.leapTimer -= dt * duskBonus;
      if (this.leapTimer <= 0) {
        this.leapTimer = this.rng.range(4.0, 8.2);
        const visFish = this.fish.filter((f) => {
          const iCur = f.i0 + f.iOffset + t * f.flow;
          const uCur = clamp(f.u + f.uOffset, 0.2, 0.8);
          const p = riverPoint(this.river, iCur, uCur);
          return (
            p.w >= 48 &&
            p.x >= bounds.left + 40 &&
            p.x <= bounds.right - 40 &&
            p.y >= bounds.top + 40 &&
            p.y <= bounds.bottom - 40
          );
        });
        if (visFish.length > 0 && this.leapCooldown <= 0) {
          const chosen = this.rng.pick(visFish);
          const iCur = chosen.i0 + chosen.iOffset + t * chosen.flow;
          const p = riverPoint(this.river, iCur, clamp(chosen.u + chosen.uOffset, 0.24, 0.76));
          if (this.spawnFishLeap(p.x, p.y, callbacks)) {
            this.leapCooldown = 1.6;
          }
        }
      }
    }

    for (let i = this.leaps.length - 1; i >= 0; i--) {
      const l = this.leaps[i];
      l.age += dt;
      if (l.age >= l.duration) {
        callbacks?.onSurfaceRipple?.(l.ex, l.ey, 11.5, 0.7);
        callbacks?.onSplash?.(l.ex, l.ey, 5, 'leap');
        this.leaps.splice(i, 1);
      }
    }

    this.updatePebbles(dt, t, callbacks);
    this.updateMist(dt);
  }

  private updatePebbles(dt: number, t: number, callbacks?: WaterLifeCallbacks): void {
    for (let i = this.pebbles.length - 1; i >= 0; i--) {
      const p = this.pebbles[i];
      if (p.sank) {
        p.fadeAge += dt;
        if (p.fadeAge >= 0.35) {
          this.pebbles.splice(i, 1);
        }
        continue;
      }

      p.age += dt;
      if (p.age < p.hopDur) continue;

      const lx = p.ex;
      const ly = p.ey;
      if (p.maxSkips > 0 && this.world.mask.at(lx, ly)) {
        p.skipCount++;
        const rSize = clamp(13 - p.skipCount * 1.0, 6.5, 13);
        callbacks?.onSurfaceRipple?.(lx, ly, rSize, 0.75);
        callbacks?.onSplash?.(lx, ly, 5, 'skip', p.skipCount - 1);
        this.disturbFishNear(lx, ly, t, 110);
        callbacks?.onDisturbWildlife?.(lx, ly, 105);

        if (p.skipCount < p.maxSkips) {
          const nextDist = p.hopDist * this.rng.range(0.68, 0.78);
          if (nextDist >= 13) {
            const steer = this.rng.range(-0.06, 0.06);
            const cos = Math.cos(steer);
            const sin = Math.sin(steer);
            const ndx = p.dirX * cos - p.dirY * sin;
            const ndy = p.dirX * sin + p.dirY * cos;
            p.dirX = ndx;
            p.dirY = ndy;
            p.sx = lx;
            p.sy = ly;
            p.ex = lx + ndx * nextDist;
            p.ey = ly + ndy * nextDist;
            p.hopDist = nextDist;
            p.hopDur = Math.max(0.11, p.hopDur * 0.8);
            p.peakH = Math.max(4.5, p.peakH * 0.7);
            p.age = 0;
            continue;
          }
        }

        // Final sink in water
        p.sank = true;
        p.fadeAge = 0;
        callbacks?.onSkipLand?.(lx, ly, p.skipCount, true);
      } else {
        // Hit dry bank or dry toss
        p.sank = true;
        p.fadeAge = 0;
        callbacks?.onSkipLand?.(lx, ly, p.skipCount, false);
      }
    }
  }

  private updateMist(dt: number): void {
    const n = this.river.center.length;
    for (const m of this.mists) {
      const cur = riverCurrentAt(this.river, m.i, m.u);
      m.i = (m.i + m.speedScale * cur.indexRate * dt) % Math.max(1, n - 2);
    }
  }

  /**
   * Nudges nearby subsurface fish away from a ripple or shoreline splash.
   */
  disturbFishNear(wx: number, wy: number, t: number, radius = 135, callbacks?: WaterLifeCallbacks): boolean {
    const rSq = radius * radius;
    let disturbed = false;
    for (const f of this.fish) {
      const iCur = f.i0 + f.iOffset + t * f.flow;
      const uCur = clamp(f.u + f.uOffset + Math.sin(t * f.uFreq + f.phase) * f.uAmp, 0.16, 0.84);
      const p = riverPoint(this.river, iCur, uCur);
      const dx = p.x - wx;
      const dy = p.y - wy;
      const dSq = dx * dx + dy * dy;
      if (dSq > rSq) continue;

      const pNextI = riverPoint(this.river, iCur + 0.5, uCur);
      const pNextU = riverPoint(this.river, iCur, Math.min(0.9, uCur + 0.1));
      const tiX = pNextI.x - p.x;
      const tiY = pNextI.y - p.y;
      const tuX = pNextU.x - p.x;
      const tuY = pNextU.y - p.y;
      const d = Math.sqrt(dSq) || 1;
      const awayX = dx / d;
      const awayY = dy / d;

      const pushI = awayX * tiX + awayY * tiY >= 0 ? 1 : -1;
      const pushU = awayX * tuX + awayY * tuY >= 0 ? 1 : -1;
      const strength = 1 - (d / radius) * 0.5;
      f.burstI = pushI * (2.6 + 1.8 * strength);
      f.burstU = pushU * (0.28 + 0.22 * strength);
      f.burstTimer = 1.25;
      disturbed = true;

      if (this.leapCooldown <= 0 && this.rng.chance(0.22)) {
        if (this.spawnFishLeap(p.x, p.y, callbacks)) {
          this.leapCooldown = 2.2;
        }
      }
    }
    return disturbed;
  }

  /**
   * Draws soft, dark fish silhouettes swimming beneath the water sparkles layer.
   */
  drawFish(g: Graphics, t: number, b: Bounds): void {
    const margin = 40;
    for (const f of this.fish) {
      const iCur = f.i0 + f.iOffset + t * f.flow;
      const uCur = clamp(f.u + f.uOffset + Math.sin(t * f.uFreq + f.phase) * f.uAmp, 0.16, 0.84);
      const p = riverPoint(this.river, iCur, uCur);

      if (p.x < b.left - margin || p.x > b.right + margin || p.y < b.top - margin || p.y > b.bottom + margin) {
        continue;
      }
      if (p.w < 32) continue;

      const dtStep = 0.2;
      const burstActive = f.burstTimer > 0;
      const iAhead = iCur + dtStep * (f.flow + (burstActive ? f.burstI : 0));
      const uAhead = clamp(
        f.u +
          f.uOffset +
          (burstActive ? dtStep * f.burstU : 0) +
          Math.sin((t + dtStep) * f.uFreq + f.phase) * f.uAmp,
        0.16,
        0.84
      );
      const pAhead = riverPoint(this.river, iAhead, uAhead);

      const hdx = pAhead.x - p.x;
      const hdy = pAhead.y - p.y;
      const hLen = Math.hypot(hdx, hdy) || 1;
      const hx = hdx / hLen;
      const hy = hdy / hLen;
      const sx = -hy;
      const sy = hx;

      const wagFreq = f.tailFreq * (burstActive ? 1.85 : 1);
      const wag = Math.sin(t * wagFreq + f.phase) * 0.28;
      const depthPulse = 0.85 + 0.15 * Math.sin(t * 0.7 + f.phase);
      const surfaceRise = f.nibbleActive > 0 ? Math.sin((f.nibbleActive / 0.55) * Math.PI) * 0.14 : 0;
      const alpha = f.alpha * depthPulse + surfaceRise;
      const L = f.len;
      const W = f.width;

      // Soft outer halo for underwater depth
      const hNoseX = p.x + hx * (L * 0.52);
      const hNoseY = p.y + hy * (L * 0.52);
      const hTailLx = -L * 0.62;
      const hTailLy = wag * W * 1.4;
      const hTailX = p.x + hx * hTailLx + sx * hTailLy;
      const hTailY = p.y + hy * hTailLx + sy * hTailLy;
      const hSideAx = p.x + hx * (L * 0.08);
      const hSideAy = p.y + hy * (L * 0.08);
      const hSideDx = sx * (W * 1.35);
      const hSideDy = sy * (W * 1.35);
      g.moveTo(hNoseX, hNoseY);
      g.quadraticCurveTo(hSideAx + hSideDx, hSideAy + hSideDy, hTailX, hTailY);
      g.quadraticCurveTo(hSideAx - hSideDx, hSideAy - hSideDy, hNoseX, hNoseY);
      g.fill({ color: FISH_COLOR, alpha: alpha * 0.42 });

      // Main tapered fish body
      const noseX = p.x + hx * (L * 0.48);
      const noseY = p.y + hy * (L * 0.48);
      const tailLx = -L * 0.42;
      const tailLy = wag * W * 0.85;
      const tailBaseX = p.x + hx * tailLx + sx * tailLy;
      const tailBaseY = p.y + hy * tailLx + sy * tailLy;
      const bodyAx = p.x + hx * (L * 0.1);
      const bodyAy = p.y + hy * (L * 0.1);
      const bodyDx = sx * W;
      const bodyDy = sy * W;
      g.moveTo(noseX, noseY);
      g.quadraticCurveTo(bodyAx + bodyDx, bodyAy + bodyDy, tailBaseX, tailBaseY);
      g.quadraticCurveTo(bodyAx - bodyDx, bodyAy - bodyDy, noseX, noseY);
      g.fill({ color: FISH_COLOR, alpha });

      // Gentle wagging tail fin
      const finBaseX = p.x + hx * (-L * 0.72) + sx * (wag * W * 1.8);
      const finBaseY = p.y + hy * (-L * 0.72) + sy * (wag * W * 1.8);
      const finDx = sx * (W * 0.72);
      const finDy = sy * (W * 0.72);
      g.moveTo(tailBaseX, tailBaseY);
      g.lineTo(finBaseX + finDx, finBaseY + finDy);
      g.lineTo(finBaseX - finDx, finBaseY - finDy);
      g.closePath();
      g.fill({ color: FISH_COLOR, alpha: alpha * 0.85 });
    }
  }

  /**
   * Draws subtle pulsing and sliding foam/highlight strokes along both riverbanks
   * using river.left, river.right, and river.edge.
   */
  drawShoreline(g: Graphics, t: number, b: Bounds): void {
    const { left, right, edge } = this.river;
    const n = left.length;
    const margin = 48;

    const drawBank = (bank: Vec2[], edgeOffset: 0 | 1, sideSeed: number): void => {
      for (let i = 1; i < n - 3; i += 2) {
        const p0 = bank[i];
        if (
          p0.x < b.left - margin ||
          p0.x > b.right + margin ||
          p0.y < b.top - margin ||
          p0.y > b.bottom + margin
        ) {
          continue;
        }

        const patchWave = Math.sin(i * 0.72 - t * 0.55 + sideSeed);
        if (patchWave < -0.15) continue;

        const lap = 0.5 + 0.5 * Math.sin(t * 1.35 - i * 0.42 + sideSeed * 1.7);
        const e0: RiverEdgePoint = edge[i * 2 + edgeOffset];
        const e1: RiverEdgePoint = edge[(i + 1) * 2 + edgeOffset];
        const e2: RiverEdgePoint = edge[(i + 2) * 2 + edgeOffset];

        const inset0 = 2.0 + lap * 4.2;
        const inset1 = 2.2 + (0.5 + 0.5 * Math.sin(t * 1.35 - (i + 1) * 0.42 + sideSeed * 1.7)) * 4.2;
        const inset2 = 2.0 + (0.5 + 0.5 * Math.sin(t * 1.35 - (i + 2) * 0.42 + sideSeed * 1.7)) * 4.2;

        const x0 = p0.x - e0.nx * inset0;
        const y0 = p0.y - e0.ny * inset0;
        const x1 = bank[i + 1].x - e1.nx * inset1;
        const y1 = bank[i + 1].y - e1.ny * inset1;
        const x2 = bank[i + 2].x - e2.nx * inset2;
        const y2 = bank[i + 2].y - e2.ny * inset2;

        const alpha = clamp((patchWave + 0.15) * 0.24 * (0.55 + lap * 0.45), 0, 0.28);
        g.moveTo(x0, y0);
        g.quadraticCurveTo(x1, y1, x2, y2);
        g.stroke({ color: PAL_INT.water.light, width: 1.4, alpha, cap: 'round', join: 'round' });

        if (lap > 0.58) {
          const glintAlpha = alpha * 0.65 * ((lap - 0.58) / 0.42);
          if (glintAlpha < 0.02) continue;
          const glintInset = inset1 + 2.4;
          const gx0 = p0.x - e0.nx * (inset0 + 2.0);
          const gy0 = p0.y - e0.ny * (inset0 + 2.0);
          const gx1 = bank[i + 1].x - e1.nx * glintInset;
          const gy1 = bank[i + 1].y - e1.ny * glintInset;
          const gx2 = bank[i + 2].x - e2.nx * (inset2 + 2.0);
          const gy2 = bank[i + 2].y - e2.ny * (inset2 + 2.0);
          g.moveTo(gx0, gy0);
          g.quadraticCurveTo(gx1, gy1, gx2, gy2);
          g.stroke({
            color: PAL_INT.water.glint,
            width: 0.9,
            alpha: glintAlpha,
            cap: 'round',
            join: 'round',
          });
        }
      }
    };

    drawBank(left, 0, 0);
    drawBank(right, 1, 2.3);
  }

  /**
   * Draws V-shaped wakes, trailing ripples, and swirling eddies downstream of river props.
   */
  drawWakes(g: Graphics, t: number, b: Bounds): void {
    const margin = 48;
    const visibleWakes = this.wakeGrid.queryBounds(b, margin, this.wakeScratch);
    for (const w of visibleWakes) {
      if (
        w.x < b.left - margin ||
        w.x > b.right + margin ||
        w.y < b.top - margin ||
        w.y > b.bottom + margin
      ) {
        continue;
      }

      const pulse = 0.5 + 0.5 * Math.sin(t * 1.6 + w.phase);
      const wakeLen = (14 + w.radius * 1.25) * (0.88 + pulse * 0.16);
      const spread = w.radius * 0.95 + 5.5;
      const baseAlpha = (0.14 + pulse * 0.1) * w.strength;

      // Left & right V-wake arms curving gently downstream
      for (const side of [-1, 1] as const) {
        const sx = w.x + w.nx * side * (w.radius * 0.55) + w.fx * (w.radius * 0.15);
        const sy = w.y + w.ny * side * (w.radius * 0.55) + w.fy * (w.radius * 0.15);
        const cx = w.x + w.fx * (wakeLen * 0.48) + w.nx * side * (w.radius * 0.6 + spread * 0.38);
        const cy = w.y + w.fy * (wakeLen * 0.48) + w.ny * side * (w.radius * 0.6 + spread * 0.38);
        const ex = w.x + w.fx * wakeLen + w.nx * side * spread;
        const ey = w.y + w.fy * wakeLen + w.ny * side * spread;

        g.moveTo(sx, sy);
        g.quadraticCurveTo(cx, cy, ex, ey);
        g.stroke({
          color: PAL_INT.water.light,
          width: 1.15,
          alpha: baseAlpha,
          cap: 'round',
          join: 'round',
        });
      }

      // Two staggered trailing ripple arcs drifting downstream behind the prop
      for (let k = 0; k < 2; k++) {
        const cycle = ((t * 0.42 + w.phase * 0.159 + k * 0.5) % 1 + 1) % 1;
        const dist = w.radius * 0.5 + cycle * (13 + w.radius * 0.8);
        const arcHalf = w.radius * (0.45 + cycle * 0.55);
        const arcAlpha = Math.sin(cycle * Math.PI) * 0.2 * w.strength;
        if (arcAlpha < 0.02) continue;

        const ax = w.x + w.fx * dist;
        const ay = w.y + w.fy * dist;
        const p0x = ax - w.nx * arcHalf;
        const p0y = ay - w.ny * arcHalf;
        const p1x = ax + w.nx * arcHalf;
        const p1y = ay + w.ny * arcHalf;
        const ctrlX = ax + w.fx * (2.5 + cycle * 2.5);
        const ctrlY = ay + w.fy * (2.5 + cycle * 2.5);

        g.moveTo(p0x, p0y);
        g.quadraticCurveTo(ctrlX, ctrlY, p1x, p1y);
        g.stroke({
          color: PAL_INT.water.glint,
          width: 0.95,
          alpha: arcAlpha,
          cap: 'round',
        });
      }

      // Subtle swirling eddy curl behind stones & bank reeds
      if (w.hasEddy) {
        const eddyCycle = ((t * 0.52 + w.phase * 0.31) % 1 + 1) % 1;
        const eddyAlpha = Math.sin(eddyCycle * Math.PI) * 0.16 * w.strength;
        if (eddyAlpha > 0.02) {
          const ex = w.x + w.fx * (w.radius * 0.9 + eddyCycle * 10);
          const ey = w.y + w.fy * (w.radius * 0.9 + eddyCycle * 10);
          const spinDir = Math.sin(w.phase) >= 0 ? 1 : -1;
          const startAng = w.phase + t * 2.2 * spinDir;
          const er = 3.2 + eddyCycle * 3.8;
          for (let s = 0; s <= 7; s++) {
            const frac = s / 7;
            const ang = startAng + spinDir * frac * Math.PI * 1.45;
            const rad = er * (0.4 + frac * 0.6);
            const px = ex + Math.cos(ang) * rad;
            const py = ey + Math.sin(ang) * rad * 0.66;
            if (s === 0) g.moveTo(px, py);
            else g.lineTo(px, py);
          }
          g.stroke({
            color: PAL_INT.water.glint,
            width: 0.9,
            alpha: eddyAlpha,
            cap: 'round',
          });
        }
      }
    }

    // Trailing V-wake chevrons behind swimming ducks
    for (const sw of this.swimWakes) {
      if (sw.x < b.left - 32 || sw.x > b.right + 32 || sw.y < b.top - 32 || sw.y > b.bottom + 32) {
        continue;
      }
      const k = sw.age / sw.life;
      const alpha = (1 - k) * 0.22;
      if (alpha < 0.015) continue;
      const spread = sw.size * (0.65 + k * 1.15);
      const back = sw.size * (0.45 + k * 0.9);
      const lx = sw.x - sw.fx * back + sw.nx * spread;
      const ly = sw.y - sw.fy * back + sw.ny * spread;
      const rx = sw.x - sw.fx * back - sw.nx * spread;
      const ry = sw.y - sw.fy * back - sw.ny * spread;
      g.moveTo(lx, ly);
      g.lineTo(sw.x, sw.y);
      g.lineTo(rx, ry);
      g.stroke({ color: PAL_INT.water.light, width: 1.05, alpha, cap: 'round', join: 'round' });
    }
  }

  /**
   * Draws airborne leaping fish arcs, water shadows, and skipped pebbles.
   */
  drawSurfaceExtras(g: Graphics, t: number, b: Bounds, lighting?: TimeLighting): void {
    // 1. Soft feathered morning/evening mist wisps drifting along the river
    const mistFactor =
      lighting?.phase === 'morning'
        ? 0.95
        : lighting?.phase === 'evening'
          ? 0.85
          : lighting?.phase === 'night'
            ? 0.3
            : 0;
    if (mistFactor > 0.05) {
      for (const m of this.mists) {
        const pt = riverPoint(this.river, m.i, m.u);
        if (
          pt.x < b.left - m.rx - 20 ||
          pt.x > b.right + m.rx + 20 ||
          pt.y < b.top - m.ry - 20 ||
          pt.y > b.bottom + m.ry + 20
        ) {
          continue;
        }
        const breath = 0.72 + 0.28 * Math.sin(t * 0.55 + m.phase);
        const baseAlpha = m.alpha * 0.55 * mistFactor * breath;
        if (baseAlpha < 0.008) continue;
        const rx = m.rx * (0.92 + 0.08 * breath);
        const ry = m.ry;
        g.ellipse(pt.x, pt.y, rx, ry);
        g.fill({ color: 0xf0f6f0, alpha: baseAlpha * 0.32 });
        g.ellipse(pt.x, pt.y, rx * 0.7, ry * 0.7);
        g.fill({ color: 0xf2f7f2, alpha: baseAlpha * 0.42 });
        g.ellipse(pt.x, pt.y, rx * 0.42, ry * 0.42);
        g.fill({ color: 0xf5faf5, alpha: baseAlpha * 0.48 });
      }
    }

    // 2. Leaping fish arcs
    for (const l of this.leaps) {
      const k = clamp(l.age / l.duration, 0, 1);
      const gx = lerp(l.sx, l.ex, k);
      const gy = lerp(l.sy, l.ey, k);
      if (gx < b.left - 36 || gx > b.right + 36 || gy < b.top - 48 || gy > b.bottom + 36) {
        continue;
      }

      const z = 4 * l.peakH * k * (1 - k);
      const shadowScale = 1 - (z / l.peakH) * 0.45;
      g.ellipse(gx, gy, l.size * 0.45 * shadowScale, l.size * 0.18 * shadowScale);
      g.fill({ color: PAL_INT.water.shade, alpha: 0.25 * (1 - Math.abs(k - 0.5) * 0.6) });

      const vx = l.ex - l.sx;
      const vy = l.ey - l.sy - 4 * l.peakH * (1 - 2 * k);
      const ang = Math.atan2(vy, vx);
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      const fx = gx;
      const fy = gy - z;
      const L = l.size;
      const W = l.size * 0.24;

      const noseX = fx + cos * (L * 0.48);
      const noseY = fy + sin * (L * 0.48);
      const tailX = fx - cos * (L * 0.52);
      const tailY = fy - sin * (L * 0.52);
      const sideX = -sin * W;
      const sideY = cos * W;

      g.moveTo(noseX, noseY);
      g.quadraticCurveTo(fx + sideX, fy + sideY, tailX, tailY);
      g.quadraticCurveTo(fx - sideX, fy - sideY, noseX, noseY);
      g.fill({ color: FISH_COLOR, alpha: 0.85 });

      // Silver-water glint stroke along upper back
      g.moveTo(fx + cos * (L * 0.34), fy + sin * (L * 0.34) - 1);
      g.lineTo(fx - cos * (L * 0.22), fy - sin * (L * 0.22) - 1);
      g.stroke({ color: LEAP_HIGHLIGHT, width: 1.15, alpha: 0.78, cap: 'round' });
    }

    // 3. Skipped pebbles
    for (const p of this.pebbles) {
      if (p.sank) {
        const k = clamp(p.fadeAge / 0.35, 0, 1);
        g.circle(p.ex, p.ey, 2.2 * (1 - k));
        g.fill({ color: PAL_INT.water.shade, alpha: (1 - k) * 0.45 });
        continue;
      }
      const k = clamp(p.age / p.hopDur, 0, 1);
      const gx = lerp(p.sx, p.ex, k);
      const gy = lerp(p.sy, p.ey, k);
      if (gx < b.left - 32 || gx > b.right + 32 || gy < b.top - 48 || gy > b.bottom + 32) {
        continue;
      }
      const z = 4 * p.peakH * k * (1 - k);
      const shadowScale = clamp(1 - z / 45, 0.45, 1);
      g.ellipse(gx, gy, 3.2 * shadowScale, 1.8 * shadowScale);
      g.fill({ color: PAL_INT.inkSoft, alpha: 0.22 });

      g.ellipse(gx, gy - z, 3.4, 2.4);
      g.fill({ color: PAL_INT.stone.base, alpha: 0.96 });
      g.stroke({ color: PAL_INT.ink, width: 1.1, alpha: 0.88 });
    }
  }

  /**
   * Draws soft horizontal moon/firefly reflections on water in nightGlowContainer.
   */
  drawNightReflections(g: Graphics, t: number, b: Bounds, lighting: TimeLighting): void {
    const nf = lighting.nightFactor;
    if (nf <= 0.12) return;
    const n = this.river.center.length;
    const alphaScale = clamp((nf - 0.12) / 0.88, 0, 1);

    for (let i = 2; i < n - 2; i += 3) {
      const c = this.river.center[i];
      if (c.x < b.left - 60 || c.x > b.right + 60 || c.y < b.top - 60 || c.y > b.bottom + 60) {
        continue;
      }
      const sway = Math.sin(t * 1.1 + i * 0.7) * 0.08;
      const pt = riverPoint(this.river, i, 0.5 + sway);
      const glintWave = 0.5 + 0.5 * Math.sin(t * 1.7 + i * 1.37);
      if (glintWave < 0.35) continue;

      const halfW = (6 + glintWave * 10) * Math.min(1.2, pt.w / 320);
      const a = (glintWave - 0.35) * 0.26 * alphaScale;
      g.moveTo(pt.x - halfW, pt.y);
      g.lineTo(pt.x + halfW, pt.y + Math.sin(t * 2.1 + i) * 1.2);
      g.stroke({ color: 0xd9e8ff, width: 1.1, alpha: a, cap: 'round' });
    }

    // Warm golden reflection shimmer near riverside lanterns
    if (this.world.lanterns) {
      for (const l of this.world.lanterns) {
        if (l.x < b.left - 240 || l.x > b.right + 240 || l.y < b.top - 240 || l.y > b.bottom + 240) {
          continue;
        }
        const rc = nearestRiverCoords(this.river, l.x, l.y);
        if (rc.dist > 220) continue;
        const proximity = 1 - rc.dist / 220;
        for (let k = -1; k <= 1; k++) {
          const shimmer = 0.6 + 0.4 * Math.sin(t * 2.6 + k * 1.7);
          const rx = rc.x + k * 9 + Math.sin(t * 1.9 + k) * 3;
          const ry = rc.y + k * 5;
          if (!this.world.mask.at(rx, ry)) continue;
          const w = 10 + (1 - Math.abs(k)) * 7;
          g.moveTo(rx - w, ry);
          g.lineTo(rx + w, ry);
          g.stroke({ color: 0xffe49c, width: 1.4, alpha: 0.28 * proximity * shimmer * alphaScale, cap: 'round' });
        }
      }
    }
  }

  /**
   * Draws the hand-inked pebble-skip slingshot tether, dotted arc, and bounce rings.
   */
  drawSlingshotPreview(
    g: Graphics,
    originX: number,
    originY: number,
    pullStartX: number,
    pullStartY: number,
    pullCurX: number,
    pullCurY: number
  ): void {
    const dx = pullStartX - pullCurX;
    const dy = pullStartY - pullCurY;
    const pullDist = Math.hypot(dx, dy);
    if (pullDist < 6) return;

    const power = clamp(pullDist / 135, 0.2, 1.0);
    const dirX = dx / pullDist;
    const dirY = dy / pullDist;
    const sim = simulateSkipArc(this.world, originX, originY, dirX, dirY, power);

    // Subtle pull-back tether from pointer anchor to current cursor
    g.moveTo(pullStartX, pullStartY);
    g.lineTo(pullCurX, pullCurY);
    g.stroke({ color: PAL_INT.inkSoft, width: 1.6, alpha: 0.42, cap: 'round' });
    g.circle(pullStartX, pullStartY, 3.2);
    g.fill({ color: PAL_INT.paper, alpha: 0.72 });
    g.stroke({ color: PAL_INT.inkSoft, width: 1.1, alpha: 0.65 });

    // Pebble held at launch position
    g.circle(originX, originY - 12, 3.5);
    g.fill({ color: PAL_INT.stone.base, alpha: 0.95 });
    g.stroke({ color: PAL_INT.ink, width: 1.1, alpha: 0.88 });

    if (sim.bounces.length === 0) {
      // Muted short indicator when aiming inland
      const endX = originX + dirX * (38 + power * 26);
      const endY = originY - 12 + dirY * (38 + power * 26);
      g.moveTo(originX, originY - 12);
      g.lineTo(endX, endY);
      g.stroke({ color: PAL_INT.inkSoft, width: 1.2, alpha: 0.35, cap: 'round' });
      return;
    }

    // Dotted arc from player to first bounce, then preview bounce rings along the river
    let prevX = originX;
    let prevY = originY - 12;
    for (let bIdx = 0; bIdx < sim.bounces.length; bIdx++) {
      const pt = sim.bounces[bIdx];
      const dots = bIdx === 0 ? 5 : 3;
      const arcH = bIdx === 0 ? 16 : 8 * Math.pow(0.75, bIdx);
      for (let d = 1; d < dots; d++) {
        const u = d / dots;
        const ax = lerp(prevX, pt.x, u);
        const ay = lerp(prevY, pt.y, u) - 4 * arcH * u * (1 - u);
        g.circle(ax, ay, 1.5);
        g.fill({ color: PAL_INT.paper, alpha: 0.78 });
      }

      const ringAlpha = clamp(0.72 - bIdx * 0.08, 0.28, 0.72);
      const ringR = clamp(8.5 - bIdx * 0.75, 4.5, 8.5);
      g.ellipse(pt.x, pt.y, ringR, ringR * 0.62);
      g.stroke({ color: PAL_INT.water.glint, width: 1.4, alpha: ringAlpha });
      g.circle(pt.x, pt.y, 2.0);
      g.fill({ color: PAL_INT.paper, alpha: ringAlpha * 0.9 });

      prevX = pt.x;
      prevY = pt.y;
    }
  }

  getSnapshot(): WaterLifeSnapshot {
    return {
      skippedPebbles: this.pebbles.length,
      leapingFish: this.leaps.length,
      totalSkipsLaunched: this.totalSkipsLaunched,
    };
  }
}
