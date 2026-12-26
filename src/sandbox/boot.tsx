import { useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { initTheme } from '../shared/theme';
import { DesktopOnlyGate, isMobileSandboxDevice } from './components/DesktopOnlyGate';
import { SandboxRoot } from './SandboxRoot';

async function mountRuntimeAndSandbox(root: Root): Promise<void> {
  let runtimeError: string | null = null;
  try {
    const { createSandboxRuntime } = await import('./runtime');
    await createSandboxRuntime();
  } catch (error) {
    runtimeError = error instanceof Error ? error.message : String(error);
    console.error('[sandbox] Runtime failed to start', error);
  }

  root.render(
    <TooltipProvider>
      <SandboxRoot runtimeError={runtimeError} />
      <Toaster position="top-center" closeButton duration={3500} />
    </TooltipProvider>,
  );
}

function MobileGateHost({ root }: { root: Root }) {
  const [starting, setStarting] = useState(false);

  const handleContinue = () => {
    setStarting(true);
    void mountRuntimeAndSandbox(root);
  };

  return <DesktopOnlyGate onContinue={handleContinue} starting={starting} />;
}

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

  const root = createRoot(container);

  if (isMobileSandboxDevice()) {
    document.title = 'Benchmate — Open on a desktop';
    root.render(<MobileGateHost root={root} />);
    return;
  }

  await mountRuntimeAndSandbox(root);
}
