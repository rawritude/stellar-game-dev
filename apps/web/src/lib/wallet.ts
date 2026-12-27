import { sessionApprovalMessage, type SessionApproval } from '@hex-and-dagger/game-core';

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
  /** 'freighter' means any connected wallet. The name is kept because it is saved in players' browsers. */
  mode: 'quickplay' | 'freighter';
  /** Which wallet it is, as the Stellar Wallets Kit names it. */
  walletId?: string;
}

export type WalletSession = WalletIdentity;

export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

const loadWalletKit = async () => (await import('./walletKit')).StellarWalletsKit;

/** Thrown when the player backs out, so callers can stay quiet instead of showing an error. */
export class WalletCancelled extends Error {}

function walletError(err: unknown): Error {
  if (err instanceof Error) return err;
  const raw = typeof err === 'string' ? err : (err as { message?: unknown } | null)?.message;
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (/closed the modal/i.test(text)) return new WalletCancelled(text);
  if (/declin|reject|cancel|denied/i.test(text)) return new Error('You declined the request in your wallet.');
  return new Error(text || 'Your wallet did not answer. Unlock it and try again.');
}

const STORAGE_KEY = 'hex_dagger_wallet_v1';
const LORDS_KEY = 'hex_dagger_lords_v1';
const BROWSER_KEY_PREFIX = 'hex_dagger_browser_key_v2_';
const BROWSER_KEY_TTL_MS = 24 * 60 * 60 * 1000;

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

/** A key made in this browser, plus the wallet's signature that lets it play for the lord until it expires. */
interface BrowserKey extends SessionApproval {
  secret: string;
  walletSignature: string;
}

let cachedWalletSecret: string | null = null;
let cachedWalletKeypair: SignableKeypair | null = null;
let cachedBrowserKey: BrowserKey | null = null;
let browserKeyRegistration: { publicKey: string; promise: Promise<void> } | null = null;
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

function loadBrowserKey(address: string): BrowserKey | null {
  let key = cachedBrowserKey?.address === address ? cachedBrowserKey : null;
  if (!key) {
    try {
      key = JSON.parse(localStorage.getItem(BROWSER_KEY_PREFIX + address) ?? 'null') as BrowserKey | null;
    } catch {
      key = null;
    }
  }
  cachedBrowserKey = key && key.address === address && key.expiresAt - Date.now() > 60_000 ? key : null;
  return cachedBrowserKey;
}

function forgetBrowserKey(address: string): void {
  cachedBrowserKey = null;
  browserKeyRegistration = null;
  try {
    localStorage.removeItem(BROWSER_KEY_PREFIX + address);
  } catch {
    // ignore storage errors
  }
}

/** True when a connected wallet has not approved this browser yet, or its approval ran out. */
export function needsWalletSignIn(wallet: WalletIdentity | null): boolean {
  return Boolean(wallet && !wallet.secret && !loadBrowserKey(wallet.address));
}

/** Asks the wallet, once a day, to let a key made in this browser play for its lord. */
async function approveBrowserKey(address: string): Promise<void> {
  const [{ Keypair }, kit] = await Promise.all([loadStellarSdk(), loadWalletKit()]);
  const pair = Keypair.random();
  const approval: SessionApproval = {
    address,
    sessionPublicKey: pair.publicKey(),
    expiresAt: Date.now() + BROWSER_KEY_TTL_MS,
  };
  // Asked of the wallet directly: the kit would add a network, and signing in works on any of them
  const signed = await kit.selectedModule.signMessage(sessionApprovalMessage(approval), { address });
  if (!signed.signedMessage) throw walletError(null);
  if (signed.signerAddress && signed.signerAddress !== address) {
    throw new Error('Your wallet signed with a different account. Switch to the account you connected and try again.');
  }
  const walletSignature = signed.signedMessage;
  const key: BrowserKey = { ...approval, secret: pair.secret(), walletSignature };
  await registerBrowserKey(key);
  cachedBrowserKey = key;
  try {
    localStorage.setItem(BROWSER_KEY_PREFIX + address, JSON.stringify(key));
  } catch {
    // Without storage the wallet is asked again after a reload
  }
}

function registerBrowserKey({ secret: _secret, ...approval }: BrowserKey): Promise<void> {
  if (browserKeyRegistration?.publicKey !== approval.sessionPublicKey) {
    const entry = {
      publicKey: approval.sessionPublicKey,
      promise: (async () => {
        const res = await fetch('/api/action/register-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(approval),
        });
        if (res.ok) return;
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (res.status === 400 || res.status === 401) forgetBrowserKey(approval.address);
        throw new Error(data.error || `The server refused this wallet sign-in (${res.status})`);
      })(),
    };
    browserKeyRegistration = entry;
    entry.promise.catch(() => {
      if (browserKeyRegistration === entry) browserKeyRegistration = null;
    });
  }
  return browserKeyRegistration!.promise;
}

/**
 * A restarted server no longer knows this browser's key. Returns true when the wallet's approval can simply be
 * sent again, so the caller should retry; a Quick Play lord signs directly and has nothing to resend.
 */
export function resendWalletApproval(): boolean {
  const wallet = loadSavedWallet();
  if (!wallet || wallet.secret || !loadBrowserKey(wallet.address)) return false;
  browserKeyRegistration = null;
  return true;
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
    const key = loadBrowserKey(wallet.address);
    if (!key) throw new Error('Press Sign in at the top to play with your wallet.');
    await registerBrowserKey(key);
    const { Keypair } = await loadStellarSdk();
    signer = Keypair.fromSecret(key.secret) as unknown as SignableKeypair;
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

/** Every lord this browser has played as, so connecting or importing another one never loses a key. */
export function loadKnownLords(): WalletIdentity[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(LORDS_KEY) ?? '[]') as WalletIdentity[];
    return Array.isArray(parsed) ? parsed.filter((lord) => lord?.address?.startsWith('G')) : [];
  } catch {
    return [];
  }
}

export function saveWallet(wallet: WalletIdentity): void {
  invalidateSigningCache();
  const replaced = loadSavedWallet();
  const lords = new Map(loadKnownLords().map((lord) => [lord.address, lord]));
  for (const lord of [replaced, wallet]) {
    // Connecting a lord through the extension must not drop a key that was imported before
    if (lord) lords.set(lord.address, { ...lord, secret: lord.secret ?? lords.get(lord.address)?.secret });
  }
  try {
    localStorage.setItem(LORDS_KEY, JSON.stringify([...lords.values()]));
    localStorage.setItem(STORAGE_KEY, JSON.stringify(wallet));
  } catch {
    // ignore storage errors
  }
}

/** Finds the name a lord already plays under, so reconnecting does not rename them. */
type FindLord = (address: string) => { callsign: string; color: string } | undefined;

function describeLord(address: string, findLord?: FindLord): { callsign: string; color: string } {
  const known = loadKnownLords().find((lord) => lord.address === address) ?? findLord?.(address);
  return { callsign: known?.callsign || randomCallsign(), color: known?.color || randomColor() };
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
  findLord?: FindLord,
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
    ...describeLord(kp.publicKey(), findLord),
    mode: 'quickplay',
  };
  saveWallet(wallet);
  return wallet;
}

/** Lets the player pick a wallet and account. Nothing is saved until the wallet approves this browser. */
export async function connectWallet(findLord?: FindLord): Promise<WalletSession> {
  try {
    const kit = await loadWalletKit();
    const { address } = await kit.authModal();
    if (!loadBrowserKey(address)) await approveBrowserKey(address);
    const wallet: WalletSession = {
      address,
      ...describeLord(address, findLord),
      mode: 'freighter',
      walletId: kit.selectedModule.productId,
    };
    saveWallet(wallet);
    return wallet;
  } catch (err) {
    throw walletError(err);
  }
}

export async function signStellarXdr(
  unsignedXdr: string,
  networkPassphrase = TESTNET_PASSPHRASE,
): Promise<string> {
  const wallet = loadSavedWallet();
  if (!wallet) {
    throw new Error('No Stellar wallet connected — press Play or connect a wallet first.');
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

  try {
    const kit = await loadWalletKit();
    if (wallet.walletId) kit.setWallet(wallet.walletId);
    const signed = await kit.signTransaction(unsignedXdr, {
      networkPassphrase: resolvedPassphrase,
      address: wallet.address,
    });
    if (!signed.signedTxXdr) throw walletError(null);
    return signed.signedTxXdr;
  } catch (err) {
    throw walletError(err);
  }
}
