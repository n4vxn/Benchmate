/**
 * Workspace knowledge-graph helpers.
 *
 * Pure + async builders on top of the persisted library and `shared/graph`.
 * Everything is local and deterministic: no chrome.* APIs, no network.
 */

import {
  buildEgoGraph,
  buildLibraryGraph,
  relatedSessions,
  type GraphSessionInput,
  type LibraryGraph,
  type RelatedSession,
} from '../../shared/graph';
import type { LibraryData, PlaylistRecord } from '../../shared/types';
import { getLibraryData } from '../../storage/repository';

export interface RelatedSessionDetail extends RelatedSession {
  title: string;
  channel: string;
  playlistTitle: string | null;
  updatedAt: string;
}

export interface SessionGraphResult {
  graph: LibraryGraph;
  ego: LibraryGraph;
  related: RelatedSessionDetail[];
}

interface SessionMeta {
  title: string;
  channel: string;
  playlistTitle: string | null;
  updatedAt: string;
}

/** Flattens the library tree into its playlists + deduped session inputs. */
export function graphFromLibrary(library: LibraryData | null | undefined): LibraryGraph {
  const playlists: Array<Pick<PlaylistRecord, 'id' | 'title'>> = [];
  const playlistIds = new Set<string>();
  const sessions: GraphSessionInput[] = [];
  const seenSessions = new Set<string>();

  const addPlaylist = (playlist: PlaylistRecord | null | undefined): void => {
    if (!playlist || typeof playlist.id !== 'string' || playlist.id.length === 0) return;
    if (playlistIds.has(playlist.id)) return;
    playlistIds.add(playlist.id);
    playlists.push({ id: playlist.id, title: typeof playlist.title === 'string' ? playlist.title : '' });
  };

  const addSession = (
    item: LibraryData['standalone'][number] | null | undefined,
    groupPlaylist: PlaylistRecord | null,
    playlistTitle: string | null,
  ): void => {
    if (!item || typeof item.id !== 'string' || item.id.length === 0 || seenSessions.has(item.id)) return;
    seenSessions.add(item.id);
    const input = {
      id: item.id,
      title: typeof item.title === 'string' ? item.title : '',
      channel: typeof item.channel === 'string' ? item.channel : '',
      playlistId: item.playlistId ?? groupPlaylist?.id ?? null,
      playlistTitle: playlistTitle ?? null,
      concepts: Array.isArray(item.concepts) ? item.concepts : [],
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
      noteCount: typeof item.noteCount === 'number' && Number.isFinite(item.noteCount) ? item.noteCount : 0,
    };
    sessions.push(input);
  };

  for (const group of Array.isArray(library?.playlists) ? library!.playlists : []) {
    const playlist = group?.playlist ?? null;
    addPlaylist(playlist);
    const title =
      typeof playlist?.title === 'string' && playlist.title.trim() !== '' ? playlist.title.trim() : null;
    for (const item of Array.isArray(group?.sessions) ? group.sessions : []) {
      addSession(item, playlist, title);
    }
  }
  for (const item of Array.isArray(library?.standalone) ? library!.standalone : []) {
    addSession(item, null, null);
  }

  return buildLibraryGraph({ sessions, playlists });
}

/** Loads the full library graph from IndexedDB. */
export async function loadLibraryGraph(): Promise<LibraryGraph> {
  return graphFromLibrary(await getLibraryData());
}

/**
 * Builds the full library graph, the ego-graph around `sessionId` and the
 * session's related sessions enriched with library metadata. Unknown sessions
 * yield an empty ego-graph and no related sessions.
 */
export async function loadSessionGraph(sessionId: string): Promise<SessionGraphResult> {
  const library = await getLibraryData();
  const graph = graphFromLibrary(library);

  const meta = new Map<string, SessionMeta>();
  const addMeta = (
    item: { id: string; title?: string; channel?: string; updatedAt?: string } | null | undefined,
    playlistTitle: string | null,
  ): void => {
    if (!item || typeof item.id !== 'string' || item.id.length === 0 || meta.has(item.id)) return;
    meta.set(item.id, {
      title: typeof item.title === 'string' ? item.title : '',
      channel: typeof item.channel === 'string' ? item.channel : '',
      playlistTitle,
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
    });
  };

  for (const group of Array.isArray(library?.playlists) ? library.playlists : []) {
    const title =
      typeof group?.playlist?.title === 'string' && group.playlist.title.trim() !== ''
        ? group.playlist.title.trim()
        : null;
    for (const item of Array.isArray(group?.sessions) ? group.sessions : []) addMeta(item, title);
  }
  for (const item of Array.isArray(library?.standalone) ? library.standalone : []) addMeta(item, null);

  const validId = typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : '';
  const ego = validId ? buildEgoGraph(graph, validId) : { nodes: [], links: [] };
  const related: RelatedSessionDetail[] = [];
  if (validId) {
    for (const rel of relatedSessions(graph, validId)) {
      const info = meta.get(rel.sessionId);
      if (!info) continue;
      related.push({
        sessionId: rel.sessionId,
        title: info.title,
        channel: info.channel,
        playlistTitle: info.playlistTitle,
        updatedAt: info.updatedAt,
        weight: rel.weight,
        sharedConcepts: rel.sharedConcepts,
      });
    }
  }
  return { graph, ego, related };
}
