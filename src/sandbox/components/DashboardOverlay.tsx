import { Suspense, type ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';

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
export function DashboardOverlay({ children }: DashboardOverlayProps) {
  return (
    <div
      className="tb-dash"
      role="region"
      aria-label="Benchmate workspace"
      data-testid="dashboard-overlay"
    >
      <Suspense fallback={<DashboardFallback />}>{children}</Suspense>
    </div>
  );
}
