import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import './styles/workspace.css';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { initTheme } from '../shared/theme';
import { WorkspaceApp } from './WorkspaceApp';

initTheme();

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <StrictMode>
      <TooltipProvider>
        <WorkspaceApp />
        <Toaster />
      </TooltipProvider>
    </StrictMode>,
  );
}
