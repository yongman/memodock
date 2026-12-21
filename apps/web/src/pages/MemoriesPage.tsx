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
    if (saving || (deleting && !window.confirm('永久删除这条记忆？此操作无法撤销。'))) return;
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
      onStatus(deleting ? '已删除记忆' : '已保存记忆');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '操作失败，请重试');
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
        {draft.id ? '编辑记忆' : '新建记忆'}
        <textarea autoFocus required maxLength={8000} value={draft.content} disabled={saving}
          placeholder="例如，项目文档使用简体中文。" onChange={event => setDraft({ ...draft, content: event.target.value })} />
      </label>
      <div className="memory-actions">
        <small className="muted">{draft.content.length} / 8000</small>
        <button className="secondary-button" type="button" disabled={saving} onClick={() => setDraft(undefined)}>取消</button>
        <button className="primary-button" disabled={saving || !draft.content.trim()}>保存记忆</button>
      </div>
    </form>
  );
  const busy = saving || !!draft;
  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>Agent 记忆</h1>
          <p className="page-subtitle">授权给本账号的 Agent 共享这些记忆。笔记搜索和 AI 问答只检索知识库。</p>
        </div>
        <button className="primary-button" disabled={busy} onClick={() => setDraft({ id: '', content: '' })}>
          <Icon name="plus" size={16} />新建记忆
        </button>
      </div>
      <form className="search-hero-bar" onSubmit={event => {
        event.preventDefault();
        setFilter({ q: query.trim(), offset: 0 });
      }}>
        <Icon name="search" size={19} className="search-hero-icon" />
        <input aria-label="搜索记忆" placeholder="搜索记忆…" maxLength={500} value={query} disabled={busy}
          onChange={event => setQuery(event.target.value)} />
        {(query || filter.q) && <button type="button" aria-label="清空搜索" className="ghost-icon-btn" disabled={busy}
          onClick={() => { setQuery(''); setFilter({ q: '', offset: 0 }); }}><Icon name="close" size={15} /></button>}
        <button className="primary-button" disabled={busy}>搜索</button>
      </form>
      <div className="memory-results">
        {draft?.id === '' && <div className="surface-card">{editor}</div>}
        {failed ? (
          <div className="error-banner" role="alert">记忆加载失败。<button className="ghost-xs" onClick={() => setFilter({ ...filter })}>重试</button></div>
        ) : !page ? (
          <p className="muted">正在加载记忆…</p>
        ) : page.memories.length ? (
          <div className="surface-card">
            {page.memories.map(memory => (
              <article key={memory.id} className="memory-entry">
                {draft?.id === memory.id ? editor : <>
                  <p>{memory.content}</p>
                  <div className="memory-actions">
                    <time className="muted" dateTime={memory.updatedAt} title={new Date(memory.updatedAt).toLocaleString()}>
                      更新于{formatRelativeDate(memory.updatedAt)}
                    </time>
                    <button className="ghost-xs" disabled={busy} onClick={() => setDraft(memory)}><Icon name="edit" size={14} />编辑</button>
                    <button className="ghost-xs" disabled={busy} onClick={() => void change(memory.id)}><Icon name="trash" size={14} />删除</button>
                  </div>
                </>}
              </article>
            ))}
          </div>
        ) : !draft && (
          <div className="empty-state">
            <div className="empty-icon-ring"><Icon name="message" size={22} /></div>
            <strong>{filter.q ? '没有匹配的记忆' : '还没有记忆'}</strong>
            <p>{filter.q ? '换个关键词，或清空搜索查看全部记忆。' : '新建一条记忆，或在设置中创建 MCP Token 供 Agent 保存记忆。'}</p>
          </div>
        )}
        {page && (filter.offset > 0 || page.hasMore) && (
          <div className="memory-actions">
            <span>第 {filter.offset / limit + 1} 页</span>
            <button className="secondary-button" disabled={busy || !filter.offset} onClick={() => setFilter({ ...filter, offset: filter.offset - limit })}>上一页</button>
            <button className="secondary-button" disabled={busy || !page.hasMore} onClick={() => setFilter({ ...filter, offset: filter.offset + limit })}>下一页</button>
          </div>
        )}
      </div>
    </div>
  );
}
