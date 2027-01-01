import { Container, Texture } from 'pixi.js';
import { Rng, clamp } from './rng.ts';
import { biomeWeightsAt, isWalkable, nearestRiverCoords } from './world.ts';
import {
  type CritterIntention,
  injectBrainDisturbance,
  injectBrainWave,
  isLandWithinMargin,
  pickSteeredDestination,
  queryLocalAnchors,
  recordThreatMemory,
  selectUtilityIntention,
  stepSteeringLocomotion,
} from './animalAI.ts';
import {
  BaseCritter,
  CohortSpec,
  SpeciesSizeProfile,
  collectRoundedSizes,
  createBaseCritter,
  createCohortSampler,
  findCompanionSite,
  findNearestAnchor,
  isNearThreatMemory,
  loadSpeciesFrames,
  notifyMentorMoved,
  pickTrailingSpot,
  propagateBrainStartle,
  sampleAnimalVariation,
  stepIdleLook,
  summarizeCritterBrains,
  syncCritterTransform,
  syncFacingFromVelocity,
  tickCritterCommon,
  tryPeerInteraction,
  updateCritterBrainAndWind,
} from './animalUtils.ts';
import type { Bounds, Vec2, World } from './types.ts';
import type { WildlifeFocus } from './wildlife.ts';

const DUCK_FRAMES = ['idle', 'waddle-1', 'waddle-2', 'swim'] as const;
const TURTLE_FRAMES = ['idle', 'bask', 'crawl-1', 'swim'] as const;

export type DuckFrameName = (typeof DUCK_FRAMES)[number];
export type TurtleFrameName = (typeof TURTLE_FRAMES)[number];

export interface MarshAnimalFrames {
  duck: Record<DuckFrameName, Texture>;
  turtle: Record<TurtleFrameName, Texture>;
}

let cachedFramesPromise: Promise<MarshAnimalFrames> | null = null;

/** Load all sprite frames for Marsh & River roaming animals. */
export function loadMarshAnimalFrames(): Promise<MarshAnimalFrames> {
  if (cachedFramesPromise) return cachedFramesPromise;
  cachedFramesPromise = Promise.all([
    loadSpeciesFrames('duck', DUCK_FRAMES),
    loadSpeciesFrames('turtle', TURTLE_FRAMES),
  ]).then(([duck, turtle]) => ({ duck, turtle }));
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
  briskMove: boolean;
  panicMove: boolean;
}

interface TurtleCritter extends BaseCritter {
  species: 'turtle';
  state: 'idle' | 'bask' | 'crawl' | 'swim';
  inWater: boolean;
  stridePhase: number;
  rippleTimer: number;
  floatBobY: number;
  floatTilt: number;
  briskMove: boolean;
}

type MarshCritter = DuckCritter | TurtleCritter;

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
  turtles: number;
  sizes: {
    duck: number[];
    turtle: number[];
  };
}

const DUCK_TARGET_HEIGHT = 34;
const DUCK_SHADOW_RADII: readonly [number, number] = [13, 5];
const TURTLE_TARGET_HEIGHT = 20;
const TURTLE_SHADOW_RADII: readonly [number, number] = [11, 4];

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

const TURTLE_SIZE_PROFILE: SpeciesSizeProfile = {
  cohorts: [
    { stage: 'young', weight: 0.24, median: 0.76, sigma: 0.04 },
    { stage: 'adult', weight: 0.56, median: 1.0, sigma: 0.055 },
    { stage: 'large', weight: 0.2, median: 1.2, sigma: 0.045 },
  ],
  minScale: 0.72,
  maxScale: 1.26,
  girthAllometry: 0.05,
  aspectSigma: 0.02,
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
  private readonly turtleBaskAnchors: Vec2[] = [];
  private readonly waterAnchors: Vec2[] = [];
  private readonly lilies: Array<{ x: number; y: number; r: number }> = [];
  private readonly critters: MarshCritter[] = [];
  private readonly ducks: DuckCritter[] = [];
  private readonly turtles: TurtleCritter[] = [];
  private readonly callbacks: MarshAnimalCallbacks;
  private readonly cohortSampler: () => CohortSpec;
  private readonly turtleCohortSampler: () => CohortSpec;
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
    this.turtleCohortSampler = createCohortSampler(TURTLE_SIZE_PROFILE.cohorts, this.sizeRng, 10);

    // Collect lily pads so ducks swim around them rather than through them
    for (const p of world.props) {
      if (p.type === 'lily') {
        this.lilies.push({ x: p.x, y: p.y, r: 24 * p.scale + 16 });
      }
    }

    // Collect bank anchors near marsh reeds, bushes, and shoreline, plus flat stones/logs for basking turtles
    for (const p of world.props) {
      if (biomeWeightsAt(p.x, p.y).marsh < 0.28) continue;
      if ((p.type === 'stone' || p.type === 'stump') && this.isNearWater(p.x, p.y, 160)) {
        const ox = p.x + (this.rng.chance(0.5) ? 14 : -14);
        const oy = p.y + 12;
        if (isWalkable(world, ox, oy) && !world.mask.at(ox, oy)) {
          this.turtleBaskAnchors.push({ x: ox, y: oy });
        }
      }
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

    const turtleCandidates: Array<{ pt: Vec2; inWater: boolean }> = [
      ...this.turtleBaskAnchors.map((pt) => ({ pt, inWater: false })),
      ...this.bankAnchors.map((pt) => ({ pt, inWater: false })),
      ...this.waterAnchors.map((pt) => ({ pt, inWater: true })),
    ];
    const turtleMinSpacingSq = 380 * 380;
    const turtleChosen: Vec2[] = [];
    for (let i = 0; i < turtleCandidates.length; i++) {
      const idx = Math.floor(this.rng.range(0, turtleCandidates.length));
      const cand = turtleCandidates[idx];
      if (
        cand.pt.x < 70 ||
        cand.pt.x > world.W - 70 ||
        cand.pt.y < 70 ||
        cand.pt.y > world.H - 70
      ) {
        continue;
      }
      let tooClose = false;
      for (const c of turtleChosen) {
        const dx = c.x - cand.pt.x;
        const dy = c.y - cand.pt.y;
        if (dx * dx + dy * dy < turtleMinSpacingSq) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) {
        turtleChosen.push(cand.pt);
        this.spawnTurtleAt(cand.pt, cand.inWater, propsContainer);
      }
    }

    this.spawnCompanions(propsContainer);
  }

  private spawnCompanions(propsContainer: Container): void {
    const primary = [...this.ducks];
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

    const primaryTurtles = [...this.turtles];
    let turtleRemaining = 3;
    for (const parent of primaryTurtles) {
      if (turtleRemaining <= 0) break;
      if (parent.lifeStage === 'young' || !this.rng.chance(0.4)) continue;
      const inWater = parent.inWater;
      const isValidMedium = (x: number, y: number): boolean =>
        inWater
          ? this.world.mask.at(x, y) && this.isClearOfLilies(x, y)
          : !this.world.mask.at(x, y) && isWalkable(this.world, x, y);
      const compPt = findCompanionSite(this.world, this.rng, parent, isValidMedium, 24, 46);
      if (!compPt) continue;
      const youngCohort: CohortSpec = { stage: 'young', weight: 1, median: 0.76, sigma: 0.04 };
      const companion = this.spawnTurtleAt(compPt, inWater, propsContainer, youngCohort);
      companion.mentor = parent;
      companion.homeX = parent.homeX;
      companion.homeY = parent.homeY;
      turtleRemaining--;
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
    base.u = 1;
    base.brain.goalInWater = inWater;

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
      briskMove: false,
      panicMove: false,
    };
    this.critters.push(duck);
    this.ducks.push(duck);
    return duck;
  }

  private spawnTurtleAt(
    pt: Vec2,
    inWater: boolean,
    propsContainer: Container,
    cohortOverride?: CohortSpec
  ): TurtleCritter {
    const startTex = inWater ? this.frames.turtle.swim : this.frames.turtle.bask;
    const facingLeft = this.rng.chance(0.5);
    const habitatWeight = biomeWeightsAt(pt.x, pt.y).marsh;
    const variation = sampleAnimalVariation(
      this.sizeRng,
      TURTLE_SIZE_PROFILE,
      cohortOverride ?? this.turtleCohortSampler(),
      habitatWeight
    );
    const base = createBaseCritter(
      'turtle',
      startTex,
      TURTLE_TARGET_HEIGHT,
      TURTLE_SHADOW_RADII,
      pt,
      facingLeft,
      propsContainer,
      variation,
      0.3,
      this.rng.range(2.2, 5.2)
    );
    base.shadow.visible = !inWater;
    base.u = 1;
    base.brain.goalInWater = inWater;

    const turtle: TurtleCritter = {
      ...base,
      species: 'turtle',
      state: inWater ? 'swim' : 'bask',
      inWater,
      stridePhase: this.rng.range(0, Math.PI * 2),
      rippleTimer: this.rng.range(0.8, 2.0),
      floatBobY: 0,
      floatTilt: 0,
      briskMove: false,
    };
    this.critters.push(turtle);
    this.turtles.push(turtle);
    return turtle;
  }

  private pickTarget(
    d: MarshCritter,
    intention: CritterIntention,
    preferWater: boolean,
    minDist: number,
    maxDist: number,
    focus?: WildlifeFocus,
    idealApproachDist = 78
  ): { pt: Vec2; inWater: boolean } | null {
    const pool = preferWater ? this.waterAnchors : this.bankAnchors;
    const localPool = queryLocalAnchors(d.x, d.y, pool, Math.max(260, maxDist * 2.1));
    const spanScale = Math.pow(d.sizeScale, 0.35);
    const scaledMin = minDist * spanScale;
    const scaledMax = maxDist * spanScale;

    const pt = pickSteeredDestination(
      this.world,
      this.rng,
      d,
      intention,
      localPool.length > 0 ? localPool : pool,
      scaledMin,
      scaledMax,
      (x, y) => {
        const isWater = this.world.mask.at(x, y);
        if (preferWater && !isWater) return false;
        if (!preferWater && (isWater || !isLandWithinMargin(this.world, x, y, 56))) return false;
        if (this.pathCrossesLily(d.x, d.y, x, y)) return false;
        return true;
      },
      this.critters,
      focus,
      idealApproachDist
    );

    if (!pt) return null;
    return { pt, inWater: this.world.mask.at(pt.x, pt.y) };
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
    d.cx = (d.sx + d.tx) * 0.5;
    d.cy = (d.sy + d.ty) * 0.5;
    d.brain.steerTarget = target;
    d.brain.goalInWater = targetInWater;
    d.briskMove = brisk;
    d.panicMove = panic;
    const dx = target.x - d.x;
    const dy = target.y - d.y;
    if (Math.abs(dx) > 2) d.facingLeft = dx < 0;
    const dist = Math.hypot(dx, dy);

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
    if (dist > 1e-2) {
      d.vx = (dx / dist) * speed * 0.48;
      d.vy = (dy / dist) * speed * 0.48;
    }
    d.moveDuration = clamp(dist / speed, panic ? 0.3 : 0.45, 3.2);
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
    if (inBoat) {
      for (const t of this.turtles) {
        const dist = Math.hypot(t.x - x, t.y - y);
        if (dist <= 240) {
          injectBrainWave(t.brain, x, y, dist);
          t.facingLeft = x < t.x;
        }
      }
    }
    if (daylightFactor < 0.15) return;
    const escortCands: Array<{ d: DuckCritter; dist: number }> = [];
    for (const d of this.ducks) {
      const dist = Math.hypot(d.x - x, d.y - y);
      if (dist > 290) continue;
      injectBrainWave(d.brain, x, y, dist);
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
        const target = this.pickTarget(
          d,
          'curious',
          true,
          32,
          120,
          { x, y, sitting: false, chillFactor: 0 },
          86
        );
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
    d.brain.intention = 'flee';
    recordThreatMemory(d.brain, awayFrom.x, awayFrom.y, panic ? 0.88 : 0.68);
    const evadeFocus: WildlifeFocus = { x: awayFrom.x, y: awayFrom.y, sitting: false, chillFactor: 0 };
    const minW = panic ? 90 : 75;
    const maxW = panic ? 195 : 175;
    const minL = panic ? 80 : 65;
    const maxL = panic ? 160 : 135;
    const waterTarget = this.pickTarget(d, 'flee', true, minW, maxW, evadeFocus);
    const target = waterTarget ?? this.pickTarget(d, 'flee', false, minL, maxL, evadeFocus);
    if (!target) return false;

    d.fleeCooldown = panic ? 1.4 : 1.9;
    d.followDelay = -1;
    this.startMove(d, target.pt, target.inWater, true, panic);
    if (!d.inWater) {
      this.callbacks.onRustleFoliage?.(d.x, d.y, (panic ? 0.4 : 0.35) * Math.pow(d.sizeScale, 0.9));
      this.callbacks.onFoliageRustleSound?.(d.x, d.y);
    }

    if (emitCascade) {
      propagateBrainStartle(d, this.critters, 145, this.rng, (nearby, delay, isCompanion) => {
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

  private startTurtleMove(
    t: TurtleCritter,
    target: Vec2,
    targetInWater: boolean,
    brisk: boolean
  ): void {
    t.sx = t.x;
    t.sy = t.y;
    t.tx = target.x;
    t.ty = target.y;
    t.brain.steerTarget = target;
    t.brain.goalInWater = targetInWater;
    t.briskMove = brisk;
    const dx = target.x - t.x;
    if (Math.abs(dx) > 2) t.facingLeft = dx < 0;
    const dist = Math.hypot(dx, target.y - t.y);
    const speed = (targetInWater ? (brisk ? 72 : 42) : (brisk ? 48 : 28)) * t.speedScale;
    if (dist > 1e-2) {
      t.vx = (dx / dist) * speed * 0.5;
      t.vy = ((target.y - t.y) / dist) * speed * 0.5;
    }
    t.moveDuration = clamp(dist / speed, 0.55, 3.6);
    t.u = 0;

    if (targetInWater) {
      t.state = 'swim';
      t.sprite.texture = this.frames.turtle.swim;
      if (!t.inWater || brisk) {
        const rippleScale = Math.pow(t.sizeScale, 0.85);
        this.callbacks.onWaterRipple?.(target.x, target.y, 10 * rippleScale, 0.55);
        if (brisk) this.callbacks.onWaterSplash?.(t.x, t.y, 4, 0.5);
      }
    } else {
      t.state = 'crawl';
      t.sprite.texture = this.frames.turtle['crawl-1'];
    }
    if (!brisk && t.fleeCooldown <= 0) {
      notifyMentorMoved(t, this.critters, this.rng, 0.1, 0.24);
    }
  }

  private fleeTurtle(t: TurtleCritter, awayFrom: Vec2, emitCascade: boolean): boolean {
    t.brain.intention = 'flee';
    recordThreatMemory(t.brain, awayFrom.x, awayFrom.y, 0.7);
    const evadeFocus: WildlifeFocus = { x: awayFrom.x, y: awayFrom.y, sitting: false, chillFactor: 0 };
    const waterTarget = this.pickTarget(t, 'flee', true, 55, 135, evadeFocus);
    const target = waterTarget ?? this.pickTarget(t, 'flee', false, 40, 95, evadeFocus);
    if (!target) return false;
    t.fleeCooldown = 2.0;
    t.followDelay = -1;
    this.startTurtleMove(t, target.pt, target.inWater, true);
    if (!t.inWater) {
      this.callbacks.onRustleFoliage?.(t.x, t.y, 0.24 * Math.pow(t.sizeScale, 0.9), true);
    }
    if (emitCascade) {
      propagateBrainStartle(t, this.critters, 115, this.rng, (nearby, delay, isCompanion) => {
        if (nearby.followDelay >= 0) return;
        if (isCompanion || this.rng.chance(0.45)) {
          nearby.followDelay = delay;
        } else {
          nearby.facingLeft = t.x < nearby.x;
        }
      });
      this.callbacks.onStartle?.(t.x, t.y, 105);
    }
    return true;
  }

  onDisturbance(wx: number, wy: number, radius: number): void {
    const rSq = radius * radius;
    const panicSq = (radius * 0.48) * (radius * 0.48);
    for (const d of this.ducks) {
      if (d.alpha < 0.15) continue;
      const dx = d.x - wx;
      const dy = d.y - wy;
      const dSq = dx * dx + dy * dy;
      if (dSq > rSq) continue;
      injectBrainDisturbance(d.brain, wx, wy, clamp(1 - Math.sqrt(dSq) / Math.max(1, radius), 0.25, 0.95));
      if (d.fleeCooldown > 0) continue;
      if (dSq < panicSq && this.rng.chance(0.65)) {
        this.fleeDuck(d, { x: wx, y: wy }, false, false);
      } else {
        d.facingLeft = wx < d.x;
      }
    }
    for (const t of this.turtles) {
      if (t.alpha < 0.15) continue;
      const dx = t.x - wx;
      const dy = t.y - wy;
      const dSq = dx * dx + dy * dy;
      if (dSq > rSq) continue;
      injectBrainDisturbance(t.brain, wx, wy, clamp(1 - Math.sqrt(dSq) / Math.max(1, radius), 0.25, 0.95));
      if (t.fleeCooldown > 0) continue;
      if (dSq < panicSq && this.rng.chance(0.6)) {
        this.fleeTurtle(t, { x: wx, y: wy }, false);
      } else {
        t.facingLeft = wx < t.x;
      }
    }
  }

  onTapWorld(wx: number, wy: number, _daylightFactor: number): boolean {
    for (const d of this.ducks) {
      if (d.alpha < 0.15) continue;
      const hitRadius = 28 * clamp(d.sizeScale, 0.85, 1.25);
      if (Math.hypot(d.x - wx, d.y - 12 * d.sizeScale - wy) < hitRadius) {
        this.fleeDuck(d, { x: wx, y: wy }, false, true);
        return true;
      }
    }
    for (const t of this.turtles) {
      if (t.alpha < 0.15) continue;
      const hitRadius = 26 * clamp(t.sizeScale, 0.85, 1.25);
      if (Math.hypot(t.x - wx, t.y - 9 * t.sizeScale - wy) < hitRadius) {
        this.fleeTurtle(t, { x: wx, y: wy }, true);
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

    for (const d of this.ducks) {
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
      this.updateDuck(d, dt, focus, daylight, time);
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

    for (const tr of this.turtles) {
      tickCritterCommon(tr, dt, 1);

      const inView =
        tr.alpha > 0.02 &&
        tr.x >= minX &&
        tr.x <= maxX &&
        tr.y >= minY &&
        tr.y <= maxY;

      if (!inView) {
        tr.sprite.visible = false;
        tr.shadow.visible = false;
        continue;
      }

      tr.sprite.visible = true;
      this.updateTurtle(tr, dt, focus, daylight, time);
      tr.shadow.visible = !tr.inWater;

      const crawlRock =
        tr.state === 'crawl' ? Math.sin(tr.stridePhase * 1.4) * 0.032 : 0;
      const baskBreath =
        tr.state === 'bask' ? Math.sin(tr.idlePhase * 2.2) * 0.015 : 0;
      syncCritterTransform(
        tr,
        1 + baskBreath * 0.5,
        1 - baskBreath,
        tr.floatTilt + crawlRock
      );
      tr.sprite.y += tr.floatBobY;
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

  private updateDuck(
    d: DuckCritter,
    dt: number,
    focus: WildlifeFocus,
    daylightFactor: number,
    time: number
  ): void {
    const isMoving = d.state === 'waddle' || (d.state === 'swim' && d.u < 1);
    const isForaging = d.dabbleActive > 0;
    const isResting = !isMoving && (daylightFactor < 0.3 || d.preenActive > 0 || d.state === 'idle');
    const perc = updateCritterBrainAndWind(
      d,
      dt,
      time,
      this.rng,
      focus,
      isMoving,
      isResting,
      isForaging,
      this.critters
    );

    const dxFocus = d.x - focus.x;
    const dyFocus = d.y - focus.y;
    const playerDist = perc.playerDist;
    const calmSitting = focus.sitting && focus.chillFactor > 0.72;
    const escorting = d.escortTimer > 0 && Boolean(focus.inBoat);
    const nightRest = daylightFactor < 0.3;
    const fleeRadius =
      (escorting ? 52 : perc.effectiveFleeRadius) *
      clamp(1 + (1 - d.sizeScale) * 0.16, 0.92, 1.1);
    const panicRadius =
      (escorting ? 34 : fleeRadius * 0.7) * clamp(1 + (1 - d.sizeScale) * 0.12, 0.94, 1.08);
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

    const nearThreat = isNearThreatMemory(d);
    const threatClose = playerDist < perc.effectiveAlertRadius || nearThreat;
    if (playerDist < panicRadius && d.fleeCooldown <= 0) {
      if (this.fleeDuck(d, focus, true, true)) return;
    } else if (
      !isMoving &&
      (playerDist < fleeRadius || (d.brain.drives.fear >= 0.72 && threatClose)) &&
      d.fleeCooldown <= 0
    ) {
      if (this.fleeDuck(d, focus, false, true)) return;
    }

    if (isMoving) {
      d.u += dt / d.moveDuration;
      const targetInWater = d.brain.goalInWater;
      const moveSpeed =
        (targetInWater
          ? d.panicMove
            ? 210
            : d.briskMove
              ? 125
              : 48
          : d.panicMove
            ? 185
            : d.briskMove
              ? 125
              : 58) * d.speedScale;
      const isFlee = d.panicMove || d.briskMove || d.brain.intention === 'flee';
      const crossingMedium = targetInWater !== d.inWater;

      const prevX = d.x;
      const prevY = d.y;
      const step = stepSteeringLocomotion(d, dt, this.world, this.rng, {
        maxSpeed: moveSpeed,
        seekTarget: d.brain.steerTarget,
        seekWeight: isFlee ? 1.2 : 1.45,
        arriveRadius: 20,
        evadeFocus:
          d.brain.drives.fear > 0.28 || isFlee
            ? { x: focus.x, y: focus.y, vx: focus.vx ?? 0, vy: focus.vy ?? 0 }
            : null,
        evadeRadius: fleeRadius * 1.25,
        evadeWeight: isFlee ? 2.4 : 1.4,
        wanderWeight: d.inWater && !isFlee ? 0.38 : 0.24,
        separationRadius: 36,
        separationWeight: 1.35,
        cohesionWeight: isFlee ? 0.45 : 0.95,
        homeWeight: isFlee || escorting ? 0 : 0.45,
        neighbors: this.critters,
        isValidPos: (x, y) => {
          if (!this.isClearOfLilies(x, y)) return false;
          const w = this.world.mask.at(x, y);
          if (crossingMedium) {
            return w || isLandWithinMargin(this.world, x, y, 52);
          }
          return targetInWater ? w : !w && isLandWithinMargin(this.world, x, y, 52);
        },
      });
      syncFacingFromVelocity(d, 5);
      const dx = d.x - prevX;
      const dy = d.y - prevY;
      d.stridePhase += dt * (d.state === 'swim' ? 5.2 : 8.5) * d.cadenceScale;

      if (d.rustleCooldown <= 0) {
        d.rustleCooldown = 0.28;
        if (d.inWater) {
          this.callbacks.onBrushLily?.(d.x, d.y, 0.34 * d.sizeScale);
        } else {
          this.callbacks.onRustleFoliage?.(d.x, d.y, 0.22 * rustleScale, true);
          if (d.sizeScale >= 0.85) {
            this.callbacks.onStepPrint?.(d.x, d.y, Math.atan2(dy, dx), d.sizeScale);
          }
        }
      }

      const nowWater = this.world.mask.at(d.x, d.y);
      if (nowWater !== d.inWater) {
        d.inWater = nowWater;
        if (nowWater) {
          this.callbacks.onWaterRipple?.(d.x, d.y, 13 * rippleScale, 0.65);
          this.callbacks.onWaterSplash?.(d.x, d.y, 5, 0.65);
        }
      }

      if (step.arrived || step.stalled || d.u >= 1) {
        d.u = 1;
        d.vx = 0;
        d.vy = 0;
        d.brain.steerTarget = null;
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
      } else if (d.inWater) {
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
        if (d.fleeCooldown <= 0) {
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
      const target = this.pickTarget(d, 'curious', true, 36, 125, focus, 86);
      if (target) {
        this.startMove(d, target.pt, true, playerDist > 180);
        return;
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

      const intention = selectUtilityIntention(
        d.brain,
        {
          hasForageSpot: this.waterAnchors.length > 0 || this.bankAnchors.length > 0,
          hasCoverSpot: this.bankAnchors.length > 0,
          hasBaskSpot: false,
          hasPeerNearby: perc.nearestPeerDist < 95,
          hasMentor: Boolean(d.mentor),
          mentorDist: d.mentor ? Math.hypot(d.x - d.mentor.x, d.y - d.mentor.y) : 0,
          playerDist,
          calmSitting,
          daylightFactor,
          sheltered: d.sheltered,
          perchZ: d.perchZ,
          isEscorting: escorting,
          nearThreat,
        },
        this.rng
      );

      if (intention === 'curious') {
        const wantWater = d.inWater;
        const target =
          this.pickTarget(d, 'curious', wantWater, 36, 95, focus, d.brain.temperament.calmApproachDist) ??
          this.pickTarget(d, 'curious', !wantWater, 36, 95, focus, d.brain.temperament.calmApproachDist);
        if (target) {
          this.startMove(d, target.pt, target.inWater, false);
          return;
        }
      }

      if (intention === 'social') {
        const peer = tryPeerInteraction(d, this.critters, this.rng, 90);
        if (peer) {
          d.preenActive = 0.36;
          if (peer.species === 'duck') peer.preenActive = 0.36;
          d.stateTimer = this.rng.range(1.6, 2.8);
          return;
        }
      }

      if (intention === 'forage' && d.inWater && d.dabbleActive <= 0 && this.rng.chance(0.55)) {
        d.dabbleActive = 0.46;
        d.stateTimer = this.rng.range(1.5, 2.8);
        this.callbacks.onWaterRipple?.(d.x, d.y, 8.5 * rippleScale, 0.5);
        this.callbacks.onWaterSplash?.(d.x, d.y, 3, 0.4);
        return;
      }

      if (intention === 'rest') {
        if (d.inWater && d.preenActive <= 0 && this.rng.chance(0.5)) {
          d.preenActive = 0.36;
          this.callbacks.onWaterRipple?.(d.x, d.y, 7.2 * rippleScale, 0.45);
        }
        d.stateTimer = this.rng.range(1.8, 3.4);
        return;
      }

      const mentorWater = d.mentor ? (d.mentor as DuckCritter).inWater : d.inWater;
      const wantWater = d.mentor
        ? mentorWater
        : d.inWater
          ? this.rng.chance(0.72)
          : this.rng.chance(0.55);
      const target =
        this.pickTarget(d, intention, wantWater, 50, 145, focus) ??
        this.pickTarget(d, intention, !wantWater, 45, 125, focus);
      if (target) {
        this.startMove(d, target.pt, target.inWater, false);
      } else {
        d.stateTimer = this.rng.range(1.4, 2.8);
      }
    }
  }

  private updateTurtle(
    t: TurtleCritter,
    dt: number,
    focus: WildlifeFocus,
    daylightFactor: number,
    time: number
  ): void {
    const isMoving = t.state === 'crawl' || (t.state === 'swim' && t.u < 1);
    const isResting = !isMoving && (t.state === 'bask' || t.state === 'idle');
    const perc = updateCritterBrainAndWind(
      t,
      dt,
      time,
      this.rng,
      focus,
      isMoving,
      isResting,
      false,
      this.critters
    );

    const playerDist = perc.playerDist;
    const calmSitting = focus.sitting && focus.chillFactor > 0.72;
    const nightRest = daylightFactor < 0.3;
    const fleeRadius = perc.effectiveFleeRadius;

    const nearThreat = isNearThreatMemory(t);
    const threatClose = playerDist < perc.effectiveAlertRadius || nearThreat;
    if (
      (playerDist < fleeRadius * 0.78 ||
        (!isMoving && t.brain.drives.fear >= 0.7 && threatClose)) &&
      t.fleeCooldown <= 0
    ) {
      if (this.fleeTurtle(t, focus, true)) return;
    }

    if (isMoving) {
      t.u += dt / t.moveDuration;
      const targetInWater = t.brain.goalInWater;
      const moveSpeed = (targetInWater ? (t.briskMove ? 72 : 42) : (t.briskMove ? 48 : 28)) * t.speedScale;
      const isFlee = t.briskMove || t.brain.intention === 'flee';
      const crossingMedium = targetInWater !== t.inWater;

      const step = stepSteeringLocomotion(t, dt, this.world, this.rng, {
        maxSpeed: moveSpeed,
        seekTarget: t.brain.steerTarget,
        seekWeight: 1.4,
        arriveRadius: 16,
        evadeFocus:
          t.brain.drives.fear > 0.28 || isFlee
            ? { x: focus.x, y: focus.y, vx: focus.vx ?? 0, vy: focus.vy ?? 0 }
            : null,
        evadeRadius: fleeRadius * 1.2,
        evadeWeight: isFlee ? 2.1 : 1.3,
        wanderWeight: 0.28,
        separationRadius: 30,
        separationWeight: 1.25,
        cohesionWeight: isFlee ? 0.35 : 0.85,
        homeWeight: isFlee ? 0 : 0.5,
        neighbors: this.critters,
        isValidPos: (x, y) => {
          if (!this.isClearOfLilies(x, y)) return false;
          const w = this.world.mask.at(x, y);
          if (crossingMedium) {
            return w || isLandWithinMargin(this.world, x, y, 54);
          }
          return targetInWater ? w : !w && isLandWithinMargin(this.world, x, y, 54);
        },
      });
      syncFacingFromVelocity(t, 4);
      t.stridePhase += dt * (t.state === 'swim' ? 4.4 : 5.6) * t.cadenceScale;

      const nowWater = this.world.mask.at(t.x, t.y);
      if (nowWater !== t.inWater) {
        t.inWater = nowWater;
        if (nowWater) {
          this.callbacks.onWaterRipple?.(t.x, t.y, 10 * Math.pow(t.sizeScale, 0.85), 0.55);
        }
      }

      if (step.arrived || step.stalled || t.u >= 1) {
        t.u = 1;
        t.vx = 0;
        t.vy = 0;
        t.brain.steerTarget = null;
        t.inWater = this.world.mask.at(t.x, t.y);
        if (t.inWater) {
          t.state = 'swim';
          t.sprite.texture = this.frames.turtle.swim;
          t.stateTimer = this.rng.range(2.2, 4.6);
          this.callbacks.onWaterRipple?.(t.x, t.y, 9 * Math.pow(t.sizeScale, 0.85), 0.45);
        } else {
          t.state = !nightRest && this.rng.chance(0.68) ? 'bask' : 'idle';
          t.sprite.texture =
            t.state === 'bask' ? this.frames.turtle.bask : this.frames.turtle.idle;
          t.stateTimer =
            t.state === 'bask' ? this.rng.range(4.2, 8.2) : this.rng.range(1.8, 3.8);
          t.floatBobY = 0;
          t.floatTilt = 0;
          this.callbacks.onRustleFoliage?.(t.x, t.y, 0.16 * Math.pow(t.sizeScale, 0.9), true);
        }
      } else if (t.inWater) {
        t.sprite.texture = this.frames.turtle.swim;
        t.floatBobY = Math.sin(t.stridePhase * 0.8) * 1.1 * Math.pow(t.sizeScale, 0.65);
        t.floatTilt = Math.sin(t.stridePhase * 0.8 + 0.5) * 0.032;
        t.rippleTimer -= dt;
        if (t.rippleTimer <= 0) {
          t.rippleTimer = this.rng.range(0.85, 1.5);
          this.callbacks.onWaterRipple?.(t.x, t.y, 7.5 * Math.pow(t.sizeScale, 0.85), 0.42);
        }
      } else {
        t.floatBobY = 0;
        t.floatTilt = 0;
        t.sprite.texture = this.frames.turtle['crawl-1'];
      }
      return;
    }

    if (t.inWater) {
      t.stridePhase += dt * 2.4 * t.cadenceScale;
      t.floatBobY = Math.sin(t.stridePhase * 0.8) * 0.9 * Math.pow(t.sizeScale, 0.65);
      t.floatTilt = Math.sin(t.stridePhase * 0.65 + 0.4) * 0.024;
      const drift = this.riverDriftAt(t.x, t.y);
      const nx = t.x + drift.x * 4.5 * dt;
      const ny = t.y + drift.y * 4.5 * dt;
      if (this.world.mask.at(nx, ny) && this.isClearOfLilies(nx, ny)) {
        t.x = nx;
        t.y = ny;
      }
      t.rippleTimer -= dt;
      if (t.rippleTimer <= 0) {
        t.rippleTimer = this.rng.range(2.2, 3.8);
        this.callbacks.onWaterRipple?.(t.x, t.y, 6.8 * Math.pow(t.sizeScale, 0.85), 0.35);
      }
    } else {
      t.floatBobY = 0;
      t.floatTilt = 0;
      if (t.state === 'idle') {
        stepIdleLook(t, dt, this.rng, 2.2, 4.8);
      }
    }

    if (t.followDelay >= 0) {
      t.followDelay -= dt;
      if (t.followDelay <= 0) {
        t.followDelay = -1;
        const mentorWater = t.mentor ? (t.mentor as TurtleCritter).inWater : t.inWater;
        const spot = t.mentor
          ? pickTrailingSpot(
              t.mentor,
              this.rng,
              this.world,
              (x, y) =>
                mentorWater
                  ? this.world.mask.at(x, y) && this.isClearOfLilies(x, y)
                  : !this.world.mask.at(x, y) && isWalkable(this.world, x, y)
            )
          : null;
        if (spot && !this.pathCrossesLily(t.x, t.y, spot.x, spot.y)) {
          this.startTurtleMove(t, spot, mentorWater, false);
          return;
        }
      }
    } else if (
      t.mentor &&
      t.fleeCooldown <= 0 &&
      Math.hypot(t.x - t.mentor.x, t.y - t.mentor.y) > 48 * t.mentor.sizeScale
    ) {
      t.followDelay = this.rng.range(0.14, 0.32);
    }

    t.stateTimer -= dt;
    if (t.stateTimer <= 0) {
      const intention = selectUtilityIntention(
        t.brain,
        {
          hasForageSpot: this.waterAnchors.length > 0 || this.bankAnchors.length > 0,
          hasCoverSpot: this.bankAnchors.length > 0,
          hasBaskSpot: !t.inWater || this.turtleBaskAnchors.length > 0,
          hasPeerNearby: perc.nearestPeerDist < 75,
          hasMentor: Boolean(t.mentor),
          mentorDist: t.mentor ? Math.hypot(t.x - t.mentor.x, t.y - t.mentor.y) : 0,
          playerDist,
          calmSitting,
          daylightFactor,
          sheltered: t.sheltered,
          perchZ: t.perchZ,
          nearThreat,
        },
        this.rng
      );

      if (intention === 'flee' && t.fleeCooldown <= 0) {
        if (this.fleeTurtle(t, focus, true)) return;
      }

      if (intention === 'bask' && !t.inWater && !nightRest) {
        t.state = 'bask';
        t.sprite.texture = this.frames.turtle.bask;
        t.stateTimer = this.rng.range(4.2, 8.2);
        return;
      }

      if (intention === 'rest') {
        t.stateTimer = this.rng.range(2.2, 4.4);
        return;
      }

      const wantWater =
        intention === 'bask' && !nightRest
          ? false
          : t.inWater
            ? this.rng.chance(0.6)
            : this.rng.chance(0.42);
      const target =
        this.pickTarget(t, intention, wantWater, 36, 105, focus) ??
        this.pickTarget(t, intention, !wantWater, 32, 95, focus);
      if (target) {
        this.startTurtleMove(t, target.pt, target.inWater, false);
      } else {
        t.stateTimer = this.rng.range(2.0, 4.0);
      }
    }
  }

  getSnapshot(): MarshAnimalSnapshot {
    let visible = 0;
    for (const c of this.critters) {
      if (c.sprite.visible) visible++;
    }
    return {
      total: this.critters.length,
      visible,
      ducks: this.ducks.length,
      turtles: this.turtles.length,
      sizes: {
        duck: collectRoundedSizes(this.ducks),
        turtle: collectRoundedSizes(this.turtles),
      },
    };
  }

  getAiSummary() {
    return summarizeCritterBrains(this.critters);
  }
}
