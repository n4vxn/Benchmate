/**
 * Sandbox runtime bootstrap: the real Ambient Notes runtime, running inside a
 * normal web page.
 *
 *   • src/offscreen/index.ts        → real AudioCaptureController + MediaRecorder
 *                                      (registers its own onMessage listener)
 *   • src/background/engine.ts      → real Engine (IndexedDB, adapters, queue)
 *   • src/background/wiring.ts      → the SAME message/settings/tab wiring as
 *                                      src/background/index.ts (that file is
 *                                      intentionally NOT imported: it would
 *                                      create a second engine)
 *   • src/content/observers/generic → real GenericObserver on the dummy page
 *
 * Call installChromeShim() BEFORE calling this function.
 */
import { attachEngineRuntime } from '../background/wiring';
import { installContentBridge, type ContentBridgeHandle } from './content-bridge';
import { isSandboxVideoUrl } from './shim/bridge';
import type { Engine } from '../background/engine';

export interface SandboxRuntimeHandle {
  engine: Engine;
  contentBridge: ContentBridgeHandle;
  dispose(): void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function createSandboxRuntime(): Promise<SandboxRuntimeHandle> {
  // 1. Real offscreen document entry (side-effect import): registers the
  //    offscreen onMessage listener that drives the real AudioCaptureController.
  await import('../offscreen/index');

  // 2. Real background engine (IndexedDB storage, adapters, generation queue).
  const { Engine: RealEngine } = await import('../background/engine');
  const engine = new RealEngine();
  await engine.init();

  // 3. Shared background wiring — identical to the extension service worker,
  //    except TubeLab watch URLs are treated like YouTube video pages (the
  //    content bridge owns video switches).
  const wiring = attachEngineRuntime(engine, {
    logPrefix: '[sandbox]',
    ignoreUrlChange: isSandboxVideoUrl,
  });

  // 4. Real content observer on the dummy page (answers PING_CONTENT,
  //    GET_CONTENT_STATE, SET_OBSERVING and CAPTURE_FRAME_REQUEST).
  const contentBridge = installContentBridge();

  return {
    engine,
    contentBridge,
    dispose(): void {
      wiring.dispose();
      contentBridge.dispose();
    },
  };
}

/** Re-exported so error paths can format engine failures identically. */
export { messageOf };
