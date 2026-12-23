import React from 'react';
import { ShieldCheck, Sparkles } from 'lucide-react';

export interface ToastItem {
  id: number;
  kind: 'success' | 'error' | 'info';
  message: string;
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
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <ShieldCheck
                  size={15}
                  color={t.kind === 'error' ? '#fb7185' : t.kind === 'success' ? '#2dd4bf' : '#fbbf24'}
                  style={{ flexShrink: 0 }}
                />
                <span>{t.message}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
};
