import { clamp } from './rng.ts';

export interface InputTap {
  x: number;
  y: number;
}

export interface PointerSlingshotHandler {
  onStart: (clientX: number, clientY: number) => boolean;
  onMove: (clientX: number, clientY: number) => void;
  onEnd: (clientX: number, clientY: number) => void;
  onCancel: () => void;
}

export type ZoomSource = 'wheel' | 'pinch' | null;

export interface InputDelta {
  dx: number;
  dy: number;
  zoom: number;
  zoomX: number;
  zoomY: number;
  zoomSource: ZoomSource;
}

interface PointerPoint {
  x: number;
  y: number;
}

interface PinchState {
  idA: number;
  idB: number;
  dist: number;
  midX: number;
  midY: number;
}

const TAP_MAX_TRAVEL_PX = 6;
const MIN_PINCH_DISTANCE_PX = 10;

export class Input {
  readonly canvas: HTMLCanvasElement;
  readonly keys = new Set<string>();
  readonly virtualMove = { x: 0, y: 0 };
  dragging = false;
  private enabled = true;
  private dx = 0;
  private dy = 0;
  private zoomFactor = 1;
  private zoomX = 0;
  private zoomY = 0;
  private zoomSource: ZoomSource = null;
  private readonly activePointers = new Map<number, PointerPoint>();
  private pinchState: PinchState | null = null;
  private pointerTravel = 0;
  private canTap = false;
  private pendingTap: InputTap | null = null;
  private slingshotHandler: PointerSlingshotHandler | null = null;
  private slingshotPointerId: number | null = null;
  private slingshotMoved = false;
  private readonly unconsumedDown = new Set<string>();
  private readonly pendingRelease = new Set<string>();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;

    canvas.addEventListener('pointerdown', (e) => {
      if (!this.enabled) return;
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.dragging = true;
      canvas.classList.add('dragging');
      if (this.activePointers.size === 1) {
        this.pointerTravel = 0;
        this.canTap = e.pointerType !== 'mouse' || e.button === 0;
        this.pinchState = null;
        if (this.canTap && this.slingshotHandler?.onStart(e.clientX, e.clientY)) {
          this.slingshotPointerId = e.pointerId;
          this.slingshotMoved = false;
        } else {
          this.slingshotPointerId = null;
          this.slingshotMoved = false;
        }
      } else {
        // Multi-touch gestures must never fall through as a single-finger world tap or slingshot.
        this.canTap = false;
        if (this.slingshotPointerId !== null) {
          this.slingshotPointerId = null;
          this.slingshotMoved = false;
          this.slingshotHandler?.onCancel();
        }
        if (!this.pinchState) {
          this.syncPinchState();
        }
      }
      if (e.pointerType === 'mouse') {
        // Capture mouse outside canvas; avoid touch capture to prevent iOS Safari multi-touch cancellation.
        try {
          canvas.setPointerCapture?.(e.pointerId);
        } catch {
          // Ignore synthetic events without an active native pointer.
        }
      }
    });

    const onPointerMove = (e: PointerEvent): void => {
      if (!this.enabled) return;
      const prev = this.activePointers.get(e.pointerId);
      if (!prev) return;

      const stepDx = e.clientX - prev.x;
      const stepDy = e.clientY - prev.y;
      prev.x = e.clientX;
      prev.y = e.clientY;

      if (this.activePointers.size === 1) {
        this.pointerTravel += Math.hypot(stepDx, stepDy);
        if (e.pointerId === this.slingshotPointerId) {
          if (this.pointerTravel >= TAP_MAX_TRAVEL_PX) {
            this.slingshotMoved = true;
            this.slingshotHandler?.onMove(e.clientX, e.clientY);
          }
          return;
        }
        this.dx += stepDx;
        this.dy += stepDy;
        return;
      }

      if (!this.pinchState) {
        this.syncPinchState();
      }
      const pinch = this.pinchState;
      if (!pinch || (e.pointerId !== pinch.idA && e.pointerId !== pinch.idB)) return;

      const pA = this.activePointers.get(pinch.idA);
      const pB = this.activePointers.get(pinch.idB);
      if (!pA || !pB) {
        this.syncPinchState();
        return;
      }

      const newDist = Math.hypot(pB.x - pA.x, pB.y - pA.y);
      const newMidX = (pA.x + pB.x) / 2;
      const newMidY = (pA.y + pB.y) / 2;

      this.dx += newMidX - pinch.midX;
      this.dy += newMidY - pinch.midY;
      pinch.midX = newMidX;
      pinch.midY = newMidY;

      if (pinch.dist >= MIN_PINCH_DISTANCE_PX && newDist >= MIN_PINCH_DISTANCE_PX) {
        if (newDist !== pinch.dist) {
          const ratio = clamp(newDist / pinch.dist, 0.5, 2);
          const rect = canvas.getBoundingClientRect();
          this.zoomX = newMidX - rect.left;
          this.zoomY = newMidY - rect.top;
          this.zoomFactor *= ratio;
          this.zoomSource = 'pinch';
        }
        pinch.dist = newDist;
      } else if (newDist >= MIN_PINCH_DISTANCE_PX) {
        pinch.dist = newDist;
      }
    };

    const endPointer = (e: PointerEvent, allowTap: boolean): void => {
      if (!this.activePointers.has(e.pointerId)) return;

      if (e.pointerId === this.slingshotPointerId) {
        const moved = this.slingshotMoved;
        this.slingshotPointerId = null;
        this.slingshotMoved = false;
        if (allowTap && this.enabled && moved) {
          this.slingshotHandler?.onEnd(e.clientX, e.clientY);
          allowTap = false;
        } else {
          this.slingshotHandler?.onCancel();
        }
      }

      if (
        allowTap &&
        this.enabled &&
        this.activePointers.size === 1 &&
        this.canTap &&
        this.pointerTravel < TAP_MAX_TRAVEL_PX
      ) {
        const rect = canvas.getBoundingClientRect();
        this.pendingTap = {
          x: e.clientX - rect.left,
          y: e.clientY - rect.top,
        };
        this.dx = 0;
        this.dy = 0;
      }

      this.activePointers.delete(e.pointerId);
      this.releaseCapture(e.pointerId);

      if (this.activePointers.size === 0) {
        this.dragging = false;
        this.canTap = false;
        this.pinchState = null;
        canvas.classList.remove('dragging');
      } else {
        this.dragging = true;
        this.canTap = false;
        if (this.activePointers.size === 1) {
          this.pinchState = null;
        } else if (this.pinchState && (this.pinchState.idA === e.pointerId || this.pinchState.idB === e.pointerId)) {
          this.syncPinchState();
        }
      }
    };

    window.addEventListener('pointermove', onPointerMove, { capture: true });
    window.addEventListener('pointerup', (e) => endPointer(e, true), { capture: true });
    window.addEventListener('pointercancel', (e) => endPointer(e, false), { capture: true });
    canvas.addEventListener('lostpointercapture', (e) => endPointer(e, false));

    const preventNativeGesture = (e: Event): void => {
      if (this.enabled) e.preventDefault();
    };
    canvas.addEventListener('touchmove', preventNativeGesture, { passive: false });
    canvas.addEventListener('gesturestart', preventNativeGesture, { passive: false });
    canvas.addEventListener('gesturechange', preventNativeGesture, { passive: false });

    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.enabled) return;
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        this.zoomX = e.clientX - rect.left;
        this.zoomY = e.clientY - rect.top;
        this.zoomFactor *= Math.exp(-e.deltaY * 0.0015);
        this.zoomSource = 'wheel';
      },
      { passive: false }
    );

    window.addEventListener('keydown', (e) => {
      if (!this.enabled) return;
      const k = e.key.toLowerCase();
      if (!this.keys.has(k)) {
        this.unconsumedDown.add(k);
      }
      this.pendingRelease.delete(k);
      this.keys.add(k);
      if (k.startsWith('arrow') || k === ' ') e.preventDefault();
    });
    window.addEventListener('keyup', (e) => {
      const k = e.key.toLowerCase();
      if (this.unconsumedDown.has(k)) {
        this.pendingRelease.add(k);
      } else {
        this.keys.delete(k);
      }
    });

    window.addEventListener('blur', () => this.resetTransientState());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.resetTransientState();
    });
  }

  private releaseCapture(pointerId: number): void {
    try {
      if (this.canvas.hasPointerCapture?.(pointerId)) this.canvas.releasePointerCapture(pointerId);
    } catch {
      // Ignore if capture was already released.
    }
  }

  /** Cancels any active slingshot pointer drag cleanly without leaking into a pan or tap. */
  cancelSlingshot(): void {
    if (this.slingshotPointerId === null) return;
    const pointerId = this.slingshotPointerId;
    this.slingshotPointerId = null;
    this.slingshotMoved = false;
    this.canTap = false;
    this.activePointers.delete(pointerId);
    this.releaseCapture(pointerId);
    if (this.activePointers.size === 0) {
      this.dragging = false;
      this.pinchState = null;
      this.canvas.classList.remove('dragging');
    }
    this.slingshotHandler?.onCancel();
  }

  private resetTransientState(): void {
    this.cancelSlingshot();
    this.clearPointers();
    this.pendingTap = null;
    this.dx = 0;
    this.dy = 0;
    this.zoomFactor = 1;
    this.zoomSource = null;
    this.keys.clear();
    this.unconsumedDown.clear();
    this.pendingRelease.clear();
  }

  setPointerSlingshotHandler(handler: PointerSlingshotHandler | null): void {
    this.slingshotHandler = handler;
  }

  private syncPinchState(): void {
    if (this.activePointers.size < 2) {
      this.pinchState = null;
      return;
    }
    const entries = this.activePointers.entries();
    const [idA, pA] = entries.next().value as [number, PointerPoint];
    const [idB, pB] = entries.next().value as [number, PointerPoint];
    this.pinchState = {
      idA,
      idB,
      dist: Math.hypot(pB.x - pA.x, pB.y - pA.y),
      midX: (pA.x + pB.x) / 2,
      midY: (pA.y + pB.y) / 2,
    };
  }

  private clearPointers(): void {
    for (const id of this.activePointers.keys()) {
      this.releaseCapture(id);
    }
    this.activePointers.clear();
    this.pinchState = null;
    this.dragging = false;
    this.canTap = false;
    this.canvas.classList.remove('dragging');
  }

  setVirtualMove(x: number, y: number): void {
    this.virtualMove.x = x;
    this.virtualMove.y = y;
  }

  setVirtualKey(key: string, down: boolean): void {
    if (!this.enabled) return;
    const k = key.toLowerCase();
    if (down) {
      if (!this.keys.has(k)) {
        this.unconsumedDown.add(k);
      }
      this.pendingRelease.delete(k);
      this.keys.add(k);
    } else if (this.unconsumedDown.has(k)) {
      this.pendingRelease.add(k);
    } else {
      this.keys.delete(k);
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.resetTransientState();
      this.virtualMove.x = 0;
      this.virtualMove.y = 0;
    }
  }

  consumeTap(): InputTap | null {
    const tap = this.pendingTap;
    this.pendingTap = null;
    return tap;
  }

  consume(): InputDelta {
    const out: InputDelta = {
      dx: this.dx,
      dy: this.dy,
      zoom: this.zoomFactor,
      zoomX: this.zoomX,
      zoomY: this.zoomY,
      zoomSource: this.zoomFactor !== 1 ? this.zoomSource : null,
    };
    this.dx = 0;
    this.dy = 0;
    this.zoomFactor = 1;
    this.zoomSource = null;
    for (const k of this.pendingRelease) {
      this.keys.delete(k);
    }
    this.pendingRelease.clear();
    this.unconsumedDown.clear();
    return out;
  }
}
