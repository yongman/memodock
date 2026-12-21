import { t, itemCount, useLocale } from '../i18n.js';
import { useMemo, useState } from 'react';
import { loadLibraryLayout, saveLibraryLayout } from '../api.js';
import { Composer } from '../components/Composer.js';
import { Icon } from '../components/Icons.js';
import { ItemCard } from '../components/ItemCard.js';
import type { Item, View } from '../types.js';

export function LibraryPage({
  view,
  items,
  selectedId,
  onOpen,
  onFavorite,
  onArchive,
  onRefresh,
  title,
  subtitle,
  showComposer,
  onStatus,
  loading = false,
  composerFocusSignal = 0
}: {
  view: View;
  items: Item[];
  selectedId: string | null;
  onOpen: (id: string, trigger?: HTMLElement) => void;
  onFavorite: (item: Item) => void;
  onArchive: (item: Item) => void;
  onRefresh: () => void;
  title: string;
  subtitle: string;
  showComposer: boolean;
  onStatus: (message: string) => void;
  loading?: boolean;
  composerFocusSignal?: number;
}) {
  const TYPE_FILTERS: Array<{ value: string; label: string }> = [
    { value: 'all', label: t('All') },
    { value: 'note', label: t('Note') },
    { value: 'link', label: t('Link') },
    { value: 'clip', label: t('Clip') },
    { value: 'image', label: t('Image') },
    { value: 'file', label: t('File') }
  ];

const [typeFilter, setTypeFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'updated' | 'created' | 'title'>('updated');
  const [localFilter, setLocalFilter] = useState('');
  const [layout, setLayout] = useState<'grid' | 'list'>(loadLibraryLayout);

  const switchLayout = (next: 'grid' | 'list') => {
    setLayout(next);
    saveLibraryLayout(next);
  };

  const locale = useLocale();
  const filteredItems = useMemo(() => {
    const keyword = localFilter.trim().toLowerCase();
    return items
      .filter((item) => {
        if (typeFilter !== 'all' && item.type !== typeFilter) return false;
        if (!keyword) return true;
        return (
          (item.title || '').toLowerCase().includes(keyword) ||
          (item.body || '').toLowerCase().includes(keyword) ||
          (item.sourceDomain || '').toLowerCase().includes(keyword) ||
          (item.tags ?? []).some((tag) => tag.name.toLowerCase().includes(keyword))
        );
      })
      .sort((a, b) => {
        if (sortBy === 'title') return (a.title || '').localeCompare(b.title || '', locale);
        if (sortBy === 'created') return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      });
  }, [items, typeFilter, localFilter, sortBy, locale]);

  return (
    <div className="page-body">
      <div className="page-heading library-heading">
        <div>
          <h1>{title}</h1>
          {subtitle && <p className="page-subtitle">{subtitle}</p>}
        </div>
        <div className="page-heading-actions">
          <button type="button" className="secondary-button btn-sm" onClick={onRefresh} disabled={loading}>
            <Icon name="refresh" size={14} className={loading ? 'spin' : ''} />
            <span>{t('Refresh')}</span>
          </button>
        </div>
      </div>

      {showComposer && (
        <Composer onSaved={onRefresh} onStatus={onStatus} autoFocusSignal={composerFocusSignal} />
      )}

      <section className="library-section">
        <div className="library-toolbar">
          <div className="filter-pills" role="group" aria-label={t('Filter by type')}>
            {TYPE_FILTERS.map((entry) => (
              <button
                key={entry.value}
                type="button"
                className={typeFilter === entry.value ? 'filter-pill active' : 'filter-pill'}
                aria-pressed={typeFilter === entry.value}
                onClick={() => setTypeFilter(entry.value)}
              >
                {entry.label}
              </button>
            ))}
          </div>

          <div className="library-toolbar-right">
            <div className="inline-filter-box">
              <Icon name="search" size={13} />
              <input
                value={localFilter}
                onChange={(event) => setLocalFilter(event.target.value)}
                placeholder={t('Filter…')}
                aria-label={t('Filter this list')}
              />
              {localFilter && (
                <button type="button" className="clear-mini" onClick={() => setLocalFilter('')} aria-label={t('Clear filter')}>
                  <Icon name="close" size={12} />
                </button>
              )}
            </div>

            <select
              className="compact-select"
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value as 'updated' | 'created' | 'title')}
              aria-label={t('Sort by')}
            >
              <option value="updated">{t('Recently updated')}</option>
              <option value="created">{t('Recently created')}</option>
              <option value="title">{t('By title')}</option>
            </select>

            <div className="layout-toggle" role="group" aria-label={t('Layout')}>
              <button
                type="button"
                className={layout === 'grid' ? 'layout-btn active' : 'layout-btn'}
                onClick={() => switchLayout('grid')}
                aria-pressed={layout === 'grid'}
                aria-label={t('Grid view')}
                title={t('Grid view')}
              >
                <Icon name="grid" size={15} />
              </button>
              <button
                type="button"
                className={layout === 'list' ? 'layout-btn active' : 'layout-btn'}
                onClick={() => switchLayout('list')}
                aria-pressed={layout === 'list'}
                aria-label={t('List view')}
                title={t('List view')}
              >
                <Icon name="list" size={15} />
              </button>
            </div>
          </div>
        </div>

        <div className="library-count-bar">
          <span>
            <strong>{itemCount(filteredItems.length)}</strong>
            {filteredItems.length !== items.length && t(' (filtered from {total})', { total: items.length })}
          </span>
          <span className="shortcut-hint">{t('Use')} <kbd className="kbd-chip">J</kbd> / <kbd className="kbd-chip">K</kbd> {t('to browse')}</span>
        </div>

        {loading && items.length === 0 ? (
          <div className="item-grid" aria-label={t('Loading items')}>
            {[1, 2, 3, 4].map((entry) => (
              <div className="item-skeleton" key={entry}>
                <div className="skeleton-line w-35" />
                <div className="skeleton-line w-75 h-md" />
                <div className="skeleton-line w-95" />
                <div className="skeleton-line w-60" />
              </div>
            ))}
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon-ring">
              <Icon name={view === 'favorites' ? 'star' : view === 'archived' ? 'archive' : 'inbox'} size={24} />
            </div>
            <strong>{items.length > 0 ? t('No items match your filters') : t('Nothing here yet')}</strong>
            <p>
              {items.length > 0
                ? t('Try a different type or clear the search field.')
                : showComposer
                ? t('Add an idea, paste a link, or drop a file above to start your library.')
                : t('Items you favorite or organize will appear here.')}
            </p>
            {items.length > 0 && (
              <button
                type="button"
                className="secondary-button btn-sm"
                onClick={() => {
                  setTypeFilter('all');
                  setLocalFilter('');
                }}
              >
                {t('Reset filters')}
              </button>
            )}
          </div>
        ) : (
          <div className={layout === 'grid' ? 'item-grid' : 'item-list'}>
            {filteredItems.map((item) => (
              <ItemCard
                key={item.id}
                item={item}
                layout={layout}
                selected={selectedId === item.id}
                onOpen={(trigger) => onOpen(item.id, trigger)}
                onFavorite={() => onFavorite(item)}
                onArchive={() => onArchive(item)}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
