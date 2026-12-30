import { Container, Graphics, Particle, ParticleContainer, Rectangle, Sprite, Texture, TilingSprite } from 'pixi.js';
import { Rng, clamp, lerp } from './rng.ts';
import { SpatialGrid } from './spatial.ts';
import { sampleGust } from './wind.ts';
import type { TimeLighting } from './timecycle.ts';
import type { Bounds, Mote, World } from './types.ts';

export interface MoteFocus {
  x: number;
  y: number;
  sitting: boolean;
  chillFactor: number;
}

const fireflyUrl = new URL('../assets/sprites/fireflies.png', import.meta.url).href;

/**
 * Loads assets/sprites/fireflies.png, removes its paper-gray background via edge flood-fill,
 * and synthesizes 4 wing-flap animation frames around the thorax hinge.
 */
export function loadFireflyFrames(): Promise<Texture[]> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const w = img.width;
      const h = img.height;
      const base = document.createElement('canvas');
      base.width = w;
      base.height = h;
      const bctx = base.getContext('2d')!;
      bctx.drawImage(img, 0, 0);

      const imgData = bctx.getImageData(0, 0, w, h);
      const d = imgData.data;

      // Flood-fill neutral light paper pixels from the borders to remove the background cleanly.
      const visited = new Uint8Array(w * h);
      const queue = new Int32Array(w * h);
      let head = 0;
      let tail = 0;

      const isPaper = (idx: number): boolean => {
        const p = idx * 4;
        const r = d[p];
        const g = d[p + 1];
        const b = d[p + 2];
        const luma = (r + g + b) / 3;
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        return (luma > 162 && chroma < 26) || ((r - b) > 18 && luma > 165);
      };

      const push = (x: number, y: number) => {
        if (x < 0 || x >= w || y < 0 || y >= h) return;
        const idx = y * w + x;
        if (visited[idx] || !isPaper(idx)) return;
        visited[idx] = 1;
        queue[tail++] = idx;
      };

      for (let x = 0; x < w; x++) {
        push(x, 0);
        push(x, h - 1);
      }
      for (let y = 0; y < h; y++) {
        push(0, y);
        push(w - 1, y);
      }

      while (head < tail) {
        const idx = queue[head++];
        d[idx * 4 + 3] = 0;
        const x = idx % w;
        const y = (idx - x) / w;
        push(x - 1, y);
        push(x + 1, y);
        push(x, y - 1);
        push(x, y + 1);
      }

      // Remove the baked-in tail light orb, its outer ink ring, and faint paper/halo smudges
      // so the sprite contains only the firefly's body (wings, head, antennae, striped abdomen).
      const orbCx = w * 0.603;
      const orbCy = h * 0.459;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const p = (y * w + x) * 4;
          if (d[p + 3] === 0) continue;
          const r = d[p];
          const g = d[p + 1];
          const b = d[p + 2];
          const luma = (r + g + b) / 3;
          const chroma = Math.max(r, g, b) - Math.min(r, g, b);
          const dx = x - orbCx;
          const dy = y - orbCy;
          const dist = Math.hypot(dx, dy);

          if (x > w * 0.605) {
            d[p + 3] = 0;
          } else if (
            x > w * 0.5 &&
            dist >= 24 &&
            dist <= 42 &&
            !(x < w * 0.55 && y > h * 0.64)
          ) {
            d[p + 3] = 0;
          } else if (r - b > 22 && luma > 130) {
            d[p + 3] = 0;
          } else if (luma > 194 && chroma < 32) {
            d[p + 3] = Math.round(d[p + 3] * clamp((216 - luma) / 22, 0, 1));
          }
        }
      }

      bctx.putImageData(imgData, 0, 0);

      // Build 4 wing-flap frames by articulating the wing half around the thorax hinge.
      const hingeX = w * 0.45;
      const hingeY = h * 0.52;
      const splitX = Math.round(w * 0.47);

      const poses = [
        { scaleY: 1.08, skew: -0.06 },
        { scaleY: 0.84, skew: 0.09 },
        { scaleY: 0.66, skew: 0.18 },
        { scaleY: 0.9, skew: 0.04 },
      ];

      const frames = poses.map((pose) => {
        const fc = document.createElement('canvas');
        fc.width = w;
        fc.height = h;
        const ctx = fc.getContext('2d')!;

        // Draw articulated wings + head (left of splitX).
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, splitX + 4, h);
        ctx.clip();
        ctx.translate(hingeX, hingeY);
        ctx.transform(1, pose.skew, 0, pose.scaleY, 0, 0);
        ctx.translate(-hingeX, -hingeY);
        ctx.drawImage(base, 0, 0);
        ctx.restore();

        // Draw body (right of splitX).
        ctx.save();
        ctx.beginPath();
        ctx.rect(splitX - 2, 0, w - (splitX - 2), h);
        ctx.clip();
        ctx.drawImage(base, 0, 0);
        ctx.restore();

        return Texture.from(fc);
      });

      resolve(frames);
    };
    img.onerror = () => reject(new Error('Failed to load fireflies.png'));
    img.src = fireflyUrl;
  });
}

export interface CloudShadowLayer {
  sprite: TilingSprite;
  update(dt: number, t: number, cloudAlpha?: number): void;
}

/**
 * Builds a seamless tileable cloud-shadow texture and wraps it in a TilingSprite
 * using multiply blending so passing clouds subtly cool and darken the meadow.
 */
export function createCloudShadowLayer(world: World): CloudShadowLayer {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const rng = new Rng(8080);

  // Draw soft overlapping cool-tinted cloud puffs wrapped across all 9 toroidal neighbors
  for (let i = 0; i < 34; i++) {
    const cx = rng.range(0, size);
    const cy = rng.range(0, size);
    const rx = rng.range(70, 165);
    const ry = rx * rng.range(0.55, 0.9);
    const peakAlpha = rng.range(0.18, 0.42);
    const tint = rng.chance(0.5) ? '104, 124, 148' : '116, 134, 152';

    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const px = cx + ox * size;
        const py = cy + oy * size;
        if (px + rx < 0 || px - rx > size || py + ry < 0 || py - ry > size) continue;

        ctx.save();
        ctx.translate(px, py);
        ctx.scale(1, ry / rx);
        const grad = ctx.createRadialGradient(0, 0, rx * 0.12, 0, 0, rx);
        grad.addColorStop(0, `rgba(${tint}, ${peakAlpha})`);
        grad.addColorStop(0.55, `rgba(${tint}, ${peakAlpha * 0.45})`);
        grad.addColorStop(1, `rgba(${tint}, 0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, rx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  const texture = Texture.from(canvas);
  const sprite = new TilingSprite({
    texture,
    width: world.W,
    height: world.H,
  });
  sprite.tileScale.set(3.1, 2.5);
  sprite.blendMode = 'multiply';
  sprite.alpha = 0.12;

  return {
    sprite,
    update(dt: number, t: number, cloudAlpha = 1): void {
      sprite.tilePosition.x += 17 * dt;
      sprite.tilePosition.y += 5.5 * dt;
      sprite.alpha = (0.11 + 0.025 * Math.sin(t * 0.14)) * cloudAlpha;
    },
  };
}

interface GlowMote extends Mote {
  kind: 'pollen' | 'firefly';
  color: number;
  haloColor: number;
  pulseSpeed: number;
}

interface LightningBug {
  x: number;
  y: number;
  r: number;
  phase: number;
  speed: number;
  driftX: number;
  driftY: number;
  flashPeriod: number;
  flashOffset: number;
  color: number;
  haloColor: number;
}

let sharedGlowTexture: Texture | null = null;
let sharedDustTexture: Texture | null = null;

function getDustDotTexture(): Texture {
  if (sharedDustTexture) return sharedDustTexture;
  const size = 16;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  grad.addColorStop(0.68, 'rgba(255, 255, 255, 0.9)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  sharedDustTexture = Texture.from(canvas);
  return sharedDustTexture;
}

export function getRadialGlowTexture(): Texture {
  if (sharedGlowTexture) return sharedGlowTexture;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  // Smooth exponential-like falloff so additive halos never show concentric banding.
  const stops = 10;
  for (let i = 0; i <= stops; i++) {
    const t = i / stops;
    const alpha = Math.pow(1 - t, 2.4);
    grad.addColorStop(t, `rgba(255, 255, 255, ${alpha.toFixed(4)})`);
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  sharedGlowTexture = Texture.from(canvas);
  return sharedGlowTexture;
}

export class MoteSystem {
  private readonly dustGrid = new SpatialGrid<Mote>(256);
  private readonly glowGrid = new SpatialGrid<GlowMote>(256);
  private readonly fireflyGrid = new SpatialGrid<LightningBug>(256);
  private readonly dustParticles: Particle[] = [];
  private dustContainer: ParticleContainer<Particle> | null = null;
  private readonly fireflySprites: Sprite[] = [];
  private readonly glowSprites: Sprite[] = [];
  private readonly dustScratch: Mote[] = [];
  private readonly glowScratch: GlowMote[] = [];
  private readonly bugScratch: LightningBug[] = [];
  private activeDustCount = 0;
  private activeGlowCount = 0;
  private activeFireflyCount = 0;
  private fireflyFrames: Texture[] = [];
  private fireflyContainer: Container | null = null;
  private glowContainer: Container | null = null;
  private gatherBlend = 0;
  private readonly impulses: Array<{ x: number; y: number; radius: number; age: number; life: number }> = [];

  constructor(world: World) {
    const rng = new Rng(4242);
    const areaRatio = (world.W * world.H) / (2200 * 2200);
    const totalMotes = Math.round(520 * areaRatio);
    const glowLimit = Math.round(116 * areaRatio);

    // Collect bush and tree anchors to cluster warm pollen & firefly motes nearby
    const foliage = world.props.filter((p) => p.type === 'tree' || p.type === 'bush');
    const trees = world.props.filter((p) => p.type === 'tree');
    const roamHosts = world.props.filter(
      (p) => p.type === 'bush' || p.type === 'reed' || p.type === 'flower'
    );

    const addFirefly = (fx: number, fy: number, roaming: boolean): void => {
      const warmAmber = rng.chance(0.28);
      this.fireflyGrid.insert(fx, fy, {
        x: fx,
        y: fy,
        r: rng.range(1.8, 2.9),
        phase: rng.range(0, Math.PI * 2),
        speed: roaming ? rng.range(0.3, 0.62) : rng.range(0.38, 0.78),
        driftX: roaming ? rng.range(36, 72) : rng.range(16, 34),
        driftY: roaming ? rng.range(22, 46) : rng.range(12, 24),
        flashPeriod: rng.range(2.6, 4.8),
        flashOffset: rng.range(0, 5),
        color: warmAmber ? 0xffea9f : 0xf4ffaa,
        haloColor: warmAmber ? 0xf0be4a : 0xa8ee4c,
      });
    };

    // Shuffle trees so each tree hosts at most one group of 3-4 fireflies.
    const shuffledTrees = [...trees];
    for (let i = shuffledTrees.length - 1; i > 0; i--) {
      const j = Math.floor(rng.range(0, i + 1));
      const tmp = shuffledTrees[i];
      shuffledTrees[i] = shuffledTrees[j];
      shuffledTrees[j] = tmp;
    }

    const fireflyCount = Math.round(95 * areaRatio);
    const treeGroupBudget = shuffledTrees.length > 0 ? Math.round(fireflyCount * 0.8) : 0;
    let spawned = 0;

    // Most fireflies spawn in groups of 3-4 clustered around distinct trees.
    for (let tIdx = 0; tIdx < shuffledTrees.length && spawned < treeGroupBudget; tIdx++) {
      const tree = shuffledTrees[tIdx];
      const groupSize = Math.min(rng.chance(0.5) ? 3 : 4, treeGroupBudget - spawned);
      const baseAng = rng.range(0, Math.PI * 2);
      const baseDist = rng.range(18, 72) * tree.scale;
      const cx = tree.x + Math.cos(baseAng) * baseDist;
      const cy = tree.y - 38 * tree.scale + Math.sin(baseAng) * baseDist * 0.55;

      for (let j = 0; j < groupSize; j++) {
        const a = rng.range(0, Math.PI * 2);
        const r = rng.range(6, 28);
        const fx = clamp(cx + Math.cos(a) * r, 24, world.W - 24);
        const fy = clamp(cy + Math.sin(a) * r * 0.75, 24, world.H - 24);
        addFirefly(fx, fy, false);
        spawned++;
      }
    }

    // Remaining fireflies roam individually across bushes, reeds, or open ground.
    while (spawned < fireflyCount) {
      let fx: number;
      let fy: number;
      if (roamHosts.length > 0 && rng.chance(0.45)) {
        const host = roamHosts[Math.floor(rng.range(0, roamHosts.length))];
        const ang = rng.range(0, Math.PI * 2);
        const dist = rng.range(14, 75);
        fx = clamp(host.x + Math.cos(ang) * dist, 24, world.W - 24);
        fy = clamp(host.y - 12 + Math.sin(ang) * dist * 0.7, 24, world.H - 24);
      } else {
        fx = rng.range(24, world.W - 24);
        fy = rng.range(24, world.H - 24);
      }
      addFirefly(fx, fy, true);
      spawned++;
    }

    for (let i = 0; i < totalMotes; i++) {
      // Upgrade ~22% of motes (when foliage exists) into near-foliage pollen/firefly motes
      if (foliage.length > 0 && i < glowLimit) {
        const host = foliage[i % foliage.length];
        const ang = rng.range(0, Math.PI * 2);
        const maxDist = host.type === 'tree' ? 115 * host.scale : 72 * host.scale;
        const dist = rng.range(12, Math.max(24, maxDist));
        const yBias = host.type === 'tree' ? -36 * host.scale : -14 * host.scale;
        const reg = world.regionAt ? world.regionAt(host.x, host.y) : 'meadow';
        const fireflyChance =
          reg === 'woods' ? 0.42 : reg === 'marsh' ? 0.35 : reg === 'meadow' ? 0.12 : 0.08;
        const isFirefly = host.type !== 'tree' && rng.chance(fireflyChance);

        const gm: GlowMote = {
          x: clamp(host.x + Math.cos(ang) * dist, 16, world.W - 16),
          y: clamp(host.y + yBias + Math.sin(ang) * dist * 0.65, 16, world.H - 16),
          r: isFirefly ? rng.range(1.3, 2.2) : rng.range(1.1, 2.0),
          phase: rng.range(0, Math.PI * 2),
          speed: isFirefly ? rng.range(0.32, 0.68) : rng.range(0.22, 0.48),
          drift: isFirefly ? rng.range(10, 26) : rng.range(6, 16),
          kind: isFirefly ? 'firefly' : 'pollen',
          color: isFirefly ? 0xe8f9a8 : 0xfff0ad,
          haloColor: isFirefly ? 0xb8e86b : 0xf5d26b,
          pulseSpeed: isFirefly ? rng.range(1.1, 1.9) : rng.range(0.7, 1.3),
        };
        this.glowGrid.insert(gm.x, gm.y, gm);
      } else {
        const dm: Mote = {
          x: rng.range(0, world.W),
          y: rng.range(0, world.H),
          r: rng.range(0.9, 2.4),
          phase: rng.range(0, Math.PI * 2),
          speed: rng.range(0.2, 0.6),
          drift: rng.range(6, 22),
        };
        this.dustGrid.insert(dm.x, dm.y, dm);
      }
    }
  }

  setFireflyAssets(container: Container, frames: Texture[]): void {
    this.fireflyContainer = container;
    this.fireflyFrames = frames;
  }

  setGlowContainer(container: Container): void {
    this.glowContainer = container;
  }

  createDustLayer(world: World): ParticleContainer<Particle> {
    const tex = getDustDotTexture();
    const container = new ParticleContainer<Particle>({
      texture: tex,
      boundsArea: new Rectangle(0, 0, world.W, world.H),
      dynamicProperties: {
        position: true,
        color: true,
        vertex: true,
        rotation: false,
        uvs: false,
      },
    });
    this.dustContainer = container;
    return container;
  }

  get fireflyGatherBlend(): number {
    return this.gatherBlend;
  }

  /** Records a brief scatter impulse when the player hops or startles near fireflies. */
  onDisturbance(wx: number, wy: number, radius = 95): void {
    if (this.impulses.length >= 6) this.impulses.shift();
    this.impulses.push({ x: wx, y: wy, radius, age: 0, life: 0.9 });
  }

  update(dt: number, focus?: MoteFocus): void {
    for (let i = this.impulses.length - 1; i >= 0; i--) {
      this.impulses[i].age += dt;
      if (this.impulses[i].age >= this.impulses[i].life) {
        this.impulses.splice(i, 1);
      }
    }
    if (focus?.sitting && focus.chillFactor > 0.35) {
      this.gatherBlend += (1 - this.gatherBlend) * (1 - Math.exp(-dt * 0.7));
    } else if (this.gatherBlend > 0) {
      this.gatherBlend *= Math.exp(-dt * 1.8);
      if (this.gatherBlend < 0.001) this.gatherBlend = 0;
    }
  }

  private gatherAroundFocus(
    x: number,
    y: number,
    vx: number,
    vy: number,
    t: number,
    phase: number,
    speed: number,
    focus: MoteFocus,
    maxDist: number,
    minR: number,
    spanR: number,
    maxPull: number
  ): { x: number; y: number; vx: number; vy: number } {
    const dist = Math.hypot(x - focus.x, y - (focus.y - 20));
    if (dist >= maxDist) return { x, y, vx, vy };
    const proximity = 1 - dist / maxDist;
    const angSpeed = 0.26 + speed * 0.18;
    const orbitAng = phase + t * angSpeed;
    const orbitR = minR + ((phase * 19.7) % spanR);
    const targetX = focus.x + Math.cos(orbitAng) * orbitR;
    const targetY = focus.y - 20 + Math.sin(orbitAng) * orbitR * 0.65;
    const orbitVx = -Math.sin(orbitAng) * orbitR * angSpeed;
    const orbitVy = Math.cos(orbitAng) * orbitR * 0.65 * angSpeed;
    const pull = this.gatherBlend * proximity * maxPull;
    return {
      x: lerp(x, targetX, pull),
      y: lerp(y, targetY, pull),
      vx: lerp(vx, orbitVx, pull),
      vy: lerp(vy, orbitVy, pull),
    };
  }

  private placeGlowSprite(
    idx: number,
    x: number,
    y: number,
    radius: number,
    tint: number,
    alpha: number
  ): number {
    if (!this.glowContainer || alpha <= 0.005 || radius <= 0.2) return idx;
    const tex = getRadialGlowTexture();
    let sp = this.glowSprites[idx];
    if (!sp) {
      sp = new Sprite(tex);
      sp.anchor.set(0.5, 0.5);
      sp.blendMode = 'add';
      this.glowContainer.addChild(sp);
      this.glowSprites.push(sp);
    }
    sp.visible = true;
    sp.position.set(x, y);
    const s = (radius * 2) / tex.width;
    sp.scale.set(s, s);
    sp.tint = tint;
    sp.alpha = clamp(alpha, 0, 1);
    return idx + 1;
  }

  draw(dustG: Graphics | null, t: number, b: Bounds, lighting?: TimeLighting, focus?: MoteFocus): void {
    const pollenFactor = lighting?.pollenFactor ?? 1;
    const fireflyFactor = lighting?.fireflyFactor ?? 1;
    const nightFactor = lighting?.nightFactor ?? 0;
    const gatherActive = this.gatherBlend > 0.005 && Boolean(focus);
    const centerGust = sampleGust((b.left + b.right) * 0.5, (b.top + b.bottom) * 0.5, t);
    const gustDx = centerGust.vx * 0.095;
    const gustDy = centerGust.vy * 0.095;

    const visibleDust = this.dustGrid.queryBounds(b, 32, this.dustScratch);
    if (this.dustContainer) {
      const tex = getDustDotTexture();
      const invTexHalf = 1 / (tex.width * 0.5);
      let dustIdx = 0;
      for (const m of visibleDust) {
        const x = m.x + Math.sin(t * m.speed + m.phase) * m.drift + gustDx;
        const y = m.y + Math.cos(t * m.speed * 0.7 + m.phase) * m.drift * 0.6 + gustDy;
        if (x < b.left || x > b.right || y < b.top || y > b.bottom) continue;
        const a = clamp(0.16 + 0.16 * Math.sin(t * m.speed * 2 + m.phase), 0, 0.4) * (0.45 + 0.55 * pollenFactor);
        if (a < 0.01) continue;

        let p = this.dustParticles[dustIdx];
        if (!p) {
          p = new Particle({
            texture: tex,
            anchorX: 0.5,
            anchorY: 0.5,
            tint: 0xfdf8e6,
          });
          this.dustContainer.addParticle(p);
          this.dustParticles.push(p);
        }
        dustIdx++;
        p.x = x;
        p.y = y;
        const sc = m.r * invTexHalf * 1.25;
        p.scaleX = sc;
        p.scaleY = sc;
        p.alpha = a;
      }
      for (let i = dustIdx; i < this.activeDustCount; i++) {
        this.dustParticles[i].alpha = 0;
      }
      this.activeDustCount = dustIdx;
    } else if (dustG) {
      dustG.clear();
      for (const m of visibleDust) {
        const x = m.x + Math.sin(t * m.speed + m.phase) * m.drift;
        const y = m.y + Math.cos(t * m.speed * 0.7 + m.phase) * m.drift * 0.6;
        if (x < b.left || x > b.right || y < b.top || y > b.bottom) continue;
        const a = clamp(0.16 + 0.16 * Math.sin(t * m.speed * 2 + m.phase), 0, 0.4) * (0.45 + 0.55 * pollenFactor);
        if (a < 0.01) continue;
        dustG.circle(x, y, m.r);
        dustG.fill({ color: 0xfdf8e6, alpha: a });
      }
    }

    for (let i = 0; i < this.activeGlowCount; i++) {
      this.glowSprites[i].visible = false;
    }
    let glowIdx = 0;

    const glowPad = gatherActive ? Math.round(48 + 352 * this.gatherBlend) : 48;
    const visibleGlow = this.glowGrid.queryBounds(b, glowPad, this.glowScratch);
    for (const m of visibleGlow) {
      const kindScale = m.kind === 'firefly' ? 0.25 + 1.35 * fireflyFactor : pollenFactor;
      if (kindScale < 0.03) continue;

      let x = m.x + Math.sin(t * m.speed + m.phase) * m.drift + (m.kind === 'pollen' ? gustDx * 0.85 : 0);
      let y = m.y + Math.cos(t * m.speed * 0.75 + m.phase * 1.3) * m.drift * 0.65 + (m.kind === 'pollen' ? gustDy * 0.85 : 0);
      if (gatherActive && focus && m.kind === 'firefly') {
        const gathered = this.gatherAroundFocus(x, y, 0, 0, t, m.phase, m.speed, focus, 400, 52, 58, 0.6);
        x = gathered.x;
        y = gathered.y;
      }
      if (x < b.left - 16 || x > b.right + 16 || y < b.top - 16 || y > b.bottom + 16) continue;

      const wave = 0.5 + 0.5 * Math.sin(t * m.pulseSpeed + m.phase);
      const pulse = m.kind === 'firefly' ? Math.pow(wave, 2.2) : 0.35 + 0.65 * wave;
      if (pulse < 0.05) continue;

      const haloAlpha = (m.kind === 'firefly' ? 0.34 : 0.22) * pulse * kindScale;
      const coreAlpha = clamp((m.kind === 'firefly' ? 0.78 : 0.52) * pulse * kindScale, 0, 0.95);
      const rScale = m.kind === 'firefly' ? 1 + 0.5 * nightFactor : 1;

      glowIdx = this.placeGlowSprite(glowIdx, x, y, m.r * 4.4 * rScale, m.haloColor, haloAlpha);
      glowIdx = this.placeGlowSprite(glowIdx, x, y, m.r * 1.4 * rScale, m.color, coreAlpha);
    }

    for (let i = 0; i < this.activeFireflyCount; i++) {
      this.fireflySprites[i].visible = false;
    }

    let spriteIdx = 0;
    if (fireflyFactor > 0.04) {
      const bugPad = gatherActive ? Math.round(72 + 448 * this.gatherBlend) : 72;
      const visibleBugs = this.fireflyGrid.queryBounds(b, bugPad, this.bugScratch);
      for (const bug of visibleBugs) {
        let vx = Math.cos(t * bug.speed + bug.phase) * bug.speed * bug.driftX;
        let vy = -Math.sin(t * bug.speed * 0.78 + bug.phase * 1.4) * bug.speed * 0.78 * bug.driftY;
        let x = bug.x + Math.sin(t * bug.speed + bug.phase) * bug.driftX;
        let y = bug.y + Math.cos(t * bug.speed * 0.78 + bug.phase * 1.4) * bug.driftY;
        if (gatherActive && focus) {
          const gathered = this.gatherAroundFocus(
            x,
            y,
            vx,
            vy,
            t,
            bug.phase,
            bug.speed,
            focus,
            520,
            38,
            52,
            0.88
          );
          x = gathered.x;
          y = gathered.y;
          vx = gathered.vx;
          vy = gathered.vy;
        }
        let impulseFlare = 0;
        if (this.impulses.length > 0) {
          for (let k = 0; k < this.impulses.length; k++) {
            const imp = this.impulses[k];
            const dx = x - imp.x;
            const dy = y - imp.y;
            const dSq = dx * dx + dy * dy;
            if (dSq >= imp.radius * imp.radius) continue;
            const d = Math.sqrt(dSq) || 1;
            const env = Math.sin((imp.age / imp.life) * Math.PI) * (1 - d / imp.radius);
            x += (dx / d) * env * 22;
            y += (dy / d) * env * 16 - env * 6;
            impulseFlare = Math.max(impulseFlare, env * 0.55);
          }
        }
        if (x < b.left - 32 || x > b.right + 32 || y < b.top - 32 || y > b.bottom + 32) continue;

        // Asymmetric lightning-bug flash: quick blink on, soft linger, fade to dim ember.
        const cycle = ((t + bug.flashOffset) % bug.flashPeriod) / bug.flashPeriod;
        let flash: number;
        if (cycle < 0.16) {
          flash = Math.sin((cycle / 0.16) * (Math.PI * 0.5));
        } else if (cycle < 0.52) {
          flash = Math.cos(((cycle - 0.16) / 0.36) * (Math.PI * 0.5));
        } else {
          flash = 0.08 + 0.06 * Math.sin(t * 2 + bug.phase);
        }
        const intensity = clamp(flash + impulseFlare, 0, 1.2) * fireflyFactor;
        if (intensity < 0.04) continue;

        const baseScale = 0.1 + (bug.r - 1.8) * 0.03;
        // Sprite artwork faces left by default, so flip horizontally when flying right.
        const dir = vx > 0 ? -1 : 1;

        // Smooth radial bioluminescent halo behind the firefly tail orb.
        const tailX = x - dir * 3;
        const tailY = y - 1;
        glowIdx = this.placeGlowSprite(glowIdx, tailX, tailY, bug.r * 9.5, bug.haloColor, 0.38 * intensity);
        glowIdx = this.placeGlowSprite(glowIdx, tailX, tailY, bug.r * 2.8, bug.color, 0.48 * intensity);

        if (this.fireflyContainer && this.fireflyFrames.length > 0) {
          let sp = this.fireflySprites[spriteIdx];
          if (!sp) {
            sp = new Sprite(this.fireflyFrames[0]);
            sp.anchor.set(0.5, 0.5);
            this.fireflyContainer.addChild(sp);
            this.fireflySprites.push(sp);
          }
          spriteIdx++;
          const frameIdx = Math.floor((t * 14 + bug.phase * 3) % this.fireflyFrames.length);
          sp.texture = this.fireflyFrames[frameIdx];
          sp.visible = true;
          const bobY = Math.sin(t * 11 + bug.phase) * 1.4;
          sp.position.set(x, y + bobY);
          sp.scale.set(baseScale * dir, baseScale);
          const bank = clamp(vy / 45, -0.3, 0.3) * dir;
          sp.rotation = bank + Math.sin(t * 14 + bug.phase) * 0.06;
          sp.alpha = clamp((0.38 + 0.62 * flash) * fireflyFactor, 0, 1);
        } else {
          glowIdx = this.placeGlowSprite(glowIdx, x, y, bug.r * 1.4, bug.color, clamp(0.95 * intensity, 0, 1));
        }
      }
    }
    this.activeGlowCount = glowIdx;
    this.activeFireflyCount = spriteIdx;
  }
}

export interface MushroomGlowLayer {
  container: Container;
  update(t: number, bounds: Bounds, lighting: TimeLighting): void;
}

const MUSHROOM_GLOW_TINTS = [0xe8f2a8, 0xfff0b2, 0xcde8b5] as const;

/**
 * Renders subtle bioluminescent halos around mushroom props during evening and night
 * inside nightGlowContainer (above PostProcessFilter) so woods and marsh stay magical after dusk.
 */
export function createMushroomGlowLayer(world: World): MushroomGlowLayer {
  const container = new Container();
  const tex = getRadialGlowTexture();
  type MushroomGlowNode = { x: number; y: number; scale: number; phase: number; tint: number };
  const grid = new SpatialGrid<MushroomGlowNode>(256);

  for (const p of world.props) {
    if (p.type !== 'mushroom') continue;
    const tint = MUSHROOM_GLOW_TINTS[p.variant % MUSHROOM_GLOW_TINTS.length];
    grid.insert(p.x, p.y, {
      x: p.x,
      y: p.y - 10 * p.scale,
      scale: p.scale,
      phase: p.phase,
      tint,
    });
  }

  const pool: Sprite[] = [];
  const visibleScratch: MushroomGlowNode[] = [];
  let activeCount = 0;

  return {
    container,
    update(t: number, bounds: Bounds, lighting: TimeLighting): void {
      const factor = lighting.fireflyFactor;
      if (factor <= 0.04) {
        container.visible = false;
        return;
      }
      container.visible = true;
      for (let i = 0; i < activeCount; i++) pool[i].visible = false;

      const visible = grid.queryBounds(bounds, 80, visibleScratch);
      let idx = 0;
      for (const m of visible) {
        let sp = pool[idx];
        if (!sp) {
          sp = new Sprite(tex);
          sp.anchor.set(0.5, 0.5);
          sp.blendMode = 'add';
          container.addChild(sp);
          pool.push(sp);
        }
        idx++;
        const pulse = 0.86 + 0.14 * Math.sin(t * 1.35 + m.phase);
        const radius = 34 * m.scale * pulse;
        const sx = (radius * 2) / tex.width;
        sp.visible = true;
        sp.tint = m.tint;
        sp.position.set(m.x, m.y);
        sp.scale.set(sx, sx * 0.78);
        sp.alpha = 0.24 * factor * pulse;
      }
      activeCount = idx;
    },
  };
}

export interface PlayerNightGlow {
  sprite: Sprite;
  update(x: number, y: number, nightFactor: number, t: number): void;
}

export function createPlayerNightGlow(): PlayerNightGlow {
  const tex = getRadialGlowTexture();
  const sprite = new Sprite(tex);
  sprite.anchor.set(0.5, 0.5);
  sprite.blendMode = 'add';
  sprite.tint = 0xf6d48a;
  sprite.visible = false;

  return {
    sprite,
    update(x: number, y: number, nightFactor: number, t: number): void {
      if (nightFactor < 0.03) {
        sprite.visible = false;
        return;
      }
      const breathe = 1 + 0.04 * Math.sin(t * 2.1);
      const radius = 128 * breathe;
      const sx = (radius * 2) / tex.width;
      sprite.visible = true;
      // Ground-anchored elliptical pool so light falls around the character's feet.
      sprite.position.set(x, y - 14);
      sprite.scale.set(sx, sx * 0.72);
      sprite.alpha = 0.34 * nightFactor;
    },
  };
}
