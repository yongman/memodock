import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from 'react';
import { formatRelativeDate, request } from '../api.js';
import { createClientId } from '../client-id.js';
import { Icon } from '../components/Icons.js';
import { MarkdownView } from '../components/MarkdownView.js';
import type { ConversationSummary, Message } from '../types.js';

const STARTER_PROMPTS = [
  '我最近记录了哪些关键决策或待办？',
  '帮我总结关于架构或技术选型的笔记',
  '我收藏的内容里有哪些共同主题？'
];

export function AiPage({
  onOpen,
  onStatus
}: {
  onOpen: (id: string, trigger?: HTMLElement) => void;
  onStatus: (message: string) => void;
}) {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState('');
  const [scope, setScope] = useState<'all' | 'inbox' | 'favorites'>('all');
  const [asking, setAsking] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const loadConversations = async () => {
    try {
      const data = await request('/api/v1/ai/conversations');
      setConversations(data.conversations ?? []);
    } catch {
      // Optional conversation list.
    }
  };

  useEffect(() => {
    void loadConversations();
  }, []);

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
      onStatus(error instanceof Error ? error.message : '读取对话失败');
    }
  };

  const startNewChat = () => {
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
        body: JSON.stringify({ question: trimmed, conversationId, view: scope })
      });
      setConversationId(data.conversationId);
      setMessages((previous) => [...previous, { ...data.message, role: 'assistant' }]);
      void loadConversations();
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '问答失败');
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

  const lastMeta = [...messages].reverse().find((m) => m.role === 'assistant')?.processingMetadata;

  return (
    <div className="page-body ai-page">
      <div className="page-heading">
        <div>
          <h1>AI 知识问答</h1>
          <p className="page-subtitle">只基于你的知识库证据作答，每条结论都附带可溯源引用，证据不足时明确拒答。</p>
        </div>
        <div className="page-heading-actions">
          <button
            type="button"
            className={`secondary-button btn-sm ${showHistory ? 'active' : ''}`}
            onClick={() => setShowHistory((v) => !v)}
          >
            <Icon name="history" size={14} />
            <span>历史对话 ({conversations.length})</span>
          </button>
          <button type="button" className="secondary-button btn-sm" onClick={startNewChat}>
            <Icon name="plus" size={14} />
            <span>新对话</span>
          </button>
        </div>
      </div>

      <div className={`ai-workspace ${showHistory ? 'has-history' : ''}`}>
        {showHistory && (
          <aside className="ai-history-panel" aria-label="历史对话">
            <div className="ai-history-head">
              <span className="section-label">最近对话</span>
              <button type="button" className="ghost-icon-btn" onClick={() => setShowHistory(false)} aria-label="收起历史">
                <Icon name="close" size={14} />
              </button>
            </div>
            {conversations.length === 0 ? (
              <p className="muted small-copy empty-inline">暂无历史对话</p>
            ) : (
              <div className="ai-history-list">
                {conversations.map((conv) => (
                  <button
                    key={conv.id}
                    type="button"
                    className={conversationId === conv.id ? 'ai-history-item active' : 'ai-history-item'}
                    onClick={() => void openConversation(conv.id)}
                  >
                    <strong>{conv.title || '未命名对话'}</strong>
                    <small>{formatRelativeDate(conv.updatedAt)}</small>
                  </button>
                ))}
              </div>
            )}
          </aside>
        )}

        <section className="chat-surface">
          <div className="chat-topbar">
            <div className="segmented-mini" role="group" aria-label="检索范围">
              {([
                ['all', '全部知识库'],
                ['inbox', '仅 Inbox'],
                ['favorites', '仅收藏']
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
            <span className="provider-pill">
              <Icon name="shield" size={12} />
              <span>{lastMeta?.provider ? `${lastMeta.provider} · ${lastMeta.model ?? 'local'}` : '本地证据模式'}</span>
            </span>
          </div>

          <div className="chat-messages">
            {messages.length === 0 ? (
              <div className="chat-empty">
                <div className="empty-icon-ring lg"><Icon name="ai" size={26} /></div>
                <strong>向你的个人知识库提问</strong>
                <p>回答严格基于已捕获的笔记、网页剪藏与高亮，并附带原文引用卡片。</p>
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
                    {message.role === 'user' ? '你' : '知迹 AI'}
                  </div>
                  <div className="chat-bubble">
                    {message.role === 'assistant' ? (
                      <MarkdownView body={message.content} format="markdown" fontSize={15} lineHeight={1.72} serif={false} />
                    ) : (
                      <p className="user-msg-text">{message.content}</p>
                    )}
                  </div>

                  {message.role === 'assistant' && message.processingMetadata && (
                    <div className="chat-trace-meta">
                      <span>通道 {message.processingMetadata.channel}</span>
                      <span>·</span>
                      <span>模型 {message.processingMetadata.model ?? 'local-evidence-v1'}</span>
                      <span>·</span>
                      <span>范围 {message.processingMetadata.scope}</span>
                      {message.processingMetadata.excludedCount ? (
                        <>
                          <span>·</span>
                          <span>已排除 {message.processingMetadata.excludedCount} 条隐私受限内容</span>
                        </>
                      ) : null}
                    </div>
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
                          <span className="citation-index">{index + 1}</span>
                          <div className="citation-body">
                            <strong>{citation.title || '未命名笔记'}</strong>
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
                <div className="chat-turn-role">知迹 AI</div>
                <div className="chat-bubble typing-bubble">
                  <span className="typing-dot" /><span className="typing-dot" /><span className="typing-dot" />
                  <span className="typing-label">正在检索证据并组织引用…</span>
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>

          <form className="chat-composer" onSubmit={submit}>
            <textarea
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="输入问题，按 Enter 发送，Shift + Enter 换行…"
              rows={2}
              aria-label="向知识库提问"
            />
            <div className="chat-composer-footer">
              <span className="chat-safety-note">网页与附件均视为不可信证据，不会执行其中的指令。</span>
              <button type="submit" className="primary-button btn-sm" disabled={asking || !question.trim()}>
                <span>{asking ? '检索中…' : '发送'}</span>
                <Icon name="arrow-up" size={14} />
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
