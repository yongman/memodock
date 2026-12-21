import { t, formatNumber, locale } from '../i18n.js';
import { useEffect, useState } from 'react';
import { formatRelativeDate, request } from '../api.js';
import { Icon } from '../components/Icons.js';

type Memory = { id: string; content: string; updatedAt: string };
type Page = { memories: Memory[]; hasMore: boolean };
const limit = 20;
const path = '/api/v1/memories';

export function MemoriesPage({ onStatus }: { onStatus: (message: string) => void }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState({ q: '', offset: 0 });
  const [page, setPage] = useState<Page>();
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<Pick<Memory, 'id' | 'content'>>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    setPage(undefined);
    request(`${path}/search`, {
      method: 'POST', body: JSON.stringify({ ...filter, limit }), signal: controller.signal
    }).then(data => {
      if (!controller.signal.aborted) setPage(data);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [filter]);

  async function change(id: string, content?: string) {
    const deleting = content === undefined;
    if (saving || (deleting && !window.confirm(t('Delete this memory permanently? This cannot be undone.')))) return;
    setSaving(true);
    try {
      await request(id ? `${path}/${id}` : path, {
        method: deleting ? 'DELETE' : id ? 'PATCH' : 'POST',
        body: deleting ? undefined : JSON.stringify({ content })
      });
      setDraft(undefined);
      if (deleting) {
        const offset = page?.memories.length === 1 ? Math.max(filter.offset - limit, 0) : filter.offset;
        setFilter({ ...filter, offset });
      } else {
        setQuery('');
        setFilter({ q: '', offset: 0 });
      }
      onStatus(deleting ? t('Memory deleted') : t('Memory saved'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Action failed. Try again.'));
    } finally {
      setSaving(false);
    }
  }

  const editor = draft && (
    <form onSubmit={event => {
      event.preventDefault();
      void change(draft.id, draft.content);
    }}>
      <label>
        {draft.id ? t('Edit memory') : t('New memory')}
        <textarea autoFocus required maxLength={8000} value={draft.content} disabled={saving}
          placeholder={t('For example, write project docs in Simplified Chinese.')} onChange={event => setDraft({ ...draft, content: event.target.value })} />
      </label>
      <div className="memory-actions">
        <small className="muted">{formatNumber(draft.content.length)} / {formatNumber(8000)}</small>
        <button className="secondary-button" type="button" disabled={saving} onClick={() => setDraft(undefined)}>{t('Cancel')}</button>
        <button className="primary-button" disabled={saving || !draft.content.trim()}>{t('Save memory')}</button>
      </div>
    </form>
  );
  const busy = saving || !!draft;
  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>{t('Agent memories')}</h1>
          <p className="page-subtitle">{t('Agents authorized on this account share these memories. Note search and AI Q&A use only your library.')}</p>
        </div>
        <button className="primary-button" disabled={busy} onClick={() => setDraft({ id: '', content: '' })}>
          <Icon name="plus" size={16} />{t('New memory')}
        </button>
      </div>
      <form className="search-hero-bar" onSubmit={event => {
        event.preventDefault();
        setFilter({ q: query.trim(), offset: 0 });
      }}>
        <Icon name="search" size={19} className="search-hero-icon" />
        <input aria-label={t('Search memories')} placeholder={t('Search memories…')} maxLength={500} value={query} disabled={busy}
          onChange={event => setQuery(event.target.value)} />
        {(query || filter.q) && <button type="button" aria-label={t('Clear search')} className="ghost-icon-btn" disabled={busy}
          onClick={() => { setQuery(''); setFilter({ q: '', offset: 0 }); }}><Icon name="close" size={15} /></button>}
        <button className="primary-button" disabled={busy}>{t('Search')}</button>
      </form>
      <div className="memory-results">
        {draft?.id === '' && <div className="surface-card">{editor}</div>}
        {failed ? (
          <div className="error-banner" role="alert">{t('Could not load memories.')}<button className="ghost-xs" onClick={() => setFilter({ ...filter })}>{t('Try again')}</button></div>
        ) : !page ? (
          <p className="muted">{t('Loading memories…')}</p>
        ) : page.memories.length ? (
          <div className="surface-card">
            {page.memories.map(memory => (
              <article key={memory.id} className="memory-entry">
                {draft?.id === memory.id ? editor : <>
                  <p>{memory.content}</p>
                  <div className="memory-actions">
                    <time className="muted" dateTime={memory.updatedAt} title={new Date(memory.updatedAt).toLocaleString(locale)}>
                      {t('Updated')}{formatRelativeDate(memory.updatedAt)}
                    </time>
                    <button className="ghost-xs" disabled={busy} onClick={() => setDraft(memory)}><Icon name="edit" size={14} />{t('Edit')}</button>
                    <button className="ghost-xs" disabled={busy} onClick={() => void change(memory.id)}><Icon name="trash" size={14} />{t('Delete')}</button>
                  </div>
                </>}
              </article>
            ))}
          </div>
        ) : !draft && (
          <div className="empty-state">
            <div className="empty-icon-ring"><Icon name="message" size={22} /></div>
            <strong>{filter.q ? t('No matching memories') : t('No memories yet')}</strong>
            <p>{filter.q ? t('Try another keyword or clear your search to see all memories.') : t('Create a memory or generate an MCP token in Settings so an agent can save memories.')}</p>
          </div>
        )}
        {page && (filter.offset > 0 || page.hasMore) && (
          <div className="memory-actions">
            <span>{t('Page {page}', { page: filter.offset / limit + 1 })}</span>
            <button className="secondary-button" disabled={busy || !filter.offset} onClick={() => setFilter({ ...filter, offset: filter.offset - limit })}>{t('Previous')}</button>
            <button className="secondary-button" disabled={busy || !page.hasMore} onClick={() => setFilter({ ...filter, offset: filter.offset + limit })}>{t('Next')}</button>
          </div>
        )}
      </div>
    </div>
  );
}
