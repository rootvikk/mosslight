import { Graphics, Sprite, type Texture } from 'pixi.js';
import { PAL } from './palette.ts';
import { isWalkable, nearestRiverCoords, riverPoint } from './world.ts';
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

/**
 * Finds a river-edge anchor point near the player's starting location.
 */
export function findBoatAnchor(world: World): Vec2 {
  const rc = nearestRiverCoords(world.river, world.start.x, world.start.y);
  const left = riverPoint(world.river, rc.i, 0);
  const right = riverPoint(world.river, rc.i, 1);
  const dLeft = Math.hypot(world.start.x - left.x, world.start.y - left.y);
  const dRight = Math.hypot(world.start.x - right.x, world.start.y - right.y);
  const targetU = dLeft <= dRight ? 0.16 : 0.84;

  // Try near the closest river index first, then scan nearby river indices if needed
  for (let offset = 0; offset <= 16; offset++) {
    for (const sign of offset === 0 ? [0] : [1, -1]) {
      const idx = Math.max(2, Math.min(world.river.center.length - 3, rc.i + offset * sign));
      for (const uStep of [targetU, targetU < 0.5 ? 0.22 : 0.78, targetU < 0.5 ? 0.28 : 0.72]) {
        const pt = riverPoint(world.river, idx, uStep);
        if (isBoatWater(world, pt.x, pt.y) && findDisembarkPoint(world, pt.x, pt.y)) {
          return { x: pt.x, y: pt.y };
        }
      }
    }
  }

  return { x: rc.x, y: rc.y };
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
  private nearBladeTip: Vec2 | null = null;
  private farBladeTip: Vec2 | null = null;
  private readonly wakeTrail: Array<{ x: number; y: number; vx: number; vy: number; age: number; life: number }> = [];

  constructor(frames: BoatSprites, anchor: Vec2) {
    this.x = anchor.x;
    this.y = anchor.y;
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
    this.wakeTimer = 0;
    this.lastStrokeIndex = -1;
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

  update(
    dt: number,
    t: number,
    input: Input,
    world: World,
    character: Character,
    hooks?: BoatWaterHooks
  ): void {
    if (this.occupied) {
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

      if (this.steering) {
        this.vx += mx * BOAT_ACCEL * dt;
        this.vy += my * BOAT_ACCEL * dt;
        if (Math.abs(mx) > 0.12) {
          this.facingSign = mx >= 0 ? 1 : -1;
        }
      }

      // Water drag & speed cap
      const drag = Math.exp(-BOAT_DRAG * dt);
      this.vx *= drag;
      this.vy *= drag;
      const speed = Math.hypot(this.vx, this.vy);
      if (speed > BOAT_MAX_SPEED) {
        const s = BOAT_MAX_SPEED / speed;
        this.vx *= s;
        this.vy *= s;
      }

      const stepX = this.vx * dt;
      const stepY = this.vy * dt;
      if (isBoatWater(world, this.x + stepX, this.y)) {
        this.x += stepX;
      } else {
        this.vx *= 0.25;
      }
      if (isBoatWater(world, this.x, this.y + stepY)) {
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
      this.steerBlend = Math.max(0, this.steerBlend - dt * 6);
      this.vx *= Math.exp(-BOAT_DRAG * dt);
      this.vy *= Math.exp(-BOAT_DRAG * dt);

      this.disembarkPt = findDisembarkPoint(world, this.x, this.y);
      this.atEdge = this.disembarkPt !== null;
      const dist = Math.hypot(character.x - this.x, character.y - this.y);
      this.canBoard = this.atEdge && dist <= BOARD_DISTANCE;
      this.canExit = false;

      // Gentle anchored water ripples
      this.idleRippleTimer -= dt;
      if (this.idleRippleTimer <= 0) {
        this.idleRippleTimer = 2.2;
        const rc = nearestRiverCoords(world.river, this.x, this.y);
        hooks?.onRipple(rc.i, rc.u, 13, 0.35);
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

    this.updatePaddles(bob);
  }

  private updatePaddles(bob: number): void {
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
    g.stroke({ color: PAL.water.light, width: 1.3, alpha: 0.22 + speedNorm * 0.14, cap: 'round' });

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
          color: PAL.water.glint,
          width: 1.6,
          alpha: 0.28 + speedNorm * 0.26,
          cap: 'round',
        });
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
          g.stroke({ color: PAL.water.light, width: 1.4, alpha: a, cap: 'round' });
          g.ellipse(tip.x, tip.y, r * 0.55, r * 0.26);
          g.stroke({ color: PAL.water.glint, width: 1.0, alpha: a * 0.8, cap: 'round' });
        }
      }
    }

    // Fading trailing wake rings behind the stern
    for (const w of this.wakeTrail) {
      const k = w.age / w.life;
      const rad = 10 + k * 24;
      const a = (1 - k) * 0.26;
      g.ellipse(w.x, w.y, rad, rad * 0.48);
      g.stroke({ color: PAL.water.light, width: 1.2, alpha: a, cap: 'round' });
    }
  }
}
