import { useMemo, useState } from 'react';
import { loadLibraryLayout, saveLibraryLayout } from '../api.js';
import { Composer } from '../components/Composer.js';
import { Icon } from '../components/Icons.js';
import { ItemCard } from '../components/ItemCard.js';
import type { Item, View } from '../types.js';

const TYPE_FILTERS: Array<{ value: string; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'note', label: '笔记' },
  { value: 'link', label: '链接' },
  { value: 'clip', label: '剪藏' },
  { value: 'image', label: '图片' },
  { value: 'file', label: '文件' }
];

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
  const [typeFilter, setTypeFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'updated' | 'created' | 'title'>('updated');
  const [localFilter, setLocalFilter] = useState('');
  const [layout, setLayout] = useState<'grid' | 'list'>(loadLibraryLayout);

  const switchLayout = (next: 'grid' | 'list') => {
    setLayout(next);
    saveLibraryLayout(next);
  };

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
        if (sortBy === 'title') return (a.title || '').localeCompare(b.title || '', 'zh-CN');
        if (sortBy === 'created') return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      });
  }, [items, typeFilter, localFilter, sortBy]);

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
            <span>刷新</span>
          </button>
        </div>
      </div>

      {showComposer && (
        <Composer onSaved={onRefresh} onStatus={onStatus} autoFocusSignal={composerFocusSignal} />
      )}

      <section className="library-section">
        <div className="library-toolbar">
          <div className="filter-pills" role="group" aria-label="按类型筛选">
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
                placeholder="筛选当前列表…"
                aria-label="筛选当前列表"
              />
              {localFilter && (
                <button type="button" className="clear-mini" onClick={() => setLocalFilter('')} aria-label="清除筛选">
                  <Icon name="close" size={12} />
                </button>
              )}
            </div>

            <select
              className="compact-select"
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value as 'updated' | 'created' | 'title')}
              aria-label="排序方式"
            >
              <option value="updated">最近更新</option>
              <option value="created">最近创建</option>
              <option value="title">按标题</option>
            </select>

            <div className="layout-toggle" role="group" aria-label="视图切换">
              <button
                type="button"
                className={layout === 'grid' ? 'layout-btn active' : 'layout-btn'}
                onClick={() => switchLayout('grid')}
                aria-pressed={layout === 'grid'}
                aria-label="卡片视图"
                title="卡片视图"
              >
                <Icon name="grid" size={15} />
              </button>
              <button
                type="button"
                className={layout === 'list' ? 'layout-btn active' : 'layout-btn'}
                onClick={() => switchLayout('list')}
                aria-pressed={layout === 'list'}
                aria-label="列表视图"
                title="列表视图"
              >
                <Icon name="list" size={15} />
              </button>
            </div>
          </div>
        </div>

        <div className="library-count-bar">
          <span>
            共 <strong>{filteredItems.length}</strong> 条内容
            {filteredItems.length !== items.length && `（已从 ${items.length} 条中筛选）`}
          </span>
          <span className="shortcut-hint">按 <kbd className="kbd-chip">J</kbd> / <kbd className="kbd-chip">K</kbd> 浏览</span>
        </div>

        {loading && items.length === 0 ? (
          <div className="item-grid" aria-label="正在加载内容">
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
            <strong>{items.length > 0 ? '没有符合筛选条件的内容' : '这里还没有内容'}</strong>
            <p>
              {items.length > 0
                ? '试试切换内容类型或清空搜索关键词。'
                : showComposer
                ? '在上方记录第一条灵感、粘贴链接或拖入文件，建立你的个人知识库。'
                : '当你在这里收藏或整理内容后，它们会出现在此处。'}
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
                重置筛选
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
