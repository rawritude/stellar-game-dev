declare module '@hex-and-dagger/circuits/prover' {
  export type BigNumberish = bigint | number | string;

  export interface Groth16Proof {
    pi_a: [string, string, string];
    pi_b: [[string, string], [string, string], [string, string]];
    pi_c: [string, string, string];
    protocol: string;
    curve: string;
  }

  export function randomFieldSalt(): string;
  export function computeGarrisonCommitment(input: {
    vanguard: BigNumberish;
    ranger: BigNumberish;
    arcanist: BigNumberish;
    raider: BigNumberish;
    trap: BigNumberish;
    salt: BigNumberish;
  }): Promise<string>;
  export function computeMarchCommitment(input: {
    targetQ: BigNumberish;
    targetR: BigNumberish;
    vanguard: BigNumberish;
    ranger: BigNumberish;
    arcanist: BigNumberish;
    raider: BigNumberish;
    salt: BigNumberish;
  }): Promise<string>;

  export function proveGarrisonCommit(input: {
    vanguard: BigNumberish;
    ranger: BigNumberish;
    arcanist: BigNumberish;
    raider: BigNumberish;
    trap: BigNumberish;
    salt: BigNumberish;
    maxTotalUnits: BigNumberish;
  }): Promise<{
    proof: Groth16Proof;
    publicSignals: string[];
    commitment: string;
    threatTier: number;
    maxTotalUnits: number;
    proveTimeMs: number;
  }>;

  export function proveScoutResponse(input: {
    vanguard: BigNumberish;
    ranger: BigNumberish;
    arcanist: BigNumberish;
    raider: BigNumberish;
    trap: BigNumberish;
    salt: BigNumberish;
    commitment: BigNumberish;
    queryType: BigNumberish;
    threshold: BigNumberish;
  }): Promise<{
    proof: Groth16Proof;
    publicSignals: string[];
    meetsThreshold: boolean;
    commitment: string;
    queryType: number;
    threshold: number;
    proveTimeMs: number;
  }>;

  export function proveStealthMarch(input: {
    targetQ: BigNumberish;
    targetR: BigNumberish;
    vanguard: BigNumberish;
    ranger: BigNumberish;
    arcanist: BigNumberish;
    raider: BigNumberish;
    salt: BigNumberish;
    originQ: BigNumberish;
    originR: BigNumberish;
    maxRange: BigNumberish;
    maxSquadUnits: BigNumberish;
  }): Promise<{
    proof: Groth16Proof;
    publicSignals: string[];
    marchCommitment: string;
    squadSize: number;
    originQ: number;
    originR: number;
    maxRange: number;
    maxSquadUnits: number;
    proveTimeMs: number;
  }>;
}
