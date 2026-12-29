export type TimePhase = 'morning' | 'afternoon' | 'evening' | 'night';

export const TIME_PHASES: readonly TimePhase[] = ['morning', 'afternoon', 'evening', 'night'];

export interface TimeLighting {
  phase: TimePhase;
  timeOfDay: number;
  phaseProgress: number;
  tintColor: [number, number, number];
  shadowTint: [number, number, number];
  brightness: number;
  saturation: number;
  vignetteColor: [number, number, number];
  vignetteStrength: number;
  cloudAlpha: number;
  pollenFactor: number;
  fireflyFactor: number;
  nightFactor: number;
  daylightFactor: number;
  waterGlintColor: number;
  waterGlintAlpha: number;
}

interface PhaseKeyframe {
  tintColor: [number, number, number];
  shadowTint: [number, number, number];
  brightness: number;
  saturation: number;
  vignetteColor: [number, number, number];
  vignetteStrength: number;
  cloudAlpha: number;
  pollenFactor: number;
  fireflyFactor: number;
  nightFactor: number;
  daylightFactor: number;
  waterGlintAlpha: number;
}

const KEYFRAMES: Record<TimePhase, PhaseKeyframe> = {
  morning: {
    tintColor: [1.0, 0.96, 0.89],
    shadowTint: [0.36, 0.42, 0.49],
    brightness: 0.97,
    saturation: 0.96,
    vignetteColor: [0.29, 0.25, 0.22],
    vignetteStrength: 0.2,
    cloudAlpha: 0.72,
    pollenFactor: 0.85,
    fireflyFactor: 0.25,
    nightFactor: 0.12,
    daylightFactor: 0.9,
    waterGlintAlpha: 0.92,
  },
  afternoon: {
    tintColor: [1.0, 1.0, 0.98],
    shadowTint: [0.25, 0.22, 0.18],
    brightness: 1.0,
    saturation: 1.0,
    vignetteColor: [0.235, 0.204, 0.165],
    vignetteStrength: 0.22,
    cloudAlpha: 1.0,
    pollenFactor: 1.0,
    fireflyFactor: 0.0,
    nightFactor: 0.0,
    daylightFactor: 1.0,
    waterGlintAlpha: 1.0,
  },
  evening: {
    tintColor: [1.0, 0.81, 0.6],
    shadowTint: [0.42, 0.25, 0.3],
    brightness: 0.91,
    saturation: 1.06,
    vignetteColor: [0.34, 0.19, 0.15],
    vignetteStrength: 0.28,
    cloudAlpha: 0.58,
    pollenFactor: 0.4,
    fireflyFactor: 0.68,
    nightFactor: 0.45,
    daylightFactor: 0.55,
    waterGlintAlpha: 0.88,
  },
  night: {
    tintColor: [0.56, 0.66, 0.88],
    shadowTint: [0.13, 0.16, 0.28],
    brightness: 0.58,
    saturation: 0.76,
    vignetteColor: [0.09, 0.11, 0.19],
    vignetteStrength: 0.38,
    cloudAlpha: 0.18,
    pollenFactor: 0.05,
    fireflyFactor: 1.0,
    nightFactor: 1.0,
    daylightFactor: 0.12,
    waterGlintAlpha: 0.65,
  },
};

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRgb(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number
): [number, number, number] {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function rgbToInt(rgb: readonly [number, number, number]): number {
  const r = Math.max(0, Math.min(255, Math.round(rgb[0] * 255)));
  const g = Math.max(0, Math.min(255, Math.round(rgb[1] * 255)));
  const b = Math.max(0, Math.min(255, Math.round(rgb[2] * 255)));
  return (r << 16) | (g << 8) | b;
}

export interface TimeCycleOptions {
  dayDuration?: number;
  startPhase?: TimePhase;
}

export class TimeCycle {
  timeOfDay: number;
  dayDuration: number;
  paused = false;

  constructor(options: TimeCycleOptions = {}) {
    this.dayDuration = Math.max(10, options.dayDuration ?? 300);
    const startIdx = TIME_PHASES.indexOf(options.startPhase ?? 'morning');
    // Start near the heart of the chosen phase so initial lighting is immediately clear.
    this.timeOfDay = ((startIdx >= 0 ? startIdx : 0) + 0.35) * 0.25;
  }

  get phase(): TimePhase {
    const idx = Math.floor(((this.timeOfDay % 1) + 1) % 1 * 4);
    return TIME_PHASES[idx];
  }

  get phaseProgress(): number {
    const norm = ((this.timeOfDay % 1) + 1) % 1;
    return (norm * 4) % 1;
  }

  update(dt: number): void {
    if (this.paused) return;
    this.timeOfDay = (this.timeOfDay + dt / this.dayDuration) % 1;
  }

  setPhase(phase: TimePhase): void {
    const idx = TIME_PHASES.indexOf(phase);
    if (idx >= 0) {
      this.timeOfDay = (idx + 0.5) * 0.25;
    }
  }

  nextPhase(): TimePhase {
    const nextIdx = (TIME_PHASES.indexOf(this.phase) + 1) % TIME_PHASES.length;
    const next = TIME_PHASES[nextIdx];
    this.setPhase(next);
    return next;
  }

  togglePause(): boolean {
    this.paused = !this.paused;
    return this.paused;
  }

  sample(): TimeLighting {
    const norm = ((this.timeOfDay % 1) + 1) % 1;
    const phaseIdx = Math.floor(norm * 4);
    const phase = TIME_PHASES[phaseIdx];
    const phaseProgress = (norm * 4) % 1;

    // Interpolate smoothly between phase centers (0.125, 0.375, 0.625, 0.875).
    const shifted = ((norm - 0.125) % 1 + 1) % 1;
    const segPos = shifted * 4;
    const idxA = Math.floor(segPos) % 4;
    const idxB = (idxA + 1) % 4;
    const rawT = segPos - Math.floor(segPos);
    const blend = 0.5 - 0.5 * Math.cos(Math.PI * rawT);

    const a = KEYFRAMES[TIME_PHASES[idxA]];
    const b = KEYFRAMES[TIME_PHASES[idxB]];

    const nightFactor = lerp(a.nightFactor, b.nightFactor, blend);
    const eveningTint = lerp(
      idxA === 2 ? 1 : 0,
      idxB === 2 ? 1 : 0,
      blend
    );

    // Water glint shifts from crisp cream-mint in day, to warm gold in evening, to pale silver-blue at night.
    const dayGlint: [number, number, number] = [0.933, 0.973, 0.953];
    const eveGlint: [number, number, number] = [1.0, 0.86, 0.66];
    const nightGlint: [number, number, number] = [0.74, 0.83, 0.97];
    const baseGlint = lerpRgb(dayGlint, eveGlint, eveningTint);
    const waterGlintColor = rgbToInt(lerpRgb(baseGlint, nightGlint, nightFactor));

    return {
      phase,
      timeOfDay: norm,
      phaseProgress,
      tintColor: lerpRgb(a.tintColor, b.tintColor, blend),
      shadowTint: lerpRgb(a.shadowTint, b.shadowTint, blend),
      brightness: lerp(a.brightness, b.brightness, blend),
      saturation: lerp(a.saturation, b.saturation, blend),
      vignetteColor: lerpRgb(a.vignetteColor, b.vignetteColor, blend),
      vignetteStrength: lerp(a.vignetteStrength, b.vignetteStrength, blend),
      cloudAlpha: lerp(a.cloudAlpha, b.cloudAlpha, blend),
      pollenFactor: lerp(a.pollenFactor, b.pollenFactor, blend),
      fireflyFactor: lerp(a.fireflyFactor, b.fireflyFactor, blend),
      nightFactor,
      daylightFactor: lerp(a.daylightFactor, b.daylightFactor, blend),
      waterGlintColor,
      waterGlintAlpha: lerp(a.waterGlintAlpha, b.waterGlintAlpha, blend),
    };
  }
}
