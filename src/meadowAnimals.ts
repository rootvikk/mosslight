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

const RABBIT_FRAMES = ['idle', 'nibble', 'hop-air', 'hop-land'] as const;
const SONGBIRD_FRAMES = ['idle', 'peck', 'hop', 'flutter'] as const;
const MOUSE_FRAMES = ['idle', 'sniff', 'scurry-1', 'scurry-2'] as const;

export type RabbitFrameName = (typeof RABBIT_FRAMES)[number];
export type SongbirdFrameName = (typeof SONGBIRD_FRAMES)[number];
export type MouseFrameName = (typeof MOUSE_FRAMES)[number];

export interface MeadowAnimalFrames {
  rabbit: Record<RabbitFrameName, Texture>;
  songbird: Record<SongbirdFrameName, Texture>;
  mouse: Record<MouseFrameName, Texture>;
}

let cachedFramesPromise: Promise<MeadowAnimalFrames> | null = null;

export function loadMeadowAnimalFrames(): Promise<MeadowAnimalFrames> {
  if (cachedFramesPromise) return cachedFramesPromise;
  cachedFramesPromise = Promise.all([
    loadSpeciesFrames('rabbit', RABBIT_FRAMES),
    loadSpeciesFrames('songbird', SONGBIRD_FRAMES),
    loadSpeciesFrames('mouse', MOUSE_FRAMES),
  ]).then(([rabbit, songbird, mouse]) => ({ rabbit, songbird, mouse }));
  return cachedFramesPromise;
}

export type MeadowSpecies = 'rabbit' | 'songbird' | 'mouse';

interface RabbitCritter extends BaseCritter {
  species: 'rabbit';
  state: 'idle' | 'nibble' | 'hop' | 'land';
  hopsRemaining: number;
  hopPeakZ: number;
}

interface SongbirdCritter extends BaseCritter {
  species: 'songbird';
  state: 'idle' | 'peck' | 'hop' | 'flutter';
  hopPeakZ: number;
  peckPhase: number;
}

interface MouseCritter extends BaseCritter {
  species: 'mouse';
  state: 'idle' | 'sniff' | 'scurry';
  scurryPhase: number;
  briskMove: boolean;
}

type MeadowCritter = RabbitCritter | SongbirdCritter | MouseCritter;

interface PerchAnchor extends Vec2 {
  perchZ: number;
  zOverride: number;
}

export interface MeadowAnimalCallbacks {
  onBirdFlutter?: (x: number, y: number, daylightFactor: number, pitchScale?: number) => void;
  onRustleFoliage?: (x: number, y: number, intensity: number, brushOnly?: boolean) => void;
  onFoliageRustleSound?: (x: number, y: number) => void;
  onDustPuff?: (x: number, y: number, count?: number) => void;
  onStepPrint?: (x: number, y: number, angle: number, sizeScale: number) => void;
  onStartle?: (x: number, y: number, radius: number) => void;
}

export interface MeadowAnimalSnapshot {
  total: number;
  visible: number;
  rabbits: number;
  songbirds: number;
  mice: number;
  sizes: Record<MeadowSpecies, number[]>;
}

const TARGET_HEIGHT: Record<MeadowSpecies, number> = {
  rabbit: 27,
  songbird: 19,
  mouse: 14,
};

const SHADOW_RADII: Record<MeadowSpecies, readonly [number, number]> = {
  rabbit: [10, 4],
  songbird: [7, 2.8],
  mouse: [7.5, 2.8],
};

const SPECIES_SIZE_PROFILES: Record<MeadowSpecies, SpeciesSizeProfile> = {
  rabbit: {
    cohorts: [
      { stage: 'young', weight: 0.24, median: 0.78, sigma: 0.045 },
      { stage: 'adult', weight: 0.56, median: 1.0, sigma: 0.055 },
      { stage: 'large', weight: 0.2, median: 1.17, sigma: 0.045 },
    ],
    minScale: 0.72,
    maxScale: 1.26,
    girthAllometry: 0.045,
    aspectSigma: 0.022,
  },
  songbird: {
    cohorts: [
      { stage: 'young', weight: 0.22, median: 0.83, sigma: 0.035 },
      { stage: 'adult', weight: 0.6, median: 1.0, sigma: 0.045 },
      { stage: 'large', weight: 0.18, median: 1.13, sigma: 0.038 },
    ],
    minScale: 0.78,
    maxScale: 1.2,
    girthAllometry: 0.04,
    aspectSigma: 0.02,
  },
  mouse: {
    cohorts: [
      { stage: 'young', weight: 0.24, median: 0.85, sigma: 0.038 },
      { stage: 'adult', weight: 0.54, median: 1.02, sigma: 0.055 },
      { stage: 'large', weight: 0.22, median: 1.19, sigma: 0.045 },
    ],
    minScale: 0.8,
    maxScale: 1.27,
    girthAllometry: 0.045,
    aspectSigma: 0.02,
  },
};

/**
 * Manages roaming ground & low-fluttering critters in the Sunlit Oak Meadow:
 * - Cottontail Rabbits hopping between grass tufts and bushes
 * - Songbirds pecking near flowers and fluttering away when approached
 * - Field Mice scurrying along tall grass and bush cover
 */
export class MeadowAnimalSystem {
  private readonly rng = new Rng(4921);
  private readonly sizeRng = new Rng(14921);
  private readonly world: World;
  private readonly frames: MeadowAnimalFrames;
  private readonly coverAnchors: Vec2[] = [];
  private readonly forageAnchors: Vec2[] = [];
  private readonly perchAnchors: PerchAnchor[] = [];
  private readonly critters: MeadowCritter[] = [];
  private readonly callbacks: MeadowAnimalCallbacks;
  private readonly cohortSamplers: Record<MeadowSpecies, () => CohortSpec>;
  private elapsed = 0;

  constructor(
    world: World,
    frames: MeadowAnimalFrames,
    propsContainer: Container,
    callbacks: MeadowAnimalCallbacks = {}
  ) {
    this.world = world;
    this.frames = frames;
    this.callbacks = callbacks;
    this.cohortSamplers = {
      rabbit: createCohortSampler(SPECIES_SIZE_PROFILES.rabbit.cohorts, this.sizeRng, 16),
      songbird: createCohortSampler(SPECIES_SIZE_PROFILES.songbird.cohorts, this.sizeRng, 16),
      mouse: createCohortSampler(SPECIES_SIZE_PROFILES.mouse.cohorts, this.sizeRng, 12),
    };

    for (const p of world.props) {
      if (biomeWeightsAt(p.x, p.y).meadow < 0.46) continue;
      if (p.type === 'stump' || p.type === 'stone') {
        const perchZ = p.type === 'stump' ? 20 * p.scale : 16 * p.scale;
        this.perchAnchors.push({
          x: p.x + (p.variant % 2 === 0 ? 4 : -4),
          y: p.y + 4,
          perchZ,
          zOverride: p.y + 3,
        });
        continue;
      }
      if (!isWalkable(world, p.x, p.y)) continue;
      if (p.type === 'bush' || p.type === 'plant') {
        this.coverAnchors.push({ x: p.x, y: p.y });
      } else if (p.type === 'flower') {
        this.forageAnchors.push({ x: p.x, y: p.y });
      }
    }

    // Fallback anchors around start clearing if prop density is low
    if (this.coverAnchors.length < 4) {
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2;
        const px = world.start.x + Math.cos(ang) * 180;
        const py = world.start.y + Math.sin(ang) * 180;
        if (isWalkable(world, px, py)) {
          this.coverAnchors.push({ x: px, y: py });
        }
      }
    }
    if (this.forageAnchors.length < 4) {
      this.forageAnchors.push(...this.coverAnchors);
    }

    const sites = this.generatePoissonMeadowSites(420, 0.72);
    for (const site of sites) {
      this.spawnCritterAt(site.species, site.pt, propsContainer);
    }
    this.spawnCompanions(propsContainer);
  }

  private spawnCompanions(propsContainer: Container): void {
    const primary = [...this.critters];
    const quotas: Record<MeadowSpecies, number> = { rabbit: 5, songbird: 5, mouse: 3 };
    const isValidMeadow = (x: number, y: number): boolean =>
      isWalkable(this.world, x, y) && biomeWeightsAt(x, y).meadow >= 0.35;

    for (let i = 0; i < primary.length; i++) {
      const parent = primary[i];
      if (quotas[parent.species] <= 0) continue;
      // Guarantee a visible pair near the opening meadow (i === 0), then sample naturally
      if (i > 0 && parent.lifeStage === 'young') continue;
      if (i > 0 && !this.rng.chance(0.4)) continue;

      const compPt = findCompanionSite(this.world, this.rng, parent, isValidMeadow, 30, 56);
      if (!compPt) continue;
      const youngCohort: CohortSpec = { stage: 'young', weight: 1, median: 0.79, sigma: 0.045 };
      const companion = this.spawnCritterAt(
        parent.species,
        compPt,
        propsContainer,
        youngCohort
      );
      companion.mentor = parent;
      companion.homeX = parent.homeX;
      companion.homeY = parent.homeY;
      quotas[parent.species]--;
    }
  }

  /**
   * Bridson-style Poisson disk sampling across walkable meadow clearings,
   * guaranteeing natural blue-noise spacing (no artificial clumping) and
   * assigning species by local micro-habitat (flowers vs. bush/plant cover).
   */
  private generatePoissonMeadowSites(
    minRadius: number,
    keepRatio = 0.62
  ): Array<{ pt: Vec2; species: MeadowSpecies }> {
    const seedCandidates: Vec2[] = [
      { x: this.world.start.x + 170, y: this.world.start.y - 120 },
      ...this.forageAnchors,
      ...this.coverAnchors,
    ];
    const points = generatePoissonBiomePoints(
      this.world,
      this.rng,
      minRadius,
      'meadow',
      0.44,
      seedCandidates
    );

    const nearestDistSq = (pt: Vec2, pool: Vec2[]): number => {
      let best = Infinity;
      for (let i = 0; i < pool.length; i += 2) {
        const dx = pool[i].x - pt.x;
        const dy = pool[i].y - pt.y;
        const dSq = dx * dx + dy * dy;
        if (dSq < best) best = dSq;
      }
      return best;
    };

    const speciesOrder: readonly MeadowSpecies[] = ['rabbit', 'songbird', 'mouse'];
    const result: Array<{ pt: Vec2; species: MeadowSpecies }> = [];
    for (let idx = 0; idx < points.length; idx++) {
      // Keep the first seed near start so the opening meadow isn't empty,
      // and thin the remaining Poisson sites so quiet clearings feel natural.
      if (idx > 0 && !this.rng.chance(keepRatio)) continue;
      const pt = points[idx];
      const nearFlower = nearestDistSq(pt, this.forageAnchors) < 95 * 95;
      const nearCover = nearestDistSq(pt, this.coverAnchors) < 95 * 95;
      let species: MeadowSpecies;
      if (nearFlower && !nearCover) {
        species = this.rng.chance(0.7) ? 'songbird' : 'rabbit';
      } else if (nearCover && !nearFlower) {
        species = this.rng.chance(0.55) ? 'mouse' : 'rabbit';
      } else {
        species = speciesOrder[result.length % speciesOrder.length];
      }
      result.push({ pt, species });
    }
    return result;
  }

  private pickSteeredMeadowTarget(
    c: BaseCritter,
    intention: CritterIntention,
    minDist: number,
    maxDist: number,
    pool: Vec2[],
    focus?: WildlifeFocus,
    idealApproachDist = 66
  ): Vec2 | null {
    const spanScale = Math.pow(c.sizeScale, 0.4);
    return pickBiomeSteeredTarget(
      this.world,
      this.rng,
      c,
      intention,
      minDist * spanScale,
      maxDist * spanScale,
      pool,
      'meadow',
      0.35,
      this.critters,
      focus,
      idealApproachDist
    );
  }

  private spawnCritterAt(
    species: MeadowSpecies,
    pt: Vec2,
    propsContainer: Container,
    cohortOverride?: CohortSpec
  ): MeadowCritter {
    const idleTex = this.frames[species].idle;
    const facingLeft = this.rng.chance(0.5);
    const habitatWeight = biomeWeightsAt(pt.x, pt.y).meadow;
    const cohort = cohortOverride ?? this.cohortSamplers[species]();
    const variation = sampleAnimalVariation(
      this.sizeRng,
      SPECIES_SIZE_PROFILES[species],
      cohort,
      habitatWeight
    );
    const base = createBaseCritter(
      species,
      idleTex,
      TARGET_HEIGHT[species],
      SHADOW_RADII[species],
      pt,
      facingLeft,
      propsContainer,
      variation,
      0.4,
      this.rng.range(0.4, 2.2)
    );

    let critter: MeadowCritter;
    if (species === 'rabbit') {
      critter = {
        ...base,
        species: 'rabbit',
        state: 'idle',
        hopsRemaining: 0,
        hopPeakZ: 15 * variation.hopScale,
      };
    } else if (species === 'songbird') {
      critter = {
        ...base,
        species: 'songbird',
        state: 'idle',
        hopPeakZ: 10 * variation.hopScale,
        peckPhase: this.rng.range(0, Math.PI * 2),
      };
    } else {
      critter = {
        ...base,
        species: 'mouse',
        state: 'idle',
        scurryPhase: 0,
        briskMove: false,
      };
    }
    this.critters.push(critter);
    return critter;
  }

  private startRabbitHop(r: RabbitCritter, target: Vec2, brisk: boolean): void {
    r.sx = r.x;
    r.sy = r.y;
    r.tx = target.x;
    r.ty = target.y;
    r.startPerchZ = r.perchZ;
    r.targetPerchZ = 0;
    r.zOverride = null;
    const dx = target.x - r.x;
    if (Math.abs(dx) > 2) r.facingLeft = dx < 0;
    const dist = Math.hypot(dx, target.y - r.y);
    r.moveDuration = clamp(dist / ((brisk ? 185 : 125) * r.speedScale), 0.25, 0.54);
    r.hopPeakZ = (brisk ? this.rng.range(16, 22) : this.rng.range(11, 16)) * r.hopScale;
    r.u = 0;
    r.state = 'hop';
    r.sprite.texture = this.frames.rabbit['hop-air'];
    if (!brisk && r.fleeCooldown <= 0) {
      notifyMentorMoved(r, this.critters, this.rng);
    }
  }

  private startBirdMove(
    b: SongbirdCritter,
    target: Vec2,
    flutter: boolean,
    daylightFactor: number,
    perch?: PerchAnchor
  ): void {
    b.sx = b.x;
    b.sy = b.y;
    b.tx = target.x;
    b.ty = target.y;
    b.startPerchZ = b.perchZ;
    b.targetPerchZ = perch ? perch.perchZ : 0;
    b.zOverride = perch ? perch.zOverride : null;
    const dx = target.x - b.x;
    if (Math.abs(dx) > 2) b.facingLeft = dx < 0;
    const dist = Math.hypot(dx, target.y - b.y);
    if (flutter) {
      b.moveDuration = clamp(dist / (210 * b.speedScale), 0.42, 1.0);
      b.hopPeakZ = this.rng.range(34, 52) * b.hopScale;
      b.state = 'flutter';
      b.sprite.texture = this.frames.songbird.flutter;
      this.callbacks.onBirdFlutter?.(b.x, b.y, daylightFactor, b.pitchScale);
    } else {
      b.moveDuration = clamp(dist / (105 * b.speedScale), 0.22, 0.44);
      b.hopPeakZ = this.rng.range(7, 11) * b.hopScale;
      b.state = 'hop';
      b.sprite.texture = this.frames.songbird.hop;
    }
    b.u = 0;
    if (!flutter && b.fleeCooldown <= 0) {
      notifyMentorMoved(b, this.critters, this.rng);
    }
  }

  private startMouseScurry(m: MouseCritter, target: Vec2, brisk: boolean): void {
    m.sx = m.x;
    m.sy = m.y;
    m.tx = target.x;
    m.ty = target.y;
    m.brain.steerTarget = target;
    m.startPerchZ = m.perchZ;
    m.targetPerchZ = 0;
    m.zOverride = null;
    const dx = target.x - m.x;
    if (Math.abs(dx) > 2) m.facingLeft = dx < 0;
    const dist = Math.hypot(dx, target.y - m.y);
    const speed = (brisk ? 165 : 115) * m.speedScale;
    if (dist > 1e-2) {
      m.vx = (dx / dist) * speed * 0.45;
      m.vy = ((target.y - m.y) / dist) * speed * 0.45;
    }
    m.briskMove = brisk;
    m.moveDuration = clamp(dist / speed, 0.36, 1.45);
    m.u = 0;
    m.scurryPhase = 0;
    m.state = 'scurry';
    m.sprite.texture = this.frames.mouse['scurry-1'];
    if (!brisk && m.fleeCooldown <= 0) {
      notifyMentorMoved(m, this.critters, this.rng);
    }
  }

  onPlayerWave(x: number, y: number, daylightFactor: number): void {
    if (daylightFactor < 0.2) return;
    for (const c of this.critters) {
      const dist = Math.hypot(c.x - x, c.y - y);
      const reaction = injectBrainWave(c.brain, x, y, dist);
      if (reaction === 'ignore') continue;
      if (reaction === 'alert') {
        c.facingLeft = x < c.x;
        continue;
      }
      if (c.species === 'rabbit' && c.state !== 'hop') {
        c.facingLeft = x < c.x;
        const target = this.pickSteeredMeadowTarget(
          c,
          'curious',
          28,
          75,
          this.forageAnchors,
          { x, y, sitting: true, chillFactor: 1 },
          72
        );
        if (target && this.rng.chance(0.65)) {
          c.hopsRemaining = 0;
          this.startRabbitHop(c, target, false);
        }
      } else if (c.species === 'songbird' && c.state !== 'flutter') {
        c.facingLeft = x < c.x;
        const target = this.pickSteeredMeadowTarget(
          c,
          'curious',
          26,
          68,
          this.forageAnchors,
          { x, y, sitting: true, chillFactor: 1 },
          60
        );
        if (target && this.rng.chance(0.75)) {
          this.startBirdMove(c, target, false, daylightFactor);
        }
      } else if (c.species === 'mouse' && c.state !== 'scurry') {
        c.facingLeft = x < c.x;
      }
    }
  }

  private fleeCritter(
    c: MeadowCritter,
    awayFrom: Vec2,
    daylightFactor: number,
    emitCascade: boolean
  ): boolean {
    c.sheltered = false;
    c.brain.intention = 'flee';
    recordThreatMemory(c.brain, awayFrom.x, awayFrom.y, 0.72);
    const evadeFocus: WildlifeFocus = { x: awayFrom.x, y: awayFrom.y, sitting: false, chillFactor: 0 };
    if (c.species === 'rabbit') {
      const target = this.pickSteeredMeadowTarget(c, 'flee', 75, 140, this.coverAnchors, evadeFocus);
      if (!target) return false;
      c.hopsRemaining = this.rng.int(1, 2);
      c.fleeCooldown = 1.6;
      c.followDelay = -1;
      this.startRabbitHop(c, target, true);
      this.callbacks.onRustleFoliage?.(c.x, c.y, 0.45 * Math.pow(c.sizeScale, 0.9));
      this.callbacks.onFoliageRustleSound?.(c.x, c.y);
      this.callbacks.onDustPuff?.(c.x, c.y, 4);
    } else if (c.species === 'songbird') {
      const target = this.pickSteeredMeadowTarget(c, 'flee', 120, 210, this.forageAnchors, evadeFocus);
      if (!target) return false;
      c.fleeCooldown = 2.2;
      c.followDelay = -1;
      this.startBirdMove(c, target, true, daylightFactor);
    } else {
      const target = this.pickSteeredMeadowTarget(c, 'flee', 65, 125, this.coverAnchors, evadeFocus);
      if (!target) return false;
      c.fleeCooldown = 1.4;
      c.followDelay = -1;
      this.startMouseScurry(c, target, true);
      this.callbacks.onRustleFoliage?.(c.x, c.y, 0.35 * Math.pow(c.sizeScale, 0.9));
      this.callbacks.onFoliageRustleSound?.(c.x, c.y);
    }

    if (emitCascade) {
      propagateBrainStartle(c, this.critters, 125, this.rng, (nearby, delay, isCompanion) => {
        if (nearby.followDelay >= 0) return;
        if (isCompanion || nearby.species === 'songbird' || this.rng.chance(0.55)) {
          nearby.followDelay = delay;
        } else {
          nearby.facingLeft = c.x < nearby.x;
        }
      });
      this.callbacks.onStartle?.(c.x, c.y, 120);
    }
    return true;
  }

  /** React softly when a nearby animal bolts, player hops, or water splashes. */
  onDisturbance(wx: number, wy: number, radius: number, daylightFactor = 1): void {
    const rSq = radius * radius;
    const panicSq = (radius * 0.45) * (radius * 0.45);
    for (const c of this.critters) {
      if (c.alpha < 0.15) continue;
      const dx = c.x - wx;
      const dy = c.y - wy;
      const dSq = dx * dx + dy * dy;
      if (dSq > rSq) continue;
      const d = Math.sqrt(dSq);
      injectBrainDisturbance(c.brain, wx, wy, clamp(1 - d / Math.max(1, radius), 0.25, 0.95));
      if (c.fleeCooldown > 0) continue;
      if (dSq < panicSq && c.hopZ <= 0.1 && this.rng.chance(0.7)) {
        this.fleeCritter(c, { x: wx, y: wy }, daylightFactor, false);
      } else if (c.species === 'songbird' && this.rng.chance(0.65)) {
        c.followDelay = this.rng.range(0.08, 0.22);
      } else if (this.rng.chance(0.65)) {
        c.facingLeft = wx < c.x;
        c.stateTimer = Math.min(c.stateTimer, 0.45);
      }
    }
  }

  onTapWorld(wx: number, wy: number, daylightFactor: number): boolean {
    for (const c of this.critters) {
      if (c.alpha < 0.15) continue;
      const hitRadius = 26 * clamp(c.sizeScale, 0.85, 1.25);
      if (Math.hypot(c.x - wx, c.y - (10 * c.sizeScale + c.perchZ) - wy) < hitRadius) {
        this.fleeCritter(c, { x: wx, y: wy }, daylightFactor, true);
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

    for (const c of this.critters) {
      if (c.species !== 'mouse') {
        if (daylight >= 0.36) {
          c.sheltered = false;
        } else if (daylight < 0.32 && c.hopZ <= 0.1 && !c.sheltered) {
          const cover = findNearestAnchor(c.x, c.y, this.coverAnchors, 220);
          if (!cover || Math.hypot(cover.x - c.x, cover.y - c.y) < 38) {
            c.sheltered = true;
          } else if (c.state === 'idle' || c.state === 'nibble' || c.state === 'peck') {
            if (c.species === 'rabbit') {
              c.hopsRemaining = 0;
              this.startRabbitHop(c, cover, false);
            } else {
              this.startBirdMove(c, cover, false, daylight);
            }
          }
        }
      }

      const targetAlpha =
        c.species === 'mouse'
          ? clamp(0.84 + (1 - daylight) * 0.16, 0.82, 1)
          : c.sheltered || daylight < 0.18
            ? 0
            : 1;
      tickCritterCommon(c, dt, targetAlpha);

      const inView =
        c.alpha > 0.02 &&
        c.x >= minX &&
        c.x <= maxX &&
        c.y >= minY &&
        c.y <= maxY;

      if (!inView) {
        c.sprite.visible = false;
        c.shadow.visible = false;
        continue;
      }

      c.sprite.visible = true;
      c.shadow.visible = true;

      if (c.species === 'rabbit') {
        this.updateRabbit(c, dt, focus, daylight, time);
      } else if (c.species === 'songbird') {
        this.updateSongbird(c, dt, focus, daylight, time);
      } else {
        this.updateMouse(c, dt, focus, daylight, time);
      }

      this.syncTransform(c);
    }
  }

  private tryFollowMentor(c: MeadowCritter, dt: number, daylightFactor: number): boolean {
    if (c.followDelay >= 0) {
      c.followDelay -= dt;
      if (c.followDelay <= 0) {
        c.followDelay = -1;
        if (c.fleeCooldown <= 0) {
          const away = c.mentor ? { x: c.mentor.sx, y: c.mentor.sy } : { x: c.x + 20, y: c.y };
          if (c.mentor && c.mentor.fleeCooldown > 0.4) {
            return this.fleeCritter(c, away, daylightFactor, false);
          }
          const spot = c.mentor
            ? pickTrailingSpot(
                c.mentor,
                this.rng,
                this.world,
                (x, y) => isWalkable(this.world, x, y) && biomeWeightsAt(x, y).meadow >= 0.35
              )
            : null;
          if (spot) {
            if (c.species === 'rabbit') {
              c.hopsRemaining = 0;
              this.startRabbitHop(c, spot, false);
              return true;
            }
            if (c.species === 'songbird') {
              this.startBirdMove(c, spot, false, daylightFactor);
              return true;
            }
            this.startMouseScurry(c, spot, false);
            return true;
          }
        }
      }
      return false;
    }

    if (
      c.mentor &&
      c.fleeCooldown <= 0 &&
      Math.hypot(c.x - c.mentor.x, c.y - c.mentor.y) > 74
    ) {
      c.followDelay = this.rng.range(0.14, 0.32);
    }
    return false;
  }

  private updateRabbit(
    r: RabbitCritter,
    dt: number,
    focus: WildlifeFocus,
    daylightFactor: number,
    time: number
  ): void {
    const isMoving = r.state === 'hop';
    const isForaging = r.state === 'nibble';
    const isResting = r.state === 'idle' || r.sheltered;
    const perc = updateCritterBrainAndWind(
      r,
      dt,
      time,
      this.rng,
      focus,
      isMoving,
      isResting,
      isForaging,
      this.critters
    );
    if (perc.gustAlert && r.fleeCooldown <= 0 && !isMoving) {
      r.facingLeft = !r.facingLeft;
    }

    const calmSitting = focus.sitting && focus.chillFactor > 0.72;
    const nearThreat = isNearThreatMemory(r);
    const threatClose = perc.playerDist < perc.effectiveAlertRadius || nearThreat;
    const immediatePanic =
      perc.playerDist < perc.effectiveFleeRadius * 0.72 ||
      (r.brain.drives.fear >= 0.72 && threatClose);

    if (immediatePanic && r.fleeCooldown <= 0 && r.state !== 'hop') {
      if (this.fleeCritter(r, focus, daylightFactor, true)) return;
    }

    if (r.state === 'hop') {
      r.u += dt / r.moveDuration;
      if (r.rustleCooldown <= 0) {
        r.rustleCooldown = 0.28;
        this.callbacks.onRustleFoliage?.(r.x, r.y, 0.24 * Math.pow(r.sizeScale, 0.9), true);
      }
      if (r.u >= 1) {
        r.x = r.tx;
        r.y = r.ty;
        r.hopZ = 0;
        r.perchZ = r.targetPerchZ;
        r.landSquash = 0.16 * clamp(Math.pow(r.sizeScale, 0.55), 0.78, 1.24);
        this.callbacks.onRustleFoliage?.(r.x, r.y, 0.32 * Math.pow(r.sizeScale, 0.9), true);
        if (r.fleeCooldown > 0.8) {
          this.callbacks.onDustPuff?.(r.x, r.y, 3);
        }
        if (r.sizeScale >= 0.85) {
          this.callbacks.onStepPrint?.(r.x, r.y, Math.atan2(r.ty - r.sy, r.tx - r.sx), r.sizeScale);
        }
        if (r.hopsRemaining > 0) {
          r.hopsRemaining--;
          const next = this.pickSteeredMeadowTarget(r, 'flee', 55, 115, this.coverAnchors, focus);
          if (next) {
            this.startRabbitHop(r, next, true);
            return;
          }
        }
        r.state = 'land';
        r.stateTimer = 0.14;
        r.sprite.texture = this.frames.rabbit['hop-land'];
      } else {
        const t = r.u;
        r.x = r.sx + (r.tx - r.sx) * t;
        r.y = r.sy + (r.ty - r.sy) * t;
        r.perchZ = lerp(r.startPerchZ, r.targetPerchZ, t);
        r.hopZ = Math.sin(t * Math.PI) * r.hopPeakZ;
      }
      return;
    }

    if (this.tryFollowMentor(r, dt, daylightFactor)) return;
    if (r.sheltered) return;
    if (r.state === 'idle' || r.state === 'nibble') {
      stepIdleLook(r, dt, this.rng, 1.8, 4.2);
    }

    // Two-stage vigilance: freeze and look at approaching threat before bolting
    if (
      r.brain.drives.fear >= 0.34 &&
      r.brain.intention !== 'alert' &&
      r.fleeCooldown <= 0 &&
      r.state !== 'land'
    ) {
      r.brain.intention = 'alert';
      r.facingLeft = focus.x < r.x;
      r.state = 'idle';
      r.stateTimer = this.rng.range(0.45, 0.9);
      r.sprite.texture = this.frames.rabbit.idle;
      return;
    }

    r.stateTimer -= dt;
    if (r.stateTimer <= 0) {
      if (r.state === 'land') {
        r.state = 'idle';
        r.stateTimer = this.rng.range(0.8, 2.1);
        r.sprite.texture = this.frames.rabbit.idle;
        if (calmSitting && perc.playerDist < 120) {
          r.facingLeft = focus.x < r.x;
        }
        return;
      }

      const intention = selectUtilityIntention(
        r.brain,
        {
          hasForageSpot: this.forageAnchors.length > 0,
          hasCoverSpot: this.coverAnchors.length > 0,
          hasBaskSpot: false,
          hasPeerNearby: perc.nearestPeerDist < 85,
          hasMentor: Boolean(r.mentor),
          mentorDist: r.mentor ? Math.hypot(r.x - r.mentor.x, r.y - r.mentor.y) : 0,
          playerDist: perc.playerDist,
          calmSitting,
          daylightFactor,
          sheltered: r.sheltered,
          perchZ: r.perchZ,
          nearThreat,
        },
        this.rng
      );

      if (intention === 'flee' && r.fleeCooldown <= 0) {
        if (this.fleeCritter(r, focus, daylightFactor, true)) return;
      }

      if (intention === 'alert') {
        r.facingLeft = focus.x < r.x;
        r.state = 'idle';
        r.stateTimer = this.rng.range(0.7, 1.4);
        r.sprite.texture = this.frames.rabbit.idle;
        return;
      }

      if (intention === 'curious') {
        const target = this.pickSteeredMeadowTarget(
          r,
          'curious',
          30,
          80,
          this.forageAnchors,
          focus,
          r.brain.temperament.calmApproachDist
        );
        if (target) {
          r.hopsRemaining = 0;
          this.startRabbitHop(r, target, false);
          return;
        }
      }

      if (intention === 'social') {
        const peer = tryPeerInteraction(r, this.critters, this.rng, 85);
        if (peer) {
          r.state = 'nibble';
          r.stateTimer = this.rng.range(1.2, 2.0);
          r.sprite.texture = this.frames.rabbit.nibble;
          if (peer.species === 'rabbit' && peer.state === 'idle') {
            peer.state = 'nibble';
            peer.stateTimer = this.rng.range(1.2, 2.0);
            peer.sprite.texture = this.frames.rabbit.nibble;
          }
          return;
        }
      }

      if (intention === 'forage') {
        const nearFlower = findNearestAnchor(r.x, r.y, this.forageAnchors, 48);
        if (nearFlower || r.state !== 'nibble') {
          if (nearFlower || this.rng.chance(0.55)) {
            r.state = 'nibble';
            r.stateTimer = this.rng.range(1.5, 3.0);
            r.sprite.texture = this.frames.rabbit.nibble;
            return;
          }
        }
        const forageTarget = this.pickSteeredMeadowTarget(r, 'forage', 40, 110, this.forageAnchors);
        if (forageTarget) {
          r.hopsRemaining = 0;
          this.startRabbitHop(r, forageTarget, false);
          return;
        }
      }

      if (intention === 'rest') {
        r.state = 'idle';
        r.stateTimer = this.rng.range(1.4, 2.8);
        r.sprite.texture = this.frames.rabbit.idle;
        return;
      }

      const target = this.pickSteeredMeadowTarget(r, intention, 42, 120, this.forageAnchors, focus);
      if (target) {
        r.hopsRemaining = this.rng.chance(0.32) ? 1 : 0;
        this.startRabbitHop(r, target, false);
      } else {
        r.state = 'idle';
        r.stateTimer = this.rng.range(1.2, 2.4);
        r.sprite.texture = this.frames.rabbit.idle;
      }
    }
  }

  private updateSongbird(
    b: SongbirdCritter,
    dt: number,
    focus: WildlifeFocus,
    daylightFactor: number,
    time: number
  ): void {
    const isMoving = b.state === 'hop' || b.state === 'flutter';
    const isForaging = b.state === 'peck';
    const isResting = b.state === 'idle' || b.sheltered;
    const perc = updateCritterBrainAndWind(
      b,
      dt,
      time,
      this.rng,
      focus,
      isMoving,
      isResting,
      isForaging,
      this.critters
    );
    if (perc.gustAlert && b.fleeCooldown <= 0 && !isMoving) {
      b.facingLeft = !b.facingLeft;
    }

    const calmSitting = focus.sitting && focus.chillFactor > 0.72;
    const nearThreat = isNearThreatMemory(b);
    const threatClose = perc.playerDist < perc.effectiveAlertRadius || nearThreat;
    const immediatePanic =
      perc.playerDist < perc.effectiveFleeRadius * 0.74 ||
      (b.brain.drives.fear >= 0.72 && threatClose);

    if (immediatePanic && b.fleeCooldown <= 0 && b.state !== 'flutter') {
      if (this.fleeCritter(b, focus, daylightFactor, true)) return;
    }

    if (b.state === 'hop' || b.state === 'flutter') {
      b.u += dt / b.moveDuration;
      if (b.u >= 1) {
        b.x = b.tx;
        b.y = b.ty;
        b.hopZ = 0;
        b.perchZ = b.targetPerchZ;
        b.landSquash =
          (b.state === 'flutter' ? 0.14 : 0.08) *
          clamp(Math.pow(b.sizeScale, 0.5), 0.8, 1.2);
        if (b.perchZ <= 0.1) {
          this.callbacks.onRustleFoliage?.(b.x, b.y, 0.22 * Math.pow(b.sizeScale, 0.9), true);
        }
        b.state = 'idle';
        b.stateTimer = b.perchZ > 2 ? this.rng.range(1.6, 3.4) : this.rng.range(0.7, 1.8);
        b.sprite.texture = this.frames.songbird.idle;
        if (calmSitting && perc.playerDist < 110) {
          b.facingLeft = focus.x < b.x;
        }
      } else {
        const t = b.u;
        b.x = b.sx + (b.tx - b.sx) * t;
        b.y = b.sy + (b.ty - b.sy) * t;
        b.perchZ = lerp(b.startPerchZ, b.targetPerchZ, t);
        b.hopZ = Math.sin(t * Math.PI) * b.hopPeakZ;
      }
      return;
    }

    if (this.tryFollowMentor(b, dt, daylightFactor)) return;
    if (b.sheltered) return;
    if (b.state === 'peck') {
      b.peckPhase += dt * 11 * b.cadenceScale;
    } else {
      stepIdleLook(b, dt, this.rng, 1.4, 3.4);
    }

    if (
      b.brain.drives.fear >= 0.34 &&
      b.brain.intention !== 'alert' &&
      b.fleeCooldown <= 0
    ) {
      b.brain.intention = 'alert';
      b.facingLeft = focus.x < b.x;
      b.state = 'idle';
      b.stateTimer = this.rng.range(0.45, 0.85);
      b.sprite.texture = this.frames.songbird.idle;
      return;
    }

    b.stateTimer -= dt;
    if (b.stateTimer <= 0) {
      const intention = selectUtilityIntention(
        b.brain,
        {
          hasForageSpot: this.forageAnchors.length > 0,
          hasCoverSpot: this.coverAnchors.length > 0,
          hasBaskSpot: this.perchAnchors.length > 0,
          hasPeerNearby: perc.nearestPeerDist < 78,
          hasMentor: Boolean(b.mentor),
          mentorDist: b.mentor ? Math.hypot(b.x - b.mentor.x, b.y - b.mentor.y) : 0,
          playerDist: perc.playerDist,
          calmSitting,
          daylightFactor,
          sheltered: b.sheltered,
          perchZ: b.perchZ,
          nearThreat,
        },
        this.rng
      );

      if (intention === 'flee' && b.fleeCooldown <= 0) {
        if (this.fleeCritter(b, focus, daylightFactor, true)) return;
      }

      if (intention === 'alert') {
        b.facingLeft = focus.x < b.x;
        b.state = 'idle';
        b.stateTimer = this.rng.range(0.7, 1.3);
        b.sprite.texture = this.frames.songbird.idle;
        return;
      }

      if (intention === 'curious') {
        const target = this.pickSteeredMeadowTarget(
          b,
          'curious',
          26,
          65,
          this.forageAnchors,
          focus,
          b.brain.temperament.calmApproachDist
        );
        if (target) {
          this.startBirdMove(b, target, false, daylightFactor);
          return;
        }
      }

      if (intention === 'social' && b.perchZ <= 0.1) {
        const peer = tryPeerInteraction(b, this.critters, this.rng, 75);
        if (peer) {
          b.state = 'peck';
          b.stateTimer = this.rng.range(0.9, 1.6);
          b.sprite.texture = this.frames.songbird.peck;
          return;
        }
      }

      if (intention === 'rest' && b.perchZ <= 0.1 && this.perchAnchors.length > 0) {
        const perch = findNearestAnchor(b.x, b.y, this.perchAnchors, 145);
        if (perch && Math.hypot(perch.x - b.x, perch.y - b.y) > 22) {
          this.startBirdMove(b, perch, false, daylightFactor, perch);
          return;
        }
      }

      if (intention === 'forage' && b.perchZ <= 0.1) {
        if (b.state !== 'peck' && this.rng.chance(0.6)) {
          b.state = 'peck';
          b.stateTimer = this.rng.range(0.8, 1.8);
          b.sprite.texture = this.frames.songbird.peck;
          return;
        }
        const flowerTarget = this.pickSteeredMeadowTarget(b, 'forage', 26, 65, this.forageAnchors);
        if (flowerTarget) {
          this.startBirdMove(b, flowerTarget, false, daylightFactor);
          return;
        }
      }

      const target = this.pickSteeredMeadowTarget(b, intention, 28, 65, this.forageAnchors, focus);
      if (target && intention !== 'rest') {
        this.startBirdMove(b, target, false, daylightFactor);
      } else {
        b.state = 'idle';
        b.stateTimer = this.rng.range(1.0, 2.2);
        b.sprite.texture = this.frames.songbird.idle;
      }
    }
  }

  private updateMouse(
    m: MouseCritter,
    dt: number,
    focus: WildlifeFocus,
    daylightFactor: number,
    time: number
  ): void {
    const isMoving = m.state === 'scurry';
    const isForaging = m.state === 'sniff';
    const isResting = m.state === 'idle';
    const perc = updateCritterBrainAndWind(
      m,
      dt,
      time,
      this.rng,
      focus,
      isMoving,
      isResting,
      isForaging,
      this.critters
    );
    if (perc.gustAlert && m.fleeCooldown <= 0 && !isMoving) {
      m.facingLeft = !m.facingLeft;
    }

    const calmSitting = focus.sitting && focus.chillFactor > 0.72;
    const nearThreat = isNearThreatMemory(m);
    const threatClose = perc.playerDist < perc.effectiveAlertRadius || nearThreat;
    const immediatePanic =
      perc.playerDist < perc.effectiveFleeRadius * 0.74 ||
      (m.brain.drives.fear >= 0.72 && threatClose);

    if (immediatePanic && m.fleeCooldown <= 0 && m.state !== 'scurry') {
      if (this.fleeCritter(m, focus, daylightFactor, true)) return;
    }

    if (m.state === 'scurry') {
      m.u += dt / m.moveDuration;
      const moveSpeed = (m.briskMove ? 165 : 115) * m.speedScale;
      const isFlee = m.briskMove || m.brain.intention === 'flee';
      const step = stepSteeringLocomotion(m, dt, this.world, this.rng, {
        maxSpeed: moveSpeed,
        seekTarget: m.brain.steerTarget,
        seekWeight: isFlee ? 1.1 : 1.45,
        arriveRadius: 16,
        evadeFocus:
          m.brain.drives.fear > 0.25 || isFlee
            ? { x: focus.x, y: focus.y, vx: focus.vx ?? 0, vy: focus.vy ?? 0 }
            : null,
        evadeRadius: perc.effectiveFleeRadius * 1.25,
        evadeWeight: isFlee ? 2.4 : 1.4,
        wanderWeight: isFlee ? 0.25 : 0.45,
        separationRadius: 30,
        separationWeight: 1.3,
        cohesionWeight: isFlee ? 0.35 : 0.9,
        homeWeight: isFlee ? 0 : 0.6,
        neighbors: this.critters,
        isValidPos: (x, y) => isLandWithinMargin(this.world, x, y, 50) && biomeWeightsAt(x, y).meadow >= 0.35,
      });
      syncFacingFromVelocity(m, 6);
      const actualSpeed = Math.hypot(m.vx, m.vy);
      m.scurryPhase += dt * clamp(actualSpeed / 9.2, 6, 17) * m.cadenceScale;
      if (m.rustleCooldown <= 0) {
        m.rustleCooldown = 0.26;
        this.callbacks.onRustleFoliage?.(m.x, m.y, 0.18 * Math.pow(m.sizeScale, 0.9), true);
      }
      if (step.arrived || step.stalled || m.u >= 1) {
        m.vx = 0;
        m.vy = 0;
        m.brain.steerTarget = null;
        m.state = 'sniff';
        m.stateTimer = this.rng.range(0.8, 1.6);
        m.sprite.texture = this.frames.mouse.sniff;
      } else {
        m.sprite.texture =
          Math.floor(m.scurryPhase) % 2 === 0
            ? this.frames.mouse['scurry-1']
            : this.frames.mouse['scurry-2'];
      }
      return;
    }

    if (this.tryFollowMentor(m, dt, daylightFactor)) return;
    stepIdleLook(m, dt, this.rng, 1.4, 3.2);

    if (
      m.brain.drives.fear >= 0.36 &&
      m.brain.intention !== 'alert' &&
      m.fleeCooldown <= 0
    ) {
      m.brain.intention = 'alert';
      m.facingLeft = focus.x < m.x;
      m.state = 'sniff';
      m.stateTimer = this.rng.range(0.45, 0.85);
      m.sprite.texture = this.frames.mouse.sniff;
      return;
    }

    m.stateTimer -= dt;
    if (m.stateTimer <= 0) {
      const localCover = queryLocalAnchors(m.x, m.y, this.coverAnchors, 210);
      const intention = selectUtilityIntention(
        m.brain,
        {
          hasForageSpot: localCover.length > 0 || this.coverAnchors.length > 0,
          hasCoverSpot: this.coverAnchors.length > 0,
          hasBaskSpot: false,
          hasPeerNearby: perc.nearestPeerDist < 75,
          hasMentor: Boolean(m.mentor),
          mentorDist: m.mentor ? Math.hypot(m.x - m.mentor.x, m.y - m.mentor.y) : 0,
          playerDist: perc.playerDist,
          calmSitting,
          daylightFactor,
          sheltered: m.sheltered,
          perchZ: m.perchZ,
          nearThreat,
        },
        this.rng
      );

      if (intention === 'flee' && m.fleeCooldown <= 0) {
        if (this.fleeCritter(m, focus, daylightFactor, true)) return;
      }

      if (intention === 'alert') {
        m.facingLeft = focus.x < m.x;
        m.state = 'sniff';
        m.stateTimer = this.rng.range(0.65, 1.2);
        m.sprite.texture = this.frames.mouse.sniff;
        return;
      }

      if (intention === 'curious') {
        const target = this.pickSteeredMeadowTarget(
          m,
          'curious',
          32,
          76,
          this.coverAnchors,
          focus,
          m.brain.temperament.calmApproachDist
        );
        if (target) {
          this.startMouseScurry(m, target, false);
          return;
        }
      }

      if (intention === 'social') {
        const peer = tryPeerInteraction(m, this.critters, this.rng, 72);
        if (peer) {
          m.state = 'sniff';
          m.stateTimer = this.rng.range(1.0, 1.8);
          m.sprite.texture = this.frames.mouse.sniff;
          if (peer.species === 'mouse' && peer.state === 'idle') {
            peer.state = 'sniff';
            peer.stateTimer = this.rng.range(1.0, 1.8);
            peer.sprite.texture = this.frames.mouse.sniff;
          }
          return;
        }
      }

      if (intention === 'forage' && m.state === 'idle') {
        m.state = 'sniff';
        m.stateTimer = this.rng.range(0.9, 1.8);
        m.sprite.texture = this.frames.mouse.sniff;
        return;
      }

      if (intention === 'rest') {
        m.state = 'idle';
        m.stateTimer = this.rng.range(1.0, 2.2);
        m.sprite.texture = this.frames.mouse.idle;
        return;
      }

      const target = this.pickSteeredMeadowTarget(m, intention, 45, 110, this.coverAnchors, focus);
      if (target) {
        this.startMouseScurry(m, target, false);
      } else {
        m.state = 'idle';
        m.stateTimer = this.rng.range(1.0, 2.2);
        m.sprite.texture = this.frames.mouse.idle;
      }
    }
  }

  private syncTransform(c: MeadowCritter): void {
    let extraX = 1;
    let extraY = 1;
    if (c.species === 'songbird' && c.state === 'peck') {
      const nod = Math.max(0, Math.sin(c.peckPhase)) * 0.08;
      extraX = 1 + nod * 0.4;
      extraY = 1 - nod;
    } else if (c.species === 'rabbit' && c.state === 'nibble') {
      const nibbleBob = Math.max(0, Math.sin(c.idlePhase * 3.1)) * 0.045;
      extraX = 1 + nibbleBob * 0.35;
      extraY = 1 - nibbleBob;
    } else if (c.species === 'mouse' && c.state === 'sniff') {
      const sniffTwitch = Math.max(0, Math.sin(c.idlePhase * 6.5)) * 0.055;
      extraX = 1 + sniffTwitch * 0.45;
      extraY = 1 - sniffTwitch;
    }
    syncCritterTransform(c, extraX, extraY);
  }

  getSnapshot(): MeadowAnimalSnapshot {
    let visible = 0;
    const rabbitList: MeadowCritter[] = [];
    const songbirdList: MeadowCritter[] = [];
    const mouseList: MeadowCritter[] = [];
    for (const c of this.critters) {
      if (c.sprite.visible) visible++;
      if (c.species === 'rabbit') rabbitList.push(c);
      else if (c.species === 'songbird') songbirdList.push(c);
      else mouseList.push(c);
    }
    return {
      total: this.critters.length,
      visible,
      rabbits: rabbitList.length,
      songbirds: songbirdList.length,
      mice: mouseList.length,
      sizes: {
        rabbit: collectRoundedSizes(rabbitList),
        songbird: collectRoundedSizes(songbirdList),
        mouse: collectRoundedSizes(mouseList),
      },
    };
  }

  getAiSummary() {
    return summarizeCritterBrains(this.critters);
  }
}
