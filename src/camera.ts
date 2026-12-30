import type { Container } from 'pixi.js';
import { clamp, lerp } from './rng.ts';
import type { Input } from './input.ts';
import type { Bounds, Vec2, World } from './types.ts';

export interface CameraCinematicTarget {
  x: number;
  y: number;
  zoom: number;
  blend: number;
}

export interface CameraFollowTarget {
  x: number;
  y: number;
  moving: boolean;
  sitting?: boolean;
  scenicBiasX?: number;
  scenicBiasY?: number;
  cinematic?: CameraCinematicTarget | null;
}

const NORMAL_FOLLOW_RATE = 14;
const CHILL_FOLLOW_RATE = 2.4;
const CINEMATIC_FOLLOW_RATE = 6.8;
const CINEMATIC_ZOOM_RATE = 4.6;
const WHEEL_ZOOM_RATE = 14;
const PINCH_ZOOM_RATE = 32;
const SIT_ZOOM_IN_RATE = 2.2;
const SIT_ZOOM_OUT_RATE = 3.2;
const WALK_ZOOM_OUT_RATE = 4.6;
const CHILL_BLEND_IN_RATE = 1.8;
const CHILL_BLEND_OUT_RATE = 3.5;
const WALK_CHILL_BLEND_OUT_RATE = 6;
const SIT_FOCUS_OFFSET_Y = 0;
const MAX_PAN_X = 320;
const MAX_PAN_Y = 240;
const PAN_VIEWPORT_FRACTION = 0.72;

export class Camera {
  readonly world: World;
  viewW: number;
  viewH: number;
  zoom = 1.5;
  minZoom = 1.3;
  maxZoom = 2;
  x: number;
  y: number;
  tx: number;
  ty: number;
  private panOffsetX = 0;
  private panOffsetY = 0;
  private targetZoom = 1.5;
  private manualZoom = 1.5;
  private wasSitting = false;
  private wasCinematic = false;
  private chillBlend = 0;
  private chillTime = 0;
  private scenicX = 0;
  private scenicY = 0;
  private zoomAnchorX = 0;
  private zoomAnchorY = 0;
  private hasZoomAnchor = false;
  private zoomSource: 'wheel' | 'pinch' = 'wheel';

  constructor(world: World, viewW: number, viewH: number) {
    this.world = world;
    this.viewW = viewW;
    this.viewH = viewH;
    this.x = world.start?.x ?? world.W / 2;
    this.y = (world.start?.y ?? world.H / 2) - 30;
    this.tx = this.x;
    this.ty = this.y;
    this.clamp();
  }

  /** Normalized chill-mode blend factor in [0, 1] for syncing visual/audio effects. */
  get chillFactor(): number {
    return this.chillBlend;
  }

  setViewport(w: number, h: number): void {
    this.viewW = w;
    this.viewH = h;
    this.clampPanOffset();
    this.clamp();
    this.x = this.tx;
    this.y = this.ty;
  }

  private clampPanOffset(): void {
    const maxX = Math.max(1, Math.min(MAX_PAN_X, (this.viewW / (2 * this.zoom)) * PAN_VIEWPORT_FRACTION));
    const maxY = Math.max(1, Math.min(MAX_PAN_Y, (this.viewH / (2 * this.zoom)) * PAN_VIEWPORT_FRACTION));
    const norm = Math.hypot(this.panOffsetX / maxX, this.panOffsetY / maxY);
    if (norm > 1) {
      this.panOffsetX /= norm;
      this.panOffsetY /= norm;
    }
  }

  private clampPoint(px: number, py: number): Vec2 {
    const hw = this.viewW / (2 * this.zoom);
    const hh = this.viewH / (2 * this.zoom);
    const { W, H } = this.world;
    return {
      x: W > 2 * hw ? clamp(px, hw, W - hw) : W / 2,
      y: H > 2 * hh ? clamp(py, hh, H - hh) : H / 2,
    };
  }

  clamp(): void {
    const clamped = this.clampPoint(this.tx, this.ty);
    this.tx = clamped.x;
    this.ty = clamped.y;
  }

  screenToWorld(sx: number, sy: number): Vec2 {
    return {
      x: this.x + (sx - this.viewW / 2) / this.zoom,
      y: this.y + (sy - this.viewH / 2) / this.zoom,
    };
  }

  update(dt: number, input: Input, follow?: CameraFollowTarget): void {
    const d = input.consume();
    const cin = follow?.cinematic && follow.cinematic.blend > 0 ? follow.cinematic : null;
    const cinBlend = cin ? clamp(cin.blend, 0, 1) : 0;
    const sitting = !cin && Boolean(follow?.sitting);

    if (cin) {
      this.targetZoom = clamp(lerp(this.manualZoom, cin.zoom, cinBlend), this.minZoom, this.maxZoom);
      this.hasZoomAnchor = false;
      this.panOffsetX = 0;
      this.panOffsetY = 0;
    } else if (this.wasCinematic) {
      this.targetZoom = sitting ? this.maxZoom : this.manualZoom;
      this.hasZoomAnchor = false;
    } else if (sitting && !this.wasSitting) {
      this.targetZoom = this.maxZoom;
      this.hasZoomAnchor = false;
      this.panOffsetX = 0;
      this.panOffsetY = 0;
    } else if (!sitting && this.wasSitting) {
      this.targetZoom = this.manualZoom;
      this.hasZoomAnchor = false;
    }
    this.wasCinematic = Boolean(cin);
    this.wasSitting = sitting;

    if (!cin && (d.dx || d.dy)) {
      if (follow) {
        this.panOffsetX -= d.dx / this.zoom;
        this.panOffsetY -= d.dy / this.zoom;
        this.clampPanOffset();
      } else {
        this.tx -= d.dx / this.zoom;
        this.ty -= d.dy / this.zoom;
      }
    }

    if (!cin && !sitting && d.zoom !== 1) {
      this.manualZoom = clamp(this.manualZoom * d.zoom, this.minZoom, this.maxZoom);
      this.targetZoom = this.manualZoom;
      this.zoomAnchorX = d.zoomX;
      this.zoomAnchorY = d.zoomY;
      this.hasZoomAnchor = true;
      this.zoomSource = d.zoomSource === 'pinch' ? 'pinch' : 'wheel';
    }

    if (this.zoom !== this.targetZoom) {
      const prevZoom = this.zoom;
      let zoomRate = this.zoomSource === 'pinch' ? PINCH_ZOOM_RATE : WHEEL_ZOOM_RATE;
      if (cin) {
        zoomRate = CINEMATIC_ZOOM_RATE;
      } else if (sitting) {
        zoomRate = SIT_ZOOM_IN_RATE;
      } else if (!this.hasZoomAnchor) {
        zoomRate = follow?.moving ? WALK_ZOOM_OUT_RATE : SIT_ZOOM_OUT_RATE;
      }

      const zoomAlpha = 1 - Math.exp(-dt * zoomRate);
      const nextZoom =
        Math.abs(this.targetZoom - this.zoom) < 0.0005
          ? this.targetZoom
          : this.zoom + (this.targetZoom - this.zoom) * zoomAlpha;

      if (this.hasZoomAnchor && nextZoom !== prevZoom) {
        const before = this.screenToWorld(this.zoomAnchorX, this.zoomAnchorY);
        this.zoom = nextZoom;
        const after = this.screenToWorld(this.zoomAnchorX, this.zoomAnchorY);
        const zx = before.x - after.x;
        const zy = before.y - after.y;
        if (follow) {
          this.panOffsetX += zx;
          this.panOffsetY += zy;
          this.clampPanOffset();
        } else {
          this.tx += zx;
          this.ty += zy;
        }
        this.x += zx;
        this.y += zy;
      } else {
        this.zoom = nextZoom;
      }

      if (this.zoom === this.targetZoom) {
        this.hasZoomAnchor = false;
      }
    }

    if (sitting) {
      this.chillTime += dt;
      this.chillBlend += (1 - this.chillBlend) * (1 - Math.exp(-dt * CHILL_BLEND_IN_RATE));
      this.scenicX = follow?.scenicBiasX ?? 0;
      this.scenicY = follow?.scenicBiasY ?? 0;
    } else if (this.chillBlend > 0) {
      this.chillTime += dt;
      const outRate = follow?.moving ? WALK_CHILL_BLEND_OUT_RATE : CHILL_BLEND_OUT_RATE;
      this.chillBlend *= Math.exp(-dt * outRate);
      if (this.chillBlend < 0.001) this.chillBlend = 0;
    }

    let driftX = 0;
    let driftY = 0;
    if (this.chillBlend > 0) {
      const vpScale = clamp(Math.min(this.viewW, this.viewH) / 720, 0.55, 1.15);
      const rawX =
        (Math.sin(this.chillTime * 0.37) * 26 + Math.sin(this.chillTime * 0.21 + 1.4) * 14) * vpScale;
      const rawY =
        (Math.sin(this.chillTime * 0.29 + 0.7) * 16 + Math.cos(this.chillTime * 0.17 + 2.3) * 9) * vpScale;
      driftX = (rawX + this.scenicX * vpScale) * this.chillBlend;
      driftY = (SIT_FOCUS_OFFSET_Y + rawY + this.scenicY * vpScale) * this.chillBlend;
    }

    if (follow) {
      if (follow.moving) {
        const decay = Math.exp(-dt * 6);
        this.panOffsetX *= decay;
        this.panOffsetY *= decay;
      }
      const baseTx = follow.x + this.panOffsetX + driftX;
      const baseTy = follow.y + this.panOffsetY + driftY;
      if (cin) {
        this.tx = lerp(baseTx, cin.x, cinBlend);
        this.ty = lerp(baseTy, cin.y, cinBlend);
      } else {
        this.tx = baseTx;
        this.ty = baseTy;
      }
    } else {
      const k = input.keys;
      let mx = 0;
      let my = 0;
      if (k.has('a') || k.has('arrowleft')) mx -= 1;
      if (k.has('d') || k.has('arrowright')) mx += 1;
      if (k.has('w') || k.has('arrowup')) my -= 1;
      if (k.has('s') || k.has('arrowdown')) my += 1;
      if (mx || my) {
        const len = Math.hypot(mx, my) || 1;
        const speed = 640 / this.zoom;
        this.tx += (mx / len) * speed * dt;
        this.ty += (my / len) * speed * dt;
      }
    }

    this.clamp();

    const baseFollowRate = lerp(NORMAL_FOLLOW_RATE, CHILL_FOLLOW_RATE, this.chillBlend);
    const followRate = cin ? lerp(baseFollowRate, CINEMATIC_FOLLOW_RATE, cinBlend) : baseFollowRate;
    const s = 1 - Math.exp(-dt * followRate);
    this.x += (this.tx - this.x) * s;
    this.y += (this.ty - this.y) * s;

    const clampedPos = this.clampPoint(this.x, this.y);
    this.x = clampedPos.x;
    this.y = clampedPos.y;
  }

  applyToContainer(container: Container): void {
    container.scale.set(this.zoom);
    container.position.set(
      this.viewW / 2 - this.x * this.zoom,
      this.viewH / 2 - this.y * this.zoom
    );
  }

  bounds(): Bounds {
    const hw = this.viewW / (2 * this.zoom);
    const hh = this.viewH / (2 * this.zoom);
    return {
      left: this.x - hw,
      right: this.x + hw,
      top: this.y - hh,
      bottom: this.y + hh,
    };
  }
}
