/**
 * Headless WorldEngine harness: fake clock, offline drand and stubbed ZK verification, so
 * game mechanics can be unit-tested and whole seasons simulated in milliseconds.
 *
 * Real proofs are covered by `pnpm test:circuits`, `scripts/test-anticheat.mjs` and
 * `scripts/test-dark-forest.mjs`.
 */
import { registerHooks } from 'node:module';
import type { Squad } from '@hex-and-dagger/game-core';
import type { WorldEngine as WorldEngineType, WorldEngineOptions } from '../engine.js';

registerHooks({
  resolve(specifier, context, nextResolve) {
    const fromEngine = /\/src\/engine\.(ts|js)/.test(context.parentURL ?? '');
    if (fromEngine && specifier === './zk.js') {
      return nextResolve(new URL('./stubs/zk.ts', import.meta.url).href, context);
    }
    if (fromEngine && specifier === './drand.js') {
      return nextResolve(new URL('./stubs/drand.ts', import.meta.url).href, context);
    }
    return nextResolve(specifier, context);
  },
});

const { WorldEngine } = await import('../engine.js');

let clockMs = 1_800_000_000_000;
Date.now = () => clockMs;

export function now(): number {
  return clockMs;
}

export function advance(ms: number): void {
  clockMs += ms;
}

// The engine keeps its state private; tests reach in deliberately.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type OpenEngine = any;

export async function makeEngine(opts: WorldEngineOptions = {}): Promise<OpenEngine> {
  const engine = new WorldEngine(opts) as WorldEngineType;
  await engine.init();
  engine.stop();
  return engine as OpenEngine;
}

/** Runs the 2s world ticker for `ms` of fake time. */
export async function run(engine: OpenEngine, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 2_000) {
    advance(2_000);
    await engine.tick();
  }
}

let nextSalt = 1;

export async function makeAddress(): Promise<string> {
  const { Keypair } = await import('@stellar/stellar-sdk');
  return Keypair.random().publicKey();
}

export async function addLord(engine: OpenEngine, callsign: string): Promise<string> {
  const address = await makeAddress();
  engine.register({ address, callsign });
  return address;
}

export function squad(vanguard = 0, ranger = 0, arcanist = 0, raider = 0): Squad {
  return { vanguard, ranger, arcanist, raider };
}

export function size(s: Squad): number {
  return s.vanguard + s.ranger + s.arcanist + s.raider;
}

export async function claim(engine: OpenEngine, address: string, q: number, r: number) {
  const commitment = String(1_000_000 + nextSalt++);
  return engine.claimStronghold({
    address, q, r, commitment, threatTier: 1, proof: {}, publicSignals: [commitment, '1', '10'],
  });
}

export async function seal(engine: OpenEngine, address: string, q: number, r: number, tier = 1) {
  const commitment = String(2_000_000 + nextSalt++);
  const cap = engine.getTile(q, r).reserveUnits;
  return engine.commitGarrison({
    address, q, r, commitment, threatTier: tier, proof: {}, publicSignals: [commitment, String(tier), String(cap)],
  });
}

export async function launch(
  engine: OpenEngine, address: string, fromQ: number, fromR: number, s: Squad,
): Promise<{ id: string; etaAt: number }> {
  const commitment = String(3_000_000 + nextSalt++);
  const res = await engine.launchStealthMarch({
    address, fromQ, fromR, marchCommitment: commitment, squadSize: size(s), proof: {},
    publicSignals: [commitment, String(size(s)), String(fromQ), String(fromR), String(engine.getMaxMarchRange()), '500'],
  });
  return res.march;
}

export function reveal(engine: OpenEngine, address: string, marchId: string, targetQ: number, targetR: number, s: Squad) {
  return engine.revealMarch({ address, marchId, targetQ, targetR, squad: s, salt: '1' });
}

/** Hands a neutral hex to a lord directly, bypassing combat. */
export function grant(engine: OpenEngine, address: string, q: number, r: number, reserveUnits = 10): OpenEngine {
  const tile = engine.getTile(q, r);
  tile.owner = address;
  tile.biome = 'meadow'; // terrain is random per seed; keep results comparable
  tile.neutralGuards = squad();
  tile.reserveUnits = reserveUnits;
  tile.lastHarvestAt = now();
  tile.deedTokenId = engine.nextDeedTokenId++;
  return tile;
}

/** Removes every Rift so a test controls exactly which ones exist. */
export function clearRifts(engine: OpenEngine): void {
  engine.rifts = [];
  engine.lastRiftSpawnAt = now() + 1e9;
}
