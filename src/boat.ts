import { Graphics, Sprite, type Texture } from 'pixi.js';
import { PAL_INT } from './palette.ts';
import { clamp } from './rng.ts';
import { isWalkable, nearestRiverCoords, riverCurrentAt, riverPoint } from './world.ts';
import type { Character } from './character.ts';
import type { Input } from './input.ts';
import type { BoatSprites } from './sprites.ts';
import type { Vec2, World } from './types.ts';

const BOAT_SCALE = 0.72;
const BOAT_MAX_SPEED = 178;
const BOAT_ACCEL = 420;
const BOAT_DRAG = 3.2;
const BOARD_DISTANCE = 102;
const STEER_CADENCE = 7.4;

export interface BoatWaterHooks {
  onRipple: (i: number, u: number, size: number, drift: number) => void;
  onDisturbFish: (x: number, y: number, radius: number) => void;
  onRowStroke?: (x: number, y: number) => void;
  onBladeSplash?: (x: number, y: number) => void;
  onPowerStroke?: (x: number, y: number) => void;
}

/**
 * Checks whether a point is valid river water for the boat hull.
 * Uses the full hull footprint so only the very tip of the bow/stern can nudge the bank.
 */
function isBoatWater(world: World, x: number, y: number): boolean {
  const pad = 48;
  if (x < pad || y < pad || x > world.W - pad || y > world.H - pad) return false;
  if (!world.mask.at(x, y)) return false;

  const rx = 34;
  const ry = 14;
  return (
    world.mask.at(x + rx, y) &&
    world.mask.at(x - rx, y) &&
    world.mask.at(x, y + ry) &&
    world.mask.at(x, y - ry) &&
    world.mask.at(x + rx * 0.7, y + ry * 0.7) &&
    world.mask.at(x - rx * 0.7, y + ry * 0.7) &&
    world.mask.at(x + rx * 0.7, y - ry * 0.7) &&
    world.mask.at(x - rx * 0.7, y - ry * 0.7)
  );
}

/**
 * Finds a walkable riverbank point within reach of the boat, or null if the boat
 * is out in the middle of the river.
 */
export function findDisembarkPoint(world: World, bx: number, by: number): Vec2 | null {
  const radii = [52, 66, 80, 94];
  let best: Vec2 | null = null;
  let bestDistSq = Infinity;

  for (const rad of radii) {
    for (let k = 0; k < 16; k++) {
      const ang = (k / 16) * Math.PI * 2;
      const px = bx + Math.cos(ang) * rad;
      const py = by + Math.sin(ang) * rad;
      if (world.mask.at(px, py)) continue;
      if (!isWalkable(world, px, py)) continue;
      const dSq = (px - bx) * (px - bx) + (py - by) * (py - by);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = { x: px, y: py };
      }
    }
    if (best) return best;
  }
  return null;
}

const DEFAULT_BOAT_INTERVAL = 1000;
const MIN_BOAT_SPACING = 520;
const RIVER_EDGE_MARGIN = 260;

function riverWidthAt(world: World, idx: number): number {
  const clamped = Math.max(0, Math.min(world.river.left.length - 1, Math.round(idx)));
  const l = world.river.left[clamped];
  const r = world.river.right[clamped];
  return Math.hypot(r.x - l.x, r.y - l.y);
}

function isFarEnough(pt: Vec2, existing: readonly Vec2[], minSpacing: number): boolean {
  const minSq = minSpacing * minSpacing;
  for (const e of existing) {
    const dx = pt.x - e.x;
    const dy = pt.y - e.y;
    if (dx * dx + dy * dy < minSq) return false;
  }
  return true;
}

function buildBankUs(width: number, leftBank: boolean): number[] {
  const dists = [58, 46, 70, 82];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const d of dists) {
    const uEdge = clamp(d / Math.max(120, width), 0.06, 0.34);
    const u = Number((leftBank ? uEdge : 1 - uEdge).toFixed(4));
    if (!seen.has(u)) {
      seen.add(u);
      out.push(u);
    }
  }
  return out;
}

function findAnchorNearIndex(
  world: World,
  baseIdx: number,
  preferLeft: boolean,
  existing: readonly Vec2[] = [],
  minSpacing = MIN_BOAT_SPACING
): Vec2 | null {
  const maxRiverIdx = world.river.center.length - 3;
  const sideOrder = [preferLeft, !preferLeft];

  for (const leftBank of sideOrder) {
    for (const maxDisembarkDist of [86, Infinity]) {
      for (let offset = 0; offset <= 16; offset++) {
        for (const sign of offset === 0 ? [0] : [1, -1]) {
          const idx = clamp(baseIdx + offset * sign, 2, maxRiverIdx);
          const width = riverWidthAt(world, idx);
          for (const uStep of buildBankUs(width, leftBank)) {
            const pt = riverPoint(world.river, idx, uStep);
            if (!isBoatWater(world, pt.x, pt.y)) continue;
            if (!isFarEnough(pt, existing, minSpacing)) continue;
            const disembark = findDisembarkPoint(world, pt.x, pt.y);
            if (!disembark) continue;
            if (Math.hypot(disembark.x - pt.x, disembark.y - pt.y) <= maxDisembarkDist) {
              return { x: pt.x, y: pt.y };
            }
          }
        }
      }
    }
  }

  return null;
}

/**
 * Finds a river-edge anchor point near the player's starting location.
 */
export function findBoatAnchor(world: World): Vec2 {
  const rc = nearestRiverCoords(world.river, world.start.x, world.start.y);
  const left = riverPoint(world.river, rc.i, 0);
  const right = riverPoint(world.river, rc.i, 1);
  const dLeft = Math.hypot(world.start.x - left.x, world.start.y - left.y);
  const dRight = Math.hypot(world.start.x - right.x, world.start.y - right.y);
  return findAnchorNearIndex(world, rc.i, dLeft <= dRight) ?? { x: rc.x, y: rc.y };
}

/**
 * Places moored boats at distinct arc-length intervals along the entire river,
 * anchored on alternating walkable riverbanks and including one near spawn.
 */
export function findBoatAnchors(world: World, interval = DEFAULT_BOAT_INTERVAL): Vec2[] {
  const center = world.river.center;
  const n = center.length;
  if (n < 6) return [findBoatAnchor(world)];

  const cumArc: number[] = [0];
  for (let i = 1; i < n; i++) {
    cumArc.push(
      cumArc[i - 1] + Math.hypot(center[i].x - center[i - 1].x, center[i].y - center[i - 1].y)
    );
  }

  let minIdx = 2;
  let maxIdx = n - 3;
  let foundBounds = false;
  for (let i = 2; i <= n - 3; i++) {
    const p = center[i];
    const inside =
      p.x >= RIVER_EDGE_MARGIN &&
      p.x <= world.W - RIVER_EDGE_MARGIN &&
      p.y >= RIVER_EDGE_MARGIN &&
      p.y <= world.H - RIVER_EDGE_MARGIN;
    if (!inside) continue;
    if (!foundBounds) {
      minIdx = i;
      foundBounds = true;
    }
    maxIdx = i;
  }

  const startAnchor = findBoatAnchor(world);
  const startRc = nearestRiverCoords(world.river, startAnchor.x, startAnchor.y);
  const startIsLeft = startRc.u < 0.5;
  const startIdxClamped = clamp(startRc.i, 0, n - 1);
  const i0 = Math.floor(startIdxClamped);
  const i1 = Math.min(n - 1, i0 + 1);
  const frac = startIdxClamped - i0;
  const startArc = cumArc[i0] + (cumArc[i1] - cumArc[i0]) * frac;

  const minArc = Math.min(cumArc[minIdx], startArc);
  const maxArc = Math.max(cumArc[maxIdx], startArc);
  const upSpan = Math.max(0, startArc - minArc);
  const downSpan = Math.max(0, maxArc - startArc);
  const upCount = upSpan >= interval * 0.5 ? Math.max(1, Math.round(upSpan / interval)) : 0;
  const downCount = downSpan >= interval * 0.5 ? Math.max(1, Math.round(downSpan / interval)) : 0;

  const indexAtArc = (targetArc: number): number => {
    let best = minIdx;
    let bestDiff = Infinity;
    for (let i = minIdx; i <= maxIdx; i++) {
      const diff = Math.abs(cumArc[i] - targetArc);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = i;
      }
    }
    return best;
  };

  const placed: Array<{ i: number; pt: Vec2 }> = [{ i: startRc.i, pt: startAnchor }];
  const anchors: Vec2[] = [startAnchor];
  const spacing = Math.min(MIN_BOAT_SPACING, interval * 0.55);

  const tryPlaceAtStep = (stepOffset: number, targetArc: number): void => {
    const idx = indexAtArc(targetArc);
    const preferLeft = Math.abs(stepOffset) % 2 === 1 ? !startIsLeft : startIsLeft;
    const pt = findAnchorNearIndex(world, idx, preferLeft, anchors, spacing);
    if (!pt) return;
    const rc = nearestRiverCoords(world.river, pt.x, pt.y);
    placed.push({ i: rc.i, pt });
    anchors.push(pt);
  };

  for (let k = 1; k <= upCount; k++) {
    const targetArc = startArc - (k / upCount) * upSpan;
    tryPlaceAtStep(-k, targetArc);
  }
  for (let k = 1; k <= downCount; k++) {
    const targetArc = startArc + (k / downCount) * downSpan;
    tryPlaceAtStep(k, targetArc);
  }

  placed.sort((a, b) => a.i - b.i);
  return placed.map((entry) => entry.pt);
}

export class Boat {
  readonly sprite: Sprite;
  readonly nearPaddle: Sprite;
  readonly farPaddle: Sprite;
  private readonly idleTexture: Texture;
  private readonly rowingTexture: Texture;
  private readonly baseScaleX: number;
  private readonly baseScaleY: number;
  private readonly paddleScaleX: number;
  private readonly paddleScaleY: number;

  x: number;
  y: number;
  vx = 0;
  vy = 0;
  occupied = false;
  steering = false;
  atEdge = true;
  canBoard = false;
  canExit = false;
  facingSign: 1 | -1 = 1;
  disembarkPt: Vec2 | null = null;

  private steerPhase = 0;
  private steerBlend = 0;
  private lastStrokeIndex = -1;
  private wakeTimer = 0;
  private idleRippleTimer = 1.4;
  private boostCooldown = 0;
  private prevBoostKey = false;
  private powerStrokeFlash = 0;
  private prevDipSubmerged = false;
  private nearBladeTip: Vec2 | null = null;
  private farBladeTip: Vec2 | null = null;
  private readonly wakeTrail: Array<{ x: number; y: number; vx: number; vy: number; age: number; life: number }> = [];

  constructor(frames: BoatSprites, anchor: Vec2) {
    this.x = anchor.x;
    this.y = anchor.y;
    const phaseHash = ((anchor.x * 0.013 + anchor.y * 0.017) % 1 + 1) % 1;
    this.idleRippleTimer = 1.0 + phaseHash * 1.4;
    this.idleTexture = frames.idle.texture;
    this.rowingTexture = frames.rowing.texture;

    this.sprite = new Sprite(this.idleTexture);
    this.sprite.anchor.set(0.5, 0.72);
    this.baseScaleX = (BOAT_SCALE * frames.idle.w) / frames.idle.texture.width;
    this.baseScaleY = (BOAT_SCALE * frames.idle.h) / frames.idle.texture.height;
    this.sprite.scale.set(-this.baseScaleX, this.baseScaleY);
    this.sprite.position.set(this.x, this.y);
    this.sprite.zIndex = this.y;

    this.paddleScaleX = (BOAT_SCALE * frames.paddle.w * 1.15) / frames.paddle.texture.width;
    this.paddleScaleY = (BOAT_SCALE * frames.paddle.h * 1.15) / frames.paddle.texture.height;

    this.nearPaddle = new Sprite(frames.paddle.texture);
    this.nearPaddle.anchor.set(0.14, 0.5);
    this.nearPaddle.scale.set(this.paddleScaleX, this.paddleScaleY);
    this.nearPaddle.visible = false;

    this.farPaddle = new Sprite(frames.paddle.texture);
    this.farPaddle.anchor.set(0.14, 0.5);
    this.farPaddle.scale.set(this.paddleScaleX * 0.92, this.paddleScaleY * 0.92);
    this.farPaddle.visible = false;
  }

  enter(character: Character, t: number): void {
    if (this.occupied) return;
    this.occupied = true;
    this.canBoard = false;
    this.canExit = this.atEdge;
    this.wakeTimer = 0;
    this.lastStrokeIndex = -1;
    this.boostCooldown = 0.25;
    this.prevBoostKey = true;
    this.powerStrokeFlash = 0;
    this.prevDipSubmerged = false;
    character.updateInBoat(
      this.x,
      this.y - 6,
      this.facingSign,
      this.steerPhase,
      this.steerBlend,
      t,
      this.sprite.zIndex
    );
  }

  exit(character: Character, t: number): boolean {
    if (!this.occupied || !this.atEdge || !this.disembarkPt) return false;
    this.occupied = false;
    this.steering = false;
    this.canExit = false;
    this.vx = 0;
    this.vy = 0;
    character.exitBoat(this.disembarkPt.x, this.disembarkPt.y, t);
    return true;
  }

  private static hitsOtherBoat(self: Boat, x: number, y: number, others?: readonly Boat[]): boolean {
    if (!others) return false;
    const rx = 104;
    const ry = 40;
    for (const o of others) {
      if (o === self) continue;
      const curNx = (self.x - o.x) / rx;
      const curNy = (self.y - o.y) / ry;
      const nextNx = (x - o.x) / rx;
      const nextNy = (y - o.y) / ry;
      const nextDistSq = nextNx * nextNx + nextNy * nextNy;
      if (nextDistSq < 1 && nextDistSq < curNx * curNx + curNy * curNy) {
        return true;
      }
    }
    return false;
  }

  update(
    dt: number,
    t: number,
    input: Input,
    world: World,
    character: Character,
    hooks?: BoatWaterHooks,
    otherBoats?: readonly Boat[],
    inView = true,
    allowBoard = true
  ): void {
    if (this.occupied) {
      this.boostCooldown = Math.max(0, this.boostCooldown - dt);
      this.powerStrokeFlash = Math.max(0, this.powerStrokeFlash - dt * 2.4);

      const k = input.keys;
      let mx = 0;
      let my = 0;
      if (k.has('a') || k.has('arrowleft')) mx -= 1;
      if (k.has('d') || k.has('arrowright')) mx += 1;
      if (k.has('w') || k.has('arrowup')) my -= 1;
      if (k.has('s') || k.has('arrowdown')) my += 1;
      if (Math.abs(input.virtualMove.x) > 0.08) mx += input.virtualMove.x;
      if (Math.abs(input.virtualMove.y) > 0.08) my += input.virtualMove.y;

      const len = Math.hypot(mx, my);
      this.steering = len > 0.05;
      if (len > 1) {
        mx /= len;
        my /= len;
      }

      const rcNow = nearestRiverCoords(world.river, this.x, this.y);
      const current = riverCurrentAt(world.river, rcNow.i, rcNow.u);

      if (this.steering) {
        // Rhythmic oar-dip acceleration surge synced to the paddle stroke
        const dipFactor = 0.62 + 0.56 * Math.max(0, Math.sin(this.steerPhase));
        this.vx += mx * BOAT_ACCEL * dipFactor * dt;
        this.vy += my * BOAT_ACCEL * dipFactor * dt;
        if (Math.abs(mx) > 0.12) {
          this.facingSign = mx >= 0 ? 1 : -1;
        }
      }

      // Gentle downstream river current drift while afloat
      this.vx += current.vx * 0.42 * BOAT_DRAG * dt;
      this.vy += current.vy * 0.42 * BOAT_DRAG * dt;

      // Spacebar power-stroke glide boost
      const boostDown = k.has(' ');
      if (boostDown && !this.prevBoostKey && this.boostCooldown <= 0) {
        let bx = mx;
        let by = my;
        if (len <= 0.05) {
          const curSpeed = Math.hypot(this.vx, this.vy);
          if (curSpeed > 18) {
            bx = this.vx / curSpeed;
            by = this.vy / curSpeed;
          } else {
            bx = this.facingSign;
            by = 0;
          }
        }
        const bLen = Math.hypot(bx, by) || 1;
        this.vx += (bx / bLen) * 145;
        this.vy += (by / bLen) * 145;
        this.boostCooldown = 1.15;
        this.powerStrokeFlash = 1.0;
        hooks?.onPowerStroke?.(this.x, this.y);
        hooks?.onRipple(rcNow.i, rcNow.u, 17, 1.0);
        hooks?.onDisturbFish(this.x, this.y, 165);
      }
      this.prevBoostKey = boostDown;

      // Water drag & speed cap (momentarily raised during power-stroke glide)
      const drag = Math.exp(-BOAT_DRAG * dt);
      this.vx *= drag;
      this.vy *= drag;
      const speed = Math.hypot(this.vx, this.vy);
      const maxSpeed = BOAT_MAX_SPEED + this.powerStrokeFlash * 85;
      if (speed > maxSpeed) {
        const s = maxSpeed / speed;
        this.vx *= s;
        this.vy *= s;
      }

      const stepX = this.vx * dt;
      const stepY = this.vy * dt;
      if (
        isBoatWater(world, this.x + stepX, this.y) &&
        !Boat.hitsOtherBoat(this, this.x + stepX, this.y, otherBoats)
      ) {
        this.x += stepX;
      } else {
        this.vx *= 0.25;
      }
      if (
        isBoatWater(world, this.x, this.y + stepY) &&
        !Boat.hitsOtherBoat(this, this.x, this.y + stepY, otherBoats)
      ) {
        this.y += stepY;
      } else {
        this.vy *= 0.25;
      }

      // Rowing / steering animation phase
      const targetBlend = this.steering ? 1 : Math.min(1, speed / 95);
      this.steerBlend += (targetBlend - this.steerBlend) * Math.min(1, dt * 8);
      if (this.steering || speed > 12) {
        this.steerPhase += dt * (STEER_CADENCE * (0.55 + 0.45 * this.steerBlend));
      }

      const strokeIdx = Math.floor(this.steerPhase / Math.PI);
      if (this.steering && strokeIdx !== this.lastStrokeIndex) {
        this.lastStrokeIndex = strokeIdx;
        hooks?.onRowStroke?.(this.x, this.y);
        const rc = nearestRiverCoords(world.river, this.x, this.y);
        hooks?.onRipple(rc.i, rc.u, 14, 0.9);
      }

      // Continuous wake trail & water ripples proportional to boat speed
      this.wakeTimer -= dt;
      if (speed > 20 && this.wakeTimer <= 0) {
        this.wakeTimer = Math.max(0.08, 0.26 - (speed / BOAT_MAX_SPEED) * 0.16);
        this.wakeTrail.push({
          x: this.x - (this.vx / (speed || 1)) * 22,
          y: this.y + 4 - (this.vy / (speed || 1)) * 12,
          vx: this.vx,
          vy: this.vy,
          age: 0,
          life: 0.95,
        });
        if (this.wakeTrail.length > 26) this.wakeTrail.shift();

        const rc = nearestRiverCoords(world.river, this.x, this.y);
        hooks?.onRipple(rc.i, rc.u, 10 + (speed / BOAT_MAX_SPEED) * 10, 0.85);
        hooks?.onDisturbFish(this.x, this.y, 130);
      }

      this.disembarkPt = findDisembarkPoint(world, this.x, this.y);
      this.atEdge = this.disembarkPt !== null;
      this.canExit = this.atEdge;
      this.canBoard = false;
    } else {
      this.steering = false;
      this.prevBoostKey = false;
      this.powerStrokeFlash = 0;
      this.prevDipSubmerged = false;
      this.steerBlend = Math.max(0, this.steerBlend - dt * 6);
      this.vx *= Math.exp(-BOAT_DRAG * dt);
      this.vy *= Math.exp(-BOAT_DRAG * dt);

      this.disembarkPt = findDisembarkPoint(world, this.x, this.y);
      this.atEdge = this.disembarkPt !== null;
      const dist = Math.hypot(character.x - this.x, character.y - this.y);
      this.canBoard = allowBoard && this.atEdge && dist <= BOARD_DISTANCE;
      this.canExit = false;

      // Gentle anchored water ripples (only while near view so off-screen boats don't saturate ripples)
      this.idleRippleTimer -= dt;
      if (this.idleRippleTimer <= 0) {
        this.idleRippleTimer = 2.2;
        if (inView) {
          const rc = nearestRiverCoords(world.river, this.x, this.y);
          hooks?.onRipple(rc.i, rc.u, 13, 0.35);
        }
      }
    }

    // Age wake trail
    for (let i = this.wakeTrail.length - 1; i >= 0; i--) {
      this.wakeTrail[i].age += dt;
      if (this.wakeTrail[i].age >= this.wakeTrail[i].life) {
        this.wakeTrail.splice(i, 1);
      }
    }

    // Apply boat sprite transform (gentle water bob + rowing rock)
    const bob = Math.sin(t * 2.0) * 1.4 + Math.sin(this.steerPhase * 2) * 1.1 * this.steerBlend;
    const rock = Math.sin(t * 1.3) * 0.022 + Math.sin(this.steerPhase) * 0.068 * this.steerBlend;
    const squash = Math.sin(this.steerPhase * 2) * 0.026 * this.steerBlend;

    // Raw sprite has bow on left; flip horizontally when facing right
    const flipScale = this.facingSign > 0 ? -1 : 1;
    this.sprite.scale.set(flipScale * this.baseScaleX * (1 - squash * 0.5), this.baseScaleY * (1 + squash));
    this.sprite.position.set(this.x, this.y + bob);
    this.sprite.rotation = rock;
    this.sprite.zIndex = this.y;

    if (this.occupied) {
      character.updateInBoat(
        this.x,
        this.y - 6 + bob,
        this.facingSign,
        this.steerPhase,
        this.steerBlend,
        t,
        this.sprite.zIndex
      );
    }

    this.updatePaddles(bob, hooks);
  }

  private updatePaddles(bob: number, hooks?: BoatWaterHooks): void {
    const show = this.occupied && this.steerBlend > 0.08;
    const targetTex = show ? this.rowingTexture : this.idleTexture;
    if (this.sprite.texture !== targetTex) {
      this.sprite.texture = targetTex;
    }

    this.nearPaddle.visible = show;
    this.farPaddle.visible = show;
    if (!show) {
      this.nearBladeTip = null;
      this.farBladeTip = null;
      this.prevDipSubmerged = false;
      return;
    }

    const alpha = Math.min(1, this.steerBlend * 1.5);
    this.nearPaddle.alpha = alpha;
    this.farPaddle.alpha = alpha * 0.92;

    const sweep = Math.cos(this.steerPhase); // -1 (aft) .. +1 (forward)
    const dip = Math.sin(this.steerPhase); // > 0 in water, < 0 lifted
    const submerged = dip > 0.05;

    // Paddle sprite points right (+X) from handle to blade.
    // Near-side paddle dips downward-outward from the gunwale oarlock.
    const nearPivotX = this.x - this.facingSign * 3;
    const nearPivotY = this.y - 8 + bob;
    const nearAngle =
      this.facingSign > 0
        ? 1.25 - sweep * 0.52 + dip * 0.12
        : Math.PI - (1.25 - sweep * 0.52 + dip * 0.12);
    this.nearPaddle.position.set(nearPivotX, nearPivotY);
    this.nearPaddle.rotation = nearAngle;
    this.nearPaddle.scale.set(this.paddleScaleX, this.facingSign > 0 ? this.paddleScaleY : -this.paddleScaleY);
    this.nearPaddle.zIndex = this.sprite.zIndex + 0.8;

    const bladeReach = 34;
    this.nearBladeTip = submerged
      ? {
          x: nearPivotX + Math.cos(nearAngle) * bladeReach,
          y: nearPivotY + Math.sin(nearAngle) * bladeReach,
        }
      : null;

    // Far-side paddle sweeps behind the far gunwale
    const farPivotX = this.x + this.facingSign * 5;
    const farPivotY = this.y - 21 + bob;
    const farAngle =
      this.facingSign > 0
        ? -1.15 - sweep * 0.45 + dip * 0.1
        : Math.PI - (-1.15 - sweep * 0.45 + dip * 0.1);
    this.farPaddle.position.set(farPivotX, farPivotY);
    this.farPaddle.rotation = farAngle;
    this.farPaddle.scale.set(
      this.paddleScaleX * 0.92,
      this.facingSign > 0 ? this.paddleScaleY * 0.92 : -this.paddleScaleY * 0.92
    );
    this.farPaddle.zIndex = this.sprite.zIndex - 0.5;
    this.farBladeTip = submerged
      ? {
          x: farPivotX + Math.cos(farAngle) * (bladeReach * 0.85),
          y: farPivotY + Math.sin(farAngle) * (bladeReach * 0.85),
        }
      : null;

    const justDipped = dip > 0.25 && !this.prevDipSubmerged;
    this.prevDipSubmerged = dip > 0.25;
    if (justDipped && this.steering) {
      if (this.nearBladeTip) hooks?.onBladeSplash?.(this.nearBladeTip.x, this.nearBladeTip.y);
      if (this.farBladeTip) hooks?.onBladeSplash?.(this.farBladeTip.x, this.farBladeTip.y);
    }
  }

  /**
   * Draws water wakes, bow ripples, and oar-stroke splashes beneath the boat.
   */
  drawWake(g: Graphics, t: number): void {
    const speed = Math.hypot(this.vx, this.vy);
    const speedNorm = Math.min(1, speed / BOAT_MAX_SPEED);

    // Subtle waterline ring around the hull
    const ringPulse = 0.5 + 0.5 * Math.sin(t * 2.2);
    g.ellipse(this.x, this.y + 8, 46 + ringPulse * 4, 15 + ringPulse * 1.8);
    g.stroke({ color: PAL_INT.water.light, width: 1.3, alpha: 0.22 + speedNorm * 0.14, cap: 'round' });

    // V-shaped bow wake & trailing foam when moving
    if (speed > 14) {
      const dirX = this.vx / speed;
      const dirY = this.vy / speed;
      const perpX = -dirY;
      const perpY = dirX;
      const bowX = this.x + dirX * 34;
      const bowY = this.y + 5 + dirY * 14;
      const wakeLen = 22 + speedNorm * 34;
      const spread = 14 + speedNorm * 16;

      for (const side of [-1, 1] as const) {
        const endX = bowX - dirX * wakeLen + perpX * spread * side;
        const endY = bowY - dirY * wakeLen + perpY * spread * 0.65 * side;
        const midX = (bowX + endX) * 0.5 + perpX * 3 * side;
        const midY = (bowY + endY) * 0.5 + perpY * 2 * side;
        g.moveTo(bowX, bowY);
        g.quadraticCurveTo(midX, midY, endX, endY);
        g.stroke({
          color: PAL_INT.water.glint,
          width: 1.6,
          alpha: 0.28 + speedNorm * 0.26,
          cap: 'round',
        });
      }

      if (this.powerStrokeFlash > 0.05) {
        for (const side of [-1, 1] as const) {
          const wideEndX = bowX - dirX * (wakeLen * 1.25) + perpX * (spread * 1.55) * side;
          const wideEndY = bowY - dirY * (wakeLen * 1.25) + perpY * (spread * 1.0) * side;
          g.moveTo(bowX - dirX * 6, bowY - dirY * 3);
          g.lineTo(wideEndX, wideEndY);
          g.stroke({
            color: PAL_INT.water.light,
            width: 1.3,
            alpha: this.powerStrokeFlash * 0.34,
            cap: 'round',
          });
        }
      }
    }

    // Oar-stroke splash arcs right at the submerged paddle blades
    if (this.steerBlend > 0.15) {
      const oarPulse = Math.max(0, Math.sin(this.steerPhase));
      if (oarPulse > 0.15) {
        const r = 6 + oarPulse * 11;
        const a = (1 - oarPulse * 0.4) * 0.36 * this.steerBlend;
        for (const tip of [this.nearBladeTip, this.farBladeTip]) {
          if (!tip) continue;
          g.ellipse(tip.x, tip.y, r, r * 0.48);
          g.stroke({ color: PAL_INT.water.light, width: 1.4, alpha: a, cap: 'round' });
          g.ellipse(tip.x, tip.y, r * 0.55, r * 0.26);
          g.stroke({ color: PAL_INT.water.glint, width: 1.0, alpha: a * 0.8, cap: 'round' });
        }
      }
    }

    // Fading trailing wake rings behind the stern
    for (const w of this.wakeTrail) {
      const k = w.age / w.life;
      const rad = 10 + k * 24;
      const a = (1 - k) * 0.26;
      g.ellipse(w.x, w.y, rad, rad * 0.48);
      g.stroke({ color: PAL_INT.water.light, width: 1.2, alpha: a, cap: 'round' });
    }
  }
}
