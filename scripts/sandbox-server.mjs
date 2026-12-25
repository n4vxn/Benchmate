#!/usr/bin/env node
/**
 * Tiny static server for the built sandbox (dist/).
 *
 *   npm run build
 *   npm run sandbox:preview            # http://127.0.0.1:4173/sandbox.html
 *   PORT=8080 npm run sandbox:preview
 *
 * The same dist/ folder can be dropped on any static host (Netlify, Vercel,
 * Cloudflare Pages, GitHub Pages, S3, …): the sandbox is a plain static page
 * and all app routes are either query strings (?watch=slug) or hashes.
 * Supports Range requests so <video> seeking works.
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../dist', import.meta.url)));
const PORT = Number(process.env.PORT ?? process.argv[2] ?? 4173);
const HOST = process.env.HOST ?? '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

function fail(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(message);
}

function resolveRequestPath(rawUrl) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(rawUrl, 'http://localhost').pathname);
  } catch {
    return null;
  }
  if (pathname === '/' || pathname === '') pathname = '/sandbox.html';
  const filePath = resolve(ROOT, `.${pathname}`);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + sep)) return null;
  return filePath;
}

const server = createServer((req, res) => {
  if (!req.method || (req.method !== 'GET' && req.method !== 'HEAD')) {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end();
    return;
  }
  if (!existsSync(ROOT)) {
    fail(res, 500, 'dist/ was not found. Run `npm run build` first.');
    return;
  }
  const filePath = resolveRequestPath(req.url ?? '/');
  if (!filePath) {
    fail(res, 400, 'Bad request');
    return;
  }
  let stat;
  try {
    stat = statSync(filePath);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isFile()) {
    fail(res, 404, `Not found: ${req.url}`);
    return;
  }

  const type = MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
  const isMedia = type.startsWith('video/') || type.startsWith('image/');
  const baseHeaders = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': isMedia || filePath.includes(`${sep}assets${sep}`) ? 'public, max-age=3600' : 'no-cache',
  };

  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (!match) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    const start = match[1] === '' ? Math.max(0, stat.size - Number(match[2])) : Number(match[1]);
    const end = match[1] !== '' && match[2] !== '' ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': end - start + 1,
    });
    if (req.method === 'HEAD') res.end();
    else createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, { ...baseHeaders, 'Content-Length': stat.size });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  createReadStream(filePath).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`[sandbox] serving ${ROOT}`);
  console.log(`[sandbox] open http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}/sandbox.html`);
});
