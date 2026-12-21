import { t, formatNumber, locale } from '../i18n.js';
import { LanguageSelect } from '../components/LanguageSelect.js';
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

function relationLabel(type?: string) {
  switch (type) {
    case 'similar': return t('Similar items');
    case 'duplicate': return t('Duplicates');
    case 'related': return t('Possibly related');
    case 'link': return t('Link');
    case 'reference': return t('Reference');
    default: return t('Open details');
  }
}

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
      onStatus(error instanceof Error ? error.message : t('Could not load details'));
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
      onStatus(t('New version saved'));
      if (!(await loadDetails())) return;
      if (version !== itemVersionRef.current || itemIdRef.current !== targetItemId) return;
      onChanged();
      setEditing(false);
    } catch (error) {
      if (version !== itemVersionRef.current || itemIdRef.current !== targetItemId) return;
      onStatus(error instanceof Error ? error.message : t('Save failed'));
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
            <span className="detail-breadcrumb" id={detailTitleId}>{t('Loading item…')}</span>
            <button
              ref={closeButtonRef}
              type="button"
              className="ghost-icon-btn"
              onClick={onClose}
              aria-label={t('Close item details')}
              title={t('Close (Esc)')}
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
      onStatus(nextValue ? t('Added to favorites') : t('Removed from favorites'));
    } catch (error) {
      setDetails((prev) => (prev ? { ...prev, item: { ...prev.item, isFavorite: !nextValue } } : prev));
      onStatus(error instanceof Error ? error.message : t('Action failed'));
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
      onStatus(nextArchived ? t('Archived') : t('Moved to Inbox'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Action failed'));
    }
  };

  const remove = async () => {
    if (!window.confirm(t('Delete this item? It will disappear from search and AI citations.'))) return;
    try {
      await request(`/api/v1/items/${itemId}`, { method: 'DELETE' });
      onStatus(t('Item deleted'));
      onChanged();
      onClose();
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Delete failed'));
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
        onStatus(error instanceof Error ? error.message : t('Could not update tags'));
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
        onStatus(error instanceof Error ? error.message : t('Could not update collections'));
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
      onStatus(nextStatus === 'read' ? t('Marked as read') : t('Marked as unread'));
      onChanged();
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not update status'));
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
      onStatus(t('Highlight saved'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not save highlight'));
    }
  };

  const previewOrganization = async () => {
    setGeneratingAi(true);
    try {
      await request('/api/v1/ai/organize/preview', { method: 'POST', body: JSON.stringify({ itemId }) });
      await loadDetails();
      onStatus(t('Review the AI suggestions before applying them.'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not generate suggestions'));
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
      onStatus(t('Applied AI suggestions'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not apply suggestions'));
    }
  };

  const rejectOrganization = async (suggestion: OrganizationSuggestion) => {
    try {
      await request('/api/v1/ai/organize/reject', {
        method: 'POST',
        body: JSON.stringify({ suggestionId: suggestion.id })
      });
      await loadDetails();
      onStatus(t('Suggestions rejected'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not reject suggestions'));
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
      onStatus(t('Changes undone'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not undo changes'));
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
      onStatus(t('Read-only public link created and copied'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not create share link'));
    }
  };

  const revokePublicShare = async () => {
    try {
      await request(`/api/v1/items/${itemId}/share`, { method: 'DELETE' });
      setShareState({ enabled: false, share: null });
      setLastShareUrl('');
      onStatus(t('Public link revoked'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not revoke share link'));
    }
  };

  const relatedGroups: Array<[string, RelatedGroup[]]> = [
    [t('Similar items'), related.similar],
    [t('Possibly related'), related.related],
    [t('Duplicates'), related.duplicates],
    [t('Backlinks'), related.backlinks]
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
            <LanguageSelect />
            <span className={`type-badge type-${item.type}`}>
              <Icon name={itemTypeIcon(item.type)} size={13} />
              <span>{typeLabel(item.type)}</span>
            </span>
            <span className="meta-time">{t('Updated')} {formatRelativeDate(item.updatedAt)}</span>
          </div>

          <div className="detail-topbar-actions">
            {!editing && (
              <button type="button" className="secondary-button btn-sm" onClick={() => setEditing(true)}>
                <Icon name="edit" size={14} />
                <span>{t('Edit')}</span>
              </button>
            )}
            <button
              type="button"
              className={`ghost-icon-btn ${item.isFavorite ? 'is-starred' : ''}`}
              onClick={toggleFavorite}
              aria-label={item.isFavorite ? t('Remove from favorites') : t('Favorite')}
              title={item.isFavorite ? t('Favorited') : t('Favorite')}
            >
              <Icon name={item.isFavorite ? 'star-filled' : 'star'} size={17} />
            </button>
            <button
              type="button"
              className={`ghost-icon-btn ${item.status === 'archived' ? 'is-active' : ''}`}
              onClick={toggleArchive}
              aria-label={item.status === 'archived' ? t('Unarchive') : t('Archive')}
              title={item.status === 'archived' ? t('Unarchive') : t('Archive')}
            >
              <Icon name="archive" size={17} />
            </button>
            <button
              type="button"
              className="ghost-icon-btn is-danger"
              onClick={remove}
              aria-label={t('Delete note')}
              title={t('Delete')}
            >
              <Icon name="trash" size={16} />
            </button>
            <span className="topbar-divider" />
            <button
              ref={closeButtonRef}
              type="button"
              className="ghost-icon-btn"
              onClick={onClose}
              aria-label={t('Close item details')}
              title={t('Close (Esc)')}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        </div>

        <div className="detail-scroll">
          <header className="detail-hero">
            <h2 id={detailTitleId}>{editing ? title || t('Untitled note') : item.title || t('Untitled note')}</h2>
            <div className="detail-hero-pills">
              <span className="meta-chip">{format === 'markdown' ? 'Markdown' : format === 'code' ? t('Code') : t('Plain text')}</span>
              <span className="meta-chip">
                <Icon name="shield" size={11} />
                {privacyLabel(privacyClass)}
              </span>
              {item.sourceUrl && (
                <a className="meta-chip is-link" href={item.sourceUrl} target="_blank" rel="noreferrer">
                  <Icon name="link" size={11} />
                  <span>{item.sourceDomain || t('Open source')}</span>
                  <Icon name="arrow-up-right" size={11} />
                </a>
              )}
              {(item.tags ?? []).map((tag) => (
                <span className="tag-pill" key={tag.id}>#{tag.name}</span>
              ))}
            </div>
          </header>

          {editing ? (
            <section className="detail-edit-surface" aria-label={t('Edit note')}>
              <div className="edit-banner">
                <span>{t('Each save creates a new version.')}</span>
                <kbd className="kbd-chip">{shortcutModifier} {t('S to save')}</kbd>
              </div>

              <label>
                {t('Title')}
                <input
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder={t('Enter a title')}
                />
              </label>

              <div className="edit-two-col">
                <label>
                  {t('Format')}
                  <select value={format} onChange={(event) => setFormat(event.target.value)}>
                    <option value="markdown">Markdown</option>
                    <option value="plain">{t('Plain text')}</option>
                    <option value="code">{t('Code')}</option>
                  </select>
                </label>
                <label>
                  {t('Privacy settings')}
                  <select
                    value={privacyClass}
                    onChange={(event) => setPrivacyClass(event.target.value as Item['privacyClass'])}
                  >
                    <option value="standard">{t('Follow processing policy')}</option>
                    <option value="sensitive">{t('Sensitive content')}</option>
                    <option value="local_only">{t('Process locally only')}</option>
                  </select>
                </label>
              </div>

              <label>
                {t('Body')}
                <textarea
                  className="detail-editor"
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  placeholder={t('Use Markdown headings, lists, quotes, and code blocks…')}
                />
              </label>

              <div className="detail-edit-actions">
                <button type="button" className="primary-button" disabled={saving} onClick={() => void saveEdit()}>
                  {saving ? t('Saving…') : t('Save new version')}
                </button>
                <button type="button" className="secondary-button" disabled={saving} onClick={cancelEditing}>
                  {t('Cancel editing')}
                </button>
              </div>
            </section>
          ) : (
            <>
              <div className="detail-tabs" role="tablist" aria-label={t('Note sections')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'read'}
                  className={activeTab === 'read' ? 'detail-tab active' : 'detail-tab'}
                  onClick={() => setActiveTab('read')}
                >
                  <Icon name="reader" size={14} />
                  <span>{t('Read note')}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'ai'}
                  className={activeTab === 'ai' ? 'detail-tab active' : 'detail-tab'}
                  onClick={() => setActiveTab('ai')}
                >
                  <Icon name="spark" size={14} />
                  <span>{t('AI & links')}</span>
                  {aiBadgeCount > 0 && <span className="tab-count">{formatNumber(aiBadgeCount)}</span>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'meta'}
                  className={activeTab === 'meta' ? 'detail-tab active' : 'detail-tab'}
                  onClick={() => setActiveTab('meta')}
                >
                  <Icon name="history" size={14} />
                  <span>{t('Organize & history')}</span>
                  <span className="tab-count">{formatNumber(detailsForItem.revisions.length)}</span>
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
                        aria-label={t('Decrease font size')}
                      >
                        A−
                      </button>
                      <span className="reader-size-val">{readerFontSize}px</span>
                      <button
                        type="button"
                        className="ghost-xs"
                        onClick={() => void saveReaderPref(Math.min(24, readerFontSize + 1), readerSerif)}
                        aria-label={t('Increase font size')}
                      >
                        A＋
                      </button>
                      <button
                        type="button"
                        className="ghost-xs"
                        onClick={() => void saveReaderPref(readerFontSize, !readerSerif)}
                      >
                        {readerSerif ? t('Serif') : t('Sans serif')}
                      </button>
                    </div>
                    <div className="reader-control-group">
                      <button
                        type="button"
                        className={`ghost-xs ${showHighlightInput ? 'active' : ''}`}
                        onClick={() => setShowHighlightInput((v) => !v)}
                      >
                        <Icon name="highlighter" size={13} />
                        <span>{t('Highlight')}</span>
                      </button>
                      <button
                        type="button"
                        className={`ghost-xs ${item.readerStatus === 'read' ? 'active' : ''}`}
                        onClick={() => void markAsRead()}
                      >
                        <Icon name="check" size={13} />
                        <span>{item.readerStatus === 'read' ? t('Finished') : t('Mark as read')}</span>
                      </button>
                    </div>
                  </div>

                  {item.aiSummary && (
                    <div className="summary-callout">
                      <div className="summary-callout-label">
                        <Icon name="spark" size={13} />
                        <span>{t('Approved summary')}</span>
                      </div>
                      <p>{item.aiSummary}</p>
                    </div>
                  )}

                  {headings.length > 1 && (
                    <nav className="reader-toc-box" aria-label={t('Article outline')}>
                      <span className="section-label">{t('Outline')}</span>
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
                        placeholder={t('Paste a passage to revisit…')}
                      />
                      <button type="submit" className="primary-button btn-sm">{t('Save highlight')}</button>
                    </form>
                  )}

                  {detailsForItem.highlights.length > 0 && (
                    <section className="detail-subblock">
                      <div className="section-label">{t('Highlights ·')} {formatNumber(detailsForItem.highlights.length)}</div>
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
                        <div className="section-label">{t('AI organization')}</div>
                        <p className="muted small-copy">{t('Preview the summary, tags, topics, entities, and action items before applying them.')}</p>
                      </div>
                      <button
                        type="button"
                        className="primary-button btn-sm"
                        onClick={previewOrganization}
                        disabled={generatingAi}
                      >
                        <Icon name="spark" size={14} />
                        <span>{generatingAi ? t('Generating…') : t('Generate suggestions')}</span>
                      </button>
                    </div>

                    {suggestions.length === 0 ? (
                      <p className="muted small-copy empty-inline">{t('Select Generate suggestions to preview changes. You can undo them later.')}</p>
                    ) : (
                      <div className="suggestion-stack">
                        {suggestions.slice(0, 4).map((suggestion) => (
                          <div className="suggestion-card" key={suggestion.id}>
                            <div className="suggestion-card-header">
                              <span className={`status-pill status-${suggestion.status}`}>
                                {suggestion.status === 'pending'
                                  ? t('Pending review')
                                  : suggestion.status === 'accepted'
                                  ? t('Applied')
                                  : suggestion.status === 'rejected'
                                  ? t('Rejected')
                                  : t('Undone')}
                              </span>
                              <small className="mono-small">{suggestion.modelVersion}</small>
                            </div>
                            <p className="suggestion-summary">{suggestion.payload.summary || t('No summary suggested')}</p>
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
                                    {t('Apply')}
                                  </button>
                                  <button type="button" className="secondary-button btn-sm" onClick={() => rejectOrganization(suggestion)}>
                                    {t('Reject')}
                                  </button>
                                </>
                              )}
                              {suggestion.status === 'accepted' && (
                                <button type="button" className="link-button" onClick={() => revertOrganization(suggestion)}>
                                  {t('Undo changes')}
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
                      <div className="section-label">{t('Linked entities')}</div>
                      <div className="tag-row">
                        {detailsForItem.entities.map((entity) => (
                          <span className="entity-pill" key={entity.id}>{entity.name}</span>
                        ))}
                      </div>
                    </section>
                  )}

                  {detailsForItem.actionItems && detailsForItem.actionItems.length > 0 && (
                    <section className="detail-subblock">
                      <div className="section-label">{t('Action items')}</div>
                      <div className="action-list">
                        {detailsForItem.actionItems.map((action) => (
                          <div className="action-row" key={action.id}>
                            <span className={action.status === 'done' ? 'action-done' : ''}>{action.text}</span>
                            <span className="meta-chip">{action.status === 'done' ? t('Done') : action.status === 'dismissed' ? t('Dismissed') : t('To do')}</span>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  <section className="detail-subblock">
                    <div className="section-label">{t('Connections ·')} {formatNumber(relatedCount)}</div>
                    {relatedCount === 0 ? (
                      <p className="muted small-copy empty-inline">{t('No similar items, duplicates, or backlinks yet.')}</p>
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
                                <span className="related-row-title">{entry.title || t('Untitled note')}</span>
                                <small>{entry.sourceUrl || relationLabel(entry.relationType)}</small>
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
                    <div className="section-label">{t('Tags (click to toggle)')}</div>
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
                      <p className="muted small-copy">{t('Create tags on the Tags page.')}</p>
                    )}
                  </section>

                  <section className="detail-subblock">
                    <div className="section-label">{t('Collections (click to toggle)')}</div>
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
                      <p className="muted small-copy">{t('Create collections on the Collections page.')}</p>
                    )}
                  </section>

                  <section className="detail-subblock">
                    <div className="section-label">{t('Public read-only link')}</div>
                    <p className="muted small-copy">{t('Sharing is off by default. You can revoke the link at any time.')}</p>
                    <div className="share-control-row">
                      {shareState.enabled ? (
                        <>
                          <span className="status-pill status-accepted">{t('Read-only sharing enabled')}</span>
                          <button type="button" className="secondary-button btn-sm" onClick={createPublicShare}>
                            <Icon name="refresh" size={13} />
                            <span>{t('Regenerate link')}</span>
                          </button>
                          <button type="button" className="danger-button btn-sm" onClick={revokePublicShare}>
                            {t('Revoke link')}
                          </button>
                        </>
                      ) : (
                        <button type="button" className="secondary-button btn-sm" onClick={createPublicShare}>
                          <Icon name="share" size={13} />
                          <span>{t('Create read-only link')}</span>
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
                            onStatus(t('Link copied'));
                          }}
                        >
                          <Icon name="copy" size={13} />
                          <span>{t('Copy')}</span>
                        </button>
                      </div>
                    )}
                  </section>

                  {detailsForItem.attachments.length > 0 && (
                    <section className="detail-subblock">
                      <div className="section-label">{t('Attachments ·')} {formatNumber(detailsForItem.attachments.length)}</div>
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
                            <small>{formatNumber(Math.max(1, Math.round(attachment.byteSize / 1024)))} KB</small>
                          </a>
                        ))}
                      </div>
                    </section>
                  )}

                  <section className="detail-subblock">
                    <div className="section-label">{t('Version history ·')} {formatNumber(detailsForItem.revisions.length)}</div>
                    <div className="revision-list">
                      {detailsForItem.revisions.slice(0, 10).map((revision) => (
                        <div className="revision-row" key={revision.id}>
                          <span className="rev-badge">v{formatNumber(revision.revisionNumber)}</span>
                          <span className="rev-time">{new Date(revision.createdAt).toLocaleString(locale)}</span>
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => {
                              setTitle(revision.title);
                              setBody(revision.body);
                              setEditing(true);
                            }}
                          >
                            {t('Restore to editor')}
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
