import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as snarkjs from 'snarkjs';
import {
  computeGarrisonCommitment,
  computeMarchCommitment,
} from '@hex-and-dagger/circuits/prover';
import type { Squad, TrapType } from '@hex-and-dagger/game-core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VKEYS_DIR = path.resolve(__dirname, '../../../circuits/build/vkeys');

export type CircuitName = 'garrison_commit' | 'scout_response' | 'stealth_march';

export interface Groth16Proof {
  pi_a: [string, string, string];
  pi_b: [[string, string], [string, string], [string, string]];
  pi_c: [string, string, string];
  protocol: string;
  curve: string;
}

const vkeyCache = new Map<CircuitName, { mtimeMs: number; vk: Record<string, unknown> }>();

export function clearVkeyCache(): void {
  vkeyCache.clear();
}

export function loadVkey(circuit: CircuitName): Record<string, unknown> {
  const filePath = path.join(VKEYS_DIR, `${circuit}_vk.json`);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing verification key for ${circuit} at ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  const existing = vkeyCache.get(circuit);
  if (existing && existing.mtimeMs === stat.mtimeMs) {
    return existing.vk;
  }

  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  vkeyCache.set(circuit, { mtimeMs: stat.mtimeMs, vk: parsed });
  return parsed;
}

export function preloadAllVkeys(): void {
  loadVkey('garrison_commit');
  loadVkey('scout_response');
  loadVkey('stealth_march');
}

function normalizeSignals(publicSignals: unknown): string[] {
  if (!Array.isArray(publicSignals)) {
    throw new Error('publicSignals must be an array');
  }
  return publicSignals.map((s) => String(s));
}

export async function verifyGroth16Proof(
  circuit: CircuitName,
  proof: unknown,
  publicSignals: unknown,
): Promise<{ verified: boolean; signals: string[] }> {
  if (!proof || typeof proof !== 'object') {
    return { verified: false, signals: [] };
  }
  let signals: string[];
  try {
    signals = normalizeSignals(publicSignals);
  } catch {
    return { verified: false, signals: [] };
  }

  try {
    const vk = loadVkey(circuit);
    const ok = await snarkjs.groth16.verify(vk, signals, proof as Groth16Proof);
    return { verified: Boolean(ok), signals };
  } catch {
    return { verified: false, signals };
  }
}

export async function verifyGarrisonPoseidon(params: {
  squad: Squad;
  trap: TrapType;
  salt: string | number | bigint;
  expectedCommitment: string;
}): Promise<{ ok: boolean; computed: string }> {
  const computed = await computeGarrisonCommitment({
    vanguard: params.squad.vanguard,
    ranger: params.squad.ranger,
    arcanist: params.squad.arcanist,
    raider: params.squad.raider,
    trap: params.trap,
    salt: params.salt,
  });
  return {
    ok: computed === String(params.expectedCommitment),
    computed,
  };
}

export async function verifyMarchPoseidon(params: {
  targetQ: number;
  targetR: number;
  squad: Squad;
  salt: string | number | bigint;
  expectedCommitment: string;
}): Promise<{ ok: boolean; computed: string }> {
  const computed = await computeMarchCommitment({
    targetQ: params.targetQ,
    targetR: params.targetR,
    vanguard: params.squad.vanguard,
    ranger: params.squad.ranger,
    arcanist: params.squad.arcanist,
    raider: params.squad.raider,
    salt: params.salt,
  });
  return {
    ok: computed === String(params.expectedCommitment),
    computed,
  };
}
