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

interface FreighterWindowApi {
  isConnected?: () => Promise<boolean | { isConnected: boolean }>;
  requestAccess?: () => Promise<string | { address?: string; publicKey?: string }>;
  getAddress?: () => Promise<string | { address?: string }>;
  getPublicKey?: () => Promise<string>;
  signTransaction?: (
    xdr: string,
    opts?: { networkPassphrase?: string; address?: string },
  ) => Promise<string | { signedTxXdr?: string; signedXdr?: string; xdr?: string; error?: string }>;
}

const STORAGE_KEY = 'hex_dagger_wallet_v1';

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
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(wallet));
  } catch {
    // ignore storage errors
  }
}

export async function createQuickPlayWallet(customCallsign?: string): Promise<WalletIdentity> {
  const { Keypair } = await loadStellarSdk();
  const kp = Keypair.random();
  const wallet: WalletIdentity = {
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
  if (typeof window === 'undefined') return false;
  const w = window as unknown as { freighterApi?: FreighterWindowApi };
  return Boolean(w.freighterApi);
}

export async function connectFreighterWallet(customCallsign?: string): Promise<WalletIdentity> {
  const w = window as unknown as { freighterApi?: FreighterWindowApi };
  const api = w.freighterApi;
  if (!api) {
    throw new Error('Freighter wallet extension not detected. Use 1-click Quick Play instead!');
  }

  let address = '';
  if (api.requestAccess) {
    const res = await api.requestAccess();
    address = typeof res === 'string' ? res : res?.address || res?.publicKey || '';
  }
  if (!address && api.getAddress) {
    const res = await api.getAddress();
    address = typeof res === 'string' ? res : res?.address || '';
  }
  if (!address && api.getPublicKey) {
    address = await api.getPublicKey();
  }
  if (!address || !address.startsWith('G')) {
    throw new Error('Could not read Stellar public key from Freighter.');
  }

  const existing = loadSavedWallet();
  const wallet: WalletIdentity = {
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
  networkPassphrase: string,
): Promise<string> {
  const wallet = loadSavedWallet();
  if (!wallet) {
    throw new Error('No Stellar wallet connected — click Play or Connect Freighter first.');
  }

  // Prefer ephemeral Quick Play Ed25519 keypair when available
  if (wallet.secret) {
    const { Keypair, TransactionBuilder } = await loadStellarSdk();
    const kp = Keypair.fromSecret(wallet.secret);
    const tx = TransactionBuilder.fromXDR(unsignedXdr, networkPassphrase);
    tx.sign(kp);
    return tx.toXDR();
  }

  // Otherwise sign via Freighter / compatible Stellar browser extension
  const w = typeof window !== 'undefined'
    ? (window as unknown as { freighterApi?: FreighterWindowApi })
    : null;
  const api = w?.freighterApi;
  if (api?.signTransaction) {
    const res = await api.signTransaction(unsignedXdr, {
      networkPassphrase,
      address: wallet.address,
    });
    if (typeof res === 'string' && res.length > 0) return res;
    if (res && typeof res === 'object') {
      if (res.error) throw new Error(res.error);
      const signed = res.signedTxXdr || res.signedXdr || res.xdr;
      if (signed) return signed;
    }
    throw new Error('Freighter did not return a signed transaction XDR.');
  }

  throw new Error('Wallet cannot sign XDR — reconnect Freighter or create a Quick Play Lord.');
}
