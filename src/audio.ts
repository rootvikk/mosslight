import type { TimeLighting } from './timecycle.ts';

export type AudioBus = 'master' | 'music' | 'ambience' | 'sfx';

export interface AudioUpdateState {
  lighting: TimeLighting;
  gustIntensity: number;
  riverDistance: number;
  chillFactor?: number;
}

const STREAM_TRACKS = {
  music: './assets/audio/Meadow%20Thoughts.ogg',
  stream: './assets/audio/park_ambience_river.ogg',
  dayForest: './assets/audio/Forest_Ambience.mp3',
  dayBirds: './assets/audio/park_ambience_birds.ogg',
  wind: './assets/audio/park_ambience_wind.ogg',
  nightCrickets: './assets/audio/crickets.mp3',
} as const;

const GRASS_STEP_URLS = [
  './assets/audio/Fantozzi-footsteps/ogg/Fantozzi-SandL1.ogg',
  './assets/audio/Fantozzi-footsteps/ogg/Fantozzi-SandR1.ogg',
  './assets/audio/Fantozzi-footsteps/ogg/Fantozzi-SandL2.ogg',
  './assets/audio/Fantozzi-footsteps/ogg/Fantozzi-SandR2.ogg',
  './assets/audio/Fantozzi-footsteps/ogg/Fantozzi-SandL3.ogg',
  './assets/audio/Fantozzi-footsteps/ogg/Fantozzi-SandR3.ogg',
] as const;

const WOOD_STEP_URLS = [
  './assets/audio/Fantozzi-footsteps/ogg/Fantozzi-StoneL1.ogg',
  './assets/audio/Fantozzi-footsteps/ogg/Fantozzi-StoneR1.ogg',
  './assets/audio/Fantozzi-footsteps/ogg/Fantozzi-StoneL2.ogg',
  './assets/audio/Fantozzi-footsteps/ogg/Fantozzi-StoneR2.ogg',
  './assets/audio/Fantozzi-footsteps/ogg/Fantozzi-StoneL3.ogg',
  './assets/audio/Fantozzi-footsteps/ogg/Fantozzi-StoneR3.ogg',
] as const;

const MUTE_STORAGE_KEY = 'mosslight.audioMuted';
const FOOTSTEPS_STORAGE_KEY = 'mosslight.footstepsEnabled';
const VOLUMES_STORAGE_KEY = 'mosslight.audioVolumes';

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function createPinkNoiseBuffer(ctx: AudioContext, seconds = 3): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;

  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.969 * b2 + white * 0.153852;
    b3 = 0.8665 * b3 + white * 0.3104856;
    b4 = 0.55 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.016898;
    data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.04;
    b6 = white * 0.115926;
  }
  return buffer;
}

/**
 * Web Audio manager for Mosslight.
 * Streams long music/ambient loops via HTMLAudioElement + MediaElementAudioSourceNode
 * and decodes short footstep SFX into AudioBuffers for zero-latency playback.
 */
export class AudioManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private musicFilter: BiquadFilterNode | null = null;
  private ambienceGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private chillFactor = 0;

  private readonly busVolumes: Record<AudioBus, number> = {
    master: 0.85,
    music: 0.55,
    ambience: 0.55,
    sfx: 0.7,
  };
  private muted = false;
  private footstepsEnabled = true;

  private unlocked = false;
  private assetsLoading = false;
  private pinkNoise: AudioBuffer | null = null;

  // Decoded footstep buffers (even = Left, odd = Right)
  private grassSteps: AudioBuffer[] = [];
  private woodSteps: AudioBuffer[] = [];
  private nextFootLeft = true;

  // Dynamic ambient gain nodes
  private streamLayerGain: GainNode | null = null;
  private dayLayerGain: GainNode | null = null;
  private windLayerGain: GainNode | null = null;
  private nightLayerGain: GainNode | null = null;

  // Track which real ambient/music streams succeeded
  private readonly streamElements: HTMLAudioElement[] = [];
  private hasRealMusic = false;
  private hasRealStream = false;
  private hasRealDay = false;
  private hasRealNight = false;
  private proceduralAmbienceStarted = false;
  private proceduralMusicStarted = false;
  private musicBufferFallbackTried = false;

  // Procedural fallback timers
  private birdTimer = 2.5;
  private cricketTimer = 0.8;
  private lastRustleTime = 0;

  constructor() {
    try {
      this.muted = window.localStorage.getItem(MUTE_STORAGE_KEY) === '1';
      const footstepsRaw = window.localStorage.getItem(FOOTSTEPS_STORAGE_KEY);
      this.footstepsEnabled = footstepsRaw !== '0';
      const volumesRaw = window.localStorage.getItem(VOLUMES_STORAGE_KEY);
      if (volumesRaw) {
        const parsed = JSON.parse(volumesRaw) as Partial<Record<AudioBus, unknown>>;
        for (const bus of ['master', 'music', 'ambience', 'sfx'] as const) {
          const val = parsed[bus];
          if (typeof val === 'number' && Number.isFinite(val)) {
            this.busVolumes[bus] = clamp01(val);
          }
        }
      }
    } catch {
      this.muted = false;
      this.footstepsEnabled = true;
    }
  }

  /**
   * Unlocks/resumes the Web Audio context on the first user gesture and starts
   * streaming music/ambience + loading footstep buffers.
   */
  unlock(): void {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.musicGain = this.ctx.createGain();
      this.musicFilter = this.ctx.createBiquadFilter();
      this.musicFilter.type = 'lowpass';
      this.musicFilter.frequency.value = 20000;
      this.musicFilter.Q.value = 0.5;
      this.ambienceGain = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();

      this.musicGain.connect(this.musicFilter);
      this.musicFilter.connect(this.masterGain);
      this.ambienceGain.connect(this.masterGain);
      this.sfxGain.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      this.streamLayerGain = this.ctx.createGain();
      this.streamLayerGain.gain.value = 0.1;
      this.streamLayerGain.connect(this.ambienceGain);

      this.dayLayerGain = this.ctx.createGain();
      this.dayLayerGain.gain.value = 0.3;
      this.dayLayerGain.connect(this.ambienceGain);

      this.windLayerGain = this.ctx.createGain();
      this.windLayerGain.gain.value = 0.15;
      this.windLayerGain.connect(this.ambienceGain);

      this.nightLayerGain = this.ctx.createGain();
      this.nightLayerGain.gain.value = 0;
      this.nightLayerGain.connect(this.ambienceGain);

      this.applyBusVolumes(0);
      this.pinkNoise = createPinkNoiseBuffer(this.ctx, 3);
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().then(() => {
        this.retryPausedStreams();
      });
    }

    this.unlocked = true;

    if (!this.assetsLoading) {
      this.assetsLoading = true;
      this.startStreamingLoops();
      void this.loadFootsteps();
    } else {
      this.retryPausedStreams();
    }
  }

  /** Returns true when the music track (or its fallback) is actively playing. */
  isMusicPlaying(): boolean {
    if (this.hasRealMusic || this.proceduralMusicStarted) return true;
    const musicEl = this.streamElements[0];
    return Boolean(musicEl && !musicEl.paused && !musicEl.ended);
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    try {
      window.localStorage.setItem(MUTE_STORAGE_KEY, muted ? '1' : '0');
    } catch {
      // Ignore storage failures in restricted contexts.
    }
    this.applyBusVolumes(0.08);
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  getVolume(bus: AudioBus): number {
    return this.busVolumes[bus];
  }

  setVolume(bus: AudioBus, value: number): void {
    this.busVolumes[bus] = clamp01(value);
    try {
      window.localStorage.setItem(VOLUMES_STORAGE_KEY, JSON.stringify(this.busVolumes));
    } catch {
      // Ignore storage failures in restricted contexts.
    }
    this.applyBusVolumes(0.08);
  }

  isFootstepsEnabled(): boolean {
    return this.footstepsEnabled;
  }

  setFootstepsEnabled(enabled: boolean): void {
    this.footstepsEnabled = enabled;
    try {
      window.localStorage.setItem(FOOTSTEPS_STORAGE_KEY, enabled ? '1' : '0');
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }

  update(dt: number, state: AudioUpdateState): void {
    if (!this.unlocked || !this.ctx || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const { lighting, gustIntensity, riverDistance } = state;

    const nextChill = clamp01(state.chillFactor ?? 0);
    if (nextChill !== this.chillFactor) {
      this.chillFactor = nextChill;
      const targets = this.chillBusTargets();
      this.musicGain?.gain.setTargetAtTime(targets.music, now, 0.3);
      this.ambienceGain?.gain.setTargetAtTime(targets.ambience, now, 0.3);
      if (this.musicFilter) {
        const cutoff = 20000 * Math.pow(3200 / 20000, this.chillFactor);
        this.musicFilter.frequency.setTargetAtTime(cutoff, now, 0.35);
      }
    }

    // Stream volume fades smoothly between 60px (near bank) and 560px (far meadow)
    const streamProximity = 1 - clamp01((riverDistance - 60) / 500);
    const streamTarget = 0.08 + streamProximity * 0.42;
    if (this.streamLayerGain) {
      this.streamLayerGain.gain.setTargetAtTime(streamTarget, now, 0.25);
    }

    // Day forest/birds & wind modulated by daylightFactor and gustIntensity
    const dayTarget = (0.14 + lighting.daylightFactor * 0.42) * (0.3 + 0.7 * (1 - lighting.nightFactor * 0.7));
    if (this.dayLayerGain) {
      this.dayLayerGain.gain.setTargetAtTime(dayTarget, now, 0.4);
    }

    const windTarget = 0.08 + gustIntensity * 0.28;
    if (this.windLayerGain) {
      this.windLayerGain.gain.setTargetAtTime(windTarget, now, 0.35);
    }

    // Night crickets fade in during evening/night
    const nightTarget = lighting.nightFactor * 0.45;
    if (this.nightLayerGain) {
      this.nightLayerGain.gain.setTargetAtTime(nightTarget, now, 0.5);
    }

    // Procedural fallbacks only if real files failed to load
    if (!this.hasRealDay && lighting.daylightFactor > 0.35 && !this.muted) {
      this.birdTimer -= dt;
      if (this.birdTimer <= 0) {
        this.birdTimer = 3.2 + Math.random() * 5.5;
        this.triggerProceduralBird(lighting.daylightFactor);
      }
    }

    if (!this.hasRealNight && lighting.nightFactor > 0.25 && !this.muted) {
      this.cricketTimer -= dt;
      if (this.cricketTimer <= 0) {
        this.cricketTimer = 0.55 + Math.random() * 1.1;
        this.triggerProceduralCricket(lighting.nightFactor);
      }
    }
  }

  playFootstep(surface: 'grass' | 'wood' = 'grass'): void {
    if (!this.footstepsEnabled || !this.canPlaySfx()) return;
    const pool = surface === 'wood' ? this.woodSteps : this.grassSteps;
    if (pool.length >= 2) {
      // Alternate left (even) / right (odd) and pick a random 1..3 variant
      const sideOffset = this.nextFootLeft ? 0 : 1;
      this.nextFootLeft = !this.nextFootLeft;
      const variantCount = Math.floor(pool.length / 2);
      const idx = Math.floor(Math.random() * variantCount) * 2 + sideOffset;
      const buf = pool[idx] ?? pool[0];
      const gain = surface === 'wood' ? 0.12 : 0.09;
      this.playBufferOneShot(buf, gain, 0.94 + Math.random() * 0.12);
      return;
    }
    this.triggerProceduralFootstep(surface);
  }

  playFoliageRustle(): void {
    if (!this.canPlaySfx() || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (now - this.lastRustleTime < 0.14) return;
    this.lastRustleTime = now;
    this.triggerProceduralRustle();
  }

  playWaveEmote(): void {
    if (!this.canPlaySfx() || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.playTone(587.33, now, 0.14, 0.08, 'sine');
    this.playTone(783.99, now + 0.06, 0.22, 0.07, 'sine');
  }

  playBirdReply(daylightFactor = 1, pitchScale = 1): void {
    if (!this.canPlaySfx() || !this.ctx || daylightFactor < 0.18) return;
    const base = this.ctx.currentTime + 0.22;
    const clampedPitch = Math.max(0.75, Math.min(1.35, pitchScale));
    const baseFreq = (1850 + Math.random() * 650) * clampedPitch;
    const vol = 0.042 * Math.min(1, 0.35 + daylightFactor * 0.65);
    for (let i = 0; i < 2; i++) {
      const t = base + i * 0.13;
      this.playTone(baseFreq, t, 0.1, vol, 'sine', baseFreq * (i === 0 ? 1.24 : 1.32));
    }
  }

  playWaterPlink(pitchStep = 0): void {
    if (!this.canPlaySfx() || !this.ctx) return;
    const now = this.ctx.currentTime;
    const pentatonic = [1, 1.12246, 1.25992, 1.49831, 1.68179, 2.0, 2.24492] as const;
    const ratio = pentatonic[Math.max(0, Math.min(pentatonic.length - 1, Math.floor(pitchStep)))];
    const f0 = (540 + Math.random() * 60) * ratio;
    this.playTone(f0, now, 0.09, 0.06, 'sine', f0 * 1.52);
  }

  playLilyChime(noteIndex = 0): void {
    if (!this.canPlaySfx() || !this.ctx) return;
    const now = this.ctx.currentTime;
    const scale = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5] as const;
    const idx = ((noteIndex % scale.length) + scale.length) % scale.length;
    const f = scale[idx];
    this.playTone(f, now, 0.34, 0.042, 'sine');
    this.playTone(f * 1.5, now + 0.03, 0.24, 0.018, 'triangle');
  }

  playRowSplash(): void {
    if (!this.canPlaySfx() || !this.ctx) return;
    const now = this.ctx.currentTime;
    const f0 = 230 + Math.random() * 45;
    this.playTone(f0, now, 0.075, 0.032, 'sine', f0 * 1.48);

    if (this.sfxGain && this.pinkNoise) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.pinkNoise;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(720 + Math.random() * 160, now);
      filter.frequency.exponentialRampToValueAtTime(1280, now + 0.11);
      filter.Q.value = 1.4;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.055, now + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(this.sfxGain);
      noise.start(now, Math.random() * 1.5, 0.14);
    }
  }

  playHopSfx(kind: 'jump' | 'grass' | 'wood' | 'splash'): void {
    if (!this.canPlaySfx() || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (kind === 'jump') {
      this.playTone(280, now, 0.07, 0.045, 'sine', 430);
    } else if (kind === 'splash') {
      this.playWaterPlink();
      this.triggerProceduralFootstep('grass');
    } else {
      this.triggerProceduralFootstep(kind);
    }
  }

  playSitEmote(sitting: boolean): void {
    if (!this.canPlaySfx() || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (sitting) {
      this.playTone(392, now, 0.12, 0.06, 'triangle');
      this.playTone(329.63, now + 0.05, 0.18, 0.05, 'sine');
    } else {
      this.playTone(329.63, now, 0.1, 0.05, 'triangle');
      this.playTone(392, now + 0.04, 0.14, 0.05, 'sine');
    }
  }

  playUiClick(): void {
    this.unlock();
    if (!this.canPlaySfx() || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.playTone(520, now, 0.045, 0.08, 'triangle', 680);
  }

  playUiStart(): void {
    this.unlock();
    if (!this.canPlaySfx() || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.playTone(523.25, now, 0.35, 0.09, 'sine');
    this.playTone(659.25, now + 0.06, 0.4, 0.08, 'sine');
    this.playTone(783.99, now + 0.12, 0.55, 0.08, 'sine');
  }

  playPhaseChime(): void {
    if (!this.canPlaySfx() || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.playTone(440, now, 0.25, 0.05, 'sine');
    this.playTone(659.25, now + 0.08, 0.35, 0.04, 'sine');
  }

  playFireflyCatchSfx(tier: 'gold' | 'amber' | 'blue'): void {
    if (!this.canPlaySfx() || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (tier === 'blue') {
      this.playTone(880, now, 0.16, 0.08, 'sine');
      this.playTone(1174.66, now + 0.05, 0.22, 0.07, 'sine');
      this.playTone(1567.98, now + 0.1, 0.28, 0.06, 'triangle');
    } else if (tier === 'amber') {
      this.playTone(739.99, now, 0.16, 0.07, 'sine');
      this.playTone(987.77, now + 0.055, 0.24, 0.06, 'sine');
    } else {
      this.playTone(659.25, now, 0.15, 0.065, 'sine');
      this.playTone(880, now + 0.045, 0.2, 0.05, 'sine');
    }
  }

  playFireflyReleaseChargeSfx(): void {
    if (!this.canPlaySfx() || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.playTone(392.0, now, 0.56, 0.036, 'sine', 523.25);
    this.playTone(587.33, now + 0.06, 0.52, 0.028, 'triangle', 783.99);

    if (this.sfxGain && this.pinkNoise) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.pinkNoise;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(900, now);
      filter.frequency.exponentialRampToValueAtTime(1900, now + 0.56);
      filter.Q.value = 1.6;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.045, now + 0.42);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.6);

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(this.sfxGain);
      noise.start(now, Math.random() * 1.2, 0.65);
    }
  }

  playFireflyReleaseSfx(count = 6, hasRare = false, newBest = false): void {
    if (!this.canPlaySfx() || !this.ctx) return;
    const now = this.ctx.currentTime;
    // Warm foundational chord pad
    this.playTone(261.63, now, 0.85, 0.042, 'sine');
    this.playTone(392.0, now + 0.03, 0.85, 0.036, 'sine');

    // Ascending celesta/harp cascade
    const notes = [523.25, 659.25, 783.99, 987.77, 1174.66, 1318.51, 1567.98];
    const stepCount = count >= 8 ? notes.length : Math.min(notes.length, 5);
    for (let i = 0; i < stepCount; i++) {
      this.playTone(notes[i], now + i * 0.065, 0.44, 0.048, 'sine');
      if (i % 2 === 0) {
        this.playTone(notes[i] * 0.5, now + i * 0.065 + 0.01, 0.34, 0.022, 'triangle');
      }
    }

    // Extra shimmering high bell notes for rare catches or a new best score
    if (hasRare || newBest) {
      this.playTone(1975.53, now + 0.36, 0.52, 0.034, 'sine');
      this.playTone(2349.32, now + 0.46, 0.62, 0.03, 'sine');
    }
    if (newBest) {
      this.playTone(2637.02, now + 0.58, 0.7, 0.028, 'sine');
    }
  }

  playMinigameCueSfx(kind: 'start' | 'end'): void {
    if (!this.canPlaySfx() || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (kind === 'start') {
      this.playTone(440, now, 0.18, 0.06, 'triangle');
      this.playTone(554.37, now + 0.07, 0.22, 0.06, 'sine');
      this.playTone(659.25, now + 0.14, 0.32, 0.06, 'sine');
    } else {
      this.playTone(659.25, now, 0.18, 0.06, 'sine');
      this.playTone(523.25, now + 0.09, 0.26, 0.055, 'triangle');
      this.playTone(392.0, now + 0.18, 0.35, 0.05, 'sine');
    }
  }

  /* ---------------------------------------------------------------- private */

  private canPlaySfx(): boolean {
    return this.unlocked && !this.muted && !!this.ctx && this.ctx.state === 'running';
  }

  private chillBusTargets(): { music: number; ambience: number } {
    return {
      music: this.busVolumes.music * (1 - 0.12 * this.chillFactor),
      ambience: Math.min(1, this.busVolumes.ambience * (1 + 0.12 * this.chillFactor)),
    };
  }

  private applyBusVolumes(rampSeconds: number): void {
    if (!this.ctx || !this.masterGain || !this.musicGain || !this.ambienceGain || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const masterTarget = this.muted ? 0 : this.busVolumes.master;
    const targets = this.chillBusTargets();

    if (rampSeconds <= 0) {
      this.masterGain.gain.setValueAtTime(masterTarget, now);
      this.musicGain.gain.setValueAtTime(targets.music, now);
      this.ambienceGain.gain.setValueAtTime(targets.ambience, now);
      this.sfxGain.gain.setValueAtTime(this.busVolumes.sfx, now);
    } else {
      this.masterGain.gain.setTargetAtTime(masterTarget, now, rampSeconds);
      this.musicGain.gain.setTargetAtTime(targets.music, now, rampSeconds);
      this.ambienceGain.gain.setTargetAtTime(targets.ambience, now, rampSeconds);
      this.sfxGain.gain.setTargetAtTime(this.busVolumes.sfx, now, rampSeconds);
    }
  }

  private startStreamingLoops(): void {
    if (!this.ctx || !this.musicGain) return;

    this.attachStream(STREAM_TRACKS.music, this.musicGain, 1.0, () => {
      this.hasRealMusic = true;
    });
    if (this.streamLayerGain) {
      this.attachStream(STREAM_TRACKS.stream, this.streamLayerGain, 0.85, () => {
        this.hasRealStream = true;
      });
    }
    if (this.dayLayerGain) {
      this.attachStream(STREAM_TRACKS.dayForest, this.dayLayerGain, 0.6, () => {
        this.hasRealDay = true;
      });
      this.attachStream(STREAM_TRACKS.dayBirds, this.dayLayerGain, 0.65, () => {
        this.hasRealDay = true;
      });
    }
    if (this.windLayerGain) {
      this.attachStream(STREAM_TRACKS.wind, this.windLayerGain, 0.65);
    }
    if (this.nightLayerGain) {
      this.attachStream(STREAM_TRACKS.nightCrickets, this.nightLayerGain, 0.75, () => {
        this.hasRealNight = true;
      });
    }

    // Start fallback beds/music only if real streams fail to play
    window.setTimeout(() => {
      if (!this.hasRealMusic) {
        void this.startMusicFallback();
      }
      if (!this.hasRealStream || !this.hasRealDay) {
        this.startProceduralFallbackBeds();
      }
    }, 1500);
  }

  private retryPausedStreams(): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    for (const el of this.streamElements) {
      if (el.paused) {
        void el.play().catch(() => {
          // Will retry on next valid user gesture
        });
      }
    }
  }

  private attachStream(url: string, dest: AudioNode, gainScale: number, onPlaying?: () => void): void {
    if (!this.ctx) return;
    const el = new Audio(url);
    el.loop = true;
    el.preload = 'auto';
    el.setAttribute('playsinline', '');

    if (url.endsWith('.ogg') && el.canPlayType('audio/ogg; codecs="vorbis"') === '') {
      return;
    }

    this.streamElements.push(el);
    const src = this.ctx.createMediaElementSource(el);
    const trim = this.ctx.createGain();
    trim.gain.value = gainScale;
    src.connect(trim);
    trim.connect(dest);

    el.addEventListener('playing', () => onPlaying?.(), { once: true });
    void el.play().catch(() => {
      // Retry on next valid user gesture (click/touchend/keydown) or fallback handles it.
    });
  }

  private async startMusicFallback(): Promise<void> {
    if (!this.ctx || !this.musicGain || this.hasRealMusic || this.musicBufferFallbackTried) return;
    this.musicBufferFallbackTried = true;

    const decoded = await this.tryDecode(STREAM_TRACKS.music);
    if (this.hasRealMusic || !this.ctx || !this.musicGain) return;

    if (decoded) {
      const src = this.ctx.createBufferSource();
      src.buffer = decoded;
      src.loop = true;
      src.connect(this.musicGain);
      src.start();
      this.hasRealMusic = true;
      return;
    }

    this.startProceduralMusicPad();
  }

  private startProceduralMusicPad(): void {
    if (!this.ctx || !this.musicGain || this.proceduralMusicStarted || this.hasRealMusic) return;
    this.proceduralMusicStarted = true;

    // Gentle warm meadow chord pad (C4, E4, G4, B4) for browsers without Ogg Vorbis support (e.g. iOS Safari).
    const freqs = [261.63, 329.63, 392.0, 493.88];
    const padGain = this.ctx.createGain();
    padGain.gain.value = 0.045;
    padGain.connect(this.musicGain);

    for (const f of freqs) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = f;
      osc.connect(padGain);
      osc.start();
    }
  }

  private async loadFootsteps(): Promise<void> {
    const [grass, wood] = await Promise.all([this.decodeList(GRASS_STEP_URLS), this.decodeList(WOOD_STEP_URLS)]);
    this.grassSteps = grass;
    this.woodSteps = wood;
  }

  private async decodeList(urls: readonly string[]): Promise<AudioBuffer[]> {
    const results = await Promise.all(urls.map((u) => this.tryDecode(u)));
    return results.filter((b): b is AudioBuffer => b !== null);
  }

  private async tryDecode(url: string): Promise<AudioBuffer | null> {
    if (!this.ctx) return null;
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const contentType = res.headers.get('content-type') ?? '';
      if (contentType.includes('text/html')) return null;
      const arr = await res.arrayBuffer();
      return await this.ctx.decodeAudioData(arr);
    } catch {
      return null;
    }
  }

  private startProceduralFallbackBeds(): void {
    if (!this.ctx || !this.pinkNoise || this.proceduralAmbienceStarted) return;
    this.proceduralAmbienceStarted = true;

    if (!this.hasRealStream && this.streamLayerGain) {
      const streamSrc = this.ctx.createBufferSource();
      streamSrc.buffer = this.pinkNoise;
      streamSrc.loop = true;
      const streamFilter = this.ctx.createBiquadFilter();
      streamFilter.type = 'bandpass';
      streamFilter.frequency.value = 560;
      streamFilter.Q.value = 0.7;
      streamSrc.connect(streamFilter);
      streamFilter.connect(this.streamLayerGain);
      streamSrc.start();
    }

    if (!this.hasRealDay && this.dayLayerGain) {
      const breezeSrc = this.ctx.createBufferSource();
      breezeSrc.buffer = this.pinkNoise;
      breezeSrc.loop = true;
      const breezeFilter = this.ctx.createBiquadFilter();
      breezeFilter.type = 'lowpass';
      breezeFilter.frequency.value = 340;
      breezeSrc.connect(breezeFilter);
      breezeFilter.connect(this.dayLayerGain);
      breezeSrc.start();
    }
  }

  private playBufferOneShot(buffer: AudioBuffer, gainValue: number, playbackRate: number): void {
    if (!this.ctx || !this.sfxGain) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = playbackRate;

    const gain = this.ctx.createGain();
    gain.gain.value = gainValue;

    src.connect(gain);
    gain.connect(this.sfxGain);
    src.start();
  }

  private playTone(
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number,
    type: OscillatorType,
    endFreq?: number
  ): void {
    if (!this.ctx || !this.sfxGain) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startTime + duration);
    }

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(this.sfxGain);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  private triggerProceduralFootstep(surface: 'grass' | 'wood'): void {
    if (!this.ctx || !this.sfxGain || !this.pinkNoise) return;
    const now = this.ctx.currentTime;

    if (surface === 'wood') {
      const pitch = 0.94 + Math.random() * 0.12;
      this.playTone(220 * pitch, now, 0.065, 0.04, 'triangle', 130 * pitch);
      return;
    }

    const noise = this.ctx.createBufferSource();
    noise.buffer = this.pinkNoise;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1100 + Math.random() * 350;
    filter.Q.value = 1.2;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.055, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);
    noise.start(now, Math.random() * 1.5, 0.1);
  }

  private triggerProceduralRustle(): void {
    if (!this.ctx || !this.sfxGain || !this.pinkNoise) return;
    const now = this.ctx.currentTime;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.pinkNoise;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1550 + Math.random() * 450;
    filter.Q.value = 1.0;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);
    noise.start(now, Math.random() * 1.5, 0.18);
  }

  private triggerProceduralBird(daylightFactor: number): void {
    if (!this.ctx || !this.ambienceGain) return;
    const now = this.ctx.currentTime;
    const baseFreq = 1900 + Math.random() * 900;
    const chirps = Math.random() < 0.5 ? 2 : 1;

    for (let i = 0; i < chirps; i++) {
      const t = now + i * 0.14;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseFreq, t);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * (1.18 + Math.random() * 0.12), t + 0.05);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.94, t + 0.1);

      const vol = 0.025 * daylightFactor;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(vol, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);

      osc.connect(gain);
      gain.connect(this.ambienceGain);
      osc.start(t);
      osc.stop(t + 0.12);
    }
  }

  private triggerProceduralCricket(nightFactor: number): void {
    if (!this.ctx || !this.ambienceGain) return;
    const now = this.ctx.currentTime;
    const freq = 3800 + Math.random() * 450;
    const pulses = 3;

    for (let i = 0; i < pulses; i++) {
      const t = now + i * 0.045;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);

      const vol = 0.016 * nightFactor;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(vol, t + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.032);

      osc.connect(gain);
      gain.connect(this.ambienceGain);
      osc.start(t);
      osc.stop(t + 0.038);
    }
  }
}
