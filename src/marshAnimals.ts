import { Container, Texture } from 'pixi.js';
import { Rng, clamp } from './rng.ts';
import { biomeWeightsAt, isWalkable, nearestRiverCoords } from './world.ts';
import {
  BaseCritter,
  CohortSpec,
  SpeciesSizeProfile,
  TargetBias,
  collectRoundedSizes,
  createBaseCritter,
  createCohortSampler,
  findCompanionSite,
  findNearestAnchor,
  loadSpeciesFrames,
  notifyMentorMoved,
  pickTrailingSpot,
  sampleAnimalVariation,
  scoreSocialCandidate,
  stepIdleLook,
  stepWindReaction,
  syncCritterTransform,
  tickCritterCommon,
  triggerStartleCascade,
  tryPeerInteraction,
} from './animalUtils.ts';
import type { Bounds, Vec2, World } from './types.ts';
import type { WildlifeFocus } from './wildlife.ts';

const DUCK_FRAMES = ['idle', 'waddle-1', 'waddle-2', 'swim'] as const;

export type DuckFrameName = (typeof DUCK_FRAMES)[number];

export interface MarshAnimalFrames {
  duck: Record<DuckFrameName, Texture>;
}

let cachedFramesPromise: Promise<MarshAnimalFrames> | null = null;

/** Load all sprite frames for Marsh & River roaming animals. */
export function loadMarshAnimalFrames(): Promise<MarshAnimalFrames> {
  if (cachedFramesPromise) return cachedFramesPromise;
  cachedFramesPromise = loadSpeciesFrames('duck', DUCK_FRAMES).then((duck) => ({
    duck,
  }));
  return cachedFramesPromise;
}

interface DuckCritter extends BaseCritter {
  species: 'duck';
  state: 'idle' | 'waddle' | 'swim';
  inWater: boolean;
  cx: number;
  cy: number;
  stridePhase: number;
  rippleTimer: number;
  lookTimer: number;
  floatBobY: number;
  floatTilt: number;
  preenTimer: number;
  preenActive: number;
  dabbleTimer: number;
  dabbleActive: number;
  wakeTimer: number;
  escortTimer: number;
}

export interface MarshAnimalCallbacks {
  onWaterRipple?: (x: number, y: number, size: number, drift: number) => void;
  onWaterSplash?: (x: number, y: number, count?: number, intensity?: number) => void;
  onSwimWake?: (x: number, y: number, hx: number, hy: number, sizeScale: number) => void;
  onRustleFoliage?: (x: number, y: number, intensity: number, brushOnly?: boolean) => void;
  onFoliageRustleSound?: (x: number, y: number) => void;
  onBrushLily?: (x: number, y: number, intensity: number) => void;
  onStepPrint?: (x: number, y: number, angle: number, sizeScale: number) => void;
  onStartle?: (x: number, y: number, radius: number) => void;
}

export interface MarshAnimalSnapshot {
  total: number;
  visible: number;
  ducks: number;
  sizes: {
    duck: number[];
  };
}

const DUCK_TARGET_HEIGHT = 34;
const DUCK_SHADOW_RADII: readonly [number, number] = [13, 5];

const DUCK_SIZE_PROFILE: SpeciesSizeProfile = {
  cohorts: [
    { stage: 'young', weight: 0.24, median: 0.8, sigma: 0.04 },
    { stage: 'adult', weight: 0.56, median: 1.0, sigma: 0.055 },
    { stage: 'large', weight: 0.2, median: 1.18, sigma: 0.045 },
  ],
  minScale: 0.74,
  maxScale: 1.25,
  girthAllometry: 0.05,
  aspectSigma: 0.022,
};

/**
 * Manages roaming amphibious critters in the Willow & Fern Marsh and River/Lily Pond:
 * - Mallard Ducks waddling along muddy banks and paddling across the river and pond,
 *   leaving subtle water ripples.
 */
export class MarshAnimalSystem {
  private readonly rng = new Rng(8821);
  private readonly sizeRng = new Rng(18821);
  private readonly world: World;
  private readonly frames: MarshAnimalFrames;
  private readonly bankAnchors: Vec2[] = [];
  private readonly waterAnchors: Vec2[] = [];
  private readonly lilies: Array<{ x: number; y: number; r: number }> = [];
  private readonly critters: DuckCritter[] = [];
  private readonly callbacks: MarshAnimalCallbacks;
  private readonly cohortSampler: () => CohortSpec;
  private elapsed = 0;

  constructor(
    world: World,
    frames: MarshAnimalFrames,
    propsContainer: Container,
    callbacks: MarshAnimalCallbacks = {}
  ) {
    this.world = world;
    this.frames = frames;
    this.callbacks = callbacks;
    this.cohortSampler = createCohortSampler(DUCK_SIZE_PROFILE.cohorts, this.sizeRng, 15);

    // Collect lily pads so ducks swim around them rather than through them
    for (const p of world.props) {
      if (p.type === 'lily') {
        this.lilies.push({ x: p.x, y: p.y, r: 24 * p.scale + 16 });
      }
    }

    // Collect bank anchors near marsh reeds, bushes, and shoreline
    for (const p of world.props) {
      if (p.type !== 'reed' && p.type !== 'bush' && p.type !== 'plant') continue;
      if (biomeWeightsAt(p.x, p.y).marsh < 0.32) continue;
      if (isWalkable(world, p.x, p.y) && this.isNearWater(p.x, p.y, 130)) {
        this.bankAnchors.push({ x: p.x, y: p.y });
      }
    }

    // Collect water anchors along the river in/near the marsh (clear of lily pads)
    for (let i = 4; i < world.river.center.length - 4; i += 4) {
      const rp = world.river.center[i];
      const w = biomeWeightsAt(rp.x, rp.y);
      if (w.marsh < 0.25) continue;
      if (world.mask.at(rp.x, rp.y) && this.isClearOfLilies(rp.x, rp.y)) {
        this.waterAnchors.push({ x: rp.x, y: rp.y });
      }
    }

    // Add clear water spots near lily pads (offset just outside the pad for foraging)
    for (const lily of this.lilies) {
      const ang = this.rng.range(0, Math.PI * 2);
      const wx = lily.x + Math.cos(ang) * (lily.r + 12);
      const wy = lily.y + Math.sin(ang) * (lily.r + 12);
      if (world.mask.at(wx, wy) && this.isClearOfLilies(wx, wy)) {
        this.waterAnchors.push({ x: wx, y: wy });
      }
    }

    const candidates: Array<{ pt: Vec2; inWater: boolean }> = [
      ...this.waterAnchors.map((pt) => ({ pt, inWater: true })),
      ...this.bankAnchors.map((pt) => ({ pt, inWater: false })),
    ];

    // Space ducks naturally along the marsh & river without clumping
    const minSpacingSq = 340 * 340;
    const chosen: Array<{ pt: Vec2; inWater: boolean }> = [];
    for (let i = 0; i < candidates.length; i++) {
      const idx = Math.floor(this.rng.range(0, candidates.length));
      const cand = candidates[idx];
      if (
        cand.pt.x < 70 ||
        cand.pt.x > world.W - 70 ||
        cand.pt.y < 70 ||
        cand.pt.y > world.H - 70
      ) {
        continue;
      }
      let tooClose = false;
      for (const c of chosen) {
        const dx = c.pt.x - cand.pt.x;
        const dy = c.pt.y - cand.pt.y;
        if (dx * dx + dy * dy < minSpacingSq) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) {
        chosen.push(cand);
        this.spawnDuckAt(cand.pt, cand.inWater, propsContainer);
      }
    }
    this.spawnCompanions(propsContainer);
  }

  private spawnCompanions(propsContainer: Container): void {
    const primary = [...this.critters];
    let remaining = 6;
    for (let i = 0; i < primary.length && remaining > 0; i++) {
      const parent = primary[i];
      if (i > 0 && (parent.lifeStage === 'young' || !this.rng.chance(0.45))) continue;
      const inWater = parent.inWater;
      const isValidMedium = (x: number, y: number): boolean =>
        inWater
          ? this.world.mask.at(x, y) && this.isClearOfLilies(x, y)
          : !this.world.mask.at(x, y) && isWalkable(this.world, x, y);

      const pairCount = i === 0 || (parent.lifeStage === 'large' && remaining >= 2) ? 2 : 1;
      for (let k = 0; k < pairCount && remaining > 0; k++) {
        const compPt = findCompanionSite(this.world, this.rng, parent, isValidMedium, 28, 52);
        if (!compPt) continue;
        const youngCohort: CohortSpec = { stage: 'young', weight: 1, median: 0.78, sigma: 0.04 };
        const companion = this.spawnDuckAt(compPt, inWater, propsContainer, youngCohort);
        companion.mentor = parent;
        companion.homeX = parent.homeX;
        companion.homeY = parent.homeY;
        remaining--;
      }
    }
  }

  private isClearOfLilies(x: number, y: number): boolean {
    for (const lily of this.lilies) {
      const dx = x - lily.x;
      const dy = y - lily.y;
      if (dx * dx + dy * dy < lily.r * lily.r) {
        return false;
      }
    }
    return true;
  }

  private pathCrossesLily(x1: number, y1: number, x2: number, y2: number): boolean {
    const vx = x2 - x1;
    const vy = y2 - y1;
    const lenSq = vx * vx + vy * vy;
    if (lenSq < 1e-4) return !this.isClearOfLilies(x2, y2);

    for (const lily of this.lilies) {
      const t = clamp(((lily.x - x1) * vx + (lily.y - y1) * vy) / lenSq, 0, 1);
      const px = x1 + vx * t;
      const py = y1 + vy * t;
      const dx = px - lily.x;
      const dy = py - lily.y;
      if (dx * dx + dy * dy < lily.r * lily.r) {
        return true;
      }
    }
    return false;
  }

  private isNearWater(x: number, y: number, probeR: number): boolean {
    for (let k = 0; k < 8; k++) {
      const ang = (k / 8) * Math.PI * 2;
      if (
        this.world.mask.at(
          x + Math.cos(ang) * probeR,
          y + Math.sin(ang) * probeR
        )
      ) {
        return true;
      }
    }
    return false;
  }

  private spawnDuckAt(
    pt: Vec2,
    inWater: boolean,
    propsContainer: Container,
    cohortOverride?: CohortSpec
  ): DuckCritter {
    const startTex = inWater ? this.frames.duck.swim : this.frames.duck.idle;
    const facingLeft = this.rng.chance(0.5);
    const habitatWeight = biomeWeightsAt(pt.x, pt.y).marsh;
    const variation = sampleAnimalVariation(
      this.sizeRng,
      DUCK_SIZE_PROFILE,
      cohortOverride ?? this.cohortSampler(),
      habitatWeight
    );
    const base = createBaseCritter(
      'duck',
      startTex,
      DUCK_TARGET_HEIGHT,
      DUCK_SHADOW_RADII,
      pt,
      facingLeft,
      propsContainer,
      variation,
      0.9,
      this.rng.range(0.8, 2.5)
    );
    base.shadow.visible = !inWater;

    const duck: DuckCritter = {
      ...base,
      species: 'duck',
      cx: pt.x,
      cy: pt.y,
      state: inWater ? 'swim' : 'idle',
      inWater,
      stridePhase: this.rng.range(0, Math.PI * 2),
      rippleTimer: this.rng.range(0.4, 1.4),
      lookTimer: this.rng.range(1.5, 4.0),
      floatBobY: 0,
      floatTilt: 0,
      preenTimer: this.rng.range(3.2, 6.8),
      preenActive: 0,
      dabbleTimer: this.rng.range(4.2, 8.6),
      dabbleActive: 0,
      wakeTimer: 0,
      escortTimer: 0,
    };
    this.critters.push(duck);
    return duck;
  }

  private pickTarget(
    d: DuckCritter,
    preferWater: boolean,
    minDist: number,
    maxDist: number,
    bias?: Vec2 | TargetBias
  ): { pt: Vec2; inWater: boolean } | null {
    const targetBias: TargetBias | undefined =
      bias && ('x' in bias ? { awayFrom: bias } : bias);
    let best: { pt: Vec2; inWater: boolean } | null = null;
    let bestScore = -Infinity;
    const pool = preferWater ? this.waterAnchors : this.bankAnchors;
    const spanScale = Math.pow(d.sizeScale, 0.35);
    const scaledMin = minDist * spanScale;
    const scaledMax = maxDist * spanScale;

    for (let i = 0; i < 16; i++) {
      let cx: number;
      let cy: number;
      if (d.mentor && !targetBias?.awayFrom && !targetBias?.toward && i < 6) {
        const ang = this.rng.range(0, Math.PI * 2);
        const r = this.rng.range(28, 56);
        cx = d.mentor.x + Math.cos(ang) * r;
        cy = d.mentor.y + Math.sin(ang) * r;
      } else if (targetBias?.toward && i < 6) {
        const ang = this.rng.range(0, Math.PI * 2);
        const ideal = targetBias.idealApproachDist ?? 78;
        const r = this.rng.range(ideal * 0.8, ideal * 1.25);
        cx = targetBias.toward.x + Math.cos(ang) * r;
        cy = targetBias.toward.y + Math.sin(ang) * r;
      } else if (pool.length > 0 && i < 6) {
        const anchor = pool[Math.floor(this.rng.range(0, pool.length))];
        const ang = this.rng.range(0, Math.PI * 2);
        const r = this.rng.range(12, 55);
        cx = anchor.x + Math.cos(ang) * r;
        cy = anchor.y + Math.sin(ang) * r;
      } else {
        const ang = this.rng.range(0, Math.PI * 2);
        const r = this.rng.range(scaledMin, scaledMax);
        cx = d.x + Math.cos(ang) * r;
        cy = d.y + Math.sin(ang) * r;
      }

      cx = clamp(cx, 60, this.world.W - 60);
      cy = clamp(cy, 60, this.world.H - 60);
      const dist = Math.hypot(cx - d.x, cy - d.y);
      if (dist < scaledMin * 0.55 || dist > scaledMax * 1.4) continue;

      const isWater = this.world.mask.at(cx, cy);
      if (preferWater && !isWater) continue;
      if (!preferWater && (isWater || !isWalkable(this.world, cx, cy))) continue;
      if (this.pathCrossesLily(d.x, d.y, cx, cy)) continue;

      const score = scoreSocialCandidate(d, cx, cy, this.critters, targetBias);
      if (score > bestScore) {
        bestScore = score;
        best = { pt: { x: cx, y: cy }, inWater: isWater };
      }
    }

    return best;
  }

  private startMove(
    d: DuckCritter,
    target: Vec2,
    targetInWater: boolean,
    brisk: boolean,
    panic = false
  ): void {
    d.sx = d.x;
    d.sy = d.y;
    d.tx = target.x;
    d.ty = target.y;
    const dx = target.x - d.x;
    const dy = target.y - d.y;
    if (Math.abs(dx) > 2) d.facingLeft = dx < 0;
    const dist = Math.hypot(dx, dy);

    // Gentle quadratic Bezier arc for water swimming, verified clear of lily pads
    const midX = (d.sx + d.tx) * 0.5;
    const midY = (d.sy + d.ty) * 0.5;
    d.cx = midX;
    d.cy = midY;
    if (targetInWater && dist > 20) {
      const nx = -dy / dist;
      const ny = dx / dist;
      const arcMag = clamp(dist * 0.28, 8, 46) * (this.rng.chance(0.5) ? 1 : -1);
      const candX = midX + nx * arcMag;
      const candY = midY + ny * arcMag;
      if (
        this.world.mask.at(candX, candY) &&
        !this.pathCrossesLily(d.sx, d.sy, candX, candY) &&
        !this.pathCrossesLily(candX, candY, d.tx, d.ty)
      ) {
        d.cx = candX;
        d.cy = candY;
      }
    }

    const speed =
      (targetInWater
        ? panic
          ? 210
          : brisk
            ? 125
            : 46
        : panic
          ? 185
          : brisk
            ? 125
            : 58) * d.speedScale;
    d.moveDuration = clamp(dist / speed, panic ? 0.26 : 0.42, 2.9);
    d.u = 0;

    if (targetInWater) {
      d.state = 'swim';
      d.sprite.texture = this.frames.duck.swim;
      d.wakeTimer = 0.08;
      if (!d.inWater || panic) {
        const rippleScale = Math.pow(d.sizeScale, 0.85);
        this.callbacks.onWaterRipple?.(target.x, target.y, (panic ? 14 : 12) * rippleScale, 0.7);
        this.callbacks.onWaterSplash?.(d.x, d.y, panic ? 6 : 4, panic ? 0.85 : 0.55);
      }
    } else {
      d.state = 'waddle';
      d.sprite.texture = this.frames.duck['waddle-1'];
    }
    if (!panic && d.fleeCooldown <= 0) {
      notifyMentorMoved(d, this.critters, this.rng, 0.06, 0.16);
    }
  }

  onPlayerWave(x: number, y: number, daylightFactor: number, inBoat = false): void {
    if (daylightFactor < 0.15) return;
    const escortCands: Array<{ d: DuckCritter; dist: number }> = [];
    for (const d of this.critters) {
      const dist = Math.hypot(d.x - x, d.y - y);
      if (dist > 290) continue;
      if (dist <= 240) {
        d.facingLeft = x < d.x;
        if (d.inWater) {
          this.callbacks.onWaterRipple?.(d.x, d.y, 10 * Math.pow(d.sizeScale, 0.85), 0.55);
        }
      }
      if (inBoat && d.inWater) {
        escortCands.push({ d, dist });
      }
    }

    if (inBoat && escortCands.length > 0) {
      escortCands.sort((a, b) => a.dist - b.dist);
      for (const { d } of escortCands.slice(0, 2)) {
        d.escortTimer = 11.0;
        d.fleeCooldown = 0;
        const target = this.pickTarget(d, true, 32, 120, { toward: { x, y }, idealApproachDist: 86 });
        if (target) {
          this.startMove(d, target.pt, true, false);
        }
      }
    }
  }

  private fleeDuck(
    d: DuckCritter,
    awayFrom: Vec2,
    panic: boolean,
    emitCascade: boolean
  ): boolean {
    const minW = panic ? 90 : 75;
    const maxW = panic ? 195 : 175;
    const minL = panic ? 80 : 65;
    const maxL = panic ? 160 : 135;
    const waterTarget = this.pickTarget(d, true, minW, maxW, awayFrom);
    const target = waterTarget ?? this.pickTarget(d, false, minL, maxL, awayFrom);
    if (!target) return false;

    d.fleeCooldown = panic ? 0.45 : 1.6;
    d.followDelay = -1;
    this.startMove(d, target.pt, target.inWater, true, panic);
    if (!d.inWater) {
      this.callbacks.onRustleFoliage?.(d.x, d.y, (panic ? 0.4 : 0.35) * Math.pow(d.sizeScale, 0.9));
      this.callbacks.onFoliageRustleSound?.(d.x, d.y);
    }

    if (emitCascade) {
      triggerStartleCascade(d, this.critters, 145, this.rng, (nearby, delay, isCompanion) => {
        if (nearby.followDelay >= 0) return;
        if (isCompanion || this.rng.chance(0.55)) {
          nearby.followDelay = delay;
        } else {
          nearby.facingLeft = d.x < nearby.x;
        }
      });
      this.callbacks.onStartle?.(d.x, d.y, 130);
    }
    return true;
  }

  onDisturbance(wx: number, wy: number, radius: number): void {
    const rSq = radius * radius;
    const panicSq = (radius * 0.48) * (radius * 0.48);
    for (const d of this.critters) {
      if (d.alpha < 0.15 || d.fleeCooldown > 0) continue;
      const dx = d.x - wx;
      const dy = d.y - wy;
      const dSq = dx * dx + dy * dy;
      if (dSq > rSq) continue;
      if (dSq < panicSq && this.rng.chance(0.65)) {
        this.fleeDuck(d, { x: wx, y: wy }, false, false);
      } else {
        d.facingLeft = wx < d.x;
      }
    }
  }

  onTapWorld(wx: number, wy: number, _daylightFactor: number): boolean {
    for (const d of this.critters) {
      if (d.alpha < 0.15) continue;
      const hitRadius = 28 * clamp(d.sizeScale, 0.85, 1.25);
      if (Math.hypot(d.x - wx, d.y - 12 * d.sizeScale - wy) < hitRadius) {
        this.fleeDuck(d, { x: wx, y: wy }, false, true);
        return true;
      }
    }
    return false;
  }

  update(dt: number, bounds: Bounds, focus: WildlifeFocus, t?: number): void {
    this.elapsed += dt;
    const time = t ?? this.elapsed;
    const daylight = focus.daylightFactor ?? 1;
    const pad = 160;
    const minX = bounds.left - pad;
    const maxX = bounds.right + pad;
    const minY = bounds.top - pad;
    const maxY = bounds.bottom + pad;

    for (const d of this.critters) {
      // Keep ducks opaque even at dusk/night rather than fading into river ghosts
      tickCritterCommon(d, dt, 1);
      d.preenActive = Math.max(0, d.preenActive - dt);
      d.dabbleActive = Math.max(0, d.dabbleActive - dt);
      d.escortTimer = Math.max(0, d.escortTimer - dt);

      const inView =
        d.alpha > 0.02 &&
        d.x >= minX &&
        d.x <= maxX &&
        d.y >= minY &&
        d.y <= maxY;

      if (!inView) {
        d.sprite.visible = false;
        d.shadow.visible = false;
        continue;
      }

      d.sprite.visible = true;
      stepWindReaction(d, dt, time, this.rng);
      this.updateDuck(d, dt, focus, daylight);
      d.shadow.visible = !d.inWater;

      const bobScale = d.inWater ? Math.sin(d.stridePhase * 0.7) * 0.025 : 0;
      const preenSquash = d.preenActive > 0 ? Math.sin((d.preenActive / 0.36) * Math.PI) * 0.07 : 0;
      const dabbleDip = d.dabbleActive > 0 ? Math.sin((d.dabbleActive / 0.46) * Math.PI) * 0.14 : 0;
      const dirSign = d.facingLeft ? -1 : 1;
      syncCritterTransform(
        d,
        1 - bobScale * 0.5 + preenSquash * 0.6 + dabbleDip * 0.3,
        1 + bobScale - preenSquash - dabbleDip * 0.7,
        d.floatTilt + dirSign * (preenSquash * 0.9 - dabbleDip * 1.9)
      );
      d.sprite.y += d.floatBobY + preenSquash * 18 + dabbleDip * 12;
    }
  }

  private riverDriftAt(x: number, y: number): Vec2 {
    const pts = this.world.river.center;
    if (pts.length < 2) return { x: 0, y: 0 };
    const rc = nearestRiverCoords(this.world.river, x, y);
    const i0 = clamp(Math.floor(rc.i), 0, pts.length - 2);
    const p0 = pts[i0];
    const p1 = pts[i0 + 1];
    if (!p0 || !p1) return { x: 0, y: 0 };
    const tx = p1.x - p0.x;
    const ty = p1.y - p0.y;
    const len = Math.hypot(tx, ty);
    if (len < 1e-4) return { x: 0, y: 0 };
    return { x: tx / len, y: ty / len };
  }

  private updateDuck(d: DuckCritter, dt: number, focus: WildlifeFocus, daylightFactor: number): void {
    const dxFocus = d.x - focus.x;
    const dyFocus = d.y - focus.y;
    const playerDist = Math.hypot(dxFocus, dyFocus);
    const calmSitting = focus.sitting && focus.chillFactor > 0.72;
    const escorting = d.escortTimer > 0 && Boolean(focus.inBoat);
    const nightRest = daylightFactor < 0.3;
    const fleeRadius =
      (escorting ? 52 : calmSitting ? 36 : focus.sitting ? 55 : 105) *
      clamp(1 + (1 - d.sizeScale) * 0.22, 0.92, 1.12);
    const panicRadius =
      (escorting ? 34 : calmSitting ? 28 : 72) * clamp(1 + (1 - d.sizeScale) * 0.16, 0.94, 1.08);
    const minSeparation = 44 + 10 * d.sizeScale;
    const rippleScale = Math.pow(d.sizeScale, 0.85);
    const rustleScale = Math.pow(d.sizeScale, 0.9);
    const bobAmpScale = Math.pow(d.sizeScale, 0.65);
    const tiltStability = 1 / Math.pow(d.sizeScale, 0.35);

    // Hard separation so a fast-moving boat or player never overlaps the duck
    if (playerDist < minSeparation) {
      const inv = playerDist > 1e-3 ? 1 / playerDist : 1;
      const rx = playerDist > 1e-3 ? dxFocus * inv : 1;
      const ry = playerDist > 1e-3 ? dyFocus * inv : 0;
      const push = minSeparation - playerDist + 4;
      const candX = clamp(d.x + rx * push, 50, this.world.W - 50);
      const candY = clamp(d.y + ry * push, 50, this.world.H - 50);
      if (
        (this.world.mask.at(candX, candY) || isWalkable(this.world, candX, candY)) &&
        this.isClearOfLilies(candX, candY)
      ) {
        d.x = candX;
        d.y = candY;
        d.inWater = this.world.mask.at(d.x, d.y);
      }
    }

    if (playerDist < panicRadius && d.fleeCooldown <= 0.35) {
      if (this.fleeDuck(d, focus, true, true)) return;
    } else if (playerDist < fleeRadius && d.fleeCooldown <= 0) {
      if (this.fleeDuck(d, focus, false, true)) return;
    }

    if (d.state === 'waddle' || (d.state === 'swim' && d.u < 1)) {
      d.u += dt / d.moveDuration;
      d.stridePhase += dt * (d.state === 'swim' ? 5.2 : 8.5) * d.cadenceScale;

      if (d.rustleCooldown <= 0) {
        d.rustleCooldown = 0.28;
        if (d.inWater) {
          this.callbacks.onBrushLily?.(d.x, d.y, 0.34 * d.sizeScale);
        } else {
          this.callbacks.onRustleFoliage?.(d.x, d.y, 0.22 * rustleScale, true);
          if (d.sizeScale >= 0.85) {
            this.callbacks.onStepPrint?.(d.x, d.y, Math.atan2(d.ty - d.sy, d.tx - d.sx), d.sizeScale);
          }
        }
      }

      if (d.u >= 1) {
        d.u = 1;
        d.x = d.tx;
        d.y = d.ty;
        d.inWater = this.world.mask.at(d.x, d.y);
        if (d.inWater) {
          d.state = 'swim';
          d.sprite.texture = this.frames.duck.swim;
          d.stateTimer = this.rng.range(1.6, 3.8);
          d.lookTimer = this.rng.range(1.2, 3.0);
          this.callbacks.onWaterRipple?.(d.x, d.y, 11 * rippleScale, 0.55);
          this.callbacks.onBrushLily?.(d.x, d.y, 0.42 * d.sizeScale);
        } else {
          d.state = 'idle';
          d.sprite.texture = this.frames.duck.idle;
          d.stateTimer = this.rng.range(1.4, 3.4);
          d.floatBobY = 0;
          d.floatTilt = 0;
          this.callbacks.onRustleFoliage?.(d.x, d.y, 0.26 * rustleScale, true);
        }
        if (calmSitting && playerDist < 125) {
          d.facingLeft = focus.x < d.x;
        }
      } else {
        // Smoothstep ease-in-out + subtle paddle-stroke surge when swimming
        const smooth = d.u * d.u * (3 - 2 * d.u);
        const surge =
          d.state === 'swim'
            ? Math.sin(d.stridePhase) * 0.012 * Math.sin(d.u * Math.PI)
            : 0;
        const s = clamp(smooth + surge, 0, 1);
        const inv = 1 - s;

        const nextX = inv * inv * d.sx + 2 * inv * s * d.cx + s * s * d.tx;
        const nextY = inv * inv * d.sy + 2 * inv * s * d.cy + s * s * d.ty;
        const dx = nextX - d.x;
        const dy = nextY - d.y;
        if (Math.abs(dx) > 0.12) {
          d.facingLeft = dx < 0;
        }
        d.x = nextX;
        d.y = nextY;

        const nowWater = this.world.mask.at(d.x, d.y);
        if (nowWater !== d.inWater) {
          d.inWater = nowWater;
          if (nowWater) {
            this.callbacks.onWaterRipple?.(d.x, d.y, 13 * rippleScale, 0.65);
            this.callbacks.onWaterSplash?.(d.x, d.y, 5, 0.65);
          }
        }
        if (d.inWater) {
          d.sprite.texture = this.frames.duck.swim;
          d.floatBobY = Math.sin(d.stridePhase * 0.85) * 1.4 * bobAmpScale;
          d.floatTilt = Math.sin(d.stridePhase * 0.85 + 0.6) * 0.045 * tiltStability;
          d.wakeTimer -= dt;
          if (d.wakeTimer <= 0) {
            d.wakeTimer = 0.15;
            const stepLen = Math.hypot(dx, dy);
            if (stepLen > 0.1) {
              this.callbacks.onSwimWake?.(d.x, d.y, dx / stepLen, dy / stepLen, d.sizeScale);
            }
          }
          d.rippleTimer -= dt;
          if (d.rippleTimer <= 0) {
            d.rippleTimer = this.rng.range(0.7, 1.3);
            this.callbacks.onWaterRipple?.(d.x, d.y, 9 * rippleScale, 0.5);
          }
        } else {
          d.floatBobY = 0;
          d.floatTilt = 0;
          d.sprite.texture =
            Math.floor(d.stridePhase) % 2 === 0
              ? this.frames.duck['waddle-1']
              : this.frames.duck['waddle-2'];
        }
      }
      return;
    }

    // Idle on bank or drifting/floating in water
    if (d.inWater) {
      d.stridePhase += dt * (nightRest ? 1.6 : 3.0) * d.cadenceScale;
      d.floatBobY = Math.sin(d.stridePhase * 0.8) * (nightRest ? 0.85 : 1.2) * bobAmpScale;
      d.floatTilt = Math.sin(d.stridePhase * 0.65 + 0.5) * (nightRest ? 0.018 : 0.032) * tiltStability;

      // Gentle downstream river current drift
      const drift = this.riverDriftAt(d.x, d.y);
      const driftSpeed = nightRest ? 3.2 : 7.5;
      const nx = d.x + drift.x * driftSpeed * dt;
      const ny = d.y + drift.y * driftSpeed * dt;
      if (this.world.mask.at(nx, ny) && this.isClearOfLilies(nx, ny)) {
        d.x = nx;
        d.y = ny;
      }

      if (!nightRest) {
        d.lookTimer -= dt;
        if (d.lookTimer <= 0) {
          d.lookTimer = this.rng.range(1.6, 3.8);
          d.facingLeft = !d.facingLeft;
        }

        d.preenTimer -= dt;
        if (d.preenTimer <= 0) {
          d.preenTimer = this.rng.range(3.6, 7.6);
          d.preenActive = 0.36;
          this.callbacks.onWaterRipple?.(d.x, d.y, 7.2 * rippleScale, 0.45);
        }

        d.dabbleTimer -= dt;
        if (d.dabbleTimer <= 0) {
          d.dabbleTimer = this.rng.range(4.8, 9.5);
          d.dabbleActive = 0.46;
          this.callbacks.onWaterRipple?.(d.x, d.y, 8.5 * rippleScale, 0.5);
          this.callbacks.onWaterSplash?.(d.x, d.y, 3, 0.4);
        }
      }

      d.rippleTimer -= dt;
      if (d.rippleTimer <= 0) {
        d.rippleTimer = nightRest ? this.rng.range(2.8, 4.6) : this.rng.range(1.8, 3.2);
        this.callbacks.onWaterRipple?.(d.x, d.y, 8 * rippleScale, 0.4);
      }
    } else {
      d.floatBobY = 0;
      d.floatTilt = 0;
      if (!nightRest) {
        stepIdleLook(d, dt, this.rng, 1.8, 4.0);
      }
    }

    if (d.followDelay >= 0) {
      d.followDelay -= dt;
      if (d.followDelay <= 0) {
        d.followDelay = -1;
        if (d.mentor && d.mentor.fleeCooldown > 0.4) {
          if (this.fleeDuck(d, { x: d.mentor.sx, y: d.mentor.sy }, false, false)) return;
        }
        const mentorWater = d.mentor ? (d.mentor as DuckCritter).inWater : d.inWater;
        const spot = d.mentor
          ? pickTrailingSpot(
              d.mentor,
              this.rng,
              this.world,
              (x, y) =>
                mentorWater
                  ? this.world.mask.at(x, y) && this.isClearOfLilies(x, y)
                  : !this.world.mask.at(x, y) && isWalkable(this.world, x, y)
            )
          : null;
        if (spot && !this.pathCrossesLily(d.x, d.y, spot.x, spot.y)) {
          this.startMove(d, spot, mentorWater, false);
          return;
        }
      }
    } else if (
      d.mentor &&
      d.fleeCooldown <= 0 &&
      Math.hypot(d.x - d.mentor.x, d.y - d.mentor.y) > 52 * d.mentor.sizeScale
    ) {
      d.followDelay = this.rng.range(0.08, 0.22);
    }

    if (
      !nightRest &&
      escorting &&
      playerDist > 105 &&
      playerDist < 360 &&
      d.fleeCooldown <= 0
    ) {
      const target = this.pickTarget(d, true, 36, 125, { toward: focus, idealApproachDist: 86 });
      if (target) {
        this.startMove(d, target.pt, true, playerDist > 180);
        return;
      }
    }

    if (
      !nightRest &&
      calmSitting &&
      playerDist > 82 &&
      playerDist < 260 &&
      d.curiousCooldown <= 0 &&
      d.fleeCooldown <= 0
    ) {
      d.curiousCooldown = this.rng.range(2.6, 5.2);
      if (this.rng.chance(0.5)) {
        const wantWater = d.inWater;
        const target =
          this.pickTarget(d, wantWater, 36, 95, { toward: focus, idealApproachDist: 78 }) ??
          this.pickTarget(d, !wantWater, 36, 95, { toward: focus, idealApproachDist: 78 });
        if (target) {
          this.startMove(d, target.pt, target.inWater, false);
          return;
        }
      }
    }

    d.stateTimer -= dt;
    if (d.stateTimer <= 0) {
      if (nightRest) {
        // At night, settle calmly near bank reeds rather than wandering across open river
        const bankSpot = findNearestAnchor(d.x, d.y, this.bankAnchors, 260);
        if (bankSpot && Math.hypot(bankSpot.x - d.x, bankSpot.y - d.y) > 70 && !this.pathCrossesLily(d.x, d.y, bankSpot.x, bankSpot.y)) {
          this.startMove(d, bankSpot, false, false);
        } else {
          d.stateTimer = this.rng.range(4.0, 7.5);
        }
        return;
      }

      if (this.rng.chance(0.28)) {
        const peer = tryPeerInteraction(d, this.critters, this.rng, 90);
        if (peer) {
          d.preenActive = 0.36;
          if (peer.species === 'duck') peer.preenActive = 0.36;
          d.stateTimer = this.rng.range(1.6, 2.8);
          return;
        }
      }

      const mentorWater = d.mentor ? (d.mentor as DuckCritter).inWater : d.inWater;
      const wantWater = d.mentor
        ? mentorWater
        : d.inWater
          ? this.rng.chance(0.72)
          : this.rng.chance(0.55);
      const target =
        this.pickTarget(d, wantWater, 50, 145) ??
        this.pickTarget(d, !wantWater, 45, 125);
      if (target) {
        this.startMove(d, target.pt, target.inWater, false);
      } else {
        d.stateTimer = this.rng.range(1.4, 2.8);
      }
    }
  }

  getSnapshot(): MarshAnimalSnapshot {
    let visible = 0;
    for (const d of this.critters) {
      if (d.sprite.visible) visible++;
    }
    return {
      total: this.critters.length,
      visible,
      ducks: this.critters.length,
      sizes: {
        duck: collectRoundedSizes(this.critters),
      },
    };
  }
}
