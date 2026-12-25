import { Suspense, type ReactNode } from 'react';
import { ArrowLeft, LoaderCircle } from 'lucide-react';

interface DashboardOverlayProps {
  children: ReactNode;
  onExit: () => void;
}

function DashboardFallback() {
  return (
    <div className="tb-dash-loading" role="status" aria-live="polite">
      <LoaderCircle size={20} className="tb-spin" aria-hidden="true" />
      <span>Opening the workspace…</span>
    </div>
  );
}

/**
 * Full-viewport overlay that hosts the REAL workspace <WorkspaceApp /> (the
 * extension's full dashboard: sidebar, Home/library, session view, graph, chat,
 * review and settings). The workspace router owns window.location.hash while
 * this overlay is open; leaving unmounts WorkspaceApp and clears the hash.
 */
export function DashboardOverlay({ children, onExit }: DashboardOverlayProps) {
  return (
    <div className="tb-dash" role="dialog" aria-modal="true" aria-label="Ambient Notes workspace" data-testid="dashboard-overlay">
      <Suspense fallback={<DashboardFallback />}>{children}</Suspense>
      <button type="button" className="tb-dash-back" onClick={onExit} data-testid="dashboard-back" title="Close the workspace and go back to TubeLab">
        <ArrowLeft size={15} aria-hidden="true" />
        <span>Back to TubeLab</span>
      </button>
    </div>
  );
}
