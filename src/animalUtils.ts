/// <reference types="vite/client" />
import { Assets, Container, Graphics, Sprite, Texture } from 'pixi.js';
import { Rng, clamp } from './rng.ts';
import { sampleGust } from './wind.ts';
import { biomeWeightsAt, isWalkable } from './world.ts';
import type { RegionKind, Vec2, World } from './types.ts';
import type { WildlifeFocus } from './wildlife.ts';
import {
  type CritterBrain,
  type CritterIntention,
  type StimulusInput,
  createCritterBrain,
  injectBrainDisturbance,
  isLandWithinMargin,
  pickSteeredDestination,
  queryLocalAnchors,
  stepBrainPerception,
} from './animalAI.ts';

const ANIMAL_FRAME_URLS = import.meta.glob<string>(
  '../assets/sprites/animals/*/*.png',
  { eager: true, query: '?url', import: 'default' }
);

function animalFrameUrl(species: string, name: string): string {
  const key = `../assets/sprites/animals/${species}/${name}.png`;
  const url = ANIMAL_FRAME_URLS[key];
  if (!url) {
    throw new Error(`Missing animal sprite asset: ${key}`);
  }
  return url;
}

/** Load all named PNG frames for a species under `assets/sprites/animals/<species>/`. */
export async function loadSpeciesFrames<T extends readonly string[]>(
  species: string,
  names: T
): Promise<Record<T[number], Texture>> {
  const loaded = await Promise.all(
    names.map((n) => Assets.load<Texture>(animalFrameUrl(species, n)))
  );
  const out = {} as Record<T[number], Texture>;
  names.forEach((name, i) => {
    out[name as T[number]] = loaded[i];
  });
  return out;
}

export type LifeStage = 'young' | 'adult' | 'large';

export interface CohortSpec {
  stage: LifeStage;
  weight: number;
  median: number;
  sigma: number;
}

export interface SpeciesSizeProfile {
  cohorts: readonly CohortSpec[];
  minScale: number;
  maxScale: number;
  girthAllometry: number;
  aspectSigma: number;
}

export interface AnimalVariation {
  sizeScale: number;
  lifeStage: LifeStage;
  scaleX: number;
  scaleY: number;
  cadenceScale: number;
  speedScale: number;
  hopScale: number;
  pitchScale: number;
}

/** Deterministic Box-Muller Gaussian sample using a seeded `Rng`. */
export function sampleGaussian(rng: Rng, mean = 0, stdDev = 1): number {
  const u1 = Math.max(1e-7, rng.next());
  const u2 = rng.next();
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return mean + z * stdDev;
}

/** Right-skewed positive log-normal sample bounded to `[min, max]`. */
export function sampleLogNormal(
  rng: Rng,
  median: number,
  sigma: number,
  min: number,
  max: number
): number {
  const z = sampleGaussian(rng, 0, 1);
  return clamp(median * Math.exp(z * sigma), min, max);
}

/**
 * Stratified shuffled cohort sampler ensuring even small populations
 * (e.g., 11 mice or 15 ducks) reflect natural age/size cohort ratios.
 */
export function createCohortSampler(
  cohorts: readonly CohortSpec[],
  rng: Rng,
  deckSize = 12
): () => CohortSpec {
  const totalWeight = cohorts.reduce((sum, c) => sum + c.weight, 0);
  const baseCounts = cohorts.map((c) => Math.max(1, Math.round((c.weight / totalWeight) * deckSize)));
  let bag: CohortSpec[] = [];

  const refill = (): void => {
    bag = [];
    cohorts.forEach((c, idx) => {
      for (let i = 0; i < baseCounts[idx]; i++) {
        bag.push(c);
      }
    });
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      const tmp = bag[i];
      bag[i] = bag[j];
      bag[j] = tmp;
    }
  };

  return () => {
    if (bag.length === 0) refill();
    return bag.pop()!;
  };
}

/**
 * Sample biologically grounded intraspecific size, subtle allometric shape ratio,
 * and coupled biomechanical/bioacoustic scaling factors for an individual critter.
 */
export function sampleAnimalVariation(
  rng: Rng,
  profile: SpeciesSizeProfile,
  cohort: CohortSpec,
  habitatWeight = 0.65
): AnimalVariation {
  // Subtle ecogeographic condition adjustment (+/- 3.5%) in richer core biome habitat
  const habitatFactor = clamp(1 + (habitatWeight - 0.65) * 0.1, 0.965, 1.035);
  const sizeScale = sampleLogNormal(
    rng,
    cohort.median * habitatFactor,
    cohort.sigma,
    profile.minScale,
    profile.maxScale
  );

  // Positive girth allometry + slight individual plumpness/sleekness noise (area-preserving)
  const girthNoise = sampleGaussian(rng, 0, profile.aspectSigma);
  const aspectRatio = clamp(
    1 + (sizeScale - 1) * profile.girthAllometry + girthNoise,
    0.94,
    1.07
  );
  const sqrtAspect = Math.sqrt(aspectRatio);

  return {
    sizeScale,
    lifeStage: cohort.stage,
    scaleX: sizeScale * sqrtAspect,
    scaleY: sizeScale / sqrtAspect,
    // Pendulum stride frequency scales inversely ~ S^-0.45; absolute speed ~ S^0.26
    cadenceScale: Math.pow(sizeScale, -0.45),
    speedScale: Math.pow(sizeScale, 0.26),
    hopScale: Math.pow(sizeScale, 0.75),
    // Vocal tract acoustic resonance scales inversely with linear body size
    pitchScale: Math.pow(sizeScale, -0.38),
  };
}

export interface TargetBias {
  awayFrom?: Vec2;
  toward?: Vec2;
  idealApproachDist?: number;
}

export interface BaseCritter {
  species: string;
  sprite: Sprite;
  shadow: Graphics;
  baseScale: number;
  baseScaleX: number;
  baseScaleY: number;
  sizeScale: number;
  lifeStage: LifeStage;
  cadenceScale: number;
  speedScale: number;
  hopScale: number;
  pitchScale: number;
  mentor: BaseCritter | null;
  brain: CritterBrain;
  vx: number;
  vy: number;
  idlePhase: number;
  idlePeekTimer: number;
  rustleCooldown: number;
  followDelay: number;
  curiousCooldown: number;
  socialCooldown: number;
  gustTimer: number;
  gustLean: number;
  sheltered: boolean;
  perchZ: number;
  startPerchZ: number;
  targetPerchZ: number;
  zOverride: number | null;
  x: number;
  y: number;
  homeX: number;
  homeY: number;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  hopZ: number;
  facingLeft: boolean;
  u: number;
  moveDuration: number;
  stateTimer: number;
  landSquash: number;
  fleeCooldown: number;
  alpha: number;
}

/**
 * Bridson-style Poisson disk sampling across walkable points in a target biome,
 * guaranteeing natural blue-noise spacing without artificial clumping.
 */
export function generatePoissonBiomePoints(
  world: World,
  rng: Rng,
  minRadius: number,
  region: RegionKind,
  minWeight: number,
  seedCandidates: Vec2[]
): Vec2[] {
  const cellSize = minRadius / Math.SQRT2;
  const cols = Math.ceil(world.W / cellSize);
  const rows = Math.ceil(world.H / cellSize);
  const grid = new Int32Array(cols * rows).fill(-1);
  const points: Vec2[] = [];
  const active: Vec2[] = [];

  const isValidPoint = (x: number, y: number): boolean => {
    if (x < 60 || x > world.W - 60 || y < 60 || y > world.H - 60) return false;
    if (!isWalkable(world, x, y)) return false;
    if (biomeWeightsAt(x, y)[region] < minWeight) return false;

    const gx = Math.floor(x / cellSize);
    const gy = Math.floor(y / cellSize);
    const x0 = Math.max(0, gx - 2);
    const x1 = Math.min(cols - 1, gx + 2);
    const y0 = Math.max(0, gy - 2);
    const y1 = Math.min(rows - 1, gy + 2);

    const minSq = minRadius * minRadius;
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const idx = grid[cy * cols + cx];
        if (idx === -1) continue;
        const p = points[idx];
        const dx = p.x - x;
        const dy = p.y - y;
        if (dx * dx + dy * dy < minSq) return false;
      }
    }
    return true;
  };

  const addPoint = (x: number, y: number): void => {
    const pt = { x, y };
    const idx = points.length;
    points.push(pt);
    active.push(pt);
    grid[Math.floor(y / cellSize) * cols + Math.floor(x / cellSize)] = idx;
  };

  for (let i = 0; i < seedCandidates.length && active.length < 18; i++) {
    const base =
      i === 0
        ? seedCandidates[0]
        : seedCandidates[Math.floor(rng.range(0, seedCandidates.length))];
    const ang = rng.range(0, Math.PI * 2);
    const dist = rng.range(18, 48);
    const sx = base.x + Math.cos(ang) * dist;
    const sy = base.y + Math.sin(ang) * dist;
    if (isValidPoint(sx, sy)) {
      addPoint(sx, sy);
    }
  }

  while (active.length > 0) {
    const activeIdx = Math.floor(rng.range(0, active.length));
    const center = active[activeIdx];
    let found = false;

    for (let k = 0; k < 24; k++) {
      const ang = rng.range(0, Math.PI * 2);
      const r = rng.range(minRadius, minRadius * 2);
      const cx = center.x + Math.cos(ang) * r;
      const cy = center.y + Math.sin(ang) * r;
      if (isValidPoint(cx, cy)) {
        addPoint(cx, cy);
        found = true;
        break;
      }
    }

    if (!found) {
      active.splice(activeIdx, 1);
    }
  }

  return points;
}

/** Score a candidate target position considering mentor bond, spacing, flee, and Chill Mode curiosity. */
export function scoreSocialCandidate(
  c: BaseCritter,
  cx: number,
  cy: number,
  others: readonly BaseCritter[],
  bias?: TargetBias
): number {
  let score = 0;

  if (c.mentor) {
    const dMentor = Math.hypot(cx - c.mentor.x, cy - c.mentor.y);
    const idealGap = 42 * c.mentor.sizeScale;
    score -= Math.abs(dMentor - idealGap) * 1.45;
    if (dMentor < 24) score -= 180;
    if (dMentor > 130) score -= 120;
    score -= Math.hypot(cx - c.homeX, cy - c.homeY) * 0.12;
  } else {
    score -= Math.hypot(cx - c.homeX, cy - c.homeY) * 0.45;
  }

  for (const other of others) {
    if (other === c || other === c.mentor) continue;
    const dOther = Math.hypot(cx - other.x, cy - other.y);
    if (dOther < 26) {
      score -= 220;
    } else if (other.species === c.species && other.mentor !== c && dOther < 115) {
      score -= 95;
    }
  }

  if (bias?.awayFrom) {
    score += Math.hypot(cx - bias.awayFrom.x, cy - bias.awayFrom.y) * 1.6;
  }
  if (bias?.toward) {
    const dToward = Math.hypot(cx - bias.toward.x, cy - bias.toward.y);
    const ideal = bias.idealApproachDist ?? 68;
    score -= Math.abs(dToward - ideal) * 1.85;
    if (dToward < 42) score -= 240;
  }

  return score;
}

/** Pick a walkable destination within `region`, preferring anchors in `pool` and social/approach/flee biases. */
export function pickBiomeWalkableTarget(
  world: World,
  rng: Rng,
  c: BaseCritter,
  minDist: number,
  maxDist: number,
  pool: Vec2[],
  region: RegionKind,
  minWeight: number,
  others: readonly BaseCritter[],
  bias?: Vec2 | TargetBias
): Vec2 | null {
  const targetBias: TargetBias | undefined =
    bias && ('x' in bias ? { awayFrom: bias } : bias);
  let best: Vec2 | null = null;
  let bestScore = -Infinity;

  for (let i = 0; i < 16; i++) {
    let cx: number;
    let cy: number;
    if (c.mentor && !targetBias?.awayFrom && !targetBias?.toward && i < 6) {
      const ang = rng.range(0, Math.PI * 2);
      const r = rng.range(26, 62);
      cx = c.mentor.x + Math.cos(ang) * r;
      cy = c.mentor.y + Math.sin(ang) * r;
    } else if (targetBias?.toward && i < 6) {
      const ang = rng.range(0, Math.PI * 2);
      const ideal = targetBias.idealApproachDist ?? 68;
      const r = rng.range(ideal * 0.78, ideal * 1.25);
      cx = targetBias.toward.x + Math.cos(ang) * r;
      cy = targetBias.toward.y + Math.sin(ang) * r;
    } else if (pool.length > 0 && i < 6) {
      const anchor = pool[Math.floor(rng.range(0, pool.length))];
      const ang = rng.range(0, Math.PI * 2);
      const r = rng.range(14, 48);
      cx = anchor.x + Math.cos(ang) * r;
      cy = anchor.y + Math.sin(ang) * r;
    } else {
      const ang = rng.range(0, Math.PI * 2);
      const r = rng.range(minDist, maxDist);
      cx = c.x + Math.cos(ang) * r;
      cy = c.y + Math.sin(ang) * r;
    }

    cx = clamp(cx, 50, world.W - 50);
    cy = clamp(cy, 50, world.H - 50);
    const d = Math.hypot(cx - c.x, cy - c.y);
    if (d < minDist * 0.6 || d > maxDist * 1.35) continue;
    if (!isWalkable(world, cx, cy)) continue;
    if (biomeWeightsAt(cx, cy)[region] < minWeight) continue;

    const score = scoreSocialCandidate(c, cx, cy, others, targetBias);
    if (score > bestScore) {
      bestScore = score;
      best = { x: cx, y: cy };
    }
  }

  return best;
}

/** Find a valid nearby companion spawn site around `anchor` within `[minGap, maxGap]`. */
export function findCompanionSite(
  world: World,
  rng: Rng,
  anchor: Vec2,
  isValid: (x: number, y: number) => boolean,
  minGap = 28,
  maxGap = 56
): Vec2 | null {
  for (let i = 0; i < 14; i++) {
    const ang = rng.range(0, Math.PI * 2);
    const r = rng.range(minGap, maxGap);
    const x = clamp(anchor.x + Math.cos(ang) * r, 60, world.W - 60);
    const y = clamp(anchor.y + Math.sin(ang) * r, 60, world.H - 60);
    if (isValid(x, y)) return { x, y };
  }
  return null;
}

/** Compute a natural trailing spot behind a moving mentor (for duckling lines & family pairs). */
export function pickTrailingSpot(
  mentor: BaseCritter,
  rng: Rng,
  world: World,
  isValid: (x: number, y: number) => boolean,
  gapMin = 28,
  gapMax = 48
): Vec2 | null {
  const dx = mentor.tx - mentor.sx;
  const dy = mentor.ty - mentor.sy;
  const len = Math.hypot(dx, dy);
  const hx = len > 4 ? dx / len : mentor.facingLeft ? -1 : 1;
  const hy = len > 4 ? dy / len : 0;
  const px = -hy;
  const py = hx;

  for (let i = 0; i < 8; i++) {
    const back = rng.range(gapMin, gapMax) * mentor.sizeScale;
    const side = rng.range(-18, 18);
    const x = clamp(mentor.x - hx * back + px * side, 60, world.W - 60);
    const y = clamp(mentor.y - hy * back + py * side, 60, world.H - 60);
    if (isValid(x, y)) return { x, y };
  }
  return null;
}

/** Advance common per-frame timers, alpha fade, and idle breathing phase. */
export function tickCritterCommon(c: BaseCritter, dt: number, targetAlpha: number): void {
  c.fleeCooldown = Math.max(0, c.fleeCooldown - dt);
  c.rustleCooldown = Math.max(0, c.rustleCooldown - dt);
  c.curiousCooldown = Math.max(0, c.curiousCooldown - dt);
  c.socialCooldown = Math.max(0, c.socialCooldown - dt);
  c.gustTimer = Math.max(0, c.gustTimer - dt);
  c.landSquash = Math.max(0, c.landSquash - dt * 4.5);
  c.alpha += (targetAlpha - c.alpha) * Math.min(1, dt * 3);
  c.idlePhase += dt * (2.6 * c.cadenceScale);
}

/** Update subtle wind-gust sway and occasional gust-alert reaction for visible critters. */
export function stepWindReaction(
  c: BaseCritter,
  dt: number,
  t: number,
  rng: Rng
): boolean {
  const g = sampleGust(c.x, c.y, t);
  c.gustLean += (g.sway - c.gustLean) * Math.min(1, dt * 5);
  if (g.intensity > 0.72 && c.gustTimer <= 0 && c.hopZ <= 0.1) {
    c.gustTimer = rng.range(5.5, 10.5);
    return rng.chance(0.45);
  }
  return false;
}

/** Find the closest anchor point to `(x, y)` within `maxDist`, or null if none exist. */
export function findNearestAnchor<T extends Vec2>(
  x: number,
  y: number,
  pool: readonly T[],
  maxDist = Infinity
): T | null {
  let best: T | null = null;
  let bestSq = maxDist * maxDist;
  for (let i = 0; i < pool.length; i++) {
    const cand = pool[i];
    const dx = cand.x - x;
    const dy = cand.y - y;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestSq) {
      bestSq = dSq;
      best = cand;
    }
  }
  return best;
}

/** Schedule bonded companions to trail behind their mentor immediately as it moves. */
export function notifyMentorMoved<T extends BaseCritter>(
  mentor: T,
  critters: readonly T[],
  rng: Rng,
  minDelay = 0.08,
  maxDelay = 0.22
): void {
  for (const other of critters) {
    if (other.mentor !== mentor || other.fleeCooldown > 0 || other.followDelay >= 0) continue;
    other.followDelay = rng.range(minDelay, maxDelay);
  }
}

/** Pair two calm, nearby same-species critters for a brief social acknowledgement. */
export function tryPeerInteraction<T extends BaseCritter>(
  c: T,
  critters: readonly T[],
  rng: Rng,
  maxDist = 82
): T | null {
  if (c.socialCooldown > 0 || c.fleeCooldown > 0 || c.hopZ > 0.1 || c.alpha < 0.6) {
    return null;
  }
  const maxSq = maxDist * maxDist;
  const minSq = 18 * 18;
  for (const other of critters) {
    if (
      other === c ||
      other.species !== c.species ||
      other.alpha < 0.6 ||
      other.hopZ > 0.1 ||
      other.fleeCooldown > 0 ||
      other.socialCooldown > 0
    ) {
      continue;
    }
    const dx = other.x - c.x;
    const dy = other.y - c.y;
    const dSq = dx * dx + dy * dy;
    if (dSq < minSq || dSq > maxSq) continue;

    c.facingLeft = dx < 0;
    other.facingLeft = dx > 0;
    const cd = rng.range(7.5, 14.5);
    c.socialCooldown = cd;
    other.socialCooldown = cd;
    return other;
  }
  return null;
}

/** Occasional curious head-turn during stationary idle/foraging pauses. */
export function stepIdleLook(
  c: BaseCritter,
  dt: number,
  rng: Rng,
  minInterval = 1.6,
  maxInterval = 3.8
): void {
  c.idlePeekTimer -= dt;
  if (c.idlePeekTimer <= 0) {
    c.idlePeekTimer = rng.range(minInterval, maxInterval);
    c.facingLeft = !c.facingLeft;
  }
}

/** Propagate a localized startle cascade to bonded companions and nearby same-system critters. */
export function triggerStartleCascade<T extends BaseCritter>(
  source: T,
  critters: readonly T[],
  radius: number,
  rng: Rng,
  onReact: (nearby: T, delay: number, isCompanion: boolean) => void
): void {
  for (const other of critters) {
    if (other === source || other.alpha < 0.15) continue;
    const isCompanion = other.mentor === source || source.mentor === other;
    const maxDist = isCompanion ? radius * 1.45 : radius;
    const d = Math.hypot(other.x - source.x, other.y - source.y);
    if (d > maxDist) continue;
    if (!isCompanion && (other.fleeCooldown > 0 || !rng.chance(0.62))) continue;
    const delay = isCompanion ? rng.range(0.06, 0.16) : rng.range(0.1, 0.28);
    onReact(other, delay, isCompanion);
  }
}

const NEUTRAL_VARIATION: AnimalVariation = {
  sizeScale: 1,
  lifeStage: 'adult',
  scaleX: 1,
  scaleY: 1,
  cadenceScale: 1,
  speedScale: 1,
  hopScale: 1,
  pitchScale: 1,
};

/** Create the PixiJS Sprite and size-coupled ground shadow for a roaming critter. */
export function createCritterDisplay(
  idleTex: Texture,
  targetHeight: number,
  shadowRadii: readonly [number, number],
  pt: Vec2,
  facingLeft: boolean,
  propsContainer: Container,
  variation: AnimalVariation = NEUTRAL_VARIATION
): {
  sprite: Sprite;
  shadow: Graphics;
  baseScale: number;
  baseScaleX: number;
  baseScaleY: number;
} {
  const unitScale = targetHeight / idleTex.height;
  const baseScale = unitScale * variation.sizeScale;
  const baseScaleX = unitScale * variation.scaleX;
  const baseScaleY = unitScale * variation.scaleY;
  const rx = shadowRadii[0] * variation.scaleX;
  const ry = shadowRadii[1] * variation.sizeScale;

  const shadow = new Graphics()
    .ellipse(0, 0, rx, ry)
    .fill({ color: 0x454a28, alpha: 0.32 });
  shadow.position.set(pt.x, pt.y - 2 * variation.sizeScale);
  shadow.zIndex = pt.y - 0.5;

  const sprite = new Sprite(idleTex);
  sprite.anchor.set(0.5, 1);
  sprite.scale.set((facingLeft ? -1 : 1) * baseScaleX, baseScaleY);
  sprite.position.set(pt.x, pt.y);
  sprite.zIndex = pt.y;

  propsContainer.addChild(shadow);
  propsContainer.addChild(sprite);

  return { sprite, shadow, baseScale, baseScaleX, baseScaleY };
}

/** Create a fully initialized `BaseCritter` display + biomechanical scaling bundle. */
export function createBaseCritter(
  species: string,
  idleTex: Texture,
  targetHeight: number,
  shadowRadii: readonly [number, number],
  pt: Vec2,
  facingLeft: boolean,
  propsContainer: Container,
  variation: AnimalVariation,
  moveDuration: number,
  stateTimer: number
): BaseCritter {
  const { sprite, shadow, baseScale, baseScaleX, baseScaleY } = createCritterDisplay(
    idleTex,
    targetHeight,
    shadowRadii,
    pt,
    facingLeft,
    propsContainer,
    variation
  );
  const idlePhase = Math.abs((pt.x * 0.017 + pt.y * 0.031) % (Math.PI * 2));
  const idlePeekTimer = 1.6 + Math.abs((pt.x * 0.013 + pt.y * 0.009) % 2.4);

  return {
    species,
    sprite,
    shadow,
    baseScale,
    baseScaleX,
    baseScaleY,
    sizeScale: variation.sizeScale,
    lifeStage: variation.lifeStage,
    cadenceScale: variation.cadenceScale,
    speedScale: variation.speedScale,
    hopScale: variation.hopScale,
    pitchScale: variation.pitchScale,
    mentor: null,
    brain: createCritterBrain(species, pt, variation.sizeScale),
    vx: 0,
    vy: 0,
    idlePhase,
    idlePeekTimer,
    rustleCooldown: 0,
    followDelay: -1,
    curiousCooldown: 0,
    socialCooldown: 2 + Math.abs((pt.x * 0.011 + pt.y * 0.019) % 4),
    gustTimer: 0,
    gustLean: 0,
    sheltered: false,
    perchZ: 0,
    startPerchZ: 0,
    targetPerchZ: 0,
    zOverride: null,
    x: pt.x,
    y: pt.y,
    homeX: pt.x,
    homeY: pt.y,
    sx: pt.x,
    sy: pt.y,
    tx: pt.x,
    ty: pt.y,
    hopZ: 0,
    facingLeft,
    u: 0,
    moveDuration,
    stateTimer,
    landSquash: 0,
    fleeCooldown: 0,
    alpha: 1,
  };
}

/** Collect rounded individual `sizeScale` values for snapshots and telemetry. */
export function collectRoundedSizes(critters: readonly Pick<BaseCritter, 'sizeScale'>[]): number[] {
  return critters.map((c) => Math.round(c.sizeScale * 1000) / 1000);
}

/** Sync sprite and shadow position, scale, zIndex, and alpha for a critter. */
export function syncCritterTransform(
  c: BaseCritter,
  extraScaleX = 1,
  extraScaleY = 1,
  extraRot = 0
): void {
  const dir = c.facingLeft ? -1 : 1;
  const airborne = c.hopZ > 0.1;
  const breath = airborne ? 0 : Math.sin(c.idlePhase) * 0.018;
  const sx = c.baseScaleX * (1 + c.landSquash) * (1 - breath * 0.45) * extraScaleX;
  const sy = c.baseScaleY * (1 - c.landSquash * 0.85) * (1 + breath) * extraScaleY;

  c.sprite.scale.set(dir * sx, sy);
  c.sprite.position.set(c.x, c.y - c.hopZ - c.perchZ);
  c.sprite.zIndex = c.zOverride ?? c.y;
  c.sprite.alpha = c.alpha;
  c.sprite.skew.x = airborne ? 0 : -c.gustLean * 0.02;
  c.sprite.rotation = extraRot;

  const totalElev = c.hopZ + c.perchZ;
  const shadowScale = clamp(1 - (totalElev / Math.max(0.6, c.sizeScale)) * 0.012, 0.4, 1);
  c.shadow.position.set(c.x, c.y - 2 * c.sizeScale);
  c.shadow.scale.set(shadowScale);
  c.shadow.zIndex = c.y - 0.5;
  c.shadow.alpha = c.alpha * (c.perchZ > 2 ? 0.65 : 1);
}

/** Build a normalized AI stimulus packet from the current `WildlifeFocus` and local wind gust. */
export function buildFocusStimulus(focus: WildlifeFocus, gustIntensity = 0): StimulusInput {
  const vx = focus.vx ?? 0;
  const vy = focus.vy ?? 0;
  const speed = focus.speed ?? Math.hypot(vx, vy);
  return {
    focusX: focus.x,
    focusY: focus.y,
    focusVx: vx,
    focusVy: vy,
    focusSpeed: speed,
    sitting: focus.sitting,
    chillFactor: focus.chillFactor,
    daylightFactor: focus.daylightFactor ?? 1,
    inBoat: Boolean(focus.inBoat),
    gustIntensity: focus.gustIntensity ?? gustIntensity,
  };
}

/** Find distance to the nearest visible same-species peer (excluding self). */
export function findNearestPeerDistance(
  c: BaseCritter,
  critters: readonly BaseCritter[],
  maxRadius = 180
): number {
  let bestSq = maxRadius * maxRadius;
  let found = false;
  for (let i = 0; i < critters.length; i++) {
    const o = critters[i];
    if (o === c || o.species !== c.species || o.alpha < 0.25) continue;
    const dx = o.x - c.x;
    const dy = o.y - c.y;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestSq) {
      bestSq = dSq;
      found = true;
    }
  }
  return found ? Math.sqrt(bestSq) : Infinity;
}

/** Step sensory perception, internal drives, memory, and wind lean for a critter. */
export function updateCritterBrainAndWind(
  c: BaseCritter,
  dt: number,
  t: number,
  rng: Rng,
  focus: WildlifeFocus,
  isMoving: boolean,
  isResting: boolean,
  isForaging: boolean,
  critters: readonly BaseCritter[]
): {
  gustAlert: boolean;
  playerDist: number;
  approachingSpeed: number;
  effectiveAlertRadius: number;
  effectiveFleeRadius: number;
  nearestPeerDist: number;
} {
  const g = sampleGust(c.x, c.y, t);
  c.gustLean += (g.sway - c.gustLean) * Math.min(1, dt * 5);
  let gustAlert = false;
  if (g.intensity > 0.72 && c.gustTimer <= 0 && c.hopZ <= 0.1) {
    c.gustTimer = rng.range(5.5, 10.5);
    gustAlert = rng.chance(0.45);
  }
  const nearestPeerDist = findNearestPeerDistance(c, critters, 180);
  const stim = buildFocusStimulus(focus, g.intensity);
  const perc = stepBrainPerception(
    c.brain,
    c.x,
    c.y,
    dt,
    stim,
    isMoving,
    isResting,
    isForaging,
    nearestPeerDist
  );
  return { gustAlert, nearestPeerDist, ...perc };
}

/** Update sprite facing smoothly from steering velocity using hysteresis to prevent flicker. */
export function syncFacingFromVelocity(c: BaseCritter, minVx = 6): void {
  if (Math.abs(c.vx) > minVx) {
    c.facingLeft = c.vx < 0;
  }
}

/** Pick a locally perceived, steered destination within `region` using `CritterBrain` memory. */
export function pickBiomeSteeredTarget(
  world: World,
  rng: Rng,
  c: BaseCritter,
  intention: CritterIntention,
  minDist: number,
  maxDist: number,
  pool: readonly Vec2[],
  region: RegionKind,
  minWeight: number,
  others: readonly BaseCritter[],
  focus?: WildlifeFocus,
  idealApproachDist = 68
): Vec2 | null {
  const localPool = queryLocalAnchors(c.x, c.y, pool, Math.max(240, maxDist * 1.9));
  return pickSteeredDestination(
    world,
    rng,
    c,
    intention,
    localPool.length > 0 ? localPool : pool,
    minDist,
    maxDist,
    (x, y) => isLandWithinMargin(world, x, y, 50) && biomeWeightsAt(x, y)[region] >= minWeight,
    others,
    focus,
    idealApproachDist
  );
}

/** Check whether a critter is still close to its remembered startle origin. */
export function isNearThreatMemory(c: BaseCritter): boolean {
  const mem = c.brain.memory;
  if (mem.threatStrength < 0.35) return false;
  const radius = c.brain.temperament.fleeRadius * 1.25;
  const dx = c.x - mem.threatX;
  const dy = c.y - mem.threatY;
  return dx * dx + dy * dy <= radius * radius;
}

/** Inject fear & threat memory into nearby calm peers when a critter panics. */
export function propagateBrainStartle<T extends BaseCritter>(
  source: T,
  critters: readonly T[],
  radius: number,
  rng: Rng,
  onReact: (nearby: T, delay: number, isCompanion: boolean) => void
): void {
  triggerStartleCascade(source, critters, radius, rng, (nearby, delay, isCompanion) => {
    if (nearby.fleeCooldown <= 0) {
      injectBrainDisturbance(nearby.brain, source.x, source.y, isCompanion ? 0.65 : 0.42);
    }
    onReact(nearby, delay, isCompanion);
  });
}

/** Summarize high-level AI intentions and mean drives across critters for debug telemetry. */
export function summarizeCritterBrains(critters: readonly BaseCritter[]): {
  intentions: Record<string, number>;
  avgFear: number;
  avgHabituation: number;
} {
  const intentions: Record<string, number> = {};
  let fearSum = 0;
  let habSum = 0;
  for (let i = 0; i < critters.length; i++) {
    const b = critters[i].brain;
    intentions[b.intention] = (intentions[b.intention] ?? 0) + 1;
    fearSum += b.drives.fear;
    habSum += b.memory.habituation;
  }
  const n = Math.max(1, critters.length);
  return {
    intentions,
    avgFear: Math.round((fearSum / n) * 1000) / 1000,
    avgHabituation: Math.round((habSum / n) * 1000) / 1000,
  };
}
