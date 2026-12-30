import { Container, Graphics, Sprite, Text, Texture } from 'pixi.js';
import { getRadialGlowTexture } from './atmosphere.ts';
import { Rng, clamp, lerp } from './rng.ts';
import { isWalkable } from './world.ts';
import type { TimeLighting, TimePhase } from './timecycle.ts';
import type { Bounds, SpriteFrame, Vec2, World } from './types.ts';

export type FireflyTier = 'gold' | 'amber' | 'blue';
export type MinigameState = 'idle' | 'active' | 'needs_release' | 'releasing';
export type LanternPromptState = 'hidden' | 'start' | 'day_hint' | 'release';

export interface FireflyReleaseCameraDirective {
  x: number;
  y: number;
  zoom: number;
  blend: number;
  letterbox: number;
  glow: number;
  lanternX: number;
  lanternY: number;
}

export interface FireflyMinigameHooks {
  onStart?: () => void;
  onCatch?: (tier: FireflyTier, points: number) => void;
  onEnd?: (newBest: boolean, score: number, caughtCount: number) => void;
  onReleaseStart?: (count: number, hasRare: boolean, newBest: boolean) => void;
  onRelease?: (count: number, hasRare: boolean, newBest: boolean) => void;
}

export interface FireflyMinigameSnapshot {
  state: MinigameState;
  score: number;
  bestScore: number;
  caughtCount: number;
  timeLeft: number;
  duration: number;
  caughtByTier: Record<FireflyTier, number>;
  lastRoundScore: number;
  lastRoundNewBest: boolean;
  promptState: LanternPromptState;
  nearLantern: boolean;
  lantern: Vec2;
  lanterns: Vec2[];
  activeLanternIndex: number | null;
  nearestLanternIndex: number;
  activeFireflies: Array<{ x: number; y: number; tier: FireflyTier; points: number }>;
}

interface TierSpec {
  points: number;
  coreColor: number;
  haloColor: number;
  spriteTint: number;
  speedMin: number;
  speedMax: number;
  driftMin: number;
  driftMax: number;
  scale: number;
}

const TIER_SPECS: Record<FireflyTier, TierSpec> = {
  gold: {
    points: 1,
    coreColor: 0xfff2a6,
    haloColor: 0xf2c14e,
    spriteTint: 0xfff3b0,
    speedMin: 0.65,
    speedMax: 1.05,
    driftMin: 20,
    driftMax: 38,
    scale: 0.13,
  },
  amber: {
    points: 3,
    coreColor: 0xffb86c,
    haloColor: 0xeb7828,
    spriteTint: 0xffad5c,
    speedMin: 1.1,
    speedMax: 1.65,
    driftMin: 34,
    driftMax: 58,
    scale: 0.138,
  },
  blue: {
    points: 5,
    coreColor: 0xb6fbff,
    haloColor: 0x3ec8f0,
    spriteTint: 0x8ef5ff,
    speedMin: 1.65,
    speedMax: 2.35,
    driftMin: 48,
    driftMax: 82,
    scale: 0.145,
  },
};

interface CatchableFirefly {
  id: number;
  tier: FireflyTier;
  anchorX: number;
  anchorY: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  phase: number;
  speed: number;
  driftX: number;
  driftY: number;
  weaveFreq: number;
  flashPeriod: number;
  flashOffset: number;
  age: number;
}

interface BurstParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  radius: number;
  color: number;
}

interface ZipOrb {
  sx: number;
  sy: number;
  cx: number;
  cy: number;
  targetX: number;
  targetY: number;
  t: number;
  duration: number;
  coreColor: number;
  haloColor: number;
}

interface ReleasedFirefly {
  originX: number;
  originY: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  phase: number;
  age: number;
  life: number;
  maxLife: number;
  tier: FireflyTier;
  launchDuration: number;
  strandAngle: number;
  angularVel: number;
  targetRadius: number;
  targetRise: number;
  hoverX: number;
  hoverY: number;
  hoverHold: number;
  driftVx: number;
  driftVy: number;
  anchorShiftX: number;
  anchorShiftY: number;
  trail: Array<{ x: number; y: number }>;
  trailTimer: number;
}

interface ShockwaveRing {
  x: number;
  y: number;
  startRadius: number;
  maxRadius: number;
  life: number;
  maxLife: number;
  color: number;
  width: number;
}

interface ReleaseCinematic {
  node: LanternNode;
  elapsed: number;
  chargeEnd: number;
  bloomEnd: number;
  canopyEnd: number;
  duration: number;
  count: number;
  score: number;
  newBest: boolean;
  hasRare: boolean;
  tiers: FireflyTier[];
  bloomFired: boolean;
  crownFired: boolean;
  bannerSpawned: boolean;
  sparkTimer: number;
  lanternFlash: number;
}

interface FloatingPopup {
  text: Text;
  life: number;
  maxLife: number;
  vy: number;
  fadeIn?: number;
  popScale?: boolean;
  minYOffset?: number;
}

interface TrappedOrb {
  phase: number;
  speed: number;
  tier: FireflyTier;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

const BEST_SCORE_KEY = 'mosslight.fireflyBestScore';
const ROUND_DURATION = 60;
const TARGET_ACTIVE_FIREFLIES = 24;
const LANTERN_INTERACT_RADIUS = 82;
const CATCH_RADIUS = 64;
const LANTERN_GLASS_OFFSET_X = 22.6;
const LANTERN_GLASS_OFFSET_Y = -52.8;
const MIN_LANTERN_SPACING = 1100;

export function isEveningOrNight(phase: TimePhase): boolean {
  return phase === 'evening' || phase === 'night';
}

function loadBestScore(): number {
  try {
    const raw = window.localStorage.getItem(BEST_SCORE_KEY);
    if (!raw) return 0;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function saveBestScore(score: number): void {
  try {
    window.localStorage.setItem(BEST_SCORE_KEY, String(Math.max(0, Math.floor(score))));
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

function minDistanceToPath(world: World, x: number, y: number): number {
  if (!world.paths || world.paths.length === 0) return Infinity;
  let bestSq = Infinity;
  for (const path of world.paths) {
    for (const pt of path.points) {
      const dx = pt.x - x;
      const dy = pt.y - y;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestSq) bestSq = dSq;
    }
  }
  return Math.sqrt(bestSq);
}

function isLanternSpotClear(
  world: World,
  x: number,
  y: number,
  existing: readonly Vec2[],
  minSpacing: number
): boolean {
  const edgePad = 260;
  if (x < edgePad || y < edgePad || x > world.W - edgePad || y > world.H - edgePad) {
    return false;
  }
  if (!isWalkable(world, x, y)) return false;

  // Keep comfortable clearance from river water & boat banks
  const bankPad = 68;
  const bankDiag = bankPad * 0.72;
  if (
    world.mask.at(x + bankPad, y) ||
    world.mask.at(x - bankPad, y) ||
    world.mask.at(x, y + bankPad) ||
    world.mask.at(x, y - bankPad) ||
    world.mask.at(x + bankDiag, y + bankDiag) ||
    world.mask.at(x - bankDiag, y + bankDiag) ||
    world.mask.at(x + bankDiag, y - bankDiag) ||
    world.mask.at(x - bankDiag, y - bankDiag)
  ) {
    return false;
  }

  for (const e of existing) {
    if (Math.hypot(e.x - x, e.y - y) < minSpacing) return false;
  }

  // Keep clear of solid props and tree canopies hiding the post
  const nearby = world.solidGrid ? world.solidGrid.queryRadius(x, y, 96) : world.props;
  for (const p of nearby) {
    if (p.type === 'tree') {
      if (
        Math.hypot(p.x - x, p.y - y) < 64 ||
        (p.y > y && p.y - y < 90 && Math.abs(p.x - x) < 50)
      ) {
        return false;
      }
    } else if (p.type === 'stone' || p.type === 'stump') {
      if (Math.hypot(p.x - x, p.y - y) < 48) return false;
    }
  }

  // Avoid planting a lampstand dead-center on a dirt path
  if (minDistanceToPath(world, x, y) < 26) return false;

  return true;
}

function findPrimaryLanternSpot(world: World): Vec2 {
  const { start } = world;
  const radii = [132, 152, 174, 198, 112, 224];
  let best: Vec2 | null = null;
  let bestScore = -Infinity;

  for (const rad of radii) {
    for (let k = 0; k < 24; k++) {
      const ang = (k / 24) * Math.PI * 2;
      const x = Math.round(start.x + Math.cos(ang) * rad);
      const y = Math.round(start.y + Math.sin(ang) * rad);
      if (!isLanternSpotClear(world, x, y, [], 0)) continue;

      // Prefer a spot slightly north/east/west of start so the hanging lantern post stays unobstructed
      const score = -Math.abs(rad - 148) - (y > start.y ? 20 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = { x, y };
      }
    }
  }

  return best ?? { x: Math.round(start.x + 140), y: Math.round(start.y - 24) };
}

/**
 * Places meadow lantern stands across the entire world: one near the player's
 * starting clearing plus distant stands distributed across all 4x4 map sectors.
 */
export function findLanternSpots(world: World): Vec2[] {
  const spots: Vec2[] = [findPrimaryLanternSpot(world)];
  const sectorCoords = [850, 2480, 4120, 5750];
  const searchRadii = [0, 100, 210, 330, 460, 600, 740];

  for (const cy of sectorCoords) {
    for (const cx of sectorCoords) {
      let best: Vec2 | null = null;
      let bestScore = -Infinity;

      for (const rad of searchRadii) {
        const steps = rad === 0 ? 1 : 16;
        for (let k = 0; k < steps; k++) {
          const ang = (k / steps) * Math.PI * 2;
          const x = Math.round(cx + Math.cos(ang) * rad);
          const y = Math.round(cy + Math.sin(ang) * rad);
          if (!isLanternSpotClear(world, x, y, spots, MIN_LANTERN_SPACING)) continue;

          const pathDist = minDistanceToPath(world, x, y);
          const pathBonus = pathDist >= 32 && pathDist <= 170 ? 120 : 0;
          const score = pathBonus - rad;
          if (score > bestScore) {
            bestScore = score;
            best = { x, y };
          }
        }
        if (best) break;
      }

      if (best) {
        spots.push(best);
      }
    }
  }

  return spots;
}

interface LanternNode {
  index: number;
  x: number;
  y: number;
  glassX: number;
  glassY: number;
  sprite: Sprite;
  halo: Sprite;
  core: Sprite;
}

/**
 * Evening & Night Firefly Catching Minigame anchored across scattered meadow
 * lantern stands with a single unified score and best score. Players approach
 * any lantern, press E to start a 60-second round, walk near glowing fireflies
 * and press Space (hop) to catch them, then return to a lantern (at dawn or
 * after the round) and press E to release them before playing again.
 */
export class FireflyMinigame {
  readonly lanterns: Vec2[];
  private readonly world: World;
  private readonly hooks: FireflyMinigameHooks;
  private readonly rng = new Rng(9421);
  private readonly fireflyFrames: Texture[];

  // World-space display objects
  private readonly nodes: LanternNode[] = [];
  private readonly lanternRingGraphics: Graphics;
  private readonly ringGraphics: Graphics;
  private readonly glowLayer = new Container();
  private readonly bugSpriteLayer = new Container();
  private readonly particleGraphics = new Graphics();
  private readonly popupLayer = new Container();

  private readonly glowPool: Sprite[] = [];
  private readonly bugSprites: Sprite[] = [];

  private readonly bugs: CatchableFirefly[] = [];
  private readonly bursts: BurstParticle[] = [];
  private readonly zipOrbs: ZipOrb[] = [];
  private readonly released: ReleasedFirefly[] = [];
  private readonly shockwaves: ShockwaveRing[] = [];
  private readonly trappedOrbs: TrappedOrb[] = [];
  private readonly popups: FloatingPopup[] = [];

  private activeLantern: LanternNode | null = null;
  private nearestLantern: LanternNode;
  private state: MinigameState = 'idle';
  private releaseCinematic: ReleaseCinematic | null = null;
  private score = 0;
  private bestScore = loadBestScore();
  private caughtCount = 0;
  private caughtByTier: Record<FireflyTier, number> = { gold: 0, amber: 0, blue: 0 };
  private timeLeft = 0;
  private lastRoundScore = 0;
  private lastRoundNewBest = false;
  private nearLantern = false;
  private promptState: LanternPromptState = 'hidden';
  private nextBugId = 1;
  private respawnCooldown = 0;
  private hintPulse = 0;
  private lastViewH = 720;
  private lastBounds: Bounds = { left: 0, right: 1280, top: 0, bottom: 720 };

  constructor(
    world: World,
    lanternSprite: SpriteFrame,
    fireflyFrames: Texture[],
    propsContainer: Container,
    nightGlowContainer: Container,
    hooks: FireflyMinigameHooks = {}
  ) {
    this.world = world;
    this.fireflyFrames = fireflyFrames;
    this.hooks = hooks;
    this.lanterns = findLanternSpots(world);
    this.world.lanterns = this.lanterns;

    // Ground ring placed in propsContainer so the lantern base occludes the back arc
    this.lanternRingGraphics = new Graphics();
    propsContainer.addChild(this.lanternRingGraphics);

    // Luminous layers placed into nightGlowContainer (above PostProcessFilter)
    this.ringGraphics = new Graphics();
    this.glowLayer.addChild(this.ringGraphics);

    const glowTex = getRadialGlowTexture();
    const scaleX = lanternSprite.w / lanternSprite.texture.width;
    const scaleY = lanternSprite.h / lanternSprite.texture.height;

    this.lanterns.forEach((spot, index) => {
      const sprite = new Sprite(lanternSprite.texture);
      sprite.anchor.set(0.5, 1);
      sprite.scale.set(scaleX, scaleY);
      sprite.position.set(spot.x, spot.y + 6);
      sprite.zIndex = spot.y;
      propsContainer.addChild(sprite);

      const halo = new Sprite(glowTex);
      halo.anchor.set(0.5, 0.5);
      halo.blendMode = 'add';
      this.glowLayer.addChild(halo);

      const core = new Sprite(glowTex);
      core.anchor.set(0.5, 0.5);
      core.blendMode = 'add';
      this.glowLayer.addChild(core);

      this.nodes.push({
        index,
        x: spot.x,
        y: spot.y,
        glassX: spot.x + LANTERN_GLASS_OFFSET_X,
        glassY: spot.y + LANTERN_GLASS_OFFSET_Y,
        sprite,
        halo,
        core,
      });
    });

    this.nearestLantern = this.nodes[0];

    nightGlowContainer.addChild(this.glowLayer);
    nightGlowContainer.addChild(this.bugSpriteLayer);
    nightGlowContainer.addChild(this.particleGraphics);
    nightGlowContainer.addChild(this.popupLayer);
  }

  get lantern(): Vec2 {
    const target = this.activeLantern ?? this.nearestLantern;
    return { x: target.x, y: target.y };
  }

  private findNearestNode(x: number, y: number): { node: LanternNode; dist: number } {
    let best = this.nodes[0];
    let bestDist = Infinity;
    for (const node of this.nodes) {
      const d = Math.hypot(x - node.x, y - node.y);
      if (d < bestDist) {
        bestDist = d;
        best = node;
      }
    }
    return { node: best, dist: bestDist };
  }

  isNearLantern(x: number, y: number): boolean {
    return this.findNearestNode(x, y).dist <= LANTERN_INTERACT_RADIUS;
  }

  getPromptState(): LanternPromptState {
    return this.promptState;
  }

  getSnapshot(): FireflyMinigameSnapshot {
    return {
      state: this.state,
      score: this.score,
      bestScore: this.bestScore,
      caughtCount: this.caughtCount,
      timeLeft: this.timeLeft,
      duration: ROUND_DURATION,
      caughtByTier: { ...this.caughtByTier },
      lastRoundScore: this.lastRoundScore,
      lastRoundNewBest: this.lastRoundNewBest,
      promptState: this.promptState,
      nearLantern: this.nearLantern,
      lantern: this.lantern,
      lanterns: this.lanterns.map((l) => ({ ...l })),
      activeLanternIndex: this.activeLantern ? this.activeLantern.index : null,
      nearestLanternIndex: this.nearestLantern.index,
      activeFireflies: this.bugs.map((b) => ({
        x: b.x,
        y: b.y,
        tier: b.tier,
        points: TIER_SPECS[b.tier].points,
      })),
    };
  }

  /**
   * Handles player interaction (E key or prompt tap) near any lantern stand.
   * Returns true if the lantern consumed the interaction.
   */
  interact(phase: TimePhase, charX?: number, charY?: number): boolean {
    const target =
      charX !== undefined && charY !== undefined
        ? this.findNearestNode(charX, charY).node
        : this.nearestLantern;

    if (this.state === 'releasing') {
      this.skipReleaseCinematic();
      return true;
    }

    if (this.state === 'needs_release') {
      this.releaseAll(target);
      return true;
    }

    if (this.state === 'idle') {
      if (isEveningOrNight(phase)) {
        this.startRound(target);
      } else {
        this.hintPulse = 1.0;
      }
      return true;
    }

    return false;
  }

  /**
   * Attempts to catch any active fireflies within hop-catch proximity of the player.
   * Invoked when the player hops (Space).
   */
  tryCatchAt(charX: number, charY: number): number {
    if (this.state !== 'active') return 0;

    const targetY = charY - 20;
    let caughtNow = 0;

    for (let i = this.bugs.length - 1; i >= 0; i--) {
      const bug = this.bugs[i];
      if (Math.hypot(bug.x - charX, bug.y - targetY) > CATCH_RADIUS) continue;

      const spec = TIER_SPECS[bug.tier];
      this.bugs.splice(i, 1);

      this.caughtCount++;
      this.caughtByTier[bug.tier]++;
      this.score += spec.points;
      if (this.score > this.bestScore) {
        this.bestScore = this.score;
        saveBestScore(this.bestScore);
        this.lastRoundNewBest = true;
      }

      if (this.trappedOrbs.length < 16) {
        this.trappedOrbs.push({
          phase: this.rng.range(0, Math.PI * 2),
          speed: this.rng.range(1.6, 3.0),
          tier: bug.tier,
        });
      }

      this.spawnCatchEffects(bug.x, bug.y, bug.tier, spec);
      this.hooks.onCatch?.(bug.tier, spec.points);
      caughtNow++;
    }

    if (caughtNow > 0) {
      this.respawnCooldown = Math.min(this.respawnCooldown, 0.15);
    }
    return caughtNow;
  }

  update(
    dt: number,
    t: number,
    bounds: Bounds,
    lighting: TimeLighting,
    charX: number,
    charY: number,
    viewH?: number
  ): void {
    this.lastBounds = bounds;
    if (viewH && viewH > 0) {
      this.lastViewH = viewH;
    }
    const nearest = this.findNearestNode(charX, charY);
    this.nearestLantern = nearest.node;
    this.nearLantern = nearest.dist <= LANTERN_INTERACT_RADIUS;
    if (this.hintPulse > 0) {
      this.hintPulse = Math.max(0, this.hintPulse - dt * 1.8);
    }

    // Update prompt availability
    if (!this.nearLantern) {
      this.promptState = 'hidden';
    } else if (this.state === 'needs_release') {
      this.promptState = 'release';
    } else if (this.state === 'idle') {
      this.promptState = isEveningOrNight(lighting.phase) ? 'start' : 'day_hint';
    } else {
      this.promptState = 'hidden';
    }

    // Active round countdown & dawn check
    if (this.state === 'active') {
      this.timeLeft = Math.max(0, this.timeLeft - dt);
      if (this.timeLeft <= 0 || !isEveningOrNight(lighting.phase)) {
        this.finishRound();
      } else {
        this.respawnCooldown -= dt;
        if (this.bugs.length < TARGET_ACTIVE_FIREFLIES && this.respawnCooldown <= 0) {
          this.spawnCatchableFirefly(false);
          this.respawnCooldown = 0.25;
        }
      }
    } else if (this.state === 'releasing') {
      this.updateReleaseCinematic(dt);
    }

    this.updateBugs(dt, t);
    this.updateEffects(dt);
    this.render(t, bounds, lighting, charX, charY);
  }

  private getViewportMetrics(): { heightFrac: number; safeTopY: number } {
    const heightFrac = clamp((this.lastViewH - 320) / 340, 0, 1);
    const barCssPx = clamp(this.lastViewH * 0.036, 14, 34);
    const worldH = Math.max(1, this.lastBounds.bottom - this.lastBounds.top);
    const barWorldPx = (barCssPx / Math.max(1, this.lastViewH)) * worldH;
    const safeTopY = this.lastBounds.top + barWorldPx + 22;
    return { heightFrac, safeTopY };
  }

  /**
   * Returns active camera & post-process directives while the cinematic firefly
   * release is playing, or null when inactive.
   */
  getReleaseDirective(): FireflyReleaseCameraDirective | null {
    const c = this.releaseCinematic;
    if (!c) return null;

    const { node, elapsed, chargeEnd, bloomEnd, canopyEnd, duration } = c;
    const { heightFrac } = this.getViewportMetrics();
    const wideZoom = lerp(1.3, 1.36, heightFrac);
    const canopyCamOffset = lerp(52, 104, heightFrac);
    const driftCam = lerp(4, 14, heightFrac);
    const gx = node.glassX;
    const gy = node.glassY;

    let x = gx;
    let y = gy - 18;
    let zoom = 1.92;
    let blend = 1;
    let glow = 0;

    if (elapsed < chargeEnd) {
      const u = clamp(elapsed / chargeEnd, 0, 1);
      const s = smoothstep(0, 1, u);
      blend = smoothstep(0, Math.min(0.32, chargeEnd * 0.55), elapsed);
      x = gx - 4;
      y = lerp(gy - 8, gy - 20, s);
      zoom = lerp(1.66, 1.94, s);
      glow = s;
    } else if (elapsed < bloomEnd) {
      const u = clamp((elapsed - chargeEnd) / Math.max(0.01, bloomEnd - chargeEnd), 0, 1);
      const s = smoothstep(0, 1, u);
      y = lerp(gy - 20, gy - canopyCamOffset, s);
      zoom = lerp(1.94, wideZoom, s);
      glow = lerp(1.0, 0.72, s);
    } else if (elapsed < canopyEnd) {
      const u = clamp((elapsed - bloomEnd) / Math.max(0.01, canopyEnd - bloomEnd), 0, 1);
      y = gy - canopyCamOffset - u * driftCam;
      zoom = wideZoom;
      glow = lerp(0.72, 0.25, u);
    } else {
      const u = clamp((elapsed - canopyEnd) / Math.max(0.01, duration - canopyEnd), 0, 1);
      blend = 1 - smoothstep(0, 1, u);
      y = gy - canopyCamOffset - driftCam;
      zoom = wideZoom;
      glow = lerp(0.25, 0, u);
    }

    const letterboxIn = smoothstep(0, 0.34, elapsed);
    const letterboxOut = 1 - smoothstep(canopyEnd, duration, elapsed);
    const letterbox = Math.min(letterboxIn, letterboxOut);

    return {
      x,
      y,
      zoom,
      blend,
      letterbox,
      glow,
      lanternX: node.x,
      lanternY: node.y,
    };
  }

  /**
   * Allows skipping the release cinematic after the initial anticipation beat
   * while ensuring fireflies still bloom cleanly into the night.
   */
  skipReleaseCinematic(): boolean {
    const c = this.releaseCinematic;
    if (!c || c.elapsed < 0.35) return false;
    if (!c.bloomFired) {
      this.triggerSpiralBloom(c);
    }
    if (!c.bannerSpawned) {
      this.spawnReleaseBanner(c);
    }
    this.finishReleaseCinematic();
    return true;
  }

  private startRound(node: LanternNode): void {
    this.activeLantern = node;
    this.state = 'active';
    this.score = 0;
    this.caughtCount = 0;
    this.caughtByTier = { gold: 0, amber: 0, blue: 0 };
    this.timeLeft = ROUND_DURATION;
    this.lastRoundNewBest = false;
    this.trappedOrbs.length = 0;
    this.bugs.length = 0;
    this.respawnCooldown = 0;

    for (let i = 0; i < TARGET_ACTIVE_FIREFLIES; i++) {
      this.spawnCatchableFirefly(true);
    }
    this.hooks.onStart?.();
  }

  private finishRound(): void {
    this.timeLeft = 0;
    this.lastRoundScore = this.score;
    if (this.score > this.bestScore) {
      this.bestScore = this.score;
      saveBestScore(this.bestScore);
      this.lastRoundNewBest = true;
    }

    // Scatter any remaining wild minigame fireflies softly
    for (const bug of this.bugs) {
      const spec = TIER_SPECS[bug.tier];
      this.bursts.push({
        x: bug.x,
        y: bug.y,
        vx: this.rng.range(-18, 18),
        vy: this.rng.range(-28, -10),
        life: 0.55,
        maxLife: 0.55,
        radius: 3.2,
        color: spec.coreColor,
      });
    }
    this.bugs.length = 0;

    if (this.caughtCount > 0) {
      this.state = 'needs_release';
    } else {
      this.state = 'idle';
      this.activeLantern = null;
    }
    this.hooks.onEnd?.(this.lastRoundNewBest, this.score, this.caughtCount);
  }

  private releaseAll(node: LanternNode): void {
    const count = this.caughtCount;
    const score = this.lastRoundScore > 0 ? this.lastRoundScore : this.score;
    const newBest = this.lastRoundNewBest;
    const hasRare = this.caughtByTier.blue > 0 || this.caughtByTier.amber > 0;
    const compact = count <= 4 && !newBest;
    const visualCount = clamp(Math.max(count * 2, 12), 12, 46);

    const tiers: FireflyTier[] = [];
    for (let i = 0; i < this.caughtByTier.blue; i++) tiers.push('blue');
    for (let i = 0; i < this.caughtByTier.amber; i++) tiers.push('amber');
    while (tiers.length < visualCount) tiers.push('gold');

    // Keep trapped orbs swirling inside the glass during Beat 1 (charge),
    // while immediately resetting score/count and transitioning to releasing.
    if (this.trappedOrbs.length < 6) {
      while (this.trappedOrbs.length < 6) {
        this.trappedOrbs.push({
          phase: this.rng.range(0, Math.PI * 2),
          speed: this.rng.range(1.8, 3.2),
          tier: tiers[this.trappedOrbs.length % tiers.length],
        });
      }
    }

    const chargeEnd = compact ? 0.5 : 0.65;
    const bloomEnd = compact ? 1.4 : 1.85;
    const canopyEnd = compact ? 2.3 : 3.45;
    const duration = compact ? 2.85 : 4.15;

    this.releaseCinematic = {
      node,
      elapsed: 0,
      chargeEnd,
      bloomEnd,
      canopyEnd,
      duration,
      count,
      score,
      newBest,
      hasRare,
      tiers,
      bloomFired: false,
      crownFired: false,
      bannerSpawned: false,
      sparkTimer: 0,
      lanternFlash: 0,
    };

    // Soft inward charge shockwave around the lantern glass
    this.shockwaves.push({
      x: node.glassX,
      y: node.glassY,
      startRadius: 34,
      maxRadius: 8,
      life: chargeEnd,
      maxLife: chargeEnd,
      color: 0xfff3b8,
      width: 1.8,
    });

    this.activeLantern = node;
    this.caughtCount = 0;
    this.score = 0;
    this.caughtByTier = { gold: 0, amber: 0, blue: 0 };
    this.state = 'releasing';
    this.promptState = 'hidden';
    this.hooks.onReleaseStart?.(count, hasRare, newBest);
  }

  private updateReleaseCinematic(dt: number): void {
    const c = this.releaseCinematic;
    if (!c) {
      this.state = 'idle';
      return;
    }

    c.elapsed += dt;
    if (c.lanternFlash > 0) {
      c.lanternFlash = Math.max(0, c.lanternFlash - dt * 2.6);
    }

    // Beat 1: Subtle charging embers rising from the lantern glass
    if (!c.bloomFired && c.elapsed < c.chargeEnd) {
      c.sparkTimer -= dt;
      if (c.sparkTimer <= 0) {
        c.sparkTimer = 0.065;
        const ang = this.rng.range(0, Math.PI * 2);
        const rad = this.rng.range(4, 14);
        this.bursts.push({
          x: c.node.glassX + Math.cos(ang) * rad,
          y: c.node.glassY + Math.sin(ang) * rad * 0.6,
          vx: Math.cos(ang) * 8,
          vy: -this.rng.range(18, 42),
          life: 0.42,
          maxLife: 0.42,
          radius: 2.4,
          color: 0xfff5bd,
        });
      }
    }

    // Beat 2: Spiral eruption
    if (!c.bloomFired && c.elapsed >= c.chargeEnd) {
      this.triggerSpiralBloom(c);
    }

    // Beat 2b: Crown burst for big catches or a new personal best
    if (
      c.bloomFired &&
      !c.crownFired &&
      (c.newBest || c.count >= 12) &&
      c.elapsed >= c.chargeEnd + 0.34
    ) {
      c.crownFired = true;
      const { heightFrac } = this.getViewportMetrics();
      const cy = c.node.glassY - lerp(62, 102, heightFrac);
      this.shockwaves.push({
        x: c.node.glassX,
        y: cy,
        startRadius: 10,
        maxRadius: 128,
        life: 0.72,
        maxLife: 0.72,
        color: c.newBest ? 0xa4f9ff : 0xffe484,
        width: 2.2,
      });
      for (let i = 0; i < 20; i++) {
        const ang = (i / 20) * Math.PI * 2 + this.rng.range(-0.12, 0.12);
        const spd = this.rng.range(48, 125);
        this.bursts.push({
          x: c.node.glassX,
          y: cy,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd * 0.7 - 12,
          life: 0.8,
          maxLife: 0.8,
          radius: i % 3 === 0 ? 4.0 : 3.0,
          color: i % 2 === 0 ? 0xa4f9ff : 0xfff3ad,
        });
      }
    }

    // Beat 3: Floating celebration banner
    if (!c.bannerSpawned && c.elapsed >= c.chargeEnd + 0.55) {
      this.spawnReleaseBanner(c);
    }

    // Beat 4 complete: return control cleanly
    if (c.elapsed >= c.duration) {
      this.finishReleaseCinematic();
    }
  }

  private triggerSpiralBloom(c: ReleaseCinematic): void {
    c.bloomFired = true;
    c.lanternFlash = 1.0;
    this.trappedOrbs.length = 0;

    const gx = c.node.glassX;
    const gy = c.node.glassY;
    const total = c.tiers.length;
    const strands = 3;

    const { heightFrac } = this.getViewportMetrics();
    const riseScale = lerp(0.42, 1.0, heightFrac);

    for (let i = 0; i < total; i++) {
      const tier = c.tiers[i % c.tiers.length];
      const strand = i % strands;
      const strandFrac = Math.floor(i / strands) / Math.max(1, Math.ceil(total / strands));
      const strandAngle =
        (strand / strands) * Math.PI * 2 + strandFrac * 0.55 + this.rng.range(-0.46, 0.46);
      const angularDir = strand % 2 === 0 ? 1 : -1;
      const angularVel = angularDir * this.rng.range(4.0, 6.2);

      // Tier height bias: blue rare fireflies soar highest, amber mid, gold warm canopy
      const tierHeightBonus = tier === 'blue' ? 40 : tier === 'amber' ? 20 : 0;
      const targetRise = (this.rng.range(78, 182) + tierHeightBonus + strandFrac * 22) * riseScale;
      const targetRadius = this.rng.range(56, 188) + (tier === 'blue' ? 22 : 0);

      const canopyAng = strandAngle + angularDir * 1.45 + this.rng.range(-0.55, 0.55);
      const canopyRad = this.rng.range(48, 215);
      const hoverX = Math.cos(canopyAng) * canopyRad;
      const hoverY = -(targetRise + Math.sin(canopyAng) * 28 * riseScale);

      const launchDuration = this.rng.range(0.75, 1.25) + strandFrac * 0.22;
      const hoverHold = this.rng.range(1.15, 1.95);
      const life = launchDuration + hoverHold + this.rng.range(1.1, 1.75);

      this.released.push({
        originX: gx,
        originY: gy,
        x: gx,
        y: gy,
        vx: Math.cos(strandAngle) * 40,
        vy: -90,
        phase: this.rng.range(0, Math.PI * 2),
        age: 0,
        life,
        maxLife: life,
        tier,
        launchDuration,
        strandAngle,
        angularVel,
        targetRadius,
        targetRise,
        hoverX,
        hoverY,
        hoverHold,
        driftVx: Math.cos(canopyAng) * this.rng.range(18, 44),
        driftVy: -this.rng.range(24, 52),
        anchorShiftX: 0,
        anchorShiftY: 0,
        trail: [],
        trailTimer: 0,
      });
    }

    // Twin expanding shockwaves at the glass mouth
    this.shockwaves.push(
      {
        x: gx,
        y: gy,
        startRadius: 8,
        maxRadius: 96,
        life: 0.58,
        maxLife: 0.58,
        color: 0xfff8d6,
        width: 2.8,
      },
      {
        x: gx,
        y: gy,
        startRadius: 6,
        maxRadius: 148,
        life: 0.85,
        maxLife: 0.85,
        color: c.hasRare ? 0x9ef5ff : 0xffd166,
        width: 1.8,
      }
    );

    // Radiating burst sparks
    for (let i = 0; i < 24; i++) {
      const ang = (i / 24) * Math.PI * 2 + this.rng.range(-0.1, 0.1);
      const spd = this.rng.range(42, 118);
      this.bursts.push({
        x: gx,
        y: gy,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd * 0.72 - 28,
        life: 0.85,
        maxLife: 0.85,
        radius: i % 4 === 0 ? 4.2 : 3.2,
        color: i % 5 === 0 && c.hasRare ? 0xa4f9ff : 0xfff2a6,
      });
    }

    this.hooks.onRelease?.(c.count, c.hasRare, c.newBest);
  }

  private spawnReleaseBanner(c: ReleaseCinematic): void {
    c.bannerSpawned = true;
    const { heightFrac, safeTopY } = this.getViewportMetrics();
    const gx = c.node.glassX;
    const desiredY = c.node.glassY - lerp(156, 242, heightFrac);
    const gy = Math.max(desiredY, safeTopY + 4);
    const noun = c.count === 1 ? 'Firefly' : 'Fireflies';
    this.spawnPopup(gx, gy, `Released ${c.count} ${noun}!`, 0xfff4b8, {
      fontSize: 18,
      maxLife: 2.1,
      vy: -6,
      fadeIn: 0.25,
      popScale: true,
      minYOffset: 0,
    });
    if (c.newBest && c.score > 0) {
      this.spawnPopup(gx, gy + 23, `★ New Best · ${c.score} ★`, 0x9ef5ff, {
        fontSize: 14,
        maxLife: 2.1,
        vy: -6,
        fadeIn: 0.35,
        popScale: true,
        minYOffset: 23,
      });
    }
  }

  private finishReleaseCinematic(): void {
    this.releaseCinematic = null;
    this.activeLantern = null;
    this.state = 'idle';
  }

  private pickTier(): FireflyTier {
    const roll = this.rng.next();
    if (roll < 0.13) return 'blue';
    if (roll < 0.35) return 'amber';
    return 'gold';
  }

  private spawnCatchableFirefly(initialWave: boolean): void {
    const host = this.activeLantern ?? this.nearestLantern;
    const tier = this.pickTier();
    const spec = TIER_SPECS[tier];
    let ax = host.x;
    let ay = host.y;

    for (let attempt = 0; attempt < 24; attempt++) {
      const minDist = initialWave ? 65 : 120;
      const maxDist = 470;
      const dist = this.rng.range(minDist, maxDist);
      const ang = this.rng.range(0, Math.PI * 2);
      const cx = clamp(host.x + Math.cos(ang) * dist, 60, this.world.W - 60);
      const cy = clamp(host.y + Math.sin(ang) * dist * 0.85, 60, this.world.H - 60);
      if (this.world.mask.at(cx, cy)) continue;
      if (!isWalkable(this.world, cx, cy)) continue;
      ax = cx;
      ay = cy;
      break;
    }

    const phase = this.rng.range(0, Math.PI * 2);
    this.bugs.push({
      id: this.nextBugId++,
      tier,
      anchorX: ax,
      anchorY: ay,
      x: ax,
      y: ay,
      vx: 0,
      vy: 0,
      phase,
      speed: this.rng.range(spec.speedMin, spec.speedMax),
      driftX: this.rng.range(spec.driftMin, spec.driftMax),
      driftY: this.rng.range(spec.driftMin * 0.72, spec.driftMax * 0.72),
      weaveFreq: tier === 'blue' ? this.rng.range(1.6, 2.4) : this.rng.range(0.85, 1.35),
      flashPeriod: tier === 'blue' ? this.rng.range(1.8, 2.6) : this.rng.range(2.4, 3.8),
      flashOffset: this.rng.range(0, 4),
      age: 0,
    });
  }

  private spawnCatchEffects(x: number, y: number, tier: FireflyTier, spec: TierSpec): void {
    const target = this.activeLantern ?? this.nearestLantern;
    for (let i = 0; i < 9; i++) {
      const ang = (i / 9) * Math.PI * 2 + this.rng.range(-0.2, 0.2);
      const spd = this.rng.range(28, 72);
      this.bursts.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 14,
        life: 0.45,
        maxLife: 0.45,
        radius: tier === 'blue' ? 3.8 : 3.2,
        color: spec.coreColor,
      });
    }

    this.zipOrbs.push({
      sx: x,
      sy: y,
      cx: (x + target.glassX) * 0.5 + this.rng.range(-26, 26),
      cy: Math.min(y, target.glassY) - this.rng.range(48, 88),
      targetX: target.glassX,
      targetY: target.glassY,
      t: 0,
      duration: 0.42,
      coreColor: spec.coreColor,
      haloColor: spec.haloColor,
    });

    this.spawnPopup(x, y - 16, `+${spec.points}`, spec.coreColor);
  }

  private spawnPopup(
    x: number,
    y: number,
    label: string,
    color: number,
    opts?: {
      fontSize?: number;
      maxLife?: number;
      vy?: number;
      fadeIn?: number;
      popScale?: boolean;
      minYOffset?: number;
    }
  ): void {
    const maxLife = opts?.maxLife ?? 0.85;
    const text = new Text({
      text: label,
      style: {
        fontFamily: "'Iosevka Charon Mono', ui-monospace, monospace",
        fontSize: opts?.fontSize ?? 15,
        fontWeight: '700',
        fill: color,
        stroke: { color: 0x1b1914, width: 3.5 },
      },
    });
    text.anchor.set(0.5, 0.5);
    text.position.set(x, y);
    if (opts?.fadeIn) {
      text.alpha = 0;
    }
    this.popupLayer.addChild(text);
    this.popups.push({
      text,
      life: maxLife,
      maxLife,
      vy: opts?.vy ?? -34,
      fadeIn: opts?.fadeIn,
      popScale: opts?.popScale,
      minYOffset: opts?.minYOffset,
    });
  }

  private updateBugs(dt: number, t: number): void {
    for (const bug of this.bugs) {
      bug.age += dt;
      const px = bug.x;
      const py = bug.y;
      const omega = bug.speed;
      const wobble = bug.tier === 'blue' ? Math.sin(t * 3.1 + bug.phase * 2) * 14 : 0;
      bug.x = bug.anchorX + Math.sin(t * omega + bug.phase) * bug.driftX + wobble;
      bug.y =
        bug.anchorY -
        18 +
        Math.cos(t * omega * bug.weaveFreq + bug.phase * 1.3) * bug.driftY;
      if (dt > 0) {
        bug.vx = (bug.x - px) / dt;
        bug.vy = (bug.y - py) / dt;
      }
    }
  }

  private updateEffects(dt: number): void {
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const p = this.bursts[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.bursts.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= Math.exp(-dt * 4.5);
      p.vy *= Math.exp(-dt * 4.5);
    }

    for (let i = this.zipOrbs.length - 1; i >= 0; i--) {
      const z = this.zipOrbs[i];
      z.t += dt / z.duration;
      if (z.t >= 1) {
        this.zipOrbs.splice(i, 1);
      }
    }

    for (let i = this.released.length - 1; i >= 0; i--) {
      const r = this.released[i];
      r.life -= dt;
      if (r.life <= 0) {
        this.released.splice(i, 1);
        continue;
      }

      const prevX = r.x;
      const prevY = r.y;
      r.age += dt;

      if (r.age <= r.launchDuration) {
        const u = clamp(r.age / r.launchDuration, 0, 1);
        const easeOut = 1 - Math.pow(1 - u, 2.5);
        const ang = r.strandAngle + r.angularVel * r.age;
        const rad = r.targetRadius * Math.pow(u, 0.72);
        const rise = r.targetRise * easeOut;

        const hx = r.originX + Math.cos(ang) * rad;
        const hy = r.originY - rise + Math.sin(ang) * rad * 0.28;
        const cx = r.originX + r.hoverX;
        const cy = r.originY + r.hoverY;
        const canopyMix = smoothstep(0.45, 1.0, u);

        r.x = lerp(hx, cx, canopyMix);
        r.y = lerp(hy, cy, canopyMix);
      } else {
        const hoverAge = r.age - r.launchDuration;
        const driftBlend = smoothstep(r.hoverHold, r.hoverHold + 0.95, hoverAge);
        r.anchorShiftX += r.driftVx * driftBlend * dt;
        r.anchorShiftY += r.driftVy * driftBlend * dt;
        const bobX = Math.sin(hoverAge * 1.7 + r.phase) * 14;
        const bobY = Math.cos(hoverAge * 1.35 + r.phase * 1.3) * 8;
        r.x = r.originX + r.hoverX + bobX + r.anchorShiftX;
        r.y = r.originY + r.hoverY + bobY + r.anchorShiftY;
      }

      if (dt > 0) {
        r.vx = (r.x - prevX) / dt;
        r.vy = (r.y - prevY) / dt;
      }

      // Record luminous motion trail during spiral launch & early hover
      r.trailTimer -= dt;
      if (r.trailTimer <= 0) {
        r.trailTimer = 0.028;
        if (r.age <= r.launchDuration + 0.55) {
          r.trail.push({ x: r.x, y: r.y });
          if (r.trail.length > 8) r.trail.shift();
        } else if (r.trail.length > 0) {
          r.trail.shift();
        }
      }
    }

    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const s = this.shockwaves[i];
      s.life -= dt;
      if (s.life <= 0) {
        this.shockwaves.splice(i, 1);
      }
    }

    const { safeTopY } = this.getViewportMetrics();
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.popupLayer.removeChild(p.text);
        p.text.destroy();
        this.popups.splice(i, 1);
        continue;
      }
      p.text.y += p.vy * dt;
      p.vy *= Math.exp(-dt * 2.2);
      if (p.popScale) {
        const minY = safeTopY + (p.minYOffset ?? 0);
        if (p.text.y < minY) {
          p.text.y = minY;
        }
      }
      const elapsed = p.maxLife - p.life;
      const inAlpha = p.fadeIn ? clamp(elapsed / p.fadeIn, 0, 1) : 1;
      const outAlpha = clamp(p.life / 0.45, 0, 1);
      p.text.alpha = Math.min(inAlpha, outAlpha);
      if (p.popScale) {
        const popT = clamp(elapsed / 0.28, 0, 1);
        const s = 0.8 + 0.2 * (1 - Math.pow(1 - popT, 3));
        p.text.scale.set(s, s);
      }
    }
  }

  private placeGlow(
    idx: number,
    x: number,
    y: number,
    radius: number,
    tint: number,
    alpha: number
  ): number {
    if (alpha <= 0.005 || radius <= 0.2) return idx;
    const tex = getRadialGlowTexture();
    let sp = this.glowPool[idx];
    if (!sp) {
      sp = new Sprite(tex);
      sp.anchor.set(0.5, 0.5);
      sp.blendMode = 'add';
      this.glowLayer.addChild(sp);
      this.glowPool.push(sp);
    }
    sp.visible = true;
    sp.position.set(x, y);
    const s = (radius * 2) / tex.width;
    sp.scale.set(s, s);
    sp.tint = tint;
    sp.alpha = clamp(alpha, 0, 1);
    return idx + 1;
  }

  private render(
    t: number,
    bounds: Bounds,
    lighting: TimeLighting,
    charX: number,
    charY: number
  ): void {
    const glowTex = getRadialGlowTexture();
    const fillRatio = clamp(this.caughtCount / 16, 0, 1);
    const nightWeight = isEveningOrNight(lighting.phase) ? 0.55 + 0.45 * lighting.fireflyFactor : 0.25;
    const pilotGlow = isEveningOrNight(lighting.phase) ? 0.32 : 0.08;
    const pulse = 1 + 0.06 * Math.sin(t * 2.6);

    const dominantTint =
      this.caughtByTier.blue >= 3 && this.caughtByTier.blue >= this.caughtByTier.amber
        ? 0x9ef5ff
        : this.caughtByTier.amber > 2
          ? 0xffbd66
          : 0xffe484;

    const cullPad = 180;
    for (const node of this.nodes) {
      const inView =
        node.x >= bounds.left - cullPad &&
        node.x <= bounds.right + cullPad &&
        node.y >= bounds.top - cullPad &&
        node.y <= bounds.bottom + cullPad;
      node.sprite.visible = inView;
      if (!inView) {
        node.halo.visible = false;
        node.core.visible = false;
        continue;
      }

      const isActiveFilled = node === this.activeLantern && this.caughtCount > 0;
      const isChargingRelease =
        this.releaseCinematic?.node === node && !this.releaseCinematic.bloomFired;
      const chargeProg = isChargingRelease
        ? clamp(this.releaseCinematic!.elapsed / this.releaseCinematic!.chargeEnd, 0, 1)
        : 0;
      const flashBoost =
        this.releaseCinematic?.node === node ? this.releaseCinematic.lanternFlash : 0;

      const nodeFill = isActiveFilled ? fillRatio : isChargingRelease ? Math.max(fillRatio, 0.75) : 0;
      const baseGlow = isActiveFilled || isChargingRelease ? 0.62 + 0.38 * nodeFill : pilotGlow;
      const chargeHaloMult = isChargingRelease ? 1 + 0.92 * chargeProg * chargeProg : 1;
      const haloRadius =
        ((38 + 86 * nodeFill + (isActiveFilled && this.state === 'needs_release' ? 12 : 0)) *
          pulse *
          chargeHaloMult) +
        flashBoost * 115;
      const haloScale = (haloRadius * 2) / glowTex.width;

      node.halo.visible = baseGlow > 0.02 || flashBoost > 0.01;
      node.halo.position.set(node.glassX, node.glassY);
      node.halo.scale.set(haloScale, haloScale);
      node.halo.tint = isChargingRelease || flashBoost > 0.1 ? 0xfff7cc : isActiveFilled ? dominantTint : 0xffe484;
      node.halo.alpha = clamp(
        baseGlow * (0.55 + 0.35 * nightWeight) + chargeProg * 0.25 + flashBoost * 0.45,
        0,
        0.98
      );

      const coreRadius =
        (13 + 17 * nodeFill) * pulse * (1 + chargeProg * 0.75) + flashBoost * 36;
      const coreScale = (coreRadius * 2) / glowTex.width;
      node.core.visible = baseGlow > 0.02 || flashBoost > 0.01;
      node.core.position.set(node.glassX, node.glassY);
      node.core.scale.set(coreScale, coreScale);
      node.core.tint = 0xfffce0;
      node.core.alpha = clamp(0.45 + 0.52 * nodeFill + chargeProg * 0.3 + flashBoost * 0.4, 0, 1);
    }

    // 2. Interactive ground ring, shockwave pulses & catch-proximity target rings
    this.lanternRingGraphics.clear();
    this.ringGraphics.clear();
    for (const sw of this.shockwaves) {
      const p = 1 - clamp(sw.life / sw.maxLife, 0, 1);
      const ease = 1 - Math.pow(1 - p, 2.2);
      const rad = lerp(sw.startRadius, sw.maxRadius, ease);
      const alpha = sw.startRadius > sw.maxRadius ? 0.25 + 0.6 * p : (1 - p) * 0.82;
      this.ringGraphics
        .circle(sw.x, sw.y, rad)
        .stroke({ color: sw.color, width: sw.width * (1 - p * 0.45), alpha });
    }
    if (this.nearLantern && this.state !== 'active' && this.state !== 'releasing') {
      const ringAlpha =
        this.state === 'needs_release'
          ? 0.78 + 0.18 * Math.sin(t * 4)
          : isEveningOrNight(lighting.phase)
            ? 0.7 + 0.18 * Math.sin(t * 3)
            : 0.34 + 0.28 * this.hintPulse;
      const ringColor =
        this.state === 'needs_release'
          ? 0xfff9cc
          : isEveningOrNight(lighting.phase)
            ? 0xfff5b0
            : 0xf0e8ce;
      const rx = 33;
      const ry = 14;
      const cx = this.nearestLantern.x - 1.5;
      const cy = this.nearestLantern.y - 4;
      this.lanternRingGraphics.zIndex = this.nearestLantern.y - 0.5;
      this.lanternRingGraphics
        .ellipse(cx, cy, rx, ry)
        .stroke({ color: ringColor, width: 2.2, alpha: ringAlpha });
    }

    // Hide pooled sprites before rendering current frame
    for (const sp of this.glowPool) sp.visible = false;
    for (const sp of this.bugSprites) sp.visible = false;

    let glowIdx = 0;
    let spriteIdx = 0;

    // 3. Draw trapped fireflies bobbing or swirling in a vortex inside the active lantern glass
    const trappedHost = this.activeLantern;
    if (trappedHost && trappedHost.sprite.visible) {
      const charging = this.releaseCinematic?.node === trappedHost && !this.releaseCinematic.bloomFired;
      const chargeP = charging
        ? clamp(this.releaseCinematic!.elapsed / this.releaseCinematic!.chargeEnd, 0, 1)
        : 0;
      const swirlMult = charging ? 1 + chargeP * 4.8 : 1;
      const radX = charging ? lerp(4.2, 1.4, chargeP * chargeP) : 3.6;
      const radY = charging ? lerp(4.6, 1.6, chargeP * chargeP) : 4.4;
      for (const orb of this.trappedOrbs) {
        const ang = t * orb.speed * swirlMult + orb.phase;
        const ox = trappedHost.glassX + Math.sin(ang) * radX;
        const oy = trappedHost.glassY + Math.cos(ang * 1.2) * radY;
        const spec = TIER_SPECS[orb.tier];
        glowIdx = this.placeGlow(glowIdx, ox, oy, charging ? 6.5 + chargeP * 2.5 : 5.5, spec.coreColor, 0.92);
      }
    }

    // 4. Render active catchable fireflies
    const targetY = charY - 20;
    for (const bug of this.bugs) {
      if (
        bug.x < bounds.left - 48 ||
        bug.x > bounds.right + 48 ||
        bug.y < bounds.top - 48 ||
        bug.y > bounds.bottom + 48
      ) {
        continue;
      }

      const spec = TIER_SPECS[bug.tier];
      const spawnIn = clamp(bug.age / 0.35, 0, 1);
      const cycle = ((t + bug.flashOffset) % bug.flashPeriod) / bug.flashPeriod;
      const flash =
        cycle < 0.22
          ? Math.sin((cycle / 0.22) * (Math.PI * 0.5))
          : cycle < 0.65
            ? 0.45 + 0.55 * Math.cos(((cycle - 0.22) / 0.43) * (Math.PI * 0.5))
            : 0.38 + 0.1 * Math.sin(t * 2.4 + bug.phase);

      const inCatchRange = Math.hypot(bug.x - charX, bug.y - targetY) <= CATCH_RADIUS;
      if (inCatchRange) {
        const ringPulse = 1 + 0.12 * Math.sin(t * 8);
        this.ringGraphics
          .circle(bug.x, bug.y, 14 * ringPulse)
          .stroke({ color: spec.coreColor, width: 2, alpha: 0.72 * spawnIn });
      }

      const dir = bug.vx > 0 ? -1 : 1;
      const tailX = bug.x - dir * 3;
      const tailY = bug.y - 1;
      const haloR = (bug.tier === 'blue' ? 25 : bug.tier === 'amber' ? 22 : 19) * (inCatchRange ? 1.25 : 1);
      glowIdx = this.placeGlow(glowIdx, tailX, tailY, haloR, spec.haloColor, 0.52 * flash * spawnIn);
      glowIdx = this.placeGlow(glowIdx, tailX, tailY, 8.5, spec.coreColor, 0.78 * flash * spawnIn);

      if (this.fireflyFrames.length > 0) {
        let sp = this.bugSprites[spriteIdx];
        if (!sp) {
          sp = new Sprite(this.fireflyFrames[0]);
          sp.anchor.set(0.5, 0.5);
          this.bugSpriteLayer.addChild(sp);
          this.bugSprites.push(sp);
        }
        spriteIdx++;
        const frameIdx = Math.floor((t * 16 + bug.phase * 3) % this.fireflyFrames.length);
        sp.texture = this.fireflyFrames[frameIdx];
        sp.visible = true;
        sp.tint = spec.spriteTint;
        sp.position.set(bug.x, bug.y + Math.sin(t * 12 + bug.phase) * 1.5);
        sp.scale.set(spec.scale * dir, spec.scale);
        sp.rotation = clamp(bug.vy / 55, -0.32, 0.32) * dir + Math.sin(t * 14 + bug.phase) * 0.06;
        sp.alpha = clamp((0.6 + 0.4 * flash) * spawnIn, 0, 1);
      }
    }

    // 5. Render zipping orbs flying from catch spot to lantern
    for (const z of this.zipOrbs) {
      const u = clamp(z.t, 0, 1);
      const inv = 1 - u;
      const zx = inv * inv * z.sx + 2 * inv * u * z.cx + u * u * z.targetX;
      const zy = inv * inv * z.sy + 2 * inv * u * z.cy + u * u * z.targetY;
      glowIdx = this.placeGlow(glowIdx, zx, zy, 18, z.haloColor, 0.7);
      glowIdx = this.placeGlow(glowIdx, zx, zy, 7, z.coreColor, 0.95);
    }

    // 6. Render released fireflies with luminous comet trails & twinkling canopy hover
    for (const r of this.released) {
      const spec = TIER_SPECS[r.tier];
      const fadeIn = clamp(r.age / 0.14, 0, 1);
      const fadeOut = clamp(r.life / 0.95, 0, 1);
      const fade = Math.min(fadeIn, fadeOut);
      const twinkle =
        r.age > r.launchDuration
          ? 0.65 + 0.35 * Math.sin(t * 4.6 + r.phase * 2.1)
          : 0.9 + 0.1 * Math.sin(t * 10 + r.phase);

      // Draw tapered glowing ribbon trail during launch & early hover
      for (let ti = 0; ti < r.trail.length; ti++) {
        const pt = r.trail[ti];
        const frac = (ti + 1) / (r.trail.length + 1);
        glowIdx = this.placeGlow(
          glowIdx,
          pt.x,
          pt.y,
          3.2 + frac * 7.5,
          spec.haloColor,
          0.32 * frac * fade
        );
      }

      const haloR = r.tier === 'blue' ? 26 : r.tier === 'amber' ? 23 : 21;
      glowIdx = this.placeGlow(glowIdx, r.x, r.y, haloR, spec.haloColor, 0.62 * fade * twinkle);
      glowIdx = this.placeGlow(glowIdx, r.x, r.y, 8.5, spec.coreColor, 0.92 * fade * twinkle);

      if (this.fireflyFrames.length > 0) {
        let sp = this.bugSprites[spriteIdx];
        if (!sp) {
          sp = new Sprite(this.fireflyFrames[0]);
          sp.anchor.set(0.5, 0.5);
          this.bugSpriteLayer.addChild(sp);
          this.bugSprites.push(sp);
        }
        spriteIdx++;
        const frameIdx = Math.floor((t * 18 + r.phase * 3) % this.fireflyFrames.length);
        sp.texture = this.fireflyFrames[frameIdx];
        sp.visible = true;
        sp.tint = spec.spriteTint;
        const dir = r.vx > 0 ? -1 : 1;
        sp.position.set(r.x, r.y);
        sp.scale.set(spec.scale * 1.06 * dir, spec.scale * 1.06);
        sp.rotation = clamp(r.vy / 85, -0.35, 0.35) * dir;
        sp.alpha = clamp(fade * (0.7 + 0.3 * twinkle), 0, 1);
      }
    }

    // 7. Burst sparkles
    this.particleGraphics.clear();
    for (const p of this.bursts) {
      const alpha = clamp(p.life / p.maxLife, 0, 1);
      this.particleGraphics
        .circle(p.x, p.y, p.radius * (0.5 + 0.5 * alpha))
        .fill({ color: p.color, alpha: alpha * 0.9 });
    }
  }
}
