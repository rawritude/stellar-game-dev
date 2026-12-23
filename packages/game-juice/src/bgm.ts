// HEX & DAGGER — Zero-dependency Web Audio cozy medieval-arcade chiptune BGM sequencer.
// Safe in headless / SSR environments where AudioContext is unavailable.

type AudioContextCtor = typeof AudioContext;

interface GlobalWithAudio {
  AudioContext?: AudioContextCtor;
  webkitAudioContext?: AudioContextCtor;
}

export interface BgmEngineOptions {
  /** Master gain in [0, 1]. Defaults to a gentle 0.11 for cozy background play. */
  volume?: number;
  /** Tempo in beats per minute. Defaults to 112 BPM. */
  bpm?: number;
}

// MIDI note helper (A4 = 69 = 440 Hz)
function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// Cozy 8-bar (64 eighth-note steps) medieval-tavern / arcade pentatonic loop in C major / A minor.
// 0 denotes a rest.
const MELODY_STEPS: readonly number[] = [
  // Bar 1 (C major - bright tavern opening)
  72, 0, 76, 79, 76, 0, 74, 72,
  // Bar 2 (G major - cheerful bounce)
  71, 0, 74, 79, 76, 74, 71, 0,
  // Bar 3 (A minor - cozy adventure walk)
  72, 0, 76, 81, 79, 76, 74, 72,
  // Bar 4 (F -> G cadence)
  69, 0, 72, 76, 74, 0, 71, 0,
  // Bar 5 (C major - playful hop)
  72, 74, 76, 0, 79, 0, 81, 79,
  // Bar 6 (F major - sunny meadow phrase)
  77, 0, 76, 72, 74, 0, 69, 0,
  // Bar 7 (A minor -> F warm turn)
  72, 0, 76, 79, 81, 79, 76, 74,
  // Bar 8 (G -> C gentle turnaround)
  74, 76, 74, 71, 72, 0, 67, 0,
];

// Soft walking triangle bassline (1 note per 2 steps / quarter note, 0 = rest)
const BASS_STEPS: readonly number[] = [
  // Bar 1: C
  48, 0, 0, 0, 55, 0, 0, 0,
  // Bar 2: G
  43, 0, 0, 0, 50, 0, 0, 0,
  // Bar 3: Am
  45, 0, 0, 0, 52, 0, 0, 0,
  // Bar 4: F -> G
  41, 0, 0, 0, 43, 0, 47, 0,
  // Bar 5: C
  48, 0, 0, 0, 55, 0, 52, 0,
  // Bar 6: F
  41, 0, 0, 0, 48, 0, 45, 0,
  // Bar 7: Am -> F
  45, 0, 0, 0, 41, 0, 0, 0,
  // Bar 8: G -> C
  43, 0, 47, 0, 48, 0, 55, 0,
];

// Subtle medieval harp/pulse arpeggio chords per bar (each bar = 8 eighth-note steps)
const ARP_CHORDS: readonly (readonly [number, number, number, number])[] = [
  [60, 64, 67, 72], // C
  [55, 59, 62, 67], // G
  [57, 60, 64, 69], // Am
  [53, 57, 60, 62], // F6/G feel
  [60, 64, 67, 72], // C
  [53, 57, 60, 65], // F
  [57, 60, 64, 69], // Am
  [55, 59, 62, 67], // G
];

const DEFAULT_VOLUME = 0.11;
const DEFAULT_BPM = 112;
const LOOKAHEAD_MS = 75;
const SCHEDULE_AHEAD_SEC = 0.18;
const TOTAL_STEPS = MELODY_STEPS.length;

function clamp01(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export class BgmEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private warmthFilter: BiquadFilterNode | null = null;
  private timerId: ReturnType<typeof setInterval> | null = null;
  private _playing = false;
  private _volume: number;
  private readonly stepDurationSec: number;
  private nextNoteTime = 0;
  private currentStep = 0;

  constructor(options: BgmEngineOptions = {}) {
    this._volume = clamp01(options.volume ?? DEFAULT_VOLUME);
    const bpm = options.bpm && options.bpm > 20 ? options.bpm : DEFAULT_BPM;
    // Eighth-note step duration
    this.stepDurationSec = 60 / bpm / 2;
  }

  get isAvailable(): boolean {
    return this.getAudioContextCtor() !== null;
  }

  get isPlaying(): boolean {
    return this._playing;
  }

  get volume(): number {
    return this._volume;
  }

  setVolume(value: number): void {
    this._volume = clamp01(value);
    if (this.masterGain && this.ctx && this._playing) {
      this.masterGain.gain.setTargetAtTime(this._volume, this.ctx.currentTime, 0.04);
    }
  }

  start(): boolean {
    if (this._playing) return true;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) {
      // Headless / no AudioContext: fail gracefully without throwing
      return false;
    }

    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // Ignore autoplay restrictions until next user gesture
      });
    }

    this._playing = true;
    this.currentStep = 0;
    this.nextNoteTime = ctx.currentTime + 0.04;
    this.masterGain.gain.setTargetAtTime(this._volume, ctx.currentTime, 0.05);

    this.scheduler();
    this.timerId = setInterval(() => this.scheduler(), LOOKAHEAD_MS);
    return true;
  }

  stop(): void {
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    this._playing = false;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
    }
  }

  toggle(): boolean {
    if (this._playing) {
      this.stop();
      return false;
    }
    return this.start();
  }

  dispose(): void {
    this.stop();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
      this.masterGain = null;
      this.warmthFilter = null;
    }
  }

  // --------------------------------------------------------------------------
  // Internal lookahead Web Audio scheduler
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
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 2500;
      filter.Q.value = 0.7;

      const master = ctx.createGain();
      master.gain.value = 0;

      filter.connect(master);
      master.connect(ctx.destination);

      this.ctx = ctx;
      this.warmthFilter = filter;
      this.masterGain = master;
      return ctx;
    } catch {
      return null;
    }
  }

  private scheduler(): void {
    if (!this._playing || !this.ctx || !this.warmthFilter) return;
    const horizon = this.ctx.currentTime + SCHEDULE_AHEAD_SEC;
    // Prevent catch-up bursts after tab throttling
    if (this.nextNoteTime < this.ctx.currentTime - 0.1) {
      this.nextNoteTime = this.ctx.currentTime + 0.03;
    }
    while (this.nextNoteTime < horizon) {
      this.scheduleStep(this.ctx, this.warmthFilter, this.currentStep, this.nextNoteTime);
      this.nextNoteTime += this.stepDurationSec;
      this.currentStep = (this.currentStep + 1) % TOTAL_STEPS;
    }
  }

  private scheduleStep(
    ctx: AudioContext,
    dest: AudioNode,
    step: number,
    time: number,
  ): void {
    const dur = this.stepDurationSec;

    // 1. Soft triangle bassline
    const bassMidi = BASS_STEPS[step];
    if (bassMidi > 0) {
      this.playNote(ctx, dest, 'triangle', midiToFreq(bassMidi), time, dur * 1.9, 0.36, 0.014);
    }

    // 2. Warm pentatonic lead (soft square + quieter octave-down triangle layer)
    const leadMidi = MELODY_STEPS[step];
    if (leadMidi > 0) {
      const leadFreq = midiToFreq(leadMidi);
      this.playNote(ctx, dest, 'square', leadFreq, time, dur * 1.25, 0.11, 0.01);
      this.playNote(ctx, dest, 'triangle', leadFreq, time, dur * 1.45, 0.22, 0.012);
    }

    // 3. Subtle shimmering pulse arpeggio on alternating eighth-notes
    const barIdx = Math.floor(step / 8);
    const chord = ARP_CHORDS[barIdx % ARP_CHORDS.length];
    const arpIdx = step % 4;
    if (step % 2 === 0 || step % 8 === 7) {
      const arpMidi = chord[arpIdx];
      this.playNote(ctx, dest, 'square', midiToFreq(arpMidi), time, dur * 0.62, 0.045, 0.006);
    }
  }

  private playNote(
    ctx: AudioContext,
    dest: AudioNode,
    type: OscillatorType,
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number,
    attackSec: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + attackSec);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(dest);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }
}
