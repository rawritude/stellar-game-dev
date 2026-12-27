import React from 'react';

interface FoldCardProps {
  title: React.ReactNode;
  icon?: React.ReactNode;
  color?: string;
  /** Shown next to the title while closed, such as a count. */
  aside?: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
}

/** A panel section that stays one line tall until someone wants it. */
export const FoldCard: React.FC<FoldCardProps> = ({ title, icon, color = '#c4b5fd', aside, defaultOpen = false, children }) => {
  // Read once: later renders must not reopen what the player closed
  const [open] = React.useState(defaultOpen);
  return (
    <details className="game-card fold fold-card" open={open}>
      <summary style={{ color }}>
        {icon}
        <span>{title}</span>
        {aside !== undefined && <span className="fold-aside">{aside}</span>}
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  );
};
