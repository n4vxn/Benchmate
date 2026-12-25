import { AudioLines, X } from 'lucide-react';
import { App as AmbientSidePanelApp } from '../../sidepanel/App';

interface SidePanelDrawerProps {
  open: boolean;
  /** False until the extension button has been clicked once (lazy mount). */
  mounted: boolean;
  onClose: () => void;
}

/**
 * Chrome-style side panel drawer. It renders the REAL side panel <App /> from
 * src/sidepanel/App.tsx — onboarding, capture card, live controls and recent
 * sessions are exactly what the installed extension shows. We only provide the
 * drawer chrome (slim strip + close button).
 */
export function SidePanelDrawer({ open, mounted, onClose }: SidePanelDrawerProps) {
  if (!mounted) return null;
  return (
    <aside
      className={`tb-drawer${open ? ' is-open' : ''}`}
      aria-label="Ambient Notes side panel"
      aria-hidden={!open}
      inert={!open}
      data-testid="side-panel-drawer"
      data-open={open ? 'true' : 'false'}
    >
      <div className="tb-drawer-strip">
        <span className="tb-drawer-strip-label">
          <AudioLines size={13} aria-hidden="true" />
          Side panel · live preview
        </span>
        <button type="button" className="tb-icon-btn" onClick={onClose} aria-label="Close side panel" title="Close side panel">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="tb-drawer-body">
        <AmbientSidePanelApp />
      </div>
    </aside>
  );
}
