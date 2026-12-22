// Web Audio SFX facade delegating to @hex-and-dagger/game-juice SoundEngine
import { SoundEngine as JuiceSoundEngine } from '@hex-and-dagger/game-juice';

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
const DEDUPE_MS = 220;

class WebSoundAdapter {
  private readonly engine: JuiceSoundEngine;
  private readonly lastPlayed = new Map<string, number>();

  constructor() {
    let initialMuted = false;
    try {
      initialMuted = localStorage.getItem(MUTE_KEY) === '1';
    } catch {
      initialMuted = false;
    }
    this.engine = new JuiceSoundEngine({ muted: initialMuted, volume: 0.65, autoUnlock: true });
  }

  isMuted(): boolean {
    return this.engine.muted;
  }

  setVolume(volume: number): void {
    this.engine.volume = volume;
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
