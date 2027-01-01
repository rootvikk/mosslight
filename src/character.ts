/// <reference types="vite/client" />
import { Assets, Graphics, Sprite, Texture } from 'pixi.js';
import { sampleGust } from './wind.ts';
import { isWalkable } from './world.ts';
import type { Input } from './input.ts';
import type { World } from './types.ts';

export type CharacterState = 'idle' | 'walk' | 'wave' | 'sit';
export type CharacterFacing = 'down' | 'down-side' | 'side' | 'up-side' | 'up';

export interface CharacterAudioHooks {
  onStep?: (x: number, y: number) => void;
  onWave?: () => void;
  onSit?: (sitting: boolean) => void;
  onHopStart?: (x: number, y: number) => void;
  onHopLand?: (x: number, y: number) => void;
}

const FRAME_NAMES = [
  'idle-front',
  'idle-front-3q',
  'idle-side',
  'idle-back',
  'idle-back-3q',
  'walk-side-1',
  'walk-side-2',
  'walk-front-1',
  'walk-front-2',
  'walk-back-1',
  'walk-back-2',
  'walk-back-3q-1',
  'walk-back-3q-2',
  'wave',
  'sit',
] as const;

type FrameName = (typeof FRAME_NAMES)[number];

export type CharacterFrames = Record<FrameName, Texture>;

const AVATAR_FRAME_URLS = import.meta.glob<string>(
  '../assets/characters/{main-character,avatars/*}/frames/*.png',
  { eager: true, query: '?url', import: 'default' }
);

const frameCache = new Map<string, Promise<CharacterFrames>>();

const frameUrl = (avatarId: string, name: FrameName): string => {
  const key =
    avatarId === 'main-character'
      ? `../assets/characters/main-character/frames/${name}.png`
      : `../assets/characters/avatars/${avatarId}/frames/${name}.png`;
  const url = AVATAR_FRAME_URLS[key];
  if (!url) {
    throw new Error(`Missing character frame asset: ${key}`);
  }
  return url;
};

export function loadCharacterFrames(avatarId = 'main-character'): Promise<CharacterFrames> {
  const cached = frameCache.get(avatarId);
  if (cached) return cached;

  const promise = Promise.all(
    FRAME_NAMES.map((n) => Assets.load<Texture>(frameUrl(avatarId, n)))
  ).then((loaded) => {
    const out = {} as CharacterFrames;
    FRAME_NAMES.forEach((name, i) => {
      out[name] = loaded[i];
    });
    return out;
  });

  frameCache.set(avatarId, promise);
  return promise;
}

// Textures are 140x220 (2x). 0.34 gives ~63px character height, matching meadow trees & bushes.
const BASE_SCALE = 0.34;
const WALK_SPEED = 148;
const WALK_CADENCE = 7.5; // frames per second
const WAVE_DURATION = 1.35;
const HOP_DURATION = 0.34;
const HOP_HEIGHT = 18;

export class Character {
  readonly sprite: Sprite;
  readonly shadow: Graphics;
  private frames: CharacterFrames;

  x: number;
  y: number;
  vx = 0;
  vy = 0;
  hopZ = 0;
  state: CharacterState = 'idle';
  facing: CharacterFacing = 'down-side';
  flipX = false;

  private walkPhase = 0;
  private lastStepIndex = -1;
  private waveTimer = 0;
  private hopTimer = -1;
  private landSquash = 0;
  private boopBounce = 0;
  private prevWaveKey = false;
  private prevSitKey = false;
  private prevHopKey = false;
  private lastTime = 0;
  private idleLookTimer = 2.8;
  private idleGlanceTimer = 0;

  constructor(frames: CharacterFrames, startX: number, startY: number) {
    this.frames = frames;
    this.x = startX;
    this.y = startY;

    this.shadow = new Graphics().ellipse(0, 0, 14, 5).fill({ color: 0x555555, alpha: 0.35 });
    this.shadow.position.set(startX, startY - 6);
    this.shadow.zIndex = startY - 0.5;

    this.sprite = new Sprite(frames['idle-front-3q']);
    this.sprite.anchor.set(0.5, 1);
    this.sprite.scale.set(BASE_SCALE, BASE_SCALE);
    this.sprite.position.set(startX, startY);
    this.sprite.zIndex = startY;

    this.applyPose(0);
  }

  /** Swaps the character's directional sprite frames (e.g. when changing avatar). */
  setFrames(frames: CharacterFrames): void {
    this.frames = frames;
    this.applyPose(this.lastTime);
  }

  triggerWave(audio?: CharacterAudioHooks): void {
    if (this.state === 'sit' || this.state === 'walk') {
      this.boopBounce = 1;
      audio?.onWave?.();
      return;
    }
    this.state = 'wave';
    this.waveTimer = WAVE_DURATION;
    this.facing = 'down-side';
    audio?.onWave?.();
  }

  /** Gently glances toward a nearby world event (e.g. startled animal) while idle or sitting. */
  glanceAt(wx: number): void {
    if (this.state !== 'idle' && this.state !== 'sit') return;
    if (Math.abs(wx - this.x) > 10) {
      this.flipX = wx < this.x;
    }
    if (this.state === 'idle' && this.facing === 'down') {
      this.facing = 'down-side';
    }
  }

  update(
    dt: number,
    t: number,
    input: Input,
    world: World,
    audio?: CharacterAudioHooks,
    options?: { suppressWave?: boolean }
  ): void {
    const prevX = this.x;
    const prevY = this.y;
    const k = input.keys;
    let mx = 0;
    let my = 0;
    if (k.has('a') || k.has('arrowleft')) mx -= 1;
    if (k.has('d') || k.has('arrowright')) mx += 1;
    if (k.has('w') || k.has('arrowup')) my -= 1;
    if (k.has('s') || k.has('arrowdown')) my += 1;
    if (Math.abs(input.virtualMove.x) > 0.08) mx += input.virtualMove.x;
    if (Math.abs(input.virtualMove.y) > 0.08) my += input.virtualMove.y;

    const waveDown = k.has('e');
    const sitDown = k.has('c');
    const hopDown = k.has(' ');
    const wavePressed = waveDown && !this.prevWaveKey && !options?.suppressWave;
    const sitPressed = sitDown && !this.prevSitKey;
    const hopPressed = hopDown && !this.prevHopKey;
    this.prevWaveKey = waveDown;
    this.prevSitKey = sitDown;
    this.prevHopKey = hopDown;

    if (hopPressed && this.hopTimer < 0) {
      if (this.state === 'sit') {
        this.state = 'idle';
        audio?.onSit?.(false);
      }
      this.hopTimer = 0;
      this.landSquash = 0;
      audio?.onHopStart?.(this.x, this.y);
    }

    if (mx !== 0 || my !== 0) {
      if (this.state === 'sit') {
        audio?.onSit?.(false);
      }
      this.state = 'walk';
      this.waveTimer = 0;
      this.idleGlanceTimer = 0;
      this.idleLookTimer = 2.8;

      const len = Math.hypot(mx, my);
      const vx = (mx / len) * WALK_SPEED * dt;
      const vy = (my / len) * WALK_SPEED * dt;

      // Axis-separated collision so the character slides smoothly along banks & stones
      if (isWalkable(world, this.x + vx, this.y)) this.x += vx;
      if (isWalkable(world, this.x, this.y + vy)) this.y += vy;

      this.updateFacing(mx, my);
      this.walkPhase += dt * WALK_CADENCE;
      const stepIndex = Math.floor(this.walkPhase) % 4;
      if (this.hopTimer < 0 && stepIndex !== this.lastStepIndex) {
        this.lastStepIndex = stepIndex;
        if (stepIndex === 0 || stepIndex === 2) {
          audio?.onStep?.(this.x, this.y);
        }
      }
    } else {
      this.lastStepIndex = -1;
      if (this.state === 'walk') {
        this.state = 'idle';
      }

      if (wavePressed) {
        if (this.state === 'sit') {
          audio?.onSit?.(false);
        }
        this.state = 'wave';
        this.waveTimer = WAVE_DURATION;
        this.facing = 'down-side';
        audio?.onWave?.();
      } else if (sitPressed) {
        this.state = this.state === 'sit' ? 'idle' : 'sit';
        this.waveTimer = 0;
        audio?.onSit?.(this.state === 'sit');
      }

      if (this.state === 'wave') {
        this.waveTimer -= dt;
        if (this.waveTimer <= 0) {
          this.state = 'idle';
        }
      } else if (this.state === 'idle' && this.hopTimer < 0) {
        if (this.idleGlanceTimer > 0) {
          this.idleGlanceTimer = Math.max(0, this.idleGlanceTimer - dt);
        } else {
          this.idleLookTimer -= dt;
          if (this.idleLookTimer <= 0) {
            this.idleLookTimer = 2.6 + Math.abs(Math.sin(t * 1.37)) * 2.8;
            this.idleGlanceTimer = 0.85 + Math.abs(Math.cos(t * 1.13)) * 0.55;
            if (Math.sin(t * 3.1) > 0.3) {
              this.flipX = !this.flipX;
            }
          }
        }
      }
    }

    if (this.hopTimer >= 0) {
      this.hopTimer += dt;
      if (this.hopTimer >= HOP_DURATION) {
        this.hopTimer = -1;
        this.hopZ = 0;
        this.landSquash = 1;
        audio?.onHopLand?.(this.x, this.y);
      } else {
        const u = this.hopTimer / HOP_DURATION;
        this.hopZ = Math.sin(u * Math.PI) * HOP_HEIGHT;
      }
    }

    if (this.landSquash > 0) {
      this.landSquash = Math.max(0, this.landSquash - dt * 5.5);
    }
    if (this.boopBounce > 0) {
      this.boopBounce = Math.max(0, this.boopBounce - dt * 3.8);
    }

    this.vx = dt > 0 ? (this.x - prevX) / dt : 0;
    this.vy = dt > 0 ? (this.y - prevY) / dt : 0;

    this.applyPose(t);
  }

  /**
   * Holds the character gently breathing while watching a scenic event
   * (such as releasing fireflies at a lantern) without triggering movement or emotes.
   */
  updateWatching(
    dt: number,
    t: number,
    input: Input,
    targetX: number,
    targetY: number,
    audio?: CharacterAudioHooks
  ): void {
    const k = input.keys;
    this.prevWaveKey = k.has('e');
    this.prevSitKey = k.has('c');
    this.prevHopKey = k.has(' ');
    this.lastStepIndex = -1;
    this.waveTimer = 0;
    this.state = 'idle';
    this.vx = 0;
    this.vy = 0;

    const dx = targetX - this.x;
    const dy = targetY - this.y;
    const fx = Math.abs(dx) < 8 ? 0 : Math.sign(dx);
    const fy = Math.abs(dy) < 8 ? 0 : Math.sign(dy);
    if (fx !== 0 || fy !== 0) {
      this.updateFacing(fx, fy);
    }

    if (this.hopTimer >= 0) {
      this.hopTimer += dt;
      if (this.hopTimer >= HOP_DURATION) {
        this.hopTimer = -1;
        this.hopZ = 0;
        this.landSquash = 1;
        audio?.onHopLand?.(this.x, this.y);
      } else {
        const u = this.hopTimer / HOP_DURATION;
        this.hopZ = Math.sin(u * Math.PI) * HOP_HEIGHT;
      }
    }

    if (this.landSquash > 0) {
      this.landSquash = Math.max(0, this.landSquash - dt * 5.5);
    }
    if (this.boopBounce > 0) {
      this.boopBounce = Math.max(0, this.boopBounce - dt * 3.8);
    }

    this.applyPose(t);
  }

  /** Updates the character's seated rowing/steering pose while aboard the boat. */
  updateInBoat(
    seatX: number,
    seatY: number,
    facingSign: 1 | -1,
    steerPhase: number,
    steerBlend: number,
    t: number,
    boatZIndex: number
  ): void {
    this.x = seatX;
    this.y = seatY;
    this.vx = 0;
    this.vy = 0;
    this.hopZ = 0;
    this.hopTimer = -1;
    this.state = 'sit';
    this.flipX = facingSign < 0;
    this.shadow.visible = false;

    const tex = this.frames.sit;
    if (this.sprite.texture !== tex) {
      this.sprite.texture = tex;
    }
    const breath = Math.sin(t * 2.0) * 0.012;
    const stroke = Math.sin(steerPhase) * steerBlend;
    const strokeDouble = Math.sin(steerPhase * 2) * steerBlend;
    const sx = BASE_SCALE * (1 - strokeDouble * 0.018 - breath * 0.6);
    const sy = BASE_SCALE * (1 + strokeDouble * 0.028 + breath);
    const liftY = Math.max(0, stroke) * 1.6;

    this.sprite.scale.set((this.flipX ? -1 : 1) * sx, sy);
    this.sprite.position.set(seatX, seatY - liftY);
    this.sprite.rotation = stroke * 0.095;
    this.sprite.zIndex = boatZIndex + 0.5;
  }

  /** Places the character back onto walkable land when disembarking from the boat. */
  exitBoat(landX: number, landY: number, t: number): void {
    this.x = landX;
    this.y = landY;
    this.vx = 0;
    this.vy = 0;
    this.hopZ = 0;
    this.hopTimer = -1;
    this.prevWaveKey = true;
    this.state = 'idle';
    this.facing = 'down-side';
    this.applyPose(t);
  }

  private updateFacing(mx: number, my: number): void {
    if (mx !== 0) this.flipX = mx < 0;

    if (my < 0 && mx === 0) {
      this.facing = 'up';
    } else if (my < 0 && mx !== 0) {
      this.facing = 'up-side';
    } else if (my > 0 && mx === 0) {
      this.facing = 'down';
    } else if (my > 0 && mx !== 0) {
      this.facing = 'down-side';
    } else {
      this.facing = 'side';
    }
  }

  private idleFrameName(): FrameName {
    switch (this.facing) {
      case 'up':
        return 'idle-back';
      case 'up-side':
        return 'idle-back-3q';
      case 'down':
        return this.idleGlanceTimer > 0 ? 'idle-front-3q' : 'idle-front';
      case 'down-side':
      case 'side':
        return this.idleGlanceTimer > 0 ? 'idle-front' : 'idle-front-3q';
    }
  }

  private applyPose(t: number): void {
    this.lastTime = t;
    const dir = this.flipX ? -1 : 1;
    const gust = sampleGust(this.x, this.y, t);

    let frameName: FrameName = this.idleFrameName();
    let sx = BASE_SCALE;
    let sy = BASE_SCALE;
    let liftY = 0;
    let rot = gust.sway * 0.015;

    if (this.state === 'walk') {
      const step = Math.floor(this.walkPhase) % 4;
      const bounce = Math.abs(Math.sin(this.walkPhase * Math.PI * 0.5));

      if (this.facing === 'side' || this.facing === 'down-side' || this.facing === 'up-side') {
        const isUpSide = this.facing === 'up-side';
        if (step === 0) frameName = isUpSide ? 'walk-back-3q-1' : 'walk-side-1';
        else if (step === 2) frameName = isUpSide ? 'walk-back-3q-2' : 'walk-side-2';
        else frameName = isUpSide ? 'idle-back-3q' : 'idle-front-3q';

        liftY = bounce * 2.4;
        rot += dir * 0.025;
        sy = BASE_SCALE * (1 + (bounce - 0.5) * 0.03);
        sx = BASE_SCALE * (1 - (bounce - 0.5) * 0.02);
      } else {
        // Vertical walk alternates left/right foot-lift frames with a subtle waddle & step hop
        const isUp = this.facing === 'up';
        if (step === 0) frameName = isUp ? 'walk-back-1' : 'walk-front-1';
        else if (step === 2) frameName = isUp ? 'walk-back-2' : 'walk-front-2';
        else frameName = this.idleFrameName();

        const waddle = Math.sin(this.walkPhase * Math.PI * 0.5);
        liftY = bounce * 2.2;
        rot += waddle * 0.032;
        sy = BASE_SCALE * (1 + (bounce - 0.5) * 0.03);
      }
    } else if (this.state === 'wave') {
      frameName = 'wave';
      const elapsed = WAVE_DURATION - this.waveTimer;
      const hop = Math.abs(Math.sin(elapsed * 7.5)) * 2.2;
      liftY = hop;
      sy = BASE_SCALE * (1 + Math.sin(elapsed * 7.5) * 0.02);
    } else if (this.state === 'sit') {
      frameName = 'sit';
      const breath = Math.sin(t * 1.8);
      sy = BASE_SCALE * (1 + breath * 0.014);
      sx = BASE_SCALE * (1 - breath * 0.008);
    } else {
      // Idle breathing
      const breath = Math.sin(t * 2.6);
      sy = BASE_SCALE * (1 + breath * 0.018);
      sx = BASE_SCALE * (1 - breath * 0.01);
    }

    if (this.hopZ > 0 && this.hopTimer >= 0) {
      const u = this.hopTimer / HOP_DURATION;
      const arc = Math.sin(u * Math.PI);
      const stretch = arc * 0.08 - (1 - arc) * 0.05;
      liftY = this.hopZ + liftY * 0.25;
      sy *= 1 + stretch;
      sx *= 1 - stretch * 0.6;
    } else if (this.landSquash > 0) {
      const sq = Math.sin(this.landSquash * Math.PI) * 0.11;
      sy *= 1 - sq;
      sx *= 1 + sq * 0.7;
    }

    if (this.boopBounce > 0) {
      const bb = Math.sin(this.boopBounce * Math.PI * 2) * 0.07 * this.boopBounce;
      sy *= 1 + bb;
      sx *= 1 - bb * 0.6;
      liftY += Math.max(0, Math.sin(this.boopBounce * Math.PI) * 3.5);
    }

    const tex = this.frames[frameName];

    this.shadow.visible = true;
    this.shadow.position.set(this.x, this.y - 6);
    this.shadow.zIndex = this.y - 0.5;

    if (this.sprite.texture !== tex) {
      this.sprite.texture = tex;
    }
    this.sprite.scale.set(dir * sx, sy);
    this.sprite.position.set(this.x, this.y - liftY);
    this.sprite.rotation = rot;
    this.sprite.zIndex = this.y;
  }
}
