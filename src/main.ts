import './style.css';
import { Application, Container, Graphics, Rectangle, Sprite, Text, Texture } from 'pixi.js';
import { PAL_INT } from './palette.ts';
import { Rng, clamp } from './rng.ts';
import { buildWorld, sampleSparkles, sampleFlotsam, riverPoint, nearestRiverCoords } from './world.ts';
import { TerrainLayer } from './terrain.ts';
import { SpatialGrid } from './spatial.ts';
import { buildSprites, createLilyBloomTextures, loadBoatSprites, loadLanternSprite, SWAY } from './sprites.ts';
import { Boat, findBoatAnchors } from './boat.ts';
import { makeGrainCanvas, TAU } from './brush.ts';
import { Camera } from './camera.ts';
import { Input } from './input.ts';
import { PostProcessFilter } from './postprocess.ts';
import { WindSystem, sampleGust } from './wind.ts';
import { WaterLife, type WaterLifeCallbacks } from './water.ts';
import { WildlifeSystem } from './wildlife.ts';
import { loadMeadowAnimalFrames, MeadowAnimalSystem } from './meadowAnimals.ts';
import { loadWoodsAnimalFrames, WoodsAnimalSystem } from './woodsAnimals.ts';
import { loadMarshAnimalFrames, MarshAnimalSystem } from './marshAnimals.ts';
import { loadScrublandAnimalFrames, ScrublandAnimalSystem } from './scrublandAnimals.ts';
import {
  createCloudShadowLayer,
  createMushroomGlowLayer,
  createPlayerNightGlow,
  loadFireflyFrames,
  MoteSystem,
  type MoteFocus,
} from './atmosphere.ts';
import { Character, loadCharacterFrames } from './character.ts';
import { FireflyMinigame } from './fireflyMinigame.ts';
import { TimeCycle, type TimeLighting } from './timecycle.ts';
import {
  BoatPromptButton,
  CinematicBars,
  FireflyHud,
  LanternPromptButton,
  SettingsHudButton,
  StoneSkipPromptButton,
  TimeCapsuleHud,
  TouchControls,
} from './hud.ts';
import { FullscreenGate, MainMenu, PauseMenu, SettingsMenu } from './menu.ts';
import { AudioManager } from './audio.ts';
import type { Prop, Ripple } from './types.ts';

type GameMode = 'menu' | 'playing' | 'paused' | 'settings';

function detectMobileDevice(): boolean {
  const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const touchSmall =
    typeof navigator !== 'undefined' &&
    navigator.maxTouchPoints > 0 &&
    Math.min(window.innerWidth, window.innerHeight) <= 1024;
  return coarse || touchSmall;
}

function getVisibleViewportSize(): { w: number; h: number } {
  const vv = window.visualViewport;
  const layoutW = document.documentElement.clientWidth || window.innerWidth;
  const layoutH = document.documentElement.clientHeight || window.innerHeight;
  const w = Math.max(1, Math.ceil(Math.max(vv?.width ?? 0, layoutW)));
  const h = Math.max(1, Math.ceil(Math.max(vv?.height ?? 0, layoutH)));
  return { w, h };
}

function isFullscreenActive(): boolean {
  const doc = document as Document & { webkitFullscreenElement?: Element | null };
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
}

function isStandaloneDisplayMode(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  const mqFull = typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: fullscreen)').matches;
  const mqStandalone =
    typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;
  return Boolean(nav.standalone || mqFull || mqStandalone);
}

function lockLandscapeOrientation(): void {
  const orientation = screen.orientation as ScreenOrientation & {
    lock?: (orientation: string) => Promise<void>;
  };
  if (typeof orientation?.lock === 'function') {
    void orientation.lock('landscape').catch(() => {
      // Browsers without fullscreen or iOS Safari reject orientation lock
    });
  }
}

function tryEnterMobileFullscreen(): Promise<boolean> {
  const el = document.documentElement as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
  };
  if (isFullscreenActive()) {
    lockLandscapeOrientation();
    return Promise.resolve(true);
  }
  try {
    if (typeof el.requestFullscreen === 'function') {
      const res = el.requestFullscreen({ navigationUI: 'hide' });
      if (res && typeof res.then === 'function') {
        const settled = res
          .then(() => {
            lockLandscapeOrientation();
            return isFullscreenActive();
          })
          .catch(() => false);
        return Promise.race([
          settled,
          new Promise<boolean>((resolve) => window.setTimeout(() => resolve(isFullscreenActive()), 450)),
        ]);
      }
      lockLandscapeOrientation();
      return Promise.resolve(isFullscreenActive());
    }
    if (typeof el.webkitRequestFullscreen === 'function') {
      const res = el.webkitRequestFullscreen() as Promise<void> | void;
      if (res && typeof res.then === 'function') {
        const settled = res
          .then(() => {
            lockLandscapeOrientation();
            return isFullscreenActive();
          })
          .catch(() => false);
        return Promise.race([
          settled,
          new Promise<boolean>((resolve) => window.setTimeout(() => resolve(isFullscreenActive()), 450)),
        ]);
      }
      lockLandscapeOrientation();
      return Promise.resolve(isFullscreenActive());
    }
  } catch {
    // Ignore when the browser rejects fullscreen (e.g. unsupported or missing gesture)
  }
  return Promise.resolve(false);
}

async function boot(): Promise<void> {
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const isMobile = detectMobileDevice();
  const initialView = getVisibleViewportSize();

  /* ------------------------------------------------------------------ setup */

  const app = new Application();
  await app.init({
    canvas,
    width: initialView.w,
    height: initialView.h,
    resolution: Math.min(window.devicePixelRatio || 1, 2),
    autoDensity: false,
    backgroundColor: 0x1a1d15,
    backgroundAlpha: 1,
    antialias: true,
    powerPreference: 'high-performance',
    preference: 'webgl',
  });

  const world = buildWorld(1337);
  const cam = new Camera(world, initialView.w, initialView.h);
  const terrain = new TerrainLayer(world, new Rng(9001), cam.bounds());
  const [
    sprites,
    boatSprites,
    lanternSprite,
    charFrames,
    fireflyFrames,
    meadowAnimalFrames,
    woodsAnimalFrames,
    marshAnimalFrames,
    scrublandAnimalFrames,
  ] = await Promise.all([
    buildSprites(),
    loadBoatSprites(),
    loadLanternSprite(),
    loadCharacterFrames(),
    loadFireflyFrames(),
    loadMeadowAnimalFrames(),
    loadWoodsAnimalFrames(),
    loadMarshAnimalFrames(),
    loadScrublandAnimalFrames(),
  ]);
  const riverRatio = world.river.center.length / 220;
  const sparkles = sampleSparkles(world, new Rng(555), Math.round(1800 * riverRatio));
  const flotsam = sampleFlotsam(world, new Rng(7788), Math.round(110 * riverRatio));
  const grainTexture = Texture.from(makeGrainCanvas(new Rng(31)));

  const rippleRng = new Rng(31337);
  const ripples: Ripple[] = [];
  let rippleTimer = 0.6;
  const spawnRippleAt = (i: number, u: number, size = 14, drift = 0.75): void => {
    if (ripples.length >= 40) ripples.shift();
    ripples.push({
      i,
      u,
      age: 0,
      life: rippleRng.range(1.8, 2.8),
      size,
      drift,
    });
  };
  const spawnWorldRipple = (rx: number, ry: number, size = 12, drift = 0.6): void => {
    if (size < 8 && ripples.length >= 18) return;
    const rc = nearestRiverCoords(world.river, rx, ry);
    spawnRippleAt(rc.i, rc.u, size, drift);
  };
  const RIVER_SKIP_ENTER_RADIUS = 96;
  const RIVER_SKIP_EXIT_RADIUS = 128;
  const isNearRiverBank = (x: number, y: number, probeR: number): boolean => {
    const midR = probeR > 40 ? probeR * 0.5 : 0;
    for (let k = 0; k < 8; k++) {
      const ang = (k / 8) * Math.PI * 2;
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      if (world.mask.at(x + cos * probeR, y + sin * probeR)) {
        return true;
      }
      if (midR > 0 && world.mask.at(x + cos * midR, y + sin * midR)) {
        return true;
      }
    }
    return false;
  };
  const riverSegWidths = new Float32Array(world.river.left.length);
  for (let i = 0; i < world.river.left.length; i++) {
    const l = world.river.left[i];
    const r = world.river.right[i];
    riverSegWidths[i] = Math.hypot(r.x - l.x, r.y - l.y);
  }
  const riverFlowRateAt = (i: number, u: number): number => {
    const n = riverSegWidths.length;
    const idx = clamp(Math.floor(((i % n) + n) % n), 0, n - 1);
    const w = riverSegWidths[idx] || 320;
    const widthFactor = clamp(360 / Math.max(180, w), 0.52, 1.45);
    const bankProfile = 0.35 + 0.65 * Math.sin(clamp(u, 0.05, 0.95) * Math.PI);
    return widthFactor * bankProfile;
  };
  const lilyBloomTextures = createLilyBloomTextures();
  const wind = new WindSystem();
  const waterLife = new WaterLife(world);
  const wildlife = new WildlifeSystem(world, {
    onWaterRipple: spawnWorldRipple,
  });
  const moteSystem = new MoteSystem(world);
  const timeCycle = new TimeCycle({ dayDuration: 300, startPhase: 'morning' });
  const advanceTimePhase = (): void => {
    timeCycle.nextPhase();
    audio.playPhaseChime();
  };
  const hud = new TimeCapsuleHud({
    onDoubleTap: () => {
      if (mode !== 'playing') return;
      advanceTimePhase();
    },
  });
  hud.setVisible(false);

  const input = new Input(canvas);
  input.setEnabled(false);

  const audio = new AudioManager();
  const unlockAudio = (): void => {
    audio.unlock();
  };
  window.addEventListener('click', unlockAudio, { passive: true });
  window.addEventListener('touchend', unlockAudio, { passive: true });
  window.addEventListener('pointerup', unlockAudio, { passive: true });
  window.addEventListener('keydown', unlockAudio, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      audio.unlock();
    }
  });

  const rotateOverlay = document.createElement('div');
  rotateOverlay.className = 'rotate-overlay is-hidden';
  rotateOverlay.setAttribute('role', 'button');
  rotateOverlay.setAttribute('tabindex', '0');
  rotateOverlay.setAttribute('aria-live', 'polite');
  rotateOverlay.innerHTML =
    '<div class="rotate-overlay__card">' +
    '<div class="rotate-overlay__icon" aria-hidden="true">📱</div>' +
    '<div class="rotate-overlay__title">Rotate to landscape</div>' +
    '<div class="rotate-overlay__sub">Mosslight is made for horizontal play</div>' +
    '</div>';
  document.body.appendChild(rotateOverlay);

  let portraitBlocked = false;
  let awaitingFullscreenGate = isMobile && !isFullscreenActive() && !isStandaloneDisplayMode();
  let mode: GameMode = 'menu';
  let hudVisible = false;
  let dismissFullscreenGate: () => void = () => {};

  const syncOrientationGuard = (w: number, h: number): void => {
    const nextBlocked = h > w;
    if (nextBlocked === portraitBlocked) return;
    const enteringLandscape = portraitBlocked && !nextBlocked;
    portraitBlocked = nextBlocked;
    rotateOverlay.classList.toggle('is-hidden', !portraitBlocked);
    rotateOverlay.setAttribute('aria-hidden', String(!portraitBlocked));
    if (portraitBlocked) {
      input.setEnabled(false);
      return;
    }
    if (mode === 'playing') {
      input.setEnabled(true);
    }
    if (isMobile) {
      if (isFullscreenActive()) {
        dismissFullscreenGate();
      } else if (enteringLandscape) {
        void tryEnterMobileFullscreen().then((entered) => {
          if (entered && !portraitBlocked) {
            dismissFullscreenGate();
          }
        });
      }
    }
  };

  const activateRotateFullscreen = (): void => {
    audio.unlock();
    void tryEnterMobileFullscreen().then((entered) => {
      if (entered && !portraitBlocked) {
        dismissFullscreenGate();
      }
    });
  };
  rotateOverlay.addEventListener('click', activateRotateFullscreen);
  rotateOverlay.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activateRotateFullscreen();
    }
  });

  let fireflyMinigame: FireflyMinigame | null = null;
  let stoneSkippingActive = false;
  let suppressWaveKey = false;
  const slingshotState = {
    active: false,
    pullStartX: 0,
    pullStartY: 0,
    pullCurX: 0,
    pullCurY: 0,
  };

  const exitStoneSkipping = (playClick = false): void => {
    if (!stoneSkippingActive && !slingshotState.active) return;
    stoneSkippingActive = false;
    slingshotState.active = false;
    input.cancelSlingshot();
    if (playClick) {
      audio.playUiClick();
    }
  };

  const canStartStoneSkipping = (): boolean => {
    if (mode !== 'playing') return false;
    if (getActiveBoat() !== null) return false;
    if (fireflyMinigame?.getReleaseDirective()) return false;
    if (fireflyMinigame?.getSnapshot().state === 'active') return false;
    if (character.state === 'sit') return false;
    if (findNearestBoardableBoat() !== null) return false;
    if (fireflyMinigame && fireflyMinigame.getPromptState() !== 'hidden') return false;
    if (world.mask.at(character.x, character.y)) return false;
    return isNearRiverBank(character.x, character.y, RIVER_SKIP_ENTER_RADIUS);
  };

  const shouldKeepStoneSkipping = (): boolean => {
    if (mode !== 'playing') return false;
    if (getActiveBoat() !== null) return false;
    if (fireflyMinigame?.getReleaseDirective()) return false;
    if (fireflyMinigame?.getSnapshot().state === 'active') return false;
    if (character.state === 'sit') return false;
    if (world.mask.at(character.x, character.y)) return false;
    return isNearRiverBank(character.x, character.y, RIVER_SKIP_EXIT_RADIUS);
  };

  const enterStoneSkipping = (): boolean => {
    if (stoneSkippingActive || !canStartStoneSkipping()) return false;
    stoneSkippingActive = true;
    const rc = nearestRiverCoords(world.river, character.x, character.y);
    character.glanceAt(rc.x);
    audio.playUiClick();
    return true;
  };

  const toggleStoneSkipping = (): boolean => {
    if (stoneSkippingActive) {
      exitStoneSkipping(true);
      return true;
    }
    return enterStoneSkipping();
  };

  const setHudVisible = (visible: boolean): void => {
    hudVisible = visible;
    hud.setVisible(visible);
    settingsHudBtn.setVisible(visible);
    fireflyHud.setVisible(visible);
    if (!visible) {
      boatPrompt.setState('hidden');
      lanternPrompt.setState('hidden', 0, 0);
      stoneSkipPrompt.setState('hidden');
    }
  };

  const interactLantern = (): boolean => {
    if (mode !== 'playing' || !fireflyMinigame) return false;
    if (getActiveBoat() !== null) return false;
    if (!fireflyMinigame.isNearLantern(character.x, character.y)) return false;
    return fireflyMinigame.interact(timeCycle.sample().phase, character.x, character.y);
  };

  const toggleBoat = (): boolean => {
    if (mode !== 'playing') return false;
    const tNow = performance.now() / 1000;
    const current = getActiveBoat();
    if (!current) {
      const target = findNearestBoardableBoat();
      if (!target) return false;
      exitStoneSkipping();
      target.enter(character, tNow);
      audio.playHopSfx('splash');
      const rc = nearestRiverCoords(world.river, target.x, target.y);
      spawnRippleAt(rc.i, rc.u, 15, 0.8);
      return true;
    }
    if (current.canExit) {
      if (current.exit(character, tNow)) {
        audio.playHopSfx('grass');
        return true;
      }
    }
    return false;
  };

  const boatPrompt = new BoatPromptButton({
    onTrigger: () => {
      toggleBoat();
    },
  });

  const lanternPrompt = new LanternPromptButton({
    onTrigger: () => {
      interactLantern();
    },
  });

  const stoneSkipPrompt = new StoneSkipPromptButton({
    onTrigger: () => {
      toggleStoneSkipping();
    },
  });

  const fireflyHud = new FireflyHud();
  fireflyHud.setVisible(false);

  const cinematicBars = new CinematicBars();

  const touchControls = new TouchControls({
    onMove: (x, y) => input.setVirtualMove(x, y),
    onAction: (key, down) => input.setVirtualKey(key, down),
  });
  touchControls.setVisible(false);

  const openPauseMenu = (): void => {
    if (mode !== 'playing') return;
    mode = 'paused';
    exitStoneSkipping();
    input.setEnabled(false);
    setHudVisible(false);
    cinematicBars.setAmount(0);
    touchControls.setVisible(false);
    settingsMenu.hide();
    pauseMenu.show();
  };

  const resumeGame = (): void => {
    mode = 'playing';
    pauseMenu.hide();
    settingsMenu.hide();
    menu.hide();
    setHudVisible(character.state !== 'sit');
    touchControls.setVisible(true);
    input.setEnabled(!portraitBlocked);
  };

  const settingsHudBtn = new SettingsHudButton({
    onClick: () => {
      audio.playUiClick();
      openPauseMenu();
    },
  });
  settingsHudBtn.setVisible(false);

  let activeAvatarId = 'main-character';
  let pendingAvatarId: string | null = null;

  const menu = new MainMenu({
    initiallyHidden: awaitingFullscreenGate,
    onUiClick: () => audio.playUiClick(),
    onStartClick: () => {
      audio.playUiStart();
      if (isMobile) void tryEnterMobileFullscreen();
    },
    onStart: async (avatar) => {
      if (mode === 'playing') return;
      if (avatar.id === activeAvatarId) {
        resumeGame();
        return;
      }
      pendingAvatarId = avatar.id;
      const frames = await loadCharacterFrames(avatar.id);
      if (pendingAvatarId !== avatar.id) return;
      activeAvatarId = avatar.id;
      character.setFrames(frames);
      resumeGame();
    },
  });

  const fullscreenGate = new FullscreenGate({
    onEnterFullscreen: () => {
      audio.unlock();
      audio.playUiClick();
      return tryEnterMobileFullscreen().then(() => {
        dismissFullscreenGate();
      });
    },
  });

  dismissFullscreenGate = (): void => {
    if (!awaitingFullscreenGate) return;
    awaitingFullscreenGate = false;
    fullscreenGate.hide();
    if (mode === 'menu') {
      menu.show();
    }
  };

  if (awaitingFullscreenGate) {
    fullscreenGate.show();
  }

  const pauseMenu = new PauseMenu({
    onUiClick: () => audio.playUiClick(),
    onContinue: () => resumeGame(),
    onSettings: () => {
      mode = 'settings';
      pauseMenu.hide();
      settingsMenu.show();
    },
    onMainMenu: () => {
      mode = 'menu';
      exitStoneSkipping();
      pauseMenu.hide();
      settingsMenu.hide();
      setHudVisible(false);
      cinematicBars.setAmount(0);
      touchControls.setVisible(false);
      input.setEnabled(false);
      menu.show();
    },
  });

  const settingsMenu = new SettingsMenu({
    onUiClick: () => audio.playUiClick(),
    getFootstepsEnabled: () => audio.isFootstepsEnabled(),
    onFootstepsChange: (enabled) => audio.setFootstepsEnabled(enabled),
    getMuted: () => audio.isMuted(),
    onMutedChange: (muted) => audio.setMuted(muted),
    getTimePaused: () => timeCycle.paused,
    onTimePausedChange: (paused) => {
      timeCycle.paused = paused;
    },
    getVolume: (bus) => audio.getVolume(bus),
    onVolumeChange: (bus, value) => audio.setVolume(bus, value),
    onBack: () => {
      mode = 'paused';
      settingsMenu.hide();
      pauseMenu.show();
    },
  });

  window.addEventListener('keyup', (e) => {
    if (e.key.toLowerCase() === 'e') {
      suppressWaveKey = false;
    }
  });
  window.addEventListener('blur', () => {
    suppressWaveKey = false;
  });

  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (e.key === 'Escape') {
      if (mode === 'playing') {
        if (stoneSkippingActive) {
          exitStoneSkipping(true);
          return;
        }
        audio.playUiClick();
        openPauseMenu();
      } else if (mode === 'paused') {
        audio.playUiClick();
        resumeGame();
      } else if (mode === 'settings') {
        audio.playUiClick();
        mode = 'paused';
        settingsMenu.hide();
        pauseMenu.show();
      }
      return;
    }

    if (mode !== 'playing') return;
    const k = e.key.toLowerCase();
    if (fireflyMinigame?.getReleaseDirective() && (k === 'e' || k === ' ')) {
      fireflyMinigame.skipReleaseCinematic();
      return;
    }
    if (k === 't') {
      advanceTimePhase();
    } else if (k === 'p') {
      timeCycle.togglePause();
    } else if (k === 'e') {
      const activeBoat = getActiveBoat();
      if (activeBoat !== null) {
        if (!toggleBoat()) {
          // Wave from the boat out on open water to call nearby ducks into your wake
          const lightingNow = timeCycle.sample();
          audio.playWaveEmote();
          if (wildlife.onPlayerWave(activeBoat.x, activeBoat.y, lightingNow.daylightFactor, cam.bounds())) {
            audio.playBirdReply(lightingNow.daylightFactor);
          }
          marshAnimals.onPlayerWave(activeBoat.x, activeBoat.y, lightingNow.daylightFactor, true);
          spawnWorldRipple(activeBoat.x, activeBoat.y, 13, 0.75);
        } else {
          suppressWaveKey = true;
        }
      } else if (stoneSkippingActive) {
        exitStoneSkipping(true);
        suppressWaveKey = true;
      } else if (toggleBoat() || interactLantern() || enterStoneSkipping()) {
        suppressWaveKey = true;
      }
    }
  });

/* ------------------------------------------------------------ scene graph */

const worldRoot = new Container();
app.stage.addChild(worldRoot);

const worldContainer = new Container();
worldRoot.addChild(worldContainer);

worldContainer.addChild(terrain.container);

const footprintGraphics = new Graphics();
worldContainer.addChild(footprintGraphics);

const submergedLilyContainer = new Container();
worldContainer.addChild(submergedLilyContainer);

const waterGraphics = new Graphics();
worldContainer.addChild(waterGraphics);

const lilyContainer = new Container();
worldContainer.addChild(lilyContainer);

const wildlifeShadowGraphics = new Graphics();
worldContainer.addChild(wildlifeShadowGraphics);

const playerGlow = createPlayerNightGlow();
worldContainer.addChild(playerGlow.sprite);

const propsContainer = new Container();
propsContainer.sortableChildren = true;
worldContainer.addChild(propsContainer);

interface PropNode {
  prop: Prop;
  sprite: Sprite;
  bloomSprite?: Sprite;
  baseScaleX: number;
  baseScaleY: number;
  bend: number;
  bendVel: number;
  squash: number;
  squashVel: number;
  rustle: number;
  shedCooldown: number;
  wasInside: boolean;
  submerge: number;
  submergeHold: number;
  bloomTimer: number;
  bloomCooldown: number;
  lilyNoteIdx: number;
}

const propGrid = new SpatialGrid<PropNode>(256);
let visiblePropNodes: PropNode[] = [];
const propScratchA: PropNode[] = [];
const propScratchB: PropNode[] = [];
let usePropScratchA = true;
for (const p of world.props) {
  const list = sprites[p.type];
  if (!list || list.length === 0) continue;
  const sp = list[p.variant % list.length];
  const s = p.scale;
  const sprite = new Sprite(sp.texture);
  sprite.anchor.set(0.5, p.type === 'lily' ? 0.5 : 1);
  const scaleX = (sp.flip ? -1 : 1) * ((s * sp.w) / sp.texture.width);
  const scaleY = (s * sp.h) / sp.texture.height;
  sprite.scale.set(scaleX, scaleY);
  sprite.position.set(p.x, p.y);
  sprite.zIndex = p.y;
  sprite.visible = false;
  let bloomSprite: Sprite | undefined;
  if (p.type === 'lily') {
    lilyContainer.addChild(sprite);
    const bloomTex = lilyBloomTextures[p.variant % lilyBloomTextures.length];
    bloomSprite = new Sprite(bloomTex);
    bloomSprite.anchor.set(0.5, 0.5);
    bloomSprite.position.set(p.x, p.y - 2);
    bloomSprite.visible = false;
    lilyContainer.addChild(bloomSprite);
  } else {
    propsContainer.addChild(sprite);
  }
  propGrid.insert(p.x, p.y, {
    prop: p,
    sprite,
    bloomSprite,
    baseScaleX: scaleX,
    baseScaleY: scaleY,
    bend: 0,
    bendVel: 0,
    squash: 0,
    squashVel: 0,
    rustle: 0,
    shedCooldown: 0,
    wasInside: false,
    submerge: 0,
    submergeHold: 0,
    bloomTimer: 0,
    bloomCooldown: 0,
    lilyNoteIdx: Math.abs(Math.round(p.x * 0.03 + p.y * 0.05)) % 6,
  });
}

function triggerLilyBloom(node: PropNode): void {
  if (node.prop.type !== 'lily' || node.bloomCooldown > 0) return;
  node.bloomTimer = 3.4;
  node.bloomCooldown = 1.6;
  node.squashVel -= 1.5;
  wind.spawnRustle(node.prop.x, node.prop.y - 6, 3, 1.0);
  audio.playLilyChime(node.lilyNoteIdx);
}

const boatAnchors = findBoatAnchors(world);
const boats = boatAnchors.map((anchor) => new Boat(boatSprites, anchor));
const getActiveBoat = (): Boat | null => boats.find((b) => b.occupied) ?? null;
for (const boatItem of boats) {
  propsContainer.addChild(boatItem.farPaddle);
  propsContainer.addChild(boatItem.sprite);
  propsContainer.addChild(boatItem.nearPaddle);
}

const findNearestBoardableBoat = (): Boat | null => {
  let best: Boat | null = null;
  let bestDistSq = Infinity;
  for (const b of boats) {
    if (!b.canBoard) continue;
    const dx = b.x - character.x;
    const dy = b.y - character.y;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best = b;
    }
  }
  return best;
};

const getPrimaryBoat = (): Boat => {
  const active = getActiveBoat();
  if (active) return active;
  const boardable = findNearestBoardableBoat();
  if (boardable) return boardable;
  let best = boats[0];
  let bestDistSq = Infinity;
  for (const b of boats) {
    const dx = b.x - character.x;
    const dy = b.y - character.y;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best = b;
    }
  }
  return best;
};

const character = new Character(charFrames, world.start.x, world.start.y);
propsContainer.addChild(character.shadow);
propsContainer.addChild(character.sprite);

const rustleFoliageAt = (rx: number, ry: number, intensity: number, brushOnly = false): void => {
  for (const node of propGrid.queryRadius(rx, ry, 46)) {
    const react = FOLIAGE_REACT[node.prop.type];
    if (!react) continue;
    const rad = Math.max(react.minRadius, react.radius * node.prop.scale) * (brushOnly ? 0.85 : 1.05);
    const dx = node.prop.x - rx;
    const dy = (node.prop.y - ry) * 1.25;
    if (dx * dx + dy * dy > rad * rad) continue;
    const pushX = dx >= 0 ? 0.45 : -0.45;
    pokePropNode(node, pushX, intensity, false, wind, audio, !brushOnly);
  }
};

const brushLilyAt = (wx: number, wy: number, intensity: number): void => {
  for (const node of propGrid.queryRadius(wx, wy, 52)) {
    if (node.prop.type !== 'lily') continue;
    const reach = 24 * node.prop.scale + 22;
    const dx = node.prop.x - wx;
    const dy = node.prop.y - wy;
    if (dx * dx + dy * dy > reach * reach) continue;
    const pushX = dx >= 0 ? 0.45 : -0.45;
    node.squashVel -= 1.35 * intensity;
    node.bendVel += pushX * 0.65 * intensity;
    node.submerge = Math.max(node.submerge, 0.14 * intensity);
    node.submergeHold = Math.max(node.submergeHold, 0.16);
  }
};

const canHearAt = (x: number, y: number, maxDist = 420): boolean =>
  Math.hypot(x - cam.x, y - cam.y) <= maxDist;
let lastAnimalRustleAt = 0;
let lastAnimalSplashAt = 0;

const onAnimalRustleSound = (x: number, y: number): void => {
  const now = performance.now() / 1000;
  if (canHearAt(x, y, 360) && now - lastAnimalRustleAt > 0.35) {
    lastAnimalRustleAt = now;
    audio.playFoliageRustle();
  }
};

const notifyAnimalDisturbance = (
  source: 'meadow' | 'woods' | 'marsh' | 'scrubland',
  x: number,
  y: number,
  radius: number
): void => {
  const daylight = timeCycle.sample().daylightFactor;
  if (source !== 'meadow') meadowAnimals.onDisturbance(x, y, radius, daylight);
  if (source !== 'woods') woodsAnimals.onDisturbance(x, y, radius);
  if (source !== 'marsh') marshAnimals.onDisturbance(x, y, radius);
  if (source !== 'scrubland') scrublandAnimals.onDisturbance(x, y, radius);
  wildlife.onDisturbance(x, y, radius * 0.72, daylight);
  if (Math.hypot(x - character.x, y - character.y) < 170) {
    character.glanceAt(x);
  }
};

const meadowAnimals = new MeadowAnimalSystem(world, meadowAnimalFrames, propsContainer, {
  onBirdFlutter: (x, y, daylight, pitchScale) => {
    if (daylight >= 0.25 && canHearAt(x, y, 420)) {
      audio.playBirdReply(daylight * 0.7, pitchScale);
    }
  },
  onRustleFoliage: rustleFoliageAt,
  onFoliageRustleSound: onAnimalRustleSound,
  onDustPuff: (x, y, count) => wind.spawnPuff(x, y, count ?? 3, 'dust'),
  onStepPrint: (x, y, angle, sizeScale) => stampAnimalFootprint(x, y, angle, sizeScale),
  onStartle: (x, y, radius) => notifyAnimalDisturbance('meadow', x, y, radius),
});

const woodsAnimals = new WoodsAnimalSystem(world, woodsAnimalFrames, propsContainer, {
  onRustleFoliage: rustleFoliageAt,
  onFoliageRustleSound: onAnimalRustleSound,
  onDustPuff: (x, y, count) => wind.spawnPuff(x, y, count ?? 3, 'dust'),
  onStepPrint: (x, y, angle, sizeScale) => stampAnimalFootprint(x, y, angle, sizeScale),
  onStartle: (x, y, radius) => notifyAnimalDisturbance('woods', x, y, radius),
});

const marshAnimals = new MarshAnimalSystem(world, marshAnimalFrames, propsContainer, {
  onWaterRipple: spawnWorldRipple,
  onWaterSplash: (x, y, count, intensity) => {
    wind.spawnPuff(x, y - 2, count ?? 4, 'splash');
    waterLife.disturbFishNear(x, y, performance.now() / 1000, 95);
    const now = performance.now() / 1000;
    if ((intensity ?? 0.5) >= 0.5 && canHearAt(x, y, 380) && now - lastAnimalSplashAt > 0.45) {
      lastAnimalSplashAt = now;
      audio.playWaterPlink();
    }
  },
  onSwimWake: (x, y, hx, hy, sizeScale) => waterLife.addSwimWake(x, y, hx, hy, sizeScale),
  onRustleFoliage: rustleFoliageAt,
  onFoliageRustleSound: onAnimalRustleSound,
  onBrushLily: brushLilyAt,
  onStepPrint: (x, y, angle, sizeScale) => stampAnimalFootprint(x, y, angle, sizeScale),
  onStartle: (x, y, radius) => notifyAnimalDisturbance('marsh', x, y, radius),
});

const scrublandAnimals = new ScrublandAnimalSystem(world, scrublandAnimalFrames, propsContainer, {
  onRustleFoliage: rustleFoliageAt,
  onFoliageRustleSound: onAnimalRustleSound,
  onDustPuff: (x, y, count) => wind.spawnPuff(x, y, count ?? 3, 'dust'),
  onStepPrint: (x, y, angle, sizeScale) => stampAnimalFootprint(x, y, angle, sizeScale),
  onStartle: (x, y, radius) => notifyAnimalDisturbance('scrubland', x, y, radius),
});

const cloudShadows = createCloudShadowLayer(world);
worldContainer.addChild(cloudShadows.sprite);

const dustContainer = moteSystem.createDustLayer(world);
worldContainer.addChild(dustContainer);

const windGraphics = new Graphics();
worldContainer.addChild(windGraphics);

const wildlifeGraphics = new Graphics();
worldContainer.addChild(wildlifeGraphics);

const slingshotGraphics = new Graphics();
worldContainer.addChild(slingshotGraphics);

const skipPopupContainer = new Container();
worldContainer.addChild(skipPopupContainer);

const filterBounds = new Rectangle(-2, -2, initialView.w + 4, initialView.h + 4);
const postFilter = new PostProcessFilter(grainTexture, initialView.w, initialView.h);
worldRoot.filters = [postFilter];
worldRoot.filterArea = filterBounds;

// Rendered above the night color-grading pass so fireflies and night glow stay luminous.
const nightGlowContainer = new Container();
app.stage.addChild(nightGlowContainer);

const nightWaterGraphics = new Graphics();
nightGlowContainer.addChild(nightWaterGraphics);

const moteGlowContainer = new Container();
nightGlowContainer.addChild(moteGlowContainer);
moteSystem.setGlowContainer(moteGlowContainer);

const fireflySpriteContainer = new Container();
nightGlowContainer.addChild(fireflySpriteContainer);
moteSystem.setFireflyAssets(fireflySpriteContainer, fireflyFrames);

const mushroomGlows = createMushroomGlowLayer(world);
nightGlowContainer.addChild(mushroomGlows.container);

fireflyMinigame = new FireflyMinigame(
  world,
  lanternSprite,
  fireflyFrames,
  propsContainer,
  nightGlowContainer,
  {
    onStart: () => audio.playMinigameCueSfx('start'),
    onCatch: (tier) => audio.playFireflyCatchSfx(tier),
    onEnd: () => audio.playMinigameCueSfx('end'),
    onReleaseStart: () => audio.playFireflyReleaseChargeSfx(),
    onRelease: (count, hasRare, newBest) => audio.playFireflyReleaseSfx(count, hasRare, newBest),
  }
);

let lastViewW = initialView.w;
let lastViewH = initialView.h;

function syncViewport(w: number, h: number): void {
  cam.setViewport(w, h);
  postFilter.setViewport(w, h);
  filterBounds.x = -2;
  filterBounds.y = -2;
  filterBounds.width = w + 4;
  filterBounds.height = h + 4;
  worldRoot.filterArea = filterBounds;
  syncOrientationGuard(w, h);
}

function onResize(): void {
  const { w, h } = getVisibleViewportSize();
  if (w !== lastViewW || h !== lastViewH) {
    lastViewW = w;
    lastViewH = h;
    app.renderer.resize(w, h);
  }
  syncViewport(w, h);
}

syncOrientationGuard(initialView.w, initialView.h);

let settleResizeTimer: number | null = null;
function scheduleSettledResize(): void {
  onResize();
  requestAnimationFrame(onResize);
  if (settleResizeTimer !== null) {
    window.clearTimeout(settleResizeTimer);
  }
  settleResizeTimer = window.setTimeout(() => {
    settleResizeTimer = null;
    onResize();
  }, 160);
}

const handleFullscreenChange = (): void => {
  scheduleSettledResize();
  if (awaitingFullscreenGate && isFullscreenActive() && !portraitBlocked) {
    dismissFullscreenGate();
  }
};

app.renderer.on('resize', () => syncViewport(lastViewW, lastViewH));
window.addEventListener('resize', onResize);
window.visualViewport?.addEventListener('resize', onResize);
window.addEventListener('orientationchange', scheduleSettledResize);
document.addEventListener('fullscreenchange', handleFullscreenChange);
document.addEventListener('webkitfullscreenchange', handleFullscreenChange);

if (isMobile) {
  const reenterPlayingFullscreen = (): void => {
    if (mode !== 'playing' || isFullscreenActive() || portraitBlocked) return;
    void tryEnterMobileFullscreen();
  };
  window.addEventListener('touchend', reenterPlayingFullscreen, { capture: true, passive: true });
  window.addEventListener('click', reenterPlayingFullscreen, { capture: true, passive: true });
}

/* ----------------------------------------------------------------- render */

const riverSegCount = world.river.left.length;
const visibleRiverSeg = new Uint8Array(riverSegCount);

function updateVisibleRiverSegments(b: { left: number; right: number; top: number; bottom: number }): boolean {
  visibleRiverSeg.fill(0);
  const center = world.river.center;
  const pad = 160;
  let hasVisible = false;
  for (let i = 0; i < riverSegCount; i++) {
    const pt = center[i];
    if (pt.x >= b.left - pad && pt.x <= b.right + pad && pt.y >= b.top - pad && pt.y <= b.bottom + pad) {
      const prev = i > 0 ? i - 1 : i;
      const next = i + 1 < riverSegCount ? i + 1 : i;
      visibleRiverSeg[prev] = 1;
      visibleRiverSeg[i] = 1;
      visibleRiverSeg[next] = 1;
      hasVisible = true;
    }
  }
  return hasVisible;
}

function drawWaterLayer(t: number, lighting: TimeLighting): void {
  const g = waterGraphics;
  g.clear();

  const b = cam.bounds();
  const river = world.river;
  const hasVisibleRiver = updateVisibleRiverSegments(b);

  // Subsurface fish silhouettes beneath sparkles, shoreline lapping, and prop wakes
  waterLife.drawFish(g, t, b);
  waterLife.drawShoreline(g, t, b);
  waterLife.drawWakes(g, t, b);
  waterLife.drawSurfaceExtras(g, t, b, lighting);
  for (const boatItem of boats) {
    if (
      boatItem.x < b.left - 220 ||
      boatItem.x > b.right + 220 ||
      boatItem.y < b.top - 220 ||
      boatItem.y > b.bottom + 220
    ) {
      continue;
    }
    boatItem.drawWake(g, t);
  }

  if (hasVisibleRiver) {
    // Animated water shimmer (spatially culled by visible river segments before trig/lerp)
    for (const s of sparkles) {
      const fi = s.i0;
      if (!visibleRiverSeg[fi | 0]) continue;

      const u = s.u + Math.sin(t * s.bobSpeed + s.phase) * s.bob;
      const p = riverPoint(river, fi, u);
      if (p.x < b.left - 36 || p.x > b.right + 36 || p.y < b.top - 36 || p.y > b.bottom + 36) continue;
      if (Math.min(u, 1 - u) * p.w < 8) continue;

      const pulse = 0.5 + 0.5 * Math.sin(t * s.speed + s.phase);
      if (pulse < 0.28) continue;
      const a = (pulse - 0.28) * 0.55 * lighting.waterGlintAlpha;
      const x = p.x;
      const y = p.y;
      const color = pulse > 0.72 ? lighting.waterGlintColor : PAL_INT.water.light;
      const width = s.kind === 'glint' ? 1.1 : 1.5;

      if (s.kind === 'arc') {
        const w = s.len * (0.75 + pulse * 0.35);
        const lift = 1.6 + pulse * 1.8;
        g.moveTo(x - w / 2, y + s.tilt * w * 0.2);
        g.quadraticCurveTo(x, y - lift, x + w / 2, y - s.tilt * w * 0.2);
        g.stroke({ color, width, alpha: a, cap: 'round', join: 'round' });
      } else if (s.kind === 'double') {
        const w = s.len * (0.75 + pulse * 0.35);
        const lift = 1.4 + pulse * 1.4;
        for (let k = 0; k < 2; k++) {
          const yy = y + k * 4;
          const ww = w * (1 - k * 0.2);
          g.moveTo(x - ww / 2, yy);
          g.quadraticCurveTo(x, yy - lift, x + ww / 2, yy);
          g.stroke({ color, width, alpha: a * (1 - k * 0.32), cap: 'round', join: 'round' });
        }
      } else if (s.kind === 'curl') {
        const r = s.r * (0.75 + pulse * 0.35);
        const start = s.phase + t * 0.08 * s.dir;
        for (let i = 0; i <= 10; i++) {
          const tt = i / 10;
          const ang = start + s.dir * s.turn * tt;
          const rr = r * (0.55 + tt * 0.55);
          const px = x + Math.cos(ang) * rr;
          const py = y + Math.sin(ang) * rr * 0.68;
          if (i === 0) g.moveTo(px, py);
          else g.lineTo(px, py);
        }
        g.stroke({ color, width, alpha: a, cap: 'round', join: 'round' });
      } else {
        const w = s.len * (0.35 + pulse * 0.35);
        g.moveTo(x - w / 2, y);
        g.lineTo(x + w / 2, y + s.tilt * 2);
        g.stroke({ color, width, alpha: a * 0.9, cap: 'round', join: 'round' });
      }
    }
  }

  // Expanding surface ripples
  for (const r of ripples) {
    const k = r.age / r.life;
    const p = riverPoint(river, r.i, r.u);
    if (p.x < b.left - 40 || p.x > b.right + 40 || p.y < b.top - 40 || p.y > b.bottom + 40) continue;
    const rad = r.size * (0.25 + k * 1.15);
    const a = (1 - k) * 0.22;
    g.ellipse(p.x, p.y, rad, rad * 0.62);
    g.stroke({ color: PAL_INT.water.light, width: 1.2, alpha: a, cap: 'round' });
    if (k < 0.6) {
      g.ellipse(p.x, p.y, rad * 0.55, rad * 0.34);
      g.stroke({ color: PAL_INT.water.glint, width: 0.9, alpha: a * 0.6, cap: 'round' });
    }
  }

  if (hasVisibleRiver) {
    // Floating leaves and petals riding the current (deflecting softly around moving boat bows)
    for (const f of flotsam) {
      const fi = f.i0;
      if (!visibleRiverSeg[fi | 0]) continue;

      const u = f.u + Math.sin(t * f.bobSpeed + f.phase) * f.bob;
      const p = riverPoint(river, fi, u);
      if (p.x < b.left - 24 || p.x > b.right + 24 || p.y < b.top - 24 || p.y > b.bottom + 24) continue;
      if (Math.min(u, 1 - u) * p.w < 7) continue;

      let pxDraw = p.x;
      let pyDraw = p.y;
      for (const boatItem of boats) {
        if (Math.hypot(boatItem.vx, boatItem.vy) < 16) continue;
        const dx = pxDraw - boatItem.x;
        const dy = pyDraw - boatItem.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 1 && dist < 56) {
          const push = (1 - dist / 56) * 16;
          pxDraw += (dx / dist) * push;
          pyDraw += (dy / dist) * push;
        }
      }

      const sz = f.size;
      const rot = f.spin + t * f.spinSpeed * f.dir;
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      const alpha = 0.55 + 0.2 * Math.sin(t * 0.6 + f.phase);

      if (f.kind === 'petal') {
        // Approximate rotated ellipse with a 10-point polygon
        const pts: number[] = [];
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * TAU;
          const lx = Math.cos(a) * sz;
          const ly = Math.sin(a) * sz * 0.55;
          pts.push(pxDraw + lx * cos - ly * sin, pyDraw + lx * sin + ly * cos);
        }
        g.poly(pts, true);
        g.fill({ color: f.color, alpha });

        const dx = sz * 0.7 * cos;
        const dy = sz * 0.7 * sin;
        g.moveTo(pxDraw - dx, pyDraw - dy);
        g.lineTo(pxDraw + dx, pyDraw + dy);
        g.stroke({ color: 0x5c5344, width: 0.6, alpha: alpha * 0.5 * 0.5, cap: 'round' });
      } else {
        const dx = sz * cos;
        const dy = sz * sin;
        const px = sin * sz * 0.72;
        const py = cos * sz * 0.72;
        g.moveTo(pxDraw - dx, pyDraw - dy);
        g.quadraticCurveTo(pxDraw + px, pyDraw - py, pxDraw + dx, pyDraw + dy);
        g.quadraticCurveTo(pxDraw - px, pyDraw + py, pxDraw - dx, pyDraw - dy);
        g.fill({ color: f.color, alpha });

        const vx = dx * 0.85;
        const vy = dy * 0.85;
        g.moveTo(pxDraw - vx, pyDraw - vy);
        g.lineTo(pxDraw + vx, pyDraw + vy);
        g.stroke({ color: 0x46542c, width: 0.7, alpha: alpha * 0.55 * 0.6, cap: 'round' });
      }
    }
  }
}

function updateRiverParticles(dt: number): void {
  const n = world.river.left.length;
  for (const s of sparkles) {
    const rate = riverFlowRateAt(s.i0, s.u);
    s.i0 = (s.i0 + s.flow * rate * dt) % n;
    if (s.i0 < 0) s.i0 += n;
  }
  for (const f of flotsam) {
    const rate = riverFlowRateAt(f.i0, f.u);
    f.i0 = (f.i0 + f.flow * rate * dt) % n;
    if (f.i0 < 0) f.i0 += n;
  }
}

function updateRipples(dt: number): void {
  const n = world.river.left.length;
  rippleTimer -= dt;
  if (rippleTimer <= 0 && ripples.length < 12) {
    rippleTimer = rippleRng.range(0.7, 2.0);
    const i = rippleRng.range(2, n - 3);
    const u = rippleRng.range(0.22, 0.78);
    ripples.push({
      i,
      u,
      age: 0,
      life: rippleRng.range(2.2, 3.6),
      size: rippleRng.range(8, 20),
      drift: rippleRng.range(0.4, 1.4) * riverFlowRateAt(i, u),
    });
  }
  for (let k = ripples.length - 1; k >= 0; k--) {
    const r = ripples[k];
    r.age += dt;
    r.i += r.drift * dt;
    if (r.age >= r.life) ripples.splice(k, 1);
  }
}

interface FoliageReactSpec {
  radius: number;
  minRadius: number;
  bendStrength: number;
  squashImpulse: number;
  rustleLeaves: number;
  petalChance: number;
}

const FOLIAGE_REACT: Partial<Record<Prop['type'], FoliageReactSpec>> = {
  bush: { radius: 46, minRadius: 32, bendStrength: 0.25, squashImpulse: -0.09, rustleLeaves: 6, petalChance: 0.2 },
  plant: { radius: 36, minRadius: 24, bendStrength: 0.36, squashImpulse: -0.12, rustleLeaves: 4, petalChance: 0.25 },
  flower: { radius: 26, minRadius: 20, bendStrength: 0.42, squashImpulse: -0.14, rustleLeaves: 2, petalChance: 0.85 },
  reed: { radius: 30, minRadius: 22, bendStrength: 0.4, squashImpulse: -0.08, rustleLeaves: 2, petalChance: 0.1 },
  mushroom: { radius: 24, minRadius: 18, bendStrength: 0.2, squashImpulse: -0.15, rustleLeaves: 0, petalChance: 0 },
};

function pokePropNode(
  node: PropNode,
  pushX: number,
  intensity: number,
  playSound: boolean,
  wind: WindSystem,
  audio: AudioManager,
  spawnParticles = true
): void {
  const p = node.prop;
  const react = FOLIAGE_REACT[p.type];
  if (p.type === 'lily') {
    node.squashVel -= 2.4 * intensity;
    node.bendVel += pushX * 0.85 * intensity;
    node.submerge = Math.max(node.submerge, 0.35 * intensity);
    node.submergeHold = Math.max(node.submergeHold, 0.2);
    return;
  }
  if (p.type === 'tree') {
    node.bendVel += pushX * 0.85 * intensity;
    node.rustle = Math.max(node.rustle, 0.45 * intensity);
    if (spawnParticles) wind.spawnRustle(p.x, p.y - 72 * p.scale, 3, 0.12);
    if (playSound) audio.playFoliageRustle();
    return;
  }
  if (!react) return;

  node.bendVel += pushX * react.bendStrength * 6.5 * intensity;
  node.squashVel += react.squashImpulse * 10 * intensity;
  node.rustle = Math.max(node.rustle, 0.75 * intensity);
  if (!spawnParticles) return;
  if (p.type === 'mushroom') {
    wind.spawnPuff(p.x, p.y - 14 * p.scale, 5, 'spore');
  } else if (react.rustleLeaves > 0) {
    wind.spawnRustle(
      p.x,
      p.y - 22 * p.scale,
      Math.max(2, Math.round(react.rustleLeaves * intensity)),
      react.petalChance
    );
    if (playSound) audio.playFoliageRustle();
  }
}

function lerpTint(fromHex: number, toHex: number, t: number): number {
  const r0 = (fromHex >> 16) & 0xff;
  const g0 = (fromHex >> 8) & 0xff;
  const b0 = fromHex & 0xff;
  const r1 = (toHex >> 16) & 0xff;
  const g1 = (toHex >> 8) & 0xff;
  const b1 = toHex & 0xff;
  const r = Math.round(r0 + (r1 - r0) * t);
  const g = Math.round(g0 + (g1 - g0) * t);
  const b = Math.round(b0 + (b1 - b0) * t);
  return (r << 16) | (g << 8) | b;
}

function updateProps(dt: number, t: number): void {
  for (const prev of visiblePropNodes) {
    prev.sprite.visible = false;
    if (prev.bloomSprite) prev.bloomSprite.visible = false;
  }
  const b = cam.bounds();
  const nextVisible = propGrid.queryBounds(b, 240, usePropScratchA ? propScratchA : propScratchB);
  usePropScratchA = !usePropScratchA;
  const charSpeed = Math.hypot(character.vx, character.vy);
  const moveDirX = charSpeed > 10 ? character.vx / charSpeed : 0;

  for (const node of nextVisible) {
    const p = node.prop;
    node.sprite.visible = true;

    const react = FOLIAGE_REACT[p.type];
    let inside = false;
    let targetBend = 0;

    if (p.type === 'lily') {
      let overBoat = false;
      const brx = 42 + 12 * p.scale;
      const bry = 18 + 8 * p.scale;
      for (const boatItem of boats) {
        const bdx = p.x - boatItem.x;
        const bdy = p.y - (boatItem.y - 6);
        if ((bdx * bdx) / (brx * brx) + (bdy * bdy) / (bry * bry) <= 1) {
          overBoat = true;
          break;
        }
      }

      const cdx = p.x - character.x;
      const cdy = (p.y - character.y) * 1.4;
      const cr = 18 + 10 * p.scale;
      const overChar = getActiveBoat() === null && cdx * cdx + cdy * cdy <= cr * cr;

      const pressed = overBoat || overChar;
      if (pressed) {
        if (!node.wasInside) {
          node.squashVel -= 2.2;
          const rc = nearestRiverCoords(world.river, p.x, p.y);
          spawnRippleAt(rc.i, rc.u, 11 * p.scale, 0.55);
          triggerLilyBloom(node);
        }
        node.submergeHold = 1.15;
        node.submerge = Math.min(1, node.submerge + dt * 6.5);
      } else if (node.submergeHold > 0) {
        node.submergeHold = Math.max(0, node.submergeHold - dt);
      } else if (node.submerge > 0) {
        node.submerge = Math.max(0, node.submerge - dt * 0.42);
      }
      node.wasInside = pressed;
      node.bloomCooldown = Math.max(0, node.bloomCooldown - dt);
      if (node.bloomTimer > 0) {
        node.bloomTimer = Math.max(0, node.bloomTimer - dt);
      }
    } else if (react) {
      node.shedCooldown = Math.max(0, node.shedCooldown - dt);
      const rad = Math.max(react.minRadius, react.radius * p.scale);
      const dx = p.x - character.x;
      const dy = (p.y - character.y) * 1.25;
      const distSq = dx * dx + dy * dy;
      inside = distSq < rad * rad;

      if (inside) {
        const dist = Math.sqrt(distSq);
        const overlap = 1 - dist / rad;
        const awayX = dist > 1 ? dx / dist : 0;
        let pushX = awayX * 0.75 + moveDirX * 0.65;
        if (Math.abs(pushX) < 0.15) {
          pushX = Math.sin(p.phase) >= 0 ? 0.55 : -0.55;
        }
        targetBend = pushX * react.bendStrength * (0.45 + 0.55 * overlap);

        if (!node.wasInside) {
          node.bendVel += pushX * react.bendStrength * 6.5;
          node.squashVel += react.squashImpulse * (10 + 6 * overlap);
          node.rustle = Math.max(node.rustle, 0.7 + 0.3 * Math.min(1, charSpeed / 148));
          if (react.rustleLeaves > 0) {
            wind.spawnRustle(p.x, p.y - 22 * p.scale, react.rustleLeaves, react.petalChance);
            audio.playFoliageRustle();
            node.shedCooldown = 0.16;
          }
        } else if (charSpeed > 15) {
          node.rustle = Math.max(node.rustle, 0.45 * overlap * Math.min(1, charSpeed / 148));
          if (react.rustleLeaves > 0 && node.shedCooldown <= 0) {
            wind.spawnRustle(
              p.x,
              p.y - 22 * p.scale,
              Math.max(1, Math.ceil(react.rustleLeaves * 0.4)),
              react.petalChance
            );
            audio.playFoliageRustle();
            node.shedCooldown = 0.18;
          }
        }
      }
      node.wasInside = inside;
    }

    const active =
      inside ||
      Math.abs(node.bend) > 0.0005 ||
      Math.abs(node.bendVel) > 0.0005 ||
      Math.abs(node.squash) > 0.0005 ||
      Math.abs(node.squashVel) > 0.0005 ||
      node.rustle > 0.001;

    if (active) {
      node.bendVel += (-110 * (node.bend - targetBend) - 11 * node.bendVel) * dt;
      node.bend += node.bendVel * dt;
      node.squashVel += (-140 * node.squash - 12 * node.squashVel) * dt;
      node.squash += node.squashVel * dt;
      node.rustle = Math.max(0, node.rustle - dt * 1.8);
    } else {
      node.bend = 0;
      node.bendVel = 0;
      node.squash = 0;
      node.squashVel = 0;
      node.rustle = 0;
    }

    const sway = SWAY[p.type] || 0;
    const rustleWave = node.rustle > 0.001 ? Math.sin(t * 24 + p.phase) * node.rustle * 0.075 : 0;
    const reactBend = node.bend + rustleWave;

    if (sway > 0 || reactBend !== 0) {
      const g = sampleGust(p.x, p.y, t);
      const localFlutter = Math.sin(t * p.swaySpeed + p.phase) * (0.24 + g.intensity * 0.28);
      if (p.type === 'lily') {
        node.sprite.skew.x = 0;
        node.sprite.rotation = (g.sway * 0.35 + localFlutter) * sway + reactBend * 0.25;
      } else {
        // Negative skew.x tilts the top (y < 0) to +x (windward) while keeping anchor (0.5, 1) planted.
        const bend = g.sway * 2.2 + localFlutter;
        node.sprite.skew.x = -bend * sway - reactBend;
        node.sprite.rotation = bend * sway * 0.15 + reactBend * 0.25;
      }
    } else {
      node.sprite.skew.x = 0;
      node.sprite.rotation = 0;
    }

    const sub = p.type === 'lily' ? node.submerge * node.submerge * (3 - 2 * node.submerge) : 0;

    if (p.type === 'lily') {
      const targetParent = sub > 0.12 ? submergedLilyContainer : lilyContainer;
      if (node.sprite.parent !== targetParent) {
        targetParent.addChild(node.sprite);
      }
      node.sprite.alpha = 1 - sub * 0.68;
      node.sprite.tint = sub > 0.005 ? lerpTint(0xffffff, 0x7ca89c, sub) : 0xffffff;
    }

    if (node.squash !== 0 || sub > 0.001) {
      const subScaleX = 1 - sub * 0.14;
      const subScaleY = 1 - sub * 0.22;
      node.sprite.scale.set(
        node.baseScaleX * (1 - node.squash * 0.45) * subScaleX,
        node.baseScaleY * (1 + node.squash) * subScaleY
      );
    } else if (node.sprite.scale.x !== node.baseScaleX || node.sprite.scale.y !== node.baseScaleY) {
      node.sprite.scale.set(node.baseScaleX, node.baseScaleY);
    }

    node.sprite.y =
      p.type === 'lily'
        ? p.y + Math.sin(t * 0.9 + p.phase) * 0.8 * (1 - sub * 0.75) + sub * 6.5
        : p.y;

    if (node.bloomSprite && p.type === 'lily') {
      if (node.bloomTimer > 0) {
        const targetParent = sub > 0.12 ? submergedLilyContainer : lilyContainer;
        if (node.bloomSprite.parent !== targetParent) {
          targetParent.addChild(node.bloomSprite);
        }
        const elapsed = 3.4 - node.bloomTimer;
        const open = Math.min(1, elapsed / 0.25);
        const fade = Math.min(1, node.bloomTimer / 0.65);
        const bScale = (0.45 + 0.55 * open) * p.scale * 0.52 * (1 - sub * 0.2);
        node.bloomSprite.visible = true;
        node.bloomSprite.position.set(node.sprite.x, node.sprite.y - 2 * p.scale);
        node.bloomSprite.scale.set(bScale, bScale);
        node.bloomSprite.alpha = fade * (1 - sub * 0.5);
        node.bloomSprite.rotation = node.sprite.rotation;
      } else {
        node.bloomSprite.visible = false;
      }
    }
  }
  visiblePropNodes = nextVisible;
}

function drawWind(t: number): void {
  const g = windGraphics;
  g.clear();
  wind.draw(g, t, cam.bounds());
}

function drawWildlife(daylightFactor: number): void {
  const b = cam.bounds();
  wildlifeShadowGraphics.clear();
  wildlife.drawShadows(wildlifeShadowGraphics, b, daylightFactor);
  wildlifeGraphics.clear();
  wildlife.draw(wildlifeGraphics, b, daylightFactor);
}

function drawMotes(t: number, lighting: TimeLighting, focus?: MoteFocus): void {
  moteSystem.draw(null, t, cam.bounds(), lighting, focus);
  playerGlow.update(character.x, character.y, lighting.nightFactor, t);
}

/* ------------------------------------------------------------------- loop */

  interface SkipPopup {
    text: Text;
    age: number;
    life: number;
    vy: number;
  }
  const skipPopups: SkipPopup[] = [];

  const spawnSkipPopup = (x: number, y: number, label: string): void => {
    const text = new Text({
      text: label,
      style: {
        fontFamily: "'Iosevka Charon Mono', ui-monospace, monospace",
        fontSize: 13,
        fontWeight: '700',
        fill: 0xf6f1e2,
        stroke: { color: 0x3c342a, width: 3.2 },
      },
      anchor: 0.5,
    });
    text.position.set(x, y - 14);
    skipPopupContainer.addChild(text);
    skipPopups.push({ text, age: 0, life: 1.05, vy: -22 });
  };

  const updateSkipPopups = (dt: number): void => {
    for (let i = skipPopups.length - 1; i >= 0; i--) {
      const sp = skipPopups[i];
      sp.age += dt;
      if (sp.age >= sp.life) {
        sp.text.destroy();
        skipPopups.splice(i, 1);
        continue;
      }
      const k = sp.age / sp.life;
      sp.text.y += sp.vy * dt;
      sp.text.alpha = k < 0.2 ? k / 0.2 : 1 - (k - 0.2) / 0.8;
    }
  };

  const waterCallbacks: WaterLifeCallbacks = {
    onSurfaceRipple: (rx, ry, size = 6.5, drift = 0.45) => spawnWorldRipple(rx, ry, size, drift),
    onSplash: (sx, sy, count, kind, skipStep = 0) => {
      wind.spawnPuff(sx, sy - 2, count, 'splash');
      if (canHearAt(sx, sy, 460)) {
        audio.playWaterPlink(kind === 'skip' ? skipStep : 0);
      }
      if (kind === 'skip') {
        for (const node of propGrid.queryRadius(sx, sy, 36)) {
          if (node.prop.type === 'lily') {
            triggerLilyBloom(node);
          }
        }
      }
    },
    onSkipLand: (lx, ly, skips, sankInWater) => {
      if (!sankInWater) {
        wind.spawnPuff(lx, ly - 1, 3, 'dust');
      }
      if (skips >= 3) {
        spawnSkipPopup(lx, ly, `${skips} skips!`);
      }
    },
    onDisturbWildlife: (wx, wy, rad) => {
      const daylight = timeCycle.sample().daylightFactor;
      marshAnimals.onDisturbance(wx, wy, rad);
      wildlife.onDisturbance(wx, wy, rad * 0.85, daylight);
    },
  };

  const clientToCanvas = (clientX: number, clientY: number): { sx: number; sy: number } => {
    const rect = canvas.getBoundingClientRect();
    return { sx: clientX - rect.left, sy: clientY - rect.top };
  };

  input.setPointerSlingshotHandler({
    onStart: (clientX, clientY) => {
      if (
        mode !== 'playing' ||
        !stoneSkippingActive ||
        getActiveBoat() !== null ||
        Boolean(fireflyMinigame?.getReleaseDirective())
      ) {
        return false;
      }
      const { sx, sy } = clientToCanvas(clientX, clientY);
      const { x: wx, y: wy } = cam.screenToWorld(sx, sy);
      if (!isNearRiverBank(character.x, character.y, RIVER_SKIP_EXIT_RADIUS)) return false;
      if (!world.mask.at(wx, wy) && !isNearRiverBank(wx, wy, 28)) return false;
      if (Math.hypot(wx - character.x, wy - (character.y - 24)) <= 32) return false;
      slingshotState.active = true;
      slingshotState.pullStartX = wx;
      slingshotState.pullStartY = wy;
      slingshotState.pullCurX = wx;
      slingshotState.pullCurY = wy;
      return true;
    },
    onMove: (clientX, clientY) => {
      if (!slingshotState.active) return;
      const { sx, sy } = clientToCanvas(clientX, clientY);
      const { x: wx, y: wy } = cam.screenToWorld(sx, sy);
      slingshotState.pullCurX = wx;
      slingshotState.pullCurY = wy;
    },
    onEnd: (clientX, clientY) => {
      if (!slingshotState.active) return;
      const { sx, sy } = clientToCanvas(clientX, clientY);
      const { x: wx, y: wy } = cam.screenToWorld(sx, sy);
      const dx = slingshotState.pullStartX - wx;
      const dy = slingshotState.pullStartY - wy;
      const pullDist = Math.hypot(dx, dy);
      slingshotState.active = false;
      if (pullDist >= 8) {
        const power = clamp(pullDist / 135, 0.2, 1.0);
        waterLife.launchSkippedPebble(character.x, character.y, dx, dy, power, waterCallbacks);
        character.glanceAt(character.x + dx);
      }
    },
    onCancel: () => {
      slingshotState.active = false;
    },
  });

  const pathGrid = new SpatialGrid<{ x: number; y: number; r: number }>(256);
  if (world.paths) {
    for (const p of world.paths) {
      const pts = p.points;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[Math.min(i + 1, pts.length - 1)];
        const segLen = Math.hypot(b.x - a.x, b.y - a.y);
        const steps = Math.max(1, Math.ceil(segLen / 14));
        for (let s = 0; s < steps; s++) {
          const frac = s / steps;
          const px = a.x + (b.x - a.x) * frac;
          const py = a.y + (b.y - a.y) * frac;
          pathGrid.insert(px, py, { x: px, y: py, r: p.width * 0.52 });
        }
      }
    }
  }

  const isOnDirtPath = (x: number, y: number): boolean => {
    for (const pt of pathGrid.queryRadius(x, y, 40)) {
      if (Math.hypot(x - pt.x, y - pt.y) <= pt.r) return true;
    }
    return false;
  };

  interface Footprint {
    x: number;
    y: number;
    angle: number;
    age: number;
    life: number;
    scale?: number;
  }
  const footprints: Footprint[] = [];
  let footprintSide = 1;
  let footprintsHadContent = false;

  const stampAnimalFootprint = (x: number, y: number, angle: number, sizeScale: number): void => {
    if (!isOnDirtPath(x, y)) return;
    if (footprints.length >= 84) footprints.shift();
    footprints.push({
      x,
      y: y - 1,
      angle,
      age: 0,
      life: 3.4,
      scale: clamp(0.45 * sizeScale, 0.34, 0.65),
    });
  };

  const updateFootprints = (dt: number): void => {
    if (footprints.length === 0) {
      if (footprintsHadContent) {
        footprintGraphics.clear();
        footprintsHadContent = false;
      }
      return;
    }
    footprintsHadContent = true;
    const g = footprintGraphics;
    g.clear();
    const b = cam.bounds();
    for (let i = footprints.length - 1; i >= 0; i--) {
      const fp = footprints[i];
      fp.age += dt;
      if (fp.age >= fp.life) {
        footprints.splice(i, 1);
        continue;
      }
      if (fp.x < b.left - 16 || fp.x > b.right + 16 || fp.y < b.top - 16 || fp.y > b.bottom + 16) {
        continue;
      }
      const s = fp.scale ?? 1;
      const alpha = (1 - fp.age / fp.life) * (s < 1 ? 0.17 : 0.22);
      const cos = Math.cos(fp.angle);
      const sin = Math.sin(fp.angle);
      // Soft tiny rotated paw print matching the muted dirt palette
      g.ellipse(fp.x, fp.y, 2.4 * s, 1.5 * s);
      g.fill({ color: PAL_INT.dirt.dark, alpha });
      g.circle(fp.x + (cos * 1.4 - sin * 0.9) * s, fp.y + (sin * 1.4 + cos * 0.9) * s, 0.85 * s);
      g.fill({ color: PAL_INT.inkSoft, alpha: alpha * 0.55 });
    }
  };

  const characterAudio = {
    onStep: (x: number, y: number): void => {
      const onPath = isOnDirtPath(x, y);
      audio.playFootstep(onPath && !isNearRiverBank(x, y, 16) ? 'wood' : 'grass');
      if (onPath) {
        const speed = Math.hypot(character.vx, character.vy);
        const angle = speed > 5 ? Math.atan2(character.vy, character.vx) : 0;
        const sideOffset = footprintSide * 3.2;
        footprintSide *= -1;
        if (footprints.length >= 48) footprints.shift();
        footprints.push({
          x: x - Math.sin(angle) * sideOffset,
          y: y - 2 + Math.cos(angle) * sideOffset * 0.65,
          angle,
          age: 0,
          life: 4.5,
        });
      }
    },
    onWave: (): void => {
      audio.playWaveEmote();
      const tNow = performance.now() / 1000;
      const daylight = timeCycle.sample().daylightFactor;
      if (wildlife.onPlayerWave(character.x, character.y, daylight, cam.bounds())) {
        audio.playBirdReply(daylight);
      }
      meadowAnimals.onPlayerWave(character.x, character.y, daylight);
      woodsAnimals.onPlayerWave(character.x, character.y, daylight);
      marshAnimals.onPlayerWave(character.x, character.y, daylight);
      scrublandAnimals.onPlayerWave(character.x, character.y, daylight);

      for (const node of propGrid.queryRadius(character.x, character.y, 130)) {
        const p = node.prop;
        if (!FOLIAGE_REACT[p.type]) continue;
        const pushX = p.x >= character.x ? 0.5 : -0.5;
        pokePropNode(node, pushX, 0.5, false, wind, audio);
      }

      if (isNearRiverBank(character.x, character.y, 120)) {
        const rc = nearestRiverCoords(world.river, character.x, character.y);
        spawnRippleAt(rc.i, rc.u, 15, 0.8);
        waterLife.disturbFishNear(rc.x, rc.y, tNow, 150);
      }
    },
    onSit: (sitting: boolean): void => audio.playSitEmote(sitting),
    onHopStart: (x: number, y: number): void => {
      audio.playHopSfx('jump');
      if (mode === 'playing' && getActiveBoat() === null) {
        fireflyMinigame?.tryCatchAt(x, y);
      }
    },
    onHopLand: (x: number, y: number): void => {
      const tNow = performance.now() / 1000;
      const nearBank = isNearRiverBank(x, y, 22);

      if (nearBank) {
        audio.playHopSfx('splash');
        const rc = nearestRiverCoords(world.river, x, y);
        spawnRippleAt(rc.i, rc.u, 13, 0.7);
        waterLife.disturbFishNear(rc.x, rc.y, tNow, 120);
        wind.spawnPuff(x, y - 4, 7, 'splash');
      } else {
        audio.playHopSfx('grass');
      }

      let hasMushroom = false;
      let rustled = false;
      for (const node of propGrid.queryRadius(x, y, 42)) {
        const p = node.prop;
        if (p.type === 'lily') {
          triggerLilyBloom(node);
        } else if (p.type === 'mushroom') {
          hasMushroom = true;
          pokePropNode(node, p.x >= x ? 0.6 : -0.6, 0.85, false, wind, audio);
        } else if (FOLIAGE_REACT[p.type]) {
          pokePropNode(node, p.x >= x ? 0.75 : -0.75, 0.8, false, wind, audio);
          rustled = true;
        }
      }
      if (rustled) {
        audio.playFoliageRustle();
      }
      if (!nearBank && !hasMushroom) {
        wind.spawnPuff(x, y - 2, 4, 'dust');
      }

      const daylight = timeCycle.sample().daylightFactor;
      const landRad = nearBank ? 135 : 105;
      meadowAnimals.onDisturbance(x, y, landRad, daylight);
      woodsAnimals.onDisturbance(x, y, landRad);
      marshAnimals.onDisturbance(x, y, nearBank ? 145 : landRad);
      scrublandAnimals.onDisturbance(x, y, landRad);
      wildlife.onDisturbance(x, y, 85, daylight);
      moteSystem.onDisturbance(x, y, 95);
    },
  };

  function handleWorldTap(tap: { x: number; y: number }, t: number, lighting: TimeLighting): void {
    const { x: wx, y: wy } = cam.screenToWorld(tap.x, tap.y);

    if (Math.hypot(wx - character.x, wy - (character.y - 24)) < 28) {
      character.triggerWave(characterAudio);
      return;
    }

    if (wildlife.onTapWorld(wx, wy, lighting.daylightFactor)) {
      return;
    }
    if (meadowAnimals.onTapWorld(wx, wy, lighting.daylightFactor)) {
      return;
    }
    if (woodsAnimals.onTapWorld(wx, wy, lighting.daylightFactor)) {
      return;
    }
    if (marshAnimals.onTapWorld(wx, wy, lighting.daylightFactor)) {
      return;
    }
    if (scrublandAnimals.onTapWorld(wx, wy, lighting.daylightFactor)) {
      return;
    }

    if (world.mask.at(wx, wy)) {
      const rc = nearestRiverCoords(world.river, wx, wy);
      spawnRippleAt(rc.i, rc.u, 15, 0.75);
      spawnRippleAt(rc.i, rc.u, 9, 0.9);
      audio.playWaterPlink();
      waterLife.disturbFishNear(wx, wy, t, 140);
      marshAnimals.onDisturbance(wx, wy, 120);
      wildlife.onDisturbance(wx, wy, 90, lighting.daylightFactor);

      for (const node of propGrid.queryRadius(wx, wy, 48)) {
        const p = node.prop;
        if (p.type === 'lily' || p.type === 'reed') {
          const pushX = p.x >= wx ? 0.8 : -0.8;
          pokePropNode(node, pushX, 0.85, p.type === 'reed', wind, audio);
          if (p.type === 'lily') triggerLilyBloom(node);
        }
      }
      return;
    }

    let bestNode: PropNode | null = null;
    let bestDist = Infinity;
    for (const node of propGrid.queryRadius(wx, wy, 72)) {
      const p = node.prop;
      if (!FOLIAGE_REACT[p.type] && p.type !== 'tree') continue;
      const hitCy = p.y - (p.type === 'tree' ? 56 * p.scale : 18 * p.scale);
      const hitR = p.type === 'tree' ? 48 * p.scale : 32 * p.scale;
      const d = Math.hypot(wx - p.x, wy - hitCy);
      if (d <= hitR && d < bestDist) {
        bestDist = d;
        bestNode = node;
      }
    }
    if (bestNode) {
      const pushX = bestNode.prop.x >= wx ? 0.85 : -0.85;
      pokePropNode(bestNode, pushX, 1.0, true, wind, audio);
      meadowAnimals.onDisturbance(wx, wy, 105, lighting.daylightFactor);
      woodsAnimals.onDisturbance(wx, wy, 105);
      scrublandAnimals.onDisturbance(wx, wy, 105);
      wildlife.onDisturbance(wx, wy, 80, lighting.daylightFactor);
      moteSystem.onDisturbance(wx, wy, 90);
    }
  }

  let cachedRiverX = NaN;
  let cachedRiverY = NaN;
  let cachedRiverSample = { dist: 0, x: 0, y: 0 };

  function nearestRiverSample(x: number, y: number): { dist: number; x: number; y: number } {
    if (Math.hypot(x - cachedRiverX, y - cachedRiverY) < 6) {
      return cachedRiverSample;
    }
    const pts = world.river.center;
    let bestSq = Infinity;
    let bestPt = pts[0] ?? { x, y };
    for (let i = 0; i < pts.length; i += 4) {
      const dx = pts[i].x - x;
      const dy = pts[i].y - y;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestSq) {
        bestSq = dSq;
        bestPt = pts[i];
      }
    }
    cachedRiverX = x;
    cachedRiverY = y;
    cachedRiverSample = { dist: Math.sqrt(bestSq), x: bestPt.x, y: bestPt.y };
    return cachedRiverSample;
  }

  let booted = false;
  let lastOverlayRenderAt = 0;
  let wasReleaseActive = false;
  let walkWildlifePulse = 0;

  app.ticker.add((ticker) => {
    const dt = Math.min(0.05, ticker.deltaMS / 1000);
    const t = performance.now() / 1000;

    // Throttle background world simulation & redraws while menu/pause/settings overlays are open
    if (booted && mode !== 'playing') {
      if (t - lastOverlayRenderAt < 0.1) return;
      lastOverlayRenderAt = t;
    }

    const releaseDirBefore = fireflyMinigame?.getReleaseDirective() ?? null;

    if (mode === 'playing') {
      timeCycle.update(dt);
      if (getActiveBoat() === null) {
        if (releaseDirBefore) {
          character.updateWatching(
            dt,
            t,
            input,
            releaseDirBefore.lanternX,
            releaseDirBefore.lanternY,
            characterAudio
          );
        } else {
          character.update(dt, t, input, world, characterAudio, { suppressWave: suppressWaveKey });
        }
      }
      const viewBounds = cam.bounds();
      const boatHooks = {
        onRipple: (i: number, u: number, size: number, drift: number) => spawnRippleAt(i, u, size, drift),
        onDisturbFish: (x: number, y: number, rad: number) =>
          waterLife.disturbFishNear(x, y, t, rad, waterCallbacks),
        onRowStroke: (bx: number, by: number) => {
          audio.playRowSplash();
          marshAnimals.onDisturbance(bx, by, 145);
          wildlife.onDisturbance(bx, by, 95, timeCycle.sample().daylightFactor);
        },
        onBladeSplash: (bx: number, by: number) => {
          wind.spawnPuff(bx, by, 3, 'splash');
        },
        onPowerStroke: (bx: number, by: number) => {
          audio.playWaterPlink(2);
          wind.spawnPuff(bx, by + 6, 7, 'splash');
          marshAnimals.onDisturbance(bx, by, 170);
        },
      };
      const boardAllowed = getActiveBoat() === null && !releaseDirBefore;
      for (const boatItem of boats) {
        const inView =
          boatItem.x >= viewBounds.left - 140 &&
          boatItem.x <= viewBounds.right + 140 &&
          boatItem.y >= viewBounds.top - 140 &&
          boatItem.y <= viewBounds.bottom + 140;
        boatItem.update(dt, t, input, world, character, boatHooks, boats, inView, boardAllowed);
      }
    }

    const lighting = timeCycle.sample();
    hud.update(lighting);
    touchControls.setPhase(lighting.phase);
    boatPrompt.setPhase(lighting.phase);
    lanternPrompt.setPhase(lighting.phase);
    stoneSkipPrompt.setPhase(lighting.phase);
    fireflyHud.setPhase(lighting.phase);

    fireflyMinigame?.update(dt, t, cam.bounds(), lighting, character.x, character.y, lastViewH);

    const releaseDir = fireflyMinigame?.getReleaseDirective() ?? null;
    const releaseActive = mode === 'playing' && releaseDir !== null;
    if (releaseActive !== wasReleaseActive) {
      wasReleaseActive = releaseActive;
      if (mode === 'playing') {
        touchControls.setVisible(!releaseActive);
      }
    }
    cinematicBars.setAmount(releaseActive ? releaseDir.letterbox : 0);

    const activeBoat = getActiveBoat();
    if (stoneSkippingActive && !shouldKeepStoneSkipping()) {
      exitStoneSkipping();
    }

    const shouldShowHud = mode === 'playing' && !releaseActive && (activeBoat !== null || character.state !== 'sit');
    if (shouldShowHud !== hudVisible) {
      setHudVisible(shouldShowHud);
    }

    if (shouldShowHud) {
      const fireflySnap = fireflyMinigame?.getSnapshot() ?? null;
      if (fireflySnap) {
        fireflyHud.update(fireflySnap);
      }

      if (stoneSkippingActive) {
        boatPrompt.setState('hidden');
        lanternPrompt.setState('hidden', fireflySnap?.caughtCount ?? 0, fireflySnap?.bestScore ?? 0);
        stoneSkipPrompt.setState('exit');
      } else {
        const boardableBoat = activeBoat ? null : findNearestBoardableBoat();
        const boatState = activeBoat
          ? activeBoat.canExit
            ? 'exit'
            : 'hidden'
          : boardableBoat
            ? 'enter'
            : 'hidden';
        boatPrompt.setState(boatState);

        if (boatState === 'hidden' && activeBoat === null && fireflySnap && fireflySnap.promptState !== 'hidden') {
          lanternPrompt.setState(fireflySnap.promptState, fireflySnap.caughtCount, fireflySnap.bestScore);
          stoneSkipPrompt.setState('hidden');
        } else {
          lanternPrompt.setState('hidden', fireflySnap?.caughtCount ?? 0, fireflySnap?.bestScore ?? 0);
          stoneSkipPrompt.setState(
            boatState === 'hidden' && activeBoat === null && canStartStoneSkipping() ? 'enter' : 'hidden'
          );
        }
      }
    }

    const sitting =
      mode !== 'menu' &&
      !releaseActive &&
      activeBoat === null &&
      character.state === 'sit';
    touchControls.setSitting(sitting);
    const riverSample = nearestRiverSample(character.x, character.y);
    let scenicBiasX = 0;
    let scenicBiasY = 0;
    if (sitting && riverSample.dist > 12 && riverSample.dist < 260) {
      const dx = riverSample.x - character.x;
      const dy = riverSample.y - character.y;
      const inv = 1 / riverSample.dist;
      const nearFade = clamp((riverSample.dist - 12) / 28, 0, 1);
      const farFade = clamp(1 - (riverSample.dist - 40) / 220, 0, 1);
      const weight = nearFade * farFade;
      scenicBiasX = dx * inv * 52 * weight;
      scenicBiasY = dy * inv * 32 * weight;
    }

    cam.update(dt, input, {
      x: character.x,
      y: character.y - 30,
      moving:
        mode === 'playing' &&
        !releaseActive &&
        (character.state === 'walk' ||
          (activeBoat !== null && (activeBoat.steering || Math.hypot(activeBoat.vx, activeBoat.vy) > 15))),
      sitting,
      scenicBiasX,
      scenicBiasY,
      cinematic: releaseActive
        ? {
            x: releaseDir.x,
            y: releaseDir.y,
            zoom: releaseDir.zoom,
            blend: releaseDir.blend,
          }
        : null,
    });

    const sitFocus: MoteFocus = {
      x: character.x,
      y: character.y,
      sitting,
      chillFactor: cam.chillFactor,
    };

    postFilter.setTimeLighting(lighting, cam.chillFactor, releaseActive ? releaseDir.glow : 0);
    const gust = sampleGust(character.x, character.y, t);
    audio.update(dt, {
      lighting,
      gustIntensity: gust.intensity,
      riverDistance: riverSample.dist,
      chillFactor: cam.chillFactor,
    });
    cam.applyToContainer(worldContainer);
    cam.applyToContainer(nightGlowContainer);
    terrain.update(cam.bounds());

    if (mode === 'playing') {
      const tap = input.consumeTap();
      if (tap) {
        if (releaseActive) {
          fireflyMinigame?.skipReleaseCinematic();
        } else {
          handleWorldTap(tap, t, lighting);
        }
      }
    }

    updateRiverParticles(dt);
    updateRipples(dt);
    updateSkipPopups(dt);
    const viewNow = cam.bounds();
    waterLife.update(dt, t, viewNow, waterCallbacks, lighting);
    wind.update(dt, t, viewNow);
    moteSystem.update(dt, sitFocus);
    if (mode === 'playing' && character.state === 'walk') {
      walkWildlifePulse -= dt;
      if (walkWildlifePulse <= 0) {
        walkWildlifePulse = 0.16;
        wildlife.onDisturbance(character.x, character.y, 44, lighting.daylightFactor);
      }
    }
    const focusVx =
      mode !== 'playing'
        ? 0
        : activeBoat !== null
          ? activeBoat.vx
          : character.vx;
    const focusVy =
      mode !== 'playing'
        ? 0
        : activeBoat !== null
          ? activeBoat.vy
          : character.vy;
    const animalFocus = {
      ...sitFocus,
      vx: focusVx,
      vy: focusVy,
      speed: Math.hypot(focusVx, focusVy),
      daylightFactor: lighting.daylightFactor,
      inBoat: activeBoat !== null,
      gustIntensity: gust.intensity,
    };
    wildlife.update(dt, t, viewNow, animalFocus);
    meadowAnimals.update(dt, viewNow, animalFocus, t);
    woodsAnimals.update(dt, viewNow, animalFocus, t);
    marshAnimals.update(dt, viewNow, animalFocus, t);
    scrublandAnimals.update(dt, viewNow, animalFocus, t);
    cloudShadows.update(dt, t, lighting.cloudAlpha);

    updateFootprints(dt);
    drawWaterLayer(t, lighting);
    nightWaterGraphics.clear();
    waterLife.drawNightReflections(nightWaterGraphics, t, viewNow, lighting);
    slingshotGraphics.clear();
    if (slingshotState.active) {
      waterLife.drawSlingshotPreview(
        slingshotGraphics,
        character.x,
        character.y,
        slingshotState.pullStartX,
        slingshotState.pullStartY,
        slingshotState.pullCurX,
        slingshotState.pullCurY
      );
    }
    updateProps(dt, t);
    drawMotes(t, lighting, sitFocus);
    mushroomGlows.update(t, cam.bounds(), lighting);
    drawWind(t);
    drawWildlife(lighting.daylightFactor);

  if (!booted) {
    booted = true;
    document.getElementById('boot')?.classList.add('done');
  }
});

  // Handy for debugging / for whoever picks this up next.
  (window as unknown as Record<string, unknown>).__game = {
    app,
    world,
    cam,
    sprites,
    terrain,
    character,
    get boat() {
      return getPrimaryBoat();
    },
    boats,
    timeCycle,
    audio,
    ripples,
    wildlife,
    get riverLife() {
      return waterLife.getSnapshot();
    },
    get stoneSkipping() {
      return {
        active: stoneSkippingActive,
        canStart: canStartStoneSkipping(),
      };
    },
    get wildlifeStats() {
      return wildlife.getSnapshot();
    },
    get meadowAnimals() {
      return meadowAnimals.getSnapshot();
    },
    get woodsAnimals() {
      return woodsAnimals.getSnapshot();
    },
    get marshAnimals() {
      return marshAnimals.getSnapshot();
    },
    get scrublandAnimals() {
      return scrublandAnimals.getSnapshot();
    },
    get animalAiStats() {
      return {
        meadow: meadowAnimals.getAiSummary(),
        woods: woodsAnimals.getAiSummary(),
        marsh: marshAnimals.getAiSummary(),
        scrubland: scrublandAnimals.getAiSummary(),
      };
    },
    get fireflyMinigame() {
      return fireflyMinigame?.getSnapshot() ?? null;
    },
    advanceFireflyTimer(seconds: number) {
      if (!fireflyMinigame || seconds <= 0) return;
      const lightingNow = timeCycle.sample();
      fireflyMinigame.update(
        seconds,
        performance.now() / 1000,
        cam.bounds(),
        lightingNow,
        character.x,
        character.y,
        lastViewH
      );
    },
  };
}

void boot();
