import { useCallback, useMemo } from 'react';
import type { ChatCitation, ChatMessage, SessionBundle } from '../../data/types';
import { answerSessionQuestionSmart } from '../../data';
import {
  addChatMessage,
  clearChatMessages,
  deleteChatMessage,
  getChatMessages,
} from '../../../storage/repository';
import type { ChatCitationRecord, ChatMessageRecord } from '../../../shared/types';
import {
  ChatConversation,
  type ChatAskResult,
  type ChatPersistence,
  type ChatPrefill,
} from './ChatConversation';

export type { ChatPrefill };
import { sessionChatSuggestions, youtubeCitationHref } from './utils';
import './session.css';

export interface ChatTabProps {
  bundle: SessionBundle;
  /**
   * Optional citation handler. When omitted, citation chips link out to the
   * original YouTube video at the cited moment.
   */
  onOpenCitation?: (citation: ChatCitation) => void;
  /** Text pushed into the composer from elsewhere (e.g. "Explain in chat" in Notes). */
  prefill?: ChatPrefill | null;
}

function toChatCitation(citation: ChatCitationRecord): ChatCitation {
  return {
    sessionId: citation.sessionId,
    sessionTitle: citation.sessionTitle,
    startTime: citation.startTime,
    label: citation.label,
  };
}

function toChatMessage(record: ChatMessageRecord): ChatMessage {
  return {
    id: record.id,
    role: record.role,
    text: record.content,
    citations: (record.citations ?? []).map(toChatCitation),
  };
}

/** Session-scoped local mock chat, grounded in this session's transcript + notes. */
export function ChatTab({ bundle, onOpenCitation, prefill }: ChatTabProps) {
  const sessionId = bundle.session.id;
  const title = bundle.session.title?.trim() || 'this session';

  const suggestions = useMemo(() => sessionChatSuggestions(bundle), [bundle]);

  const handleAsk = useCallback(
    async (question: string): Promise<ChatAskResult> => {
      const result = await answerSessionQuestionSmart(bundle, question);
      return { text: result.text, citations: result.citations ?? [] };
    },
    [bundle],
  );

  // Persist this session's conversation in IndexedDB. Stable per session so
  // the conversation reloads only when the session itself changes.
  const persistence = useMemo<ChatPersistence>(
    () => ({
      load: async () => {
        const records = await getChatMessages('session', sessionId);
        return records.map(toChatMessage);
      },
      saveUser: async (content) => {
        const record = await addChatMessage({
          scope: 'session',
          sessionId,
          role: 'user',
          content,
        });
        return toChatMessage(record);
      },
      saveAssistant: async (content, citations) => {
        const record = await addChatMessage({
          scope: 'session',
          sessionId,
          role: 'assistant',
          content,
          citations: citations.map((citation) => ({
            sessionId: citation.sessionId,
            sessionTitle: citation.sessionTitle,
            startTime: citation.startTime,
            label: citation.label,
          })),
        });
        return toChatMessage(record);
      },
      remove: async (id) => {
        await deleteChatMessage(id);
      },
      clear: async () => {
        await clearChatMessages('session', sessionId);
      },
    }),
    [sessionId],
  );

  return (
    <div className="chat-tab">
      <ChatConversation
        scopeKey={sessionId}
        scopeLabel="this session"
        intro={`Ask me anything about ${title}. I'll search this session's transcript and notes locally.`}
        suggestions={suggestions}
        onAsk={handleAsk}
        onCitationClick={onOpenCitation}
        citationHref={youtubeCitationHref}
        placeholder="Ask about this session…"
        notice="EmbeddingGemma 2 + Sarvam-105B with a key · local fallback offline · saved on this device"
        persistence={persistence}
        prefill={prefill}
      />
    </div>
  );
}
