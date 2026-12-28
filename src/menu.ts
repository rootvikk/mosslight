export interface AvatarOption {
  id: string;
  label: string;
  portraitUrl: string;
}

const PLAY_LABELS = [
  'Discover',
  'Enchant',
  'Wonder',
  'Whimsy',
  'Frolic',
  'Daydream',
  'Journey',
  'Sprinkle',
  'Meadow',
  'Amble',
] as const;

const PLAY_LABEL_STORAGE_KEY = 'mosslight.playLabelIndex';

function getNextPlayLabel(): string {
  try {
    const raw = window.localStorage.getItem(PLAY_LABEL_STORAGE_KEY);
    const parsed = raw !== null ? Number.parseInt(raw, 10) : -1;
    const prevIndex = Number.isInteger(parsed) && parsed >= 0 && parsed < PLAY_LABELS.length ? parsed : -1;
    const nextIndex = (prevIndex + 1) % PLAY_LABELS.length;
    window.localStorage.setItem(PLAY_LABEL_STORAGE_KEY, String(nextIndex));
    return PLAY_LABELS[nextIndex];
  } catch {
    return PLAY_LABELS[Math.floor(Math.random() * PLAY_LABELS.length)];
  }
}

const DEFAULT_AVATARS: AvatarOption[] = [
  {
    id: 'main-character',
    label: 'Meadow Bunny',
    portraitUrl: new URL('../assets/main-character/main-character.png', import.meta.url).href,
  },
];

function createArrowSvg(direction: 'prev' | 'next'): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 36 42');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('main-menu__arrow-icon');

  // Rounded equilateral-style triangle pointing right, mirrored via CSS for prev.
  const path = document.createElementNS(ns, 'path');
  path.setAttribute(
    'd',
    'M6 5.2C6 2.1 9.4 0.2 12.1 1.8L32.2 17.6C34.6 19.2 34.6 22.8 32.2 24.4L12.1 40.2C9.4 41.8 6 39.9 6 36.8V5.2Z'
  );
  svg.appendChild(path);

  if (direction === 'prev') {
    svg.classList.add('main-menu__arrow-icon--prev');
  }
  return svg;
}

function createBrushButton(label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'main-menu__start';

  const bg = document.createElement('span');
  bg.className = 'main-menu__start-bg';
  bg.setAttribute('aria-hidden', 'true');

  const text = document.createElement('span');
  text.className = 'main-menu__start-label';
  text.textContent = label;

  button.append(bg, text);
  button.addEventListener('click', onClick);
  return button;
}

export interface MainMenuOptions {
  parent?: HTMLElement;
  avatars?: AvatarOption[];
  onStart: (avatar: AvatarOption) => void;
  onUiClick?: () => void;
  onStartClick?: () => void;
}

/**
 * Fullscreen main menu overlay matching the Creaturekind/Mosslight Figma design.
 */
export class MainMenu {
  private readonly root: HTMLDivElement;
  private readonly portrait: HTMLImageElement;
  private readonly card: HTMLDivElement;
  private readonly startButton: HTMLButtonElement;
  private readonly avatars: AvatarOption[];
  private readonly onStart: (avatar: AvatarOption) => void;
  private readonly onUiClick?: () => void;
  private readonly onStartClick?: () => void;
  private selectedIndex = 0;
  private visible = true;
  private readonly onKeyDown: (e: KeyboardEvent) => void;

  constructor(options: MainMenuOptions) {
    const parent = options.parent ?? document.body;
    this.avatars = options.avatars?.length ? options.avatars : DEFAULT_AVATARS;
    this.onStart = options.onStart;
    this.onUiClick = options.onUiClick;
    this.onStartClick = options.onStartClick;

    this.root = document.createElement('div');
    this.root.className = 'main-menu';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', 'Main Menu');

    const content = document.createElement('div');
    content.className = 'main-menu__content';

    const avatarRow = document.createElement('div');
    avatarRow.className = 'main-menu__avatar-row';

    const prevButton = document.createElement('button');
    prevButton.type = 'button';
    prevButton.className = 'main-menu__arrow';
    prevButton.setAttribute('aria-label', 'Previous character');
    prevButton.appendChild(createArrowSvg('prev'));
    prevButton.addEventListener('click', () => this.cycleAvatar(-1));

    this.card = document.createElement('div');
    this.card.className = 'main-menu__card';

    this.portrait = document.createElement('img');
    this.portrait.className = 'main-menu__portrait';
    this.portrait.draggable = false;
    this.card.appendChild(this.portrait);

    const nextButton = document.createElement('button');
    nextButton.type = 'button';
    nextButton.className = 'main-menu__arrow';
    nextButton.setAttribute('aria-label', 'Next character');
    nextButton.appendChild(createArrowSvg('next'));
    nextButton.addEventListener('click', () => this.cycleAvatar(1));

    avatarRow.append(prevButton, this.card, nextButton);

    this.startButton = createBrushButton(getNextPlayLabel(), () => this.triggerStart());

    content.append(avatarRow, this.startButton);
    this.root.appendChild(content);
    parent.appendChild(this.root);

    this.renderAvatar();

    this.onKeyDown = (e: KeyboardEvent) => {
      if (!this.visible || e.repeat) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.cycleAvatar(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.cycleAvatar(1);
      } else if (e.key === 'Enter' && document.activeElement === document.body) {
        e.preventDefault();
        this.triggerStart();
      }
    };
    window.addEventListener('keydown', this.onKeyDown);
  }

  private cycleAvatar(delta: -1 | 1): void {
    this.onUiClick?.();
    const count = this.avatars.length;
    this.selectedIndex = (this.selectedIndex + delta + count) % count;
    this.renderAvatar();
    this.card.classList.remove('is-pulsing');
    // Force reflow so rapid clicks replay the subtle card feedback.
    void this.card.offsetWidth;
    this.card.classList.add('is-pulsing');
  }

  private renderAvatar(): void {
    const current = this.avatars[this.selectedIndex];
    this.portrait.src = current.portraitUrl;
    this.portrait.alt = current.label;
  }

  private triggerStart(): void {
    if (!this.visible) return;
    this.onStartClick?.();
    this.onStart(this.avatars[this.selectedIndex]);
  }

  hide(): void {
    this.visible = false;
    this.root.classList.add('is-hidden');
    this.root.setAttribute('aria-hidden', 'true');
  }

  show(): void {
    this.visible = true;
    this.root.classList.remove('is-hidden');
    this.root.removeAttribute('aria-hidden');
  }
}

export interface PauseMenuOptions {
  parent?: HTMLElement;
  onContinue: () => void;
  onSettings: () => void;
  onMainMenu: () => void;
  onUiClick?: () => void;
}

/**
 * Fullscreen pause overlay matching the Creaturekind/Mosslight Figma PauseMenu (`57:5`).
 */
export class PauseMenu {
  private readonly root: HTMLDivElement;

  constructor(options: PauseMenuOptions) {
    const parent = options.parent ?? document.body;

    this.root = document.createElement('div');
    this.root.className = 'pause-menu is-hidden';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', 'Pause Menu');
    this.root.setAttribute('aria-hidden', 'true');

    const content = document.createElement('div');
    content.className = 'pause-menu__content';

    const continueBtn = createBrushButton('Continue', () => {
      options.onUiClick?.();
      options.onContinue();
    });
    const settingsBtn = createBrushButton('Settings', () => {
      options.onUiClick?.();
      options.onSettings();
    });
    const mainMenuBtn = createBrushButton('Main Menu', () => {
      options.onUiClick?.();
      options.onMainMenu();
    });

    content.append(continueBtn, settingsBtn, mainMenuBtn);
    this.root.appendChild(content);
    parent.appendChild(this.root);
  }

  hide(): void {
    this.root.classList.add('is-hidden');
    this.root.setAttribute('aria-hidden', 'true');
  }

  show(): void {
    this.root.classList.remove('is-hidden');
    this.root.removeAttribute('aria-hidden');
  }
}

export interface SettingsMenuOptions {
  parent?: HTMLElement;
  getFootstepsEnabled: () => boolean;
  onFootstepsChange: (enabled: boolean) => void;
  getMuted: () => boolean;
  onMutedChange: (muted: boolean) => void;
  getTimePaused?: () => boolean;
  onTimePausedChange?: (paused: boolean) => void;
  getVolume: (bus: 'master' | 'music' | 'ambience' | 'sfx') => number;
  onVolumeChange: (bus: 'master' | 'music' | 'ambience' | 'sfx', value: number) => void;
  onBack: () => void;
  onUiClick?: () => void;
}

const VOLUME_ROWS: ReadonlyArray<{ bus: 'master' | 'music' | 'ambience' | 'sfx'; label: string }> = [
  { bus: 'master', label: 'Master' },
  { bus: 'music', label: 'Music' },
  { bus: 'ambience', label: 'Ambience' },
  { bus: 'sfx', label: 'SFX' },
];

const CONTROLS_GUIDE: ReadonlyArray<{ key: string; desc: string }> = [
  { key: 'WASD / Arrows / Joystick', desc: 'Move' },
  { key: 'Space', desc: 'Hop' },
  { key: 'E', desc: 'Wave' },
  { key: 'C', desc: 'Sit / Chill' },
  { key: 'T', desc: 'Change Time' },
  { key: 'P', desc: 'Pause time' },
  { key: 'Click / Drag', desc: 'Interact / Pan' },
  { key: 'Scroll', desc: 'Zoom' },
];

/**
 * Fullscreen settings overlay matching the Creaturekind/Mosslight Figma Settings (`57:21`).
 */
export class SettingsMenu {
  private readonly root: HTMLDivElement;
  private readonly footstepsToggle: HTMLButtonElement;
  private readonly muteToggle: HTMLButtonElement;
  private readonly timePauseToggle: HTMLButtonElement | null = null;
  private readonly sliders = new Map<'master' | 'music' | 'ambience' | 'sfx', HTMLInputElement>();
  private readonly options: SettingsMenuOptions;

  constructor(options: SettingsMenuOptions) {
    this.options = options;
    const parent = options.parent ?? document.body;

    this.root = document.createElement('div');
    this.root.className = 'settings-menu is-hidden';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', 'Settings');
    this.root.setAttribute('aria-hidden', 'true');

    const content = document.createElement('div');
    content.className = 'settings-menu__content';

    const controls = document.createElement('div');
    controls.className = 'settings-menu__controls';

    // Footsteps toggle (Figma 57:43)
    const footstepsRow = document.createElement('div');
    footstepsRow.className = 'settings-menu__row';
    const footstepsLabel = document.createElement('span');
    footstepsLabel.className = 'settings-menu__label';
    footstepsLabel.textContent = 'Footsteps';

    this.footstepsToggle = document.createElement('button');
    this.footstepsToggle.type = 'button';
    this.footstepsToggle.className = 'settings-menu__checkbox';
    this.footstepsToggle.setAttribute('aria-label', 'Toggle footsteps sound');
    this.footstepsToggle.addEventListener('click', () => {
      const next = !this.options.getFootstepsEnabled();
      this.options.onFootstepsChange(next);
      this.options.onUiClick?.();
      this.sync();
    });
    footstepsRow.append(footstepsLabel, this.footstepsToggle);
    controls.appendChild(footstepsRow);

    // Mute toggle
    const muteRow = document.createElement('div');
    muteRow.className = 'settings-menu__row';
    const muteLabel = document.createElement('span');
    muteLabel.className = 'settings-menu__label';
    muteLabel.textContent = 'Mute Audio';

    this.muteToggle = document.createElement('button');
    this.muteToggle.type = 'button';
    this.muteToggle.className = 'settings-menu__checkbox';
    this.muteToggle.setAttribute('aria-label', 'Toggle mute audio');
    this.muteToggle.addEventListener('click', () => {
      const next = !this.options.getMuted();
      this.options.onMutedChange(next);
      if (!next) this.options.onUiClick?.();
      this.sync();
    });
    muteRow.append(muteLabel, this.muteToggle);
    controls.appendChild(muteRow);

    if (this.options.getTimePaused && this.options.onTimePausedChange) {
      const timeRow = document.createElement('div');
      timeRow.className = 'settings-menu__row';
      const timeLabel = document.createElement('span');
      timeLabel.className = 'settings-menu__label';
      timeLabel.textContent = 'Freeze Time';

      const timeToggle = document.createElement('button');
      timeToggle.type = 'button';
      timeToggle.className = 'settings-menu__checkbox';
      timeToggle.setAttribute('aria-label', 'Toggle freeze time of day');
      timeToggle.addEventListener('click', () => {
        const next = !this.options.getTimePaused?.();
        this.options.onTimePausedChange?.(next);
        this.options.onUiClick?.();
        this.sync();
      });
      this.timePauseToggle = timeToggle;
      timeRow.append(timeLabel, timeToggle);
      controls.appendChild(timeRow);
    }

    // Volume sliders for AudioManager buses
    for (const { bus, label } of VOLUME_ROWS) {
      const row = document.createElement('label');
      row.className = 'settings-menu__row settings-menu__row--slider';

      const text = document.createElement('span');
      text.className = 'settings-menu__label settings-menu__label--sub';
      text.textContent = label;

      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '0';
      slider.max = '100';
      slider.step = '1';
      slider.className = 'settings-menu__slider';
      slider.addEventListener('input', () => {
        this.options.onVolumeChange(bus, Number(slider.value) / 100);
      });

      this.sliders.set(bus, slider);
      row.append(text, slider);
      controls.appendChild(row);
    }

    // Back button (Figma 57:42)
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'settings-menu__back';
    const backArrow = createArrowSvg('prev');
    backArrow.classList.add('settings-menu__back-icon');
    const backText = document.createElement('span');
    backText.className = 'settings-menu__back-label';
    backText.textContent = 'Back';
    backBtn.append(backArrow, backText);
    backBtn.addEventListener('click', () => {
      this.options.onUiClick?.();
      this.options.onBack();
    });

    // Controls reference
    const guide = document.createElement('div');
    guide.className = 'settings-menu__guide';
    const guideTitle = document.createElement('div');
    guideTitle.className = 'settings-menu__guide-title';
    guideTitle.textContent = 'Controls';
    const guideGrid = document.createElement('div');
    guideGrid.className = 'settings-menu__guide-grid';
    for (const item of CONTROLS_GUIDE) {
      const keyEl = document.createElement('span');
      keyEl.className = 'settings-menu__guide-key';
      keyEl.textContent = item.key;
      const descEl = document.createElement('span');
      descEl.className = 'settings-menu__guide-desc';
      descEl.textContent = item.desc;
      guideGrid.append(keyEl, descEl);
    }
    guide.append(guideTitle, guideGrid);

    content.append(controls, guide, backBtn);
    this.root.appendChild(content);
    parent.appendChild(this.root);
    this.sync();
  }

  sync(): void {
    const footstepsOn = this.options.getFootstepsEnabled();
    this.footstepsToggle.classList.toggle('is-checked', footstepsOn);
    this.footstepsToggle.setAttribute('aria-pressed', String(footstepsOn));

    const muted = this.options.getMuted();
    this.muteToggle.classList.toggle('is-checked', muted);
    this.muteToggle.setAttribute('aria-pressed', String(muted));

    if (this.timePauseToggle && this.options.getTimePaused) {
      const paused = this.options.getTimePaused();
      this.timePauseToggle.classList.toggle('is-checked', paused);
      this.timePauseToggle.setAttribute('aria-pressed', String(paused));
    }

    for (const [bus, slider] of this.sliders) {
      slider.value = String(Math.round(this.options.getVolume(bus) * 100));
    }
  }

  hide(): void {
    this.root.classList.add('is-hidden');
    this.root.setAttribute('aria-hidden', 'true');
  }

  show(): void {
    this.sync();
    this.root.classList.remove('is-hidden');
    this.root.removeAttribute('aria-hidden');
  }
}
