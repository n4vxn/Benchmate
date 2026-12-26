/**
 * Benchmate Cloudflare Worker proxy for Sarvam AI APIs.
 *
 * Holds `SARVAM_API_KEY` strictly as an encrypted Cloudflare Worker secret so
 * neither the Chrome extension nor the hosted sandbox ever ships a key.
 *
 * Only the 6 required Sarvam POST endpoints are allowlisted.
 */

export interface Env {
  SARVAM_API_KEY: string;
  SARVAM_ORIGIN?: string;
}

const ALLOWED_POST_PATHS = new Set<string>([
  '/speech-to-text',
  '/v2/systemone',
  '/v2/chat/completions',
  '/translate',
  '/v2/embeddings',
  '/text-to-speech',
  '/doc-ai/v1/job/extract',
]);

const ALLOWED_GET_PATTERNS: RegExp[] = [
  /^\/doc-ai\/v1\/job\/[A-Za-z0-9._-]+\/(status|results)$/,
];

function isAllowedRoute(method: string, pathname: string): boolean {
  if (method === 'POST') return ALLOWED_POST_PATHS.has(pathname);
  if (method === 'GET') return ALLOWED_GET_PATTERNS.some((pattern) => pattern.test(pathname));
  return false;
}

const BEARER_AUTH_PATHS = new Set<string>([
  '/v2/chat/completions',
  '/v2/embeddings',
]);

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin') || '*';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS, GET',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, api-subscription-key',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const headers = corsHeaders(request);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    const url = new URL(request.url);

    // Lightweight health check
    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      return new Response(
        JSON.stringify({
          ok: true,
          service: 'benchmate-api',
          configured: Boolean(env.SARVAM_API_KEY && env.SARVAM_API_KEY.trim()),
        }),
        { status: 200, headers: { ...headers, 'Content-Type': 'application/json' } },
      );
    }

    if (!isAllowedRoute(request.method, url.pathname)) {
      return new Response(
        JSON.stringify({ error: `Route not allowed: ${request.method} ${url.pathname}` }),
        { status: 404, headers: { ...headers, 'Content-Type': 'application/json' } },
      );
    }

    const apiKey = (env.SARVAM_API_KEY || '').trim();
    if (!apiKey) {
      return new Response(
        JSON.stringify({ error: 'Server secret SARVAM_API_KEY is not configured.' }),
        { status: 500, headers: { ...headers, 'Content-Type': 'application/json' } },
      );
    }

    const origin = (env.SARVAM_ORIGIN || 'https://api.sarvam.ai').replace(/\/+$/g, '');
    const upstreamUrl = `${origin}${url.pathname}${url.search}`;

    const upstreamHeaders = new Headers();
    const contentType = request.headers.get('Content-Type');
    if (contentType) upstreamHeaders.set('Content-Type', contentType);

    if (BEARER_AUTH_PATHS.has(url.pathname)) {
      upstreamHeaders.set('Authorization', `Bearer ${apiKey}`);
    } else {
      upstreamHeaders.set('api-subscription-key', apiKey);
    }

    try {
      const upstreamRes = await fetch(upstreamUrl, {
        method: request.method,
        headers: upstreamHeaders,
        body: request.method === 'GET' ? undefined : request.body,
      });

      const resHeaders = new Headers(upstreamRes.headers);
      for (const [k, v] of Object.entries(headers)) {
        resHeaders.set(k, v);
      }

      return new Response(upstreamRes.body, {
        status: upstreamRes.status,
        headers: resHeaders,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Upstream request failed';
      return new Response(JSON.stringify({ error: message }), {
        status: 502,
        headers: { ...headers, 'Content-Type': 'application/json' },
      });
    }
  },
};
