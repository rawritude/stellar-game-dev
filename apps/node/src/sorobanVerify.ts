import {
  Account,
  Contract,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import {
  encodeGroth16ProofForSoroban,
  type NumericString,
  type SnarkjsProof,
} from '@hex-and-dagger/stellar-bridge';
import { loadSorobanZkVeilConfig } from './deployments.js';
import type { CircuitName } from './zk.js';

export const CIRCUIT_ID_MAP: Record<CircuitName, number> = {
  garrison_commit: 0,
  scout_response: 1,
  stealth_march: 2,
};

export interface SorobanVerifyResult {
  ok: true;
  verifiedOnSoroban: boolean;
  network: 'testnet';
  contractId: string;
  circuit: CircuitName;
  circuitId: number;
  latestLedger: number;
  cpuInstructions: number | null;
  minResourceFee: string | null;
  latencyMs: number;
  proofId?: string;
}

const DEFAULT_TESTNET_RPC_URL = 'https://soroban-testnet.stellar.org';

/**
 * Encodes a snarkjs BN254 Groth16 proof struct matching `contracts/zk-veil/src/lib.rs`:
 *   pub struct Groth16Proof {
 *     pub a: BytesN<64>,
 *     pub b: BytesN<128>,
 *     pub c: BytesN<64>,
 *   }
 * Soroban struct fields are serialized as an ScMap with alphabetically sorted Symbol keys.
 */
function encodeProofStructScVal(
  proof: SnarkjsProof,
  publicSignals: readonly NumericString[],
): { proofVal: xdr.ScVal; publicInputsVal: xdr.ScVal } {
  const encoded = encodeGroth16ProofForSoroban(proof, publicSignals);

  const proofVal = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('a'),
      val: xdr.ScVal.scvBytes(Buffer.from(encoded.a.bytes)),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('b'),
      val: xdr.ScVal.scvBytes(Buffer.from(encoded.b.bytes)),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('c'),
      val: xdr.ScVal.scvBytes(Buffer.from(encoded.c.bytes)),
    }),
  ]);

  const publicInputsVal = xdr.ScVal.scvVec(
    encoded.publicSignals.map((sig) =>
      nativeToScVal(BigInt(`0x${sig.hex}`), { type: 'u256' }),
    ),
  );

  return { proofVal, publicInputsVal };
}

function extractCpuInstructions(sim: rpc.Api.SimulateTransactionSuccessResponse): number | null {
  try {
    const rawCost = (sim as unknown as { cost?: { cpuInsns?: string | number } }).cost;
    if (rawCost?.cpuInsns !== undefined) {
      const n = Number(rawCost.cpuInsns);
      if (Number.isFinite(n)) return n;
    }
    const resources = sim.transactionData?.build?.().resources?.();
    const insns = resources?.instructions?.();
    if (typeof insns === 'number' && Number.isFinite(insns)) {
      return insns;
    }
  } catch {
    // Ignore optional metrics extraction errors
  }
  return null;
}

/**
 * Performs a read-only Soroban Testnet `simulateTransaction` call against the deployed
 * `zk_veil::verify_proof(circuit_id: u32, proof: Groth16Proof, public_inputs: Vec<U256>) -> bool`
 * contract using Protocol 25 CAP-74 native BN254 pairing check host functions.
 * Requires zero gas and zero signing.
 */
export async function verifyProofOnSorobanTestnet(params: {
  circuit: CircuitName;
  proof: SnarkjsProof;
  publicSignals: readonly NumericString[];
  proofId?: string;
}): Promise<SorobanVerifyResult> {
  const { circuit, proof, publicSignals, proofId } = params;
  const circuitId = CIRCUIT_ID_MAP[circuit];
  if (circuitId === undefined) {
    throw new Error(`Unsupported ZK circuit "${String(circuit)}" for Soroban verification`);
  }

  const config = loadSorobanZkVeilConfig('testnet');
  if (!config) {
    throw new Error(
      'Missing deployments/testnet.json configuration (requires public deployer and contracts.zk_veil)',
    );
  }

  const rpcUrl = config.rpcUrl || DEFAULT_TESTNET_RPC_URL;
  const contractId = config.zkVeilContractId;
  const { proofVal, publicInputsVal } = encodeProofStructScVal(proof, publicSignals);

  const contract = new Contract(contractId);
  const op = contract.call(
    'verify_proof',
    xdr.ScVal.scvU32(circuitId),
    proofVal,
    publicInputsVal,
  );

  // Read-only simulateTransaction requires a valid public source account; sequence is not consumed
  const sourceAccount = new Account(config.deployer, '0');
  const tx = new TransactionBuilder(sourceAccount, {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(op)
    .setTimeout(30)
    .build();

  const rpcServer = new rpc.Server(rpcUrl, { allowHttp: false });
  const startedAt = Date.now();
  const sim = await rpcServer.simulateTransaction(tx);
  const latencyMs = Date.now() - startedAt;

  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`Soroban Testnet simulateTransaction error: ${sim.error}`);
  }
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new Error('Soroban Testnet simulateTransaction returned no result');
  }

  const decodedReturn = scValToNative(sim.result.retval);
  const verifiedOnSoroban = Boolean(decodedReturn);
  const cpuInstructions = extractCpuInstructions(sim);
  const minResourceFee = sim.minResourceFee ?? null;

  return {
    ok: true,
    verifiedOnSoroban,
    network: 'testnet',
    contractId,
    circuit,
    circuitId,
    latestLedger: sim.latestLedger,
    cpuInstructions,
    minResourceFee,
    latencyMs,
    ...(proofId ? { proofId } : {}),
  };
}
