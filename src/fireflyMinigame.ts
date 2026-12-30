import { Container, Graphics, Sprite, Text, Texture } from 'pixi.js';
import { getRadialGlowTexture } from './atmosphere.ts';
import { Rng, clamp } from './rng.ts';
import { isWalkable } from './world.ts';
import type { TimeLighting, TimePhase } from './timecycle.ts';
import type { Bounds, SpriteFrame, Vec2, World } from './types.ts';

export type FireflyTier = 'gold' | 'amber' | 'blue';
export type MinigameState = 'idle' | 'active' | 'needs_release';
export type LanternPromptState = 'hidden' | 'start' | 'day_hint' | 'release';

export interface FireflyMinigameHooks {
  onStart?: () => void;
  onCatch?: (tier: FireflyTier, points: number) => void;
  onEnd?: (newBest: boolean, score: number, caughtCount: number) => void;
  onRelease?: (count: number) => void;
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
  x: number;
  y: number;
  vx: number;
  vy: number;
  phase: number;
  life: number;
  maxLife: number;
  tier: FireflyTier;
}

interface FloatingPopup {
  text: Text;
  life: number;
  maxLife: number;
  vy: number;
}

interface TrappedOrb {
  phase: number;
  speed: number;
  tier: FireflyTier;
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
  private readonly trappedOrbs: TrappedOrb[] = [];
  private readonly popups: FloatingPopup[] = [];

  private activeLantern: LanternNode | null = null;
  private nearestLantern: LanternNode;
  private state: MinigameState = 'idle';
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
    charY: number
  ): void {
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
    }

    this.updateBugs(dt, t);
    this.updateEffects(dt);
    this.render(t, bounds, lighting, charX, charY);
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
    const gx = node.glassX;
    const gy = node.glassY;
    const visualCount = clamp(count, 6, 36);

    const tiers: FireflyTier[] = [];
    for (let i = 0; i < this.caughtByTier.blue; i++) tiers.push('blue');
    for (let i = 0; i < this.caughtByTier.amber; i++) tiers.push('amber');
    while (tiers.length < visualCount) tiers.push('gold');

    for (let i = 0; i < visualCount; i++) {
      const tier = tiers[i % tiers.length];
      const ang = (i / visualCount) * Math.PI * 2 + this.rng.range(-0.25, 0.25);
      const speed = this.rng.range(48, 128);
      this.released.push({
        x: gx + this.rng.range(-3, 3),
        y: gy + this.rng.range(-3, 3),
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed * 0.65 - this.rng.range(36, 78),
        phase: this.rng.range(0, Math.PI * 2),
        life: this.rng.range(2.1, 3.3),
        maxLife: 3.3,
        tier,
      });
    }

    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2;
      const spd = this.rng.range(24, 66);
      this.bursts.push({
        x: gx,
        y: gy,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 18,
        life: 0.75,
        maxLife: 0.75,
        radius: 3.5,
        color: i % 4 === 0 ? 0xa4f9ff : 0xfff2a6,
      });
    }

    this.spawnPopup(gx, gy - 20, `Released ${count}!`, 0xfff2a6);

    this.caughtCount = 0;
    this.score = 0;
    this.caughtByTier = { gold: 0, amber: 0, blue: 0 };
    this.trappedOrbs.length = 0;
    this.activeLantern = null;
    this.state = 'idle';
    this.hooks.onRelease?.(count);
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

  private spawnPopup(x: number, y: number, label: string, color: number): void {
    const text = new Text({
      text: label,
      style: {
        fontFamily: "'Iosevka Charon Mono', ui-monospace, monospace",
        fontSize: 15,
        fontWeight: '700',
        fill: color,
        stroke: { color: 0x1b1914, width: 3.5 },
      },
    });
    text.anchor.set(0.5, 0.5);
    text.position.set(x, y);
    this.popupLayer.addChild(text);
    this.popups.push({
      text,
      life: 0.85,
      maxLife: 0.85,
      vy: -34,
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
      r.x += (r.vx + Math.sin(r.phase + r.life * 4) * 26) * dt;
      r.y += (r.vy - 12) * dt;
      r.vx *= Math.exp(-dt * 0.65);
      r.vy *= Math.exp(-dt * 0.45);
    }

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
      p.text.alpha = clamp(p.life / 0.35, 0, 1);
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
      const nodeFill = isActiveFilled ? fillRatio : 0;
      const baseGlow = isActiveFilled ? 0.62 + 0.38 * nodeFill : pilotGlow;
      const haloRadius =
        (38 + 86 * nodeFill + (isActiveFilled && this.state === 'needs_release' ? 12 : 0)) * pulse;
      const haloScale = (haloRadius * 2) / glowTex.width;

      node.halo.visible = baseGlow > 0.02;
      node.halo.position.set(node.glassX, node.glassY);
      node.halo.scale.set(haloScale, haloScale);
      node.halo.tint = isActiveFilled ? dominantTint : 0xffe484;
      node.halo.alpha = clamp(baseGlow * (0.55 + 0.35 * nightWeight), 0, 0.9);

      const coreRadius = (13 + 17 * nodeFill) * pulse;
      const coreScale = (coreRadius * 2) / glowTex.width;
      node.core.visible = baseGlow > 0.02;
      node.core.position.set(node.glassX, node.glassY);
      node.core.scale.set(coreScale, coreScale);
      node.core.tint = 0xfff8cc;
      node.core.alpha = clamp(0.45 + 0.52 * nodeFill, 0, 0.95);
    }

    // 2. Interactive ground ring & catch-proximity target rings
    this.lanternRingGraphics.clear();
    this.ringGraphics.clear();
    if (this.nearLantern && this.state !== 'active') {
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

    // 3. Draw trapped fireflies bobbing inside the active lantern glass
    const trappedHost = this.activeLantern;
    if (trappedHost && trappedHost.sprite.visible) {
      for (const orb of this.trappedOrbs) {
        const ox = trappedHost.glassX + Math.sin(t * orb.speed + orb.phase) * 3.6;
        const oy = trappedHost.glassY + Math.cos(t * orb.speed * 1.2 + orb.phase) * 4.4;
        const spec = TIER_SPECS[orb.tier];
        glowIdx = this.placeGlow(glowIdx, ox, oy, 5.5, spec.coreColor, 0.9);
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

    // 6. Render released fireflies dispersing across the meadow
    for (const r of this.released) {
      const spec = TIER_SPECS[r.tier];
      const fade = clamp(r.life / 0.9, 0, 1);
      glowIdx = this.placeGlow(glowIdx, r.x, r.y, 20, spec.haloColor, 0.55 * fade);
      glowIdx = this.placeGlow(glowIdx, r.x, r.y, 7.5, spec.coreColor, 0.85 * fade);

      if (this.fireflyFrames.length > 0) {
        let sp = this.bugSprites[spriteIdx];
        if (!sp) {
          sp = new Sprite(this.fireflyFrames[0]);
          sp.anchor.set(0.5, 0.5);
          this.bugSpriteLayer.addChild(sp);
          this.bugSprites.push(sp);
        }
        spriteIdx++;
        const frameIdx = Math.floor((t * 16 + r.phase * 3) % this.fireflyFrames.length);
        sp.texture = this.fireflyFrames[frameIdx];
        sp.visible = true;
        sp.tint = spec.spriteTint;
        const dir = r.vx > 0 ? -1 : 1;
        sp.position.set(r.x, r.y);
        sp.scale.set(spec.scale * dir, spec.scale);
        sp.rotation = 0;
        sp.alpha = fade;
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
