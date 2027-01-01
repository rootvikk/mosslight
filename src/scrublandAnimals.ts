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

const LIZARD_FRAMES = ['idle', 'bask', 'dart-1', 'dart-2'] as const;

export type LizardFrameName = (typeof LIZARD_FRAMES)[number];

export interface ScrublandAnimalFrames {
  lizard: Record<LizardFrameName, Texture>;
}

let cachedFramesPromise: Promise<ScrublandAnimalFrames> | null = null;

/** Load all sprite frames for Warm Scrubland roaming animals. */
export function loadScrublandAnimalFrames(): Promise<ScrublandAnimalFrames> {
  if (cachedFramesPromise) return cachedFramesPromise;
  cachedFramesPromise = loadSpeciesFrames('lizard', LIZARD_FRAMES).then(
    (lizard) => ({ lizard })
  );
  return cachedFramesPromise;
}

interface LizardCritter extends BaseCritter {
  species: 'lizard';
  state: 'idle' | 'bask' | 'dart';
  dartPhase: number;
  briskMove: boolean;
}

interface StoneAnchor extends Vec2 {
  stoneX: number;
  stoneY: number;
  baskPerchZ: number;
}

export interface ScrublandAnimalCallbacks {
  onRustleFoliage?: (x: number, y: number, intensity: number, brushOnly?: boolean) => void;
  onFoliageRustleSound?: (x: number, y: number) => void;
  onDustPuff?: (x: number, y: number, count?: number) => void;
  onStepPrint?: (x: number, y: number, angle: number, sizeScale: number) => void;
  onStartle?: (x: number, y: number, radius: number) => void;
}

export interface ScrublandAnimalSnapshot {
  total: number;
  visible: number;
  lizards: number;
  sizes: {
    lizard: number[];
  };
}

const LIZARD_TARGET_HEIGHT = 18;
const LIZARD_SHADOW_RADII: readonly [number, number] = [10, 3.2];

const LIZARD_SIZE_PROFILE: SpeciesSizeProfile = {
  cohorts: [
    { stage: 'young', weight: 0.25, median: 0.78, sigma: 0.04 },
    { stage: 'adult', weight: 0.56, median: 1.0, sigma: 0.055 },
    { stage: 'large', weight: 0.19, median: 1.18, sigma: 0.042 },
  ],
  minScale: 0.72,
  maxScale: 1.25,
  girthAllometry: 0.04,
  aspectSigma: 0.02,
};

/**
 * Manages roaming ground critters in the Warm Scrubland:
 * - Sandy-olive Skinks basking on warm boulders (`stone`) and darting into
 *   scrub bushes and dry grass tufts when approached.
 */
export class ScrublandAnimalSystem {
  private readonly rng = new Rng(8423);
  private readonly sizeRng = new Rng(18423);
  private readonly world: World;
  private readonly frames: ScrublandAnimalFrames;
  private readonly stoneAnchors: StoneAnchor[] = [];
  private readonly coverAnchors: Vec2[] = [];
  private readonly critters: LizardCritter[] = [];
  private readonly callbacks: ScrublandAnimalCallbacks;
  private readonly cohortSampler: () => CohortSpec;
  private elapsed = 0;

  constructor(
    world: World,
    frames: ScrublandAnimalFrames,
    propsContainer: Container,
    callbacks: ScrublandAnimalCallbacks = {}
  ) {
    this.world = world;
    this.frames = frames;
    this.callbacks = callbacks;
    this.cohortSampler = createCohortSampler(LIZARD_SIZE_PROFILE.cohorts, this.sizeRng, 16);

    for (const p of world.props) {
      if (biomeWeightsAt(p.x, p.y).scrubland < 0.42) continue;
      if (p.type === 'stone') {
        const ox = p.x + (this.rng.chance(0.5) ? 24 : -24);
        const oy = p.y + 16;
        if (isWalkable(world, ox, oy)) {
          this.stoneAnchors.push({
            x: ox,
            y: oy,
            stoneX: p.x,
            stoneY: p.y,
            baskPerchZ: 16 * p.scale,
          });
        }
      } else if ((p.type === 'bush' || p.type === 'plant') && isWalkable(world, p.x, p.y)) {
        this.coverAnchors.push({ x: p.x, y: p.y });
      }
    }

    if (this.stoneAnchors.length < 4) {
      for (const c of this.coverAnchors) {
        this.stoneAnchors.push({
          x: c.x,
          y: c.y,
          stoneX: c.x,
          stoneY: c.y,
          baskPerchZ: 0,
        });
      }
    }
    if (this.coverAnchors.length < 4) {
      this.coverAnchors.push(...this.stoneAnchors);
    }

    const seedCandidates: Vec2[] = [...this.stoneAnchors, ...this.coverAnchors];
    const points = generatePoissonBiomePoints(
      world,
      this.rng,
      340,
      'scrubland',
      0.42,
      seedCandidates
    );

    for (let i = 0; i < points.length; i++) {
      if (i > 0 && !this.rng.chance(0.75)) continue;
      this.spawnLizardAt(points[i], propsContainer);
    }
    this.spawnCompanions(propsContainer);
  }

  private spawnCompanions(propsContainer: Container): void {
    const primary = [...this.critters];
    let remaining = 5;
    const isValidScrubland = (x: number, y: number): boolean =>
      isWalkable(this.world, x, y) && biomeWeightsAt(x, y).scrubland >= 0.34;

    for (const parent of primary) {
      if (remaining <= 0) break;
      if (parent.lifeStage === 'young' || !this.rng.chance(0.32)) continue;
      const compPt = findCompanionSite(this.world, this.rng, parent, isValidScrubland, 32, 60);
      if (!compPt) continue;
      const youngCohort: CohortSpec = { stage: 'young', weight: 1, median: 0.78, sigma: 0.04 };
      const companion = this.spawnLizardAt(compPt, propsContainer, youngCohort);
      companion.mentor = parent;
      companion.homeX = parent.homeX;
      companion.homeY = parent.homeY;
      remaining--;
    }
  }

  private spawnLizardAt(
    pt: Vec2,
    propsContainer: Container,
    cohortOverride?: CohortSpec
  ): LizardCritter {
    const idleTex = this.frames.lizard.idle;
    const facingLeft = this.rng.chance(0.5);
    const habitatWeight = biomeWeightsAt(pt.x, pt.y).scrubland;
    const variation = sampleAnimalVariation(
      this.sizeRng,
      LIZARD_SIZE_PROFILE,
      cohortOverride ?? this.cohortSampler(),
      habitatWeight
    );
    const base = createBaseCritter(
      'lizard',
      idleTex,
      LIZARD_TARGET_HEIGHT,
      LIZARD_SHADOW_RADII,
      pt,
      facingLeft,
      propsContainer,
      variation,
      0.5,
      this.rng.range(0.8, 2.8)
    );

    const lizard: LizardCritter = {
      ...base,
      species: 'lizard',
      state: 'idle',
      dartPhase: 0,
      briskMove: false,
    };
    this.critters.push(lizard);
    return lizard;
  }

  private pickTarget(
    l: LizardCritter,
    intention: CritterIntention,
    minDist: number,
    maxDist: number,
    pool: Vec2[],
    focus?: WildlifeFocus,
    idealApproachDist = 70
  ): Vec2 | null {
    const spanScale = Math.pow(l.sizeScale, 0.38);
    return pickBiomeSteeredTarget(
      this.world,
      this.rng,
      l,
      intention,
      minDist * spanScale,
      maxDist * spanScale,
      pool,
      'scrubland',
      0.34,
      this.critters,
      focus,
      idealApproachDist
    );
  }

  private startDart(
    l: LizardCritter,
    target: Vec2,
    brisk: boolean,
    stoneAnchor?: StoneAnchor
  ): void {
    l.sx = l.x;
    l.sy = l.y;
    l.tx = target.x;
    l.ty = target.y;
    l.startPerchZ = l.perchZ;
    l.targetPerchZ = stoneAnchor ? stoneAnchor.baskPerchZ : 0;
    l.zOverride = stoneAnchor ? stoneAnchor.stoneY + 1 : null;
    const isPerchTransition = l.startPerchZ > 0.1 || l.targetPerchZ > 0.1;
    l.brain.steerTarget = isPerchTransition ? null : target;
    const dx = target.x - l.x;
    if (Math.abs(dx) > 2) l.facingLeft = dx < 0;
    const dist = Math.hypot(dx, target.y - l.y);
    const speed = (brisk ? 235 : 150) * l.speedScale;
    if (!isPerchTransition && dist > 1e-2) {
      l.vx = (dx / dist) * speed * 0.5;
      l.vy = ((target.y - l.y) / dist) * speed * 0.5;
    } else {
      l.vx = 0;
      l.vy = 0;
    }
    l.briskMove = brisk;
    l.moveDuration = clamp(dist / speed, 0.24, 1.25);
    l.u = 0;
    l.dartPhase = 0;
    l.state = 'dart';
    l.sprite.texture = this.frames.lizard['dart-1'];
    if (!brisk && l.fleeCooldown <= 0 && !stoneAnchor) {
      notifyMentorMoved(l, this.critters, this.rng);
    }
  }

  onPlayerWave(x: number, y: number, daylightFactor: number): void {
    if (daylightFactor < 0.2) return;
    for (const l of this.critters) {
      if (l.sheltered) continue;
      const dist = Math.hypot(l.x - x, l.y - y);
      const reaction = injectBrainWave(l.brain, x, y, dist);
      if (reaction === 'ignore' || l.state === 'dart') continue;
      l.facingLeft = x < l.x;
      l.state = 'idle';
      l.stateTimer = this.rng.range(1.2, 2.2);
      l.sprite.texture = this.frames.lizard.idle;
    }
  }

  private fleeLizard(l: LizardCritter, awayFrom: Vec2, emitCascade: boolean): boolean {
    l.sheltered = false;
    l.brain.intention = 'flee';
    recordThreatMemory(l.brain, awayFrom.x, awayFrom.y, 0.72);
    const evadeFocus: WildlifeFocus = { x: awayFrom.x, y: awayFrom.y, sitting: false, chillFactor: 0 };
    const target = this.pickTarget(l, 'flee', 70, 145, this.coverAnchors, evadeFocus);
    if (!target) return false;
    l.fleeCooldown = 1.5;
    l.followDelay = -1;
    this.startDart(l, target, true);
    this.callbacks.onRustleFoliage?.(l.x, l.y, 0.32 * Math.pow(l.sizeScale, 0.9));
    this.callbacks.onFoliageRustleSound?.(l.x, l.y);
    this.callbacks.onDustPuff?.(l.x, l.y, 3);

    if (emitCascade) {
      propagateBrainStartle(l, this.critters, 125, this.rng, (nearby, delay, isCompanion) => {
        if (nearby.followDelay >= 0) return;
        if (isCompanion || this.rng.chance(0.45)) {
          nearby.followDelay = delay;
        } else if (nearby.state === 'bask') {
          nearby.facingLeft = l.x < nearby.x;
          nearby.state = 'idle';
          nearby.stateTimer = this.rng.range(1.0, 1.8);
          nearby.sprite.texture = this.frames.lizard.idle;
        }
      });
      this.callbacks.onStartle?.(l.x, l.y, 115);
    }
    return true;
  }

  onDisturbance(wx: number, wy: number, radius: number): void {
    const rSq = radius * radius;
    const panicSq = (radius * 0.45) * (radius * 0.45);
    for (const l of this.critters) {
      if (l.alpha < 0.15) continue;
      const dx = l.x - wx;
      const dy = l.y - wy;
      const dSq = dx * dx + dy * dy;
      if (dSq > rSq) continue;
      injectBrainDisturbance(l.brain, wx, wy, clamp(1 - Math.sqrt(dSq) / Math.max(1, radius), 0.25, 0.95));
      if (l.fleeCooldown > 0 || l.state === 'dart') continue;
      if (dSq < panicSq && this.rng.chance(0.68)) {
        this.fleeLizard(l, { x: wx, y: wy }, false);
        continue;
      }
      l.facingLeft = wx < l.x;
      l.state = 'idle';
      l.stateTimer = this.rng.range(0.9, 1.8);
      l.sprite.texture = this.frames.lizard.idle;
    }
  }

  onTapWorld(wx: number, wy: number, _daylightFactor: number): boolean {
    for (const l of this.critters) {
      if (l.alpha < 0.15) continue;
      const hitRadius = 26 * clamp(l.sizeScale, 0.85, 1.25);
      if (Math.hypot(l.x - wx, l.y - (8 * l.sizeScale + l.perchZ) - wy) < hitRadius) {
        this.fleeLizard(l, { x: wx, y: wy }, true);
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

    for (const l of this.critters) {
      if (daylight >= 0.38) {
        l.sheltered = false;
      } else if (daylight < 0.34 && l.state !== 'dart' && !l.sheltered) {
        const shelter =
          findNearestAnchor(l.x, l.y, this.coverAnchors, 220) ??
          findNearestAnchor(l.x, l.y, this.stoneAnchors, 220);
        if (!shelter || Math.hypot(shelter.x - l.x, shelter.y - l.y) < 40) {
          l.sheltered = true;
        } else {
          this.startDart(l, shelter, false);
        }
      }

      const targetAlpha = l.sheltered || daylight < 0.2 ? 0 : 1;
      tickCritterCommon(l, dt, targetAlpha);

      const inView =
        l.alpha > 0.02 &&
        l.x >= minX &&
        l.x <= maxX &&
        l.y >= minY &&
        l.y <= maxY;

      if (!inView) {
        l.sprite.visible = false;
        l.shadow.visible = false;
        continue;
      }

      l.sprite.visible = true;
      l.shadow.visible = l.perchZ < 4;

      this.updateLizard(l, dt, focus, daylight, time);
      syncCritterTransform(l, 1, 1, 0);
    }
  }

  private updateLizard(
    l: LizardCritter,
    dt: number,
    focus: WildlifeFocus,
    daylight: number,
    time: number
  ): void {
    const isMoving = l.state === 'dart';
    const isResting = l.state === 'bask' || l.state === 'idle' || l.sheltered;
    const perc = updateCritterBrainAndWind(
      l,
      dt,
      time,
      this.rng,
      focus,
      isMoving,
      isResting,
      false,
      this.critters
    );
    if (perc.gustAlert && l.state === 'bask' && l.fleeCooldown <= 0) {
      l.state = 'idle';
      l.stateTimer = this.rng.range(0.9, 1.6);
      l.sprite.texture = this.frames.lizard.idle;
    }

    const calmSitting = focus.sitting && focus.chillFactor > 0.72;
    const nearThreat = isNearThreatMemory(l);
    const threatClose = perc.playerDist < perc.effectiveAlertRadius || nearThreat;
    const immediatePanic =
      perc.playerDist < perc.effectiveFleeRadius * 0.75 ||
      (l.brain.drives.fear >= 0.72 && threatClose);

    if (immediatePanic && l.fleeCooldown <= 0 && l.state !== 'dart') {
      if (this.fleeLizard(l, focus, true)) return;
    }

    if (
      !calmSitting &&
      l.brain.drives.fear >= 0.32 &&
      l.state === 'bask' &&
      l.fleeCooldown <= 0
    ) {
      l.brain.intention = 'alert';
      l.facingLeft = focus.x < l.x;
      l.state = 'idle';
      l.stateTimer = this.rng.range(0.75, 1.4);
      l.sprite.texture = this.frames.lizard.idle;
      return;
    }

    if (l.state === 'dart') {
      l.u += dt / l.moveDuration;
      if (l.rustleCooldown <= 0) {
        l.rustleCooldown = 0.26;
        this.callbacks.onRustleFoliage?.(l.x, l.y, 0.2 * Math.pow(l.sizeScale, 0.9), true);
      }

      const isPerchTransition = l.startPerchZ > 0.1 || l.targetPerchZ > 0.1;
      let finished = false;
      if (isPerchTransition) {
        l.dartPhase += dt * 15 * l.cadenceScale;
        if (l.u >= 1) {
          l.x = l.tx;
          l.y = l.ty;
          l.perchZ = l.targetPerchZ;
          finished = true;
        } else {
          const t = l.u;
          l.x = l.sx + (l.tx - l.sx) * t;
          l.y = l.sy + (l.ty - l.sy) * t;
          l.perchZ = lerp(l.startPerchZ, l.targetPerchZ, t);
        }
      } else {
        const moveSpeed = (l.briskMove ? 235 : 150) * l.speedScale;
        const isFlee = l.briskMove || l.brain.intention === 'flee';
        const step = stepSteeringLocomotion(l, dt, this.world, this.rng, {
          maxSpeed: moveSpeed,
          seekTarget: l.brain.steerTarget,
          seekWeight: isFlee ? 1.15 : 1.45,
          arriveRadius: 16,
          evadeFocus:
            l.brain.drives.fear > 0.25 || isFlee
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
          isValidPos: (x, y) => isLandWithinMargin(this.world, x, y, 50) && biomeWeightsAt(x, y).scrubland >= 0.34,
        });
        syncFacingFromVelocity(l, 6);
        const actualSpeed = Math.hypot(l.vx, l.vy);
        l.dartPhase += dt * clamp(actualSpeed / 12, 7, 20) * l.cadenceScale;
        finished = step.arrived || step.stalled || l.u >= 1;
      }

      if (finished) {
        l.vx = 0;
        l.vy = 0;
        l.brain.steerTarget = null;
        l.hopZ = 0;
        l.perchZ = l.targetPerchZ;
        l.landSquash = 0.08 * clamp(Math.pow(l.sizeScale, 0.55), 0.78, 1.24);
        if (l.perchZ <= 0.1) {
          this.callbacks.onRustleFoliage?.(l.x, l.y, 0.24 * Math.pow(l.sizeScale, 0.9), true);
          if (l.sizeScale >= 0.88) {
            this.callbacks.onStepPrint?.(l.x, l.y, Math.atan2(l.ty - l.sy, l.tx - l.sx), l.sizeScale);
          }
        }
        if (l.perchZ > 2 && daylight >= 0.45 && this.rng.chance(0.7)) {
          l.state = 'bask';
          l.stateTimer = this.rng.range(2.2, 4.4);
          l.sprite.texture = this.frames.lizard.bask;
        } else {
          l.state = 'idle';
          l.stateTimer = this.rng.range(1.1, 2.4);
          l.sprite.texture = this.frames.lizard.idle;
        }
        if (calmSitting && perc.playerDist < 115) {
          l.facingLeft = focus.x < l.x;
        }
      } else {
        const strideIdx = Math.floor(l.dartPhase) % 2;
        l.sprite.texture =
          strideIdx === 0
            ? this.frames.lizard['dart-1']
            : this.frames.lizard['dart-2'];
      }
      return;
    }

    if (l.followDelay >= 0) {
      l.followDelay -= dt;
      if (l.followDelay <= 0) {
        l.followDelay = -1;
        if (l.fleeCooldown <= 0) {
          if (l.mentor && l.mentor.fleeCooldown > 0.4) {
            if (this.fleeLizard(l, { x: l.mentor.sx, y: l.mentor.sy }, false)) return;
          }
          const spot = l.mentor
            ? pickTrailingSpot(
                l.mentor,
                this.rng,
                this.world,
                (x, y) => isWalkable(this.world, x, y) && biomeWeightsAt(x, y).scrubland >= 0.34
              )
            : null;
          if (spot) {
            this.startDart(l, spot, false);
            return;
          }
        }
      }
    } else if (
      l.mentor &&
      l.fleeCooldown <= 0 &&
      Math.hypot(l.x - l.mentor.x, l.y - l.mentor.y) > 78
    ) {
      l.followDelay = this.rng.range(0.14, 0.32);
    }

    if (l.sheltered) return;
    if (l.state === 'idle') {
      stepIdleLook(l, dt, this.rng, 1.8, 4.0);
    }

    if (
      l.brain.drives.fear >= 0.34 &&
      l.brain.intention !== 'alert' &&
      l.fleeCooldown <= 0
    ) {
      l.brain.intention = 'alert';
      l.facingLeft = focus.x < l.x;
      l.state = 'idle';
      l.stateTimer = this.rng.range(0.5, 0.95);
      l.sprite.texture = this.frames.lizard.idle;
      return;
    }

    l.stateTimer -= dt;
    if (l.stateTimer <= 0) {
      const localStones = queryLocalAnchors(l.x, l.y, this.stoneAnchors, 120);
      const intention = selectUtilityIntention(
        l.brain,
        {
          hasForageSpot: this.coverAnchors.length > 0,
          hasCoverSpot: this.coverAnchors.length > 0,
          hasBaskSpot: localStones.length > 0 || l.perchZ > 2,
          hasPeerNearby: perc.nearestPeerDist < 85,
          hasMentor: Boolean(l.mentor),
          mentorDist: l.mentor ? Math.hypot(l.x - l.mentor.x, l.y - l.mentor.y) : 0,
          playerDist: perc.playerDist,
          calmSitting,
          daylightFactor: daylight,
          sheltered: l.sheltered,
          perchZ: l.perchZ,
          nearThreat,
        },
        this.rng
      );

      if (intention === 'flee' && l.fleeCooldown <= 0) {
        if (this.fleeLizard(l, focus, true)) return;
      }

      if (intention === 'alert') {
        l.facingLeft = focus.x < l.x;
        l.state = 'idle';
        l.stateTimer = this.rng.range(0.75, 1.4);
        l.sprite.texture = this.frames.lizard.idle;
        return;
      }

      if (intention === 'curious') {
        const pool = this.rng.chance(0.55) ? this.stoneAnchors : this.coverAnchors;
        const target = this.pickTarget(
          l,
          'curious',
          34,
          82,
          pool,
          focus,
          l.brain.temperament.calmApproachDist
        );
        if (target) {
          this.startDart(l, target, false);
          return;
        }
      }

      if (intention === 'social' && l.perchZ <= 0.1) {
        const peer = tryPeerInteraction(l, this.critters, this.rng, 82);
        if (peer) {
          l.state = 'idle';
          l.stateTimer = this.rng.range(1.2, 2.0);
          l.sprite.texture = this.frames.lizard.idle;
          if (peer.state === 'bask') {
            peer.state = 'idle';
            peer.stateTimer = this.rng.range(1.2, 2.0);
            peer.sprite.texture = this.frames.lizard.idle;
          }
          return;
        }
      }

      if (intention === 'bask') {
        if (l.perchZ <= 0.1) {
          const nearStone = findNearestAnchor(l.x, l.y, this.stoneAnchors, 64);
          if (nearStone && nearStone.baskPerchZ > 6) {
            this.startDart(
              l,
              { x: nearStone.stoneX + this.rng.range(-8, 8), y: nearStone.stoneY + 2 },
              false,
              nearStone
            );
            return;
          }
        }
        l.state = 'bask';
        l.stateTimer = this.rng.range(2.4, 4.6);
        l.sprite.texture = this.frames.lizard.bask;
        return;
      }

      if (intention === 'rest') {
        l.state = 'idle';
        l.stateTimer = this.rng.range(1.2, 2.4);
        l.sprite.texture = this.frames.lizard.idle;
        return;
      }

      const pool = this.rng.chance(0.55) ? this.stoneAnchors : this.coverAnchors;
      const target = this.pickTarget(l, intention, 42, 110, pool, focus);
      if (target) {
        this.startDart(l, target, false);
      } else {
        l.state = 'idle';
        l.stateTimer = this.rng.range(1.2, 2.6);
        l.sprite.texture = this.frames.lizard.idle;
      }
    }
  }

  getSnapshot(): ScrublandAnimalSnapshot {
    let visible = 0;
    for (const l of this.critters) {
      if (l.sprite.visible) visible++;
    }
    return {
      total: this.critters.length,
      visible,
      lizards: this.critters.length,
      sizes: {
        lizard: collectRoundedSizes(this.critters),
      },
    };
  }

  getAiSummary() {
    return summarizeCritterBrains(this.critters);
  }
}
