import React from 'react';
import { ExternalLink, ShieldCheck, Sparkles } from 'lucide-react';

export interface ToastItem {
  id: number;
  kind: 'success' | 'error' | 'info';
  message: string;
  link?: {
    label: string;
    href: string;
  };
}

interface ZkProvingToastProps {
  provingLabel: string | null;
  toasts: ToastItem[];
  leftCollapsed?: boolean;
  hasBattleReport?: boolean;
}

export const ZkProvingToast: React.FC<ZkProvingToastProps> = ({
  provingLabel,
  toasts,
  leftCollapsed = false,
  hasBattleReport = false,
}) => {
  return (
    <>
      {provingLabel && (
        <div className="zk-overlay">
          <Sparkles size={22} color="#f0abfc" className="spin-slow" />
          <div>
            <div className="font-display" style={{ fontSize: 15, fontWeight: 700, color: '#fef08a' }}>
              Forging BN254 Groth16 ZK Proof…
            </div>
            <div style={{ fontSize: 12, color: '#d8b4fe' }}>
              {provingLabel} (running WASM prover in your browser!)
            </div>
          </div>
        </div>
      )}

      {toasts.length > 0 && (
        <div
          className={`toast-stack ${leftCollapsed ? 'left-collapsed' : ''} ${hasBattleReport ? 'has-battle-report' : ''}`}
        >
          {toasts.map((t) => (
            <div key={t.id} className={`toast-item toast-${t.kind}`}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7 }}>
                <ShieldCheck
                  size={15}
                  color={t.kind === 'error' ? '#fb7185' : t.kind === 'success' ? '#2dd4bf' : '#fbbf24'}
                  style={{ flexShrink: 0, marginTop: 2 }}
                />
                <div style={{ minWidth: 0 }}>
                  <span>{t.message}</span>
                  {t.link && (
                    <a
                      href={t.link.href}
                      target="_blank"
                      rel="noreferrer"
                      className="toast-tx-link mono"
                    >
                      <span>{t.link.label}</span>
                      <ExternalLink size={10} />
                    </a>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
};
