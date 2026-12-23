// Web Audio SFX & BGM facade delegating to @hex-and-dagger/game-juice
import { BgmEngine, SoundEngine as JuiceSoundEngine } from '@hex-and-dagger/game-juice';

export type SfxKind =
  | 'click'
  | 'claim'
  | 'upgrade'
  | 'recruit'
  | 'zkSeal'
  | 'march'
  | 'loot'
  | 'rift'
  | 'alert'
  | 'trap'
  | 'battleWon'
  | 'battleLost'
  | 'error';

const MUTE_KEY = 'hex_dagger_sfx_muted';
const BGM_KEY = 'hex_dagger_bgm_enabled';
const DEDUPE_MS = 220;

class WebSoundAdapter {
  private readonly engine: JuiceSoundEngine;
  private readonly bgm: BgmEngine;
  private readonly lastPlayed = new Map<string, number>();
  private bgmEnabled: boolean;
  private bgmUnlockAttached = false;

  constructor() {
    let initialMuted = false;
    let initialBgm = false;
    try {
      initialMuted = localStorage.getItem(MUTE_KEY) === '1';
      initialBgm = localStorage.getItem(BGM_KEY) === '1';
    } catch {
      initialMuted = false;
      initialBgm = false;
    }
    this.engine = new JuiceSoundEngine({ muted: initialMuted, volume: 0.65, autoUnlock: true });
    this.bgm = new BgmEngine({ volume: 0.11, bpm: 112 });
    this.bgmEnabled = initialBgm;

    if (initialBgm) {
      this.attachBgmResumeListener();
    }
  }

  private attachBgmResumeListener(): void {
    if (this.bgmUnlockAttached || typeof window === 'undefined') return;
    this.bgmUnlockAttached = true;
    const resume = () => {
      this.bgmUnlockAttached = false;
      if (this.bgmEnabled && !this.bgm.isPlaying) {
        this.bgm.start();
      }
      window.removeEventListener('pointerdown', resume);
      window.removeEventListener('keydown', resume);
    };
    window.addEventListener('pointerdown', resume, { once: true, passive: true });
    window.addEventListener('keydown', resume, { once: true, passive: true });
  }

  isMuted(): boolean {
    return this.engine.muted;
  }

  setVolume(volume: number): void {
    this.engine.volume = volume;
  }

  isBgmEnabled(): boolean {
    return this.bgmEnabled;
  }

  setBgmVolume(volume: number): void {
    this.bgm.setVolume(volume);
  }

  toggleBgm(): boolean {
    const next = !this.bgmEnabled;
    this.bgmEnabled = next;
    try {
      localStorage.setItem(BGM_KEY, next ? '1' : '0');
    } catch {
      // ignore storage errors
    }
    if (next) {
      this.bgm.start();
    } else {
      this.bgm.stop();
    }
    return next;
  }

  toggleMute(): boolean {
    const muted = this.engine.toggleMute();
    try {
      localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    } catch {
      // ignore storage errors
    }
    if (!muted) {
      this.play('click');
    }
    return muted;
  }

  private canPlay(key: string): boolean {
    if (this.engine.muted) return false;
    const now = performance.now();
    const prev = this.lastPlayed.get(key) ?? -Infinity;
    if (now - prev < DEDUPE_MS) return false;
    this.lastPlayed.set(key, now);
    return true;
  }

  playClick(): void {
    if (this.canPlay('click')) this.engine.playClick();
  }

  playClaimKeep(): void {
    if (this.canPlay('claim')) this.engine.playClaimKeep();
  }

  playRecruit(): void {
    if (this.canPlay('recruit')) this.engine.playRecruit();
  }

  playUpgrade(): void {
    if (this.canPlay('upgrade')) this.engine.playUpgrade();
  }

  playZkForge(): void {
    if (this.canPlay('zkSeal')) this.engine.playZkForge();
  }

  playScoutPing(): void {
    if (this.canPlay('alert')) this.engine.playScoutPing();
  }

  playMarchLaunch(): void {
    if (this.canPlay('march')) this.engine.playMarchLaunch();
  }

  playRiftSpawn(): void {
    if (this.canPlay('rift')) this.engine.playRiftSpawn();
  }

  playBattleResult(won: boolean): void {
    if (this.canPlay(won ? 'battleWon' : 'battleLost')) this.engine.playBattleResult(won);
  }

  playLootBurst(): void {
    if (this.canPlay('loot')) this.engine.playLootBurst();
  }

  playTrapSpring(): void {
    if (this.canPlay('trap')) this.engine.playTrapSpring();
  }

  play(kind: SfxKind): void {
    try {
      switch (kind) {
        case 'click':
          this.playClick();
          break;
        case 'claim':
          this.playClaimKeep();
          break;
        case 'upgrade':
          this.playUpgrade();
          break;
        case 'recruit':
          this.playRecruit();
          break;
        case 'zkSeal':
          this.playZkForge();
          break;
        case 'march':
          this.playMarchLaunch();
          break;
        case 'loot':
          this.playLootBurst();
          break;
        case 'rift':
          this.playRiftSpawn();
          break;
        case 'alert':
          this.playScoutPing();
          break;
        case 'trap':
          this.playTrapSpring();
          break;
        case 'battleWon':
          this.playBattleResult(true);
          break;
        case 'battleLost':
        case 'error':
          this.playBattleResult(false);
          break;
      }
    } catch {
      // ignore audio errors in restricted browsers
    }
  }
}

export const sound = new WebSoundAdapter();
