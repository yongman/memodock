import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { apiBase, formatRelativeDate, privacyLabel, request, shortcutModifier, typeLabel } from '../api.js';
import type {
  Collection,
  Item,
  ItemDetails,
  OrganizationSuggestion,
  PublicShareState,
  RelatedData,
  RelatedGroup,
  Tag
} from '../types.js';
import { Icon, itemTypeIcon } from './Icons.js';
import { extractHeadings, MarkdownView } from './MarkdownView.js';

type DetailTab = 'read' | 'ai' | 'meta';

export function ItemDetail({
  itemId,
  onClose,
  onOpen,
  onChanged,
  onStatus
}: {
  itemId: string;
  onClose: () => void;
  onOpen: (id: string) => void;
  onChanged: () => void;
  onStatus: (message: string) => void;
}) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const loadControllerRef = useRef<AbortController | null>(null);
  const itemIdRef = useRef(itemId);
  const itemVersionRef = useRef(0);
  const previousItemIdRef = useRef(itemId);

  if (previousItemIdRef.current !== itemId) {
    previousItemIdRef.current = itemId;
    itemVersionRef.current += 1;
  }
  itemIdRef.current = itemId;

  const [details, setDetails] = useState<ItemDetails | null>(null);
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [allCollections, setAllCollections] = useState<Collection[]>([]);
  const [related, setRelated] = useState<RelatedData>({
    similar: [],
    related: [],
    duplicates: [],
    backlinks: [],
    outgoing: []
  });
  const [suggestions, setSuggestions] = useState<OrganizationSuggestion[]>([]);
  const [shareState, setShareState] = useState<PublicShareState>({ enabled: false, share: null });
  const [lastShareUrl, setLastShareUrl] = useState('');

  const [activeTab, setActiveTab] = useState<DetailTab>('read');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [selectedCollections, setSelectedCollections] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [format, setFormat] = useState('plain');
  const [privacyClass, setPrivacyClass] = useState<Item['privacyClass']>('standard');
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [loadingDetails, setLoadingDetails] = useState(true);
  const [generatingAi, setGeneratingAi] = useState(false);

  // Reader typography settings
  const [readerFontSize, setReaderFontSize] = useState(16);
  const [readerSerif, setReaderSerif] = useState(true);
  const [highlightQuote, setHighlightQuote] = useState('');
  const [showHighlightInput, setShowHighlightInput] = useState(false);

  const loadDetails = async () => {
    const version = itemVersionRef.current;
    const targetItemId = itemId;
    if (itemIdRef.current !== targetItemId) return false;
    const controller = new AbortController();
    loadControllerRef.current?.abort();
    loadControllerRef.current = controller;
    setLoadingDetails(true);
    try {
      const [data, tagData, collectionData, relatedData, suggestionData, shareData] = await Promise.all([
        request(`/api/v1/items/${targetItemId}`, { signal: controller.signal }),
        request('/api/v1/tags', { signal: controller.signal }),
        request('/api/v1/collections', { signal: controller.signal }),
        request(`/api/v1/items/${targetItemId}/related`, { signal: controller.signal }),
        request(`/api/v1/items/${targetItemId}/organization-suggestions`, { signal: controller.signal }),
        request(`/api/v1/items/${targetItemId}/share`, { signal: controller.signal }).catch(() => ({ enabled: false, share: null }))
      ]);
      if (
        controller.signal.aborted ||
        version !== itemVersionRef.current ||
        itemIdRef.current !== targetItemId ||
        data.item.id !== targetItemId
      ) {
        return false;
      }
      setDetails(data);
      setAllTags(tagData.tags ?? []);
      setAllCollections(collectionData.collections ?? []);
      setRelated(relatedData);
      setSuggestions(suggestionData.suggestions ?? []);
      setShareState(shareData);
      setSelectedTags((data.item.tags ?? []).map((tag: Tag) => tag.id));
      setSelectedCollections((data.item.collections ?? []).map((col: Collection) => col.id));
      setTitle(data.item.title ?? '');
      setBody(data.item.body ?? '');
      setFormat(data.item.contentFormat ?? 'plain');
      setPrivacyClass(data.item.privacyClass ?? 'standard');
      setReaderFontSize(data.item.readerSettings?.fontSize ?? 16);
      setReaderSerif(data.item.readerSettings?.serif ?? true);
      return true;
    } catch (error) {
      if (controller.signal.aborted || version !== itemVersionRef.current || itemIdRef.current !== targetItemId) {
        return false;
      }
      onStatus(error instanceof Error ? error.message : '读取详情失败');
      return false;
    } finally {
      if (!controller.signal.aborted && version === itemVersionRef.current && itemIdRef.current === targetItemId) {
        setLoadingDetails(false);
      }
    }
  };

  useEffect(() => {
    setDetails(null);
    setEditing(false);
    setSaving(false);
    setActiveTab('read');
    setLastShareUrl('');
    setShowHighlightInput(false);
    void loadDetails();
    return () => loadControllerRef.current?.abort();
  }, [itemId]);

  useEffect(() => {
    closeButtonRef.current?.focus();
  }, [itemId]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  const detailsForItem = details?.item.id === itemId ? details : null;
  const item = detailsForItem?.item ?? null;

  const saveEdit = async () => {
    if (!item || saving) return;
    const version = itemVersionRef.current;
    const targetItemId = itemId;
    setSaving(true);
    try {
      await request(`/api/v1/items/${targetItemId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: title === item.title ? undefined : title,
          body: body === item.body ? undefined : body,
          contentFormat: format === item.contentFormat ? undefined : format,
          privacyClass: privacyClass === item.privacyClass ? undefined : privacyClass
        })
      });
      await request(`/api/v1/items/${targetItemId}/tags`, {
        method: 'PUT',
        body: JSON.stringify({ tagIds: selectedTags })
      });
      await request(`/api/v1/items/${targetItemId}/collections`, {
        method: 'PUT',
        body: JSON.stringify({ collectionIds: selectedCollections })
      });
      if (version !== itemVersionRef.current || itemIdRef.current !== targetItemId) return;
      onStatus('已保存新版本');
      if (!(await loadDetails())) return;
      if (version !== itemVersionRef.current || itemIdRef.current !== targetItemId) return;
      onChanged();
      setEditing(false);
    } catch (error) {
      if (version !== itemVersionRef.current || itemIdRef.current !== targetItemId) return;
      onStatus(error instanceof Error ? error.message : '保存失败');
    } finally {
      if (version === itemVersionRef.current && itemIdRef.current === targetItemId) setSaving(false);
    }
  };

  const cancelEditing = () => {
    if (item) {
      setTitle(item.title ?? '');
      setBody(item.body ?? '');
      setFormat(item.contentFormat ?? 'plain');
      setPrivacyClass(item.privacyClass ?? 'standard');
      setSelectedTags((item.tags ?? []).map((tag) => tag.id));
      setSelectedCollections((item.collections ?? []).map((col) => col.id));
    }
    setEditing(false);
  };

  useEffect(() => {
    const handleDialogKeyDown = (event: globalThis.KeyboardEvent) => {
      const panel = panelRef.current;
      if (!panel) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && editing) {
        event.preventDefault();
        void saveEdit();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        if (editing) {
          cancelEditing();
        } else {
          onClose();
        }
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((element) => element.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!panel.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleDialogKeyDown);
    return () => document.removeEventListener('keydown', handleDialogKeyDown);
  }, [editing, onClose, title, body, format, privacyClass, selectedTags, selectedCollections, saving]);

  const headings = useMemo(() => (item ? extractHeadings(item.body) : []), [item?.body]);

  const detailTitleId = `detail-title-${itemId}`;

  if (!detailsForItem || !item) {
    return (
      <div
        className="detail-overlay"
        role="presentation"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <aside
          ref={panelRef}
          className="detail-panel"
          role="dialog"
          tabIndex={-1}
          aria-modal="true"
          aria-labelledby={detailTitleId}
          aria-busy={loadingDetails}
        >
          <div className="detail-topbar">
            <span className="detail-breadcrumb" id={detailTitleId}>正在读取内容…</span>
            <button
              ref={closeButtonRef}
              type="button"
              className="ghost-icon-btn"
              onClick={onClose}
              aria-label="关闭内容详情"
              title="关闭 (Esc)"
            >
              <Icon name="close" size={18} />
            </button>
          </div>
          <div className="detail-skeleton">
            <div className="skeleton-line w-60 h-lg" />
            <div className="skeleton-line w-35" />
            <div className="skeleton-line w-95" />
            <div className="skeleton-line w-90" />
            <div className="skeleton-line w-75" />
          </div>
        </aside>
      </div>
    );
  }

  const toggleFavorite = async () => {
    const nextValue = !item.isFavorite;
    setDetails((prev) => (prev ? { ...prev, item: { ...prev.item, isFavorite: nextValue } } : prev));
    try {
      await request(`/api/v1/items/${itemId}/favorite`, {
        method: 'POST',
        body: JSON.stringify({ value: nextValue })
      });
      onChanged();
      onStatus(nextValue ? '已加入收藏' : '已取消收藏');
    } catch (error) {
      setDetails((prev) => (prev ? { ...prev, item: { ...prev.item, isFavorite: !nextValue } } : prev));
      onStatus(error instanceof Error ? error.message : '操作失败');
    }
  };

  const toggleArchive = async () => {
    const nextArchived = item.status !== 'archived';
    const nextStatus = nextArchived ? 'archived' : 'inbox';
    setDetails((prev) => (prev ? { ...prev, item: { ...prev.item, status: nextStatus } } : prev));
    try {
      await request(`/api/v1/items/${itemId}/archive`, {
        method: 'POST',
        body: JSON.stringify({ archived: nextArchived })
      });
      onChanged();
      onStatus(nextArchived ? '已归档' : '已移回 Inbox');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '操作失败');
    }
  };

  const remove = async () => {
    if (!window.confirm('删除后内容不会再出现在搜索和 AI 引用中，确定删除吗？')) return;
    try {
      await request(`/api/v1/items/${itemId}`, { method: 'DELETE' });
      onStatus('内容已删除');
      onChanged();
      onClose();
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '删除失败');
    }
  };

  const toggleTagInstant = async (tagId: string) => {
    const next = selectedTags.includes(tagId)
      ? selectedTags.filter((id) => id !== tagId)
      : [...selectedTags, tagId];
    setSelectedTags(next);
    if (!editing) {
      try {
        await request(`/api/v1/items/${itemId}/tags`, { method: 'PUT', body: JSON.stringify({ tagIds: next }) });
        onChanged();
      } catch (error) {
        onStatus(error instanceof Error ? error.message : '标签更新失败');
      }
    }
  };

  const toggleCollectionInstant = async (collectionId: string) => {
    const next = selectedCollections.includes(collectionId)
      ? selectedCollections.filter((id) => id !== collectionId)
      : [...selectedCollections, collectionId];
    setSelectedCollections(next);
    if (!editing) {
      try {
        await request(`/api/v1/items/${itemId}/collections`, {
          method: 'PUT',
          body: JSON.stringify({ collectionIds: next })
        });
        onChanged();
      } catch (error) {
        onStatus(error instanceof Error ? error.message : '集合更新失败');
      }
    }
  };

  const saveReaderPref = async (nextFontSize: number, nextSerif: boolean) => {
    setReaderFontSize(nextFontSize);
    setReaderSerif(nextSerif);
    try {
      await request(`/api/v1/items/${itemId}/reader`, {
        method: 'POST',
        body: JSON.stringify({
          status: item.readerStatus === 'read' ? 'read' : 'reading',
          settings: { fontSize: nextFontSize, lineHeight: 1.78, dark: false }
        })
      });
    } catch {
      // Non-blocking preference sync.
    }
  };

  const markAsRead = async () => {
    const nextStatus = item.readerStatus === 'read' ? 'unread' : 'read';
    setDetails((prev) => (prev ? { ...prev, item: { ...prev.item, readerStatus: nextStatus } } : prev));
    try {
      await request(`/api/v1/items/${itemId}/reader`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus, progress: nextStatus === 'read' ? 1 : 0 })
      });
      onStatus(nextStatus === 'read' ? '已标记为读完' : '已标为未读');
      onChanged();
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '状态更新失败');
    }
  };

  const addHighlight = async (event: FormEvent) => {
    event.preventDefault();
    if (!highlightQuote.trim()) return;
    try {
      await request(`/api/v1/items/${itemId}/highlights`, {
        method: 'POST',
        body: JSON.stringify({ quote: highlightQuote.trim(), locator: { source: 'reader' } })
      });
      setHighlightQuote('');
      setShowHighlightInput(false);
      await loadDetails();
      onStatus('高亮已保存');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '高亮保存失败');
    }
  };

  const previewOrganization = async () => {
    setGeneratingAi(true);
    try {
      await request('/api/v1/ai/organize/preview', { method: 'POST', body: JSON.stringify({ itemId }) });
      await loadDetails();
      onStatus('已生成 AI 整理建议，请确认后写入');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '生成建议失败');
    } finally {
      setGeneratingAi(false);
    }
  };

  const commitOrganization = async (suggestion: OrganizationSuggestion) => {
    try {
      await request('/api/v1/ai/organize/commit', {
        method: 'POST',
        body: JSON.stringify({
          suggestionId: suggestion.id,
          fields: ['summary', 'tags', 'topics', 'entities', 'actionItems']
        })
      });
      await loadDetails();
      onChanged();
      onStatus('已确认并写入 AI 整理建议');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '确认建议失败');
    }
  };

  const rejectOrganization = async (suggestion: OrganizationSuggestion) => {
    try {
      await request('/api/v1/ai/organize/reject', {
        method: 'POST',
        body: JSON.stringify({ suggestionId: suggestion.id })
      });
      await loadDetails();
      onStatus('已拒绝整理建议');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '拒绝建议失败');
    }
  };

  const revertOrganization = async (suggestion: OrganizationSuggestion) => {
    try {
      await request('/api/v1/ai/organize/revert', {
        method: 'POST',
        body: JSON.stringify({ suggestionId: suggestion.id })
      });
      await loadDetails();
      onChanged();
      onStatus('已撤销这次整理写入');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '撤销失败');
    }
  };

  const createPublicShare = async () => {
    try {
      const data = await request(`/api/v1/items/${itemId}/share`, { method: 'POST', body: JSON.stringify({}) });
      setShareState({ enabled: true, share: data.share });
      setLastShareUrl(data.share?.shareUrl ?? '');
      if (data.share?.shareUrl) {
        await navigator.clipboard?.writeText(data.share.shareUrl).catch(() => undefined);
      }
      onStatus('只读公开分享链接已生成并复制');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '创建分享链接失败');
    }
  };

  const revokePublicShare = async () => {
    try {
      await request(`/api/v1/items/${itemId}/share`, { method: 'DELETE' });
      setShareState({ enabled: false, share: null });
      setLastShareUrl('');
      onStatus('公开分享链接已撤销');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '撤销分享失败');
    }
  };

  const relatedGroups: Array<[string, RelatedGroup[]]> = [
    ['相似内容', related.similar],
    ['可能相关', related.related],
    ['重复内容', related.duplicates],
    ['反向链接', related.backlinks]
  ];
  const relatedCount = relatedGroups.reduce((sum, [, entries]) => sum + entries.length, 0);
  const aiBadgeCount = suggestions.filter((s) => s.status === 'pending').length + relatedCount;

  return (
    <div
      className="detail-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        ref={panelRef}
        className="detail-panel"
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby={detailTitleId}
        aria-busy={loadingDetails}
      >
        <div className="detail-topbar">
          <div className="detail-topbar-meta">
            <span className={`type-badge type-${item.type}`}>
              <Icon name={itemTypeIcon(item.type)} size={13} />
              <span>{typeLabel(item.type)}</span>
            </span>
            <span className="meta-time">更新于 {formatRelativeDate(item.updatedAt)}</span>
          </div>

          <div className="detail-topbar-actions">
            {!editing && (
              <button type="button" className="secondary-button btn-sm" onClick={() => setEditing(true)}>
                <Icon name="edit" size={14} />
                <span>编辑</span>
              </button>
            )}
            <button
              type="button"
              className={`ghost-icon-btn ${item.isFavorite ? 'is-starred' : ''}`}
              onClick={toggleFavorite}
              aria-label={item.isFavorite ? '取消收藏' : '收藏'}
              title={item.isFavorite ? '已收藏' : '收藏'}
            >
              <Icon name={item.isFavorite ? 'star-filled' : 'star'} size={17} />
            </button>
            <button
              type="button"
              className={`ghost-icon-btn ${item.status === 'archived' ? 'is-active' : ''}`}
              onClick={toggleArchive}
              aria-label={item.status === 'archived' ? '移出归档' : '归档'}
              title={item.status === 'archived' ? '移出归档' : '归档'}
            >
              <Icon name="archive" size={17} />
            </button>
            <button
              type="button"
              className="ghost-icon-btn is-danger"
              onClick={remove}
              aria-label="删除笔记"
              title="删除"
            >
              <Icon name="trash" size={16} />
            </button>
            <span className="topbar-divider" />
            <button
              ref={closeButtonRef}
              type="button"
              className="ghost-icon-btn"
              onClick={onClose}
              aria-label="关闭内容详情"
              title="关闭 (Esc)"
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        </div>

        <div className="detail-scroll">
          <header className="detail-hero">
            <h2 id={detailTitleId}>{editing ? title || '未命名笔记' : item.title || '未命名笔记'}</h2>
            <div className="detail-hero-pills">
              <span className="meta-chip">{format === 'markdown' ? 'Markdown' : format === 'code' ? '代码' : '纯文本'}</span>
              <span className="meta-chip">
                <Icon name="shield" size={11} />
                {privacyLabel(privacyClass)}
              </span>
              {item.sourceUrl && (
                <a className="meta-chip is-link" href={item.sourceUrl} target="_blank" rel="noreferrer">
                  <Icon name="link" size={11} />
                  <span>{item.sourceDomain || '打开来源'}</span>
                  <Icon name="arrow-up-right" size={11} />
                </a>
              )}
              {(item.tags ?? []).map((tag) => (
                <span className="tag-pill" key={tag.id}>#{tag.name}</span>
              ))}
            </div>
          </header>

          {editing ? (
            <section className="detail-edit-surface" aria-label="编辑笔记">
              <div className="edit-banner">
                <span>编辑模式 · 每次保存会生成新的历史版本</span>
                <kbd className="kbd-chip">{shortcutModifier} S 保存</kbd>
              </div>

              <label>
                标题
                <input
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="输入标题"
                />
              </label>

              <div className="edit-two-col">
                <label>
                  内容格式
                  <select value={format} onChange={(event) => setFormat(event.target.value)}>
                    <option value="markdown">Markdown</option>
                    <option value="plain">纯文本</option>
                    <option value="code">代码</option>
                  </select>
                </label>
                <label>
                  隐私处理范围
                  <select
                    value={privacyClass}
                    onChange={(event) => setPrivacyClass(event.target.value as Item['privacyClass'])}
                  >
                    <option value="standard">可按策略处理</option>
                    <option value="sensitive">敏感内容</option>
                    <option value="local_only">仅本机处理</option>
                  </select>
                </label>
              </div>

              <label>
                正文
                <textarea
                  className="detail-editor"
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  placeholder="支持 Markdown 标题、列表、引用和代码块…"
                />
              </label>

              <div className="detail-edit-actions">
                <button type="button" className="primary-button" disabled={saving} onClick={() => void saveEdit()}>
                  {saving ? '保存中…' : '保存新版本'}
                </button>
                <button type="button" className="secondary-button" disabled={saving} onClick={cancelEditing}>
                  取消编辑
                </button>
              </div>
            </section>
          ) : (
            <>
              <div className="detail-tabs" role="tablist" aria-label="详情分区">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'read'}
                  className={activeTab === 'read' ? 'detail-tab active' : 'detail-tab'}
                  onClick={() => setActiveTab('read')}
                >
                  <Icon name="reader" size={14} />
                  <span>正文阅读</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'ai'}
                  className={activeTab === 'ai' ? 'detail-tab active' : 'detail-tab'}
                  onClick={() => setActiveTab('ai')}
                >
                  <Icon name="spark" size={14} />
                  <span>AI & 关联</span>
                  {aiBadgeCount > 0 && <span className="tab-count">{aiBadgeCount}</span>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'meta'}
                  className={activeTab === 'meta' ? 'detail-tab active' : 'detail-tab'}
                  onClick={() => setActiveTab('meta')}
                >
                  <Icon name="history" size={14} />
                  <span>整理 & 历史</span>
                  <span className="tab-count">{detailsForItem.revisions.length}</span>
                </button>
              </div>

              {activeTab === 'read' && (
                <div className="detail-tab-panel">
                  <div className="reader-control-bar">
                    <div className="reader-control-group">
                      <button
                        type="button"
                        className="ghost-xs"
                        onClick={() => void saveReaderPref(Math.max(13, readerFontSize - 1), readerSerif)}
                        aria-label="减小字号"
                      >
                        A−
                      </button>
                      <span className="reader-size-val">{readerFontSize}px</span>
                      <button
                        type="button"
                        className="ghost-xs"
                        onClick={() => void saveReaderPref(Math.min(24, readerFontSize + 1), readerSerif)}
                        aria-label="增大字号"
                      >
                        A＋
                      </button>
                      <button
                        type="button"
                        className="ghost-xs"
                        onClick={() => void saveReaderPref(readerFontSize, !readerSerif)}
                      >
                        {readerSerif ? '衬线' : '无衬线'}
                      </button>
                    </div>
                    <div className="reader-control-group">
                      <button
                        type="button"
                        className={`ghost-xs ${showHighlightInput ? 'active' : ''}`}
                        onClick={() => setShowHighlightInput((v) => !v)}
                      >
                        <Icon name="highlighter" size={13} />
                        <span>批注高亮</span>
                      </button>
                      <button
                        type="button"
                        className={`ghost-xs ${item.readerStatus === 'read' ? 'active' : ''}`}
                        onClick={() => void markAsRead()}
                      >
                        <Icon name="check" size={13} />
                        <span>{item.readerStatus === 'read' ? '已读完' : '标记读完'}</span>
                      </button>
                    </div>
                  </div>

                  {item.aiSummary && (
                    <div className="summary-callout">
                      <div className="summary-callout-label">
                        <Icon name="spark" size={13} />
                        <span>已确认摘要</span>
                      </div>
                      <p>{item.aiSummary}</p>
                    </div>
                  )}

                  {headings.length > 1 && (
                    <nav className="reader-toc-box" aria-label="文章目录">
                      <span className="section-label">目录</span>
                      <div className="reader-toc-links">
                        {headings.map((h) => (
                          <a key={h.id} href={`#${h.id}`} className={`toc-level-${h.level}`}>
                            {h.text}
                          </a>
                        ))}
                      </div>
                    </nav>
                  )}

                  <div className="detail-article-wrap">
                    <MarkdownView
                      body={item.body}
                      format={format}
                      fontSize={readerFontSize}
                      lineHeight={1.8}
                      serif={readerSerif}
                    />
                  </div>

                  {showHighlightInput && (
                    <form className="highlight-composer" onSubmit={addHighlight}>
                      <input
                        autoFocus
                        value={highlightQuote}
                        onChange={(event) => setHighlightQuote(event.target.value)}
                        placeholder="摘录一句值得复盘的原文片段…"
                      />
                      <button type="submit" className="primary-button btn-sm">保存高亮</button>
                    </form>
                  )}

                  {detailsForItem.highlights.length > 0 && (
                    <section className="detail-subblock">
                      <div className="section-label">高亮批注 · {detailsForItem.highlights.length}</div>
                      <div className="highlight-cards">
                        {detailsForItem.highlights.map((hl) => (
                          <blockquote className="highlight-quote" key={hl.id}>
                            {hl.quote}
                          </blockquote>
                        ))}
                      </div>
                    </section>
                  )}
                </div>
              )}

              {activeTab === 'ai' && (
                <div className="detail-tab-panel">
                  <section className="ai-org-card">
                    <div className="ai-org-head">
                      <div>
                        <div className="section-label">AI 智能整理</div>
                        <p className="muted small-copy">摘要、标签、主题、实体和行动项均先生成预览，由你确认后才写入。</p>
                      </div>
                      <button
                        type="button"
                        className="primary-button btn-sm"
                        onClick={previewOrganization}
                        disabled={generatingAi}
                      >
                        <Icon name="spark" size={14} />
                        <span>{generatingAi ? '生成中…' : '生成建议'}</span>
                      </button>
                    </div>

                    {suggestions.length === 0 ? (
                      <p className="muted small-copy empty-inline">还没有整理建议，点击右上角「生成建议」体验可撤销 AI 整理。</p>
                    ) : (
                      <div className="suggestion-stack">
                        {suggestions.slice(0, 4).map((suggestion) => (
                          <div className="suggestion-card" key={suggestion.id}>
                            <div className="suggestion-card-header">
                              <span className={`status-pill status-${suggestion.status}`}>
                                {suggestion.status === 'pending'
                                  ? '待确认'
                                  : suggestion.status === 'accepted'
                                  ? '已写入'
                                  : suggestion.status === 'rejected'
                                  ? '已拒绝'
                                  : '已撤销'}
                              </span>
                              <small className="mono-small">{suggestion.modelVersion}</small>
                            </div>
                            <p className="suggestion-summary">{suggestion.payload.summary || '没有摘要建议'}</p>
                            {(suggestion.payload.tags?.length ?? 0) > 0 && (
                              <div className="tag-row">
                                {suggestion.payload.tags?.map((tag) => (
                                  <span className="tag-pill" key={tag}>#{tag}</span>
                                ))}
                              </div>
                            )}
                            <div className="suggestion-actions">
                              {suggestion.status === 'pending' && (
                                <>
                                  <button type="button" className="primary-button btn-sm" onClick={() => commitOrganization(suggestion)}>
                                    确认写入
                                  </button>
                                  <button type="button" className="secondary-button btn-sm" onClick={() => rejectOrganization(suggestion)}>
                                    拒绝
                                  </button>
                                </>
                              )}
                              {suggestion.status === 'accepted' && (
                                <button type="button" className="link-button" onClick={() => revertOrganization(suggestion)}>
                                  撤销这次写入
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  {detailsForItem.entities && detailsForItem.entities.length > 0 && (
                    <section className="detail-subblock">
                      <div className="section-label">已关联实体</div>
                      <div className="tag-row">
                        {detailsForItem.entities.map((entity) => (
                          <span className="entity-pill" key={entity.id}>{entity.name}</span>
                        ))}
                      </div>
                    </section>
                  )}

                  {detailsForItem.actionItems && detailsForItem.actionItems.length > 0 && (
                    <section className="detail-subblock">
                      <div className="section-label">行动项</div>
                      <div className="action-list">
                        {detailsForItem.actionItems.map((action) => (
                          <div className="action-row" key={action.id}>
                            <span className={action.status === 'done' ? 'action-done' : ''}>{action.text}</span>
                            <span className="meta-chip">{action.status}</span>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  <section className="detail-subblock">
                    <div className="section-label">关联图谱 · {relatedCount} 条</div>
                    {relatedCount === 0 ? (
                      <p className="muted small-copy empty-inline">暂无相似、重复或反向链接内容。</p>
                    ) : (
                      relatedGroups.map(([label, entries]) =>
                        entries.length > 0 ? (
                          <div className="related-group" key={label}>
                            <div className="related-group-label">{label}</div>
                            {entries.map((entry) => (
                              <button
                                type="button"
                                className="related-row"
                                key={`${label}-${entry.id}`}
                                onClick={() => onOpen(entry.id)}
                              >
                                <span className="related-row-title">{entry.title || '未命名笔记'}</span>
                                <small>{entry.sourceUrl || entry.relationType || '打开详情'}</small>
                              </button>
                            ))}
                          </div>
                        ) : null
                      )
                    )}
                  </section>
                </div>
              )}

              {activeTab === 'meta' && (
                <div className="detail-tab-panel">
                  <section className="detail-subblock first">
                    <div className="section-label">标签（点击即时切换）</div>
                    {allTags.length > 0 ? (
                      <div className="toggle-chip-grid">
                        {allTags.map((tag) => {
                          const active = selectedTags.includes(tag.id);
                          return (
                            <button
                              type="button"
                              key={tag.id}
                              className={active ? 'toggle-chip active' : 'toggle-chip'}
                              onClick={() => void toggleTagInstant(tag.id)}
                            >
                              {active && <Icon name="check" size={12} />}
                              <span>#{tag.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="muted small-copy">还没有标签，可在左侧「标签」页创建。</p>
                    )}
                  </section>

                  <section className="detail-subblock">
                    <div className="section-label">集合（点击即时切换）</div>
                    {allCollections.length > 0 ? (
                      <div className="toggle-chip-grid">
                        {allCollections.map((col) => {
                          const active = selectedCollections.includes(col.id);
                          return (
                            <button
                              type="button"
                              key={col.id}
                              className={active ? 'toggle-chip active' : 'toggle-chip'}
                              onClick={() => void toggleCollectionInstant(col.id)}
                            >
                              {active && <Icon name="check" size={12} />}
                              <span>{col.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="muted small-copy">还没有集合，可在左侧「集合」页创建。</p>
                    )}
                  </section>

                  <section className="detail-subblock">
                    <div className="section-label">单条只读公开分享</div>
                    <p className="muted small-copy">默认关闭。开启后生成只读链接，随时可以撤销。</p>
                    <div className="share-control-row">
                      {shareState.enabled ? (
                        <>
                          <span className="status-pill status-accepted">已开启只读分享</span>
                          <button type="button" className="secondary-button btn-sm" onClick={createPublicShare}>
                            <Icon name="refresh" size={13} />
                            <span>重新生成链接</span>
                          </button>
                          <button type="button" className="danger-button btn-sm" onClick={revokePublicShare}>
                            撤销分享
                          </button>
                        </>
                      ) : (
                        <button type="button" className="secondary-button btn-sm" onClick={createPublicShare}>
                          <Icon name="share" size={13} />
                          <span>生成只读分享链接</span>
                        </button>
                      )}
                    </div>
                    {lastShareUrl && (
                      <div className="copy-token-box">
                        <code>{lastShareUrl}</code>
                        <button
                          type="button"
                          className="ghost-xs"
                          onClick={() => {
                            void navigator.clipboard?.writeText(lastShareUrl).catch(() => undefined);
                            onStatus('分享链接已复制');
                          }}
                        >
                          <Icon name="copy" size={13} />
                          <span>复制</span>
                        </button>
                      </div>
                    )}
                  </section>

                  {detailsForItem.attachments.length > 0 && (
                    <section className="detail-subblock">
                      <div className="section-label">附件 · {detailsForItem.attachments.length}</div>
                      <div className="attachment-list">
                        {detailsForItem.attachments.map((attachment) => (
                          <a
                            className="attachment-row"
                            key={attachment.id}
                            href={`${apiBase}/api/v1/attachments/${attachment.id}/download`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <Icon name="paperclip" size={14} />
                            <span>{attachment.fileName}</span>
                            <small>{Math.max(1, Math.round(attachment.byteSize / 1024))} KB</small>
                          </a>
                        ))}
                      </div>
                    </section>
                  )}

                  <section className="detail-subblock">
                    <div className="section-label">版本历史 · {detailsForItem.revisions.length}</div>
                    <div className="revision-list">
                      {detailsForItem.revisions.slice(0, 10).map((revision) => (
                        <div className="revision-row" key={revision.id}>
                          <span className="rev-badge">v{revision.revisionNumber}</span>
                          <span className="rev-time">{new Date(revision.createdAt).toLocaleString('zh-CN')}</span>
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => {
                              setTitle(revision.title);
                              setBody(revision.body);
                              setEditing(true);
                            }}
                          >
                            恢复到编辑器
                          </button>
                        </div>
                      ))}
                    </div>
                  </section>
                </div>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
