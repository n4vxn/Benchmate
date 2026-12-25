import { createRoot } from 'react-dom/client';
import '../index.css';
import './sidepanel.css';
import { initTheme } from '../shared/theme';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { App } from './App';

initTheme();

const container = document.getElementById('app');
if (!container) throw new Error('Side panel root #app is missing');

createRoot(container).render(
  <TooltipProvider>
    <App />
    <Toaster position="bottom-center" className="toaster group sp-toaster" />
  </TooltipProvider>,
);
