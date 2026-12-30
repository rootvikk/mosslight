/// <reference types="vite/client" />
import { Assets, Container, Graphics, Sprite, Texture } from 'pixi.js';
import { Rng, clamp } from './rng.ts';
import { biomeWeightsAt, isWalkable } from './world.ts';
import type { RegionKind, Vec2, World } from './types.ts';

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

export interface BaseCritter {
  species: string;
  sprite: Sprite;
  shadow: Graphics;
  baseScale: number;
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

/** Pick a walkable destination within `region`, preferring anchors in `pool` and avoiding `others` / `awayFrom`. */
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
  awayFrom?: Vec2
): Vec2 | null {
  let best: Vec2 | null = null;
  let bestScore = -Infinity;

  for (let i = 0; i < 14; i++) {
    let cx: number;
    let cy: number;
    if (pool.length > 0 && i < 6) {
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

    const dHome = Math.hypot(cx - c.homeX, cy - c.homeY);
    let score = -dHome * 0.45;
    for (const other of others) {
      if (other === c) continue;
      if (Math.hypot(cx - other.x, cy - other.y) < 160) {
        score -= 180;
      }
    }
    if (awayFrom) {
      score += Math.hypot(cx - awayFrom.x, cy - awayFrom.y) * 1.6;
    }
    if (score > bestScore) {
      bestScore = score;
      best = { x: cx, y: cy };
    }
  }

  return best;
}

/** Create the PixiJS Sprite and ground shadow for a roaming critter. */
export function createCritterDisplay(
  idleTex: Texture,
  targetHeight: number,
  shadowRadii: readonly [number, number],
  pt: Vec2,
  facingLeft: boolean,
  propsContainer: Container
): { sprite: Sprite; shadow: Graphics; baseScale: number } {
  const baseScale = targetHeight / idleTex.height;
  const [rx, ry] = shadowRadii;

  const shadow = new Graphics()
    .ellipse(0, 0, rx, ry)
    .fill({ color: 0x454a28, alpha: 0.32 });
  shadow.position.set(pt.x, pt.y - 2);
  shadow.zIndex = pt.y - 0.5;

  const sprite = new Sprite(idleTex);
  sprite.anchor.set(0.5, 1);
  sprite.scale.set((facingLeft ? -1 : 1) * baseScale, baseScale);
  sprite.position.set(pt.x, pt.y);
  sprite.zIndex = pt.y;

  propsContainer.addChild(shadow);
  propsContainer.addChild(sprite);

  return { sprite, shadow, baseScale };
}

/** Sync sprite and shadow position, scale, zIndex, and alpha for a critter. */
export function syncCritterTransform(
  c: BaseCritter,
  extraScaleX = 1,
  extraScaleY = 1
): void {
  const dir = c.facingLeft ? -1 : 1;
  const sx = c.baseScale * (1 + c.landSquash) * extraScaleX;
  const sy = c.baseScale * (1 - c.landSquash * 0.85) * extraScaleY;

  c.sprite.scale.set(dir * sx, sy);
  c.sprite.position.set(c.x, c.y - c.hopZ);
  c.sprite.zIndex = c.y;
  c.sprite.alpha = c.alpha;

  const shadowScale = clamp(1 - c.hopZ * 0.012, 0.45, 1);
  c.shadow.position.set(c.x, c.y - 2);
  c.shadow.scale.set(shadowScale);
  c.shadow.zIndex = c.y - 0.5;
  c.shadow.alpha = c.alpha;
}
