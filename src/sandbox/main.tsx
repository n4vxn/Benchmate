/**
 * Sandbox entry point.
 *
 * Stylesheets are the app's own (index.css tokens + side panel + workspace) so
 * the real UI looks exactly like the extension. The Chrome shim is installed
 * synchronously first; every app module (offscreen recorder, background engine,
 * side panel, workspace) is then loaded through dynamic imports in boot.tsx so
 * none of them can observe a missing `chrome` global.
 */
import '../index.css';
import '../sidepanel/sidepanel.css';
import '../workspace/styles/workspace.css';
import './sandbox.css';
import { installChromeShim } from './shim/install';

installChromeShim();

void import('./boot')
  .then(({ bootSandbox }) => bootSandbox())
  .catch((error: unknown) => {
    console.error('[sandbox] Fatal boot error', error);
    const container = document.getElementById('sandbox-root');
    if (!container) return;
    container.textContent = '';
    const box = document.createElement('div');
    box.className = 'tb-fatal';
    const title = document.createElement('h1');
    title.textContent = 'The sandbox could not start';
    const detail = document.createElement('p');
    detail.textContent = error instanceof Error ? error.message : String(error);
    box.append(title, detail);
    container.append(box);
  });
