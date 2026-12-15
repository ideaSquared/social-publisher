import type { ReactNode } from 'react';

/** "How this works": longer help, closed until asked for. */
export function HowThisWorks({ children }: { readonly children: ReactNode }) {
  return (
    <details className="how-it-works">
      <summary>How this works</summary>
      {children}
    </details>
  );
}
