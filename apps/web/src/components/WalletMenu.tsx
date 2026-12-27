import React, { useState } from 'react';
import { Check, Copy, Droplets, ExternalLink, Plus, RefreshCw, Upload, Wallet } from 'lucide-react';
import { loadKnownLords, shortAddress, type WalletIdentity } from '../lib/wallet';
import type { OnChainDeedInfo } from '../lib/api';

export interface OnChainProps {
  onChainMode: boolean;
  onToggleOnChainMode: () => void;
  testnetXlmBalance: string | null;
  testnetGldBalance?: string | null;
  testnetNftBalance?: number | null;
  testnetOnChainDeeds?: OnChainDeedInfo[];
  testnetBalanceLoading: boolean;
  fundingTestnet: boolean;
  onFundTestnet: () => void;
  onRefreshTestnetBalance: () => void;
}

interface WalletMenuProps extends OnChainProps {
  wallet: WalletIdentity;
  callsign: string;
  realmAssetsContractId: string;
  busy?: boolean;
  onConnectWallet: () => void;
  onQuickPlay: () => void;
  onSwitchLord: (address: string) => void;
  onImportSecret: (secret: string) => Promise<void>;
  onClose: () => void;
}

const CopyButton: React.FC<{ text: string; what: string }> = ({ text, what }) => {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn-chunky btn-slate btn-sm"
      aria-label={copied ? 'Copied' : `Copy ${what}`}
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      }}
    >
      {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? 'Copied' : 'Copy'}
    </button>
  );
};

const amount = (value: string, digits: number) =>
  Number(value).toLocaleString(undefined, { maximumFractionDigits: digits });

export const WalletMenu: React.FC<WalletMenuProps> = ({
  wallet,
  callsign,
  realmAssetsContractId,
  busy,
  onConnectWallet,
  onQuickPlay,
  onSwitchLord,
  onImportSecret,
  onClose,
  onChainMode,
  onToggleOnChainMode,
  testnetXlmBalance,
  testnetGldBalance = null,
  testnetNftBalance = null,
  testnetOnChainDeeds = [],
  testnetBalanceLoading,
  fundingTestnet,
  onFundTestnet,
  onRefreshTestnetBalance,
}) => {
  const [revealSecret, setRevealSecret] = useState(false);
  const [importInput, setImportInput] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const otherLords = loadKnownLords().filter((lord) => lord.address !== wallet.address);
  const deedCount = testnetNftBalance ?? testnetOnChainDeeds.length;

  const importKey = async () => {
    setImportError(null);
    try {
      await onImportSecret(importInput);
      onClose();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'That is not a valid secret key');
    }
  };

  return (
    <div className="game-panel hud-popover wallet-popover" role="dialog" aria-label="Your lord">
      <div className="menu-row">
        <div style={{ minWidth: 0 }}>
          <div className="font-display menu-title">{callsign}</div>
          <div className="menu-note menu-ellipsis" title={wallet.address}>
            {wallet.secret ? 'This browser' : 'Your wallet'} · <span className="mono">{shortAddress(wallet.address)}</span>
          </div>
        </div>
        <CopyButton text={wallet.address} what="address" />
      </div>

      {otherLords.length > 0 && (
        <div className="menu-list" role="group" aria-label="Your other lords">
          {otherLords.map((lord) => (
            <button
              key={lord.address}
              type="button"
              className="today-row"
              disabled={busy}
              onClick={() => {
                onClose();
                onSwitchLord(lord.address);
              }}
            >
              <span className="wallet-dot" style={{ background: lord.color }} />
              <span className="menu-ellipsis">{lord.callsign}</span>
              <span className="menu-note">Switch</span>
            </button>
          ))}
        </div>
      )}

      <div className="menu-row">
        <button
          type="button"
          className="btn-chunky btn-purple btn-sm"
          style={{ flex: 1 }}
          disabled={busy}
          onClick={() => {
            onClose();
            onConnectWallet();
          }}
        >
          <Wallet size={13} /> Connect wallet
        </button>
        <button
          type="button"
          className="btn-chunky btn-slate btn-sm"
          disabled={busy}
          title="Start again as someone new. Your current lord stays in this menu."
          onClick={() => {
            onClose();
            onQuickPlay();
          }}
        >
          <Plus size={13} /> New lord
        </button>
      </div>

      <details className="fold">
        <summary>{wallet.secret ? 'Back up or import a key' : 'Import a key'}</summary>
        <div className="fold-body">
          {wallet.secret && (
            <>
              <div className="menu-note">
                This secret key is the only way to get {callsign} back in another browser. Never share it.
              </div>
              {revealSecret && <div className="mono key-secret-value">{wallet.secret}</div>}
              <div className="menu-row">
                <button type="button" className="btn-chunky btn-slate btn-sm" onClick={() => setRevealSecret((v) => !v)}>
                  {revealSecret ? 'Hide key' : 'Show key'}
                </button>
                <CopyButton text={wallet.secret} what="secret key" />
              </div>
            </>
          )}
          <form
            className="menu-row"
            onSubmit={(e) => {
              e.preventDefault();
              void importKey();
            }}
          >
            <input
              type="password"
              className="game-input mono"
              autoComplete="off"
              aria-label="Secret key to import"
              placeholder="Secret key (S…)"
              value={importInput}
              onChange={(e) => {
                setImportInput(e.target.value);
                setImportError(null);
              }}
            />
            <button type="submit" className="btn-chunky btn-gold btn-sm" disabled={busy || !importInput.trim()}>
              <Upload size={12} /> Import
            </button>
          </form>
          {importError && (
            <div role="alert" className="menu-note" style={{ color: '#fda4af' }}>
              {importError}
            </div>
          )}
        </div>
      </details>

      <details className="fold" open={onChainMode}>
        <summary>Stellar testnet{onChainMode ? ': on' : ''}</summary>
        <div className="fold-body">
          <div className="menu-row">
            <span className="menu-note">Also record your keeps, relics and proofs on the public test network.</span>
            <button
              type="button"
              role="switch"
              aria-checked={onChainMode}
              aria-label="Record on Stellar testnet"
              className={`toggle-switch ${onChainMode ? 'on' : ''}`}
              onClick={onToggleOnChainMode}
            >
              <span className="toggle-knob" />
            </button>
          </div>
          <div className="menu-row">
            <span className="mono" style={{ fontSize: 12, color: '#67e8f9' }}>
              {testnetBalanceLoading
                ? 'Loading balances…'
                : testnetXlmBalance === null
                  ? 'Not funded yet'
                  : `${amount(testnetXlmBalance, 2)} XLM · ${testnetGldBalance === null ? '—' : amount(testnetGldBalance, 1)} GLD`}
            </span>
            <button
              type="button"
              className="onchain-mini-icon-btn"
              disabled={testnetBalanceLoading}
              onClick={onRefreshTestnetBalance}
              aria-label="Refresh testnet balances"
            >
              <RefreshCw size={11} className={testnetBalanceLoading ? 'spin-slow' : ''} />
            </button>
          </div>
          <button
            type="button"
            className="btn-chunky btn-sky btn-sm"
            disabled={fundingTestnet || busy}
            onClick={onFundTestnet}
          >
            <Droplets size={13} /> {fundingTestnet ? 'Getting test funds…' : 'Get free test funds'}
          </button>
          <div className="menu-row menu-links">
            <a href={`https://stellar.expert/explorer/testnet/account/${wallet.address}`} target="_blank" rel="noreferrer">
              Account <ExternalLink size={10} />
            </a>
            <a
              href={`https://stellar.expert/explorer/testnet/contract/${realmAssetsContractId}`}
              target="_blank"
              rel="noreferrer"
              title={testnetOnChainDeeds.map((d) => `Deed #${d.tokenId} (${d.q},${d.r})`).join(', ') || undefined}
            >
              {deedCount} on-chain {deedCount === 1 ? 'deed' : 'deeds'} <ExternalLink size={10} />
            </a>
          </div>
        </div>
      </details>
    </div>
  );
};
