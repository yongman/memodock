import { t, formatNumber, providerLabel, locale } from '../i18n.js';
import { FormEvent, KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { formatRelativeDate, request } from '../api.js';
import { createClientId } from '../client-id.js';
import { Icon } from '../components/Icons.js';
import { MarkdownView } from '../components/MarkdownView.js';
import type { ConversationSummary, Message } from '../types.js';

type ChatSettings = {
  provider?: string;
  model?: string | null;
  localReason: string | null;
};

function localExplanation(reason?: string | null) {
  switch (reason) {
    case 'local_first': return t('Local-first processing is on. Turn it off in Privacy settings to use the model.');
    case 'cloud_disabled': return t('Cloud processing is disabled in Privacy settings.');
    case 'missing_model': return t('Enter a model name in Settings to use this provider.');
    case 'missing_key': return t('Enter an API key for this provider to use it in chat.');
    case 'invalid_key': return t('The saved API key could not be read. Check encryption settings and save the key again.');
    case 'invalid_endpoint': return t('Check the provider URL.');
    case 'private_evidence': return t('Privacy settings exclude all matches from model requests.');
    case 'no_evidence': return t('No matches in the selected scope. The question stayed local and the model was skipped.');
    case 'empty_response': return t('The provider returned an empty answer. Showing local evidence.');
    case 'provider_error': return t('The model request failed. Check the endpoint, model and API key. Showing local evidence.');
  }
}

function AnswerTrace({ metadata }: { metadata: NonNullable<Message['processingMetadata']> }) {
  const cloud = metadata.channel === 'cloud';
  // Older empty completions used the filtered evidence. Exceptions used all matches.
  const fallback = metadata.provider === 'local-fallback';
  const reason = metadata.localReason ?? (fallback ? 'provider_error' : null);
  const model = cloud && metadata.model ? metadata.model : 'local-evidence-v1';
  let counts;
  if (metadata.retrievedCount && metadata.policyAllowedCount != null) {
    counts = t('Matches {total} · Permitted for model use {allowed}', {
      total: metadata.retrievedCount, allowed: metadata.policyAllowedCount
    });
  } else if (!fallback && metadata.excludedCount) {
    counts = t('Excluded for privacy: {count}', { count: metadata.excludedCount });
  }
  return (
    <div className="chat-trace-meta">
      <span>{t('Channel')} {cloud ? t('Cloud') : t('Local')}</span>
      <span>·</span>
      <span>{t('Model')} {model}</span>
      <span>·</span>
      {reason !== 'no_evidence' && (
        <span>{t('Scope')} {!fallback && metadata.scope === 'policy-allowed-content' ? t('Allowed by policy') : t('All matches')}</span>
      )}
      {counts && (
        <>
          <span>·</span>
          <span>{counts}</span>
        </>
      )}
      {localExplanation(reason)}
    </div>
  );
}

export function AiPage({
  onOpen,
  onStatus
}: {
  onOpen: (id: string, trigger?: HTMLElement) => void;
  onStatus: (message: string) => void;
}) {
  const STARTER_PROMPTS = [
    t('What decisions or tasks have I recorded recently?'),
    t('Summarize my notes on architecture and technology choices.'),
    t('What themes do my favorites have in common?')
  ];

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [settings, setSettings] = useState<ChatSettings | null>();
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState('');
  const [scope, setScope] = useState<'all' | 'inbox' | 'favorites'>('all');
  const [asking, setAsking] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const settingsRequest = useRef<AbortController | null>(null);

  const loadConversations = async () => {
    try {
      const data = await request('/api/v1/ai/conversations');
      setConversations(data.conversations ?? []);
    } catch {
      // Optional conversation list.
    }
  };

  const refreshSettings = useCallback(async () => {
    settingsRequest.current?.abort();
    const controller = new AbortController();
    settingsRequest.current = controller;
    setSettings(undefined);
    try {
      const data = await request('/api/v1/settings/providers/active', { signal: controller.signal });
      if (!controller.signal.aborted) setSettings(data);
    } catch {
      if (!controller.signal.aborted) setSettings(null);
    }
  }, []);

  useEffect(() => {
    void loadConversations();
    void refreshSettings();
    const onReturn = () => {
      if (!document.hidden) void refreshSettings();
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      settingsRequest.current?.abort();
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [refreshSettings]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, asking]);

  const openConversation = async (id: string) => {
    try {
      const data = await request(`/api/v1/ai/conversations/${id}`);
      setConversationId(id);
      setMessages(data.messages ?? []);
      setShowHistory(false);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not load conversation'));
    }
  };

  const startNewChat = () => {
    void refreshSettings();
    setConversationId(undefined);
    setMessages([]);
    setShowHistory(false);
  };

  const askQuestion = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || asking) return;
    setQuestion('');
    setMessages((previous) => [
      ...previous,
      { id: createClientId(), role: 'user', content: trimmed, createdAt: new Date().toISOString() }
    ]);
    setAsking(true);
    try {
      const data = await request('/api/v1/ai/ask', {
        method: 'POST',
        headers: { 'Accept-Language': locale },
        body: JSON.stringify({ question: trimmed, conversationId, view: scope })
      });
      setConversationId(data.conversationId);
      setMessages((previous) => [...previous, { ...data.message, role: 'assistant' }]);
      void loadConversations();
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not get an answer'));
    } finally {
      setAsking(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void askQuestion(question);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void askQuestion(question);
    }
  };

  function chatMode() {
    if (settings === undefined) return t('Loading model…');
    if (!settings) return t('Could not load settings');
    if (!settings.model || !settings.provider || settings.provider === 'none') return t('Local evidence');
    const model = `${providerLabel(settings.provider)} · ${settings.model}`;
    return settings.localReason ? t('Local evidence · {model} inactive', { model }) : t('Configured model · {model}', { model });
  }
  const explanation = localExplanation(settings?.localReason);

  return (
    <div className="page-body ai-page">
      <div className="page-heading">
        <div>
          <h1>{t('Ask your library')}</h1>
          <p className="page-subtitle">{t('Answers cite your library. The configured model is called only when matching evidence can be shared under your privacy settings.')}</p>
        </div>
        <div className="page-heading-actions">
          <button
            type="button"
            className={`secondary-button btn-sm ${showHistory ? 'active' : ''}`}
            onClick={() => setShowHistory((v) => !v)}
          >
            <Icon name="history" size={14} />
            <span>{t('Chat history')} ({formatNumber(conversations.length)})</span>
          </button>
          <button type="button" className="secondary-button btn-sm" onClick={startNewChat}>
            <Icon name="plus" size={14} />
            <span>{t('New chat')}</span>
          </button>
        </div>
      </div>

      <div className={`ai-workspace ${showHistory ? 'has-history' : ''}`}>
        {showHistory && (
          <aside className="ai-history-panel" aria-label={t('Chat history')}>
            <div className="ai-history-head">
              <span className="section-label">{t('Recent chats')}</span>
              <button type="button" className="ghost-icon-btn" onClick={() => setShowHistory(false)} aria-label={t('Hide history')}>
                <Icon name="close" size={14} />
              </button>
            </div>
            {conversations.length === 0 ? (
              <p className="muted small-copy empty-inline">{t('No conversations yet')}</p>
            ) : (
              <div className="ai-history-list">
                {conversations.map((conv) => (
                  <button
                    key={conv.id}
                    type="button"
                    className={conversationId === conv.id ? 'ai-history-item active' : 'ai-history-item'}
                    onClick={() => void openConversation(conv.id)}
                  >
                    <strong>{conv.title || t('Untitled chat')}</strong>
                    <small>{formatRelativeDate(conv.updatedAt)}</small>
                  </button>
                ))}
              </div>
            )}
          </aside>
        )}

        <section className="chat-surface">
          <div className="chat-topbar">
            <div className="segmented-mini" role="group" aria-label={t('Search scope')}>
              {([
                ['all', t('Entire library')],
                ['inbox', t('Inbox only')],
                ['favorites', t('Favorites only')]
              ] as const).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  className={scope === val ? 'seg-btn active' : 'seg-btn'}
                  onClick={() => setScope(val)}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <span className="provider-pill" role="status">
              <Icon name="shield" size={12} />
              <span>{chatMode()}</span>
            </span>
            {explanation && <span className="muted small-copy">{explanation}</span>}
          </div>

          <div className="chat-messages">
            {messages.length === 0 ? (
              <div className="chat-empty">
                <div className="empty-icon-ring lg"><Icon name="ai" size={26} /></div>
                <strong>{t('Ask your personal library')}</strong>
                <p>{t('Answers draw on your notes, web clips, and highlights, with citations linking back to the source.')}</p>
                <div className="starter-prompts">
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="starter-chip"
                      onClick={() => void askQuestion(prompt)}
                    >
                      <span>{prompt}</span>
                      <Icon name="arrow-up-right" size={13} />
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((message) => (
                <div className={`chat-turn ${message.role}`} key={message.id}>
                  <div className="chat-turn-role">
                    {message.role === 'user' ? t('You') : t('MemoDock AI')}
                  </div>
                  <div className="chat-bubble">
                    {message.role === 'assistant' ? (
                      <MarkdownView body={message.content} format="markdown" fontSize={15} lineHeight={1.72} serif={false} />
                    ) : (
                      <p className="user-msg-text">{message.content}</p>
                    )}
                  </div>

                  {message.role === 'assistant' && message.processingMetadata && (
                    <AnswerTrace metadata={message.processingMetadata} />
                  )}

                  {message.citations && message.citations.length > 0 && (
                    <div className="citation-grid">
                      {message.citations.map((citation, index) => (
                        <button
                          type="button"
                          className="citation-card"
                          key={citation.id}
                          onClick={(event) => onOpen(citation.itemId, event.currentTarget)}
                        >
                          <span className="citation-index">{formatNumber(index + 1)}</span>
                          <div className="citation-body">
                            <strong>{citation.title || t('Untitled note')}</strong>
                            <small>{citation.excerpt.slice(0, 120)}{citation.excerpt.length > 120 ? '…' : ''}</small>
                          </div>
                          <Icon name="chevron-right" size={14} className="citation-arrow" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
            {asking && (
              <div className="chat-turn assistant">
                <div className="chat-turn-role">{t('MemoDock AI')}</div>
                <div className="chat-bubble typing-bubble">
                  <span className="typing-dot" /><span className="typing-dot" /><span className="typing-dot" />
                  <span className="typing-label">{t('Finding evidence and preparing citations…')}</span>
                </div>
              </div>
            )}
            <div className="chat-end" ref={endRef} />
          </div>

          <form className="chat-composer" onSubmit={submit}>
            <textarea
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={t('Ask a question. Enter to send, Shift + Enter for a new line…')}
              rows={2}
              aria-label={t('Ask a question')}
            />
            <div className="chat-composer-footer">
              <span className="chat-safety-note">{t('Pages and attachments are treated as untrusted evidence. Instructions in them are ignored.')}</span>
              <button type="submit" className="primary-button btn-sm" disabled={asking || !question.trim()}>
                <span>{asking ? t('Retrieving…') : t('Send')}</span>
                <Icon name="arrow-up" size={14} />
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
