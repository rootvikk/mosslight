import { Rng, clamp } from './rng.ts';
import type { Vec2, World } from './types.ts';
import { isWalkable } from './world.ts';

export type CritterIntention =
  | 'wander'
  | 'forage'
  | 'rest'
  | 'bask'
  | 'alert'
  | 'flee'
  | 'curious'
  | 'social'
  | 'shelter';

export interface SpeciesTemperament {
  /** Baseline boldness [0..1] (higher = smaller flee radius, more curious). */
  baseBoldness: number;
  /** Baseline curiosity [0..1] toward calm players and gentle waves. */
  baseCuriosity: number;
  /** Baseline sociability [0..1] toward peers and mentors. */
  baseSociability: number;
  /** Baseline restlessness [0..1] (higher = prefers moving over resting). */
  baseActivity: number;
  /** [0..1] preference for dusk/night activity (0 = diurnal, 1 = nocturnal/crepuscular). */
  nocturnalBias: number;
  /** Rate at which hunger builds per second while active. */
  forageRate: number;
  /** Rate at which fatigue builds per second while moving. */
  fatigueRate: number;
  /** Base detection distance (px) for noticing approaching player. */
  alertRadius: number;
  /** Base comfort boundary (px) where fear climbs rapidly. */
  fleeRadius: number;
  /** Preferred standoff distance (px) when cautiously curious. */
  calmApproachDist: number;
  /** Whether the species enjoys sunny basking states. */
  canBask: boolean;
  /** Whether the species retreats into cover at dusk/night. */
  sheltersAtNight: boolean;
}

export const SPECIES_TEMPERAMENTS: Record<string, SpeciesTemperament> = {
  rabbit: {
    baseBoldness: 0.42,
    baseCuriosity: 0.54,
    baseSociability: 0.56,
    baseActivity: 0.62,
    nocturnalBias: 0.15,
    forageRate: 0.045,
    fatigueRate: 0.025,
    alertRadius: 155,
    fleeRadius: 96,
    calmApproachDist: 66,
    canBask: false,
    sheltersAtNight: true,
  },
  songbird: {
    baseBoldness: 0.48,
    baseCuriosity: 0.64,
    baseSociability: 0.58,
    baseActivity: 0.72,
    nocturnalBias: 0.05,
    forageRate: 0.055,
    fatigueRate: 0.022,
    alertRadius: 145,
    fleeRadius: 84,
    calmApproachDist: 56,
    canBask: false,
    sheltersAtNight: true,
  },
  mouse: {
    baseBoldness: 0.34,
    baseCuriosity: 0.46,
    baseSociability: 0.48,
    baseActivity: 0.74,
    nocturnalBias: 0.85,
    forageRate: 0.052,
    fatigueRate: 0.024,
    alertRadius: 132,
    fleeRadius: 80,
    calmApproachDist: 66,
    canBask: false,
    sheltersAtNight: false,
  },
  squirrel: {
    baseBoldness: 0.52,
    baseCuriosity: 0.62,
    baseSociability: 0.44,
    baseActivity: 0.78,
    nocturnalBias: 0.08,
    forageRate: 0.046,
    fatigueRate: 0.022,
    alertRadius: 162,
    fleeRadius: 90,
    calmApproachDist: 70,
    canBask: false,
    sheltersAtNight: true,
  },
  hedgehog: {
    baseBoldness: 0.62,
    baseCuriosity: 0.52,
    baseSociability: 0.4,
    baseActivity: 0.42,
    nocturnalBias: 0.9,
    forageRate: 0.04,
    fatigueRate: 0.028,
    alertRadius: 118,
    fleeRadius: 70,
    calmApproachDist: 62,
    canBask: false,
    sheltersAtNight: false,
  },
  duck: {
    baseBoldness: 0.58,
    baseCuriosity: 0.6,
    baseSociability: 0.74,
    baseActivity: 0.55,
    nocturnalBias: 0.18,
    forageRate: 0.042,
    fatigueRate: 0.02,
    alertRadius: 158,
    fleeRadius: 92,
    calmApproachDist: 78,
    canBask: false,
    sheltersAtNight: false,
  },
  turtle: {
    baseBoldness: 0.56,
    baseCuriosity: 0.36,
    baseSociability: 0.35,
    baseActivity: 0.28,
    nocturnalBias: 0.12,
    forageRate: 0.025,
    fatigueRate: 0.018,
    alertRadius: 130,
    fleeRadius: 82,
    calmApproachDist: 74,
    canBask: true,
    sheltersAtNight: false,
  },
  lizard: {
    baseBoldness: 0.5,
    baseCuriosity: 0.48,
    baseSociability: 0.32,
    baseActivity: 0.52,
    nocturnalBias: 0.06,
    forageRate: 0.032,
    fatigueRate: 0.022,
    alertRadius: 148,
    fleeRadius: 86,
    calmApproachDist: 70,
    canBask: true,
    sheltersAtNight: true,
  },
  butterfly: {
    baseBoldness: 0.6,
    baseCuriosity: 0.72,
    baseSociability: 0.38,
    baseActivity: 0.75,
    nocturnalBias: 0.1,
    forageRate: 0.048,
    fatigueRate: 0.018,
    alertRadius: 110,
    fleeRadius: 54,
    calmApproachDist: 34,
    canBask: false,
    sheltersAtNight: false,
  },
  moth: {
    baseBoldness: 0.64,
    baseCuriosity: 0.76,
    baseSociability: 0.36,
    baseActivity: 0.72,
    nocturnalBias: 0.92,
    forageRate: 0.042,
    fatigueRate: 0.018,
    alertRadius: 105,
    fleeRadius: 50,
    calmApproachDist: 34,
    canBask: false,
    sheltersAtNight: false,
  },
  dragonfly: {
    baseBoldness: 0.56,
    baseCuriosity: 0.46,
    baseSociability: 0.52,
    baseActivity: 0.8,
    nocturnalBias: 0.04,
    forageRate: 0.036,
    fatigueRate: 0.022,
    alertRadius: 120,
    fleeRadius: 62,
    calmApproachDist: 54,
    canBask: false,
    sheltersAtNight: false,
  },
};

export interface CritterPersonality {
  boldness: number;
  curiosity: number;
  sociability: number;
  activity: number;
}

export interface CritterDrives {
  fear: number;
  hunger: number;
  fatigue: number;
  curiosity: number;
  social: number;
}

export interface CritterMemory {
  threatX: number;
  threatY: number;
  threatStrength: number;
  habituation: number;
  lastGoalX: number;
  lastGoalY: number;
  hasLastGoal: boolean;
}

export interface CritterBrain {
  temperament: SpeciesTemperament;
  personality: CritterPersonality;
  drives: CritterDrives;
  memory: CritterMemory;
  intention: CritterIntention;
  commitmentTimer: number;
  wanderAngle: number;
  steerTarget: Vec2 | null;
  goalInWater: boolean;
  lastPeerDist: number;
}

export interface StimulusInput {
  focusX: number;
  focusY: number;
  focusVx: number;
  focusVy: number;
  focusSpeed: number;
  sitting: boolean;
  chillFactor: number;
  daylightFactor: number;
  inBoat: boolean;
  gustIntensity: number;
}

export interface UtilityContext {
  hasForageSpot: boolean;
  hasCoverSpot: boolean;
  hasBaskSpot: boolean;
  hasPeerNearby: boolean;
  hasMentor: boolean;
  mentorDist: number;
  playerDist: number;
  calmSitting: boolean;
  daylightFactor: number;
  sheltered: boolean;
  perchZ: number;
  isEscorting?: boolean;
  nearThreat?: boolean;
}

export interface SteeringAgent {
  x: number;
  y: number;
  vx: number;
  vy: number;
  homeX: number;
  homeY: number;
  sizeScale: number;
  brain: CritterBrain;
  mentor?: { x: number; y: number; vx?: number; vy?: number } | null;
}

export interface SteeringOptions {
  maxSpeed: number;
  maxTurnRate?: number;
  seekTarget?: Vec2 | null;
  seekWeight?: number;
  arriveRadius?: number;
  evadeFocus?: { x: number; y: number; vx: number; vy: number } | null;
  evadeRadius?: number;
  evadeWeight?: number;
  wanderWeight?: number;
  separationRadius?: number;
  separationWeight?: number;
  cohesionWeight?: number;
  homeWeight?: number;
  homeRadius?: number;
  neighbors?: readonly { x: number; y: number }[];
  isValidPos: (x: number, y: number) => boolean;
}

/** Smooth S-curve response shaping for Utility AI scoring. */
export function responseCurve(x: number, k = 1.6): number {
  const cx = clamp(x, 0, 1);
  return Math.pow(cx, k);
}

/** Create a deterministic individual CritterBrain from species temperament and spawn coords. */
export function createCritterBrain(
  species: string,
  pt: Vec2,
  sizeScale = 1
): CritterBrain {
  const temperament = SPECIES_TEMPERAMENTS[species] ?? SPECIES_TEMPERAMENTS.rabbit;
  // Deterministic hash in [0, 1] per individual so behavior varies organically across individuals
  const h1 = Math.abs(Math.sin(pt.x * 0.0137 + pt.y * 0.0293) * 43758.5453) % 1;
  const h2 = Math.abs(Math.sin(pt.x * 0.0411 - pt.y * 0.0179) * 29431.1731) % 1;
  const h3 = Math.abs(Math.sin(pt.x * 0.0233 + pt.y * 0.0517) * 19381.9123) % 1;
  const h4 = Math.abs(Math.sin(pt.x * 0.0619 + pt.y * 0.0113) * 51293.3177) % 1;

  // Larger individuals tend slightly bolder; young ones slightly more curious/social
  const sizeBoldBias = (sizeScale - 1) * 0.14;
  const personality: CritterPersonality = {
    boldness: clamp(temperament.baseBoldness + (h1 - 0.5) * 0.24 + sizeBoldBias, 0.12, 0.92),
    curiosity: clamp(temperament.baseCuriosity + (h2 - 0.5) * 0.26, 0.12, 0.95),
    sociability: clamp(temperament.baseSociability + (h3 - 0.5) * 0.24, 0.1, 0.95),
    activity: clamp(temperament.baseActivity + (h4 - 0.5) * 0.24, 0.15, 0.95),
  };

  return {
    temperament,
    personality,
    drives: {
      fear: 0,
      hunger: 0.2 + h1 * 0.35,
      fatigue: h2 * 0.25,
      curiosity: h3 * 0.2,
      social: h4 * 0.25,
    },
    memory: {
      threatX: pt.x,
      threatY: pt.y,
      threatStrength: 0,
      habituation: 0.08 + personality.boldness * 0.12,
      lastGoalX: pt.x,
      lastGoalY: pt.y,
      hasLastGoal: false,
    },
    intention: 'wander',
    commitmentTimer: 0.6 + h2 * 1.4,
    wanderAngle: h4 * Math.PI * 2,
    steerTarget: null,
    goalInWater: false,
    lastPeerDist: Infinity,
  };
}

/**
 * Integrate sensory perception, internal drives, habituation, and threat memory for one frame.
 * Returns instantaneous player distance and approach pressure for reflex/alert triggers.
 */
export function stepBrainPerception(
  brain: CritterBrain,
  x: number,
  y: number,
  dt: number,
  stim: StimulusInput,
  isMoving: boolean,
  isResting: boolean,
  isForaging: boolean,
  nearestPeerDist = Infinity
): { playerDist: number; approachingSpeed: number; effectiveAlertRadius: number; effectiveFleeRadius: number } {
  const { temperament, personality, drives, memory } = brain;
  brain.lastPeerDist = nearestPeerDist;
  brain.commitmentTimer = Math.max(0, brain.commitmentTimer - dt);

  const dx = x - stim.focusX;
  const dy = y - stim.focusY;
  const playerDist = Math.hypot(dx, dy);

  // Project focus velocity onto vector toward critter: positive means player moves directly toward critter
  let approachingSpeed = 0;
  if (playerDist > 1e-3 && stim.focusSpeed > 1) {
    approachingSpeed = Math.max(0, (stim.focusVx * dx + stim.focusVy * dy) / playerDist);
  }

  // Boldness & habituation shrink effective alert/flee distances; rushing expands them
  const habitScale = 1 - memory.habituation * 0.34;
  const boldScale = 1.15 - personality.boldness * 0.32;
  const speedScale = 1 + clamp(approachingSpeed / 160, 0, 0.52);
  const calmSitScale = stim.sitting && stim.chillFactor > 0.72 ? 0.42 : stim.sitting ? 0.68 : 1.0;

  const effectiveAlertRadius = temperament.alertRadius * boldScale * habitScale * (stim.sitting ? 0.8 : 1);
  const effectiveFleeRadius = temperament.fleeRadius * boldScale * habitScale * speedScale * calmSitScale;

  // 1. Threat / Fear integration
  if (playerDist < effectiveFleeRadius) {
    const prox = 1 - playerDist / Math.max(1, effectiveFleeRadius);
    const rushBoost = 1 + clamp(approachingSpeed / 95, 0, 1.8);
    drives.fear = clamp(drives.fear + dt * (1.2 + prox * 2.8) * rushBoost, 0, 1);
    memory.threatX = stim.focusX;
    memory.threatY = stim.focusY;
    memory.threatStrength = Math.max(memory.threatStrength, clamp(0.45 + prox * 0.55, 0, 1));
    if (approachingSpeed > 45) {
      memory.habituation = Math.max(0, memory.habituation - dt * 0.35);
    }
  } else if (playerDist < effectiveAlertRadius && approachingSpeed > 28) {
    const prox = 1 - playerDist / Math.max(1, effectiveAlertRadius);
    drives.fear = clamp(drives.fear + dt * (0.35 + prox * 0.75) * (approachingSpeed / 110), 0, 1);
    memory.threatX = stim.focusX;
    memory.threatY = stim.focusY;
    memory.threatStrength = Math.max(memory.threatStrength, 0.35 * prox);
  } else {
    const decayRate = stim.sitting ? 0.42 : 0.24;
    drives.fear = Math.max(0, drives.fear - dt * decayRate);
  }

  // Wind gusts slightly heighten vigilance in skittish critters
  if (stim.gustIntensity > 0.76) {
    drives.fear = clamp(drives.fear + dt * 0.08 * (1 - personality.boldness), 0, 1);
  }

  // Threat memory decays slowly over ~9 seconds
  memory.threatStrength = Math.max(0, memory.threatStrength - dt * 0.11);

  // 2. Habituation & Curiosity when player sits calmly or moves gently at respectful range
  const calmSitting = stim.sitting && stim.chillFactor > 0.72;
  if (calmSitting && playerDist > effectiveFleeRadius * 1.15 && playerDist < 260 && drives.fear < 0.35) {
    memory.habituation = clamp(memory.habituation + dt * 0.075, 0, 1);
    drives.curiosity = clamp(
      drives.curiosity + dt * (0.14 + personality.curiosity * 0.16) * (0.4 + memory.habituation * 0.6),
      0,
      1
    );
  } else if (stim.focusSpeed < 22 && playerDist > effectiveFleeRadius * 1.35 && playerDist < 220 && drives.fear < 0.25) {
    memory.habituation = clamp(memory.habituation + dt * 0.025, 0, 1);
    drives.curiosity = clamp(drives.curiosity + dt * 0.03 * personality.curiosity, 0, 1);
  } else {
    drives.curiosity = Math.max(0, drives.curiosity - dt * (drives.fear > 0.35 ? 0.45 : 0.08));
  }

  // 3. Biological drives (hunger, fatigue, social) modulated by daylight & activity
  const diurnalActive = 1 - Math.abs(temperament.nocturnalBias - (1 - stim.daylightFactor));
  const activityMult = 0.55 + diurnalActive * 0.65;

  if (isForaging) {
    drives.hunger = Math.max(0, drives.hunger - dt * 0.18);
  } else {
    drives.hunger = clamp(drives.hunger + dt * temperament.forageRate * activityMult, 0, 1);
  }

  if (isMoving) {
    drives.fatigue = clamp(drives.fatigue + dt * temperament.fatigueRate * (drives.fear > 0.5 ? 2.1 : 1), 0, 1);
  } else if (isResting) {
    drives.fatigue = Math.max(0, drives.fatigue - dt * 0.16);
  } else {
    drives.fatigue = Math.max(0, drives.fatigue - dt * 0.045);
  }

  if (nearestPeerDist < 78) {
    drives.social = Math.max(0, drives.social - dt * 0.15);
  } else {
    drives.social = clamp(drives.social + dt * 0.028 * personality.sociability, 0, 1);
  }

  return { playerDist, approachingSpeed, effectiveAlertRadius, effectiveFleeRadius };
}

/** Record threat location and strength in short-term memory without spiking fear. */
export function recordThreatMemory(
  brain: CritterBrain,
  wx: number,
  wy: number,
  strength: number
): void {
  brain.memory.threatX = wx;
  brain.memory.threatY = wy;
  brain.memory.threatStrength = clamp(Math.max(brain.memory.threatStrength, strength), 0, 1);
  brain.drives.curiosity = Math.max(0, brain.drives.curiosity - strength * 0.5);
}

/** Inject a sudden external startle or disturbance impulse into a critter's brain. */
export function injectBrainDisturbance(
  brain: CritterBrain,
  wx: number,
  wy: number,
  strength: number
): void {
  const sensitivity = 1.15 - brain.personality.boldness * 0.4;
  brain.drives.fear = clamp(brain.drives.fear + strength * sensitivity, 0, 1);
  brain.drives.curiosity = Math.max(0, brain.drives.curiosity - strength * 0.7);
  brain.memory.threatX = wx;
  brain.memory.threatY = wy;
  brain.memory.threatStrength = clamp(Math.max(brain.memory.threatStrength, strength), 0, 1);
  brain.memory.habituation = Math.max(0, brain.memory.habituation - strength * 0.25);
  if (brain.drives.fear > 0.45) {
    brain.commitmentTimer = 0;
  }
}

/** Inject a friendly wave reaction (boosts curiosity if calm, or startles if already nervous). */
export function injectBrainWave(
  brain: CritterBrain,
  wx: number,
  wy: number,
  dist: number
): 'greet' | 'alert' | 'ignore' {
  if (dist > 250) return 'ignore';
  const prox = 1 - dist / 250;
  if (brain.drives.fear > 0.48 || (brain.personality.boldness < 0.35 && dist < 85)) {
    injectBrainDisturbance(brain, wx, wy, 0.38 * prox);
    return 'alert';
  }
  brain.memory.habituation = clamp(brain.memory.habituation + 0.08 * prox, 0, 1);
  brain.drives.curiosity = clamp(
    brain.drives.curiosity + (0.28 + brain.personality.curiosity * 0.25) * prox,
    0,
    1
  );
  brain.drives.social = clamp(brain.drives.social + 0.14 * prox, 0, 1);
  return 'greet';
}

/**
 * Evaluate Utility AI scores across candidate intentions and pick a natural action
 * using hysteresis + weighted top-candidate sampling so animals feel organic.
 */
export function selectUtilityIntention(
  brain: CritterBrain,
  ctx: UtilityContext,
  rng: Rng
): CritterIntention {
  const { temperament, personality, drives } = brain;

  // Hard survival / night-shelter overrides (only flee if an active threat is nearby)
  const threatActive = ctx.playerDist < temperament.alertRadius || Boolean(ctx.nearThreat);
  if (drives.fear >= 0.72 && threatActive) {
    brain.intention = 'flee';
    brain.commitmentTimer = rng.range(1.1, 1.9);
    return 'flee';
  }

  if (temperament.sheltersAtNight && ctx.daylightFactor < 0.32 && ctx.hasCoverSpot) {
    brain.intention = 'shelter';
    brain.commitmentTimer = rng.range(2.0, 4.0);
    return 'shelter';
  }

  const scores: Partial<Record<CritterIntention, number>> = {};

  // Fear / Alertness
  if (drives.fear > 0.22) {
    if (threatActive) {
      scores.flee = responseCurve(drives.fear, 1.5) * (1.25 - personality.boldness * 0.3);
    }
    scores.alert =
      responseCurve(clamp(drives.fear * 1.15, 0, 1), 1.15) *
      (ctx.playerDist < temperament.alertRadius ? 0.92 : 0.45);
  }

  // Escorting player's boat
  if (ctx.isEscorting) {
    scores.curious = 1.05;
  }

  // Curiosity toward calm sitting player
  if (ctx.calmSitting && ctx.playerDist > 52 && ctx.playerDist < 260 && drives.fear < 0.36) {
    const distFit = 1 - Math.abs(ctx.playerDist - 135) / 160;
    scores.curious =
      (scores.curious ?? 0) +
      clamp(drives.curiosity * (0.65 + personality.curiosity * 0.5) * clamp(distFit, 0.3, 1.1), 0, 1.1);
  }

  // Foraging drive
  if (ctx.hasForageSpot) {
    scores.forage = responseCurve(drives.hunger, 1.25) * 0.88 + 0.14;
  }

  // Basking (warm sun, turtles & lizards)
  if (temperament.canBask && ctx.daylightFactor >= 0.45 && ctx.hasBaskSpot) {
    scores.bask = (0.36 + responseCurve(drives.fatigue, 1.2) * 0.48) * (1 - personality.activity * 0.35);
  }

  // Rest / pause
  scores.rest =
    responseCurve(drives.fatigue, 1.3) * 0.72 +
    (1 - personality.activity) * 0.26 +
    (ctx.perchZ > 2 ? 0.28 : 0);

  // Social bonding (mentor or peer)
  if (ctx.hasMentor && ctx.mentorDist > 58) {
    scores.social = clamp((ctx.mentorDist - 40) / 80, 0.35, 1.15) * (0.6 + personality.sociability * 0.4);
  } else if (ctx.hasPeerNearby) {
    scores.social = responseCurve(drives.social, 1.25) * (0.45 + personality.sociability * 0.45);
  }

  // Exploration / Wander
  scores.wander = 0.22 + personality.activity * 0.42 + (1 - drives.fatigue) * 0.14;

  // Hysteresis bonus to prevent frame-to-frame flip-flopping
  if (brain.commitmentTimer > 0 && scores[brain.intention] !== undefined) {
    scores[brain.intention] = (scores[brain.intention] ?? 0) + 0.18;
  }

  // Top-2 stochastic weighted pick so behaviors stay varied and non-robotic
  let bestKey: CritterIntention = 'wander';
  let bestVal = -Infinity;
  let secondKey: CritterIntention = 'wander';
  let secondVal = -Infinity;

  for (const key of Object.keys(scores) as CritterIntention[]) {
    const val = scores[key] ?? 0;
    if (val > bestVal) {
      secondKey = bestKey;
      secondVal = bestVal;
      bestKey = key;
      bestVal = val;
    } else if (val > secondVal) {
      secondKey = key;
      secondVal = val;
    }
  }

  let chosen = bestKey;
  if (secondVal > 0.15 && bestVal - secondVal < 0.14 && rng.chance(0.32)) {
    chosen = secondKey;
  }

  brain.intention = chosen;
  brain.commitmentTimer =
    chosen === 'flee'
      ? rng.range(1.0, 1.7)
      : chosen === 'alert'
        ? rng.range(0.8, 1.6)
        : chosen === 'bask' || chosen === 'rest'
          ? rng.range(1.8, 3.6)
          : rng.range(1.2, 2.8);

  return chosen;
}

/**
 * Filter a global anchor pool down to nearby anchors around `(x, y)` so animals perceive
 * and navigate to local flowers, trees, stones, bushes, or water instead of distant random ones.
 */
export function queryLocalAnchors<T extends Vec2>(
  x: number,
  y: number,
  pool: readonly T[],
  maxDist: number,
  limit = 14
): T[] {
  const maxSq = maxDist * maxDist;
  const local: T[] = [];
  for (let i = 0; i < pool.length; i++) {
    const p = pool[i];
    const dx = p.x - x;
    const dy = p.y - y;
    if (dx * dx + dy * dy <= maxSq) {
      local.push(p);
      if (local.length >= limit * 3) break;
    }
  }
  return local;
}

/**
 * Pick a locally perceived, threat-avoiding destination for a critter using Utility & Social weights.
 */
export function pickSteeredDestination(
  world: World,
  rng: Rng,
  agent: SteeringAgent,
  intention: CritterIntention,
  localPool: readonly Vec2[],
  minDist: number,
  maxDist: number,
  isValidPos: (x: number, y: number) => boolean,
  others: readonly { x: number; y: number; species?: string }[],
  focus?: { x: number; y: number; vx?: number; vy?: number },
  idealApproachDist = 68
): Vec2 | null {
  const { brain } = agent;
  const mem = brain.memory;
  let best: Vec2 | null = null;
  let bestScore = -Infinity;

  // Prefer away from predicted focus position if fleeing
  const fleeRefX =
    intention === 'flee' && focus
      ? focus.x + (focus.vx ?? 0) * 0.35
      : mem.threatStrength > 0.15
        ? mem.threatX
        : focus?.x ?? agent.x;
  const fleeRefY =
    intention === 'flee' && focus
      ? focus.y + (focus.vy ?? 0) * 0.35
      : mem.threatStrength > 0.15
        ? mem.threatY
        : focus?.y ?? agent.y;

  const candidateCount = 18;
  for (let i = 0; i < candidateCount; i++) {
    let cx: number;
    let cy: number;

    if (intention === 'social' && agent.mentor && i < 6) {
      const ang = rng.range(0, Math.PI * 2);
      const r = rng.range(24, 52);
      cx = agent.mentor.x + Math.cos(ang) * r;
      cy = agent.mentor.y + Math.sin(ang) * r;
    } else if (intention === 'curious' && focus && i < 7) {
      const ang = rng.range(0, Math.PI * 2);
      const r = rng.range(idealApproachDist * 0.78, idealApproachDist * 1.24);
      cx = focus.x + Math.cos(ang) * r;
      cy = focus.y + Math.sin(ang) * r;
    } else if (localPool.length > 0 && i < 8) {
      const anchor = localPool[Math.floor(rng.range(0, localPool.length))];
      const ang = rng.range(0, Math.PI * 2);
      const r = rng.range(10, 42);
      cx = anchor.x + Math.cos(ang) * r;
      cy = anchor.y + Math.sin(ang) * r;
    } else {
      // Bias wander angle organically rather than jumping 180 degrees every time
      const baseAng =
        intention === 'flee'
          ? Math.atan2(agent.y - fleeRefY, agent.x - fleeRefX) + rng.range(-0.95, 0.95)
          : brain.wanderAngle + rng.range(-1.35, 1.35);
      const r = rng.range(minDist, maxDist);
      cx = agent.x + Math.cos(baseAng) * r;
      cy = agent.y + Math.sin(baseAng) * r;
    }

    cx = clamp(cx, 55, world.W - 55);
    cy = clamp(cy, 55, world.H - 55);
    const d = Math.hypot(cx - agent.x, cy - agent.y);
    if (d < minDist * 0.5 || d > maxDist * 1.4) continue;
    if (!isValidPos(cx, cy)) continue;

    let score = 0;

    // Stay softly tethered to home range unless fleeing
    const dHome = Math.hypot(cx - agent.homeX, cy - agent.homeY);
    if (intention !== 'flee') {
      score -= Math.max(0, dHome - 180) * 0.35;
    }

    // Avoid recent threat memory / fleeing threat
    if (intention === 'flee' || mem.threatStrength > 0.2) {
      const dThreat = Math.hypot(cx - fleeRefX, cy - fleeRefY);
      const weight = intention === 'flee' ? 1.8 : 0.7 * mem.threatStrength;
      score += dThreat * weight;
    }

    // Approach calm player to ideal standoff distance
    if (intention === 'curious' && focus) {
      const dFocus = Math.hypot(cx - focus.x, cy - focus.y);
      score -= Math.abs(dFocus - idealApproachDist) * 1.85;
      if (dFocus < idealApproachDist * 0.62) score -= 220;
    }

    // Mentor cohesion
    if (agent.mentor) {
      const dMentor = Math.hypot(cx - agent.mentor.x, cy - agent.mentor.y);
      score -= Math.abs(dMentor - 38 * agent.sizeScale) * 1.35;
      if (dMentor < 22) score -= 160;
    }

    // Separation from peers & avoid bouncing directly back to previous goal
    for (const o of others) {
      if (o === (agent as unknown) || o === agent.mentor) continue;
      const dOther = Math.hypot(cx - o.x, cy - o.y);
      if (dOther < 26) score -= 190;
      else if (dOther < 75) score -= (75 - dOther) * 0.9;
    }

    if (mem.hasLastGoal && intention === 'wander') {
      const dLast = Math.hypot(cx - mem.lastGoalX, cy - mem.lastGoalY);
      if (dLast < 30) score -= 45;
    }

    // Small smoothness bonus for continuing roughly forward when wandering
    if (intention === 'wander' && Math.hypot(agent.vx, agent.vy) > 5) {
      const curHeading = Math.atan2(agent.vy, agent.vx);
      const candHeading = Math.atan2(cy - agent.y, cx - agent.x);
      score += Math.cos(candHeading - curHeading) * 16;
    }

    if (score > bestScore) {
      bestScore = score;
      best = { x: cx, y: cy };
    }
  }

  if (best) {
    mem.lastGoalX = agent.x;
    mem.lastGoalY = agent.y;
    mem.hasLastGoal = true;
    brain.wanderAngle = Math.atan2(best.y - agent.y, best.x - agent.x);
  }

  return best;
}

/**
 * Continuous Reynolds-style steering step combining Seek/Arrive, Predictive Evade,
 * Wander, Separation, Mentor Cohesion, Home Tether, and Terrain Feeler Probes.
 * Returns `{ arrived, movedDist, stalled }` while updating `agent.x, agent.y, agent.vx, agent.vy`.
 */
export function stepSteeringLocomotion(
  agent: SteeringAgent,
  dt: number,
  world: World,
  rng: Rng,
  opts: SteeringOptions
): { arrived: boolean; movedDist: number; stalled: boolean } {
  const { brain } = agent;
  const maxSpeed = opts.maxSpeed;
  const arriveR = opts.arriveRadius ?? 18;

  let fx = 0;
  let fy = 0;

  // 1. Seek / Arrive toward steerTarget
  if (opts.seekTarget) {
    const dx = opts.seekTarget.x - agent.x;
    const dy = opts.seekTarget.y - agent.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= 10) {
      agent.vx *= 0.5;
      agent.vy *= 0.5;
      return { arrived: true, movedDist: 0, stalled: false };
    }
    const desiredSpeed = dist < arriveR ? maxSpeed * clamp(dist / arriveR, 0.35, 1) : maxSpeed;
    const w = opts.seekWeight ?? 1.45;
    fx += (dx / dist) * desiredSpeed * w;
    fy += (dy / dist) * desiredSpeed * w;
  }

  // 2. Predictive Evade (dodges approaching threat smoothly mid-path)
  if (opts.evadeFocus) {
    const evadeR = opts.evadeRadius ?? brain.temperament.fleeRadius * 1.15;
    const predX = opts.evadeFocus.x + opts.evadeFocus.vx * 0.28;
    const predY = opts.evadeFocus.y + opts.evadeFocus.vy * 0.28;
    const dx = agent.x - predX;
    const dy = agent.y - predY;
    const dist = Math.hypot(dx, dy);
    if (dist < evadeR && dist > 1e-3) {
      const strength = (1 - dist / evadeR) * (opts.evadeWeight ?? 2.3) * maxSpeed;
      fx += (dx / dist) * strength;
      fy += (dy / dist) * strength;
    }
  }

  // 3. Organic Wander perturbation
  brain.wanderAngle += rng.range(-1.9, 1.9) * dt;
  const wanderW = (opts.wanderWeight ?? 0.35) * maxSpeed;
  fx += Math.cos(brain.wanderAngle) * wanderW;
  fy += Math.sin(brain.wanderAngle) * wanderW;

  // 4. Peer Separation (prevents critters stacking on top of each other)
  if (opts.neighbors && opts.neighbors.length > 0) {
    const sepR = opts.separationRadius ?? 34;
    const sepSq = sepR * sepR;
    const sepW = (opts.separationWeight ?? 1.35) * maxSpeed;
    for (let i = 0; i < opts.neighbors.length; i++) {
      const o = opts.neighbors[i];
      if (o === (agent as unknown) || o === agent.mentor) continue;
      const dx = agent.x - o.x;
      const dy = agent.y - o.y;
      const dSq = dx * dx + dy * dy;
      if (dSq > 1e-2 && dSq < sepSq) {
        const d = Math.sqrt(dSq);
        const push = (1 - d / sepR) * sepW;
        fx += (dx / d) * push;
        fy += (dy / d) * push;
      }
    }
  }

  // 5. Mentor Cohesion / Trailing
  if (agent.mentor && (opts.cohesionWeight ?? 0.9) > 0) {
    const dx = agent.mentor.x - agent.x;
    const dy = agent.mentor.y - agent.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 44) {
      const pull = clamp((dist - 44) / 70, 0, 1) * (opts.cohesionWeight ?? 0.9) * maxSpeed;
      fx += (dx / dist) * pull;
      fy += (dy / dist) * pull;
    } else if (dist < 22 && dist > 1e-3) {
      const push = (1 - dist / 22) * maxSpeed * 0.8;
      fx -= (dx / dist) * push;
      fy -= (dy / dist) * push;
    }
  }

  // 6. Soft Home Range Tether (ignored during active flee)
  const homeR = opts.homeRadius ?? 240;
  const dHome = Math.hypot(agent.x - agent.homeX, agent.y - agent.homeY);
  if (dHome > homeR && (opts.homeWeight ?? 0.65) > 0) {
    const pull = clamp((dHome - homeR) / 140, 0, 1) * (opts.homeWeight ?? 0.65) * maxSpeed;
    fx += ((agent.homeX - agent.x) / dHome) * pull;
    fy += ((agent.homeY - agent.y) / dHome) * pull;
  }

  // Blend desired steering vector smoothly with current velocity
  const mag = Math.hypot(fx, fy);
  let desiredVx = mag > 1e-3 ? (fx / mag) * maxSpeed : agent.vx;
  let desiredVy = mag > 1e-3 ? (fy / mag) * maxSpeed : agent.vy;

  if (opts.seekTarget) {
    const distToGoal = Math.hypot(opts.seekTarget.x - agent.x, opts.seekTarget.y - agent.y);
    if (distToGoal < arriveR) {
      const slow = clamp(distToGoal / arriveR, 0.38, 1);
      desiredVx *= slow;
      desiredVy *= slow;
    }
  }

  const turnBlend = clamp(dt * (opts.maxTurnRate ?? 7.5), 0, 1);
  let nvx = agent.vx + (desiredVx - agent.vx) * turnBlend;
  let nvy = agent.vy + (desiredVy - agent.vy) * turnBlend;

  // 7. Forward & lateral terrain feeler probes (prevents clipping into water/obstacles)
  const speed = Math.hypot(nvx, nvy);
  if (speed > 1e-2) {
    const heading = Math.atan2(nvy, nvx);
    const probeDist = clamp(speed * 0.24, 12, 26);
    const aheadX = agent.x + Math.cos(heading) * probeDist;
    const aheadY = agent.y + Math.sin(heading) * probeDist;

    if (!opts.isValidPos(aheadX, aheadY)) {
      const probeOffsets = [0.65, -0.65, 1.25, -1.25, 2.0, -2.0, Math.PI];
      let recovered = false;
      for (const off of probeOffsets) {
        const candAng = heading + off;
        const px = agent.x + Math.cos(candAng) * probeDist;
        const py = agent.y + Math.sin(candAng) * probeDist;
        if (opts.isValidPos(px, py)) {
          nvx = Math.cos(candAng) * speed;
          nvy = Math.sin(candAng) * speed;
          brain.wanderAngle = candAng;
          recovered = true;
          break;
        }
      }
      if (!recovered) {
        agent.vx = 0;
        agent.vy = 0;
        return { arrived: false, movedDist: 0, stalled: true };
      }
    }
  }

  // Hardcoded movement boundary safety guardrail
  const candX = clamp(agent.x + nvx * dt, 48, world.W - 48);
  const candY = clamp(agent.y + nvy * dt, 48, world.H - 48);

  if (opts.isValidPos(candX, candY)) {
    const moved = Math.hypot(candX - agent.x, candY - agent.y);
    agent.x = candX;
    agent.y = candY;
    agent.vx = nvx;
    agent.vy = nvy;
    return { arrived: false, movedDist: moved, stalled: moved < 0.01 };
  }

  // Axis-slide fallback along walls/banks
  if (opts.isValidPos(candX, agent.y)) {
    const moved = Math.abs(candX - agent.x);
    agent.x = candX;
    agent.vx = nvx;
    agent.vy = 0;
    return { arrived: false, movedDist: moved, stalled: moved < 0.01 };
  }
  if (opts.isValidPos(agent.x, candY)) {
    const moved = Math.abs(candY - agent.y);
    agent.y = candY;
    agent.vx = 0;
    agent.vy = nvy;
    return { arrived: false, movedDist: moved, stalled: moved < 0.01 };
  }

  agent.vx = 0;
  agent.vy = 0;
  return { arrived: false, movedDist: 0, stalled: true };
}

/** Convenience helper checking standard land walkability + world margins. */
export function isLandWithinMargin(world: World, x: number, y: number, margin = 48): boolean {
  if (x < margin || x > world.W - margin || y < margin || y > world.H - margin) {
    return false;
  }
  return isWalkable(world, x, y);
}
