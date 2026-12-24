import React from 'react';
import { AlertTriangle, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  componentStack: string | null;
}

const UI_PREF_LOCAL_KEYS = [
  'hex_dagger_auto_reveal',
  'hex_dagger_onchain_mode',
  'hex_dagger_sfx_muted',
  'hex_dagger_bgm_enabled',
];

function clearNonWalletUiCache(): void {
  try {
    for (const key of UI_PREF_LOCAL_KEYS) {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore storage access errors
  }

  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const key = sessionStorage.key(i);
      if (key && key.startsWith('hex_dagger_chronicle_')) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      sessionStorage.removeItem(key);
    }
  } catch {
    // ignore storage access errors
  }
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      componentStack: null,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      error,
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    this.setState({
      error,
      componentStack: info.componentStack || null,
    });
    // Keep a concise console error for diagnostics without leaking storage secrets
    console.error('[ErrorBoundary] Unhandled render error:', error);
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  private handleResetCacheAndReload = (): void => {
    clearNonWalletUiCache();
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const summary = this.state.error?.message?.trim() || 'An unexpected rendering error interrupted the Atlas.';

    return (
      <div
        role="alert"
        style={{
          position: 'fixed',
          inset: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 20,
          background:
            'radial-gradient(circle at 50% 25%, rgba(88, 28, 135, 0.32) 0%, rgba(12, 9, 28, 0.96) 65%)',
          color: '#f8fafc',
          zIndex: 9999,
        }}
      >
        <div
          className="game-panel"
          style={{
            width: '100%',
            maxWidth: 460,
            padding: 20,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            border: '2px solid rgba(251, 191, 36, 0.45)',
            boxShadow: '0 20px 60px rgba(0, 0, 0, 0.65)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
            <div
              style={{
                width: 42,
                height: 42,
                borderRadius: 12,
                background: 'rgba(245, 158, 11, 0.16)',
                border: '1.5px solid rgba(251, 191, 36, 0.5)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <AlertTriangle size={22} color="#fbbf24" />
            </div>
            <div style={{ minWidth: 0 }}>
              <div
                className="font-display"
                style={{ fontSize: 18, fontWeight: 700, color: '#fef08a', lineHeight: 1.15 }}
              >
                Atlas Interrupted
              </div>
              <div style={{ fontSize: 12, color: '#cbd5e1', marginTop: 2 }}>
                HEX &amp; DAGGER hit an unexpected UI error and paused safely.
              </div>
            </div>
          </div>

          <div
            className="game-card mono"
            style={{
              padding: '9px 11px',
              fontSize: 11.5,
              color: '#fda4af',
              background: 'rgba(15, 10, 32, 0.85)',
              borderColor: 'rgba(251, 113, 133, 0.35)',
              wordBreak: 'break-word',
              maxHeight: 120,
              overflowY: 'auto',
              lineHeight: 1.4,
            }}
          >
            {summary}
          </div>

          {this.state.componentStack && (
            <details style={{ fontSize: 10.5, color: '#94a3b8' }}>
              <summary style={{ cursor: 'pointer', userSelect: 'none', color: '#c4b5fd', fontWeight: 600 }}>
                Technical Stack Details
              </summary>
              <pre
                className="mono"
                style={{
                  marginTop: 6,
                  padding: 8,
                  borderRadius: 8,
                  background: 'rgba(10, 7, 24, 0.8)',
                  color: '#cbd5e1',
                  fontSize: 9.5,
                  maxHeight: 130,
                  overflow: 'auto',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {this.state.componentStack.trim()}
              </pre>
            </details>
          )}

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 9px',
              borderRadius: 8,
              background: 'rgba(13, 148, 136, 0.14)',
              border: '1px solid rgba(45, 212, 191, 0.35)',
              fontSize: 11,
              color: '#99f6e4',
            }}
          >
            <ShieldCheck size={14} color="#2dd4bf" style={{ flexShrink: 0 }} />
            <span>
              Your Stellar wallet keypair and local ZK witness vault are preserved during cache reset.
            </span>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
            <button
              type="button"
              className="btn-chunky btn-gold"
              style={{ flex: 1, minWidth: 150, padding: '9px 12px', fontSize: 12.5 }}
              onClick={this.handleReload}
            >
              <RotateCcw size={14} />
              Reload Atlas
            </button>
            <button
              type="button"
              className="btn-chunky btn-slate"
              style={{ flex: 1, minWidth: 185, padding: '9px 12px', fontSize: 12 }}
              onClick={this.handleResetCacheAndReload}
            >
              <Trash2 size={14} />
              Reset Local Cache &amp; Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
