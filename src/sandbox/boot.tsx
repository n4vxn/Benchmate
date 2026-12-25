import { createRoot } from 'react-dom/client';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { initTheme } from '../shared/theme';
import { SandboxRoot } from './SandboxRoot';

/**
 * Starts the real runtime (after the Chrome shim is already installed) and then
 * mounts the dummy TubeLab site together with the real side panel and workspace.
 * Imported dynamically from main.tsx so every app module evaluates only after
 * globalThis.chrome exists.
 */
export async function bootSandbox(): Promise<void> {
  initTheme();

  const container = document.getElementById('sandbox-root');
  if (!container) throw new Error('Sandbox root #sandbox-root is missing');

  let runtimeError: string | null = null;
  try {
    const { createSandboxRuntime } = await import('./runtime');
    await createSandboxRuntime();
  } catch (error) {
    runtimeError = error instanceof Error ? error.message : String(error);
    console.error('[sandbox] Runtime failed to start', error);
  }

  createRoot(container).render(
    <TooltipProvider>
      <SandboxRoot runtimeError={runtimeError} />
      <Toaster position="bottom-center" />
    </TooltipProvider>,
  );
}
