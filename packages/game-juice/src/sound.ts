// HEX & DAGGER — Zero-dependency Web Audio 8-bit & tactile sound synthesizer.
// Safe in headless / SSR environments where AudioContext is unavailable.

type AudioContextCtor = typeof AudioContext;

interface GlobalWithAudio {
  AudioContext?: AudioContextCtor;
  webkitAudioContext?: AudioContextCtor;
  addEventListener?: (type: string, listener: () => void, options?: { once?: boolean; passive?: boolean }) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export interface SoundEngineOptions {
  muted?: boolean;
  volume?: number;
  autoUnlock?: boolean;
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private _muted: boolean;
  private _volume: number;
  private unlockHandler: (() => void) | null = null;

  constructor(options: SoundEngineOptions = {}) {
    this._muted = options.muted ?? false;
    this._volume = clamp01(options.volume ?? 0.65);

    if (options.autoUnlock !== false) {
      this.attachUnlockListeners();
    }
  }

  get isAvailable(): boolean {
    return this.getAudioContextCtor() !== null;
  }

  get muted(): boolean {
    return this._muted;
  }

  set muted(value: boolean) {
    this._muted = Boolean(value);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this._muted ? 0 : this._volume, this.ctx.currentTime, 0.01);
    }
  }

  get volume(): number {
    return this._volume;
  }

  set volume(value: number) {
    this._volume = clamp01(value);
    if (this.masterGain && this.ctx && !this._muted) {
      this.masterGain.gain.setTargetAtTime(this._volume, this.ctx.currentTime, 0.01);
    }
  }

  toggleMute(): boolean {
    this.muted = !this._muted;
    return this._muted;
  }

  /** Lazily create and resume the Web Audio context on a user gesture. */
  unlock(): boolean {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // Ignore autoplay rejection in restricted environments
      });
    }
    return true;
  }

  dispose(): void {
    this.detachUnlockListeners();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
      this.masterGain = null;
      this.noiseBuffer = null;
    }
  }

  // --------------------------------------------------------------------------
  // Sound Effects
  // --------------------------------------------------------------------------

  /** Crisp tactile pop for UI clicks and hex selection. */
  playClick(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    this.tone(ctx, 'triangle', 680, 290, t, 0.055, 0.22);
    this.tone(ctx, 'sine', 1220, 860, t, 0.025, 0.09);
  }

  /** Chunky wood thud + happy ascending 3-note brass chime. */
  playClaimKeep(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    // Wood thud
    this.tone(ctx, 'triangle', 165, 58, t, 0.14, 0.42);
    this.noiseBurst(ctx, t, 0.07, 420, 'lowpass', 0.22);

    // Ascending brass triad (C5 -> E5 -> G5)
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, i) => {
      const start = t + 0.06 + i * 0.085;
      this.brassNote(ctx, freq, start, 0.22 + i * 0.05, 0.16);
    });
  }

  /** Playful mini bugle / horn toot. */
  playRecruit(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    this.brassNote(ctx, 392.0, t, 0.085, 0.14);        // G4
    this.brassNote(ctx, 523.25, t + 0.09, 0.09, 0.16);  // C5
    this.brassNote(ctx, 659.25, t + 0.185, 0.2, 0.18);  // E5
  }

  /** Joyful anvil clink + sparkle arpeggio. */
  playUpgrade(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    // Metallic anvil clink
    this.tone(ctx, 'square', 1480, 1410, t, 0.06, 0.08);
    this.tone(ctx, 'sine', 2210, 2140, t, 0.24, 0.18);
    this.tone(ctx, 'sine', 3320, 3190, t, 0.14, 0.1);

    // Sparkle arpeggio
    const sparkle = [783.99, 987.77, 1174.66, 1567.98];
    sparkle.forEach((freq, i) => {
      const start = t + 0.08 + i * 0.055;
      this.tone(ctx, 'triangle', freq, freq * 1.01, start, 0.16, 0.13);
    });
  }

  /** Magical crystalline shimmer (descending + ascending pentatonic synth). */
  playZkForge(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    // Descending then ascending pentatonic sparkle
    const notes = [1174.66, 987.77, 783.99, 659.25, 783.99, 987.77, 1174.66, 1567.98];
    notes.forEach((freq, i) => {
      const start = t + i * 0.052;
      this.tone(ctx, 'sine', freq, freq * 1.005, start, 0.28, 0.12);
      this.tone(ctx, 'triangle', freq * 2, freq * 2.01, start + 0.01, 0.16, 0.05);
    });
    // Soft seal chord at the end
    const end = t + notes.length * 0.052;
    this.tone(ctx, 'sine', 523.25, 523.25, end, 0.4, 0.1);
    this.tone(ctx, 'sine', 783.99, 783.99, end, 0.4, 0.09);
  }

  /** Bubbly submarine / owl sonar ping. */
  playScoutPing(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    // Primary bubbly ping
    this.tone(ctx, 'sine', 960, 1120, t, 0.08, 0.18);
    this.tone(ctx, 'sine', 1120, 880, t + 0.08, 0.22, 0.15);

    // Subtle sonar echo
    this.tone(ctx, 'sine', 1080, 860, t + 0.26, 0.22, 0.06);
  }

  /** Brisk marching snare-drum triple tap + whoosh. */
  playMarchLaunch(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    // Triple snare tap
    [0, 0.085, 0.17].forEach((offset, i) => {
      const vol = i === 2 ? 0.24 : 0.16;
      this.noiseBurst(ctx, t + offset, 0.055, 1900, 'bandpass', vol);
      this.tone(ctx, 'triangle', 220, 130, t + offset, 0.05, vol * 0.7);
    });

    // Launching whoosh sweep
    this.whoosh(ctx, t + 0.22, 0.28, 300, 2200, 0.18);
  }

  /** Wobbly dimensional jelly-tear sweep + spooky-cute twinkle. */
  playRiftSpawn(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(160, t);
    osc.frequency.exponentialRampToValueAtTime(560, t + 0.24);
    osc.frequency.exponentialRampToValueAtTime(210, t + 0.44);

    // Jelly wobble LFO
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(22, t);
    lfoGain.gain.setValueAtTime(48, t);
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1100, t);

    gain.gain.setValueAtTime(0.001, t);
    gain.gain.linearRampToValueAtTime(0.18, t + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.46);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain!);

    osc.start(t);
    lfo.start(t);
    osc.stop(t + 0.48);
    lfo.stop(t + 0.48);

    // Spooky-cute twinkle notes
    [1318.51, 1567.98, 1975.53].forEach((freq, i) => {
      this.tone(ctx, 'sine', freq, freq * 1.03, t + 0.24 + i * 0.07, 0.2, 0.1);
    });
  }

  /** Sword clangs + triumphant major fanfare if won, goofy descending "wah-wah" slide if lost. */
  playBattleResult(won: boolean): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    // Two crisp sword clangs
    [0, 0.11].forEach((offset, i) => {
      const pitch = i === 0 ? 1850 : 2120;
      this.noiseBurst(ctx, t + offset, 0.06, 3600, 'highpass', 0.18);
      this.tone(ctx, 'square', pitch, pitch * 0.88, t + offset, 0.08, 0.07);
      this.tone(ctx, 'sine', pitch * 1.3, pitch * 1.15, t + offset, 0.14, 0.09);
    });

    if (won) {
      // Triumphant major fanfare (C5 - E5 - G5 - C6)
      const seq: Array<[number, number, number]> = [
        [523.25, 0.22, 0.1],
        [659.25, 0.32, 0.1],
        [783.99, 0.42, 0.12],
        [1046.5, 0.55, 0.36],
      ];
      for (const [freq, offset, dur] of seq) {
        this.brassNote(ctx, freq, t + offset, dur, 0.16);
      }
      // Victory harmony
      this.brassNote(ctx, 659.25, t + 0.55, 0.36, 0.09);
      this.brassNote(ctx, 783.99, t + 0.55, 0.36, 0.09);
    } else {
      // Goofy descending "wah-wah" trombone slide
      const slides: Array<[number, number, number, number]> = [
        [349.23, 329.63, 0.24, 0.2],  // F4 -> E4
        [311.13, 293.66, 0.46, 0.2],  // Eb4 -> D4
        [277.18, 196.0, 0.68, 0.42],  // Db4 -> G3 (droop!)
      ];
      for (const [f0, f1, offset, dur] of slides) {
        this.brassSlide(ctx, f0, f1, t + offset, dur, 0.17);
      }
    }
  }

  /** Cascading golden coin-collect arpeggio. */
  playLootBurst(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    const coins = [987.77, 1318.51, 1174.66, 1567.98, 1396.91, 1760.0, 2093.0];
    coins.forEach((freq, i) => {
      const start = t + i * 0.055;
      this.tone(ctx, 'square', freq, freq, start, 0.055, 0.06);
      this.tone(ctx, 'sine', freq * 1.5, freq * 1.5, start + 0.015, 0.14, 0.09);
    });
  }

  /** Springy cartoon boing + zap. */
  playTrapSpring(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    // Cartoon boing (rising sine with rapid pitch wobble)
    const osc = ctx.createOscillator();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(180, t);
    osc.frequency.exponentialRampToValueAtTime(620, t + 0.28);

    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(28, t);
    lfoGain.gain.setValueAtTime(95, t);
    lfoGain.gain.exponentialRampToValueAtTime(12, t + 0.3);
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);

    gain.gain.setValueAtTime(0.001, t);
    gain.gain.linearRampToValueAtTime(0.24, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.32);

    osc.connect(gain);
    gain.connect(this.masterGain!);

    osc.start(t);
    lfo.start(t);
    osc.stop(t + 0.34);
    lfo.stop(t + 0.34);

    // Snappy zap tail
    this.tone(ctx, 'sawtooth', 1450, 190, t + 0.18, 0.14, 0.11);
    this.noiseBurst(ctx, t + 0.18, 0.08, 2800, 'bandpass', 0.12);
  }

  // --------------------------------------------------------------------------
  // Internal synthesis primitives
  // --------------------------------------------------------------------------

  private getAudioContextCtor(): AudioContextCtor | null {
    const g = globalThis as unknown as GlobalWithAudio;
    return g.AudioContext ?? g.webkitAudioContext ?? null;
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const Ctor = this.getAudioContextCtor();
    if (!Ctor) return null;
    try {
      const ctx = new Ctor();
      const master = ctx.createGain();
      master.gain.value = this._muted ? 0 : this._volume;
      master.connect(ctx.destination);
      this.ctx = ctx;
      this.masterGain = master;
      return ctx;
    } catch {
      return null;
    }
  }

  private ready(): AudioContext | null {
    if (this._muted) return null;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return null;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    return ctx;
  }

  private attachUnlockListeners(): void {
    const g = globalThis as unknown as GlobalWithAudio;
    if (typeof g.addEventListener !== 'function') return;
    const handler = () => {
      this.unlock();
      this.detachUnlockListeners();
    };
    this.unlockHandler = handler;
    g.addEventListener('pointerdown', handler, { once: true, passive: true });
    g.addEventListener('keydown', handler, { once: true, passive: true });
  }

  private detachUnlockListeners(): void {
    if (!this.unlockHandler) return;
    const g = globalThis as unknown as GlobalWithAudio;
    if (typeof g.removeEventListener === 'function') {
      g.removeEventListener('pointerdown', this.unlockHandler);
      g.removeEventListener('keydown', this.unlockHandler);
    }
    this.unlockHandler = null;
  }

  private tone(
    ctx: AudioContext,
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    startTime: number,
    duration: number,
    peakGain: number,
  ): void {
    if (!this.masterGain) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, startFreq), startTime);
    if (endFreq !== startFreq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startTime + duration);
    }
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(0.012, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  private brassNote(ctx: AudioContext, freq: number, startTime: number, duration: number, peakGain: number): void {
    this.brassSlide(ctx, freq, freq, startTime, duration, peakGain);
  }

  private brassSlide(
    ctx: AudioContext,
    startFreq: number,
    endFreq: number,
    startTime: number,
    duration: number,
    peakGain: number,
  ): void {
    if (!this.masterGain) return;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(startFreq, startTime);
    if (endFreq !== startFreq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startTime + duration);
    }

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(startFreq * 4.2, startTime);
    filter.frequency.exponentialRampToValueAtTime(startFreq * 1.6, startTime + duration);

    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  private noiseBurst(
    ctx: AudioContext,
    startTime: number,
    duration: number,
    filterFreq: number,
    filterType: BiquadFilterType,
    peakGain: number,
  ): void {
    if (!this.masterGain) return;
    const buffer = this.getNoiseBuffer(ctx);
    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(filterFreq, startTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(peakGain, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(startTime);
    src.stop(startTime + duration + 0.02);
  }

  private whoosh(
    ctx: AudioContext,
    startTime: number,
    duration: number,
    startFreq: number,
    endFreq: number,
    peakGain: number,
  ): void {
    if (!this.masterGain) return;
    const buffer = this.getNoiseBuffer(ctx);
    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.setValueAtTime(2.4, startTime);
    filter.frequency.setValueAtTime(startFreq, startTime);
    filter.frequency.exponentialRampToValueAtTime(endFreq, startTime + duration);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + duration * 0.25);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(startTime);
    src.stop(startTime + duration + 0.02);
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer) return this.noiseBuffer;
    const length = Math.floor(ctx.sampleRate * 0.5);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buffer;
    return buffer;
  }
}

function clamp01(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(1, value));
}
