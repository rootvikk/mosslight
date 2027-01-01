import { Container, Texture } from 'pixi.js';
import { Rng, clamp, lerp } from './rng.ts';
import { biomeWeightsAt, isWalkable } from './world.ts';
import {
  type CritterIntention,
  injectBrainDisturbance,
  injectBrainWave,
  isLandWithinMargin,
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
  generatePoissonBiomePoints,
  isNearThreatMemory,
  loadSpeciesFrames,
  notifyMentorMoved,
  pickBiomeSteeredTarget,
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

const SQUIRREL_FRAMES = ['idle', 'alert', 'scurry-1', 'scurry-2'] as const;
const HEDGEHOG_FRAMES = ['idle', 'curl', 'waddle-1', 'waddle-2'] as const;

export type SquirrelFrameName = (typeof SQUIRREL_FRAMES)[number];
export type HedgehogFrameName = (typeof HEDGEHOG_FRAMES)[number];

export interface WoodsAnimalFrames {
  squirrel: Record<SquirrelFrameName, Texture>;
  hedgehog: Record<HedgehogFrameName, Texture>;
}

let cachedFramesPromise: Promise<WoodsAnimalFrames> | null = null;

/** Load all sprite frames for Mossy Woods roaming animals. */
export function loadWoodsAnimalFrames(): Promise<WoodsAnimalFrames> {
  if (cachedFramesPromise) return cachedFramesPromise;
  cachedFramesPromise = Promise.all([
    loadSpeciesFrames('squirrel', SQUIRREL_FRAMES),
    loadSpeciesFrames('hedgehog', HEDGEHOG_FRAMES),
  ]).then(([squirrel, hedgehog]) => ({ squirrel, hedgehog }));
  return cachedFramesPromise;
}

interface SquirrelCritter extends BaseCritter {
  species: 'squirrel';
  state: 'idle' | 'alert' | 'scurry';
  scurryPhase: number;
  briskMove: boolean;
}

interface HedgehogCritter extends BaseCritter {
  species: 'hedgehog';
  state: 'idle' | 'curl' | 'waddle';
  waddlePhase: number;
}

type WoodsCritter = SquirrelCritter | HedgehogCritter;

interface TreeAnchor extends Vec2 {
  treeX: number;
  treeY: number;
  trunkPerchZ: number;
}

export interface WoodsAnimalCallbacks {
  onRustleFoliage?: (x: number, y: number, intensity: number, brushOnly?: boolean) => void;
  onFoliageRustleSound?: (x: number, y: number) => void;
  onDustPuff?: (x: number, y: number, count?: number) => void;
  onStepPrint?: (x: number, y: number, angle: number, sizeScale: number) => void;
  onStartle?: (x: number, y: number, radius: number) => void;
}

export interface WoodsAnimalSnapshot {
  total: number;
  visible: number;
  squirrels: number;
  hedgehogs: number;
  sizes: {
    squirrel: number[];
    hedgehog: number[];
  };
}

const SQUIRREL_TARGET_HEIGHT = 23;
const SQUIRREL_SHADOW_RADII: readonly [number, number] = [9, 3.5];
const HEDGEHOG_TARGET_HEIGHT = 19;
const HEDGEHOG_SHADOW_RADII: readonly [number, number] = [9.5, 3.6];

const SQUIRREL_SIZE_PROFILE: SpeciesSizeProfile = {
  cohorts: [
    { stage: 'young', weight: 0.24, median: 0.8, sigma: 0.04 },
    { stage: 'adult', weight: 0.58, median: 1.0, sigma: 0.055 },
    { stage: 'large', weight: 0.18, median: 1.17, sigma: 0.042 },
  ],
  minScale: 0.74,
  maxScale: 1.24,
  girthAllometry: 0.04,
  aspectSigma: 0.02,
};

const HEDGEHOG_SIZE_PROFILE: SpeciesSizeProfile = {
  cohorts: [
    { stage: 'young', weight: 0.26, median: 0.78, sigma: 0.04 },
    { stage: 'adult', weight: 0.56, median: 1.0, sigma: 0.055 },
    { stage: 'large', weight: 0.18, median: 1.18, sigma: 0.042 },
  ],
  minScale: 0.74,
  maxScale: 1.24,
  girthAllometry: 0.055,
  aspectSigma: 0.022,
};

/**
 * Manages roaming ground critters in the Mossy Woods:
 * - Russet Squirrels scurrying between tree trunks, stumps, and mossy bushes,
 *   pausing upright with a curled tail.
 */
export class WoodsAnimalSystem {
  private readonly rng = new Rng(7319);
  private readonly sizeRng = new Rng(17319);
  private readonly world: World;
  private readonly frames: WoodsAnimalFrames;
  private readonly treeAnchors: TreeAnchor[] = [];
  private readonly coverAnchors: Vec2[] = [];
  private readonly hedgehogAnchors: Vec2[] = [];
  private readonly critters: WoodsCritter[] = [];
  private readonly squirrels: SquirrelCritter[] = [];
  private readonly hedgehogs: HedgehogCritter[] = [];
  private readonly callbacks: WoodsAnimalCallbacks;
  private readonly cohortSampler: () => CohortSpec;
  private readonly hedgehogCohortSampler: () => CohortSpec;
  private elapsed = 0;

  constructor(
    world: World,
    frames: WoodsAnimalFrames,
    propsContainer: Container,
    callbacks: WoodsAnimalCallbacks = {}
  ) {
    this.world = world;
    this.frames = frames;
    this.callbacks = callbacks;
    this.cohortSampler = createCohortSampler(SQUIRREL_SIZE_PROFILE.cohorts, this.sizeRng, 16);
    this.hedgehogCohortSampler = createCohortSampler(HEDGEHOG_SIZE_PROFILE.cohorts, this.sizeRng, 12);

    for (const p of world.props) {
      const bw = biomeWeightsAt(p.x, p.y);
      if (bw.woods >= 0.25 && (p.type === 'stump' || p.type === 'mushroom' || p.type === 'bush' || p.type === 'plant')) {
        if (isWalkable(world, p.x, p.y)) {
          this.hedgehogAnchors.push({ x: p.x, y: p.y });
        }
      }
      if (bw.woods < 0.42) continue;
      if (p.type === 'tree' || p.type === 'stump') {
        // Offset slightly from tree/stump center so targets land on walkable ground
        const ox = p.x + (this.rng.chance(0.5) ? 26 : -26);
        const oy = p.y + 18;
        if (isWalkable(world, ox, oy)) {
          this.treeAnchors.push({
            x: ox,
            y: oy,
            treeX: p.x,
            treeY: p.y,
            trunkPerchZ: p.type === 'tree' ? 22 * p.scale : 14 * p.scale,
          });
        }
      } else if ((p.type === 'bush' || p.type === 'plant') && isWalkable(world, p.x, p.y)) {
        this.coverAnchors.push({ x: p.x, y: p.y });
      }
    }

    if (this.treeAnchors.length < 4) {
      for (const c of this.coverAnchors) {
        this.treeAnchors.push({
          x: c.x,
          y: c.y,
          treeX: c.x,
          treeY: c.y,
          trunkPerchZ: 0,
        });
      }
    }
    if (this.coverAnchors.length < 4) {
      this.coverAnchors.push(...this.treeAnchors);
    }

    const seedCandidates: Vec2[] = [...this.treeAnchors, ...this.coverAnchors];
    const points = generatePoissonBiomePoints(
      world,
      this.rng,
      360,
      'woods',
      0.42,
      seedCandidates
    );

    for (let i = 0; i < points.length; i++) {
      if (i > 0 && !this.rng.chance(0.72)) continue;
      this.spawnSquirrelAt(points[i], propsContainer);
    }

    const hedgehogPoints = generatePoissonBiomePoints(
      world,
      this.rng,
      440,
      'woods',
      0.26,
      this.hedgehogAnchors.length > 0 ? this.hedgehogAnchors : this.coverAnchors
    );
    for (let i = 0; i < hedgehogPoints.length; i++) {
      if (i > 0 && !this.rng.chance(0.68)) continue;
      this.spawnHedgehogAt(hedgehogPoints[i], propsContainer);
    }
    this.spawnCompanions(propsContainer);
  }

  private spawnCompanions(propsContainer: Container): void {
    const primarySquirrels = [...this.squirrels];
    let remaining = 6;
    const isValidWoods = (x: number, y: number): boolean =>
      isWalkable(this.world, x, y) && biomeWeightsAt(x, y).woods >= 0.34;

    for (const parent of primarySquirrels) {
      if (remaining <= 0) break;
      if (parent.lifeStage === 'young' || !this.rng.chance(0.35)) continue;
      const compPt = findCompanionSite(this.world, this.rng, parent, isValidWoods, 34, 64);
      if (!compPt) continue;
      const youngCohort: CohortSpec = { stage: 'young', weight: 1, median: 0.8, sigma: 0.04 };
      const companion = this.spawnSquirrelAt(compPt, propsContainer, youngCohort);
      companion.mentor = parent;
      companion.homeX = parent.homeX;
      companion.homeY = parent.homeY;
      remaining--;
    }

    const primaryHedgehogs = [...this.hedgehogs];
    let hogRemaining = 4;
    const isValidHogWoods = (x: number, y: number): boolean =>
      isWalkable(this.world, x, y) && biomeWeightsAt(x, y).woods >= 0.22;

    for (const parent of primaryHedgehogs) {
      if (hogRemaining <= 0) break;
      if (parent.lifeStage === 'young' || !this.rng.chance(0.4)) continue;
      const compPt = findCompanionSite(this.world, this.rng, parent, isValidHogWoods, 26, 48);
      if (!compPt) continue;
      const youngCohort: CohortSpec = { stage: 'young', weight: 1, median: 0.78, sigma: 0.04 };
      const companion = this.spawnHedgehogAt(compPt, propsContainer, youngCohort);
      companion.mentor = parent;
      companion.homeX = parent.homeX;
      companion.homeY = parent.homeY;
      hogRemaining--;
    }
  }

  private spawnSquirrelAt(
    pt: Vec2,
    propsContainer: Container,
    cohortOverride?: CohortSpec
  ): SquirrelCritter {
    const idleTex = this.frames.squirrel.idle;
    const facingLeft = this.rng.chance(0.5);
    const habitatWeight = biomeWeightsAt(pt.x, pt.y).woods;
    const variation = sampleAnimalVariation(
      this.sizeRng,
      SQUIRREL_SIZE_PROFILE,
      cohortOverride ?? this.cohortSampler(),
      habitatWeight
    );
    const base = createBaseCritter(
      'squirrel',
      idleTex,
      SQUIRREL_TARGET_HEIGHT,
      SQUIRREL_SHADOW_RADII,
      pt,
      facingLeft,
      propsContainer,
      variation,
      0.45,
      this.rng.range(0.6, 2.4)
    );

    const squirrel: SquirrelCritter = {
      ...base,
      species: 'squirrel',
      state: 'idle',
      scurryPhase: 0,
      briskMove: false,
    };
    this.critters.push(squirrel);
    this.squirrels.push(squirrel);
    return squirrel;
  }

  private spawnHedgehogAt(
    pt: Vec2,
    propsContainer: Container,
    cohortOverride?: CohortSpec
  ): HedgehogCritter {
    const idleTex = this.frames.hedgehog.idle;
    const facingLeft = this.rng.chance(0.5);
    const habitatWeight = biomeWeightsAt(pt.x, pt.y).woods;
    const variation = sampleAnimalVariation(
      this.sizeRng,
      HEDGEHOG_SIZE_PROFILE,
      cohortOverride ?? this.hedgehogCohortSampler(),
      habitatWeight
    );
    const base = createBaseCritter(
      'hedgehog',
      idleTex,
      HEDGEHOG_TARGET_HEIGHT,
      HEDGEHOG_SHADOW_RADII,
      pt,
      facingLeft,
      propsContainer,
      variation,
      0.32,
      this.rng.range(1.2, 3.4)
    );

    const hedgehog: HedgehogCritter = {
      ...base,
      species: 'hedgehog',
      state: 'idle',
      waddlePhase: this.rng.range(0, Math.PI * 2),
    };
    this.critters.push(hedgehog);
    this.hedgehogs.push(hedgehog);
    return hedgehog;
  }

  private pickTarget(
    s: WoodsCritter,
    intention: CritterIntention,
    minDist: number,
    maxDist: number,
    pool: Vec2[],
    focus?: WildlifeFocus,
    idealApproachDist = 70
  ): Vec2 | null {
    const spanScale = Math.pow(s.sizeScale, 0.38);
    const minBiomeWeight = s.species === 'hedgehog' ? 0.22 : 0.34;
    return pickBiomeSteeredTarget(
      this.world,
      this.rng,
      s,
      intention,
      minDist * spanScale,
      maxDist * spanScale,
      pool,
      'woods',
      minBiomeWeight,
      this.critters,
      focus,
      idealApproachDist
    );
  }

  private startScurry(
    s: SquirrelCritter,
    target: Vec2,
    brisk: boolean,
    trunkAnchor?: TreeAnchor
  ): void {
    s.sx = s.x;
    s.sy = s.y;
    s.tx = target.x;
    s.ty = target.y;
    s.startPerchZ = s.perchZ;
    s.targetPerchZ = trunkAnchor ? trunkAnchor.trunkPerchZ : 0;
    s.zOverride = trunkAnchor ? trunkAnchor.treeY + 1 : null;
    const isPerchTransition = s.startPerchZ > 0.1 || s.targetPerchZ > 0.1;
    s.brain.steerTarget = isPerchTransition ? null : target;
    const dx = target.x - s.x;
    if (Math.abs(dx) > 2) s.facingLeft = dx < 0;
    const dist = Math.hypot(dx, target.y - s.y);
    const speed = (brisk ? 205 : 135) * s.speedScale;
    if (!isPerchTransition && dist > 1e-2) {
      s.vx = (dx / dist) * speed * 0.48;
      s.vy = ((target.y - s.y) / dist) * speed * 0.48;
    } else {
      s.vx = 0;
      s.vy = 0;
    }
    s.briskMove = brisk;
    s.moveDuration = clamp(dist / speed, 0.28, 1.35);
    s.u = 0;
    s.scurryPhase = 0;
    s.state = 'scurry';
    s.sprite.texture = this.frames.squirrel['scurry-1'];
    if (!brisk && s.fleeCooldown <= 0 && !trunkAnchor) {
      notifyMentorMoved(s, this.critters, this.rng);
    }
  }

  private startWaddle(h: HedgehogCritter, target: Vec2): void {
    h.sx = h.x;
    h.sy = h.y;
    h.tx = target.x;
    h.ty = target.y;
    h.brain.steerTarget = target;
    const dx = target.x - h.x;
    if (Math.abs(dx) > 2) h.facingLeft = dx < 0;
    const dist = Math.hypot(dx, target.y - h.y);
    const speed = 44 * h.speedScale;
    if (dist > 1e-2) {
      h.vx = (dx / dist) * speed * 0.5;
      h.vy = ((target.y - h.y) / dist) * speed * 0.5;
    }
    h.moveDuration = clamp(dist / speed, 0.55, 2.6);
    h.u = 0;
    h.waddlePhase = 0;
    h.state = 'waddle';
    h.sprite.texture = this.frames.hedgehog['waddle-1'];
    if (h.fleeCooldown <= 0) {
      notifyMentorMoved(h, this.critters, this.rng);
    }
  }

  private curlHedgehog(h: HedgehogCritter, awayFrom: Vec2, emitCascade: boolean): void {
    h.vx = 0;
    h.vy = 0;
    h.brain.steerTarget = null;
    h.brain.intention = 'flee';
    recordThreatMemory(h.brain, awayFrom.x, awayFrom.y, 0.78);
    h.facingLeft = awayFrom.x < h.x;
    h.state = 'curl';
    h.stateTimer = this.rng.range(2.6, 4.4);
    h.fleeCooldown = 2.0;
    h.followDelay = -1;
    h.landSquash = 0.09;
    h.sprite.texture = this.frames.hedgehog.curl;
    this.callbacks.onRustleFoliage?.(h.x, h.y, 0.24 * Math.pow(h.sizeScale, 0.9), true);

    if (emitCascade) {
      propagateBrainStartle(h, this.critters, 110, this.rng, (nearby, delay, isCompanion) => {
        if (nearby.followDelay >= 0) return;
        if (nearby.species === 'hedgehog') {
          if (isCompanion || this.rng.chance(0.55)) {
            nearby.state = 'curl';
            nearby.stateTimer = this.rng.range(1.8, 3.2);
            nearby.sprite.texture = this.frames.hedgehog.curl;
          }
          return;
        }
        if (isCompanion || this.rng.chance(0.5)) {
          nearby.followDelay = delay;
        } else if (nearby.state === 'idle') {
          nearby.facingLeft = h.x < nearby.x;
          nearby.state = 'alert';
          nearby.stateTimer = this.rng.range(1.0, 1.8);
          nearby.sprite.texture = this.frames.squirrel.alert;
        }
      });
      this.callbacks.onStartle?.(h.x, h.y, 100);
    }
  }

  onPlayerWave(x: number, y: number, daylightFactor: number): void {
    for (const h of this.hedgehogs) {
      const dist = Math.hypot(h.x - x, h.y - y);
      const reaction = injectBrainWave(h.brain, x, y, dist);
      if (reaction === 'ignore' || h.state === 'waddle' || h.state === 'curl') continue;
      h.facingLeft = x < h.x;
      h.stateTimer = Math.max(h.stateTimer, this.rng.range(1.2, 2.2));
    }
    if (daylightFactor < 0.18) return;
    for (const s of this.squirrels) {
      if (s.sheltered) continue;
      const dist = Math.hypot(s.x - x, s.y - y);
      const reaction = injectBrainWave(s.brain, x, y, dist);
      if (reaction === 'ignore' || s.state === 'scurry') continue;
      s.facingLeft = x < s.x;
      s.state = 'alert';
      s.stateTimer = this.rng.range(1.2, 2.0);
      s.sprite.texture = this.frames.squirrel.alert;
    }
  }

  private fleeSquirrel(s: SquirrelCritter, awayFrom: Vec2, emitCascade: boolean): boolean {
    s.sheltered = false;
    s.brain.intention = 'flee';
    recordThreatMemory(s.brain, awayFrom.x, awayFrom.y, 0.72);
    // If right beside a tree trunk on ground, occasionally scurry straight up onto the bark to peek
    if (s.perchZ <= 0.1 && this.rng.chance(0.32)) {
      const nearTree = findNearestAnchor(s.x, s.y, this.treeAnchors, 48);
      if (nearTree && nearTree.trunkPerchZ > 10) {
        s.fleeCooldown = 1.6;
        s.followDelay = -1;
        this.startScurry(
          s,
          { x: nearTree.treeX + (awayFrom.x < nearTree.treeX ? 8 : -8), y: nearTree.treeY + 3 },
          true,
          nearTree
        );
        this.callbacks.onRustleFoliage?.(s.x, s.y, 0.38 * Math.pow(s.sizeScale, 0.9));
        this.callbacks.onFoliageRustleSound?.(s.x, s.y);
        return true;
      }
    }

    const evadeFocus: WildlifeFocus = { x: awayFrom.x, y: awayFrom.y, sitting: false, chillFactor: 0 };
    const target = this.pickTarget(s, 'flee', 75, 145, this.treeAnchors, evadeFocus);
    if (!target) return false;
    s.fleeCooldown = 1.6;
    s.followDelay = -1;
    this.startScurry(s, target, true);
    this.callbacks.onRustleFoliage?.(s.x, s.y, 0.4 * Math.pow(s.sizeScale, 0.9));
    this.callbacks.onFoliageRustleSound?.(s.x, s.y);
    this.callbacks.onDustPuff?.(s.x, s.y, 3);

    if (emitCascade) {
      propagateBrainStartle(s, this.critters, 130, this.rng, (nearby, delay, isCompanion) => {
        if (nearby.followDelay >= 0) return;
        if (isCompanion || this.rng.chance(0.5)) {
          nearby.followDelay = delay;
        } else if (nearby.state === 'idle') {
          nearby.facingLeft = s.x < nearby.x;
          nearby.state = 'alert';
          nearby.stateTimer = this.rng.range(1.0, 1.8);
          nearby.sprite.texture = this.frames.squirrel.alert;
        }
      });
      this.callbacks.onStartle?.(s.x, s.y, 120);
    }
    return true;
  }

  onDisturbance(wx: number, wy: number, radius: number): void {
    const rSq = radius * radius;
    const panicSq = (radius * 0.45) * (radius * 0.45);
    for (const s of this.squirrels) {
      if (s.alpha < 0.15) continue;
      const dx = s.x - wx;
      const dy = s.y - wy;
      const dSq = dx * dx + dy * dy;
      if (dSq > rSq) continue;
      injectBrainDisturbance(s.brain, wx, wy, clamp(1 - Math.sqrt(dSq) / Math.max(1, radius), 0.25, 0.95));
      if (s.fleeCooldown > 0 || s.state === 'scurry') continue;
      if (dSq < panicSq && this.rng.chance(0.65)) {
        this.fleeSquirrel(s, { x: wx, y: wy }, false);
        continue;
      }
      s.facingLeft = wx < s.x;
      s.state = 'alert';
      s.stateTimer = this.rng.range(0.9, 1.7);
      s.sprite.texture = this.frames.squirrel.alert;
    }
    for (const h of this.hedgehogs) {
      if (h.alpha < 0.15) continue;
      const dx = h.x - wx;
      const dy = h.y - wy;
      const dSq = dx * dx + dy * dy;
      if (dSq > rSq) continue;
      injectBrainDisturbance(h.brain, wx, wy, clamp(1 - Math.sqrt(dSq) / Math.max(1, radius), 0.25, 0.95));
      if (h.fleeCooldown > 0 || h.state === 'curl') continue;
      if (dSq < panicSq && this.rng.chance(0.75)) {
        this.curlHedgehog(h, { x: wx, y: wy }, false);
      } else {
        h.facingLeft = wx < h.x;
      }
    }
  }

  onTapWorld(wx: number, wy: number, _daylightFactor: number): boolean {
    for (const s of this.squirrels) {
      if (s.alpha < 0.15) continue;
      const hitRadius = 28 * clamp(s.sizeScale, 0.85, 1.25);
      if (Math.hypot(s.x - wx, s.y - (11 * s.sizeScale + s.perchZ) - wy) < hitRadius) {
        this.fleeSquirrel(s, { x: wx, y: wy }, true);
        return true;
      }
    }
    for (const h of this.hedgehogs) {
      if (h.alpha < 0.15) continue;
      const hitRadius = 26 * clamp(h.sizeScale, 0.85, 1.25);
      if (Math.hypot(h.x - wx, h.y - 9 * h.sizeScale - wy) < hitRadius) {
        this.curlHedgehog(h, { x: wx, y: wy }, true);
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

    for (const s of this.squirrels) {
      if (daylight >= 0.36) {
        s.sheltered = false;
      } else if (daylight < 0.32 && s.state !== 'scurry' && !s.sheltered) {
        const shelter =
          findNearestAnchor(s.x, s.y, this.treeAnchors, 220) ??
          findNearestAnchor(s.x, s.y, this.coverAnchors, 220);
        if (!shelter || Math.hypot(shelter.x - s.x, shelter.y - s.y) < 42) {
          s.sheltered = true;
        } else {
          this.startScurry(s, shelter, false);
        }
      }

      const targetAlpha = s.sheltered || daylight < 0.18 ? 0 : 1;
      tickCritterCommon(s, dt, targetAlpha);

      const inView =
        s.alpha > 0.02 &&
        s.x >= minX &&
        s.x <= maxX &&
        s.y >= minY &&
        s.y <= maxY;

      if (!inView) {
        s.sprite.visible = false;
        s.shadow.visible = false;
        continue;
      }

      s.sprite.visible = true;
      s.shadow.visible = s.perchZ < 4;

      this.updateSquirrel(s, dt, focus, daylight, time);
      let alertPerk = 0;
      let alertTilt = 0;
      if (s.state === 'alert') {
        const flick = Math.pow(Math.max(0, Math.sin(s.idlePhase * 4.6)), 4);
        alertPerk = 0.03 + flick * 0.045;
        alertTilt = (s.facingLeft ? 1 : -1) * flick * 0.038;
      }
      syncCritterTransform(s, 1 - alertPerk * 0.4, 1 + alertPerk, alertTilt);
    }

    for (const h of this.hedgehogs) {
      // Hedgehogs stay active at dusk and night as cozy forest/edge foragers
      tickCritterCommon(h, dt, 1);

      const inView =
        h.alpha > 0.02 &&
        h.x >= minX &&
        h.x <= maxX &&
        h.y >= minY &&
        h.y <= maxY;

      if (!inView) {
        h.sprite.visible = false;
        h.shadow.visible = false;
        continue;
      }

      h.sprite.visible = true;
      h.shadow.visible = true;

      this.updateHedgehog(h, dt, focus, daylight, time);
      const waddleRock =
        h.state === 'waddle' ? Math.sin(h.waddlePhase * Math.PI * 0.5) * 0.035 : 0;
      const sniffBob =
        h.state === 'idle' ? Math.sin(h.idlePhase * 3.8) * 0.018 : 0;
      syncCritterTransform(h, 1 + sniffBob * 0.5, 1 - sniffBob, waddleRock);
    }
  }

  private updateSquirrel(
    s: SquirrelCritter,
    dt: number,
    focus: WildlifeFocus,
    daylight: number,
    time: number
  ): void {
    const isMoving = s.state === 'scurry';
    const isResting = s.state === 'idle' || s.sheltered;
    const perc = updateCritterBrainAndWind(
      s,
      dt,
      time,
      this.rng,
      focus,
      isMoving,
      isResting,
      false,
      this.critters
    );
    if (perc.gustAlert && s.state === 'idle' && s.fleeCooldown <= 0) {
      s.state = 'alert';
      s.stateTimer = this.rng.range(0.9, 1.5);
      s.sprite.texture = this.frames.squirrel.alert;
    }

    const calmSitting = focus.sitting && focus.chillFactor > 0.72;
    const nearThreat = isNearThreatMemory(s);
    const threatClose = perc.playerDist < perc.effectiveAlertRadius || nearThreat;
    const immediatePanic =
      perc.playerDist < perc.effectiveFleeRadius * 0.74 ||
      (s.brain.drives.fear >= 0.72 && threatClose);

    if (immediatePanic && s.fleeCooldown <= 0 && s.state !== 'scurry') {
      if (this.fleeSquirrel(s, focus, true)) return;
    }

    if (
      !calmSitting &&
      s.brain.drives.fear >= 0.32 &&
      s.state === 'idle' &&
      s.fleeCooldown <= 0
    ) {
      s.brain.intention = 'alert';
      s.facingLeft = focus.x < s.x;
      s.state = 'alert';
      s.stateTimer = this.rng.range(0.65, 1.3);
      s.sprite.texture = this.frames.squirrel.alert;
      return;
    }

    if (s.state === 'scurry') {
      s.u += dt / s.moveDuration;
      if (s.rustleCooldown <= 0) {
        s.rustleCooldown = 0.28;
        this.callbacks.onRustleFoliage?.(s.x, s.y, 0.22 * Math.pow(s.sizeScale, 0.9), true);
      }

      const isPerchTransition = s.startPerchZ > 0.1 || s.targetPerchZ > 0.1;
      let finished = false;
      if (isPerchTransition) {
        s.scurryPhase += dt * 11 * s.cadenceScale;
        if (s.u >= 1) {
          s.x = s.tx;
          s.y = s.ty;
          s.perchZ = s.targetPerchZ;
          finished = true;
        } else {
          const t = s.u;
          s.x = s.sx + (s.tx - s.sx) * t;
          s.y = s.sy + (s.ty - s.sy) * t;
          s.perchZ = lerp(s.startPerchZ, s.targetPerchZ, t);
        }
      } else {
        const moveSpeed = (s.briskMove ? 205 : 135) * s.speedScale;
        const isFlee = s.briskMove || s.brain.intention === 'flee';
        const step = stepSteeringLocomotion(s, dt, this.world, this.rng, {
          maxSpeed: moveSpeed,
          seekTarget: s.brain.steerTarget,
          seekWeight: isFlee ? 1.1 : 1.45,
          arriveRadius: 16,
          evadeFocus:
            s.brain.drives.fear > 0.25 || isFlee
              ? { x: focus.x, y: focus.y, vx: focus.vx ?? 0, vy: focus.vy ?? 0 }
              : null,
          evadeRadius: perc.effectiveFleeRadius * 1.25,
          evadeWeight: isFlee ? 2.4 : 1.4,
          wanderWeight: isFlee ? 0.22 : 0.42,
          separationRadius: 32,
          separationWeight: 1.3,
          cohesionWeight: isFlee ? 0.35 : 0.9,
          homeWeight: isFlee ? 0 : 0.55,
          neighbors: this.critters,
          isValidPos: (x, y) => isLandWithinMargin(this.world, x, y, 50) && biomeWeightsAt(x, y).woods >= 0.34,
        });
        syncFacingFromVelocity(s, 6);
        const actualSpeed = Math.hypot(s.vx, s.vy);
        s.scurryPhase += dt * clamp(actualSpeed / 11, 5, 16) * s.cadenceScale;
        finished = step.arrived || step.stalled || s.u >= 1;
      }

      if (finished) {
        s.vx = 0;
        s.vy = 0;
        s.brain.steerTarget = null;
        s.hopZ = 0;
        s.perchZ = s.targetPerchZ;
        s.landSquash = 0.1 * clamp(Math.pow(s.sizeScale, 0.55), 0.78, 1.24);
        if (s.perchZ <= 0.1) {
          this.callbacks.onRustleFoliage?.(s.x, s.y, 0.28 * Math.pow(s.sizeScale, 0.9), true);
          if (s.sizeScale >= 0.88) {
            this.callbacks.onStepPrint?.(s.x, s.y, Math.atan2(s.ty - s.sy, s.tx - s.sx), s.sizeScale);
          }
        }
        s.state = 'alert';
        s.stateTimer = s.perchZ > 2 ? this.rng.range(1.2, 2.4) : this.rng.range(0.9, 2.0);
        s.sprite.texture = this.frames.squirrel.alert;
        if (calmSitting && perc.playerDist < 120) {
          s.facingLeft = focus.x < s.x;
        }
      } else {
        const strideIdx = Math.floor(s.scurryPhase) % 2;
        s.sprite.texture =
          strideIdx === 0
            ? this.frames.squirrel['scurry-1']
            : this.frames.squirrel['scurry-2'];
        s.hopZ = Math.abs(Math.sin(s.scurryPhase * Math.PI * 0.5)) * 4 * s.hopScale;
      }
      return;
    }

    if (s.followDelay >= 0) {
      s.followDelay -= dt;
      if (s.followDelay <= 0) {
        s.followDelay = -1;
        if (s.fleeCooldown <= 0) {
          if (s.mentor && s.mentor.fleeCooldown > 0.4) {
            if (this.fleeSquirrel(s, { x: s.mentor.sx, y: s.mentor.sy }, false)) return;
          }
          const spot = s.mentor
            ? pickTrailingSpot(
                s.mentor,
                this.rng,
                this.world,
                (x, y) => isWalkable(this.world, x, y) && biomeWeightsAt(x, y).woods >= 0.34
              )
            : null;
          if (spot) {
            this.startScurry(s, spot, false);
            return;
          }
        }
      }
    } else if (
      s.mentor &&
      s.fleeCooldown <= 0 &&
      Math.hypot(s.x - s.mentor.x, s.y - s.mentor.y) > 78
    ) {
      s.followDelay = this.rng.range(0.14, 0.32);
    }

    if (s.sheltered) return;
    stepIdleLook(s, dt, this.rng, 1.5, 3.6);

    s.stateTimer -= dt;
    if (s.stateTimer <= 0) {
      const localTrees = queryLocalAnchors(s.x, s.y, this.treeAnchors, 200);
      const intention = selectUtilityIntention(
        s.brain,
        {
          hasForageSpot: localTrees.length > 0 || this.coverAnchors.length > 0,
          hasCoverSpot: this.coverAnchors.length > 0,
          hasBaskSpot: false,
          hasPeerNearby: perc.nearestPeerDist < 88,
          hasMentor: Boolean(s.mentor),
          mentorDist: s.mentor ? Math.hypot(s.x - s.mentor.x, s.y - s.mentor.y) : 0,
          playerDist: perc.playerDist,
          calmSitting,
          daylightFactor: daylight,
          sheltered: s.sheltered,
          perchZ: s.perchZ,
          nearThreat,
        },
        this.rng
      );

      if (intention === 'flee' && s.fleeCooldown <= 0) {
        if (this.fleeSquirrel(s, focus, true)) return;
      }

      if (intention === 'alert') {
        s.facingLeft = focus.x < s.x;
        s.state = 'alert';
        s.stateTimer = this.rng.range(0.75, 1.45);
        s.sprite.texture = this.frames.squirrel.alert;
        return;
      }

      if (intention === 'curious') {
        const pool = this.rng.chance(0.6) ? this.treeAnchors : this.coverAnchors;
        const target = this.pickTarget(
          s,
          'curious',
          36,
          86,
          pool,
          focus,
          s.brain.temperament.calmApproachDist
        );
        if (target) {
          this.startScurry(s, target, false);
          return;
        }
      }

      if (intention === 'social' && s.perchZ <= 0.1) {
        const peer = tryPeerInteraction(s, this.critters, this.rng, 85);
        if (peer) {
          s.state = 'alert';
          s.stateTimer = this.rng.range(1.1, 1.9);
          s.sprite.texture = this.frames.squirrel.alert;
          if (peer.state === 'idle') {
            peer.state = 'alert';
            peer.stateTimer = this.rng.range(1.1, 1.9);
            peer.sprite.texture = this.frames.squirrel.alert;
          }
          return;
        }
      }

      if (s.perchZ <= 0.1 && (intention === 'rest' || this.rng.chance(0.18))) {
        const nearTree = findNearestAnchor(s.x, s.y, this.treeAnchors, 48);
        if (nearTree && nearTree.trunkPerchZ > 10) {
          this.startScurry(
            s,
            { x: nearTree.treeX + (this.rng.chance(0.5) ? 6 : -6), y: nearTree.treeY + 3 },
            false,
            nearTree
          );
          return;
        }
      }

      if (s.perchZ <= 0.1 && intention === 'rest') {
        s.state = 'idle';
        s.stateTimer = this.rng.range(1.2, 2.4);
        s.sprite.texture = this.frames.squirrel.idle;
        return;
      }

      const pool = this.rng.chance(0.7) ? this.treeAnchors : this.coverAnchors;
      const target = this.pickTarget(s, intention, 45, 115, pool, focus);
      if (target) {
        this.startScurry(s, target, false);
      } else {
        s.state = 'idle';
        s.stateTimer = this.rng.range(1.1, 2.4);
        s.sprite.texture = this.frames.squirrel.idle;
      }
    }
  }

  private updateHedgehog(
    h: HedgehogCritter,
    dt: number,
    focus: WildlifeFocus,
    daylight: number,
    time: number
  ): void {
    const isMoving = h.state === 'waddle';
    const isResting = h.state === 'idle' || h.state === 'curl';
    const perc = updateCritterBrainAndWind(
      h,
      dt,
      time,
      this.rng,
      focus,
      isMoving,
      isResting,
      false,
      this.critters
    );
    if (perc.gustAlert && h.state === 'idle' && h.fleeCooldown <= 0) {
      h.stateTimer = Math.min(h.stateTimer, 0.8);
    }

    const calmSitting = focus.sitting && focus.chillFactor > 0.72;
    const nearThreat = isNearThreatMemory(h);
    const threatClose = perc.playerDist < perc.effectiveAlertRadius || nearThreat;
    const immediateCurl =
      perc.playerDist < perc.effectiveFleeRadius * 0.75 ||
      (h.brain.drives.fear >= 0.68 && threatClose);

    if (immediateCurl && h.fleeCooldown <= 0 && h.state !== 'curl') {
      this.curlHedgehog(h, focus, true);
      return;
    }

    if (h.state === 'curl') {
      if (perc.playerDist >= perc.effectiveFleeRadius * 1.15 && h.brain.drives.fear < 0.48) {
        h.stateTimer -= dt;
      }
      if (h.stateTimer <= 0) {
        h.state = 'idle';
        h.stateTimer = this.rng.range(1.0, 2.2);
        h.sprite.texture = this.frames.hedgehog.idle;
      }
      return;
    }

    if (h.state === 'waddle') {
      h.u += dt / h.moveDuration;
      const moveSpeed = 44 * h.speedScale;
      const step = stepSteeringLocomotion(h, dt, this.world, this.rng, {
        maxSpeed: moveSpeed,
        seekTarget: h.brain.steerTarget,
        seekWeight: 1.4,
        arriveRadius: 14,
        evadeFocus:
          h.brain.drives.fear > 0.25
            ? { x: focus.x, y: focus.y, vx: focus.vx ?? 0, vy: focus.vy ?? 0 }
            : null,
        evadeRadius: perc.effectiveFleeRadius * 1.2,
        evadeWeight: 1.6,
        wanderWeight: 0.42,
        separationRadius: 30,
        separationWeight: 1.3,
        cohesionWeight: 0.9,
        homeWeight: 0.6,
        neighbors: this.critters,
        isValidPos: (x, y) => isLandWithinMargin(this.world, x, y, 50) && biomeWeightsAt(x, y).woods >= 0.22,
      });
      syncFacingFromVelocity(h, 4);
      const actualSpeed = Math.hypot(h.vx, h.vy);
      h.waddlePhase += dt * clamp(actualSpeed / 5.8, 3.5, 9) * h.cadenceScale;
      if (h.rustleCooldown <= 0) {
        h.rustleCooldown = 0.36;
        this.callbacks.onRustleFoliage?.(h.x, h.y, 0.16 * Math.pow(h.sizeScale, 0.9), true);
      }
      if (step.arrived || step.stalled || h.u >= 1) {
        h.vx = 0;
        h.vy = 0;
        h.brain.steerTarget = null;
        h.hopZ = 0;
        if (h.sizeScale >= 0.88) {
          this.callbacks.onStepPrint?.(h.x, h.y, Math.atan2(h.ty - h.sy, h.tx - h.sx), h.sizeScale);
        }
        h.state = 'idle';
        h.stateTimer = this.rng.range(1.6, 3.6);
        h.sprite.texture = this.frames.hedgehog.idle;
        if (calmSitting && perc.playerDist < 110) {
          h.facingLeft = focus.x < h.x;
        }
      } else {
        const strideIdx = Math.floor(h.waddlePhase) % 2;
        h.sprite.texture =
          strideIdx === 0
            ? this.frames.hedgehog['waddle-1']
            : this.frames.hedgehog['waddle-2'];
      }
      return;
    }

    if (h.followDelay >= 0) {
      h.followDelay -= dt;
      if (h.followDelay <= 0) {
        h.followDelay = -1;
        const spot = h.mentor
          ? pickTrailingSpot(
              h.mentor,
              this.rng,
              this.world,
              (x, y) => isWalkable(this.world, x, y) && biomeWeightsAt(x, y).woods >= 0.22
            )
          : null;
        if (spot) {
          this.startWaddle(h, spot);
          return;
        }
      }
    } else if (
      h.mentor &&
      h.fleeCooldown <= 0 &&
      Math.hypot(h.x - h.mentor.x, h.y - h.mentor.y) > 68
    ) {
      h.followDelay = this.rng.range(0.18, 0.42);
    }

    stepIdleLook(h, dt, this.rng, 1.8, 4.2);

    h.stateTimer -= dt;
    if (h.stateTimer <= 0) {
      const pool = this.hedgehogAnchors.length > 0 ? this.hedgehogAnchors : this.coverAnchors;
      const intention = selectUtilityIntention(
        h.brain,
        {
          hasForageSpot: pool.length > 0,
          hasCoverSpot: this.coverAnchors.length > 0,
          hasBaskSpot: false,
          hasPeerNearby: perc.nearestPeerDist < 75,
          hasMentor: Boolean(h.mentor),
          mentorDist: h.mentor ? Math.hypot(h.x - h.mentor.x, h.y - h.mentor.y) : 0,
          playerDist: perc.playerDist,
          calmSitting,
          daylightFactor: daylight,
          sheltered: h.sheltered,
          perchZ: h.perchZ,
          nearThreat,
        },
        this.rng
      );

      if (intention === 'flee' && h.fleeCooldown <= 0) {
        this.curlHedgehog(h, focus, true);
        return;
      }

      if (intention === 'curious') {
        const target = this.pickTarget(
          h,
          'curious',
          30,
          74,
          pool,
          focus,
          h.brain.temperament.calmApproachDist
        );
        if (target) {
          this.startWaddle(h, target);
          return;
        }
      }

      if (intention === 'social') {
        const peer = tryPeerInteraction(h, this.critters, this.rng, 72);
        if (peer) {
          h.state = 'idle';
          h.stateTimer = this.rng.range(1.4, 2.6);
          h.sprite.texture = this.frames.hedgehog.idle;
          return;
        }
      }

      if (intention === 'rest') {
        h.state = 'idle';
        h.stateTimer = this.rng.range(1.6, 3.2);
        h.sprite.texture = this.frames.hedgehog.idle;
        return;
      }

      const target = this.pickTarget(h, intention, 36, 92, pool, focus);
      if (target) {
        this.startWaddle(h, target);
      } else {
        h.state = 'idle';
        h.stateTimer = this.rng.range(1.6, 3.2);
        h.sprite.texture = this.frames.hedgehog.idle;
      }
    }
  }

  getSnapshot(): WoodsAnimalSnapshot {
    let visible = 0;
    for (const c of this.critters) {
      if (c.sprite.visible) visible++;
    }
    return {
      total: this.critters.length,
      visible,
      squirrels: this.squirrels.length,
      hedgehogs: this.hedgehogs.length,
      sizes: {
        squirrel: collectRoundedSizes(this.squirrels),
        hedgehog: collectRoundedSizes(this.hedgehogs),
      },
    };
  }

  getAiSummary() {
    return summarizeCritterBrains(this.critters);
  }
}
