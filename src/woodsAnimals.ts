import { Container, Texture } from 'pixi.js';
import { Rng, clamp } from './rng.ts';
import { biomeWeightsAt, isWalkable } from './world.ts';
import {
  BaseCritter,
  createCritterDisplay,
  generatePoissonBiomePoints,
  loadSpeciesFrames,
  pickBiomeWalkableTarget,
  syncCritterTransform,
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

export interface WoodsAnimalCallbacks {
  onRustleFoliage?: (x: number, y: number, intensity: number) => void;
}

export interface WoodsAnimalSnapshot {
  total: number;
  visible: number;
  squirrels: number;
}

const SQUIRREL_TARGET_HEIGHT = 23;
const SQUIRREL_SHADOW_RADII: readonly [number, number] = [9, 3.5];

/**
 * Manages roaming ground critters in the Mossy Woods:
 * - Russet Squirrels scurrying between tree trunks, stumps, and mossy bushes,
 *   pausing upright with a curled tail.
 */
export class WoodsAnimalSystem {
  private readonly rng = new Rng(7319);
  private readonly world: World;
  private readonly frames: WoodsAnimalFrames;
  private readonly treeAnchors: Vec2[] = [];
  private readonly coverAnchors: Vec2[] = [];
  private readonly critters: SquirrelCritter[] = [];
  private readonly callbacks: WoodsAnimalCallbacks;

  constructor(
    world: World,
    frames: WoodsAnimalFrames,
    propsContainer: Container,
    callbacks: WoodsAnimalCallbacks = {}
  ) {
    this.world = world;
    this.frames = frames;
    this.callbacks = callbacks;

    for (const p of world.props) {
      if (biomeWeightsAt(p.x, p.y).woods < 0.42) continue;
      if (p.type === 'tree' || p.type === 'stump') {
        // Offset slightly from tree/stump center so targets land on walkable ground
        const ox = p.x + (this.rng.chance(0.5) ? 26 : -26);
        const oy = p.y + 18;
        if (isWalkable(world, ox, oy)) {
          this.treeAnchors.push({ x: ox, y: oy });
        }
      } else if ((p.type === 'bush' || p.type === 'plant') && isWalkable(world, p.x, p.y)) {
        this.coverAnchors.push({ x: p.x, y: p.y });
      }
    }

    if (this.treeAnchors.length < 4) {
      this.treeAnchors.push(...this.coverAnchors);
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
  }

  private spawnSquirrelAt(pt: Vec2, propsContainer: Container): void {
    const idleTex = this.frames.squirrel.idle;
    const facingLeft = this.rng.chance(0.5);
    const { sprite, shadow, baseScale } = createCritterDisplay(
      idleTex,
      SQUIRREL_TARGET_HEIGHT,
      SQUIRREL_SHADOW_RADII,
      pt,
      facingLeft,
      propsContainer
    );

    this.critters.push({
      species: 'squirrel',
      sprite,
      shadow,
      baseScale,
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
      moveDuration: 0.45,
      stateTimer: this.rng.range(0.6, 2.4),
      landSquash: 0,
      fleeCooldown: 0,
      alpha: 1,
      state: 'idle',
      scurryPhase: 0,
    });
  }

  private pickTarget(
    s: SquirrelCritter,
    minDist: number,
    maxDist: number,
    pool: Vec2[],
    awayFrom?: Vec2
  ): Vec2 | null {
    return pickBiomeWalkableTarget(
      this.world,
      this.rng,
      s,
      minDist,
      maxDist,
      pool,
      'woods',
      0.34,
      this.critters,
      awayFrom
    );
  }

  private startScurry(s: SquirrelCritter, target: Vec2, brisk: boolean): void {
    s.sx = s.x;
    s.sy = s.y;
    s.tx = target.x;
    s.ty = target.y;
    const dx = target.x - s.x;
    if (Math.abs(dx) > 2) s.facingLeft = dx < 0;
    const dist = Math.hypot(dx, target.y - s.y);
    s.moveDuration = clamp(dist / (brisk ? 205 : 135), 0.32, 1.05);
    s.u = 0;
    s.scurryPhase = 0;
    s.state = 'scurry';
    s.sprite.texture = this.frames.squirrel['scurry-1'];
  }

  onPlayerWave(x: number, y: number, daylightFactor: number): void {
    if (daylightFactor < 0.18) return;
    for (const s of this.critters) {
      const dist = Math.hypot(s.x - x, s.y - y);
      if (dist > 230 || s.state === 'scurry') continue;
      s.facingLeft = x < s.x;
      s.state = 'alert';
      s.stateTimer = this.rng.range(1.2, 2.0);
      s.sprite.texture = this.frames.squirrel.alert;
    }
  }

  onTapWorld(wx: number, wy: number, _daylightFactor: number): boolean {
    for (const s of this.critters) {
      if (s.alpha < 0.15) continue;
      if (Math.hypot(s.x - wx, s.y - 11 - wy) < 28) {
        const target = this.pickTarget(s, 70, 140, this.treeAnchors, { x: wx, y: wy });
        if (target) {
          this.startScurry(s, target, true);
          this.callbacks.onRustleFoliage?.(s.x, s.y, 0.4);
        }
        return true;
      }
    }
    return false;
  }

  update(dt: number, bounds: Bounds, focus: WildlifeFocus): void {
    const daylight = focus.daylightFactor ?? 1;
    const pad = 160;
    const minX = bounds.left - pad;
    const maxX = bounds.right + pad;
    const minY = bounds.top - pad;
    const maxY = bounds.bottom + pad;

    for (const s of this.critters) {
      s.fleeCooldown = Math.max(0, s.fleeCooldown - dt);
      s.landSquash = Math.max(0, s.landSquash - dt * 4.5);

      const targetAlpha = clamp((daylight - 0.1) / 0.25, 0, 1);
      s.alpha += (targetAlpha - s.alpha) * Math.min(1, dt * 3);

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
      s.shadow.visible = true;

      this.updateSquirrel(s, dt, focus);
      syncCritterTransform(s);
    }
  }

  private updateSquirrel(s: SquirrelCritter, dt: number, focus: WildlifeFocus): void {
    const playerDist = Math.hypot(s.x - focus.x, s.y - focus.y);
    const fleeRadius = focus.sitting ? 54 : 95;
    const alertRadius = focus.sitting ? 95 : 155;

    if (playerDist < fleeRadius && s.fleeCooldown <= 0 && s.state !== 'scurry') {
      const target = this.pickTarget(s, 75, 145, this.treeAnchors, focus);
      if (target) {
        s.fleeCooldown = 1.6;
        this.startScurry(s, target, true);
        this.callbacks.onRustleFoliage?.(s.x, s.y, 0.4);
        return;
      }
    }

    if (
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
      s.scurryPhase += dt * 11;
      if (s.u >= 1) {
        s.x = s.tx;
        s.y = s.ty;
        s.hopZ = 0;
        s.landSquash = 0.1;
        s.state = 'alert';
        s.stateTimer = this.rng.range(1.0, 2.2);
        s.sprite.texture = this.frames.squirrel.alert;
      } else {
        const t = s.u;
        s.x = s.sx + (s.tx - s.sx) * t;
        s.y = s.sy + (s.ty - s.sy) * t;
        const strideIdx = Math.floor(s.scurryPhase) % 2;
        s.sprite.texture =
          strideIdx === 0
            ? this.frames.squirrel['scurry-1']
            : this.frames.squirrel['scurry-2'];
        // Subtle bounding arc per stride
        s.hopZ = Math.abs(Math.sin(s.scurryPhase * Math.PI * 0.5)) * 4;
      }
      return;
    }

    s.stateTimer -= dt;
    if (s.stateTimer <= 0) {
      if (s.state === 'idle' && this.rng.chance(0.45)) {
        s.state = 'alert';
        s.stateTimer = this.rng.range(1.0, 2.2);
        s.sprite.texture = this.frames.squirrel.alert;
      } else if (s.state === 'alert' && this.rng.chance(0.4)) {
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
    };
  }
}
