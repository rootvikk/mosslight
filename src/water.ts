import type { Graphics } from 'pixi.js';
import { sampleGaussian, sampleLogNormal } from './animalUtils.ts';
import { PAL_INT } from './palette.ts';
import { Rng, clamp } from './rng.ts';
import { SpatialGrid } from './spatial.ts';
import { riverPoint } from './world.ts';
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

const FISH_COLOR = 0x3a5951;

/**
 * Manages living-water details along the river:
 * - Subsurface fish silhouettes swimming beneath sparkles
 * - Shoreline lapping foam and highlight strokes along riverbanks
 * - V-shaped wakes and trailing ripples downstream of river props
 */
export class WaterLife {
  private readonly river: River;
  private readonly wakes: PropWake[] = [];
  private readonly wakeGrid = new SpatialGrid<PropWake>(256);
  private readonly wakeScratch: PropWake[] = [];
  private readonly swimWakes: SwimWake[] = [];
  private readonly fish: RiverFish[] = [];
  private readonly rng: Rng;

  constructor(world: World, seed = 2026) {
    this.river = world.river;
    this.rng = new Rng(seed);
    this.initWakes(world);
    this.initFish(this.rng);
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

  update(
    dt: number,
    t = 0,
    bounds?: Bounds,
    onSurfaceRipple?: (x: number, y: number) => void
  ): void {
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

      if (bounds && onSurfaceRipple) {
        f.nibbleTimer -= dt;
        if (f.nibbleTimer <= 0) {
          f.nibbleTimer = this.rng.range(4.8, 10.5);
          if (f.burstTimer <= 0) {
            const iCur = f.i0 + f.iOffset + t * f.flow;
            const uCur = clamp(f.u + f.uOffset + Math.sin(t * f.uFreq + f.phase) * f.uAmp, 0.16, 0.84);
            const p = riverPoint(this.river, iCur, uCur);
            if (p.w >= 32 && p.x >= bounds.left && p.x <= bounds.right && p.y >= bounds.top && p.y <= bounds.bottom) {
              f.nibbleActive = 0.55;
              onSurfaceRipple(p.x, p.y);
            }
          }
        }
      }
    }
  }

  /**
   * Nudges nearby subsurface fish away from a ripple or shoreline splash.
   */
  disturbFishNear(wx: number, wy: number, t: number, radius = 135): boolean {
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

      // Sample slightly ahead in the fish's swimming direction to orient the body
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

        // Break shoreline foam into organic, sliding patches
        const patchWave = Math.sin(i * 0.72 - t * 0.55 + sideSeed);
        if (patchWave < -0.15) continue;

        const lap = 0.5 + 0.5 * Math.sin(t * 1.35 - i * 0.42 + sideSeed * 1.7);
        const e0: RiverEdgePoint = edge[i * 2 + edgeOffset];
        const e1: RiverEdgePoint = edge[(i + 1) * 2 + edgeOffset];
        const e2: RiverEdgePoint = edge[(i + 2) * 2 + edgeOffset];

        const inset0 = 2.0 + lap * 4.2;
        const inset1 = 2.2 + (0.5 + 0.5 * Math.sin(t * 1.35 - (i + 1) * 0.42 + sideSeed * 1.7)) * 4.2;
        const inset2 = 2.0 + (0.5 + 0.5 * Math.sin(t * 1.35 - (i + 2) * 0.42 + sideSeed * 1.7)) * 4.2;

        // Outward normal is (nx, ny), so -nx, -ny moves inward onto the water surface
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
   * Draws V-shaped wakes and trailing ripples downstream of lily, reed, and river stone props.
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
}
