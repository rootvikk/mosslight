import type { TimeLighting, TimePhase } from './timecycle.ts';

export interface TimeCapsuleHudOptions {
  parent?: HTMLElement;
  onDoubleTap?: () => void;
}

const DOUBLE_TAP_MS = 340;

/**
 * Top-center HUD capsule that displays the active time phase and a depleting
 * inner fill bar representing the remaining duration of that phase.
 */
export class TimeCapsuleHud {
  private readonly root: HTMLDivElement;
  private readonly fill: HTMLDivElement;
  private readonly label: HTMLSpanElement;
  private currentPhase: TimePhase | null = null;
  private lastFillPercent = '';
  private lastTapAt = 0;

  constructor(parentOrOptions?: HTMLElement | TimeCapsuleHudOptions) {
    const isOptions =
      parentOrOptions !== undefined && !(parentOrOptions instanceof HTMLElement);
    const parent = (isOptions ? parentOrOptions.parent : parentOrOptions) ?? document.body;
    const onDoubleTap = isOptions ? parentOrOptions.onDoubleTap : undefined;

    this.root = document.createElement('div');
    this.root.className = 'time-capsule';
    this.root.setAttribute('aria-live', 'polite');

    const track = document.createElement('div');
    track.className = 'time-capsule__track';

    this.fill = document.createElement('div');
    this.fill.className = 'time-capsule__fill';

    this.label = document.createElement('span');
    this.label.className = 'time-capsule__label';

    track.append(this.fill, this.label);
    this.root.appendChild(track);

    if (onDoubleTap) {
      this.root.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
      });
      this.root.addEventListener('pointerup', (e) => {
        e.stopPropagation();
        if (!e.isPrimary) return;
        const now = performance.now();
        if (this.lastTapAt > 0 && now - this.lastTapAt <= DOUBLE_TAP_MS) {
          this.lastTapAt = 0;
          onDoubleTap();
        } else {
          this.lastTapAt = now;
        }
      });
    }

    parent.appendChild(this.root);
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('is-hidden', !visible);
  }

  update(lighting: TimeLighting): void {
    if (this.currentPhase !== lighting.phase) {
      this.currentPhase = lighting.phase;
      this.root.dataset.phase = lighting.phase;
      this.label.textContent = lighting.phase;
    }

    const remaining = Math.max(0, Math.min(1, 1 - lighting.phaseProgress));
    const fillPercent = `${(remaining * 100).toFixed(2)}%`;
    if (this.lastFillPercent !== fillPercent) {
      this.lastFillPercent = fillPercent;
      this.fill.style.width = fillPercent;
    }
  }
}

export interface SettingsHudButtonOptions {
  parent?: HTMLElement;
  onClick: () => void;
}

/**
 * Top-right circular settings button on the in-game HUD matching the
 * Creaturekind Figma HUD design (`34:69`).
 */
export class SettingsHudButton {
  private readonly button: HTMLButtonElement;

  constructor(options: SettingsHudButtonOptions) {
    const parent = options.parent ?? document.body;

    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.className = 'hud-settings-btn';
    this.button.setAttribute('aria-label', 'Open pause menu');
    this.button.title = 'Menu (Esc)';

    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 1024 1024');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('hud-settings-btn__icon');

    // ant-design:setting-filled glyph
    const path = document.createElementNS(ns, 'path');
    path.setAttribute(
      'd',
      'M924.8 625.7l-65.5-56c3.1-19 4.7-38.4 4.7-57.8s-1.6-38.8-4.7-57.8l65.5-56a32.03 32.03 0 0 0 9.3-35.2l-.9-2.6a443.74 443.74 0 0 0-79.7-137.9l-1.8-2.1a32.12 32.12 0 0 0-35.1-9.5l-81.3 28.9c-30-24.6-63.5-44-99.7-57.6l-15.7-85a32.05 32.05 0 0 0-25.8-25.7l-2.7-.5c-52.1-9.4-106.9-9.4-159 0l-2.7.5a32.05 32.05 0 0 0-25.8 25.7l-15.8 85.4a351.86 351.86 0 0 0-99 57.4l-81.9-29.1a32 32 0 0 0-35.1 9.5l-1.8 2.1a446.02 446.02 0 0 0-79.7 137.9l-.9 2.6c-4.5 12.5-.8 26.5 9.3 35.2l66.3 56.6c-3.1 18.8-4.6 38-4.6 57.1 0 19.2 1.5 38.4 4.6 57.1L99 625.5a32.03 32.03 0 0 0-9.3 35.2l.9 2.6c18.1 50.4 44.9 96.9 79.7 137.9l1.8 2.1a32.12 32.12 0 0 0 35.1 9.5l81.9-29.1c29.8 24.5 63.1 43.9 99 57.4l15.8 85.4a32.05 32.05 0 0 0 25.8 25.7l2.7.5a449.4 449.4 0 0 0 159 0l2.7-.5a32.05 32.05 0 0 0 25.8-25.7l15.7-85a350 350 0 0 0 99.7-57.6l81.3 28.9a32 32 0 0 0 35.1-9.5l1.8-2.1c34.8-41.1 61.6-87.5 79.7-137.9l.9-2.6c4.5-12.3.8-26.3-9.3-35zM512 648c-75.1 0-136-60.9-136-136s60.9-136 136-136 136 60.9 136 136-60.9 136-136 136z'
    );
    svg.appendChild(path);

    this.button.appendChild(svg);
    this.button.addEventListener('click', () => options.onClick());
    parent.appendChild(this.button);
  }

  setVisible(visible: boolean): void {
    this.button.classList.toggle('is-hidden', !visible);
    this.button.setAttribute('aria-hidden', String(!visible));
    this.button.tabIndex = visible ? 0 : -1;
  }
}

export interface TouchControlsOptions {
  parent?: HTMLElement;
  onMove: (x: number, y: number) => void;
  onAction: (key: ' ' | 'e' | 'c', down: boolean) => void;
}

/**
 * Unobtrusive touch-only virtual thumbpad and emote pills (Hop, Wave, Sit)
 * styled in Mosslight's parchment & ink palette. Hidden on desktop mouse setups
 * unless a touch pointer is detected.
 */
export class TouchControls {
  private readonly root: HTMLDivElement;
  private readonly knob: HTMLDivElement;
  private touchActive = false;
  private visible = false;
  private padPointerId: number | null = null;

  constructor(options: TouchControlsOptions) {
    const parent = options.parent ?? document.body;
    this.touchActive =
      (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) ||
      (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);

    this.root = document.createElement('div');
    this.root.className = 'touch-controls is-hidden';
    this.root.setAttribute('aria-hidden', 'true');

    const pad = document.createElement('div');
    pad.className = 'touch-pad';
    this.knob = document.createElement('div');
    this.knob.className = 'touch-pad__knob';
    pad.appendChild(this.knob);

    const maxR = 28;
    const updatePad = (clientX: number, clientY: number) => {
      const rect = pad.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      let dx = clientX - cx;
      let dy = clientY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > maxR && dist > 0) {
        dx = (dx / dist) * maxR;
        dy = (dy / dist) * maxR;
      }
      this.knob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
      options.onMove(dx / maxR, dy / maxR);
    };

    const resetPad = () => {
      this.padPointerId = null;
      this.knob.style.transform = 'translate(0px, 0px)';
      options.onMove(0, 0);
    };

    pad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.padPointerId = e.pointerId;
      pad.setPointerCapture?.(e.pointerId);
      updatePad(e.clientX, e.clientY);
    });
    pad.addEventListener('pointermove', (e) => {
      if (this.padPointerId !== e.pointerId) return;
      e.preventDefault();
      updatePad(e.clientX, e.clientY);
    });
    pad.addEventListener('pointerup', (e) => {
      if (this.padPointerId !== e.pointerId) return;
      resetPad();
    });
    pad.addEventListener('pointercancel', (e) => {
      if (this.padPointerId !== e.pointerId) return;
      resetPad();
    });

    const actions = document.createElement('div');
    actions.className = 'touch-actions';
    const defs: ReadonlyArray<{ key: ' ' | 'e' | 'c'; label: string }> = [
      { key: ' ', label: 'Hop' },
      { key: 'e', label: 'Wave' },
      { key: 'c', label: 'Sit' },
    ];
    for (const def of defs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'touch-action-btn';
      btn.textContent = def.label;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        options.onAction(def.key, true);
      });
      const release = () => options.onAction(def.key, false);
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      actions.appendChild(btn);
    }

    this.root.append(pad, actions);
    parent.appendChild(this.root);

    window.addEventListener(
      'pointerdown',
      (e) => {
        if (e.pointerType === 'touch' && !this.touchActive) {
          this.touchActive = true;
          this.syncVisibility();
        }
      },
      { passive: true }
    );
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.syncVisibility();
  }

  private syncVisibility(): void {
    const show = this.visible && this.touchActive;
    this.root.classList.toggle('is-hidden', !show);
    this.root.setAttribute('aria-hidden', String(!show));
  }
}

export interface BoatPromptOptions {
  parent?: HTMLElement;
  onTrigger: () => void;
}

/**
 * Floating action button that appears when the player is at a river edge
 * near the boat (to board) or steering the boat near a river edge (to exit).
 */
export class BoatPromptButton {
  private readonly button: HTMLButtonElement;
  private readonly labelEl: HTMLSpanElement;
  private readonly keyEl: HTMLSpanElement;
  private mode: 'hidden' | 'enter' | 'exit' = 'hidden';

  constructor(options: BoatPromptOptions) {
    const parent = options.parent ?? document.body;
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.className = 'boat-prompt-btn is-hidden';
    this.button.setAttribute('aria-hidden', 'true');
    this.button.tabIndex = -1;

    this.keyEl = document.createElement('span');
    this.keyEl.className = 'boat-prompt-btn__key';
    this.keyEl.textContent = 'E';

    this.labelEl = document.createElement('span');
    this.labelEl.className = 'boat-prompt-btn__label';
    this.labelEl.textContent = 'Enter Boat';

    this.button.append(this.keyEl, this.labelEl);
    this.button.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    this.button.addEventListener('click', (e) => {
      e.stopPropagation();
      options.onTrigger();
    });
    parent.appendChild(this.button);
  }

  setState(state: 'hidden' | 'enter' | 'exit'): void {
    if (this.mode === state) return;
    this.mode = state;
    const visible = state !== 'hidden';
    this.button.classList.toggle('is-hidden', !visible);
    this.button.setAttribute('aria-hidden', String(!visible));
    this.button.tabIndex = visible ? 0 : -1;
    if (state === 'enter') {
      this.labelEl.textContent = 'Enter Boat';
      this.button.setAttribute('aria-label', 'Enter Boat (E)');
    } else if (state === 'exit') {
      this.labelEl.textContent = 'Exit Boat';
      this.button.setAttribute('aria-label', 'Exit Boat (E)');
    }
  }
}
