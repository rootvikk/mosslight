import { Container, Texture } from 'pixi.js';
import { Rng, clamp, lerp } from './rng.ts';
import { biomeWeightsAt, isWalkable } from './world.ts';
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
  generatePoissonBiomePoints,
  loadSpeciesFrames,
  notifyMentorMoved,
  pickBiomeWalkableTarget,
  pickTrailingSpot,
  sampleAnimalVariation,
  stepIdleLook,
  stepWindReaction,
  syncCritterTransform,
  tickCritterCommon,
  triggerStartleCascade,
  tryPeerInteraction,
} from './animalUtils.ts';
import type { Bounds, Vec2, World } from './types.ts';
import type { WildlifeFocus } from './wildlife.ts';

const SQUIRREL_FRAMES = ['idle', 'alert', 'scurry-1', 'scurry-2'] as const;

export type SquirrelFrameName = (typeof SQUIRREL_FRAMES)[number];

export interface WoodsAnimalFrames {
  squirrel: Record<SquirrelFrameName, Texture>;
}

let cachedFramesPromise: Promise<WoodsAnimalFrames> | null = null;

/** Load all sprite frames for Mossy Woods roaming animals. */
export function loadWoodsAnimalFrames(): Promise<WoodsAnimalFrames> {
  if (cachedFramesPromise) return cachedFramesPromise;
  cachedFramesPromise = loadSpeciesFrames('squirrel', SQUIRREL_FRAMES).then(
    (squirrel) => ({ squirrel })
  );
  return cachedFramesPromise;
}

interface SquirrelCritter extends BaseCritter {
  species: 'squirrel';
  state: 'idle' | 'alert' | 'scurry';
  scurryPhase: number;
}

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
  sizes: {
    squirrel: number[];
  };
}

const SQUIRREL_TARGET_HEIGHT = 23;
const SQUIRREL_SHADOW_RADII: readonly [number, number] = [9, 3.5];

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
  private readonly critters: SquirrelCritter[] = [];
  private readonly callbacks: WoodsAnimalCallbacks;
  private readonly cohortSampler: () => CohortSpec;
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

    for (const p of world.props) {
      if (biomeWeightsAt(p.x, p.y).woods < 0.42) continue;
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
    this.spawnCompanions(propsContainer);
  }

  private spawnCompanions(propsContainer: Container): void {
    const primary = [...this.critters];
    let remaining = 6;
    const isValidWoods = (x: number, y: number): boolean =>
      isWalkable(this.world, x, y) && biomeWeightsAt(x, y).woods >= 0.34;

    for (const parent of primary) {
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
    };
    this.critters.push(squirrel);
    return squirrel;
  }

  private pickTarget(
    s: SquirrelCritter,
    minDist: number,
    maxDist: number,
    pool: Vec2[],
    bias?: Vec2 | TargetBias
  ): Vec2 | null {
    const spanScale = Math.pow(s.sizeScale, 0.38);
    return pickBiomeWalkableTarget(
      this.world,
      this.rng,
      s,
      minDist * spanScale,
      maxDist * spanScale,
      pool,
      'woods',
      0.34,
      this.critters,
      bias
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
    const dx = target.x - s.x;
    if (Math.abs(dx) > 2) s.facingLeft = dx < 0;
    const dist = Math.hypot(dx, target.y - s.y);
    s.moveDuration = clamp(dist / ((brisk ? 205 : 135) * s.speedScale), 0.28, 1.12);
    s.u = 0;
    s.scurryPhase = 0;
    s.state = 'scurry';
    s.sprite.texture = this.frames.squirrel['scurry-1'];
    if (!brisk && s.fleeCooldown <= 0 && !trunkAnchor) {
      notifyMentorMoved(s, this.critters, this.rng);
    }
  }

  onPlayerWave(x: number, y: number, daylightFactor: number): void {
    if (daylightFactor < 0.18) return;
    for (const s of this.critters) {
      if (s.sheltered) continue;
      const dist = Math.hypot(s.x - x, s.y - y);
      if (dist > 230 || s.state === 'scurry') continue;
      s.facingLeft = x < s.x;
      s.state = 'alert';
      s.stateTimer = this.rng.range(1.2, 2.0);
      s.sprite.texture = this.frames.squirrel.alert;
    }
  }

  private fleeSquirrel(s: SquirrelCritter, awayFrom: Vec2, emitCascade: boolean): boolean {
    s.sheltered = false;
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

    const target = this.pickTarget(s, 75, 145, this.treeAnchors, awayFrom);
    if (!target) return false;
    s.fleeCooldown = 1.6;
    s.followDelay = -1;
    this.startScurry(s, target, true);
    this.callbacks.onRustleFoliage?.(s.x, s.y, 0.4 * Math.pow(s.sizeScale, 0.9));
    this.callbacks.onFoliageRustleSound?.(s.x, s.y);
    this.callbacks.onDustPuff?.(s.x, s.y, 3);

    if (emitCascade) {
      triggerStartleCascade(s, this.critters, 130, this.rng, (nearby, delay, isCompanion) => {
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
    for (const s of this.critters) {
      if (s.alpha < 0.15 || s.fleeCooldown > 0 || s.state === 'scurry') continue;
      const dx = s.x - wx;
      const dy = s.y - wy;
      const dSq = dx * dx + dy * dy;
      if (dSq > rSq) continue;
      if (dSq < panicSq && this.rng.chance(0.65)) {
        this.fleeSquirrel(s, { x: wx, y: wy }, false);
        continue;
      }
      s.facingLeft = wx < s.x;
      s.state = 'alert';
      s.stateTimer = this.rng.range(0.9, 1.7);
      s.sprite.texture = this.frames.squirrel.alert;
    }
  }

  onTapWorld(wx: number, wy: number, _daylightFactor: number): boolean {
    for (const s of this.critters) {
      if (s.alpha < 0.15) continue;
      const hitRadius = 28 * clamp(s.sizeScale, 0.85, 1.25);
      if (Math.hypot(s.x - wx, s.y - (11 * s.sizeScale + s.perchZ) - wy) < hitRadius) {
        this.fleeSquirrel(s, { x: wx, y: wy }, true);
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

    for (const s of this.critters) {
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

      if (stepWindReaction(s, dt, time, this.rng) && s.state === 'idle' && s.fleeCooldown <= 0) {
        s.state = 'alert';
        s.stateTimer = this.rng.range(0.9, 1.5);
        s.sprite.texture = this.frames.squirrel.alert;
      }

      this.updateSquirrel(s, dt, focus);
      let alertPerk = 0;
      let alertTilt = 0;
      if (s.state === 'alert') {
        const flick = Math.pow(Math.max(0, Math.sin(s.idlePhase * 4.6)), 4);
        alertPerk = 0.03 + flick * 0.045;
        alertTilt = (s.facingLeft ? 1 : -1) * flick * 0.038;
      }
      syncCritterTransform(s, 1 - alertPerk * 0.4, 1 + alertPerk, alertTilt);
    }
  }

  private updateSquirrel(s: SquirrelCritter, dt: number, focus: WildlifeFocus): void {
    const playerDist = Math.hypot(s.x - focus.x, s.y - focus.y);
    const calmSitting = focus.sitting && focus.chillFactor > 0.72;
    const fleeRadius =
      (calmSitting ? 34 : focus.sitting ? 54 : 95) *
      clamp(1 + (1 - s.sizeScale) * 0.24, 0.92, 1.12);
    const alertRadius =
      (focus.sitting ? 95 : 155) * clamp(1 + (1 - s.sizeScale) * 0.16, 0.94, 1.08);

    if (playerDist < fleeRadius && s.fleeCooldown <= 0 && s.state !== 'scurry') {
      if (this.fleeSquirrel(s, focus, true)) return;
    }

    if (
      !calmSitting &&
      playerDist < alertRadius &&
      s.state === 'idle' &&
      s.fleeCooldown <= 0
    ) {
      s.facingLeft = focus.x < s.x;
      s.state = 'alert';
      s.stateTimer = this.rng.range(0.9, 1.7);
      s.sprite.texture = this.frames.squirrel.alert;
      return;
    }

    if (s.state === 'scurry') {
      s.u += dt / s.moveDuration;
      s.scurryPhase += dt * 11 * s.cadenceScale;
      if (s.rustleCooldown <= 0) {
        s.rustleCooldown = 0.28;
        this.callbacks.onRustleFoliage?.(s.x, s.y, 0.22 * Math.pow(s.sizeScale, 0.9), true);
      }
      if (s.u >= 1) {
        s.x = s.tx;
        s.y = s.ty;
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
        s.stateTimer = s.perchZ > 2 ? this.rng.range(1.2, 2.4) : this.rng.range(1.0, 2.2);
        s.sprite.texture = this.frames.squirrel.alert;
        if (calmSitting && playerDist < 120) {
          s.facingLeft = focus.x < s.x;
        }
      } else {
        const t = s.u;
        s.x = s.sx + (s.tx - s.sx) * t;
        s.y = s.sy + (s.ty - s.sy) * t;
        s.perchZ = lerp(s.startPerchZ, s.targetPerchZ, t);
        const strideIdx = Math.floor(s.scurryPhase) % 2;
        s.sprite.texture =
          strideIdx === 0
            ? this.frames.squirrel['scurry-1']
            : this.frames.squirrel['scurry-2'];
        // Subtle bounding arc per stride
        s.hopZ = Math.abs(Math.sin(s.scurryPhase * Math.PI * 0.5)) * 4 * s.hopScale;
      }
      return;
    }

    if (s.followDelay >= 0) {
      s.followDelay -= dt;
      if (s.followDelay <= 0) {
        s.followDelay = -1;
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
    } else if (
      s.mentor &&
      s.fleeCooldown <= 0 &&
      Math.hypot(s.x - s.mentor.x, s.y - s.mentor.y) > 78
    ) {
      s.followDelay = this.rng.range(0.14, 0.32);
    }

    if (s.sheltered) return;
    stepIdleLook(s, dt, this.rng, 1.5, 3.6);

    if (
      calmSitting &&
      playerDist > 75 &&
      playerDist < 245 &&
      s.curiousCooldown <= 0 &&
      s.fleeCooldown <= 0
    ) {
      s.curiousCooldown = this.rng.range(2.4, 4.8);
      if (this.rng.chance(0.55)) {
        const pool = this.rng.chance(0.6) ? this.treeAnchors : this.coverAnchors;
        const target = this.pickTarget(s, 36, 86, pool, {
          toward: focus,
          idealApproachDist: 72,
        });
        if (target) {
          this.startScurry(s, target, false);
          return;
        }
      }
    }

    s.stateTimer -= dt;
    if (s.stateTimer <= 0) {
      if (s.perchZ <= 0.1 && this.rng.chance(0.28)) {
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
      if (s.perchZ <= 0.1 && this.rng.chance(0.16)) {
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
      if (s.perchZ <= 0.1 && s.state === 'idle' && this.rng.chance(0.45)) {
        s.state = 'alert';
        s.stateTimer = this.rng.range(1.0, 2.2);
        s.sprite.texture = this.frames.squirrel.alert;
      } else if (s.perchZ <= 0.1 && s.state === 'alert' && this.rng.chance(0.4)) {
        s.state = 'idle';
        s.stateTimer = this.rng.range(1.2, 2.6);
        s.sprite.texture = this.frames.squirrel.idle;
      } else {
        const pool = this.rng.chance(0.7) ? this.treeAnchors : this.coverAnchors;
        const target = this.pickTarget(s, 45, 115, pool);
        if (target) {
          this.startScurry(s, target, false);
        } else {
          s.state = 'idle';
          s.stateTimer = this.rng.range(1.1, 2.4);
          s.sprite.texture = this.frames.squirrel.idle;
        }
      }
    }
  }

  getSnapshot(): WoodsAnimalSnapshot {
    let visible = 0;
    for (const s of this.critters) {
      if (s.sprite.visible) visible++;
    }
    return {
      total: this.critters.length,
      visible,
      squirrels: this.critters.length,
      sizes: {
        squirrel: collectRoundedSizes(this.critters),
      },
    };
  }
}
