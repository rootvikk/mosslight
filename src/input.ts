export interface InputTap {
  x: number;
  y: number;
}

export interface InputDelta {
  dx: number;
  dy: number;
  zoom: number;
  zoomX: number;
  zoomY: number;
}

const TAP_MAX_TRAVEL_PX = 6;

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
  private _last = { x: 0, y: 0 };
  private pointerTravel = 0;
  private canTap = false;
  private pendingTap: InputTap | null = null;
  private readonly unconsumedDown = new Set<string>();
  private readonly pendingRelease = new Set<string>();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;

    canvas.addEventListener('pointerdown', (e) => {
      if (!this.enabled) return;
      this.dragging = true;
      this._last = { x: e.clientX, y: e.clientY };
      this.pointerTravel = 0;
      this.canTap = e.pointerType !== 'mouse' || e.button === 0;
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add('dragging');
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!this.enabled || !this.dragging) return;
      const stepDx = e.clientX - this._last.x;
      const stepDy = e.clientY - this._last.y;
      this.dx += stepDx;
      this.dy += stepDy;
      this.pointerTravel += Math.hypot(stepDx, stepDy);
      this._last = { x: e.clientX, y: e.clientY };
    });

    const end = (e: PointerEvent, allowTap: boolean) => {
      if (
        allowTap &&
        this.enabled &&
        this.dragging &&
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
      this.dragging = false;
      this.canTap = false;
      canvas.classList.remove('dragging');
      if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    };
    canvas.addEventListener('pointerup', (e) => end(e, true));
    canvas.addEventListener('pointercancel', (e) => end(e, false));

    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.enabled) return;
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        this.zoomX = e.clientX - rect.left;
        this.zoomY = e.clientY - rect.top;
        this.zoomFactor *= Math.exp(-e.deltaY * 0.0015);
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
    window.addEventListener('blur', () => {
      this.dragging = false;
      this.canTap = false;
      this.pendingTap = null;
      this.keys.clear();
      this.unconsumedDown.clear();
      this.pendingRelease.clear();
    });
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
      this.dragging = false;
      this.canTap = false;
      this.pendingTap = null;
      this.virtualMove.x = 0;
      this.virtualMove.y = 0;
      this.canvas.classList.remove('dragging');
      this.keys.clear();
      this.unconsumedDown.clear();
      this.pendingRelease.clear();
      this.dx = 0;
      this.dy = 0;
      this.zoomFactor = 1;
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
    };
    this.dx = 0;
    this.dy = 0;
    this.zoomFactor = 1;
    for (const k of this.pendingRelease) {
      this.keys.delete(k);
    }
    this.pendingRelease.clear();
    this.unconsumedDown.clear();
    return out;
  }
}
