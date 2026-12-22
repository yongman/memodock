import { t, matchCount } from '../i18n.js';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { loadRecentSearches, pushRecentSearch, request } from '../api.js';
import { Icon } from '../components/Icons.js';
import { ItemCard } from '../components/ItemCard.js';
import type { Item } from '../types.js';

export function SearchPage({
  initialQuery = '',
  onOpen,
  onStatus
}: {
  initialQuery?: string;
  onOpen: (id: string, trigger?: HTMLElement) => void;
  onStatus: (message: string) => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [scope, setScope] = useState<'all' | 'inbox' | 'favorites' | 'archived'>('all');
  const [typeFilter, setTypeFilter] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [searchedQuery, setSearchedQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [recent, setRecent] = useState<string[]>(loadRecentSearches);

  const runSearch = useCallback(
    async (nextQuery: string, nextScope = scope, nextType = typeFilter) => {
      const trimmed = nextQuery.trim();
      if (!trimmed) {
        setItems([]);
        setSearchedQuery('');
        return;
      }
      setLoading(true);
      setSearchedQuery(trimmed);
      setRecent(pushRecentSearch(trimmed));
      try {
        const params = new URLSearchParams({ q: trimmed, view: nextScope });
        if (nextType) params.set('type', nextType);
        const data = await request(`/api/v1/search?${params.toString()}`);
        setItems(data.items ?? []);
      } catch (error) {
        onStatus(error instanceof Error ? error.message : t('Search failed'));
      } finally {
        setLoading(false);
      }
    },
    [scope, typeFilter, onStatus]
  );

  useEffect(() => {
    if (initialQuery) {
      setQuery(initialQuery);
      void runSearch(initialQuery);
    }
  }, [initialQuery]);

  useEffect(() => {
    const handleQuery = (event: Event) => {
      const nextQuery = (event as CustomEvent<string>).detail;
      setQuery(nextQuery);
      void runSearch(nextQuery);
    };
    window.addEventListener('memodock:search:query', handleQuery);
    return () => window.removeEventListener('memodock:search:query', handleQuery);
  }, [runSearch]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void runSearch(query);
  };

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>{t('Hybrid search')}</h1>
          <p className="page-subtitle">{t('Search titles, text, URLs, highlights, and attachments with full-text and local vector search.')}</p>
        </div>
      </div>

      <form className="search-hero-bar" onSubmit={submit}>
        <Icon name="search" size={19} className="search-hero-icon" />
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('Search English, Chinese, code, numbers, or domains…')}
          aria-label={t('Search terms')}
        />
        {query && (
          <button
            type="button"
            className="ghost-icon-btn"
            onClick={() => {
              setQuery('');
              setItems([]);
              setSearchedQuery('');
            }}
            aria-label={t('Clear search')}
          >
            <Icon name="close" size={15} />
          </button>
        )}
        <button type="submit" className="primary-button" disabled={loading}>
          {loading ? t('Searching…') : t('Search')}
        </button>
      </form>

      <div className="search-filter-row">
        <div className="filter-pills" role="group" aria-label={t('Search in')}>
          {([
            ['all', t('Everywhere')],
            ['inbox', t('Inbox')],
            ['favorites', t('Favorites only')],
            ['archived', t('Archive only')]
          ] as const).map(([val, lbl]) => (
            <button
              key={val}
              type="button"
              className={scope === val ? 'filter-pill active' : 'filter-pill'}
              onClick={() => {
                setScope(val);
                if (searchedQuery) void runSearch(searchedQuery, val, typeFilter);
              }}
            >
              {lbl}
            </button>
          ))}
        </div>

        <select
          className="compact-select"
          value={typeFilter}
          onChange={(event) => {
            const next = event.target.value;
            setTypeFilter(next);
            if (searchedQuery) void runSearch(searchedQuery, scope, next);
          }}
          aria-label={t('Filter by item type')}
        >
          <option value="">{t('All types')}</option>
          <option value="note">{t('Note')}</option>
          <option value="link">{t('Link')}</option>
          <option value="clip">{t('Clip')}</option>
          <option value="image">{t('Image')}</option>
          <option value="file">{t('File')}</option>
        </select>
      </div>

      {!searchedQuery && recent.length > 0 && (
        <div className="recent-searches">
          <span className="section-label">{t('Recent searches')}</span>
          <div className="tag-row">
            {recent.map((term) => (
              <button
                key={term}
                type="button"
                className="toggle-chip"
                onClick={() => {
                  setQuery(term);
                  void runSearch(term);
                }}
              >
                <Icon name="clock" size={12} />
                <span>{term}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {searchedQuery && (
        <p className="search-summary-note">
          <strong>{searchedQuery}</strong> · {matchCount(items.length)}
        </p>
      )}

      {loading ? (
        <div className="item-grid" aria-label={t('Searching your library')}>
          {[1, 2, 3, 4].map((entry) => (
            <div className="item-skeleton" key={entry}>
              <div className="skeleton-line w-35" />
              <div className="skeleton-line w-75 h-md" />
              <div className="skeleton-line w-90" />
            </div>
          ))}
        </div>
      ) : items.length > 0 ? (
        <div className="item-grid">
          {items.map((item) => (
            <ItemCard
              key={item.id}
              item={item}
              onOpen={(trigger) => onOpen(item.id, trigger)}
            />
          ))}
        </div>
      ) : searchedQuery ? (
        <div className="empty-state compact">
          <div className="empty-icon-ring"><Icon name="search" size={22} /></div>
          <strong>{t('No matches found')}</strong>
          <p>{t('Try another keyword or broaden the scope and type filters.')}</p>
        </div>
      ) : (
        <div className="empty-state compact">
          <div className="empty-icon-ring"><Icon name="search" size={22} /></div>
          <strong>{t('Find a note')}</strong>
          <p>{t('Search in Chinese and English, including code, source URLs, and highlights.')}</p>
        </div>
      )}
    </div>
  );
}
