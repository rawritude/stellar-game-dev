// HEX & DAGGER — Canvas 2D Game-Juice VFX, Particles, Popups & Screen Shake Engine.

export type ParticleKind = 'coins' | 'rift' | 'clash' | 'zk' | 'confetti';

export interface PopupOptions {
  size?: number;
  durationMs?: number;
  vy?: number;
}

export interface Popup {
  x: number;
  y: number;
  text: string;
  color: string;
  size: number;
  vy: number;
  ageMs: number;
  durationMs: number;
}

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  accent: string;
  shape: 'circle' | 'square' | 'diamond' | 'coin' | 'ribbon';
  gravity: number;
  drag: number;
  rotation: number;
  vRot: number;
  swayPhase: number;
  ageMs: number;
  durationMs: number;
}

export interface ShakeOffset {
  x: number;
  y: number;
}

/**
 * Playful overshoot easing: starts at 0, pops slightly above 1, settles at 1.
 */
export function easeOutBack(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  if (x === 0) return 0;
  if (x === 1) return 1;
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

/**
 * Gentle idle bob/bounce value in [0, 1] for floating sprites & icons.
 */
export function idleBounce(timeMs: number, phase = 0): number {
  return 0.5 + 0.5 * Math.sin(timeMs * 0.0052 + phase);
}

const DEFAULT_COUNTS: Record<ParticleKind, number> = {
  coins: 14,
  rift: 18,
  clash: 16,
  zk: 14,
  confetti: 28,
};

const PALETTES: Record<ParticleKind, Array<[string, string]>> = {
  coins: [
    ['#facc15', '#fef08a'],
    ['#f59e0b', '#fde047'],
    ['#fbbf24', '#fffbeb'],
  ],
  rift: [
    ['#d946ef', '#f5d0fe'],
    ['#a855f7', '#e9d5ff'],
    ['#22d3ee', '#cffafe'],
    ['#f472b6', '#fbcfe8'],
  ],
  clash: [
    ['#fb923c', '#ffedd5'],
    ['#facc15', '#fef9c3'],
    ['#ef4444', '#fee2e2'],
    ['#ffffff', '#fde047'],
  ],
  zk: [
    ['#2dd4bf', '#ccfbf1'],
    ['#38bdf8', '#e0f2fe'],
    ['#c084fc', '#f3e8ff'],
    ['#a7f3d0', '#ffffff'],
  ],
  confetti: [
    ['#f43f5e', '#fecdd3'],
    ['#facc15', '#fef08a'],
    ['#34d399', '#a7f3d0'],
    ['#38bdf8', '#bae6fd'],
    ['#c084fc', '#e9d5ff'],
    ['#fb923c', '#fed7aa'],
  ],
};

export class JuiceEngine {
  popups: Popup[] = [];
  particles: Particle[] = [];

  private shakeIntensity = 0;
  private shakeDurationMs = 0;
  private shakeElapsedMs = 0;
  private _shakeOffset: ShakeOffset = { x: 0, y: 0 };

  /** Current screen-shake offset in pixels. */
  get shakeOffset(): ShakeOffset {
    return this._shakeOffset;
  }

  get activeCount(): number {
    return this.popups.length + this.particles.length;
  }

  getShakeOffset(): ShakeOffset {
    return this._shakeOffset;
  }

  /** Convenience re-exposure of easeOutBack on the engine instance. */
  easeOutBack(t: number): number {
    return easeOutBack(t);
  }

  /** Convenience re-exposure of idleBounce on the engine instance. */
  idleBounce(timeMs: number, phase = 0): number {
    return idleBounce(timeMs, phase);
  }

  /** Spawn a bouncy floating pixel text popup (e.g. "+45 GLD", "ZK SEALED!"). */
  spawnPopup(x: number, y: number, text: string, color = '#fef08a', options: PopupOptions = {}): void {
    this.popups.push({
      x,
      y,
      text,
      color,
      size: options.size ?? 14,
      vy: options.vy ?? -58,
      ageMs: 0,
      durationMs: options.durationMs ?? 1150,
    });
  }

  /** Spawn a themed burst of Canvas 2D particles. */
  spawnBurst(x: number, y: number, kind: ParticleKind, count?: number): void {
    const total = Math.max(1, count ?? DEFAULT_COUNTS[kind]);
    const palette = PALETTES[kind];

    for (let i = 0; i < total; i++) {
      const [color, accent] = palette[i % palette.length];
      const baseAngle = (Math.PI * 2 * i) / total + (Math.random() - 0.5) * 0.45;

      if (kind === 'coins') {
        const speed = 75 + Math.random() * 140;
        this.particles.push({
          x,
          y,
          vx: Math.cos(baseAngle) * speed * 0.85,
          vy: -Math.abs(Math.sin(baseAngle)) * speed - 90 - Math.random() * 60,
          size: 5 + Math.random() * 3,
          color,
          accent,
          shape: 'coin',
          gravity: 390,
          drag: 0.985,
          rotation: Math.random() * Math.PI * 2,
          vRot: (Math.random() - 0.5) * 14,
          swayPhase: Math.random() * Math.PI * 2,
          ageMs: 0,
          durationMs: 700 + Math.random() * 450,
        });
      } else if (kind === 'rift') {
        const speed = 45 + Math.random() * 115;
        this.particles.push({
          x,
          y,
          vx: Math.cos(baseAngle) * speed,
          vy: Math.sin(baseAngle) * speed - 20,
          size: 4 + Math.random() * 5,
          color,
          accent,
          shape: i % 3 === 0 ? 'diamond' : 'circle',
          gravity: -28,
          drag: 0.94,
          rotation: Math.random() * Math.PI * 2,
          vRot: (Math.random() - 0.5) * 6,
          swayPhase: Math.random() * Math.PI * 2,
          ageMs: 0,
          durationMs: 680 + Math.random() * 480,
        });
      } else if (kind === 'clash') {
        const speed = 110 + Math.random() * 175;
        this.particles.push({
          x,
          y,
          vx: Math.cos(baseAngle) * speed,
          vy: Math.sin(baseAngle) * speed,
          size: 3.5 + Math.random() * 4,
          color,
          accent,
          shape: i % 2 === 0 ? 'diamond' : 'square',
          gravity: 160,
          drag: 0.92,
          rotation: baseAngle,
          vRot: (Math.random() - 0.5) * 12,
          swayPhase: 0,
          ageMs: 0,
          durationMs: 360 + Math.random() * 260,
        });
      } else if (kind === 'zk') {
        const speed = 35 + Math.random() * 65;
        const ringX = x + Math.cos(baseAngle) * 12;
        const ringY = y + Math.sin(baseAngle) * 12;
        this.particles.push({
          x: ringX,
          y: ringY,
          vx: Math.cos(baseAngle) * speed,
          vy: Math.sin(baseAngle) * speed - 48 - Math.random() * 35,
          size: 4 + Math.random() * 3.5,
          color,
          accent,
          shape: 'diamond',
          gravity: -35,
          drag: 0.95,
          rotation: Math.PI / 4,
          vRot: (Math.random() - 0.5) * 4,
          swayPhase: Math.random() * Math.PI * 2,
          ageMs: 0,
          durationMs: 650 + Math.random() * 400,
        });
      } else {
        // confetti
        const speed = 80 + Math.random() * 175;
        this.particles.push({
          x,
          y,
          vx: Math.cos(baseAngle) * speed * 0.95,
          vy: -Math.abs(Math.sin(baseAngle)) * speed - 110 - Math.random() * 75,
          size: 5 + Math.random() * 3.5,
          color,
          accent,
          shape: 'ribbon',
          gravity: 240,
          drag: 0.96,
          rotation: Math.random() * Math.PI * 2,
          vRot: (Math.random() - 0.5) * 11,
          swayPhase: Math.random() * Math.PI * 2,
          ageMs: 0,
          durationMs: 1100 + Math.random() * 600,
        });
      }
    }
  }

  /** Trigger a spring-damped screen shake. Stronger overlapping shakes win. */
  triggerShake(intensity: number, durationMs = 260): void {
    if (intensity <= 0 || durationMs <= 0) return;
    if (intensity >= this.shakeIntensity || this.shakeElapsedMs >= this.shakeDurationMs) {
      this.shakeIntensity = intensity;
      this.shakeDurationMs = durationMs;
      this.shakeElapsedMs = 0;
    }
  }

  /** Clear all active particles, popups, and screen shake. */
  clear(): void {
    this.popups.length = 0;
    this.particles.length = 0;
    this.shakeIntensity = 0;
    this.shakeDurationMs = 0;
    this.shakeElapsedMs = 0;
    this._shakeOffset = { x: 0, y: 0 };
  }

  /** Advance simulation by dtMs milliseconds (clamped to <=100ms for tab safety). */
  update(dtMs: number): void {
    const dt = Math.max(0, Math.min(100, dtMs));
    if (dt === 0) return;
    const dtSec = dt / 1000;

    // Update screen shake spring
    if (this.shakeDurationMs > 0 && this.shakeElapsedMs < this.shakeDurationMs) {
      this.shakeElapsedMs += dt;
      const progress = Math.min(1, this.shakeElapsedMs / this.shakeDurationMs);
      const decay = (1 - progress) * (1 - progress);
      const mag = this.shakeIntensity * decay;
      const springX = Math.sin(this.shakeElapsedMs * 0.085);
      const springY = Math.cos(this.shakeElapsedMs * 0.11);
      this._shakeOffset = {
        x: Math.round(springX * mag * 100) / 100,
        y: Math.round(springY * mag * 100) / 100,
      };
      if (progress >= 1) {
        this.shakeIntensity = 0;
        this.shakeDurationMs = 0;
        this._shakeOffset = { x: 0, y: 0 };
      }
    }

    // Update particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.ageMs += dt;
      if (p.ageMs >= p.durationMs) {
        this.particles.splice(i, 1);
        continue;
      }

      p.vy += p.gravity * dtSec;
      const dragFactor = Math.pow(p.drag, dt / 16.6667);
      p.vx *= dragFactor;
      p.vy *= dragFactor;

      if (p.shape === 'ribbon') {
        p.vx += Math.sin(p.ageMs * 0.012 + p.swayPhase) * 260 * dtSec;
      }

      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      p.rotation += p.vRot * dtSec;
    }

    // Update popups
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const pop = this.popups[i];
      pop.ageMs += dt;
      if (pop.ageMs >= pop.durationMs) {
        this.popups.splice(i, 1);
        continue;
      }

      const damp = Math.pow(0.955, dt / 16.6667);
      pop.vy *= damp;
      pop.y += pop.vy * dtSec;
    }
  }

  /** Render active particles and floating pixel popups onto a Canvas 2D context. */
  render(ctx: CanvasRenderingContext2D): void {
    if (this.particles.length === 0 && this.popups.length === 0) return;

    ctx.save();

    // Particles
    for (const p of this.particles) {
      const t = p.ageMs / p.durationMs;
      const alpha = t < 0.7 ? 1 : Math.max(0, 1 - (t - 0.7) / 0.3);
      const scale = t < 0.15 ? easeOutBack(t / 0.15) : Math.max(0.25, 1 - t * 0.45);

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rotation);
      ctx.scale(scale, scale);

      const s = p.size;
      if (p.shape === 'coin') {
        ctx.fillStyle = p.color;
        ctx.strokeStyle = '#78350f';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.ellipse(0, 0, s * 0.85, s, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = p.accent;
        ctx.beginPath();
        ctx.ellipse(-s * 0.2, -s * 0.25, s * 0.28, s * 0.35, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.shape === 'diamond') {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.moveTo(0, -s);
        ctx.lineTo(s * 0.72, 0);
        ctx.lineTo(0, s);
        ctx.lineTo(-s * 0.72, 0);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = p.accent;
        ctx.beginPath();
        ctx.moveTo(0, -s * 0.55);
        ctx.lineTo(s * 0.3, 0);
        ctx.lineTo(0, s * 0.55);
        ctx.lineTo(-s * 0.3, 0);
        ctx.closePath();
        ctx.fill();
      } else if (p.shape === 'ribbon') {
        ctx.fillStyle = p.color;
        ctx.fillRect(-s, -s * 0.45, s * 2, s * 0.9);
        ctx.fillStyle = p.accent;
        ctx.fillRect(-s * 0.5, -s * 0.45, s * 0.6, s * 0.9);
      } else if (p.shape === 'square') {
        ctx.fillStyle = p.color;
        ctx.fillRect(-s * 0.5, -s * 0.5, s, s);
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(0, 0, s * 0.65, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = p.accent;
        ctx.beginPath();
        ctx.arc(-s * 0.18, -s * 0.18, s * 0.25, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }

    // Floating pixel text popups
    for (const pop of this.popups) {
      const t = pop.ageMs / pop.durationMs;
      const alpha = t < 0.68 ? 1 : Math.max(0, 1 - (t - 0.68) / 0.32);
      const popScale = t < 0.2 ? 0.5 + 0.5 * easeOutBack(t / 0.2) : 1;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(pop.x, pop.y);
      ctx.scale(popScale, popScale);

      ctx.font = `900 ${pop.size}px "Press Start 2P", "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      // Crisp pixel drop shadow + outline
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(3, Math.round(pop.size * 0.28));
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.92)';
      ctx.strokeText(pop.text, 0, 0);

      ctx.fillStyle = pop.color;
      ctx.fillText(pop.text, 0, 0);

      ctx.restore();
    }

    ctx.restore();
  }
}
