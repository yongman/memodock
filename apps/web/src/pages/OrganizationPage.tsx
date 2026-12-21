import { t, formatNumber, itemCount } from '../i18n.js';
import { FormEvent, useEffect, useState } from 'react';
import { request } from '../api.js';
import { Icon } from '../components/Icons.js';
import { ItemCard } from '../components/ItemCard.js';
import type { Collection, Item, Tag } from '../types.js';

export function OrganizationPage({
  kind,
  onOpen,
  onStatus
}: {
  kind: 'collections' | 'tags';
  onOpen: (id: string, trigger?: HTMLElement) => void;
  onStatus: (message: string) => void;
}) {
  const [collections, setCollections] = useState<Collection[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filteredItems, setFilteredItems] = useState<Item[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);

  const load = async () => {
    try {
      if (kind === 'collections') {
        const data = await request('/api/v1/collections');
        setCollections(data.collections ?? []);
      } else {
        const data = await request('/api/v1/tags');
        setTags(data.tags ?? []);
      }
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not load data'));
    }
  };

  useEffect(() => {
    setSelectedId(null);
    setFilteredItems([]);
    void load();
  }, [kind]);

  const selectEntry = async (id: string) => {
    if (selectedId === id) {
      setSelectedId(null);
      setFilteredItems([]);
      return;
    }
    setSelectedId(id);
    setLoadingItems(true);
    try {
      const param = kind === 'collections' ? `collectionId=${id}` : `tagId=${id}`;
      const data = await request(`/api/v1/items?view=all&${param}`);
      setFilteredItems(data.items ?? []);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not load linked items'));
    } finally {
      setLoadingItems(false);
    }
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    try {
      await request(`/api/v1/${kind}`, {
        method: 'POST',
        body: JSON.stringify(kind === 'collections' ? { name: name.trim(), description: description.trim() } : { name: name.trim() })
      });
      setName('');
      setDescription('');
      await load();
      onStatus(kind === 'collections' ? t('Collection created') : t('Tag created'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not create'));
    }
  };

  const removeEntry = async (id: string, entryName: string) => {
    if (!window.confirm(kind === 'collections'
      ? t('Delete collection “{name}”? Your notes will be kept.', { name: entryName })
      : t('Delete tag “{name}”? Your notes will be kept.', { name: entryName }))) return;
    try {
      await request(`/api/v1/${kind}/${id}`, { method: 'DELETE' });
      if (selectedId === id) {
        setSelectedId(null);
        setFilteredItems([]);
      }
      await load();
      onStatus(t('Deleted'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Delete failed'));
    }
  };

  const entries = kind === 'collections' ? collections : tags;
  const selectedEntry = entries.find((e) => e.id === selectedId);

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>{kind === 'collections' ? t('Collections') : t('Tags')}</h1>
          <p className="page-subtitle">
            {kind === 'collections'
              ? t('Group notes, links, and clips by project or topic. Select a collection to browse its contents.')
              : t('Use tags to connect topics. Select a tag to filter items.')}
          </p>
        </div>
      </div>

      <form className="inline-create-card" onSubmit={create}>
        <input
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={kind === 'collections' ? t('New collection name…') : t('New tag name…')}
        />
        {kind === 'collections' && (
          <input
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder={t('Description (optional)')}
          />
        )}
        <button type="submit" className="primary-button">
          <Icon name="plus" size={15} />
          <span>{t('Create')}</span>
        </button>
      </form>

      {entries.length === 0 ? (
        <div className="empty-state compact">
          <div className="empty-icon-ring"><Icon name={kind === 'collections' ? 'collection' : 'tag'} size={22} /></div>
          <strong>{kind === 'collections' ? t('No collections yet') : t('No tags yet.')}</strong>
          <p>{t('Create one here, then link it from a note’s details.')}</p>
        </div>
      ) : (
        <div className="org-grid">
          {entries.map((entry) => {
            const isSelected = selectedId === entry.id;
            return (
              <div
                key={entry.id}
                className={`org-card ${isSelected ? 'active' : ''}`}
                onClick={() => void selectEntry(entry.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.target instanceof HTMLElement && e.target.closest('button')) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    void selectEntry(entry.id);
                  }
                }}
              >
                <span className="org-card-icon">
                  <Icon name={kind === 'collections' ? 'collection' : 'tag'} size={16} />
                </span>
                <div className="org-card-text">
                  <strong>{kind === 'tags' ? `#${entry.name}` : entry.name}</strong>
                  {kind === 'collections' && (
                    <small>{(entry as Collection).description || t('No description')}</small>
                  )}
                </div>
                <span className="count-badge">{formatNumber(entry.itemCount ?? 0)}</span>
                <button
                  type="button"
                  className="ghost-icon-btn is-danger org-delete-btn"
                  onClick={(event) => {
                    event.stopPropagation();
                    void removeEntry(entry.id, entry.name);
                  }}
                  aria-label={t('Delete {name}', { name: entry.name })}
                  title={t('Delete')}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {selectedEntry && (
        <section className="drilldown-section">
          <div className="section-heading">
            <div>
              <span className="section-label">{kind === 'collections' ? t('Collection items') : t('Tagged items')}</span>
              <h2>{kind === 'tags' ? `#${selectedEntry.name}` : selectedEntry.name} · {itemCount(filteredItems.length)}</h2>
            </div>
            <button
              type="button"
              className="secondary-button btn-sm"
              onClick={() => {
                setSelectedId(null);
                setFilteredItems([]);
              }}
            >
              {t('Close preview')}
            </button>
          </div>
          {loadingItems ? (
            <div className="item-grid">
              {[1, 2].map((n) => (
                <div className="item-skeleton" key={n}>
                  <div className="skeleton-line w-35" />
                  <div className="skeleton-line w-75 h-md" />
                </div>
              ))}
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="empty-state compact">
              <strong>{kind === 'collections' ? t('This collection is empty') : t('No items with this tag')}</strong>
              <p>{t('Open a note and use Organize & history to link it here.')}</p>
            </div>
          ) : (
            <div className="item-grid">
              {filteredItems.map((item) => (
                <ItemCard key={item.id} item={item} onOpen={(trigger) => onOpen(item.id, trigger)} />
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
