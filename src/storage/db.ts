/**
 * IndexedDB bootstrap for the ambient notes extension.
 *
 * This module is imported from the background service worker, the offscreen
 * document and the background command handlers, so it must never touch
 * `window` or any other document-only global.
 */

export const DB_NAME = 'ambient-notes-db';
export const DB_VERSION = 3;

export const STORE_NAMES = {
  playlists: 'playlists',
  sessions: 'sessions',
  audioChunks: 'audioChunks',
  frames: 'frames',
  notes: 'notes',
  quizCards: 'quizCards',
  chatMessages: 'chatMessages',
  embeddings: 'embeddings',
} as const;

export type StoreName = (typeof STORE_NAMES)[keyof typeof STORE_NAMES];

/* -------------------------------------------------------------------------- */
/* Connection cache                                                           */
/* -------------------------------------------------------------------------- */

let cachedConnection: IDBDatabase | null = null;
let pendingOpen: Promise<IDBDatabase> | null = null;
/**
 * Bumped whenever the cached connection is closed on purpose. An in-flight
 * `indexedDB.open()` that started before the bump is discarded when it lands so
 * a closed connection can never be handed out again.
 */
let connectionEpoch = 0;
const closedConnections = new WeakSet<IDBDatabase>();

function markConnectionClosed(db: IDBDatabase): void {
  closedConnections.add(db);
  if (cachedConnection === db) cachedConnection = null;
}

/**
 * Creates any missing object store / index. Written defensively so the schema
 * is always complete after an upgrade, even if a previous upgrade was partial.
 */
function upgradeDatabase(db: IDBDatabase, tx: IDBTransaction | null): void {
  const ensureStore = (name: string, keyPath: string): IDBObjectStore | null => {
    if (db.objectStoreNames.contains(name)) {
      return tx ? tx.objectStore(name) : null;
    }
    return db.createObjectStore(name, { keyPath });
  };
  const ensureIndex = (store: IDBObjectStore | null, name: string, keyPath: string | string[]): void => {
    if (!store || store.indexNames.contains(name)) return;
    store.createIndex(name, keyPath, { unique: false });
  };

  ensureStore(STORE_NAMES.playlists, 'id');

  const sessions = ensureStore(STORE_NAMES.sessions, 'id');
  ensureIndex(sessions, 'videoId', 'videoId');
  ensureIndex(sessions, 'playlistId', 'playlistId');

  const audioChunks = ensureStore(STORE_NAMES.audioChunks, 'id');
  ensureIndex(audioChunks, 'sessionId', 'sessionId');
  ensureIndex(audioChunks, 'sessionId_startTime', ['sessionId', 'startTime']);

  const frames = ensureStore(STORE_NAMES.frames, 'id');
  ensureIndex(frames, 'sessionId', 'sessionId');

  const notes = ensureStore(STORE_NAMES.notes, 'id');
  ensureIndex(notes, 'sessionId', 'sessionId');

  const quizCards = ensureStore(STORE_NAMES.quizCards, 'id');
  ensureIndex(quizCards, 'sessionId', 'sessionId');

  const chatMessages = ensureStore(STORE_NAMES.chatMessages, 'id');
  ensureIndex(chatMessages, 'scope', 'scope');
  ensureIndex(chatMessages, 'sessionId', 'sessionId');

  const embeddings = ensureStore(STORE_NAMES.embeddings, 'id');
  ensureIndex(embeddings, 'sessionId', 'sessionId');
}

function assertSchema(db: IDBDatabase): void {
  const missing = Object.values(STORE_NAMES).filter((name) => !db.objectStoreNames.contains(name));
  if (missing.length > 0) {
    throw new Error(`Database "${DB_NAME}" is missing object stores: ${missing.join(', ')}`);
  }
}

/**
 * Opens (and caches) the shared IndexedDB connection.
 *
 * The connection is closed automatically when another context requests a
 * version upgrade (`versionchange`) or when the browser closes it, and the
 * cache is cleared so the next call reconnects.
 */
export function openDatabase(): Promise<IDBDatabase> {
  if (cachedConnection && !closedConnections.has(cachedConnection)) {
    return Promise.resolve(cachedConnection);
  }
  if (pendingOpen) return pendingOpen;

  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is not available in this context'));
  }

  const startEpoch = connectionEpoch;

  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      reject(error instanceof Error ? error : new Error(`Failed to open database "${DB_NAME}"`));
      return;
    }

    request.onupgradeneeded = () => {
      upgradeDatabase(request.result, request.transaction ?? null);
    };

    request.onsuccess = () => {
      const db = request.result;
      if (startEpoch !== connectionEpoch) {
        // The connection was explicitly closed while this open was in flight.
        closedConnections.add(db);
        try {
          db.close();
        } catch {
          // Ignore: the connection is being discarded anyway.
        }
        reject(new Error('Database was closed before the connection finished opening'));
        return;
      }

      try {
        assertSchema(db);
      } catch (error) {
        closedConnections.add(db);
        try {
          db.close();
        } catch {
          // Ignore: the connection is unusable.
        }
        reject(error instanceof Error ? error : new Error(`Database "${DB_NAME}" has an invalid schema`));
        return;
      }

      db.onversionchange = () => {
        markConnectionClosed(db);
        try {
          db.close();
        } catch {
          // Ignore: the connection is being closed for an upgrade.
        }
      };
      db.onclose = () => {
        // Fired when the browser closes the connection unexpectedly.
        markConnectionClosed(db);
      };

      cachedConnection = db;
      resolve(db);
    };

    request.onerror = () => {
      reject(request.error ?? new Error(`Failed to open database "${DB_NAME}"`));
    };

    request.onblocked = () => {
      // Do not reject: the open will proceed once the other connection closes.
      console.warn(`[storage] Opening "${DB_NAME}" v${DB_VERSION} is blocked by another connection.`);
    };
  });

  pendingOpen = opening;
  const clearPending = (): void => {
    if (pendingOpen === opening) pendingOpen = null;
  };
  opening.then(clearPending, clearPending);
  return opening;
}

/**
 * Closes the cached connection (if any). The database stays intact and the next
 * `openDatabase()` call transparently opens a fresh connection.
 */
export function closeDatabase(): void {
  connectionEpoch += 1;
  pendingOpen = null;
  const db = cachedConnection;
  cachedConnection = null;
  if (!db) return;

  closedConnections.add(db);
  db.onversionchange = null;
  db.onclose = null;
  try {
    db.close();
  } catch {
    // Ignore: closing an already-closed connection is harmless.
  }
}

/* -------------------------------------------------------------------------- */
/* Promise wrappers                                                           */
/* -------------------------------------------------------------------------- */

/** Resolves with the request result, rejects with the request's error. */
export function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

/**
 * Resolves once the transaction commits, rejects if it errors or aborts.
 * Attach this immediately after creating the transaction and before awaiting
 * any requests so the `complete` event can never be missed.
 */
export function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}
