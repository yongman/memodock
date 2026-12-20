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
      onStatus(error instanceof Error ? error.message : '读取失败');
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
      onStatus(error instanceof Error ? error.message : '读取关联内容失败');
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
      onStatus(kind === 'collections' ? '集合已创建' : '标签已创建');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '创建失败');
    }
  };

  const removeEntry = async (id: string, entryName: string) => {
    if (!window.confirm(`确定删除${kind === 'collections' ? '集合' : '标签'}「${entryName}」吗？笔记内容本身不会被删除。`)) return;
    try {
      await request(`/api/v1/${kind}/${id}`, { method: 'DELETE' });
      if (selectedId === id) {
        setSelectedId(null);
        setFilteredItems([]);
      }
      await load();
      onStatus('已删除');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '删除失败');
    }
  };

  const entries = kind === 'collections' ? collections : tags;
  const selectedEntry = entries.find((e) => e.id === selectedId);

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>{kind === 'collections' ? '集合' : '标签'}</h1>
          <p className="page-subtitle">
            {kind === 'collections'
              ? '按项目或主题把分散的笔记、链接与剪藏聚合成清晰目录。点击任意集合浏览内容。'
              : '用轻量标签串联跨主题的知识节点。点击任意标签快速过滤相关条目。'}
          </p>
        </div>
      </div>

      <form className="inline-create-card" onSubmit={create}>
        <input
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={kind === 'collections' ? '输入新集合名称…' : '输入新标签名称…'}
        />
        {kind === 'collections' && (
          <input
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="一句话描述用途（可选）"
          />
        )}
        <button type="submit" className="primary-button">
          <Icon name="plus" size={15} />
          <span>创建</span>
        </button>
      </form>

      {entries.length === 0 ? (
        <div className="empty-state compact">
          <div className="empty-icon-ring"><Icon name={kind === 'collections' ? 'collection' : 'tag'} size={22} /></div>
          <strong>还没有{kind === 'collections' ? '集合' : '标签'}</strong>
          <p>创建一个轻量入口，之后在笔记详情中点击即可一键关联。</p>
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
                    <small>{(entry as Collection).description || '暂无描述'}</small>
                  )}
                </div>
                <span className="count-badge">{entry.itemCount ?? 0}</span>
                <button
                  type="button"
                  className="ghost-icon-btn is-danger org-delete-btn"
                  onClick={(event) => {
                    event.stopPropagation();
                    void removeEntry(entry.id, entry.name);
                  }}
                  aria-label={`删除 ${entry.name}`}
                  title="删除"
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
              <span className="section-label">{kind === 'collections' ? '集合内容' : '标签内容'}</span>
              <h2>{kind === 'tags' ? `#${selectedEntry.name}` : selectedEntry.name} · {filteredItems.length} 条</h2>
            </div>
            <button
              type="button"
              className="secondary-button btn-sm"
              onClick={() => {
                setSelectedId(null);
                setFilteredItems([]);
              }}
            >
              关闭预览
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
              <strong>这个{kind === 'collections' ? '集合' : '标签'}下还没有内容</strong>
              <p>打开任意笔记详情，在「整理 & 历史」中即可关联到这里。</p>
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
