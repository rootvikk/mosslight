import { expect, test, type Locator, type Page } from '@playwright/test';

interface BoatDebugHandle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  occupied: boolean;
  steering: boolean;
  atEdge: boolean;
  canBoard: boolean;
  canExit: boolean;
  disembarkPt: { x: number; y: number } | null;
}

interface GameDebugHandle {
  app: {
    renderer: {
      width: number;
      height: number;
      resolution: number;
      gl?: WebGLRenderingContext | WebGL2RenderingContext;
    };
    ticker: {
      maxFPS: number;
    };
  };
  world: {
    props: unknown[];
    start: { x: number; y: number };
    river: { center: Array<{ x: number; y: number }> };
    mask: { at: (x: number, y: number) => boolean };
    paths?: Array<{ points: Array<{ x: number; y: number }>; width: number }>;
  };
  terrain: {
    update: (bounds: { left: number; right: number; top: number; bottom: number }) => void;
  };
  cam: {
    x: number;
    y: number;
    zoom: number;
    viewW: number;
    viewH: number;
    chillFactor: number;
  };
  character: {
    x: number;
    y: number;
    hopZ: number;
    state: 'idle' | 'walk' | 'wave' | 'sit';
    facing: string;
    flipX: boolean;
    sprite: {
      x: number;
      y: number;
      scale: { x: number; y: number };
      texture: { uid: number };
    };
    shadow: {
      visible: boolean;
      x: number;
      y: number;
      width: number;
      height: number;
      alpha: number;
    };
  };
  boat: BoatDebugHandle;
  boats: BoatDebugHandle[];
  ripples: unknown[];
  riverLife?: {
    skippedPebbles: number;
    leapingFish: number;
    totalSkipsLaunched: number;
  };
  stoneSkipping?: {
    active: boolean;
    canStart: boolean;
  };
  wildlifeStats?: {
    dragonflies: number;
    butterflies: number;
  };
  timeCycle: {
    phase: 'morning' | 'afternoon' | 'evening' | 'night';
    paused: boolean;
  };
  audio: {
    isMuted: () => boolean;
    isFootstepsEnabled: () => boolean;
    isMusicPlaying: () => boolean;
    getVolume: (bus: 'master' | 'music' | 'ambience' | 'sfx') => number;
  };
  fireflyMinigame: {
    state: 'idle' | 'active' | 'needs_release' | 'releasing';
    score: number;
    bestScore: number;
    caughtCount: number;
    timeLeft: number;
    duration: number;
    caughtByTier: { gold: number; amber: number; blue: number };
    promptState: 'hidden' | 'start' | 'day_hint' | 'release';
    nearLantern: boolean;
    lantern: { x: number; y: number };
    lanterns: Array<{ x: number; y: number }>;
    activeLanternIndex: number | null;
    nearestLanternIndex: number;
    activeFireflies: Array<{ x: number; y: number; tier: 'gold' | 'amber' | 'blue'; points: number }>;
  } | null;
  advanceFireflyTimer: (seconds: number) => void;
  meadowAnimals?: {
    total: number;
    visible: number;
    rabbits: number;
    songbirds: number;
    mice: number;
    sizes: {
      rabbit: number[];
      songbird: number[];
      mouse: number[];
    };
  };
  woodsAnimals?: {
    total: number;
    visible: number;
    squirrels: number;
    hedgehogs: number;
    sizes: {
      squirrel: number[];
      hedgehog: number[];
    };
  };
  marshAnimals?: {
    total: number;
    visible: number;
    ducks: number;
    turtles: number;
    sizes: {
      duck: number[];
      turtle: number[];
    };
  };
  scrublandAnimals?: {
    total: number;
    visible: number;
    lizards: number;
    sizes: {
      lizard: number[];
    };
  };
  animalAiStats?: {
    meadow: { intentions: Record<string, number>; avgFear: number; avgHabituation: number };
    woods: { intentions: Record<string, number>; avgFear: number; avgHabituation: number };
    marsh: { intentions: Record<string, number>; avgFear: number; avgHabituation: number };
    scrubland: { intentions: Record<string, number>; avgFear: number; avgHabituation: number };
  };
}

interface GameSession {
  errors: string[];
}

async function openGame(page: Page): Promise<GameSession> {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const locUrl = msg.location()?.url ?? '';
    if (locUrl.endsWith('/favicon.ico')) return;
    errors.push(`console.error: ${msg.text()}${locUrl ? ` (${locUrl})` : ''}`);
  });
  page.on('response', (res) => {
    if (res.status() >= 400 && !res.url().endsWith('/favicon.ico')) {
      errors.push(`http ${res.status()}: ${res.url()}`);
    }
  });

  await page.goto('/');
  await page.waitForFunction(() => {
    const boot = document.getElementById('boot');
    const game = (window as unknown as { __game?: GameDebugHandle }).__game;
    return Boolean(boot?.classList.contains('done') && game?.app?.renderer);
  });

  return { errors };
}

async function readGameState(page: Page): Promise<{
  charX: number;
  charY: number;
  hopZ: number;
  charState: string;
  camX: number;
  camY: number;
  camZoom: number;
  phase: string;
  paused: boolean;
  propCount: number;
  rippleCount: number;
  hasWebGL: boolean;
  canvasWidth: number;
  canvasHeight: number;
  muted: boolean;
  footsteps: boolean;
  masterVolume: number;
}> {
  return page.evaluate(() => {
    const g = (window as unknown as { __game: GameDebugHandle }).__game;
    const canvas = document.getElementById('game') as HTMLCanvasElement;
    return {
      charX: g.character.x,
      charY: g.character.y,
      hopZ: g.character.hopZ,
      charState: g.character.state,
      camX: g.cam.x,
      camY: g.cam.y,
      camZoom: g.cam.zoom,
      phase: g.timeCycle.phase,
      paused: g.timeCycle.paused,
      propCount: g.world.props.length,
      rippleCount: g.ripples.length,
      hasWebGL: Boolean(g.app.renderer.gl),
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      muted: g.audio.isMuted(),
      footsteps: g.audio.isFootstepsEnabled(),
      masterVolume: g.audio.getVolume('master'),
    };
  });
}

async function waitForFrames(page: Page, count = 2): Promise<void> {
  await page.evaluate(
    (frames) =>
      new Promise<void>((resolve) => {
        let remaining = frames;
        const step = () => {
          remaining -= 1;
          if (remaining <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    count
  );
}

async function enterMeadow(page: Page): Promise<void> {
  const fullscreenGate = page.locator('.fullscreen-gate');
  const gateHidden = await fullscreenGate.evaluate((el) => el.classList.contains('is-hidden'));
  if (!gateHidden) {
    await fullscreenGate.locator('.fullscreen-gate__circle').click();
    await expect(fullscreenGate).toHaveClass(/is-hidden/);
  }
  const mainMenu = page.locator('.main-menu');
  await expect(mainMenu).not.toHaveClass(/is-hidden/);
  await mainMenu.locator('.main-menu__start').click();
  await expect(mainMenu).toHaveClass(/is-hidden/);
  await expect(mainMenu).toHaveAttribute('aria-hidden', 'true');
  await expect(page.locator('.time-capsule')).not.toHaveClass(/is-hidden/);
  await waitForFrames(page, 2);
}

async function expectSingleLineControlsGuide(settingsMenu: Locator): Promise<void> {
  const layout = await settingsMenu.evaluate((menu) => {
    const guide = menu.querySelector('.settings-menu__guide') as HTMLElement;
    const items = [...menu.querySelectorAll('.settings-menu__guide-key, .settings-menu__guide-desc')];
    const wrapped = items
      .filter((el) => {
        const lh = Number.parseFloat(getComputedStyle(el).lineHeight);
        return el.getBoundingClientRect().height > lh * 1.4;
      })
      .map((el) => el.textContent ?? '');
    return {
      count: items.length,
      wrapped,
      overflowsX: guide.scrollWidth > guide.clientWidth,
    };
  });
  expect(layout.count).toBeGreaterThan(0);
  expect(layout.wrapped).toEqual([]);
  expect(layout.overflowsX).toBe(false);
}

test.describe('Mosslight browser suite', () => {
  test('boots WebGL canvas, loads main menu, and enters the meadow', async ({ page }) => {
    const session = await openGame(page);

    const canvas = page.locator('#game');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBe(1280);
    expect(box!.height).toBe(720);

    const mainMenu = page.getByRole('dialog', { name: 'Main Menu' });
    await expect(page.locator('.fullscreen-gate')).toHaveClass(/is-hidden/);
    await expect(mainMenu).toBeVisible();
    await expect(mainMenu).not.toHaveClass(/is-hidden/);
    await expect(page.locator('.time-capsule')).toHaveClass(/is-hidden/);
    await expect(page.locator('.hud-settings-btn')).toHaveClass(/is-hidden/);

    const portraitReady = await page
      .locator('.main-menu__portrait')
      .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);
    expect(portraitReady).toBe(true);

    const initial = await readGameState(page);
    expect(initial.hasWebGL).toBe(true);
    expect(initial.propCount).toBeGreaterThan(100);
    expect(initial.canvasWidth).toBeGreaterThan(0);
    expect(initial.canvasHeight).toBeGreaterThan(0);

    const menuShot = await canvas.screenshot();
    await enterMeadow(page);
    await expect(page.locator('.hud-settings-btn')).toBeVisible();
    await expect(page.locator('.time-capsule__label')).toHaveText('morning');
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.audio.isMusicPlaying())
      )
      .toBe(true);

    const playingShot = await canvas.screenshot();
    expect(playingShot.byteLength).toBeGreaterThan(10_000);
    expect(playingShot.equals(menuShot)).toBe(false);
    expect(session.errors).toEqual([]);
  });

  test('supports walking, waving, and sitting emotes with camera zoom', async ({ page }) => {
    const session = await openGame(page);
    await enterMeadow(page);

    const beforeWalk = await readGameState(page);

    await page.keyboard.down('d');
    await expect
      .poll(async () => (await readGameState(page)).charX)
      .toBeGreaterThan(beforeWalk.charX + 20);
    await page.keyboard.up('d');

    await page.keyboard.down('w');
    await expect
      .poll(async () => (await readGameState(page)).charY)
      .toBeLessThan(beforeWalk.charY - 15);
    await page.keyboard.up('w');

    // Wave emote ('e')
    await page.keyboard.press('e');
    await expect.poll(async () => (await readGameState(page)).charState).toBe('wave');

    // Sit toggle ('c') hides HUD and zooms camera in toward 2.2x
    await page.keyboard.press('c');
    await expect.poll(async () => (await readGameState(page)).charState).toBe('sit');
    await expect(page.locator('.time-capsule')).toHaveClass(/is-hidden/);
    await expect.poll(async () => (await readGameState(page)).camZoom).toBeGreaterThan(1.3);

    // Stand back up ('c') restores idle state and HUD
    await page.keyboard.press('c');
    await expect.poll(async () => (await readGameState(page)).charState).toBe('idle');
    await expect(page.locator('.time-capsule')).not.toHaveClass(/is-hidden/);
    expect(session.errors).toEqual([]);
  });

  test('cycles time of day, pauses cycle, and adjusts camera zoom/pan', async ({ page }) => {
    const session = await openGame(page);
    await enterMeadow(page);

    const canvas = page.locator('#game');
    const capsule = page.locator('.time-capsule');
    const label = page.locator('.time-capsule__label');

    await expect(capsule).toHaveAttribute('data-phase', 'morning');
    const morningShot = await canvas.screenshot();

    for (const nextPhase of ['afternoon', 'evening', 'night', 'morning'] as const) {
      await page.keyboard.press('t');
      await expect(capsule).toHaveAttribute('data-phase', nextPhase);
      await expect(label).toHaveText(nextPhase);
      if (nextPhase === 'night') {
        await waitForFrames(page, 2);
        const nightShot = await canvas.screenshot();
        expect(nightShot.equals(morningShot)).toBe(false);
      }
    }

    // Pause and resume time-of-day cycle ('p')
    await page.keyboard.press('p');
    await expect.poll(async () => (await readGameState(page)).paused).toBe(true);
    await page.keyboard.press('p');
    await expect.poll(async () => (await readGameState(page)).paused).toBe(false);

    // Wheel zoom in then out within [1.5, 1.8] and drag pan
    await page.mouse.move(640, 360);
    await page.mouse.wheel(0, -450);
    await expect.poll(async () => (await readGameState(page)).camZoom).toBeGreaterThan(1.65);
    const zoomedIn = (await readGameState(page)).camZoom;
    await page.mouse.wheel(0, 320);
    await expect.poll(async () => (await readGameState(page)).camZoom).toBeLessThan(zoomedIn - 0.05);

    const beforePan = await readGameState(page);
    await page.mouse.move(640, 360);
    await page.mouse.down();
    await page.mouse.move(500, 300, { steps: 6 });
    await page.mouse.up();
    await expect
      .poll(async () => {
        const afterPan = await readGameState(page);
        return Math.hypot(afterPan.camX - beforePan.camX, afterPan.camY - beforePan.camY);
      })
      .toBeGreaterThan(15);

    expect(session.errors).toEqual([]);
  });

  test('navigates pause menu, settings controls, and return to main menu', async ({ page }) => {
    const session = await openGame(page);
    await enterMeadow(page);

    await page.locator('.hud-settings-btn').click();
    const pauseMenu = page.locator('.pause-menu');
    await expect(pauseMenu).toBeVisible();
    await expect(pauseMenu).not.toHaveClass(/is-hidden/);
    await expect(page.locator('.time-capsule')).toHaveClass(/is-hidden/);

    await pauseMenu.getByRole('button', { name: 'Settings' }).click();
    const settingsMenu = page.locator('.settings-menu');
    await expect(settingsMenu).toBeVisible();
    await expect(settingsMenu).not.toHaveClass(/is-hidden/);

    const footstepsBtn = settingsMenu.getByRole('button', { name: 'Toggle footsteps sound' });
    const muteBtn = settingsMenu.getByRole('button', { name: 'Toggle mute audio' });
    const freezeTimeBtn = settingsMenu.getByRole('button', { name: 'Toggle freeze time of day' });
    const masterSlider = settingsMenu.locator('input[type="range"]').first();

    await expect(settingsMenu.getByRole('button', { name: 'Cycle graphics quality' })).toHaveCount(0);
    await expect(settingsMenu.locator('.settings-menu__cycle')).toHaveCount(0);
    await expect(settingsMenu.locator('.settings-menu__guide')).toBeVisible();
    await expectSingleLineControlsGuide(settingsMenu);

    const initial = await readGameState(page);
    await footstepsBtn.click();
    await muteBtn.click();
    await freezeTimeBtn.click();
    await masterSlider.fill('40');
    await masterSlider.dispatchEvent('input');

    const updated = await readGameState(page);
    expect(updated.footsteps).toBe(!initial.footsteps);
    expect(updated.muted).toBe(!initial.muted);
    expect(updated.paused).toBe(!initial.paused);
    expect(updated.masterVolume).toBeCloseTo(0.4, 2);

    // Reload and verify audio preferences & volume persisted in localStorage
    await page.reload();
    await page.waitForFunction(() => {
      const boot = document.getElementById('boot');
      const game = (window as unknown as { __game?: GameDebugHandle }).__game;
      return Boolean(boot?.classList.contains('done') && game?.app?.renderer);
    });
    const reloaded = await readGameState(page);
    expect(reloaded.footsteps).toBe(updated.footsteps);
    expect(reloaded.muted).toBe(updated.muted);
    expect(reloaded.masterVolume).toBeCloseTo(0.4, 2);

    await enterMeadow(page);
    await page.locator('.hud-settings-btn').click();
    await pauseMenu.getByRole('button', { name: 'Settings' }).click();

    await settingsMenu.getByRole('button', { name: 'Back' }).click();
    await expect(pauseMenu).not.toHaveClass(/is-hidden/);
    await expect(settingsMenu).toHaveClass(/is-hidden/);

    await pauseMenu.getByRole('button', { name: 'Continue' }).click();
    await expect(pauseMenu).toHaveClass(/is-hidden/);
    await expect(page.locator('.time-capsule')).not.toHaveClass(/is-hidden/);

    await page.keyboard.press('Escape');
    await expect(pauseMenu).not.toHaveClass(/is-hidden/);
    await pauseMenu.getByRole('button', { name: 'Main Menu' }).click();
    await expect(page.locator('.main-menu')).not.toHaveClass(/is-hidden/);
    await expect(pauseMenu).toHaveClass(/is-hidden/);

    expect(session.errors).toEqual([]);
  });

  test('locks sit zoom at 1.8, hides both HUD elements, drifts smoothly, and restores prior zoom', async ({ page }) => {
    const session = await openGame(page);
    await enterMeadow(page);

    // Scroll to an intermediate zoom (~1.62) before sitting
    await page.mouse.move(640, 360);
    await page.mouse.wheel(0, -50);
    await expect.poll(async () => (await readGameState(page)).camZoom).toBeGreaterThan(1.48);
    await page.waitForTimeout(350);
    const preSitZoom = (await readGameState(page)).camZoom;
    expect(preSitZoom).toBeLessThan(1.75);

    // Sit via 'c': both HUD elements hide, zoom smoothly reaches 1.8, chillFactor -> ~1
    await page.keyboard.press('c');
    await expect(page.locator('.time-capsule')).toHaveClass(/is-hidden/);
    await expect(page.locator('.hud-settings-btn')).toHaveClass(/is-hidden/);
    await expect.poll(async () => (await readGameState(page)).camZoom).toBeGreaterThan(1.77);

    const driftStart = await readGameState(page);
    await page.waitForTimeout(1600);
    const driftNext = await readGameState(page);
    expect(Math.hypot(driftNext.camX - driftStart.camX, driftNext.camY - driftStart.camY)).toBeGreaterThan(2);

    // Wheel scroll while seated must stay locked near 1.8
    await page.mouse.wheel(0, 800);
    await page.waitForTimeout(350);
    expect((await readGameState(page)).camZoom).toBeGreaterThan(1.77);

    // Stand up via 'c': both HUD elements return, zoom restores to preSitZoom, scroll unlocks
    await page.keyboard.press('c');
    await expect(page.locator('.time-capsule')).not.toHaveClass(/is-hidden/);
    await expect(page.locator('.hud-settings-btn')).not.toHaveClass(/is-hidden/);
    await expect
      .poll(async () => Math.abs((await readGameState(page)).camZoom - preSitZoom))
      .toBeLessThan(0.05);

    await page.mouse.wheel(0, -300);
    await expect
      .poll(async () => (await readGameState(page)).camZoom)
      .toBeGreaterThan(preSitZoom + 0.1);

    expect(session.errors).toEqual([]);
  });

  test('supports bunny hop, tap-to-ripple on water, and tap-to-wave on character', async ({ page }) => {
    const session = await openGame(page);
    await enterMeadow(page);

    // Spacebar hop lifts hopZ above 0 then lands cleanly back at 0
    await page.keyboard.press(' ');
    await expect.poll(async () => (await readGameState(page)).hopZ).toBeGreaterThan(5);
    await expect.poll(async () => (await readGameState(page)).hopZ).toBe(0);

    // Hopping while seated smoothly exits Chill Mode
    await page.keyboard.press('c');
    await expect.poll(async () => (await readGameState(page)).charState).toBe('sit');
    await page.keyboard.press(' ');
    await expect.poll(async () => (await readGameState(page)).charState).toBe('idle');
    await expect.poll(async () => (await readGameState(page)).hopZ).toBe(0);

    // Let camera settle after standing up, then click directly on the bunny to trigger wave
    await expect.poll(async () => (await readGameState(page)).camZoom).toBeLessThan(1.55);
    const bunnyScreen = await page.evaluate(() => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      return {
        sx: g.cam.viewW / 2 + (g.character.x - g.cam.x) * g.cam.zoom,
        sy: g.cam.viewH / 2 + (g.character.y - 24 - g.cam.y) * g.cam.zoom,
        camX: g.cam.x,
        camY: g.cam.y,
      };
    });
    await page.mouse.click(bunnyScreen.sx, bunnyScreen.sy);
    await expect.poll(async () => (await readGameState(page)).charState).toBe('wave');
    const afterBunnyTap = await readGameState(page);
    expect(Math.hypot(afterBunnyTap.camX - bunnyScreen.camX, afterBunnyTap.camY - bunnyScreen.camY)).toBeLessThan(2);

    // Find a visible river point in screen space and click it to spawn water ripples
    const riverTap = await page.evaluate(() => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      for (const pt of g.world.river.center) {
        if (!g.world.mask.at(pt.x, pt.y)) continue;
        const sx = g.cam.viewW / 2 + (pt.x - g.cam.x) * g.cam.zoom;
        const sy = g.cam.viewH / 2 + (pt.y - g.cam.y) * g.cam.zoom;
        if (sx > 80 && sx < g.cam.viewW - 80 && sy > 80 && sy < g.cam.viewH - 80) {
          return { sx, sy, beforeRipples: g.ripples.length };
        }
      }
      return null;
    });
    expect(riverTap).not.toBeNull();
    await page.mouse.click(riverTap!.sx, riverTap!.sy);
    await expect
      .poll(async () => (await readGameState(page)).rippleCount)
      .toBeGreaterThanOrEqual(riverTap!.beforeRipples + 2);

    expect(session.errors).toEqual([]);
  });

  test('boat boarding, steering, edge-only exit, and popup button', async ({ page }) => {
    const session = await openGame(page);
    await enterMeadow(page);

    const promptBtn = page.locator('.boat-prompt-btn');
    await expect(promptBtn).toHaveClass(/is-hidden/);

    // Walk left toward the boat anchored at the river edge
    await page.keyboard.down('a');
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.boat.canBoard)
      )
      .toBe(true);
    await page.keyboard.up('a');

    await expect(promptBtn).not.toHaveClass(/is-hidden/);
    await expect(promptBtn).toContainText('Enter Boat');

    // Press E to enter the boat
    await page.keyboard.press('e');
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.boat.occupied)
      )
      .toBe(true);

    // Steer into the middle of the river; exit option must disappear
    await page.keyboard.down('a');
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.boat.atEdge)
      )
      .toBe(false);
    await page.keyboard.up('a');

    await expect(promptBtn).toHaveClass(/is-hidden/);

    // Pressing E in the middle of the river must NOT exit the boat
    await page.keyboard.press('e');
    await waitForFrames(page, 4);
    const midOccupied = await page.evaluate(
      () => (window as unknown as { __game: GameDebugHandle }).__game.boat.occupied
    );
    expect(midOccupied).toBe(true);

    // Steer back to the river edge; Exit Boat prompt appears and E / click exits onto land
    await page.keyboard.down('d');
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.boat.canExit)
      )
      .toBe(true);
    await page.keyboard.up('d');

    await expect(promptBtn).not.toHaveClass(/is-hidden/);
    await expect(promptBtn).toContainText('Exit Boat');

    await page.keyboard.press('e');
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const g = (window as unknown as { __game: GameDebugHandle }).__game;
          return {
            occupied: g.boat.occupied,
            charState: g.character.state,
            inWater: g.world.mask.at(g.character.x, g.character.y),
          };
        })
      )
      .toEqual({ occupied: false, charState: 'idle', inWater: false });

    // Mobile/popup button click can also board the boat
    await expect(promptBtn).toContainText('Enter Boat');
    await promptBtn.click();
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.boat.occupied)
      )
      .toBe(true);

    expect(session.errors).toEqual([]);
  });

  test('places boats at distinct intervals along the entire river and supports boarding any boat', async ({
    page,
  }) => {
    const session = await openGame(page);
    await enterMeadow(page);

    const summary = await page.evaluate(() => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      const spacings: number[] = [];
      for (let i = 1; i < g.boats.length; i++) {
        spacings.push(Math.hypot(g.boats[i].x - g.boats[i - 1].x, g.boats[i].y - g.boats[i - 1].y));
      }
      return {
        count: g.boats.length,
        allInWater: g.boats.every((b) => g.world.mask.at(b.x, b.y)),
        allAtEdge: g.boats.every((b) => b.atEdge && b.disembarkPt !== null),
        firstX: g.boats[0]?.x ?? 0,
        lastX: g.boats[g.boats.length - 1]?.x ?? 0,
        minSpacing: Math.min(...spacings),
      };
    });

    expect(summary.count).toBeGreaterThanOrEqual(7);
    expect(summary.allInWater).toBe(true);
    expect(summary.allAtEdge).toBe(true);
    expect(summary.firstX).toBeLessThan(800);
    expect(summary.lastX).toBeGreaterThan(5800);
    expect(summary.minSpacing).toBeGreaterThan(700);

    // Move character to a distant boat's riverbank (boat 0 in NW and last boat in SE) and board both
    for (const targetIdx of [0, summary.count - 1]) {
      await page.evaluate((idx) => {
        const g = (window as unknown as { __game: GameDebugHandle }).__game;
        const target = g.boats[idx];
        g.character.x = target.disembarkPt!.x;
        g.character.y = target.disembarkPt!.y;
      }, targetIdx);

      await expect
        .poll(async () =>
          page.evaluate((idx) => {
            const g = (window as unknown as { __game: GameDebugHandle }).__game;
            return g.boat === g.boats[idx] && g.boat.canBoard;
          }, targetIdx)
        )
        .toBe(true);

      const promptBtn = page.locator('.boat-prompt-btn');
      await expect(promptBtn).toContainText('Enter Boat');

      await page.keyboard.press('e');
      await expect
        .poll(async () =>
          page.evaluate((idx) => {
            const g = (window as unknown as { __game: GameDebugHandle }).__game;
            return {
              occupiedTarget: g.boats[idx].occupied,
              occupiedCount: g.boats.filter((b) => b.occupied).length,
            };
          }, targetIdx)
        )
        .toEqual({ occupiedTarget: true, occupiedCount: 1 });

      await expect(promptBtn).toContainText('Exit Boat');
      await page.keyboard.press('e');
      await expect
        .poll(async () =>
          page.evaluate(
            () => (window as unknown as { __game: GameDebugHandle }).__game.boats.some((b) => b.occupied)
          )
        )
        .toBe(false);
    }

    // Verify boat-to-boat collision prevents overlapping hulls
    await page.evaluate(() => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      const b5 = g.boats[5];
      g.character.x = b5.disembarkPt!.x;
      g.character.y = b5.disembarkPt!.y;
    });
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const g = (window as unknown as { __game: GameDebugHandle }).__game;
          return g.boat === g.boats[5] && g.boat.canBoard;
        })
      )
      .toBe(true);
    await page.keyboard.press('e');
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.boats[5].occupied)
      )
      .toBe(true);

    await page.evaluate(() => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      const b5 = g.boats[5];
      const b6 = g.boats[6];
      b5.x = b6.x - 140;
      b5.y = b6.y;
      b5.vx = 0;
      b5.vy = 0;
    });
    await page.keyboard.down('d');
    await waitForFrames(page, 40);
    await page.keyboard.up('d');

    const collisionDist = await page.evaluate(() => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      return {
        dist: Math.hypot(g.boats[5].x - g.boats[6].x, g.boats[5].y - g.boats[6].y),
        b5LeftOfB6: g.boats[5].x < g.boats[6].x,
      };
    });
    expect(collisionDist.b5LeftOfB6).toBe(true);
    expect(collisionDist.dist).toBeGreaterThanOrEqual(100);

    expect(session.errors).toEqual([]);
  });

  test('animates topleft and topright walks with 3/4 back frames for all avatars', async ({ page }) => {
    const session = await openGame(page);
    const expectedAvatars = ['Meadow Bunny', 'Red Panda', 'Little Owl', 'Cozy Fox', 'Cozy Frog'];

    const sampleBack3qWalk = async (keys: ['w', 'a'] | ['w', 'd'], expectFlipX: boolean) => {
      await page.keyboard.down(keys[0]);
      await page.keyboard.down(keys[1]);

      await expect
        .poll(async () =>
          page.evaluate(() => {
            const g = (window as unknown as { __game: GameDebugHandle }).__game;
            return {
              state: g.character.state,
              facing: g.character.facing,
              flipX: g.character.flipX,
            };
          })
        )
        .toEqual({ state: 'walk', facing: 'up-side', flipX: expectFlipX });

      // Collect texture UIDs across ~600ms (WALK_CADENCE = 7.5 fps -> >4 steps)
      const sample = await page.evaluate(
        (durationMs) =>
          new Promise<{ uids: number[]; scaleX: number }>((resolve) => {
            const g = (window as unknown as { __game: GameDebugHandle }).__game;
            const uids = new Set<number>();
            const start = performance.now();
            const tick = () => {
              uids.add(g.character.sprite.texture.uid);
              if (performance.now() - start >= durationMs) {
                resolve({ uids: Array.from(uids), scaleX: g.character.sprite.scale.x });
              } else {
                requestAnimationFrame(tick);
              }
            };
            requestAnimationFrame(tick);
          }),
        620
      );

      await page.keyboard.up(keys[1]);
      await page.keyboard.up(keys[0]);
      await waitForFrames(page, 2);

      return sample;
    };

    for (let i = 0; i < expectedAvatars.length; i++) {
      const avatarLabel = expectedAvatars[i];
      if (i > 0) {
        await page.keyboard.press('Escape');
        const pauseMenu = page.locator('.pause-menu');
        await expect(pauseMenu).not.toHaveClass(/is-hidden/);
        await pauseMenu.getByRole('button', { name: 'Main Menu' }).click();
        await expect(page.locator('.main-menu')).not.toHaveClass(/is-hidden/);
        await page.getByRole('button', { name: 'Next character' }).click();
      }

      await expect(page.locator('.main-menu__portrait')).toHaveAttribute('alt', avatarLabel);
      await enterMeadow(page);

      // Reset to starting meadow clearing so diagonal walking has open space
      await page.evaluate(() => {
        const g = (window as unknown as { __game: GameDebugHandle }).__game;
        g.character.x = g.world.start.x;
        g.character.y = g.world.start.y;
      });

      const topLeft = await sampleBack3qWalk(['w', 'a'], true);
      expect(topLeft.scaleX).toBeLessThan(0);
      expect(topLeft.uids.length).toBe(3);

      const topRight = await sampleBack3qWalk(['w', 'd'], false);
      expect(topRight.scaleX).toBeGreaterThan(0);
      expect(topRight.uids.length).toBe(3);
      expect(new Set(topRight.uids)).toEqual(new Set(topLeft.uids));
    }

    expect(session.errors).toEqual([]);
  });

  test('evening/night firefly catching minigame with meadow lantern, hop-catch, best score, and dawn release', async ({
    page,
  }) => {
    const session = await openGame(page);
    await enterMeadow(page);

    const walkToward = async (
      getTarget: () => Promise<{ x: number; y: number }>,
      tolerance = 46,
      maxSteps = 45
    ) => {
      for (let step = 0; step < maxSteps; step++) {
        const target = await getTarget();
        const pos = await page.evaluate(() => {
          const g = (window as unknown as { __game: GameDebugHandle }).__game;
          return { x: g.character.x, y: g.character.y };
        });
        const dx = target.x - pos.x;
        const dy = target.y - pos.y;
        if (Math.hypot(dx, dy) <= tolerance) return;

        const keys: string[] = [];
        if (dx < -16) keys.push('a');
        else if (dx > 16) keys.push('d');
        if (dy < -16) keys.push('w');
        else if (dy > 16) keys.push('s');

        for (const k of keys) await page.keyboard.down(k);
        await waitForFrames(page, 6);
        for (const k of keys) await page.keyboard.up(k);
      }
    };

    const lantern = await page.evaluate(
      () => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!.lantern
    );

    // 1. Walking to the lantern in morning shows dusk/night hint and cannot start round
    await walkToward(async () => lantern, 48);
    const lanternPrompt = page.locator('.lantern-prompt-btn');
    await expect(lanternPrompt).not.toHaveClass(/is-hidden/);
    await expect(lanternPrompt).toContainText('Dusk');
    await page.keyboard.press('e');
    const daySnap = await page.evaluate(
      () => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!
    );
    expect(daySnap.state).toBe('idle');

    // 2. Advance to evening ('T' twice) and press E to start 60s minigame
    await page.keyboard.press('t');
    await page.keyboard.press('t');
    await expect
      .poll(async () => (await readGameState(page)).phase)
      .toBe('evening');
    await expect(lanternPrompt).toContainText('Catch Fireflies');

    await page.keyboard.press('e');
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!.state)
      )
      .toBe('active');

    const fireflyHud = page.locator('.firefly-hud');
    await expect(fireflyHud).not.toHaveClass(/is-hidden/);
    await expect(fireflyHud).toContainText('SCORE: 0');

    const activeSnap = await page.evaluate(
      () => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!
    );
    expect(activeSnap.timeLeft).toBeGreaterThan(50);
    expect(activeSnap.timeLeft).toBeLessThanOrEqual(60);
    expect(activeSnap.activeFireflies.length).toBeGreaterThanOrEqual(18);
    const tiers = new Set(activeSnap.activeFireflies.map((b) => b.tier));
    expect(tiers.size).toBeGreaterThanOrEqual(2);

    // 3. Walk near a catchable firefly and press Space to hop and catch it
    await walkToward(
      async () =>
        page.evaluate(() => {
          const g = (window as unknown as { __game: GameDebugHandle }).__game;
          const bugs = g.fireflyMinigame!.activeFireflies;
          let best = bugs[0];
          let bestDist = Infinity;
          for (const b of bugs) {
            const d = Math.hypot(b.x - g.character.x, b.y - (g.character.y - 20));
            if (d < bestDist) {
              bestDist = d;
              best = b;
            }
          }
          return { x: best.x, y: best.y + 20 };
        }),
      36,
      55
    );
    await page.keyboard.press(' ');
    await expect
      .poll(async () =>
        page.evaluate(
          () => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!.caughtCount
        )
      )
      .toBeGreaterThanOrEqual(1);

    const afterCatch = await page.evaluate(
      () => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!
    );
    expect(afterCatch.score).toBeGreaterThanOrEqual(1);
    expect(afterCatch.bestScore).toBe(afterCatch.score);

    // 4. Advance to dawn/morning; round ends in 'needs_release' and locks replay until released
    await page.keyboard.press('t'); // night
    await page.keyboard.press('t'); // morning (dawn)
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!.state)
      )
      .toBe('needs_release');

    // Even if evening returns, lantern remains locked until caught fireflies are released
    await page.keyboard.press('t'); // afternoon
    await page.keyboard.press('t'); // evening
    await expect
      .poll(async () => (await readGameState(page)).phase)
      .toBe('evening');

    await walkToward(async () => lantern, 48);
    await expect(lanternPrompt).toContainText('Release Fireflies');

    // 5. Press E at the lantern to trigger cinematic release; bestScore is preserved
    await page.keyboard.press('e');
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!.state)
      )
      .toBe('releasing');
    await expect(page.locator('.cinematic-bars')).not.toHaveClass(/is-hidden/);
    await expect(fireflyHud).toHaveClass(/is-hidden/);

    await expect
      .poll(
        async () =>
          page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!.state),
        { timeout: 6500 }
      )
      .toBe('idle');
    await expect(page.locator('.cinematic-bars')).toHaveClass(/is-hidden/);

    const afterRelease = await page.evaluate(
      () => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!
    );
    expect(afterRelease.caughtCount).toBe(0);
    expect(afterRelease.bestScore).toBe(afterCatch.bestScore);
    await expect(lanternPrompt).toContainText(`Best ${afterCatch.bestScore}`);

    // Now pressing E starts a fresh 60s round again
    await page.keyboard.press('e');
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!.state)
      )
      .toBe('active');

    // Verify 60s countdown expiration also finishes the round cleanly
    await page.evaluate(() => {
      (window as unknown as { __game: GameDebugHandle }).__game.advanceFireflyTimer(61);
    });
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!.state)
      )
      .toBe('idle');

    // Verify bestScore persists across page reload via localStorage
    await page.reload();
    await page.waitForFunction(() => {
      const boot = document.getElementById('boot');
      const game = (window as unknown as { __game?: GameDebugHandle }).__game;
      return Boolean(boot?.classList.contains('done') && game?.app?.renderer);
    });
    const persistedBest = await page.evaluate(
      () => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!.bestScore
    );
    expect(persistedBest).toBe(afterCatch.bestScore);

    expect(session.errors).toEqual([]);
  });

  test('scatters lantern stands across distant map regions with unified scoring', async ({
    page,
  }) => {
    const session = await openGame(page);
    await enterMeadow(page);

    const layout = await page.evaluate(() => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      const ls = g.fireflyMinigame!.lanterns;
      let minDist = Infinity;
      let maxDist = 0;
      for (let i = 0; i < ls.length; i++) {
        for (let j = i + 1; j < ls.length; j++) {
          const d = Math.hypot(ls[i].x - ls[j].x, ls[i].y - ls[j].y);
          minDist = Math.min(minDist, d);
          maxDist = Math.max(maxDist, d);
        }
      }
      return {
        count: ls.length,
        minDist,
        maxDist,
        anyInWater: ls.some((l) => g.world.mask.at(l.x, l.y)),
        hasWest: ls.some((l) => l.x < 1500),
        hasEast: ls.some((l) => l.x > 5000),
        hasNorth: ls.some((l) => l.y < 1500),
        hasSouth: ls.some((l) => l.y > 5000),
        lanterns: ls,
      };
    });

    expect(layout.count).toBeGreaterThanOrEqual(12);
    expect(layout.minDist).toBeGreaterThanOrEqual(1050);
    expect(layout.maxDist).toBeGreaterThan(5000);
    expect(layout.anyInWater).toBe(false);
    expect(layout.hasWest).toBe(true);
    expect(layout.hasEast).toBe(true);
    expect(layout.hasNorth).toBe(true);
    expect(layout.hasSouth).toBe(true);

    // Advance to evening and start at a distant eastern/northern lantern stand
    await page.keyboard.press('t');
    await page.keyboard.press('t');
    await expect.poll(async () => (await readGameState(page)).phase).toBe('evening');

    const distantIdx = layout.lanterns.findIndex((l) => l.x > 4000 && l.y < 3000);
    expect(distantIdx).toBeGreaterThan(0);

    await page.evaluate((idx) => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      const target = g.fireflyMinigame!.lanterns[idx];
      g.character.x = target.x - 42;
      g.character.y = target.y + 8;
    }, distantIdx);
    await waitForFrames(page, 3);

    const lanternPrompt = page.locator('.lantern-prompt-btn');
    await expect(lanternPrompt).not.toHaveClass(/is-hidden/);
    await expect(lanternPrompt).toContainText('Catch Fireflies');

    await page.keyboard.press('e');
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!.state)
      )
      .toBe('active');

    const startedSnap = await page.evaluate(
      () => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!
    );
    expect(startedSnap.activeLanternIndex).toBe(distantIdx);
    const closestBugDist = startedSnap.activeFireflies.reduce(
      (min, b) =>
        Math.min(
          min,
          Math.hypot(
            b.x - startedSnap.lanterns[distantIdx].x,
            b.y - startedSnap.lanterns[distantIdx].y
          )
        ),
      Infinity
    );
    expect(closestBugDist).toBeLessThan(260);

    // Catch a firefly near the distant lantern
    await page.evaluate(() => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      const bug = g.fireflyMinigame!.activeFireflies[0];
      g.character.x = bug.x;
      g.character.y = bug.y + 20;
    });
    await waitForFrames(page, 2);
    await page.keyboard.press(' ');
    await expect
      .poll(async () =>
        page.evaluate(
          () => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!.caughtCount
        )
      )
      .toBeGreaterThanOrEqual(1);

    const afterDistantCatch = await page.evaluate(
      () => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!
    );
    expect(afterDistantCatch.bestScore).toBe(afterDistantCatch.score);

    // End round via timer and travel to a completely different lantern to verify unified release & bestScore
    await page.evaluate(() => {
      (window as unknown as { __game: GameDebugHandle }).__game.advanceFireflyTimer(61);
    });
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!.state)
      )
      .toBe('needs_release');

    const otherIdx = layout.lanterns.findIndex((l) => l.x < 1500 && l.y > 4000);
    expect(otherIdx).toBeGreaterThan(0);

    await page.evaluate((idx) => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      const target = g.fireflyMinigame!.lanterns[idx];
      g.character.x = target.x - 42;
      g.character.y = target.y + 8;
    }, otherIdx);
    await waitForFrames(page, 3);

    await expect(lanternPrompt).toContainText('Release Fireflies');
    await page.keyboard.press('e');
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!.state)
      )
      .toBe('releasing');
    await page.evaluate(() => {
      (window as unknown as { __game: GameDebugHandle }).__game.advanceFireflyTimer(5);
    });
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!.state)
      )
      .toBe('idle');

    const afterOtherRelease = await page.evaluate(
      () => (window as unknown as { __game: GameDebugHandle }).__game.fireflyMinigame!
    );
    expect(afterOtherRelease.nearestLanternIndex).toBe(otherIdx);
    expect(afterOtherRelease.bestScore).toBe(afterDistantCatch.bestScore);
    await expect(lanternPrompt).toContainText(`Best ${afterDistantCatch.bestScore}`);

    expect(session.errors).toEqual([]);
  });
});

test('renders basic gray overlay shadow for character across poses, hops, and boat', async ({
  page,
}) => {
  const session = await openGame(page);
  const avatarNames = ['Meadow Bunny', 'Red Panda', 'Little Owl', 'Cozy Fox', 'Cozy Frog'];

  for (const avatarName of avatarNames) {
    await page.getByRole('button', { name: new RegExp(avatarName, 'i') }).click();
    await enterMeadow(page);
    await page.evaluate(() => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      g.character.x = g.world.start.x;
      g.character.y = g.world.start.y;
    });
    await waitForFrames(page, 4);

    // 1. Idle shadow overlay is visible and grounded near character.y
    const idleSnap = await page.evaluate(() => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      return {
        shadowVisible: g.character.shadow.visible,
        shadowWidth: g.character.shadow.width,
        shadowY: g.character.shadow.y,
        charY: g.character.y,
      };
    });
    expect(idleSnap.shadowVisible).toBe(true);
    expect(idleSnap.shadowWidth).toBeGreaterThan(8);
    expect(Math.abs(idleSnap.shadowY - idleSnap.charY)).toBeLessThan(8);

    // 2. Sit and Wave poses keep shadow overlay visible
    await page.keyboard.press('c');
    await expect.poll(async () => (await readGameState(page)).charState).toBe('sit');
    const sitShadowVisible = await page.evaluate(
      () => (window as unknown as { __game: GameDebugHandle }).__game.character.shadow.visible
    );
    expect(sitShadowVisible).toBe(true);
    await page.keyboard.press('c');
    await expect.poll(async () => (await readGameState(page)).charState).toBe('idle');

    await page.keyboard.press('e');
    await expect.poll(async () => (await readGameState(page)).charState).toBe('wave');
    const waveShadowVisible = await page.evaluate(
      () => (window as unknown as { __game: GameDebugHandle }).__game.character.shadow.visible
    );
    expect(waveShadowVisible).toBe(true);

    // 3. Walk left keeps shadow grounded
    await page.keyboard.down('a');
    await waitForFrames(page, 6);
    const walkLeft = await page.evaluate(() => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      return {
        flipX: g.character.flipX,
        shadowVisible: g.character.shadow.visible,
        shadowY: g.character.shadow.y,
        charY: g.character.y,
      };
    });
    await page.keyboard.up('a');
    expect(walkLeft.flipX).toBe(true);
    expect(walkLeft.shadowVisible).toBe(true);
    expect(Math.abs(walkLeft.shadowY - walkLeft.charY)).toBeLessThan(8);

    // Return to menu for next avatar
    await page.keyboard.press('Escape');
    const pauseMenu = page.locator('.pause-menu');
    await expect(pauseMenu).not.toHaveClass(/is-hidden/);
    await pauseMenu.getByRole('button', { name: 'Main Menu' }).click();
    await expect(page.locator('.main-menu')).not.toHaveClass(/is-hidden/);
  }

  // Re-enter with Meadow Bunny to test hop grounding and boat hiding
  await page.getByRole('button', { name: /Meadow Bunny/i }).click();
  await enterMeadow(page);
  await page.evaluate(() => {
    const g = (window as unknown as { __game: GameDebugHandle }).__game;
    g.character.x = g.world.start.x;
    g.character.y = g.world.start.y;
  });
  await waitForFrames(page, 4);

  // Hop: shadow stays grounded near character.y while sprite lifts
  await page.keyboard.press(' ');
  await expect
    .poll(async () =>
      page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.character.hopZ)
    )
    .toBeGreaterThan(2);
  const hopSnap = await page.evaluate(() => {
    const g = (window as unknown as { __game: GameDebugHandle }).__game;
    return {
      charY: g.character.y,
      shadowY: g.character.shadow.y,
      spriteY: g.character.sprite.y,
      shadowVisible: g.character.shadow.visible,
    };
  });
  expect(hopSnap.shadowVisible).toBe(true);
  expect(Math.abs(hopSnap.shadowY - hopSnap.charY)).toBeLessThan(8);
  expect(hopSnap.spriteY).toBeLessThan(hopSnap.charY - 1);
  await expect
    .poll(async () =>
      page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.character.hopZ)
    )
    .toBe(0);

  // Walk to nearest boat and board it; shadow hides while aboard
  const boardDir = await page.evaluate(() => {
    const g = (window as unknown as { __game: GameDebugHandle }).__game;
    let best = g.boats[0];
    let bestD = Infinity;
    for (const b of g.boats) {
      const d = Math.hypot(b.x - g.character.x, b.y - g.character.y);
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    return { bx: best.x, by: best.y };
  });
  await page.evaluate(({ bx, by }) => {
    const g = (window as unknown as { __game: GameDebugHandle }).__game;
    g.character.x = bx;
    g.character.y = by;
  }, boardDir);
  await waitForFrames(page, 2);
  await expect
    .poll(async () =>
      page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.boat.canBoard)
    )
    .toBe(true);
  await page.keyboard.press('e');
  await expect
    .poll(async () =>
      page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.boat.occupied)
    )
    .toBe(true);
  const inBoatShadow = await page.evaluate(
    () => (window as unknown as { __game: GameDebugHandle }).__game.character.shadow.visible
  );
  expect(inBoatShadow).toBe(false);

  expect(session.errors).toEqual([]);
});

test('river slingshot requires Stone Skipping capsule, respects boat priority, and supports boat power-stroke', async ({
  page,
}) => {
  const session = await openGame(page);
  await enterMeadow(page);

  const boatPrompt = page.locator('.boat-prompt-btn');
  const skipPrompt = page.locator('.stone-skip-prompt-btn');

  // Walk to the riverbank clear of moored boats & lanterns so Stone Skipping capsule appears
  await page.keyboard.down('KeyA');
  await waitForFrames(page, 22);
  await page.keyboard.up('KeyA');
  await page.keyboard.down('KeyW');
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const g = (window as unknown as { __game: GameDebugHandle }).__game;
        return (
          !g.boat.canBoard &&
          !(g.fireflyMinigame?.nearLantern ?? false) &&
          Boolean(g.stoneSkipping?.canStart) &&
          !g.stoneSkipping?.active
        );
      })
    )
    .toBe(true);
  await page.keyboard.up('KeyW');

  await expect(boatPrompt).toHaveClass(/is-hidden/);
  await expect(skipPrompt).not.toHaveClass(/is-hidden/);
  await expect(skipPrompt).toContainText('Stone Skipping');

  const getVisibleRiverPoint = async () =>
    page.evaluate(() => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      for (const pt of g.world.river.center) {
        if (!g.world.mask.at(pt.x, pt.y)) continue;
        const sx = g.cam.viewW / 2 + (pt.x - g.cam.x) * g.cam.zoom;
        const sy = g.cam.viewH / 2 + (pt.y - g.cam.y) * g.cam.zoom;
        if (sx > 120 && sx < g.cam.viewW - 180 && sy > 100 && sy < g.cam.viewH - 100) {
          return {
            sx,
            sy,
            pullX: g.character.x > pt.x ? sx + 100 : sx - 100,
            pullY: sy + 18,
            camX: g.cam.x,
            camY: g.cam.y,
          };
        }
      }
      return null;
    });

  // Dragging directly on the river BEFORE activating Stone Skipping must NOT launch a pebble
  const riverBefore = await getVisibleRiverPoint();
  expect(riverBefore).not.toBeNull();
  await page.mouse.move(riverBefore!.sx, riverBefore!.sy);
  await page.mouse.down();
  await page.mouse.move(riverBefore!.pullX, riverBefore!.pullY, { steps: 8 });
  await page.mouse.up();
  await waitForFrames(page, 4);

  const skipsBeforeUnlock = await page.evaluate(
    () => (window as unknown as { __game: GameDebugHandle }).__game.riverLife?.totalSkipsLaunched ?? 0
  );
  expect(skipsBeforeUnlock).toBe(0);

  // Clicking the Stone Skipping capsule activates multi-throw mode and updates the label
  await skipPrompt.click();
  await expect
    .poll(async () =>
      page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.stoneSkipping?.active ?? false)
    )
    .toBe(true);
  await expect(skipPrompt).toContainText('Stop Skipping');

  // Dragging from river water toward the bank now launches multiple pebbles cleanly
  const riverStart = await getVisibleRiverPoint();
  expect(riverStart).not.toBeNull();
  for (let throwIdx = 1; throwIdx <= 2; throwIdx++) {
    await page.mouse.move(riverStart!.sx, riverStart!.sy);
    await page.mouse.down();
    await page.mouse.move(riverStart!.pullX, riverStart!.pullY, { steps: 8 });
    await page.mouse.up();

    await expect
      .poll(async () =>
        page.evaluate(
          () => (window as unknown as { __game: GameDebugHandle }).__game.riverLife?.totalSkipsLaunched ?? 0
        )
      )
      .toBeGreaterThanOrEqual(throwIdx);
  }

  // Ensure slingshot drag did not hijack into a large camera pan
  const camDrift = await page.evaluate(
    (s) => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      return Math.hypot(g.cam.x - s.camX, g.cam.y - s.camY);
    },
    riverStart!
  );
  expect(camDrift).toBeLessThan(8);

  // Clicking Stop Skipping exits Stone Skipping mode without throwing on subsequent drags
  await skipPrompt.click();
  await expect
    .poll(async () =>
      page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.stoneSkipping?.active ?? false)
    )
    .toBe(false);
  await expect(skipPrompt).toContainText('Stone Skipping');

  const skipsAfterExit = await page.evaluate(
    () => (window as unknown as { __game: GameDebugHandle }).__game.riverLife?.totalSkipsLaunched ?? 0
  );
  const riverAfterExit = await getVisibleRiverPoint();
  expect(riverAfterExit).not.toBeNull();
  await page.mouse.move(riverAfterExit!.sx, riverAfterExit!.sy);
  await page.mouse.down();
  await page.mouse.move(riverAfterExit!.pullX, riverAfterExit!.pullY, { steps: 8 });
  await page.mouse.up();
  await waitForFrames(page, 4);
  expect(
    await page.evaluate(
      () => (window as unknown as { __game: GameDebugHandle }).__game.riverLife?.totalSkipsLaunched ?? 0
    )
  ).toBe(skipsAfterExit);

  // Pressing E on desktop while Stone Skipping capsule is shown toggles Stone Skipping without waving,
  // and Esc exits Stone Skipping without opening the pause menu
  await page.keyboard.press('e');
  await expect
    .poll(async () =>
      page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.stoneSkipping?.active ?? false)
    )
    .toBe(true);
  expect((await readGameState(page)).charState).toBe('idle');

  await page.keyboard.press('Escape');
  await expect
    .poll(async () =>
      page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.stoneSkipping?.active ?? false)
    )
    .toBe(false);
  await expect(page.locator('.pause-menu')).toHaveClass(/is-hidden/);

  // Re-enter via E, then verify sitting ('c') automatically exits Stone Skipping
  await page.keyboard.press('e');
  await expect
    .poll(async () =>
      page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.stoneSkipping?.active ?? false)
    )
    .toBe(true);
  await page.keyboard.press('c');
  await expect.poll(async () => (await readGameState(page)).charState).toBe('sit');
  expect(
    await page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.stoneSkipping?.active ?? false)
  ).toBe(false);
  await page.keyboard.press('c');
  await expect.poll(async () => (await readGameState(page)).charState).toBe('idle');

  // Walk inland clear of river, boats & lanterns and verify E triggers Wave
  await page.keyboard.down('KeyD');
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const g = (window as unknown as { __game: GameDebugHandle }).__game;
        return (
          !g.boat.canBoard &&
          !(g.fireflyMinigame?.nearLantern ?? false) &&
          !(g.stoneSkipping?.canStart ?? false)
        );
      })
    )
    .toBe(true);
  await page.keyboard.up('KeyD');

  await expect(skipPrompt).toHaveClass(/is-hidden/);
  await page.keyboard.press('e');
  await expect.poll(async () => (await readGameState(page)).charState).toBe('wave');

  // Walk back down toward the moored boat; Enter Boat takes priority and hides Stone Skipping
  await page.keyboard.down('KeyS');
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const g = (window as unknown as { __game: GameDebugHandle }).__game;
        return g.boat.disembarkPt ? g.character.y >= g.boat.disembarkPt.y - 12 : false;
      })
    )
    .toBe(true);
  await page.keyboard.up('KeyS');
  await page.keyboard.down('KeyA');
  await expect
    .poll(async () =>
      page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.boat.canBoard)
    )
    .toBe(true);
  await page.keyboard.up('KeyA');

  await expect(boatPrompt).not.toHaveClass(/is-hidden/);
  await expect(skipPrompt).toHaveClass(/is-hidden/);

  await page.keyboard.press('e');
  await expect
    .poll(async () =>
      page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.boat.occupied)
    )
    .toBe(true);

  await page.keyboard.down('KeyA');
  await page.keyboard.press(' ');
  await waitForFrames(page, 14);
  await page.keyboard.up('KeyA');

  const boatState = await page.evaluate(() => {
    const g = (window as unknown as { __game: GameDebugHandle }).__game;
    return {
      occupied: g.boat.occupied,
      inWater: g.world.mask.at(g.boat.x, g.boat.y),
    };
  });
  expect(boatState.occupied).toBe(true);
  expect(boatState.inWater).toBe(true);

  // Cycle to evening & night to exercise river mist and night water reflections
  await page.keyboard.press('t');
  await page.keyboard.press('t');
  await waitForFrames(page, 8);
  await page.keyboard.press('t');
  await waitForFrames(page, 8);

  expect(session.errors).toEqual([]);
});

test.describe('Mosslight mobile touch UI', () => {
  test.use({ hasTouch: true, viewport: { width: 844, height: 390 } });

  test('renders icon-only phase-synced medallions and handles Hop, Wave, and Sit toggle', async ({ page }) => {
    const session = await openGame(page);

    // Mobile landscape starts on the "enter fullscreen" circle gate before showing MainMenu
    const fullscreenGate = page.locator('.fullscreen-gate');
    const gateBtn = fullscreenGate.getByRole('button', { name: 'enter fullscreen' });
    const mainMenu = page.locator('.main-menu');
    await expect(fullscreenGate).not.toHaveClass(/is-hidden/);
    await expect(gateBtn).toBeVisible();
    await expect(mainMenu).toHaveClass(/is-hidden/);
    await expect(gateBtn).toHaveCSS('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)');

    await page.evaluate(() => {
      const w = window as unknown as { __fsCalls?: number };
      w.__fsCalls = 0;
      const orig = document.documentElement.requestFullscreen?.bind(document.documentElement);
      document.documentElement.requestFullscreen = function (opts?: FullscreenOptions) {
        w.__fsCalls = (w.__fsCalls ?? 0) + 1;
        return orig ? orig(opts) : Promise.resolve();
      };
    });
    await gateBtn.tap();
    await expect(fullscreenGate).toHaveClass(/is-hidden/);
    await expect(mainMenu).not.toHaveClass(/is-hidden/);
    const gateFsCalls = await page.evaluate(() => (window as unknown as { __fsCalls?: number }).__fsCalls ?? 0);
    expect(gateFsCalls).toBeGreaterThanOrEqual(1);

    await enterMeadow(page);

    const touchControls = page.locator('.touch-controls');
    await page.evaluate(() => {
      window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
    });
    await expect(touchControls).not.toHaveClass(/is-hidden/);
    await expect(touchControls).toHaveAttribute('data-phase', 'morning');

    const hopBtn = touchControls.getByRole('button', { name: 'Hop' });
    const waveBtn = touchControls.getByRole('button', { name: 'Wave' });
    const sitBtn = touchControls.getByRole('button', { name: 'Sit' });

    await expect(hopBtn).toBeVisible();
    await expect(waveBtn).toBeVisible();
    await expect(sitBtn).toBeVisible();
    expect(await hopBtn.textContent()).toBe('');
    expect(await waveBtn.textContent()).toBe('');
    expect(await sitBtn.textContent()).toBe('');
    await expect(sitBtn).toHaveAttribute('aria-pressed', 'false');

    // Hop action lifts hopZ and returns cleanly to 0
    await hopBtn.dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true });
    await hopBtn.dispatchEvent('pointerup', { pointerType: 'touch', isPrimary: true });
    await expect.poll(async () => (await readGameState(page)).hopZ).toBeGreaterThan(5);
    await expect.poll(async () => (await readGameState(page)).hopZ).toBe(0);

    // Wave action enters wave emote
    await waveBtn.dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true });
    await waveBtn.dispatchEvent('pointerup', { pointerType: 'touch', isPrimary: true });
    await expect.poll(async () => (await readGameState(page)).charState).toBe('wave');

    // Sit toggles Chill Mode and syncs active button state
    await sitBtn.dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true });
    await sitBtn.dispatchEvent('pointerup', { pointerType: 'touch', isPrimary: true });
    await expect.poll(async () => (await readGameState(page)).charState).toBe('sit');
    await expect(sitBtn).toHaveClass(/is-active/);
    await expect(sitBtn).toHaveAttribute('aria-pressed', 'true');

    // Stand back up clears active state (wait 2 frames so prevSitKey resets after release)
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
    );
    await sitBtn.dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true });
    await sitBtn.dispatchEvent('pointerup', { pointerType: 'touch', isPrimary: true });
    await expect.poll(async () => (await readGameState(page)).charState).toBe('idle');
    await expect(sitBtn).not.toHaveClass(/is-active/);
    await expect(sitBtn).toHaveAttribute('aria-pressed', 'false');

    // Time-of-day cycling updates phase attribute on touch controls, boat prompt, and stone skipping prompt
    const boatPrompt = page.locator('.boat-prompt-btn');
    const stoneSkipPrompt = page.locator('.stone-skip-prompt-btn');
    for (const nextPhase of ['afternoon', 'evening', 'night', 'morning'] as const) {
      await page.keyboard.press('t');
      await expect(touchControls).toHaveAttribute('data-phase', nextPhase);
      await expect(boatPrompt).toHaveAttribute('data-phase', nextPhase);
      await expect(stoneSkipPrompt).toHaveAttribute('data-phase', nextPhase);
    }

    // Walking near the river bank reveals Enter Boat above the touch arc without overlap
    await page.keyboard.down('a');
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __game: GameDebugHandle }).__game.boat.canBoard)
      )
      .toBe(true);
    await page.keyboard.up('a');
    await expect(boatPrompt).not.toHaveClass(/is-hidden/);
    await expect(stoneSkipPrompt).toHaveClass(/is-hidden/);

    const [boatBox, waveBox] = await Promise.all([boatPrompt.boundingBox(), waveBtn.boundingBox()]);
    expect(boatBox).not.toBeNull();
    expect(waveBox).not.toBeNull();
    const overlapsHoriz = boatBox!.x < waveBox!.x + waveBox!.width && boatBox!.x + boatBox!.width > waveBox!.x;
    const overlapsVert = boatBox!.y < waveBox!.y + waveBox!.height && boatBox!.y + boatBox!.height > waveBox!.y;
    expect(overlapsHoriz && overlapsVert).toBe(false);

    // Stepping north along the river edge away from the boat reveals Stone Skipping cleanly
    await page.keyboard.down('w');
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const g = (window as unknown as { __game: GameDebugHandle }).__game;
          return !g.boat.canBoard && Boolean(g.stoneSkipping?.canStart);
        })
      )
      .toBe(true);
    await page.keyboard.up('w');
    await expect(boatPrompt).toHaveClass(/is-hidden/);
    await expect(stoneSkipPrompt).not.toHaveClass(/is-hidden/);
    await expect(stoneSkipPrompt).toContainText('Stone Skipping');
    await expect(stoneSkipPrompt.locator('.stone-skip-prompt-btn__key')).toBeHidden();

    // Tapping Stone Skipping toggles to Stop Skipping, and tapping again exits
    await stoneSkipPrompt.tap();
    await expect(stoneSkipPrompt).toContainText('Stop Skipping');
    await stoneSkipPrompt.tap();
    await expect(stoneSkipPrompt).toContainText('Stone Skipping');

    // Joystick and action buttons sit comfortably inward/upward from viewport edges without crowding settings
    const [padBox, hopBox, sitBox, settingsBox] = await Promise.all([
      page.locator('.touch-pad').boundingBox(),
      hopBtn.boundingBox(),
      sitBtn.boundingBox(),
      page.locator('.hud-settings-btn').boundingBox(),
    ]);
    expect(padBox).not.toBeNull();
    expect(hopBox).not.toBeNull();
    expect(sitBox).not.toBeNull();
    expect(settingsBox).not.toBeNull();
    expect(padBox!.x).toBeGreaterThanOrEqual(30);
    expect(844 - (hopBox!.x + hopBox!.width)).toBeGreaterThanOrEqual(30);
    expect(390 - (padBox!.y + padBox!.height)).toBeGreaterThanOrEqual(30);
    expect(390 - (hopBox!.y + hopBox!.height)).toBeGreaterThanOrEqual(30);
    expect(sitBox!.y).toBeGreaterThan(settingsBox!.y + settingsBox!.height + 80);

    // Verify uniform High renderer settings and clean touch tap styling (no blue tap highlight or focus box)
    const rendererInfo = await page.evaluate(() => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      return {
        resolution: g.app.renderer.resolution,
        expectedResolution: Math.min(window.devicePixelRatio || 1, 2),
        maxFPS: g.app.ticker.maxFPS,
      };
    });
    expect(rendererInfo.resolution).toBeCloseTo(rendererInfo.expectedResolution, 3);
    expect(rendererInfo.maxFPS).toBe(0);

    for (const btn of [hopBtn, waveBtn, sitBtn, boatPrompt, stoneSkipPrompt, page.locator('.hud-settings-btn')]) {
      await expect(btn).toHaveCSS('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)');
      await expect(btn).toHaveCSS('user-select', 'none');
    }

    const hudSettingsBtn = page.locator('.hud-settings-btn');
    await hudSettingsBtn.tap();
    const pauseMenu = page.locator('.pause-menu');
    await expect(pauseMenu).not.toHaveClass(/is-hidden/);
    await expect(hudSettingsBtn).toHaveCSS('outline-style', 'none');

    await pauseMenu.getByRole('button', { name: 'Settings' }).tap();
    const settingsMenu = page.locator('.settings-menu');
    await expect(settingsMenu).not.toHaveClass(/is-hidden/);
    await expect(settingsMenu).toHaveClass(/settings-menu--touch/);
    await expect(settingsMenu.getByRole('button', { name: 'Cycle graphics quality' })).toHaveCount(0);
    await expect(settingsMenu.locator('.settings-menu__cycle')).toHaveCount(0);

    // Back button is pinned at top-left without overlapping content and remains fixed while scrolling
    const backBtn = settingsMenu.getByRole('button', { name: 'Back' });
    const settingsContent = settingsMenu.locator('.settings-menu__content');
    const footstepsLabel = settingsMenu.locator('.settings-menu__label', { hasText: 'Footsteps' });
    const [backBeforeScroll, footstepsBox] = await Promise.all([
      backBtn.boundingBox(),
      footstepsLabel.boundingBox(),
    ]);
    expect(backBeforeScroll).not.toBeNull();
    expect(footstepsBox).not.toBeNull();
    expect(backBeforeScroll!.x).toBeLessThan(40);
    expect(backBeforeScroll!.y).toBeLessThan(40);
    expect(backBeforeScroll!.x + backBeforeScroll!.width).toBeLessThan(footstepsBox!.x);

    await settingsContent.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const backAfterScroll = await backBtn.boundingBox();
    expect(backAfterScroll).not.toBeNull();
    expect(backAfterScroll!.y).toBeCloseTo(backBeforeScroll!.y, 1);

    // Mobile controls guide omits self-explanatory Thumbpad / Right medallions and uses larger text
    const guideKeys = await settingsMenu.locator('.settings-menu__guide-key').allTextContents();
    expect(guideKeys).toEqual(['Double-tap Time Capsule', 'Tap', 'Drag', 'Pinch']);
    const guideFontSizes = await settingsMenu.evaluate(() => {
      const title = document.querySelector('.settings-menu__guide-title') as HTMLElement;
      const key = document.querySelector('.settings-menu__guide-key') as HTMLElement;
      const desc = document.querySelector('.settings-menu__guide-desc') as HTMLElement;
      return {
        titlePx: Number.parseFloat(getComputedStyle(title).fontSize),
        keyPx: Number.parseFloat(getComputedStyle(key).fontSize),
        descPx: Number.parseFloat(getComputedStyle(desc).fontSize),
      };
    });
    expect(guideFontSizes.titlePx).toBeGreaterThanOrEqual(18);
    expect(guideFontSizes.keyPx).toBeGreaterThanOrEqual(16);
    expect(guideFontSizes.descPx).toBeGreaterThanOrEqual(16);
    await expectSingleLineControlsGuide(settingsMenu);

    const footstepsBtn = settingsMenu.getByRole('button', { name: 'Toggle footsteps sound' });
    await footstepsBtn.tap();
    await expect(footstepsBtn).toHaveCSS('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)');
    await expect(footstepsBtn).toHaveCSS('outline-style', 'none');

    await backBtn.tap();
    await expect(settingsMenu).toHaveClass(/is-hidden/);
    await expect(pauseMenu).not.toHaveClass(/is-hidden/);

    expect(session.errors).toEqual([]);
  });

  test('covers fractional mobile viewport edges without exposing right or bottom lines', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      viewport: { width: 1000, height: 500 },
      deviceScaleFactor: 2.625,
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    try {
      await page.setContent(`
        <!doctype html>
        <html>
        <body style="margin:0;background:#000;">
          <iframe id="f" src="${baseURL}/" style="border:0;width:914.2857px;height:411.4286px;display:block;"></iframe>
        </body>
        </html>
      `);
      const frameEl = page.locator('#f');
      const frame = page.frameLocator('#f');
      await frame.locator('#boot.done').waitFor({ state: 'attached', timeout: 15_000 });
      await frame.locator('.fullscreen-gate__circle').click();
      await frame.locator('.main-menu .main-menu__start').click();

      const childFrame = page.frames().find((fr) => fr.url().includes(baseURL!));
      expect(childFrame).toBeTruthy();
      await childFrame!.evaluate(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
        document.documentElement.style.background = '#ff00ff';
        document.body.style.background = '#00ff00';
      });
      await waitForFrames(page, 4);

      const inlineStyle = await childFrame!.evaluate(() => {
        const c = document.getElementById('game')!;
        return { width: c.style.width, height: c.style.height };
      });
      expect(inlineStyle).toEqual({ width: '', height: '' });

      const shot = await frameEl.screenshot({ scale: 'device' });
      const b64 = shot.toString('base64');
      const edges = await page.evaluate(async (pngB64) => {
        const img = new Image();
        await new Promise<void>((res, rej) => {
          img.onload = () => res();
          img.onerror = () => rej(new Error('Failed to decode screenshot'));
          img.src = `data:image/png;base64,${pngB64}`;
        });
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        const px = (x: number, y: number): [number, number, number] => {
          const idx = (y * c.width + x) * 4;
          return [d[idx], d[idx + 1], d[idx + 2]];
        };
        return {
          right: px(c.width - 2, Math.floor(c.height / 2)),
          bottom: px(Math.floor(c.width / 2), c.height - 2),
        };
      }, b64);

      // No green/magenta HTML/body bleed along right or bottom edges
      expect(edges.right[1]).toBeLessThan(100);
      expect(edges.bottom[1]).toBeLessThan(100);
    } finally {
      await context.close();
    }
  });

  test('blocks vertical portrait orientation with rotate overlay and centers character once rotated to landscape', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const session = await openGame(page);
    const rotateOverlay = page.locator('.rotate-overlay');
    await expect(rotateOverlay).toBeVisible();
    await expect(rotateOverlay).toContainText('Rotate to landscape');
    await expect(rotateOverlay).toContainText('Mosslight is made for horizontal play');

    // Tapping the portrait rotate overlay attempts to enter fullscreen
    await page.evaluate(() => {
      const w = window as unknown as { __rotateFsCalls?: number };
      w.__rotateFsCalls = 0;
      const orig = document.documentElement.requestFullscreen?.bind(document.documentElement);
      document.documentElement.requestFullscreen = function (opts?: FullscreenOptions) {
        w.__rotateFsCalls = (w.__rotateFsCalls ?? 0) + 1;
        return orig ? orig(opts) : Promise.resolve();
      };
    });
    await rotateOverlay.tap();
    const rotateFsCalls = await page.evaluate(
      () => (window as unknown as { __rotateFsCalls?: number }).__rotateFsCalls ?? 0
    );
    expect(rotateFsCalls).toBeGreaterThanOrEqual(1);

    await page.setViewportSize({ width: 844, height: 390 });
    await page.evaluate(() => window.dispatchEvent(new Event('orientationchange')));
    await expect(rotateOverlay).toBeHidden();

    await enterMeadow(page);

    await expect
      .poll(async () =>
        page.evaluate(() => {
          const g = (window as unknown as { __game: GameDebugHandle }).__game;
          return { viewW: g.cam.viewW, viewH: g.cam.viewH };
        })
      )
      .toEqual({ viewW: 844, viewH: 390 });

    const metrics = await page.evaluate(() => {
      const g = (
        window as unknown as {
          __game: GameDebugHandle & {
            character: { sprite: { getBounds: () => { y: number; height: number } } };
          };
        }
      ).__game;
      const b = g.character.sprite.getBounds();
      return {
        camY: g.cam.y,
        charY: g.character.y,
        centerY: b.y + b.height / 2,
        feetY: b.y + b.height,
        screenCenterY: window.innerHeight / 2,
      };
    });

    expect(metrics.camY).toBeCloseTo(metrics.charY - 30, 1);
    expect(Math.abs(metrics.centerY - metrics.screenCenterY)).toBeLessThan(15);
    expect(metrics.feetY).toBeGreaterThan(metrics.screenCenterY + 25);
    expect(session.errors).toEqual([]);
  });

  test('supports multi-touch pinch-to-zoom within bounds, 2-to-1 pan, and Chill Mode lock', async ({
    page,
  }) => {
    const session = await openGame(page);
    await enterMeadow(page);

    const touchControls = page.locator('.touch-controls');
    const sitBtn = touchControls.getByRole('button', { name: 'Sit' });
    const cdp = await page.context().newCDPSession(page);

    const pinch = async (startHalfSpan: number, endHalfSpan: number, steps = 8) => {
      const cx = 422;
      const cy = 195;
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: cx - startHalfSpan, y: cy, id: 0 }],
      });
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [
          { x: cx - startHalfSpan, y: cy, id: 0 },
          { x: cx + startHalfSpan, y: cy, id: 1 },
        ],
      });
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const span = startHalfSpan + (endHalfSpan - startHalfSpan) * t;
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [
            { x: cx - span, y: cy, id: 0 },
            { x: cx + span, y: cy, id: 1 },
          ],
        });
        await waitForFrames(page, 1);
      }
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
      });
      await waitForFrames(page, 3);
    };

    const initial = await readGameState(page);
    expect(initial.camZoom).toBeCloseTo(1.5, 2);

    // Pinch out zooms in snappily within maxZoom = 2.0 and triggers no stray tap on the character
    await pinch(50, 140);
    await expect.poll(async () => (await readGameState(page)).camZoom).toBeGreaterThan(1.85);
    const zoomedIn = await readGameState(page);
    expect(zoomedIn.camZoom).toBeLessThanOrEqual(2.001);
    expect(zoomedIn.charState).toBe('idle');

    // Even a tiny (< 6px travel) two-finger touch on the bunny must not fall through as a tap
    await pinch(40, 42, 2);
    expect((await readGameState(page)).charState).toBe('idle');

    // Pinch in zooms out within minZoom = 1.3
    await pinch(150, 50);
    await expect.poll(async () => (await readGameState(page)).camZoom).toBeLessThan(1.38);
    const zoomedOut = await readGameState(page);
    expect(zoomedOut.camZoom).toBeGreaterThanOrEqual(1.299);
    expect(zoomedOut.charState).toBe('idle');

    // Pinch to an intermediate zoom (~1.6), then verify 2-to-1 finger release continues panning cleanly
    await pinch(60, 74, 4);
    const prePan = await readGameState(page);
    expect(prePan.camZoom).toBeGreaterThan(1.4);
    expect(prePan.camZoom).toBeLessThan(1.9);

    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [
        { x: 360, y: 195, id: 0 },
        { x: 480, y: 195, id: 1 },
      ],
    });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [
        { x: 355, y: 195, id: 0 },
        { x: 485, y: 195, id: 1 },
      ],
    });
    // Lift finger 0 while finger 1 remains pressed and drags left
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: 485, y: 195, id: 1 }],
    });
    for (let i = 1; i <= 5; i++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: 485 - i * 18, y: 195, id: 1 }],
      });
      await waitForFrames(page, 1);
    }
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await expect
      .poll(async () => {
        const afterPan = await readGameState(page);
        return Math.hypot(afterPan.camX - prePan.camX, afterPan.camY - prePan.camY);
      })
      .toBeGreaterThan(15);
    expect((await readGameState(page)).charState).toBe('idle');

    // Sitting locks zoom at maxZoom (2.0); pinching while seated stays locked, then restores on stand
    await waitForFrames(page, 8);
    const preSitZoom = (await readGameState(page)).camZoom;
    await sitBtn.dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true });
    await sitBtn.dispatchEvent('pointerup', { pointerType: 'touch', isPrimary: true });
    await expect.poll(async () => (await readGameState(page)).charState).toBe('sit');
    await expect.poll(async () => (await readGameState(page)).camZoom).toBeGreaterThan(1.95);

    await pinch(150, 50, 6);
    await waitForFrames(page, 6);
    expect((await readGameState(page)).camZoom).toBeGreaterThan(1.95);

    await sitBtn.dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true });
    await sitBtn.dispatchEvent('pointerup', { pointerType: 'touch', isPrimary: true });
    await expect.poll(async () => (await readGameState(page)).charState).toBe('idle');
    await expect
      .poll(async () => Math.abs((await readGameState(page)).camZoom - preSitZoom))
      .toBeLessThan(0.06);

    expect(session.errors).toEqual([]);
  });

  test('meadow and woods roaming animals spawn and update cleanly without errors', async ({ page }) => {
    const session = await openGame(page);
    await enterMeadow(page);

    const assertSpeciesSizeDiversity = (sizes: number[], expectedCount: number) => {
      expect(sizes.length).toBe(expectedCount);
      const min = Math.min(...sizes);
      const max = Math.max(...sizes);
      expect(min).toBeGreaterThanOrEqual(0.7);
      expect(max).toBeLessThanOrEqual(1.3);
      expect(max - min).toBeGreaterThan(0.2);
      expect(new Set(sizes).size).toBeGreaterThan(3);
    };

    const meadowSnapshot = await page.evaluate(() => {
      const game = (window as unknown as { __game?: GameDebugHandle }).__game;
      return game?.meadowAnimals ?? null;
    });

    expect(meadowSnapshot).not.toBeNull();
    expect(meadowSnapshot!.rabbits).toBeGreaterThan(0);
    expect(meadowSnapshot!.songbirds).toBeGreaterThan(0);
    expect(meadowSnapshot!.mice).toBeGreaterThan(0);
    expect(meadowSnapshot!.total).toBe(
      meadowSnapshot!.rabbits + meadowSnapshot!.songbirds + meadowSnapshot!.mice
    );
    expect(meadowSnapshot!.visible).toBeGreaterThan(0);
    assertSpeciesSizeDiversity(meadowSnapshot!.sizes.rabbit, meadowSnapshot!.rabbits);
    assertSpeciesSizeDiversity(meadowSnapshot!.sizes.songbird, meadowSnapshot!.songbirds);
    assertSpeciesSizeDiversity(meadowSnapshot!.sizes.mouse, meadowSnapshot!.mice);

    const woodsSnapshot = await page.evaluate(() => {
      const game = (window as unknown as { __game?: GameDebugHandle }).__game;
      return game?.woodsAnimals ?? null;
    });

    expect(woodsSnapshot).not.toBeNull();
    expect(woodsSnapshot!.squirrels).toBeGreaterThan(0);
    expect(woodsSnapshot!.hedgehogs).toBeGreaterThan(0);
    expect(woodsSnapshot!.total).toBe(woodsSnapshot!.squirrels + woodsSnapshot!.hedgehogs);
    assertSpeciesSizeDiversity(woodsSnapshot!.sizes.squirrel, woodsSnapshot!.squirrels);
    assertSpeciesSizeDiversity(woodsSnapshot!.sizes.hedgehog, woodsSnapshot!.hedgehogs);

    const marshSnapshot = await page.evaluate(() => {
      const game = (window as unknown as { __game?: GameDebugHandle }).__game;
      return game?.marshAnimals ?? null;
    });

    expect(marshSnapshot).not.toBeNull();
    expect(marshSnapshot!.ducks).toBeGreaterThan(0);
    expect(marshSnapshot!.turtles).toBeGreaterThan(0);
    expect(marshSnapshot!.total).toBe(marshSnapshot!.ducks + marshSnapshot!.turtles);
    assertSpeciesSizeDiversity(marshSnapshot!.sizes.duck, marshSnapshot!.ducks);
    assertSpeciesSizeDiversity(marshSnapshot!.sizes.turtle, marshSnapshot!.turtles);

    const scrublandSnapshot = await page.evaluate(() => {
      const game = (window as unknown as { __game?: GameDebugHandle }).__game;
      return game?.scrublandAnimals ?? null;
    });

    expect(scrublandSnapshot).not.toBeNull();
    expect(scrublandSnapshot!.lizards).toBeGreaterThan(0);
    expect(scrublandSnapshot!.total).toBe(scrublandSnapshot!.lizards);
    assertSpeciesSizeDiversity(scrublandSnapshot!.sizes.lizard, scrublandSnapshot!.lizards);

    // Wave, sit calmly, and move/hop to exercise critter Hybrid AI reactions
    await page.keyboard.press('e');
    await waitForFrames(page, 10);
    await page.keyboard.press('c');
    await waitForFrames(page, 15);
    await page.keyboard.press('c');
    await page.keyboard.press(' ');
    await waitForFrames(page, 10);
    await page.keyboard.down('KeyD');
    await waitForFrames(page, 15);
    await page.keyboard.up('KeyD');
    await waitForFrames(page, 10);

    const aiStats = await page.evaluate(() => {
      const game = (window as unknown as { __game?: GameDebugHandle }).__game;
      return game?.animalAiStats ?? null;
    });
    expect(aiStats).not.toBeNull();
    const sumIntentions = (counts: Record<string, number>) =>
      Object.values(counts).reduce((a, b) => a + b, 0);
    expect(sumIntentions(aiStats!.meadow.intentions)).toBe(meadowSnapshot!.total);
    expect(sumIntentions(aiStats!.woods.intentions)).toBe(woodsSnapshot!.total);
    expect(sumIntentions(aiStats!.marsh.intentions)).toBe(marshSnapshot!.total);
    expect(sumIntentions(aiStats!.scrubland.intentions)).toBe(scrublandSnapshot!.total);
    expect(aiStats!.meadow.avgHabituation).toBeGreaterThan(0);

    expect(session.errors).toEqual([]);
  });

  test('dirt paths align at junctions and bake all merged ends cleanly', async ({ page }) => {
    const session = await openGame(page);
    await enterMeadow(page);

    const report = await page.evaluate(async () => {
      const g = (window as unknown as { __game: GameDebugHandle }).__game;
      const paths = g.world.paths ?? [];
      const distToPolyline = (pt: { x: number; y: number }, poly: Array<{ x: number; y: number }>) => {
        let best = Infinity;
        for (let i = 0; i < poly.length - 1; i++) {
          const a = poly[i];
          const b = poly[i + 1];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy || 1;
          const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2));
          const d = Math.hypot(a.x + dx * t - pt.x, a.y + dy * t - pt.y);
          if (d < best) best = d;
        }
        return best;
      };

      const endpoints = paths.flatMap((p) => [p.points[0], p.points[p.points.length - 1]]);
      for (const pt of endpoints) {
        g.character.x = pt.x;
        g.character.y = pt.y;
        g.cam.x = pt.x;
        g.cam.y = pt.y;
        const hw = g.cam.viewW / (2 * g.cam.zoom);
        const hh = g.cam.viewH / (2 * g.cam.zoom);
        g.terrain.update({ left: pt.x - hw, right: pt.x + hw, top: pt.y - hh, bottom: pt.y + hh });
        await new Promise((r) => requestAnimationFrame(r));
      }

      return {
        pathCount: paths.length,
        westForkDist: paths.length >= 2 ? distToPolyline(paths[1].points[0], paths[0].points) : Infinity,
        eastForkDist: paths.length >= 4 ? distToPolyline(paths[3].points[0], paths[2].points) : Infinity,
        anyEndpointInWater: endpoints.some((pt) => g.world.mask.at(pt.x, pt.y)),
      };
    });

    expect(report.pathCount).toBe(4);
    expect(report.westForkDist).toBeLessThan(1);
    expect(report.eastForkDist).toBeLessThan(1);
    expect(report.anyEndpointInWater).toBe(false);
    expect(session.errors).toEqual([]);
  });
});
