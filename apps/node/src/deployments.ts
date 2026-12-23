import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DeployedContractsInfo } from '@hex-and-dagger/game-core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_TESTNET_DEPLOYMENTS_PATH = path.resolve(
  __dirname,
  '../../../deployments/testnet.json',
);

interface CachedDeployment {
  filePath: string;
  mtimeMs: number;
  size: number;
  data: DeployedContractsInfo;
}

let cachedDeployment: CachedDeployment | null = null;

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

function parseDeployedContracts(raw: unknown): DeployedContractsInfo | null {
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

  return info;
}

/**
 * Dynamically loads deployments/testnet.json with mtime/size caching so live
 * contract metadata becomes available over HTTP and WebSocket with zero restart.
 */
export function loadDeployedContracts(): DeployedContractsInfo | null {
  const filePath = process.env.DEPLOYMENTS_JSON_PATH || DEFAULT_TESTNET_DEPLOYMENTS_PATH;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    cachedDeployment = null;
    return null;
  }

  if (
    cachedDeployment &&
    cachedDeployment.filePath === filePath &&
    cachedDeployment.mtimeMs === stat.mtimeMs &&
    cachedDeployment.size === stat.size
  ) {
    return cachedDeployment.data;
  }

  try {
    const rawText = fs.readFileSync(filePath, 'utf8');
    const parsed = parseDeployedContracts(JSON.parse(rawText));
    if (!parsed) {
      cachedDeployment = null;
      return null;
    }
    cachedDeployment = {
      filePath,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      data: parsed,
    };
    return parsed;
  } catch {
    cachedDeployment = null;
    return null;
  }
}
