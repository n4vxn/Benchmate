/**
 * Shared configuration, typed errors and HTTP helpers for the real Sarvam adapters.
 *
 * The API key only ever lives in memory and in request headers; it is never
 * logged, echoed into error messages or embedded in URLs.
 */

export const SARVAM_DEFAULT_BASE_URL = 'https://api.sarvam.ai';
export const SARVAM_PROXY_BASE_URL = 'https://benchmate-api.naveenov23.workers.dev';

/**
 * Returns a ready-to-use Sarvam config:
 * - If the user supplied their own key, calls `api.sarvam.ai` directly.
 * - Otherwise routes through the Benchmate Cloudflare Worker proxy, which
 *   injects the server-side `SARVAM_API_KEY` secret so no key is ever needed
 *   in the browser or extension.
 */
export function resolveSarvamRuntimeConfig(apiKey?: string | null): SarvamConfig {
  const clean = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (clean) {
    return { apiKey: clean, baseUrl: SARVAM_DEFAULT_BASE_URL };
  }
  return { apiKey: 'proxy', baseUrl: SARVAM_PROXY_BASE_URL };
}

export interface SarvamConfig {
  /** Sarvam subscription key. Required and non-empty after trimming. */
  apiKey: string;
  /** API origin. Defaults to `https://api.sarvam.ai`. */
  baseUrl?: string;
  /** Injectable fetch implementation (defaults to the global fetch). */
  fetchImpl?: typeof fetch;
  /** Doc AI polling interval in milliseconds. Defaults to 1000. */
  pollIntervalMs?: number;
  /** Doc AI polling timeout in milliseconds. Defaults to 60000. */
  pollTimeoutMs?: number;
  /** Injectable sleep used between retries and Doc AI polls (defaults to setTimeout). */
  sleepFn?: (ms: number) => Promise<void>;
  /** Retries for retryable failures (network errors, 408/409/425/429/5xx). Defaults to 2. */
  maxRetries?: number;
  /** Base delay for exponential retry backoff in milliseconds. Defaults to 400. */
  retryBaseDelayMs?: number;
}

export interface ResolvedSarvamConfig {
  apiKey: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
  pollIntervalMs: number;
  pollTimeoutMs: number;
  sleepFn: (ms: number) => Promise<void>;
  maxRetries: number;
  retryBaseDelayMs: number;
}

/** HTTP statuses that are worth retrying later. Status 0 (network failure) is also retryable. */
export function isRetryableSarvamStatus(status: number): boolean {
  if (!Number.isFinite(status)) return false;
  return status === 0 || status === 408 || status === 409 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

export interface SarvamApiErrorOptions {
  status?: number;
  body?: string;
  retryable?: boolean;
}

/** Typed error raised for every non-2xx, network or malformed response from Sarvam. */
export class SarvamApiError extends Error {
  readonly status: number;
  readonly body?: string;
  readonly retryable: boolean;

  constructor(message: string, options: SarvamApiErrorOptions = {}) {
    super(message);
    this.name = 'SarvamApiError';
    const status = typeof options.status === 'number' && Number.isFinite(options.status) ? options.status : 0;
    this.status = status;
    this.body = options.body;
    this.retryable = options.retryable ?? isRetryableSarvamStatus(status);
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

function defaultFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (typeof globalThis.fetch === 'function') {
    return globalThis.fetch(input, init);
  }
  return Promise.reject(new Error('global fetch is unavailable in this environment'));
}

function optionalNonNegativeInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

function optionalPositiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/** Validates the config and fills defaults. Throws when the API key is empty. */
export function resolveSarvamConfig(config: SarvamConfig): ResolvedSarvamConfig {
  const rawKey = config && typeof config === 'object' ? config.apiKey : '';
  const apiKey = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!apiKey) {
    throw new Error('Sarvam API key is required (set it in Settings or pass a non-empty apiKey).');
  }

  const rawBase = typeof config.baseUrl === 'string' ? config.baseUrl.trim() : '';
  const baseUrl = (rawBase || SARVAM_DEFAULT_BASE_URL).replace(/\/+$/g, '');
  const fetchImpl = typeof config.fetchImpl === 'function' ? config.fetchImpl : (defaultFetch as typeof fetch);
  const sleepFn = typeof config.sleepFn === 'function' ? config.sleepFn : defaultSleep;

  return {
    apiKey,
    baseUrl,
    fetchImpl,
    pollIntervalMs: Math.max(1, optionalNonNegativeInt(config.pollIntervalMs, 1000)),
    pollTimeoutMs: optionalPositiveInt(config.pollTimeoutMs, 60_000),
    sleepFn,
    maxRetries: optionalNonNegativeInt(config.maxRetries, 2),
    retryBaseDelayMs: optionalNonNegativeInt(config.retryBaseDelayMs, 400),
  };
}

/** Header bag for the subscription-key authenticated Sarvam endpoints. */
export function subscriptionHeaders(apiKey: string, extra?: Record<string, string>): Record<string, string> {
  return { 'api-subscription-key': apiKey, ...(extra ?? {}) };
}

/** Bearer + JSON headers for the Sarvam 105B chat-completions endpoint. */
export function bearerJsonHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };
}

export interface SarvamRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit | null;
}

export interface SarvamTextResponse {
  text: string;
  status: number;
}

function truncateForError(text: string, max = 2000): string {
  const clean = typeof text === 'string' ? text : '';
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function resolveUrl(config: ResolvedSarvamConfig, path: string): string {
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${config.baseUrl}${suffix}`;
}

/** Performs a request against Sarvam and returns the raw response text, throwing `SarvamApiError` on failure. */
function retryDelayMs(config: ResolvedSarvamConfig, attempt: number): number {
  const base = Math.max(0, config.retryBaseDelayMs);
  return Math.round(base * 2 ** attempt);
}

function readRetryAfterMs(response: Response): number | null {
  try {
    const raw = response?.headers?.get?.('retry-after');
    if (!raw) return null;
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds > 0) return Math.min(10_000, Math.round(seconds * 1000));
  } catch {
    // Ignore header parsing issues.
  }
  return null;
}

async function waitBeforeRetry(config: ResolvedSarvamConfig, attempt: number, extraMs: number | null): Promise<void> {
  const base = retryDelayMs(config, attempt);
  const delay = extraMs !== null ? Math.max(base, extraMs) : base;
  if (delay <= 0) return;
  try {
    await config.sleepFn(delay);
  } catch {
    // A failing test sleep function must not mask the original API error.
  }
}

/** Performs a request against Sarvam, retrying transient failures with exponential backoff. */
export async function sarvamFetchText(
  config: ResolvedSarvamConfig,
  path: string,
  init: SarvamRequestInit,
  label: string,
): Promise<SarvamTextResponse> {
  const url = resolveUrl(config, path);
  const maxRetries = Math.max(0, config.maxRetries);

  for (let attempt = 0; ; attempt += 1) {
    const canRetry = attempt < maxRetries;
    let response: Response;
    try {
      response = await config.fetchImpl(url, {
        method: init.method ?? 'GET',
        headers: init.headers,
        body: init.body ?? undefined,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (canRetry) {
        await waitBeforeRetry(config, attempt, null);
        continue;
      }
      throw new SarvamApiError(`${label}: network request failed (${detail})`, { status: 0, retryable: true });
    }

    const status = typeof response?.status === 'number' && Number.isFinite(response.status) ? response.status : 0;
    const ok = typeof response?.ok === 'boolean' ? response.ok : status >= 200 && status < 300;

    let text = '';
    try {
      if (response && typeof response.text === 'function') {
        text = await response.text();
      } else if (response && typeof response.json === 'function') {
        text = JSON.stringify(await response.json());
      }
    } catch (error) {
      if (!ok) {
        if (canRetry && isRetryableSarvamStatus(status)) {
          await waitBeforeRetry(config, attempt, readRetryAfterMs(response));
          continue;
        }
        throw new SarvamApiError(`${label} failed with HTTP ${status}`, {
          status,
          retryable: isRetryableSarvamStatus(status),
        });
      }
      const detail = error instanceof Error ? error.message : String(error);
      if (canRetry) {
        await waitBeforeRetry(config, attempt, null);
        continue;
      }
      throw new SarvamApiError(`${label}: could not read response body (${detail})`, { status: 0, retryable: true });
    }

    if (!ok) {
      const retryable = isRetryableSarvamStatus(status);
      if (canRetry && retryable) {
        await waitBeforeRetry(config, attempt, readRetryAfterMs(response));
        continue;
      }
      throw new SarvamApiError(`${label} failed with HTTP ${status}`, {
        status,
        body: truncateForError(text),
        retryable,
      });
    }

    return { text, status };
  }
}

/** JSON request helper: throws `SarvamApiError` on non-2xx, network failure or invalid JSON. */
export async function sarvamFetchJson<T = unknown>(
  config: ResolvedSarvamConfig,
  path: string,
  init: SarvamRequestInit,
  label: string,
): Promise<T> {
  const { text, status } = await sarvamFetchText(config, path, init, label);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new SarvamApiError(`${label}: response was not valid JSON`, {
      status,
      body: truncateForError(text, 1000),
      retryable: false,
    });
  }
}

/** Like `sarvamFetchJson`, but returns the raw text when the endpoint answers with non-JSON content. */
export async function sarvamFetchJsonOrText<T = unknown>(
  config: ResolvedSarvamConfig,
  path: string,
  init: SarvamRequestInit,
  label: string,
): Promise<T | string> {
  const { text } = await sarvamFetchText(config, path, init, label);
  try {
    return JSON.parse(text) as T;
  } catch {
    return text;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
