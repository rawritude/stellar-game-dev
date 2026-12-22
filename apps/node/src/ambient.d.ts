declare module 'snarkjs' {
  export const groth16: {
    verify(
      vkey: Record<string, unknown>,
      publicSignals: string[],
      proof: object,
    ): Promise<boolean>;
    fullProve(
      input: Record<string, string | number | bigint>,
      wasmFile: string,
      zkeyFile: string,
    ): Promise<{ proof: Record<string, unknown>; publicSignals: string[] }>;
  };
}

declare module '@hex-and-dagger/circuits/prover' {
  export type BigNumberish = bigint | number | string;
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
  export function randomFieldSalt(): string;
  export function loadVerificationKey(name: string): Record<string, unknown>;
}
