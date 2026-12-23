type StellarSdkModule = typeof import('@stellar/stellar-sdk');

let stellarSdkPromise: Promise<StellarSdkModule> | null = null;

async function loadStellarSdk(): Promise<StellarSdkModule> {
  if (!stellarSdkPromise) {
    stellarSdkPromise = import('@stellar/stellar-sdk');
  }
  return stellarSdkPromise;
}

export interface WalletIdentity {
  address: string;
  secret?: string; // Present for local Quick Play Stellar Ed25519 keypair
  callsign: string;
  color: string;
  mode: 'quickplay' | 'freighter';
}

export type WalletSession = WalletIdentity;

export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

interface FreighterWindowApi {
  isConnected?: () => Promise<boolean | { isConnected: boolean }>;
  requestAccess?: () => Promise<string | { address?: string; publicKey?: string; error?: string | { message?: string } }>;
  getAddress?: () => Promise<string | { address?: string; error?: string | { message?: string } }>;
  getPublicKey?: () => Promise<string>;
  getNetworkDetails?: () => Promise<{ network?: string; networkPassphrase?: string }>;
  signTransaction?: (
    xdr: string,
    opts?: { networkPassphrase?: string; address?: string; network?: string },
  ) => Promise<string | { signedTxXdr?: string; signedXdr?: string; xdr?: string; error?: string | { message?: string } }>;
}

interface ExtensionWindow {
  freighterApi?: FreighterWindowApi;
  varial?: FreighterWindowApi;
  varialApi?: FreighterWindowApi;
}

function getExtensionWalletApi(): { api: FreighterWindowApi; label: string } | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as ExtensionWindow;
  if (w.freighterApi) return { api: w.freighterApi, label: 'Freighter' };
  if (w.varialApi) return { api: w.varialApi, label: 'Varial' };
  if (w.varial) return { api: w.varial, label: 'Varial' };
  return null;
}

function extractExtensionError(err: unknown, label: string): string {
  if (!err) return `${label} request was rejected.`;
  if (typeof err === 'string') {
    if (/declin|reject|cancel|denied/i.test(err)) {
      return `${label} request was rejected in the wallet extension.`;
    }
    return err;
  }
  if (typeof err === 'object') {
    const rec = err as { message?: unknown; error?: unknown };
    if (typeof rec.message === 'string' && rec.message.trim()) {
      return extractExtensionError(rec.message, label);
    }
    if (typeof rec.error === 'string' && rec.error.trim()) {
      return extractExtensionError(rec.error, label);
    }
  }
  return `${label} encountered an unexpected error.`;
}

const STORAGE_KEY = 'hex_dagger_wallet_v1';
const SESSION_KEY_PREFIX = 'hex_dagger_session_v1_';

export interface ActionAuthHeaders {
  address: string;
  timestamp: string;
  signature: string;
}

interface SignableKeypair {
  publicKey: () => string;
  secret: () => string;
  sign: (data: Uint8Array) => Uint8Array;
}

let cachedWalletSecret: string | null = null;
let cachedWalletKeypair: SignableKeypair | null = null;
let cachedSessionOwner: string | null = null;
let cachedSessionKeypair: SignableKeypair | null = null;
const registeredSessionKeys = new Set<string>();
const pendingSessionRegistrations = new Map<string, Promise<void>>();
let lastSignedTimestamp = 0;

function invalidateSigningCache(): void {
  cachedWalletSecret = null;
  cachedWalletKeypair = null;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function nextSignedTimestamp(): string {
  const now = Date.now();
  lastSignedTimestamp = now > lastSignedTimestamp ? now : lastSignedTimestamp + 1;
  return String(lastSignedTimestamp);
}

function getSessionStorageKey(address: string): string {
  return `${SESSION_KEY_PREFIX}${address}`;
}

async function getOrCreateSessionKeypair(ownerAddress: string): Promise<SignableKeypair> {
  if (cachedSessionOwner === ownerAddress && cachedSessionKeypair) {
    return cachedSessionKeypair;
  }

  const { Keypair } = await loadStellarSdk();
  const storageKey = getSessionStorageKey(ownerAddress);
  let kp: SignableKeypair | null = null;

  try {
    const raw = sessionStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as { secret?: string };
      if (typeof parsed?.secret === 'string' && parsed.secret.startsWith('S')) {
        kp = Keypair.fromSecret(parsed.secret) as unknown as SignableKeypair;
      }
    }
  } catch {
    kp = null;
  }

  if (!kp) {
    const generated = Keypair.random();
    kp = generated as unknown as SignableKeypair;
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({ secret: generated.secret() }));
    } catch {
      // ignore storage errors
    }
  }

  cachedSessionOwner = ownerAddress;
  cachedSessionKeypair = kp;
  return kp;
}

async function ensureSessionKeyRegistered(
  ownerAddress: string,
  sessionPublicKey: string,
): Promise<void> {
  const regKey = `${ownerAddress}:${sessionPublicKey}`;
  if (registeredSessionKeys.has(regKey)) return;

  const existing = pendingSessionRegistrations.get(regKey);
  if (existing) {
    await existing;
    return;
  }

  const promise = (async () => {
    const res = await fetch('/api/action/register-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        address: ownerAddress,
        sessionPublicKey,
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new Error(data.error || data.message || `Session key registration failed (${res.status})`);
    }
    registeredSessionKeys.add(regKey);
  })();

  pendingSessionRegistrations.set(regKey, promise);
  try {
    await promise;
  } finally {
    pendingSessionRegistrations.delete(regKey);
  }
}

export async function signActionPayload(
  body: Record<string, unknown>,
): Promise<ActionAuthHeaders | null> {
  const wallet = loadSavedWallet();
  if (!wallet) return null;
  if (typeof body.address === 'string' && body.address && body.address !== wallet.address) {
    return null;
  }

  let signer: SignableKeypair;
  if (wallet.secret) {
    if (!cachedWalletKeypair || cachedWalletSecret !== wallet.secret) {
      const { Keypair } = await loadStellarSdk();
      cachedWalletKeypair = Keypair.fromSecret(wallet.secret) as unknown as SignableKeypair;
      cachedWalletSecret = wallet.secret;
    }
    signer = cachedWalletKeypair;
  } else {
    signer = await getOrCreateSessionKeypair(wallet.address);
    await ensureSessionKeyRegistered(wallet.address, signer.publicKey());
  }

  const timestamp = nextSignedTimestamp();
  const message = `${timestamp}:${JSON.stringify(body ?? {})}`;
  const payloadBytes = new TextEncoder().encode(message);
  const sigBytes = signer.sign(payloadBytes);

  return {
    address: wallet.address,
    timestamp,
    signature: bytesToBase64(sigBytes),
  };
}

const FUN_PREFIXES = [
  'Baron',
  'Captain',
  'Duchess',
  'Chief',
  'Warden',
  'Grand',
  'Sir',
  'Lady',
  'Count',
  'Pickle',
];

const FUN_NOUNS = [
  'Shellbash',
  'Peepwing',
  'Fizzlepop',
  'Stabnib',
  'Goblinhop',
  'Snarkfang',
  'Jellymancer',
  'Bumblekeep',
  'Hexwobble',
  'Critterking',
];

const FUN_COLORS = [
  '#2dd4bf', // turquoise
  '#f472b6', // bubblegum pink
  '#fbbf24', // sunny gold
  '#38bdf8', // sky cyan
  '#a3e635', // lime green
  '#fb923c', // tangerine
  '#c084fc', // lavender purple
  '#fb7185', // coral
];

export function randomCallsign(): string {
  const p = FUN_PREFIXES[Math.floor(Math.random() * FUN_PREFIXES.length)];
  const n = FUN_NOUNS[Math.floor(Math.random() * FUN_NOUNS.length)];
  const num = Math.floor(10 + Math.random() * 89);
  return `${p} ${n} #${num}`;
}

export function randomColor(): string {
  return FUN_COLORS[Math.floor(Math.random() * FUN_COLORS.length)];
}

export function shortAddress(address: string): string {
  if (!address || address.length < 12) return address;
  return `${address.slice(0, 5)}…${address.slice(-4)}`;
}

export function loadSavedWallet(): WalletIdentity | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WalletIdentity;
    if (parsed?.address && parsed.address.startsWith('G')) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveWallet(wallet: WalletIdentity): void {
  invalidateSigningCache();
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(wallet));
  } catch {
    // ignore storage errors
  }
}

export async function createQuickPlayWallet(customCallsign?: string): Promise<WalletSession> {
  const { Keypair } = await loadStellarSdk();
  const kp = Keypair.random();
  const wallet: WalletSession = {
    address: kp.publicKey(),
    secret: kp.secret(),
    callsign: customCallsign?.trim() || randomCallsign(),
    color: randomColor(),
    mode: 'quickplay',
  };
  saveWallet(wallet);
  return wallet;
}

export async function importSecretWallet(
  secret: string,
  customCallsign?: string,
): Promise<WalletSession> {
  const trimmed = secret.trim();
  if (!trimmed) {
    throw new Error('Paste a Stellar secret key starting with "S".');
  }
  if (!trimmed.startsWith('S') || trimmed.length !== 56) {
    throw new Error('Invalid secret key format — expected a 56-character Stellar "S..." seed.');
  }

  const { Keypair } = await loadStellarSdk();
  let kp: InstanceType<typeof Keypair>;
  try {
    kp = Keypair.fromSecret(trimmed);
  } catch {
    throw new Error('Invalid Stellar secret key checksum. Double-check your "S..." Testnet backup key.');
  }

  const wallet: WalletSession = {
    address: kp.publicKey(),
    secret: kp.secret(),
    callsign: customCallsign?.trim() || randomCallsign(),
    color: randomColor(),
    mode: 'quickplay',
  };
  saveWallet(wallet);
  return wallet;
}

export function hasFreighterExtension(): boolean {
  return Boolean(getExtensionWalletApi());
}

export async function connectFreighterWallet(customCallsign?: string): Promise<WalletSession> {
  const detected = getExtensionWalletApi();
  if (!detected) {
    throw new Error('Freighter or Varial wallet extension not detected. Use Quick Play or import an S... Testnet key instead.');
  }
  const { api, label } = detected;

  let address = '';
  try {
    if (api.requestAccess) {
      const res = await api.requestAccess();
      if (res && typeof res === 'object' && res.error) {
        throw new Error(extractExtensionError(res.error, label));
      }
      address = typeof res === 'string' ? res : res?.address || res?.publicKey || '';
    }
    if (!address && api.getAddress) {
      const res = await api.getAddress();
      if (res && typeof res === 'object' && res.error) {
        throw new Error(extractExtensionError(res.error, label));
      }
      address = typeof res === 'string' ? res : res?.address || '';
    }
    if (!address && api.getPublicKey) {
      address = await api.getPublicKey();
    }
  } catch (err) {
    throw new Error(extractExtensionError(err, label));
  }

  if (!address || !address.startsWith('G')) {
    throw new Error(`Could not read a valid Stellar public key (G...) from ${label}.`);
  }

  const existing = loadSavedWallet();
  const wallet: WalletSession = {
    address,
    callsign: customCallsign?.trim() || existing?.callsign || randomCallsign(),
    color: existing?.color || randomColor(),
    mode: 'freighter',
  };
  saveWallet(wallet);
  return wallet;
}

export async function signStellarXdr(
  unsignedXdr: string,
  networkPassphrase = TESTNET_PASSPHRASE,
): Promise<string> {
  const wallet = loadSavedWallet();
  if (!wallet) {
    throw new Error('No Stellar wallet connected — click Play, Import S..., or Connect Freighter first.');
  }

  const resolvedPassphrase = networkPassphrase?.trim() || TESTNET_PASSPHRASE;

  // Prefer ephemeral Quick Play / imported Ed25519 keypair when available
  if (wallet.secret) {
    const { Keypair, TransactionBuilder } = await loadStellarSdk();
    const kp = Keypair.fromSecret(wallet.secret);
    const tx = TransactionBuilder.fromXDR(unsignedXdr, resolvedPassphrase);
    tx.sign(kp);
    return tx.toXDR();
  }

  // Otherwise sign via Freighter / Varial browser extension
  const detected = getExtensionWalletApi();
  if (!detected) {
    throw new Error('Freighter or Varial extension is not installed. Reconnect or switch to a Quick Play Lord.');
  }
  const { api, label } = detected;
  if (!api.signTransaction) {
    throw new Error(`${label} extension does not expose transaction signing. Update the extension or use Quick Play.`);
  }

  try {
    if (api.getNetworkDetails) {
      const net = await api.getNetworkDetails().catch(() => null);
      if (
        net?.networkPassphrase &&
        net.networkPassphrase !== resolvedPassphrase
      ) {
        throw new Error(
          `${label} is set to ${net.network || 'another network'}. Switch ${label} to Stellar Testnet and retry.`,
        );
      }
    }

    const res = await api.signTransaction(unsignedXdr, {
      networkPassphrase: resolvedPassphrase,
      address: wallet.address,
      network: resolvedPassphrase === TESTNET_PASSPHRASE ? 'TESTNET' : undefined,
    });
    if (typeof res === 'string' && res.length > 0) return res;
    if (res && typeof res === 'object') {
      if (res.error) throw new Error(extractExtensionError(res.error, label));
      const signed = res.signedTxXdr || res.signedXdr || res.xdr;
      if (signed) return signed;
    }
    throw new Error(`${label} did not return a signed transaction XDR.`);
  } catch (err) {
    throw new Error(extractExtensionError(err, label));
  }
}
