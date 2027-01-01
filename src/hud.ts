import type { FireflyMinigameSnapshot, LanternPromptState } from './fireflyMinigame.ts';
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

export type TouchActionId = 'hop' | 'wave' | 'sit';

interface SvgPartSpec {
  tag: 'path' | 'circle';
  attrs: Record<string, string>;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

const TOUCH_ACTION_ICONS: Record<TouchActionId, readonly SvgPartSpec[]> = {
  hop: [
    {
      tag: 'path',
      attrs: {
        d: 'M16 5.2L9.4 12.2C8.6 13.1 9.2 14.5 10.4 14.5H13.3V20.2C13.3 21.5 14.4 22.5 15.8 22.5H16.2C17.6 22.5 18.7 21.5 18.7 20.2V14.5H21.6C22.8 14.5 23.4 13.1 22.6 12.2L16 5.2Z',
        fill: 'currentColor',
      },
    },
    {
      tag: 'path',
      attrs: {
        d: 'M8.5 24.8C11.4 27.1 20.6 27.1 23.5 24.8',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '2.8',
        'stroke-linecap': 'round',
      },
    },
    {
      tag: 'path',
      attrs: {
        d: 'M6.4 17.6L8.2 15.8M25.6 17.6L23.8 15.8',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '2.4',
        'stroke-linecap': 'round',
      },
    },
  ],
  wave: [
    {
      tag: 'path',
      attrs: {
        d: 'M11.6 14.2C9.8 14.2 8.7 15.6 9.3 17.5C10.1 20.4 12.1 24.8 16.5 25.4C20.5 25.9 23.4 22.7 23.5 18.3C23.6 14.6 22.5 9.1 21.2 7.2C20.1 5.6 17.9 5.8 17.5 7.7C17.1 9.3 17.2 11.4 17.1 12.3C16.1 10.7 14.9 8.7 13.4 8.9C11.8 9.1 11.8 11.4 12.7 13.6L11.6 14.2Z',
        fill: 'currentColor',
      },
    },
    {
      tag: 'path',
      attrs: {
        d: 'M6.2 11.5C6.8 8.8 8.6 6.8 11.2 6.0',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '2.5',
        'stroke-linecap': 'round',
      },
    },
    {
      tag: 'path',
      attrs: {
        d: 'M25.2 9.2C26.5 11.2 26.8 13.6 26.0 16.0',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '2.5',
        'stroke-linecap': 'round',
      },
    },
  ],
  sit: [
    {
      tag: 'circle',
      attrs: { cx: '13.5', cy: '9.2', r: '4.0', fill: 'currentColor' },
    },
    {
      tag: 'path',
      attrs: {
        d: 'M10.2 14.8C8.6 14.8 7.8 16.2 8.0 18.2L8.4 22.2C8.6 23.6 9.6 24.4 11.2 24.4H20.8C22.4 24.4 23.4 23.3 23.4 21.9C23.4 20.5 22.3 19.6 20.8 19.6H15.8L15.0 16.5C14.6 15.3 13.4 14.8 10.2 14.8Z',
        fill: 'currentColor',
      },
    },
    {
      tag: 'path',
      attrs: {
        d: 'M6.5 26.8H25.5',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '2.8',
        'stroke-linecap': 'round',
      },
    },
  ],
};

function createTouchActionIcon(action: TouchActionId): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('touch-action-btn__icon');
  for (const part of TOUCH_ACTION_ICONS[action]) {
    const el = document.createElementNS(SVG_NS, part.tag);
    for (const [k, v] of Object.entries(part.attrs)) {
      el.setAttribute(k, v);
    }
    svg.appendChild(el);
  }
  return svg;
}

export interface TouchControlsOptions {
  parent?: HTMLElement;
  onMove: (x: number, y: number) => void;
  onAction: (key: ' ' | 'e' | 'c', down: boolean) => void;
}

/**
 * Unobtrusive touch-only virtual thumbpad and icon-only action medallions
 * (Hop, Wave, Sit) styled as HUD ring medallions synced to the active time
 * phase. Hidden on desktop mouse setups unless a touch pointer is detected.
 */
export class TouchControls {
  private readonly root: HTMLDivElement;
  private readonly knob: HTMLDivElement;
  private readonly sitButton: HTMLButtonElement;
  private touchActive = false;
  private visible = false;
  private sitting = false;
  private currentPhase: TimePhase = 'morning';
  private padPointerId: number | null = null;

  constructor(options: TouchControlsOptions) {
    const parent = options.parent ?? document.body;
    this.touchActive =
      (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) ||
      (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);

    this.root = document.createElement('div');
    this.root.className = 'touch-controls is-hidden';
    this.root.dataset.phase = this.currentPhase;
    this.root.setAttribute('aria-hidden', 'true');
    document.documentElement.classList.toggle('has-touch-ui', this.touchActive);

    const pad = document.createElement('div');
    pad.className = 'touch-pad';
    this.knob = document.createElement('div');
    this.knob.className = 'touch-pad__knob';
    pad.appendChild(this.knob);

    const maxR = 35;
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
    const defs: ReadonlyArray<{ id: TouchActionId; key: ' ' | 'e' | 'c'; label: string; title: string }> = [
      { id: 'sit', key: 'c', label: 'Sit', title: 'Sit / Chill (C)' },
      { id: 'wave', key: 'e', label: 'Wave', title: 'Wave (E)' },
      { id: 'hop', key: ' ', label: 'Hop', title: 'Hop (Space)' },
    ];
    let sitBtn: HTMLButtonElement | null = null;
    for (const def of defs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `touch-action-btn touch-action-btn--${def.id}`;
      btn.setAttribute('aria-label', def.label);
      btn.title = def.title;
      btn.appendChild(createTouchActionIcon(def.id));
      if (def.id === 'sit') {
        btn.setAttribute('aria-pressed', 'false');
        sitBtn = btn;
      }
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        btn.classList.add('is-pressed');
        options.onAction(def.key, true);
      });
      const release = () => {
        btn.classList.remove('is-pressed');
        options.onAction(def.key, false);
      };
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('pointerleave', release);
      actions.appendChild(btn);
    }
    this.sitButton = sitBtn!;

    this.root.append(pad, actions);
    parent.appendChild(this.root);

    window.addEventListener(
      'pointerdown',
      (e) => {
        if (e.pointerType === 'touch' && !this.touchActive) {
          this.touchActive = true;
          document.documentElement.classList.add('has-touch-ui');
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

  /** Syncs the medallion and thumbpad ring palette with the active day phase. */
  setPhase(phase: TimePhase): void {
    if (this.currentPhase === phase) return;
    this.currentPhase = phase;
    this.root.dataset.phase = phase;
  }

  /** Reflects whether the character is currently seated in Chill Mode. */
  setSitting(sitting: boolean): void {
    if (this.sitting === sitting) return;
    this.sitting = sitting;
    this.sitButton.classList.toggle('is-active', sitting);
    this.sitButton.setAttribute('aria-pressed', String(sitting));
  }

  private syncVisibility(): void {
    const show = this.visible && this.touchActive;
    this.root.classList.toggle('is-hidden', !show);
    this.root.setAttribute('aria-hidden', String(!show));
  }
}

export interface ActionPromptOptions {
  parent?: HTMLElement;
  onTrigger: () => void;
}

export type BoatPromptOptions = ActionPromptOptions;
export type LanternPromptOptions = ActionPromptOptions;
export type StoneSkipPromptOptions = ActionPromptOptions;

interface ActionPromptConfig extends ActionPromptOptions {
  className: string;
  defaultLabel: string;
  defaultAriaLabel?: string;
}

interface TogglePromptLabels {
  enterLabel: string;
  enterAriaLabel: string;
  exitLabel: string;
  exitAriaLabel: string;
}

/**
 * Shared floating action capsule at the bottom-center HUD with phase-synced
 * palette, desktop key badge, and pointer isolation.
 */
class ActionPromptBase {
  protected readonly button: HTMLButtonElement;
  protected readonly keyEl: HTMLSpanElement;
  protected readonly labelEl: HTMLSpanElement;
  private currentPhase: TimePhase = 'morning';

  constructor(config: ActionPromptConfig) {
    const parent = config.parent ?? document.body;
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.className = `action-prompt-btn ${config.className} is-hidden`;
    this.button.dataset.phase = this.currentPhase;
    this.button.setAttribute('aria-hidden', 'true');
    this.button.tabIndex = -1;

    this.keyEl = document.createElement('span');
    this.keyEl.className = `action-prompt-btn__key ${config.className}__key`;
    this.keyEl.textContent = 'E';

    this.labelEl = document.createElement('span');
    this.labelEl.className = `action-prompt-btn__label ${config.className}__label`;
    this.labelEl.textContent = config.defaultLabel;
    if (config.defaultAriaLabel) {
      this.button.setAttribute('aria-label', config.defaultAriaLabel);
    }

    this.button.append(this.keyEl, this.labelEl);
    this.button.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    this.button.addEventListener('click', (e) => {
      e.stopPropagation();
      config.onTrigger();
    });
    parent.appendChild(this.button);
  }

  /** Syncs the prompt pill ring and contrast palette with the active day phase. */
  setPhase(phase: TimePhase): void {
    if (this.currentPhase === phase) return;
    this.currentPhase = phase;
    this.button.dataset.phase = phase;
  }

  protected applyVisibility(visible: boolean, focusable = visible): void {
    this.button.classList.toggle('is-hidden', !visible);
    this.button.setAttribute('aria-hidden', String(!visible));
    this.button.tabIndex = visible && focusable ? 0 : -1;
  }
}

class ToggleActionPromptBase extends ActionPromptBase {
  private mode: 'hidden' | 'enter' | 'exit' = 'hidden';
  private readonly labels: TogglePromptLabels;

  constructor(options: ActionPromptOptions, className: string, labels: TogglePromptLabels) {
    super({
      ...options,
      className,
      defaultLabel: labels.enterLabel,
      defaultAriaLabel: labels.enterAriaLabel,
    });
    this.labels = labels;
  }

  setState(state: 'hidden' | 'enter' | 'exit'): void {
    if (this.mode === state) return;
    this.mode = state;
    this.applyVisibility(state !== 'hidden');
    if (state === 'enter') {
      this.labelEl.textContent = this.labels.enterLabel;
      this.button.setAttribute('aria-label', this.labels.enterAriaLabel);
    } else if (state === 'exit') {
      this.labelEl.textContent = this.labels.exitLabel;
      this.button.setAttribute('aria-label', this.labels.exitAriaLabel);
    }
  }
}

/**
 * Floating action button that appears when the player is at a river edge
 * near the boat (to board) or steering the boat near a river edge (to exit).
 */
export class BoatPromptButton extends ToggleActionPromptBase {
  constructor(options: BoatPromptOptions) {
    super(options, 'boat-prompt-btn', {
      enterLabel: 'Enter Boat',
      enterAriaLabel: 'Enter Boat (E)',
      exitLabel: 'Exit Boat',
      exitAriaLabel: 'Exit Boat (E)',
    });
  }
}

/**
 * Floating action capsule at the river edge to enter or exit stone skipping mode.
 */
export class StoneSkipPromptButton extends ToggleActionPromptBase {
  constructor(options: StoneSkipPromptOptions) {
    super(options, 'stone-skip-prompt-btn', {
      enterLabel: 'Stone Skipping',
      enterAriaLabel: 'Stone Skipping (E)',
      exitLabel: 'Stop Skipping',
      exitAriaLabel: 'Stop Skipping (E)',
    });
  }
}

/**
 * Floating action pill near the meadow lantern for starting the firefly
 * catching round or releasing caught fireflies back into the meadow.
 */
export class LanternPromptButton extends ActionPromptBase {
  private mode: LanternPromptState = 'hidden';
  private lastCaughtCount = -1;

  constructor(options: LanternPromptOptions) {
    super({
      ...options,
      className: 'lantern-prompt-btn',
      defaultLabel: 'Catch Fireflies',
    });
  }

  setState(state: LanternPromptState, caughtCount: number, bestScore: number): void {
    if (this.mode === state && this.lastCaughtCount === caughtCount && state !== 'day_hint') return;
    this.mode = state;
    this.lastCaughtCount = caughtCount;

    const visible = state !== 'hidden';
    this.applyVisibility(visible, state !== 'day_hint');
    this.button.classList.toggle('is-hint', state === 'day_hint');

    if (state === 'start') {
      this.keyEl.hidden = false;
      this.keyEl.textContent = 'E';
      this.labelEl.textContent = bestScore > 0 ? `Catch Fireflies · Best ${bestScore}` : 'Catch Fireflies (60s)';
      this.button.setAttribute('aria-label', 'Start Firefly Catching Minigame (E)');
    } else if (state === 'release') {
      this.keyEl.hidden = false;
      this.keyEl.textContent = 'E';
      this.labelEl.textContent = `Release Fireflies (${caughtCount})`;
      this.button.setAttribute('aria-label', `Release ${caughtCount} caught fireflies (E)`);
    } else if (state === 'day_hint') {
      this.keyEl.hidden = true;
      this.labelEl.textContent =
        bestScore > 0 ? `Lantern · Dusk/Night (Best ${bestScore})` : 'Lantern · Come back at Dusk';
      this.button.setAttribute('aria-label', 'Firefly Lantern available at Dusk and Night');
    }
  }
}

/**
 * Firefly minigame HUD: top-left stack (Best, Scoresheet, Score) and
 * top-center countdown timer pill below the time-of-day capsule.
 */
export class FireflyHud {
  private readonly root: HTMLDivElement;
  private readonly stackEl: HTMLDivElement;
  private readonly bestEl: HTMLDivElement;
  private readonly scoresheetEl: HTMLDivElement;
  private readonly goldCountEl: HTMLSpanElement;
  private readonly amberCountEl: HTMLSpanElement;
  private readonly blueCountEl: HTMLSpanElement;
  private readonly scoreEl: HTMLDivElement;
  private readonly statusEl: HTMLDivElement;
  private readonly timerEl: HTMLDivElement;
  private currentPhase: TimePhase = 'morning';
  private visible = false;

  constructor(parent: HTMLElement = document.body) {
    this.root = document.createElement('div');
    this.root.className = 'firefly-hud is-hidden';
    this.root.dataset.phase = this.currentPhase;
    this.root.setAttribute('aria-live', 'polite');

    this.stackEl = document.createElement('div');
    this.stackEl.className = 'firefly-hud__stack';

    this.bestEl = document.createElement('div');
    this.bestEl.className = 'firefly-hud__card firefly-hud__best';
    this.bestEl.textContent = 'BEST: 0';

    this.scoresheetEl = document.createElement('div');
    this.scoresheetEl.className = 'firefly-hud__card firefly-hud__scoresheet';

    const createTierRow = (tier: 'gold' | 'amber' | 'blue', label: string): HTMLSpanElement => {
      const row = document.createElement('div');
      row.className = `firefly-hud__tier firefly-hud__tier--${tier}`;

      const nameEl = document.createElement('span');
      nameEl.className = 'firefly-hud__tier-name';
      nameEl.textContent = label;

      const countEl = document.createElement('span');
      countEl.className = 'firefly-hud__tier-count';
      countEl.textContent = 'x0';

      row.append(nameEl, countEl);
      this.scoresheetEl.appendChild(row);
      return countEl;
    };

    this.goldCountEl = createTierRow('gold', 'Gold:');
    this.amberCountEl = createTierRow('amber', 'Amber:');
    this.blueCountEl = createTierRow('blue', 'Blue:');

    this.scoreEl = document.createElement('div');
    this.scoreEl.className = 'firefly-hud__card firefly-hud__score';
    this.scoreEl.textContent = 'SCORE: 0';

    this.statusEl = document.createElement('div');
    this.statusEl.className = 'firefly-hud__card firefly-hud__status';
    this.statusEl.hidden = true;

    this.stackEl.append(this.bestEl, this.scoresheetEl, this.scoreEl, this.statusEl);

    this.timerEl = document.createElement('div');
    this.timerEl.className = 'firefly-hud__card firefly-hud__timer';
    this.timerEl.textContent = '60s';

    this.root.append(this.stackEl, this.timerEl);
    parent.appendChild(this.root);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.syncVisibility(false);
  }

  setPhase(phase: TimePhase): void {
    if (this.currentPhase === phase) return;
    this.currentPhase = phase;
    this.root.dataset.phase = phase;
  }

  update(snap: FireflyMinigameSnapshot): void {
    const active = snap.state === 'active';
    const needsRelease = snap.state === 'needs_release';
    const show = this.visible && (active || needsRelease);
    this.syncVisibility(show);
    if (!show) return;

    this.root.classList.toggle('is-release', needsRelease);
    this.root.classList.toggle('is-urgent', active && snap.timeLeft <= 10);

    this.bestEl.textContent = `BEST: ${snap.bestScore}`;
    this.goldCountEl.textContent = `x${snap.caughtByTier.gold}`;
    this.amberCountEl.textContent = `x${snap.caughtByTier.amber}`;
    this.blueCountEl.textContent = `x${snap.caughtByTier.blue}`;
    this.scoreEl.textContent = `SCORE: ${snap.score}`;

    if (active) {
      this.timerEl.hidden = false;
      this.timerEl.textContent = `${Math.ceil(snap.timeLeft)}s`;
      this.statusEl.hidden = true;
    } else {
      this.timerEl.hidden = true;
      this.statusEl.hidden = false;
      this.statusEl.textContent = 'Release at lantern';
    }
  }

  private syncVisibility(show: boolean): void {
    this.root.classList.toggle('is-hidden', !show);
    this.root.setAttribute('aria-hidden', String(!show));
  }
}

/**
 * Subtle translucent top & bottom cinema bars displayed during the firefly release
 * sequence to frame the lantern and meadow sky.
 */
export class CinematicBars {
  private readonly root: HTMLDivElement;
  private readonly topBar: HTMLDivElement;
  private readonly bottomBar: HTMLDivElement;
  private lastAmount = -1;

  constructor(parent: HTMLElement = document.body) {
    this.root = document.createElement('div');
    this.root.className = 'cinematic-bars is-hidden';
    this.root.setAttribute('aria-hidden', 'true');

    this.topBar = document.createElement('div');
    this.topBar.className = 'cinematic-bars__bar cinematic-bars__bar--top';

    this.bottomBar = document.createElement('div');
    this.bottomBar.className = 'cinematic-bars__bar cinematic-bars__bar--bottom';

    this.root.append(this.topBar, this.bottomBar);
    parent.appendChild(this.root);
  }

  setAmount(amount: number): void {
    const clamped = Math.max(0, Math.min(1, amount));
    if (Math.abs(clamped - this.lastAmount) < 0.005) return;
    this.lastAmount = clamped;

    const active = clamped > 0.005;
    this.root.classList.toggle('is-hidden', !active);
    if (!active) return;

    const yPct = (1 - clamped) * 100;
    this.topBar.style.transform = `translateY(${(-yPct).toFixed(2)}%)`;
    this.bottomBar.style.transform = `translateY(${yPct.toFixed(2)}%)`;
    this.root.style.opacity = clamped.toFixed(3);
  }
}
