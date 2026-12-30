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
}

type MeadowCritter = RabbitCritter | SongbirdCritter | MouseCritter;

export interface MeadowAnimalCallbacks {
  onBirdFlutter?: (x: number, y: number, daylightFactor: number) => void;
  onRustleFoliage?: (x: number, y: number, intensity: number) => void;
}

export interface MeadowAnimalSnapshot {
  total: number;
  visible: number;
  rabbits: number;
  songbirds: number;
  mice: number;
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

/**
 * Manages roaming ground & low-fluttering critters in the Sunlit Oak Meadow:
 * - Cottontail Rabbits hopping between grass tufts and bushes
 * - Songbirds pecking near flowers and fluttering away when approached
 * - Field Mice scurrying along tall grass and bush cover
 */
export class MeadowAnimalSystem {
  private readonly rng = new Rng(4921);
  private readonly world: World;
  private readonly frames: MeadowAnimalFrames;
  private readonly coverAnchors: Vec2[] = [];
  private readonly forageAnchors: Vec2[] = [];
  private readonly critters: MeadowCritter[] = [];
  private readonly callbacks: MeadowAnimalCallbacks;

  constructor(
    world: World,
    frames: MeadowAnimalFrames,
    propsContainer: Container,
    callbacks: MeadowAnimalCallbacks = {}
  ) {
    this.world = world;
    this.frames = frames;
    this.callbacks = callbacks;

    for (const p of world.props) {
      if (biomeWeightsAt(p.x, p.y).meadow < 0.46) continue;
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

  private pickWalkableTarget(
    c: BaseCritter,
    minDist: number,
    maxDist: number,
    pool: Vec2[],
    awayFrom?: Vec2
  ): Vec2 | null {
    return pickBiomeWalkableTarget(
      this.world,
      this.rng,
      c,
      minDist,
      maxDist,
      pool,
      'meadow',
      0.35,
      this.critters,
      awayFrom
    );
  }

  private spawnCritterAt(species: MeadowSpecies, pt: Vec2, propsContainer: Container): void {
    const idleTex = this.frames[species].idle;
    const facingLeft = this.rng.chance(0.5);
    const { sprite, shadow, baseScale } = createCritterDisplay(
      idleTex,
      TARGET_HEIGHT[species],
      SHADOW_RADII[species],
      pt,
      facingLeft,
      propsContainer
    );

    const base: BaseCritter = {
      species,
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
      moveDuration: 0.4,
      stateTimer: this.rng.range(0.4, 2.2),
      landSquash: 0,
      fleeCooldown: 0,
      alpha: 1,
    };

    if (species === 'rabbit') {
      this.critters.push({
        ...base,
        species: 'rabbit',
        state: 'idle',
        hopsRemaining: 0,
        hopPeakZ: 15,
      });
    } else if (species === 'songbird') {
      this.critters.push({
        ...base,
        species: 'songbird',
        state: 'idle',
        hopPeakZ: 10,
        peckPhase: this.rng.range(0, Math.PI * 2),
      });
    } else {
      this.critters.push({
        ...base,
        species: 'mouse',
        state: 'idle',
        scurryPhase: 0,
      });
    }
  }

  private startRabbitHop(r: RabbitCritter, target: Vec2, brisk: boolean): void {
    r.sx = r.x;
    r.sy = r.y;
    r.tx = target.x;
    r.ty = target.y;
    const dx = target.x - r.x;
    if (Math.abs(dx) > 2) r.facingLeft = dx < 0;
    const dist = Math.hypot(dx, target.y - r.y);
    r.moveDuration = clamp(dist / (brisk ? 185 : 125), 0.28, 0.48);
    r.hopPeakZ = brisk ? this.rng.range(16, 22) : this.rng.range(11, 16);
    r.u = 0;
    r.state = 'hop';
    r.sprite.texture = this.frames.rabbit['hop-air'];
  }

  private startBirdMove(
    b: SongbirdCritter,
    target: Vec2,
    flutter: boolean,
    daylightFactor: number
  ): void {
    b.sx = b.x;
    b.sy = b.y;
    b.tx = target.x;
    b.ty = target.y;
    const dx = target.x - b.x;
    if (Math.abs(dx) > 2) b.facingLeft = dx < 0;
    const dist = Math.hypot(dx, target.y - b.y);
    if (flutter) {
      b.moveDuration = clamp(dist / 210, 0.45, 0.95);
      b.hopPeakZ = this.rng.range(34, 52);
      b.state = 'flutter';
      b.sprite.texture = this.frames.songbird.flutter;
      this.callbacks.onBirdFlutter?.(b.x, b.y, daylightFactor);
    } else {
      b.moveDuration = clamp(dist / 105, 0.24, 0.4);
      b.hopPeakZ = this.rng.range(7, 11);
      b.state = 'hop';
      b.sprite.texture = this.frames.songbird.hop;
    }
    b.u = 0;
  }

  private startMouseScurry(m: MouseCritter, target: Vec2, brisk: boolean): void {
    m.sx = m.x;
    m.sy = m.y;
    m.tx = target.x;
    m.ty = target.y;
    const dx = target.x - m.x;
    if (Math.abs(dx) > 2) m.facingLeft = dx < 0;
    const dist = Math.hypot(dx, target.y - m.y);
    m.moveDuration = clamp(dist / (brisk ? 165 : 115), 0.35, 1.15);
    m.u = 0;
    m.scurryPhase = 0;
    m.state = 'scurry';
    m.sprite.texture = this.frames.mouse['scurry-1'];
  }

  onPlayerWave(x: number, y: number, daylightFactor: number): void {
    if (daylightFactor < 0.2) return;
    for (const c of this.critters) {
      const dist = Math.hypot(c.x - x, c.y - y);
      if (dist > 220) continue;
      if (c.species === 'rabbit' && c.state !== 'hop') {
        const target = this.pickWalkableTarget(c, 35, 85, this.forageAnchors);
        if (target) {
          c.hopsRemaining = 0;
          this.startRabbitHop(c, target, false);
        }
      } else if (c.species === 'songbird' && c.state !== 'flutter') {
        const target = this.pickWalkableTarget(c, 30, 70, this.forageAnchors);
        if (target) {
          this.startBirdMove(c, target, false, daylightFactor);
        }
      }
    }
  }

  onTapWorld(wx: number, wy: number, daylightFactor: number): boolean {
    for (const c of this.critters) {
      if (c.alpha < 0.15) continue;
      if (Math.hypot(c.x - wx, c.y - 10 - wy) < 26) {
        const away = { x: wx, y: wy };
        if (c.species === 'rabbit') {
          const t = this.pickWalkableTarget(c, 60, 120, this.coverAnchors, away);
          if (t) {
            c.hopsRemaining = 1;
            this.startRabbitHop(c, t, true);
          }
        } else if (c.species === 'songbird') {
          const t = this.pickWalkableTarget(c, 110, 190, this.forageAnchors, away);
          if (t) {
            this.startBirdMove(c, t, true, daylightFactor);
          }
        } else {
          const t = this.pickWalkableTarget(c, 65, 120, this.coverAnchors, away);
          if (t) {
            this.startMouseScurry(c, t, true);
          }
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

    for (const c of this.critters) {
      c.fleeCooldown = Math.max(0, c.fleeCooldown - dt);
      c.landSquash = Math.max(0, c.landSquash - dt * 4.5);

      const targetAlpha =
        c.species === 'mouse'
          ? clamp((daylight + 0.25) * 1.15, 0.25, 1)
          : clamp((daylight - 0.15) / 0.25, 0, 1);
      c.alpha += (targetAlpha - c.alpha) * Math.min(1, dt * 3);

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
        this.updateRabbit(c, dt, focus);
      } else if (c.species === 'songbird') {
        this.updateSongbird(c, dt, focus, daylight);
      } else {
        this.updateMouse(c, dt, focus);
      }

      this.syncTransform(c);
    }
  }

  private updateRabbit(r: RabbitCritter, dt: number, focus: WildlifeFocus): void {
    const playerDist = Math.hypot(r.x - focus.x, r.y - focus.y);
    const fleeRadius = focus.sitting ? 60 : 105;

    if (playerDist < fleeRadius && r.fleeCooldown <= 0 && r.state !== 'hop') {
      const target = this.pickWalkableTarget(r, 75, 135, this.coverAnchors, focus);
      if (target) {
        r.hopsRemaining = this.rng.int(1, 2);
        r.fleeCooldown = 1.6;
        this.startRabbitHop(r, target, true);
        this.callbacks.onRustleFoliage?.(r.x, r.y, 0.45);
        return;
      }
    }

    if (r.state === 'hop') {
      r.u += dt / r.moveDuration;
      if (r.u >= 1) {
        r.x = r.tx;
        r.y = r.ty;
        r.hopZ = 0;
        r.landSquash = 0.16;
        if (r.hopsRemaining > 0) {
          r.hopsRemaining--;
          const next = this.pickWalkableTarget(r, 55, 115, this.coverAnchors, focus);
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
        r.hopZ = Math.sin(t * Math.PI) * r.hopPeakZ;
      }
      return;
    }

    r.stateTimer -= dt;
    if (r.stateTimer <= 0) {
      if (r.state === 'land') {
        r.state = 'idle';
        r.stateTimer = this.rng.range(1.3, 3.0);
        r.sprite.texture = this.frames.rabbit.idle;
      } else if (r.state === 'idle' && this.rng.chance(0.45)) {
        r.state = 'nibble';
        r.stateTimer = this.rng.range(1.5, 3.2);
        r.sprite.texture = this.frames.rabbit.nibble;
      } else {
        const target = this.pickWalkableTarget(r, 45, 120, this.forageAnchors);
        if (target) {
          r.hopsRemaining = this.rng.chance(0.35) ? 1 : 0;
          this.startRabbitHop(r, target, false);
        } else {
          r.state = 'idle';
          r.stateTimer = this.rng.range(1.2, 2.5);
          r.sprite.texture = this.frames.rabbit.idle;
        }
      }
    }
  }

  private updateSongbird(
    b: SongbirdCritter,
    dt: number,
    focus: WildlifeFocus,
    daylightFactor: number
  ): void {
    const playerDist = Math.hypot(b.x - focus.x, b.y - focus.y);
    const fleeRadius = focus.sitting ? 52 : 90;

    if (playerDist < fleeRadius && b.fleeCooldown <= 0 && b.state !== 'flutter') {
      const target = this.pickWalkableTarget(b, 120, 210, this.forageAnchors, focus);
      if (target) {
        b.fleeCooldown = 2.2;
        this.startBirdMove(b, target, true, daylightFactor);
        return;
      }
    }

    if (b.state === 'hop' || b.state === 'flutter') {
      b.u += dt / b.moveDuration;
      if (b.u >= 1) {
        b.x = b.tx;
        b.y = b.ty;
        b.hopZ = 0;
        b.landSquash = b.state === 'flutter' ? 0.14 : 0.08;
        b.state = 'idle';
        b.stateTimer = this.rng.range(0.8, 2.0);
        b.sprite.texture = this.frames.songbird.idle;
      } else {
        const t = b.u;
        b.x = b.sx + (b.tx - b.sx) * t;
        b.y = b.sy + (b.ty - b.sy) * t;
        b.hopZ = Math.sin(t * Math.PI) * b.hopPeakZ;
      }
      return;
    }

    if (b.state === 'peck') {
      b.peckPhase += dt * 11;
    }

    b.stateTimer -= dt;
    if (b.stateTimer <= 0) {
      const roll = this.rng.range(0, 1);
      if (b.state !== 'peck' && roll < 0.48) {
        b.state = 'peck';
        b.stateTimer = this.rng.range(0.8, 1.8);
        b.sprite.texture = this.frames.songbird.peck;
      } else if (roll < 0.85) {
        const target = this.pickWalkableTarget(b, 28, 65, this.forageAnchors);
        if (target) {
          this.startBirdMove(b, target, false, daylightFactor);
        } else {
          b.state = 'idle';
          b.stateTimer = this.rng.range(0.9, 1.8);
          b.sprite.texture = this.frames.songbird.idle;
        }
      } else {
        b.state = 'idle';
        b.stateTimer = this.rng.range(1.0, 2.2);
        b.sprite.texture = this.frames.songbird.idle;
      }
    }
  }

  private updateMouse(m: MouseCritter, dt: number, focus: WildlifeFocus): void {
    const playerDist = Math.hypot(m.x - focus.x, m.y - focus.y);
    const fleeRadius = focus.sitting ? 48 : 85;

    if (playerDist < fleeRadius && m.fleeCooldown <= 0 && m.state !== 'scurry') {
      const target = this.pickWalkableTarget(m, 60, 120, this.coverAnchors, focus);
      if (target) {
        m.fleeCooldown = 1.4;
        this.startMouseScurry(m, target, true);
        this.callbacks.onRustleFoliage?.(m.x, m.y, 0.35);
        return;
      }
    }

    if (m.state === 'scurry') {
      m.u += dt / m.moveDuration;
      m.scurryPhase += dt * 13;
      if (m.u >= 1) {
        m.x = m.tx;
        m.y = m.ty;
        m.state = 'sniff';
        m.stateTimer = this.rng.range(0.8, 1.6);
        m.sprite.texture = this.frames.mouse.sniff;
      } else {
        const t = m.u;
        m.x = m.sx + (m.tx - m.sx) * t;
        m.y = m.sy + (m.ty - m.sy) * t;
        m.sprite.texture =
          Math.floor(m.scurryPhase) % 2 === 0
            ? this.frames.mouse['scurry-1']
            : this.frames.mouse['scurry-2'];
      }
      return;
    }

    m.stateTimer -= dt;
    if (m.stateTimer <= 0) {
      if (m.state === 'idle' && this.rng.chance(0.42)) {
        m.state = 'sniff';
        m.stateTimer = this.rng.range(0.9, 1.9);
        m.sprite.texture = this.frames.mouse.sniff;
      } else {
        const target = this.pickWalkableTarget(m, 45, 110, this.coverAnchors);
        if (target) {
          this.startMouseScurry(m, target, false);
        } else {
          m.state = 'idle';
          m.stateTimer = this.rng.range(1.0, 2.2);
          m.sprite.texture = this.frames.mouse.idle;
        }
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
    }
    syncCritterTransform(c, extraX, extraY);
  }

  getSnapshot(): MeadowAnimalSnapshot {
    let visible = 0;
    let rabbits = 0;
    let songbirds = 0;
    let mice = 0;
    for (const c of this.critters) {
      if (c.sprite.visible) visible++;
      if (c.species === 'rabbit') rabbits++;
      else if (c.species === 'songbird') songbirds++;
      else mice++;
    }
    return {
      total: this.critters.length,
      visible,
      rabbits,
      songbirds,
      mice,
    };
  }
}
