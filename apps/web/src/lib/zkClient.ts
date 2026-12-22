import type { ScoutQueryType, Squad, TrapType } from '@hex-and-dagger/game-core';

// Browser BN254 Groth16 Prover + Local Secret Witness Vault
// Uses /snarkjs.min.js loaded on window.snarkjs and compiled artifacts in /circuits/

interface SnarkJsBrowser {
  groth16: {
    fullProve: (
      input: Record<string, string | number | bigint>,
      wasmPath: string,
      zkeyPath: string,
    ) => Promise<{ proof: Record<string, unknown>; publicSignals: string[] }>;
    verify: (
      vkey: Record<string, unknown>,
      publicSignals: string[],
      proof: Record<string, unknown>,
    ) => Promise<boolean>;
  };
}

export interface GarrisonWitness {
  q: number;
  r: number;
  squad: Squad;
  trap: TrapType;
  salt: string;
  commitment: string;
  threatTier: number;
  updatedAt: number;
}

export interface MarchWitness {
  marchId?: string;
  fromQ: number;
  fromR: number;
  targetQ: number;
  targetR: number;
  squad: Squad;
  salt: string;
  marchCommitment: string;
  squadSize: number;
  createdAt: number;
}

interface WitnessVault {
  garrisons: Record<string, GarrisonWitness>;
  marches: Record<string, MarchWitness>; // keyed by marchCommitment AND/OR marchId
}

function getSnarkJs(): SnarkJsBrowser {
  const w = window as unknown as { snarkjs?: SnarkJsBrowser };
  if (!w.snarkjs?.groth16) {
    throw new Error('snarkjs browser runtime not loaded! Check /snarkjs.min.js.');
  }
  return w.snarkjs;
}

export function randomFieldSalt(): string {
  const bytes = new Uint8Array(31);
  crypto.getRandomValues(bytes);
  let acc = 0n;
  for (const b of bytes) {
    acc = (acc << 8n) | BigInt(b);
  }
  return acc.toString(10);
}

function vaultKey(address: string): string {
  return `hex_dagger_zk_vault_${address}`;
}

export function tileCoordKey(q: number, r: number): string {
  return `${q},${r}`;
}

export function loadVault(address: string): WitnessVault {
  try {
    const raw = localStorage.getItem(vaultKey(address));
    if (!raw) return { garrisons: {}, marches: {} };
    const parsed = JSON.parse(raw) as Partial<WitnessVault>;
    return {
      garrisons: parsed.garrisons ?? {},
      marches: parsed.marches ?? {},
    };
  } catch {
    return { garrisons: {}, marches: {} };
  }
}

function saveVault(address: string, vault: WitnessVault): void {
  try {
    localStorage.setItem(vaultKey(address), JSON.stringify(vault));
  } catch {
    // ignore storage quota issues
  }
}

export function saveGarrisonWitness(address: string, witness: GarrisonWitness): void {
  const vault = loadVault(address);
  vault.garrisons[tileCoordKey(witness.q, witness.r)] = witness;
  saveVault(address, vault);
}

export function getGarrisonWitness(address: string, q: number, r: number): GarrisonWitness | null {
  const vault = loadVault(address);
  return vault.garrisons[tileCoordKey(q, r)] ?? null;
}

export function saveMarchWitness(address: string, witness: MarchWitness): void {
  const vault = loadVault(address);
  vault.marches[witness.marchCommitment] = witness;
  if (witness.marchId) {
    vault.marches[witness.marchId] = witness;
  }
  saveVault(address, vault);
}

export function getMarchWitness(
  address: string,
  marchId: string,
  marchCommitment?: string,
): MarchWitness | null {
  const vault = loadVault(address);
  return (
    vault.marches[marchId] ??
    (marchCommitment ? vault.marches[marchCommitment] : undefined) ??
    null
  );
}

export async function proveGarrisonCommitBrowser(params: {
  squad: Squad;
  trap: TrapType;
  maxTotalUnits: number;
  salt?: string;
}) {
  const snarkjs = getSnarkJs();
  const salt = params.salt ?? randomFieldSalt();
  const signals = {
    vanguard: String(Math.max(0, Math.floor(params.squad.vanguard))),
    ranger: String(Math.max(0, Math.floor(params.squad.ranger))),
    arcanist: String(Math.max(0, Math.floor(params.squad.arcanist))),
    raider: String(Math.max(0, Math.floor(params.squad.raider))),
    trap: String(params.trap),
    salt,
    maxTotalUnits: String(Math.max(0, Math.floor(params.maxTotalUnits))),
  };

  const t0 = performance.now();
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    signals,
    '/circuits/garrison_commit.wasm',
    '/circuits/garrison_commit_final.zkey',
  );
  const provingMs = Math.max(1, Math.round(performance.now() - t0));

  return {
    proof,
    publicSignals,
    commitment: publicSignals[0],
    threatTier: Number(publicSignals[1]),
    maxTotalUnits: Number(publicSignals[2]),
    salt,
    provingMs,
  };
}

export async function proveScoutResponseBrowser(params: {
  witness: GarrisonWitness;
  queryType: ScoutQueryType;
  threshold: number;
}) {
  const snarkjs = getSnarkJs();
  const signals = {
    vanguard: String(params.witness.squad.vanguard),
    ranger: String(params.witness.squad.ranger),
    arcanist: String(params.witness.squad.arcanist),
    raider: String(params.witness.squad.raider),
    trap: String(params.witness.trap),
    salt: params.witness.salt,
    commitment: params.witness.commitment,
    queryType: String(params.queryType),
    threshold: String(Math.max(0, Math.floor(params.threshold))),
  };

  const t0 = performance.now();
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    signals,
    '/circuits/scout_response.wasm',
    '/circuits/scout_response_final.zkey',
  );
  const provingMs = Math.max(1, Math.round(performance.now() - t0));

  return {
    proof,
    publicSignals,
    meetsThreshold: publicSignals[0] === '1',
    commitment: publicSignals[1],
    queryType: Number(publicSignals[2]),
    threshold: Number(publicSignals[3]),
    provingMs,
  };
}

export async function proveStealthMarchBrowser(params: {
  originQ: number;
  originR: number;
  targetQ: number;
  targetR: number;
  squad: Squad;
  maxRange: number;
  maxSquadUnits: number;
  salt?: string;
}) {
  const snarkjs = getSnarkJs();
  const salt = params.salt ?? randomFieldSalt();
  const signals = {
    targetQ: String(params.targetQ),
    targetR: String(params.targetR),
    vanguard: String(Math.max(0, Math.floor(params.squad.vanguard))),
    ranger: String(Math.max(0, Math.floor(params.squad.ranger))),
    arcanist: String(Math.max(0, Math.floor(params.squad.arcanist))),
    raider: String(Math.max(0, Math.floor(params.squad.raider))),
    salt,
    originQ: String(params.originQ),
    originR: String(params.originR),
    maxRange: String(params.maxRange),
    maxSquadUnits: String(Math.max(1, Math.floor(params.maxSquadUnits))),
  };

  const t0 = performance.now();
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    signals,
    '/circuits/stealth_march.wasm',
    '/circuits/stealth_march_final.zkey',
  );
  const provingMs = Math.max(1, Math.round(performance.now() - t0));

  return {
    proof,
    publicSignals,
    marchCommitment: publicSignals[0],
    squadSize: Number(publicSignals[1]),
    salt,
    provingMs,
  };
}
