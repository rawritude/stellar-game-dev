import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';
import { sessionApprovalMessage } from '@hex-and-dagger/game-core';
import { registerSessionKey, verifySessionApproval, verifySignedAction } from './auth.js';

const HOUR = 60 * 60 * 1000;

/** Signs the way wallets such as Varial (Freighter) do: SHA-256 over the SEP-53 prefix and the text. */
function walletSign(wallet: Keypair, message: string): string {
  const digest = createHash('sha256').update('Stellar Signed Message:\n').update(message, 'utf8').digest();
  return wallet.sign(digest).toString('base64');
}

function approve(wallet: Keypair, browser: Keypair, expiresAt = Date.now() + HOUR) {
  const approval = { address: wallet.publicKey(), sessionPublicKey: browser.publicKey(), expiresAt };
  return { ...approval, walletSignature: walletSign(wallet, sessionApprovalMessage(approval)) };
}

let clock = Date.now();
function act(address: string, signer: Keypair) {
  const body = { address, q: 1, r: 2 };
  const timestamp = String((clock += 1));
  const signature = signer.sign(Buffer.from(`${timestamp}:${JSON.stringify(body)}`)).toString('base64');
  return verifySignedAction({ address, timestamp, signature, body });
}

const wallet = Keypair.random();
const browser = Keypair.random();
const stranger = Keypair.random();
const approval = approve(wallet, browser);

assert.equal(verifySessionApproval(approval), true, 'the wallet owner can approve a browser key');
assert.equal(verifySessionApproval({ ...approval, sessionPublicKey: stranger.publicKey() }), false, 'not for another key');
assert.equal(verifySessionApproval({ ...approval, address: stranger.publicKey() }), false, 'not for another lord');
assert.equal(verifySessionApproval({ ...approval, expiresAt: approval.expiresAt + HOUR }), false, 'not for longer');
assert.equal(verifySessionApproval({ ...approval, walletSignature: 'nonsense' }), false, 'garbage is refused');
assert.equal(
  verifySessionApproval({ ...approval, expiresAt: Number.NaN }),
  false,
  'a missing expiry is refused, not a crash',
);
const rawSignature = wallet.sign(Buffer.from(sessionApprovalMessage(approval))).toString('base64');
assert.equal(verifySessionApproval({ ...approval, walletSignature: rawSignature }), false, 'only SEP-53 signatures count');

assert.equal(act(wallet.publicKey(), browser).ok, false, 'a browser key cannot act before it is registered');
registerSessionKey(approval);
const acted = act(wallet.publicKey(), browser);
assert.ok(acted.ok && acted.delegated, 'an approved browser key acts for its lord');
assert.equal(act(wallet.publicKey(), stranger).ok, false, 'other keys still cannot');
assert.equal(act(stranger.publicKey(), browser).ok, false, 'and it cannot act for anyone else');

const second = Keypair.random();
registerSessionKey(approve(wallet, second));
assert.ok(act(wallet.publicKey(), browser).ok && act(wallet.publicKey(), second).ok, 'two browsers can play at once');
for (let i = 0; i < 5; i += 1) registerSessionKey(approve(wallet, Keypair.random()));
assert.equal(act(wallet.publicKey(), browser).ok, false, 'the oldest browser is dropped past the limit');
assert.throws(() => registerSessionKey(approve(wallet, browser, Date.now() - 1)), /future/, 'expired approvals are refused');

console.log('auth.test.ts: extension wallet sign-in passed');
