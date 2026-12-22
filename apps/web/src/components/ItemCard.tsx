import { t } from '../i18n.js';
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

  const snippet = cleanSnippet(item.body === '' ? '' : item.snippet || item.body || '');
  const displayTitle = item.title || (snippet ? snippet.slice(0, 48) : t('Untitled note'));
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
        aria-label={t('Open {title}', { title: displayTitle })}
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
              aria-label={item.isFavorite ? t('Remove from favorites') : t('Favorite')}
              aria-pressed={item.isFavorite}
              title={item.isFavorite ? t('Remove from favorites') : t('Favorite')}
            >
              <Icon name={item.isFavorite ? 'star-filled' : 'star'} size={15} />
            </button>
          )}
          {onArchive && (
            <button
              type="button"
              className="ghost-icon-btn"
              onClick={onArchive}
              aria-label={item.status === 'archived' ? t('Unarchive') : t('Archive')}
              title={item.status === 'archived' ? t('Unarchive') : t('Archive')}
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
      aria-label={t('Open {title}', { title: displayTitle })}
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
              aria-label={t('Open source link')}
              title={t('Open source')}
            >
              <Icon name="arrow-up-right" size={15} />
            </a>
          )}
          {onArchive && (
            <button
              type="button"
              className="ghost-icon-btn"
              onClick={onArchive}
              aria-label={item.status === 'archived' ? t('Unarchive') : t('Archive')}
              title={item.status === 'archived' ? t('Unarchive') : t('Archive')}
            >
              <Icon name="archive" size={15} />
            </button>
          )}
          {onFavorite && (
            <button
              type="button"
              className={`ghost-icon-btn ${item.isFavorite ? 'is-starred' : ''}`}
              onClick={onFavorite}
              aria-label={item.isFavorite ? t('Remove from favorites') : t('Favorite')}
              aria-pressed={item.isFavorite}
              title={item.isFavorite ? t('Remove from favorites') : t('Favorite')}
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
              ? t('Full-text and vector indexing complete')
              : item.indexStatus === 'failed'
              ? t('Indexing failed')
              : t('Indexing in progress')
          }
        >
          <span className="dot" />
          {item.indexStatus === 'indexed' ? t('Indexed') : item.indexStatus === 'failed' ? t('Failed') : t('Indexing')}
        </span>
      </div>
    </article>
  );
}
