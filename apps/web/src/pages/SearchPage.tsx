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
        onStatus(error instanceof Error ? error.message : '搜索失败');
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
          <h1>混合搜索</h1>
          <p className="page-subtitle">全文关键词与本地向量语义加权融合，覆盖标题、正文、URL、高亮和附件文本。</p>
        </div>
      </div>

      <form className="search-hero-bar" onSubmit={submit}>
        <Icon name="search" size={19} className="search-hero-icon" />
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索中文、English、代码符号、数字或来源域名…"
          aria-label="搜索关键词"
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
            aria-label="清空搜索"
          >
            <Icon name="close" size={15} />
          </button>
        )}
        <button type="submit" className="primary-button" disabled={loading}>
          {loading ? '搜索中…' : '搜索'}
        </button>
      </form>

      <div className="search-filter-row">
        <div className="filter-pills" role="group" aria-label="搜索范围">
          {([
            ['all', '全部范围'],
            ['inbox', 'Inbox'],
            ['favorites', '仅收藏'],
            ['archived', '仅归档']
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
          aria-label="按内容类型筛选"
        >
          <option value="">全部类型</option>
          <option value="note">笔记</option>
          <option value="link">链接</option>
          <option value="clip">剪藏</option>
          <option value="image">图片</option>
          <option value="file">文件</option>
        </select>
      </div>

      {!searchedQuery && recent.length > 0 && (
        <div className="recent-searches">
          <span className="section-label">最近搜索</span>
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
          「<strong>{searchedQuery}</strong>」共找到 <strong>{items.length}</strong> 条匹配内容
        </p>
      )}

      {loading ? (
        <div className="item-grid" aria-label="正在搜索">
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
          <strong>没有找到匹配内容</strong>
          <p>换一个关键词，或者放宽范围和类型筛选再试试。</p>
        </div>
      ) : (
        <div className="empty-state compact">
          <div className="empty-icon-ring"><Icon name="search" size={22} /></div>
          <strong>即时找回你的记忆</strong>
          <p>支持中英文混合检索、代码片段、来源 URL 与高亮批注。</p>
        </div>
      )}
    </div>
  );
}
