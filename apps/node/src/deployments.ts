import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DeployedContractsInfo } from '@hex-and-dagger/game-core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type DeploymentNetwork = 'testnet' | 'futurenet';

const DEFAULT_DEPLOYMENTS_PATHS: Record<DeploymentNetwork, string> = {
  testnet: path.resolve(__dirname, '../../../deployments/testnet.json'),
  futurenet: path.resolve(__dirname, '../../../deployments/futurenet.json'),
};

const DEFAULT_RPC_URLS: Record<DeploymentNetwork, string> = {
  testnet: 'https://soroban-testnet.stellar.org',
  futurenet: 'https://rpc-futurenet.stellar.org',
};

interface CachedDeployment {
  filePath: string;
  mtimeMs: number;
  size: number;
  data: DeployedContractsInfo;
  rpcUrl: string;
  deployer: string | null;
}

const cachedDeployments = new Map<DeploymentNetwork, CachedDeployment>();

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

function parseDeployedContracts(
  raw: unknown,
  network: DeploymentNetwork,
): { info: DeployedContractsInfo; rpcUrl: string; deployer: string | null } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const contractsObj = obj.contracts;
  if (!contractsObj || typeof contractsObj !== 'object' || Array.isArray(contractsObj)) {
    return null;
  }
  const c = contractsObj as Record<string, unknown>;
  if (
    !isNonEmptyString(obj.network) ||
    !isNonEmptyString(obj.explorerBase) ||
    !isNonEmptyString(obj.deployedAt) ||
    !isNonEmptyString(c.realm_gold) ||
    !isNonEmptyString(c.realm_assets) ||
    !isNonEmptyString(c.rift_oracle) ||
    !isNonEmptyString(c.zk_veil) ||
    !isNonEmptyString(c.realm_core)
  ) {
    return null;
  }

  const info: DeployedContractsInfo = {
    network: obj.network,
    explorerBase: obj.explorerBase,
    deployedAt: obj.deployedAt,
    contracts: {
      realm_gold: c.realm_gold,
      realm_assets: c.realm_assets,
      rift_oracle: c.rift_oracle,
      zk_veil: c.zk_veil,
      realm_core: c.realm_core,
    },
  };

  if (
    obj.verifications &&
    typeof obj.verifications === 'object' &&
    !Array.isArray(obj.verifications)
  ) {
    const v = obj.verifications as Record<string, unknown>;
    const verifications: NonNullable<DeployedContractsInfo['verifications']> = {};
    if (Array.isArray(v.vkeysUploaded)) {
      verifications.vkeysUploaded = v.vkeysUploaded.filter(
        (item): item is string => typeof item === 'string',
      );
    }
    if (typeof v.drandRound === 'number' && Number.isFinite(v.drandRound)) {
      verifications.drandRound = v.drandRound;
    }
    if (isNonEmptyString(v.drandTxHash)) {
      verifications.drandTxHash = v.drandTxHash;
    }
    if (typeof v.groth16VerifiedOnChain === 'boolean') {
      verifications.groth16VerifiedOnChain = v.groth16VerifiedOnChain;
    }
    if (isNonEmptyString(v.groth16TxHash)) {
      verifications.groth16TxHash = v.groth16TxHash;
    }
    if (Object.keys(verifications).length > 0) {
      info.verifications = verifications;
    }
  }

  const rpcUrl = isNonEmptyString(obj.rpcUrl) ? obj.rpcUrl : DEFAULT_RPC_URLS[network];
  const deployer = isNonEmptyString(obj.deployer) ? obj.deployer : null;
  return { info, rpcUrl, deployer };
}

function resolveDeploymentPath(network: DeploymentNetwork): string {
  if (network === 'futurenet') {
    return process.env.FUTURENET_DEPLOYMENTS_JSON_PATH || DEFAULT_DEPLOYMENTS_PATHS.futurenet;
  }
  return process.env.DEPLOYMENTS_JSON_PATH || DEFAULT_DEPLOYMENTS_PATHS.testnet;
}

function loadDeploymentEntry(network: DeploymentNetwork): CachedDeployment | null {
  const filePath = resolveDeploymentPath(network);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    cachedDeployments.delete(network);
    return null;
  }

  const cached = cachedDeployments.get(network);
  if (
    cached &&
    cached.filePath === filePath &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.size === stat.size
  ) {
    return cached;
  }

  try {
    const rawText = fs.readFileSync(filePath, 'utf8');
    const parsed = parseDeployedContracts(JSON.parse(rawText), network);
    if (!parsed) {
      cachedDeployments.delete(network);
      return null;
    }
    const entry: CachedDeployment = {
      filePath,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      data: parsed.info,
      rpcUrl: parsed.rpcUrl,
      deployer: parsed.deployer,
    };
    cachedDeployments.set(network, entry);
    return entry;
  } catch {
    cachedDeployments.delete(network);
    return null;
  }
}

/**
 * Dynamically loads deployments/<network>.json (allowlisted public fields only)
 * with mtime/size caching so live contract metadata streams over HTTP & WS with zero restart.
 */
export function loadDeployedContracts(
  network: DeploymentNetwork = 'testnet',
): DeployedContractsInfo | null {
  return loadDeploymentEntry(network)?.data ?? null;
}

/**
 * Returns public Soroban RPC configuration (rpcUrl, deployer public key, zk_veil contract ID)
 * for read-only simulateTransaction calls. Never reads or exposes secret keys.
 */
export function loadSorobanZkVeilConfig(network: DeploymentNetwork = 'testnet'): {
  rpcUrl: string;
  deployer: string;
  zkVeilContractId: string;
} | null {
  const entry = loadDeploymentEntry(network);
  if (!entry || !entry.deployer) return null;
  return {
    rpcUrl: entry.rpcUrl,
    deployer: entry.deployer,
    zkVeilContractId: entry.data.contracts.zk_veil,
  };
}
