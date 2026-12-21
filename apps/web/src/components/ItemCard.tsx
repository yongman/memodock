import { KeyboardEvent } from 'react';
import { formatRelativeDate, privacyLabel, typeLabel } from '../api.js';
import type { Item } from '../types.js';
import { Icon, itemTypeIcon } from './Icons.js';

function cleanSnippet(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[^\n]*\n?/g, '').replace(/```/g, ''))
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•>]\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function ItemCard({
  item,
  layout = 'grid',
  selected = false,
  onOpen,
  onFavorite,
  onArchive
}: {
  item: Item;
  layout?: 'grid' | 'list';
  selected?: boolean;
  onOpen: (trigger: HTMLElement) => void;
  onFavorite?: () => void;
  onArchive?: () => void;
}) {
  const openWithKeyboard = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target instanceof HTMLElement && event.target.closest('button, a')) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen(event.currentTarget);
    }
  };

  const snippet = cleanSnippet(item.snippet || item.body || '');
  const displayTitle = item.title || (snippet ? snippet.slice(0, 48) : '未命名笔记');
  const showSnippet = snippet.length > 0 && snippet !== displayTitle;
  const iconName = itemTypeIcon(item.type);

  if (layout === 'list') {
    return (
      <article
        className={`item-row ${selected ? 'is-selected' : ''}`}
        onClick={(event) => onOpen(event.currentTarget)}
        onKeyDown={openWithKeyboard}
        role="button"
        tabIndex={0}
        aria-label={`打开${displayTitle}`}
      >
        <span className={`type-badge type-${item.type}`}>
          <Icon name={iconName} size={15} />
        </span>
        <div className="item-row-main">
          <div className="item-row-title-line">
            <h3>{displayTitle}</h3>
            {item.privacyClass && item.privacyClass !== 'standard' && (
              <span className="privacy-pill" title={privacyLabel(item.privacyClass)}>
                <Icon name="lock" size={11} />
                {privacyLabel(item.privacyClass)}
              </span>
            )}
          </div>
          {showSnippet && <p className="item-row-snippet">{snippet}</p>}
        </div>
        <div className="item-row-meta">
          {(item.tags ?? []).slice(0, 2).map((tag) => (
            <span className="tag-pill" key={tag.id}>#{tag.name}</span>
          ))}
          {item.sourceDomain && <span className="source-pill">{item.sourceDomain}</span>}
          <span className="meta-time">{formatRelativeDate(item.updatedAt)}</span>
        </div>
        <div className="card-quick-actions" onClick={(e) => e.stopPropagation()}>
          {onFavorite && (
            <button
              type="button"
              className={`ghost-icon-btn ${item.isFavorite ? 'is-starred' : ''}`}
              onClick={onFavorite}
              aria-label={item.isFavorite ? '取消收藏' : '收藏'}
              aria-pressed={item.isFavorite}
              title={item.isFavorite ? '取消收藏' : '收藏'}
            >
              <Icon name={item.isFavorite ? 'star-filled' : 'star'} size={15} />
            </button>
          )}
          {onArchive && (
            <button
              type="button"
              className="ghost-icon-btn"
              onClick={onArchive}
              aria-label={item.status === 'archived' ? '移出归档' : '归档'}
              title={item.status === 'archived' ? '移出归档' : '归档'}
            >
              <Icon name="archive" size={15} />
            </button>
          )}
        </div>
      </article>
    );
  }

  return (
    <article
      className={`item-card ${selected ? 'is-selected' : ''}`}
      onClick={(event) => onOpen(event.currentTarget)}
      onKeyDown={openWithKeyboard}
      role="button"
      tabIndex={0}
      aria-label={`打开${displayTitle}`}
    >
      <div className="item-card-top">
        <span className={`type-badge type-${item.type}`}>
          <Icon name={iconName} size={14} />
          <span>{typeLabel(item.type)}</span>
        </span>
        <span className="meta-time">{formatRelativeDate(item.updatedAt)}</span>

        <div className="card-quick-actions" onClick={(e) => e.stopPropagation()}>
          {item.sourceUrl && (
            <a
              className="ghost-icon-btn"
              href={item.sourceUrl}
              target="_blank"
              rel="noreferrer"
              aria-label="打开来源链接"
              title="打开来源"
            >
              <Icon name="arrow-up-right" size={15} />
            </a>
          )}
          {onArchive && (
            <button
              type="button"
              className="ghost-icon-btn"
              onClick={onArchive}
              aria-label={item.status === 'archived' ? '移出归档' : '归档'}
              title={item.status === 'archived' ? '移出归档' : '归档'}
            >
              <Icon name="archive" size={15} />
            </button>
          )}
          {onFavorite && (
            <button
              type="button"
              className={`ghost-icon-btn ${item.isFavorite ? 'is-starred' : ''}`}
              onClick={onFavorite}
              aria-label={item.isFavorite ? '取消收藏' : '收藏'}
              aria-pressed={item.isFavorite}
              title={item.isFavorite ? '取消收藏' : '收藏'}
            >
              <Icon name={item.isFavorite ? 'star-filled' : 'star'} size={15} />
            </button>
          )}
        </div>
      </div>

      <h3 className="item-card-title">{displayTitle}</h3>
      {showSnippet && <p className="item-card-snippet">{snippet}</p>}

      <div className="item-card-bottom">
        <div className="tag-row">
          {item.sourceDomain && (
            <span className="source-pill">
              <Icon name="link" size={11} />
              {item.sourceDomain}
            </span>
          )}
          {(item.tags ?? []).slice(0, 3).map((tag) => (
            <span className="tag-pill" key={tag.id}>#{tag.name}</span>
          ))}
          {item.privacyClass && item.privacyClass !== 'standard' && (
            <span className="privacy-pill">
              <Icon name="lock" size={10} />
              {privacyLabel(item.privacyClass)}
            </span>
          )}
        </div>

        <span
          className={`index-dot ${item.indexStatus === 'failed' ? 'failed' : item.indexStatus === 'indexed' ? 'indexed' : 'pending'}`}
          title={
            item.indexStatus === 'indexed'
              ? '已完成全文与向量索引'
              : item.indexStatus === 'failed'
              ? item.indexError ?? '索引失败'
              : '正在建立索引'
          }
        >
          <span className="dot" />
          {item.indexStatus === 'indexed' ? '已索引' : item.indexStatus === 'failed' ? '失败' : '索引中'}
        </span>
      </div>
    </article>
  );
}
