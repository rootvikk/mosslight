import { PAL_INT } from './palette.ts';
import { Rng, clamp } from './rng.ts';
import type { Bounds } from './types.ts';

/** Prevailing wind direction (unit vector, blowing gently right-southeast). */
const WIND_ANGLE = 0.24;
const WIND_DX = Math.cos(WIND_ANGLE);
const WIND_DY = Math.sin(WIND_ANGLE);

/** Secondary cross-wave direction for organic gust shapes. */
const CROSS_DX = Math.cos(-0.68);
const CROSS_DY = Math.sin(-0.68);

export interface GustSample {
  /** Signed wind displacement factor, roughly in [-0.4, 1.4]. */
  sway: number;
  /** Non-negative gust intensity in [0, 1] for spawning leaves/ribbons. */
  intensity: number;
  /** Local wind velocity vector (normalized direction * speed). */
  vx: number;
  vy: number;
}

/**
 * Evaluates the shared 2D traveling wind & gust field at world position (x, y) and time t.
 */
export function sampleGust(x: number, y: number, t: number): GustSample {
  const projMain = x * WIND_DX + y * WIND_DY;
  const projCross = x * CROSS_DX + y * CROSS_DY;

  // Primary traveling gust wave (~900px wavelength, ~175 px/s)
  const w1 = Math.sin(projMain * 0.007 - t * 1.35);
  // Secondary faster ripple (~460px wavelength)
  const w2 = Math.sin(projCross * 0.0135 - t * 1.85 + 1.1);
  // Slow macro-envelope so the meadow alternates between calm lulls and stronger gusts
  const envelope = 0.55 + 0.45 * Math.sin(projMain * 0.0022 - t * 0.38 + 0.7);

  // Rectified gust crest: mostly positive push in the wind direction, relaxing back between gusts
  const crest = Math.pow(clamp(0.5 + 0.5 * (w1 * 0.68 + w2 * 0.32), 0, 1), 1.85);
  const intensity = clamp(crest * envelope, 0, 1);

  // Gentle ambient flutter even during lulls + strong lean during gusts
  const ambient = 0.16 * Math.sin(projMain * 0.011 - t * 1.1 + w2 * 0.6);
  const sway = ambient + intensity * 1.15;

  const speed = 38 + intensity * 95;
  return {
    sway,
    intensity,
    vx: WIND_DX * speed,
    vy: WIND_DY * speed,
  };
}

interface AirborneLeaf {
  x: number;
  y: number;
  vx?: number;
  vy?: number;
  rot: number;
  spin: number;
  size: number;
  kind: 'leaf' | 'petal' | 'dust' | 'spore' | 'splash';
  color: number;
  age: number;
  life: number;
  flutterPhase: number;
  flutterSpeed: number;
}

interface WindRibbon {
  x: number;
  y: number;
  len: number;
  amp: number;
  freq: number;
  phase: number;
  age: number;
  life: number;
  width: number;
  alpha: number;
}

const LEAF_COLORS = [PAL_INT.leaf.light, PAL_INT.leaf.base, PAL_INT.leaf.dark, PAL_INT.grass.tuftLight] as const;
const PETAL_COLORS = [PAL_INT.bloom.white, PAL_INT.bloom.pink, PAL_INT.bloom.gold] as const;
const DUST_COLORS = [0xf0ead2, 0xdcd5b8, PAL_INT.grass.tuftLight] as const;
const SPORE_COLORS = [0xfff0ad, 0xdff2a5, 0xf5e49c] as const;
const SPLASH_COLORS = [PAL_INT.water.light, PAL_INT.water.glint, PAL_INT.water.base] as const;

export class WindSystem {
  private readonly rng = new Rng(9421);
  private readonly leaves: AirborneLeaf[] = [];
  private readonly ribbons: WindRibbon[] = [];
  private leafTimer = 0.4;
  private ribbonTimer = 0.9;

  /** Spawns short-lived leaves/petals when the character brushes through foliage. */
  spawnRustle(x: number, y: number, count = 4, petalChance = 0.25): void {
    for (let i = 0; i < count; i++) {
      if (this.leaves.length >= 96) break;
      const isPetal = this.rng.chance(petalChance);
      this.leaves.push({
        x: x + this.rng.range(-24, 24),
        y: y + this.rng.range(-26, 6),
        rot: this.rng.range(0, Math.PI * 2),
        spin: this.rng.range(-5.0, 5.0),
        size: isPetal ? this.rng.range(2.2, 3.4) : this.rng.range(2.8, 4.4),
        kind: isPetal ? 'petal' : 'leaf',
        color: isPetal ? this.rng.pick(PETAL_COLORS) : this.rng.pick(LEAF_COLORS),
        age: 0,
        life: this.rng.range(1.2, 2.2),
        flutterPhase: this.rng.range(0, Math.PI * 2),
        flutterSpeed: this.rng.range(3.2, 5.8),
      });
    }
  }

  /** Spawns light dust specks on hop landing, rising spores near mushrooms, or water droplets near banks. */
  spawnPuff(x: number, y: number, count = 5, kind: 'dust' | 'spore' | 'splash' = 'dust'): void {
    for (let i = 0; i < count; i++) {
      if (this.leaves.length >= 110) break;
      const ang = this.rng.range(0, Math.PI * 2);
      const speed =
        kind === 'spore' ? this.rng.range(8, 22) : kind === 'splash' ? this.rng.range(18, 42) : this.rng.range(14, 34);
      const vy =
        kind === 'spore'
          ? -this.rng.range(14, 28)
          : kind === 'splash'
            ? -this.rng.range(24, 48)
            : -this.rng.range(4, 12);
      this.leaves.push({
        x: x + Math.cos(ang) * this.rng.range(2, 10),
        y: y + Math.sin(ang) * this.rng.range(1, 5),
        vx: Math.cos(ang) * speed,
        vy: vy + Math.sin(ang) * speed * 0.35,
        rot: 0,
        spin: 0,
        size: kind === 'spore' ? this.rng.range(1.5, 2.6) : kind === 'splash' ? this.rng.range(1.4, 2.5) : this.rng.range(1.8, 3.2),
        kind,
        color:
          kind === 'spore'
            ? this.rng.pick(SPORE_COLORS)
            : kind === 'splash'
              ? this.rng.pick(SPLASH_COLORS)
              : this.rng.pick(DUST_COLORS),
        age: 0,
        life: kind === 'spore' ? this.rng.range(0.95, 1.7) : kind === 'splash' ? this.rng.range(0.38, 0.62) : this.rng.range(0.45, 0.8),
        flutterPhase: this.rng.range(0, Math.PI * 2),
        flutterSpeed: this.rng.range(2.5, 4.5),
      });
    }
  }

  update(dt: number, t: number, bounds: Bounds): void {
    const cx = (bounds.left + bounds.right) * 0.5;
    const cy = (bounds.top + bounds.bottom) * 0.5;
    const centerGust = sampleGust(cx, cy, t);

    // Spawn airborne leaves/petals more frequently during gusts
    this.leafTimer -= dt * (0.4 + centerGust.intensity * 1.8);
    if (this.leafTimer <= 0 && this.leaves.length < 32) {
      this.leafTimer = this.rng.range(0.35, 1.1);
      const spawnX = this.rng.range(bounds.left - 80, bounds.right - 40);
      const spawnY = this.rng.range(bounds.top - 40, bounds.bottom + 20);
      const g = sampleGust(spawnX, spawnY, t);
      if (g.intensity > 0.22 || this.rng.chance(0.35)) {
        const isPetal = this.rng.chance(0.32);
        this.leaves.push({
          x: spawnX,
          y: spawnY,
          rot: this.rng.range(0, Math.PI * 2),
          spin: this.rng.range(-2.6, 2.6),
          size: isPetal ? this.rng.range(2.2, 3.6) : this.rng.range(3.0, 4.8),
          kind: isPetal ? 'petal' : 'leaf',
          color: isPetal ? this.rng.pick(PETAL_COLORS) : this.rng.pick(LEAF_COLORS),
          age: 0,
          life: this.rng.range(3.8, 7.2),
          flutterPhase: this.rng.range(0, Math.PI * 2),
          flutterSpeed: this.rng.range(2.4, 4.4),
        });
      }
    }

    // Spawn subtle wind ribbons when gusts sweep across the view
    this.ribbonTimer -= dt * (0.3 + centerGust.intensity * 2.0);
    if (this.ribbonTimer <= 0 && this.ribbons.length < 10) {
      this.ribbonTimer = this.rng.range(0.7, 1.8);
      const spawnX = this.rng.range(bounds.left - 40, bounds.right - 60);
      const spawnY = this.rng.range(bounds.top + 20, bounds.bottom - 20);
      const g = sampleGust(spawnX, spawnY, t);
      if (g.intensity > 0.35) {
        this.ribbons.push({
          x: spawnX,
          y: spawnY,
          len: this.rng.range(48, 96),
          amp: this.rng.range(4, 10) * (this.rng.chance(0.5) ? 1 : -1),
          freq: this.rng.range(0.8, 1.5),
          phase: this.rng.range(0, Math.PI * 2),
          age: 0,
          life: this.rng.range(1.1, 1.9),
          width: this.rng.range(0.8, 1.35),
          alpha: this.rng.range(0.11, 0.2),
        });
      }
    }

    // Advance airborne leaves
    for (let i = this.leaves.length - 1; i >= 0; i--) {
      const l = this.leaves[i];
      l.age += dt;
      if (l.age >= l.life) {
        this.leaves.splice(i, 1);
        continue;
      }
      const g = sampleGust(l.x, l.y, t);
      const flutter = Math.sin(t * l.flutterSpeed + l.flutterPhase);
      if (l.kind === 'dust' || l.kind === 'spore' || l.kind === 'splash') {
        const drag = Math.exp(-dt * (l.kind === 'dust' ? 3.2 : l.kind === 'splash' ? 2.2 : 1.4));
        l.vx = (l.vx ?? 0) * drag;
        l.vy = (l.vy ?? 0) * drag + (l.kind === 'splash' ? 145 * dt : 0);
        l.x += (l.vx + g.vx * 0.2 + flutter * 6) * dt;
        l.y += (l.vy + g.vy * 0.1) * dt;
      } else {
        l.x += (g.vx + flutter * 10) * dt;
        l.y += (g.vy + Math.cos(t * l.flutterSpeed * 0.8 + l.flutterPhase) * 14 + 4) * dt;
        l.rot += (l.spin + flutter * 1.4) * dt;
      }
    }

    // Advance wind ribbons
    for (let i = this.ribbons.length - 1; i >= 0; i--) {
      const r = this.ribbons[i];
      r.age += dt;
      if (r.age >= r.life) {
        this.ribbons.splice(i, 1);
        continue;
      }
      const g = sampleGust(r.x, r.y, t);
      r.x += g.vx * 1.45 * dt;
      r.y += g.vy * 1.45 * dt;
    }
  }

  draw(g: import('pixi.js').Graphics, t: number, bounds: Bounds): void {
    // Draw fading curved wind streaks
    for (const r of this.ribbons) {
      if (
        r.x < bounds.left - 120 ||
        r.x > bounds.right + 120 ||
        r.y < bounds.top - 80 ||
        r.y > bounds.bottom + 80
      ) {
        continue;
      }
      const prog = r.age / r.life;
      const fade = Math.sin(prog * Math.PI);
      const alpha = r.alpha * fade;
      if (alpha <= 0.005) continue;

      const perpX = -WIND_DY;
      const perpY = WIND_DX;
      const steps = 6;

      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const along = (u - 0.5) * r.len;
        const wave = Math.sin(u * Math.PI * r.freq + r.phase + t * 2.2) * r.amp * Math.sin(u * Math.PI);
        const px = r.x + WIND_DX * along + perpX * wave;
        const py = r.y + WIND_DY * along + perpY * wave;
        if (s === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.stroke({ color: 0xfdf8e6, width: r.width, alpha, cap: 'round' });
    }

    // Draw airborne leaves and petals
    for (const l of this.leaves) {
      if (
        l.x < bounds.left - 24 ||
        l.x > bounds.right + 24 ||
        l.y < bounds.top - 24 ||
        l.y > bounds.bottom + 24
      ) {
        continue;
      }
      const prog = l.age / l.life;
      const fade = clamp(Math.min(prog * 5, (1 - prog) * 3.5), 0, 1);
      const alpha = 0.72 * fade;
      if (alpha <= 0.01) continue;

      if (l.kind === 'dust' || l.kind === 'spore' || l.kind === 'splash') {
        const puffAlpha = (l.kind === 'spore' ? 0.65 : l.kind === 'splash' ? 0.72 : 0.45) * (1 - prog);
        if (l.kind === 'spore') {
          g.circle(l.x, l.y, l.size * 2.1);
          g.fill({ color: l.color, alpha: puffAlpha * 0.28 });
        }
        g.circle(l.x, l.y, l.size * (l.kind === 'dust' ? 0.8 + prog * 0.6 : 1));
        g.fill({ color: l.color, alpha: puffAlpha });
      } else {
        const cos = Math.cos(l.rot);
        const sin = Math.sin(l.rot);
        const sz = l.size;
        const dx = sz * cos;
        const dy = sz * sin;
        if (l.kind === 'petal') {
          const x0 = l.x - dx;
          const y0 = l.y - dy;
          const x1 = l.x + dx;
          const y1 = l.y + dy;
          const px = sin * sz * 0.75;
          const py = cos * sz * 0.75;
          g.moveTo(x0, y0);
          g.quadraticCurveTo(l.x + px, l.y - py, x1, y1);
          g.quadraticCurveTo(l.x - px, l.y + py, x0, y0);
          g.fill({ color: l.color, alpha });
        } else {
          const lx = l.x - dx;
          const ly = l.y - dy;
          const rx = l.x + dx;
          const ry = l.y + dy;
          const px = sin * sz * 0.65;
          const py = cos * sz * 0.65;
          g.moveTo(lx, ly);
          g.quadraticCurveTo(l.x + px, l.y - py, rx, ry);
          g.quadraticCurveTo(l.x - px, l.y + py, lx, ly);
          g.fill({ color: l.color, alpha });

          const vx = dx * 0.75;
          const vy = dy * 0.75;
          g.moveTo(l.x - vx, l.y - vy);
          g.lineTo(l.x + vx, l.y + vy);
          g.stroke({ color: PAL_INT.inkSoft, width: 0.6, alpha: alpha * 0.45, cap: 'round' });
        }
      }
    }
  }
}
