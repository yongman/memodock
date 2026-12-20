import { FormEvent, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

type User = { id: string; email: string; displayName: string };
type Tag = { id: string; name: string; itemCount?: number };
type Collection = { id: string; name: string; description: string; itemCount?: number };
type Item = {
  id: string;
  title: string;
  body: string;
  type: string;
  contentFormat?: string;
  sourceUrl?: string | null;
  sourceDomain?: string | null;
  privacyClass?: 'standard' | 'sensitive' | 'local_only';
  status: 'inbox' | 'archived' | 'deleted';
  isFavorite: boolean;
  indexStatus?: string;
  indexError?: string | null;
  createdAt: string;
  updatedAt: string;
  snippet?: string;
  tags?: Tag[];
  collections?: Collection[];
};
type Citation = { id: string; itemId: string; title: string; excerpt: string; sourceUrl?: string | null; locator?: { position?: number } };
type Message = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  citations?: Citation[];
  processingMetadata?: {
    channel?: string;
    provider?: string;
    model?: string | null;
    embeddingModel?: string;
    embeddingVersion?: string;
    scope?: string;
    excludedCount?: number;
  };
};
type Revision = { id: string; revisionNumber: number; title: string; body: string; createdAt: string };
type ItemDetails = { item: Item; revisions: Revision[]; attachments: Array<{ id: string; fileName: string; contentType: string; byteSize: number }> };
type View = 'inbox' | 'all' | 'favorites' | 'archived' | 'collections' | 'tags' | 'search' | 'ai' | 'settings';

const apiBase = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000';
const queueKey = 'memodock-offline-queue';
const recentKey = 'memodock-recent-cache';

async function request(path: string, options: RequestInit = {}) {
  const isForm = options.body instanceof FormData;
  const headers = new Headers(options.headers);
  if (!isForm && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const response = await fetch(`${apiBase}${path}`, { ...options, credentials: 'include', headers });
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(data?.error?.message ?? '请求失败');
  return data;
}

function loadQueue(): Array<{ clientEventId: string; entityType: 'item'; operation: 'create'; payload: Record<string, unknown> }> {
  try {
    return JSON.parse(localStorage.getItem(queueKey) ?? '[]');
  } catch {
    return [];
  }
}

function saveQueue(queue: ReturnType<typeof loadQueue>) {
  localStorage.setItem(queueKey, JSON.stringify(queue));
}

function queueCapture(payload: Record<string, unknown>) {
  const queue = loadQueue();
  queue.push({ clientEventId: crypto.randomUUID(), entityType: 'item', operation: 'create', payload });
  saveQueue(queue);
}

function cacheItems(items: Item[]) {
  localStorage.setItem(recentKey, JSON.stringify(items.slice(0, 20)));
}

function cachedItems() {
  try {
    return JSON.parse(localStorage.getItem(recentKey) ?? '[]') as Item[];
  } catch {
    return [];
  }
}

async function flushQueue() {
  const queue = loadQueue();
  if (!queue.length || !navigator.onLine) return;
  try {
    const result = await request('/api/v1/sync/push', { method: 'POST', body: JSON.stringify({ events: queue }) });
    const failed = new Set((result.failed ?? []).map((entry: { clientEventId: string }) => entry.clientEventId));
    saveQueue(queue.filter((entry) => failed.has(entry.clientEventId)));
  } catch {
    // The queue stays local until the next online event.
  }
}

function AuthPanel({ onLogin }: { onLogin: (user: User) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    try {
      const data = await request(`/api/v1/auth/${mode}`, {
        method: 'POST',
        body: JSON.stringify({ email, password, ...(mode === 'register' ? { displayName } : {}) })
      });
      onLogin(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : '请求失败');
    }
  };

  return <main className="auth-shell">
    <section className="auth-card">
      <div className="logo-lockup"><span className="brand-mark">M</span><span>MemoDock</span></div>
      <p className="eyebrow">PERSONAL KNOWLEDGE DOCK</p>
      <h1>把值得回来的内容，停靠在一个地方。</h1>
      <p className="muted">捕获、搜索、整理和带引用问答都从这里开始。</p>
      <form onSubmit={submit}>
        {mode === 'register' && <label>显示名称<input autoComplete="name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="Ray" /></label>}
        <label>邮箱<input required autoComplete="email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" /></label>
        <label>密码<input required minLength={12} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="至少 12 位" /></label>
        {error && <p className="error">{error}</p>}
        <button type="submit">{mode === 'login' ? '登录 MemoDock' : '创建账户'}</button>
      </form>
      <button className="link-button" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
        {mode === 'login' ? '还没有账户？创建一个' : '已有账户？返回登录'}
      </button>
    </section>
  </main>;
}

function SyncPill({ offline }: { offline: boolean }) {
  const queued = loadQueue().length;
  return <span className={`sync-pill ${offline ? 'offline' : ''}`}><span className="status-dot" /> {offline ? '离线模式' : '已同步'}{queued ? ` · ${queued} 条待上传` : ''}</span>;
}

function Sidebar({ active, onNavigate, user, onLogout, offline }: {
  active: View;
  onNavigate: (view: View) => void;
  user: User;
  onLogout: () => void;
  offline: boolean;
}) {
  const primary: Array<[View, string, string]> = [
    ['inbox', 'Inbox', '✦'],
    ['all', '全部内容', '▦'],
    ['favorites', '收藏', '♡'],
    ['archived', '归档', '↓']
  ];
  return <aside className="sidebar">
    <div className="brand"><span className="brand-mark">M</span><span>MemoDock</span></div>
    <p className="sidebar-label">知识库</p>
    <nav>
      {primary.map(([view, label, icon]) => <button key={view} className={active === view ? 'nav-item active' : 'nav-item'} onClick={() => onNavigate(view)}><span>{icon}</span>{label}</button>)}
      <button className={active === 'collections' ? 'nav-item active' : 'nav-item'} onClick={() => onNavigate('collections')}><span>▤</span>集合</button>
      <button className={active === 'tags' ? 'nav-item active' : 'nav-item'} onClick={() => onNavigate('tags')}><span>#</span>标签</button>
    </nav>
    <p className="sidebar-label">工作台</p>
    <nav>
      <button className={active === 'search' ? 'nav-item active' : 'nav-item'} onClick={() => onNavigate('search')}><span>⌕</span>全局搜索</button>
      <button className={active === 'ai' ? 'nav-item active' : 'nav-item'} onClick={() => onNavigate('ai')}><span>✧</span>AI 问答</button>
      <button className={active === 'settings' ? 'nav-item active' : 'nav-item'} onClick={() => onNavigate('settings')}><span>⚙</span>设置</button>
    </nav>
    <div className="sidebar-footer">
      <SyncPill offline={offline} />
      <div className="account-row"><div className="avatar small">{user.displayName.slice(0, 1).toUpperCase()}</div><div><strong>{user.displayName}</strong><small>{user.email}</small></div></div>
      <button className="link-button sidebar-logout" onClick={onLogout}>退出登录</button>
    </div>
  </aside>;
}

function Composer({ onSaved, onStatus }: { onSaved: () => void; onStatus: (message: string) => void }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [type, setType] = useState<Item['type']>('note');
  const [format, setFormat] = useState('plain');
  const [sourceUrl, setSourceUrl] = useState('');
  const [privacyClass, setPrivacyClass] = useState<Item['privacyClass']>('standard');
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!body.trim() && !file) return;
    const payload = { title, body, type: file ? (file.type.startsWith('image/') ? 'image' : 'file') : type, contentFormat: format, privacyClass, ...(sourceUrl ? { sourceUrl } : {}) };
    setSaving(true);
    onStatus('正在保存…');
    try {
      const data = await request('/api/v1/items', {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify(payload)
      });
      if (file) {
        const form = new FormData();
        form.append('file', file);
        await request(`/api/v1/items/${data.item.id}/attachments`, { method: 'POST', body: form });
      }
      setTitle('');
      setBody('');
      setSourceUrl('');
      setFile(null);
      onStatus('已保存到 Inbox');
      onSaved();
    } catch (error) {
      if (!navigator.onLine && !file) {
        queueCapture(payload);
        setTitle('');
        setBody('');
        setSourceUrl('');
        onStatus('已进入离线队列，恢复网络后自动上传');
        onSaved();
      } else {
        onStatus(error instanceof Error ? error.message : '保存失败');
      }
    } finally {
      setSaving(false);
    }
  };

  return <section className="capture-card">
    <div className="capture-heading"><div><p className="eyebrow">QUICK CAPTURE</p><h2>现在在想什么？</h2></div><span className="capture-hint">⌘ / Ctrl + Enter 保存</span></div>
    <form onSubmit={save}>
      <input className="title-input" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="标题（可选）" />
      <textarea value={body} onChange={(event) => setBody(event.target.value)} placeholder="写下一段想法、Markdown、代码、链接或稍后整理的素材…" />
      <div className="composer-tools">
        <select value={type} onChange={(event) => setType(event.target.value as Item['type'])}><option value="note">文字笔记</option><option value="link">链接</option><option value="clip">剪藏</option></select>
        <select value={format} onChange={(event) => setFormat(event.target.value)}><option value="plain">纯文本</option><option value="markdown">Markdown</option><option value="code">代码</option></select>
        <select value={privacyClass} onChange={(event) => setPrivacyClass(event.target.value as Item['privacyClass'])}><option value="standard">可按策略处理</option><option value="sensitive">敏感内容</option><option value="local_only">仅本机处理</option></select>
        <input value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} placeholder="来源 URL（可选）" type="url" />
        <label className="file-button">附件<input type="file" onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></label>
      </div>
      {file && <div className="file-chip">{file.name}<button type="button" onClick={() => setFile(null)}>×</button></div>}
      <div className="capture-actions"><span>原始内容会先落地，索引状态随后更新</span><button type="submit" disabled={saving}>{saving ? '保存中…' : '保存笔记 ↗'}</button></div>
    </form>
  </section>;
}

function ItemCard({ item, onOpen, onFavorite }: { item: Item; onOpen: () => void; onFavorite: () => void }) {
  return <article className="item-card" onClick={onOpen}>
    <div className="item-card-top"><span className="item-type">{item.type === 'link' ? '↗' : item.type === 'clip' ? '▣' : item.type === 'image' ? '▧' : '✦'}</span><span className="item-meta">{item.type} · {new Date(item.updatedAt).toLocaleDateString('zh-CN')}</span><button className={`icon-button ${item.isFavorite ? 'selected' : ''}`} onClick={(event) => { event.stopPropagation(); onFavorite(); }} aria-label="收藏">♥</button></div>
    <h3>{item.title || '未命名笔记'}</h3>
    <p className="item-snippet">{item.snippet || item.body || '没有正文'}</p>
    <div className="item-card-bottom">
      <div className="tag-row">{(item.tags ?? []).slice(0, 3).map((tag) => <span className="tag" key={tag.id}>#{tag.name}</span>)}{item.sourceDomain && <span className="tag source-tag">{item.sourceDomain}</span>}</div>
      <span className={`index-state ${item.indexStatus === 'failed' ? 'failed' : ''}`}>{item.indexStatus === 'indexed' ? '已索引' : item.indexStatus === 'failed' ? '索引失败' : '索引中'}</span>
    </div>
  </article>;
}

function ItemDetail({ itemId, onClose, onChanged, onStatus }: { itemId: string; onClose: () => void; onChanged: () => void; onStatus: (message: string) => void }) {
  const [details, setDetails] = useState<ItemDetails | null>(null);
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [allCollections, setAllCollections] = useState<Collection[]>([]);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [selectedCollections, setSelectedCollections] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [format, setFormat] = useState('plain');
  const [privacyClass, setPrivacyClass] = useState<Item['privacyClass']>('standard');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    Promise.all([request(`/api/v1/items/${itemId}`), request('/api/v1/tags'), request('/api/v1/collections')])
      .then(([data, tagData, collectionData]) => {
        setDetails(data);
        setAllTags(tagData.tags);
        setAllCollections(collectionData.collections);
        setSelectedTags((data.item.tags ?? []).map((tag: Tag) => tag.id));
        setSelectedCollections((data.item.collections ?? []).map((collection: Collection) => collection.id));
        setTitle(data.item.title);
        setBody(data.item.body);
        setFormat(data.item.contentFormat ?? 'plain');
        setPrivacyClass(data.item.privacyClass ?? 'standard');
      }).catch((error) => onStatus(error instanceof Error ? error.message : '读取失败'));
  }, [itemId]);
  if (!details) return <div className="detail-panel"><div className="loading-inline">正在打开内容…</div></div>;
  const item = details.item;
  const save = async () => {
    setSaving(true);
    try {
      await request(`/api/v1/items/${itemId}`, { method: 'PATCH', body: JSON.stringify({ title, body, contentFormat: format, privacyClass }) });
      await request(`/api/v1/items/${itemId}/tags`, { method: 'PUT', body: JSON.stringify({ tagIds: selectedTags }) });
      await request(`/api/v1/items/${itemId}/collections`, { method: 'PUT', body: JSON.stringify({ collectionIds: selectedCollections }) });
      onStatus('已保存新版本');
      onChanged();
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!window.confirm('删除后内容不会再出现在搜索和 AI 引用中，确定删除吗？')) return;
    await request(`/api/v1/items/${itemId}`, { method: 'DELETE' });
    onStatus('内容已删除');
    onChanged();
    onClose();
  };
  return <aside className="detail-panel">
    <div className="detail-header"><div><span className="eyebrow">CONTENT DETAIL</span><h2>{item.title || '未命名笔记'}</h2></div><button className="close-button" onClick={onClose}>×</button></div>
    <div className="detail-actions"><button className="secondary-button" onClick={() => request(`/api/v1/items/${itemId}/favorite`, { method: 'POST', body: JSON.stringify({ value: !item.isFavorite }) }).then(onChanged)}>{item.isFavorite ? '已收藏' : '收藏'}</button><button className="secondary-button" onClick={() => request(`/api/v1/items/${itemId}/archive`, { method: 'POST', body: JSON.stringify({ archived: item.status !== 'archived' }) }).then(onChanged)}>{item.status === 'archived' ? '移出归档' : '归档'}</button><button className="danger-button" onClick={remove}>删除</button></div>
    <label>标题<input value={title} onChange={(event) => setTitle(event.target.value)} /></label>
    <label>格式<select value={format} onChange={(event) => setFormat(event.target.value)}><option value="plain">纯文本</option><option value="markdown">Markdown</option><option value="code">代码</option></select></label>
    <label>处理范围<select value={privacyClass} onChange={(event) => setPrivacyClass(event.target.value as Item['privacyClass'])}><option value="standard">可按策略处理</option><option value="sensitive">敏感内容</option><option value="local_only">仅本机处理</option></select></label>
    <label>正文<textarea className="detail-editor" value={body} onChange={(event) => setBody(event.target.value)} /></label>
    <div className="detail-organizers">
      <div><div className="section-label">标签</div><div className="check-list">{allTags.length ? allTags.map((tag) => <label className="check-row" key={tag.id}><input type="checkbox" checked={selectedTags.includes(tag.id)} onChange={(event) => setSelectedTags((current) => event.target.checked ? [...current, tag.id] : current.filter((id) => id !== tag.id))} />#{tag.name}</label>) : <small className="muted">先在标签页面创建标签</small>}</div></div>
      <div><div className="section-label">集合</div><div className="check-list">{allCollections.length ? allCollections.map((collection) => <label className="check-row" key={collection.id}><input type="checkbox" checked={selectedCollections.includes(collection.id)} onChange={(event) => setSelectedCollections((current) => event.target.checked ? [...current, collection.id] : current.filter((id) => id !== collection.id))} />{collection.name}</label>) : <small className="muted">先在集合页面创建集合</small>}</div></div>
    </div>
    <button className="primary-button wide" disabled={saving} onClick={save}>{saving ? '保存中…' : '保存新版本'}</button>
    {item.sourceUrl && <a className="source-link" href={item.sourceUrl} target="_blank" rel="noreferrer">打开来源 ↗</a>}
    <section className="history-section"><div className="section-label">版本历史 · {details.revisions.length}</div>{details.revisions.slice(0, 8).map((revision) => <div className="revision-row" key={revision.id}><span>v{revision.revisionNumber}</span><span>{new Date(revision.createdAt).toLocaleString('zh-CN')}</span><button className="link-button" onClick={() => { setTitle(revision.title); setBody(revision.body); }}>恢复到草稿</button></div>)}</section>
    {details.attachments.length > 0 && <section className="history-section"><div className="section-label">附件</div>{details.attachments.map((attachment) => <a className="attachment-row" key={attachment.id} href={`${apiBase}/api/v1/attachments/${attachment.id}/download`} target="_blank" rel="noreferrer">{attachment.fileName}<span>{Math.round(attachment.byteSize / 1024)} KB</span></a>)}</section>}
  </aside>;
}

function LibraryPage({ view, items, onOpen, onFavorite, onRefresh, title, subtitle, showComposer, status, onStatus }: {
  view: View;
  items: Item[];
  onOpen: (id: string) => void;
  onFavorite: (item: Item) => void;
  onRefresh: () => void;
  title: string;
  subtitle: string;
  showComposer: boolean;
  status: string;
  onStatus: (message: string) => void;
}) {
  return <div className="page-body">
    <div className="page-heading"><div><p className="eyebrow">{view.toUpperCase()} / MEMODOCK</p><h1>{title}</h1><p className="muted">{subtitle}</p></div><button className="secondary-button" onClick={onRefresh}>刷新</button></div>
    {showComposer && <><Composer onSaved={onRefresh} onStatus={onStatus} /><div className="status-line">{status}</div></>}
    <section className="library-section"><div className="section-heading"><div><p className="eyebrow">RECENT CONTENT</p><h2>{items.length} 条内容</h2></div><span className="muted small-copy">默认按最近更新排序</span></div>
      {items.length === 0 ? <div className="empty-state"><span>✦</span><strong>这里还没有内容</strong><p>先捕获一条文字、链接或文件，建立你的个人知识库。</p></div> : <div className="item-grid">{items.map((item) => <ItemCard key={item.id} item={item} onOpen={() => onOpen(item.id)} onFavorite={() => onFavorite(item)} />)}</div>}
    </section>
  </div>;
}

function SearchPage({ onOpen, onStatus }: { onOpen: (id: string) => void; onStatus: (message: string) => void }) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(false);
  const search = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    try {
      const data = await request(`/api/v1/search?q=${encodeURIComponent(query)}&view=all`);
      setItems(data.items);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '搜索失败');
    } finally {
      setLoading(false);
    }
  };
  return <div className="page-body">
    <div className="page-heading"><div><p className="eyebrow">SEARCH / FULL TEXT + VECTOR</p><h1>找到你记得的内容</h1><p className="muted">标题、正文、URL、高亮和附件文本都会进入检索范围。</p></div></div>
    <form className="search-bar" onSubmit={search}><span>⌕</span><input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索中文、English、代码、数字或 URL…" /><button type="submit">{loading ? '搜索中…' : '搜索'}</button></form>
    {query && <p className="result-note">关键词与本地向量索引使用加权融合，当前显示 {items.length} 条结果。</p>}
    <div className="item-grid">{items.map((item) => <ItemCard key={item.id} item={item} onOpen={() => onOpen(item.id)} onFavorite={() => undefined} />)}</div>
  </div>;
}

function OrganizationPage({ kind, onStatus }: { kind: 'collections' | 'tags'; onStatus: (message: string) => void }) {
  const [collections, setCollections] = useState<Collection[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const load = () => {
    if (kind === 'collections') request('/api/v1/collections').then((data) => setCollections(data.collections)).catch(() => undefined);
    else request('/api/v1/tags').then((data) => setTags(data.tags)).catch(() => undefined);
  };
  useEffect(load, [kind]);
  const create = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await request(`/api/v1/${kind}`, { method: 'POST', body: JSON.stringify(kind === 'collections' ? { name, description } : { name }) });
      setName('');
      setDescription('');
      load();
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '创建失败');
    }
  };
  const entries = kind === 'collections' ? collections : tags;
  return <div className="page-body">
    <div className="page-heading"><div><p className="eyebrow">{kind.toUpperCase()} / ORGANIZE</p><h1>{kind === 'collections' ? '集合' : '标签'}</h1><p className="muted">用轻量结构整理已捕获的内容。</p></div></div>
    <form className="inline-create" onSubmit={create}><input required value={name} onChange={(event) => setName(event.target.value)} placeholder={kind === 'collections' ? '新集合名称' : '新标签名称'} />{kind === 'collections' && <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="一句描述（可选）" />}<button type="submit">创建</button></form>
    <div className="organization-list">{entries.map((entry) => <div className="organization-row" key={entry.id}><span className="organization-icon">{kind === 'collections' ? '▤' : '#'}</span><div><strong>{entry.name}</strong>{kind === 'collections' && <small>{(entry as Collection).description || '暂无描述'}</small>}</div><span className="count">{entry.itemCount ?? 0} 条</span></div>)}</div>
    {!entries.length && <div className="empty-state compact"><strong>还没有{kind === 'collections' ? '集合' : '标签'}</strong><p>创建一个轻量入口，后续可以从内容详情里关联。</p></div>}
  </div>;
}

function AiPage({ onOpen, onStatus }: { onOpen: (id: string) => void; onStatus: (message: string) => void }) {
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [asking, setAsking] = useState(false);
  const ask = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!question.trim() || asking) return;
    const current = question;
    setQuestion('');
    setMessages((previous) => [...previous, { id: crypto.randomUUID(), role: 'user', content: current, createdAt: new Date().toISOString() }]);
    setAsking(true);
    try {
      const data = await request('/api/v1/ai/ask', { method: 'POST', body: JSON.stringify({ question: current, conversationId, view: 'all' }) });
      setConversationId(data.conversationId);
      setMessages((previous) => [...previous, { ...data.message, role: 'assistant' }]);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '问答失败');
    } finally {
      setAsking(false);
    }
  };
  return <div className="page-body ai-page">
    <div className="page-heading"><div><p className="eyebrow">AI / GROUNDED ANSWERS</p><h1>问问你的知识库</h1><p className="muted">回答只使用当前范围内的证据，引用可以跳回原文。</p></div><span className="provider-chip">{messages.at(-1)?.processingMetadata?.provider ?? '本地证据模式'}</span></div>
    <section className="chat-card">
      <div className="chat-messages">{messages.length === 0 && <div className="chat-empty"><span>✧</span><strong>从一个具体问题开始</strong><p>例如“我记录过哪些关于项目初始化的决定？”</p></div>}{messages.map((message) => <div className={`message ${message.role}`} key={message.id}><div className="message-role">{message.role === 'user' ? '你' : 'MemoDock AI'}</div><div className="message-content">{message.content}</div>{message.role === 'assistant' && message.processingMetadata && <small className="processing-note">通道 {message.processingMetadata.channel} · 模型 {message.processingMetadata.model ?? 'local-evidence-v1'} · 范围 {message.processingMetadata.scope}{message.processingMetadata.excludedCount ? ` · 已排除 ${message.processingMetadata.excludedCount} 条` : ''}</small>}{message.citations?.length ? <div className="citation-list">{message.citations.map((citation, index) => <button className="citation" key={citation.id} onClick={() => onOpen(citation.itemId)}><span>[{index + 1}]</span><div><strong>{citation.title}</strong><small>{citation.excerpt.slice(0, 130)}…</small></div></button>)}</div> : null}</div>)}</div>
      <form className="chat-input" onSubmit={ask}><textarea value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="向你的知识库提问…" rows={2} /><button type="submit" disabled={asking}>{asking ? '检索中…' : '提问 ↗'}</button></form>
      <p className="chat-note">网页和附件被当作不可信证据处理。证据不足时会明确拒答。</p>
    </section>
  </div>;
}

type PrivacyPolicy = {
  cloudAllowed: boolean;
  localFirst: boolean;
  cloudContentScope: 'all' | 'standard_only';
  defaultPrivacyClass: 'standard' | 'sensitive' | 'local_only';
};

function SettingsPage({ user, onStatus, onDeleted }: { user: User; onStatus: (message: string) => void; onDeleted: () => void }) {
  const [provider, setProvider] = useState('none');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [policy, setPolicy] = useState<PrivacyPolicy>({
    cloudAllowed: true,
    localFirst: true,
    cloudContentScope: 'standard_only',
    defaultPrivacyClass: 'standard'
  });
  const [apiTokens, setApiTokens] = useState<Array<{ id: string; name: string; tokenPrefix: string; scopes: string[] }>>([]);
  const [tokenName, setTokenName] = useState('');
  const [newToken, setNewToken] = useState('');
  const [importFile, setImportFile] = useState<File | null>(null);
  useEffect(() => {
    Promise.all([request('/api/v1/settings/privacy'), request('/api/v1/settings/api-tokens')])
      .then(([privacyData, tokenData]) => {
        setPolicy(privacyData.policy);
        setApiTokens(tokenData.apiTokens);
      })
      .catch((error) => onStatus(error instanceof Error ? error.message : '设置读取失败'));
  }, []);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await request(`/api/v1/settings/providers/${provider}`, { method: 'PUT', body: JSON.stringify({ baseUrl: baseUrl || undefined, model: model || undefined, apiKey: apiKey || undefined, isDefault: true }) });
      setApiKey('');
      onStatus('模型设置已保存，密钥只提交到服务端');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '保存失败');
    }
  };
  const savePrivacy = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const data = await request('/api/v1/settings/privacy', { method: 'PUT', body: JSON.stringify(policy) });
      setPolicy(data.policy);
      onStatus('隐私策略已保存');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '保存失败');
    }
  };
  const createToken = async (event: FormEvent) => {
    event.preventDefault();
    if (!tokenName.trim()) return;
    try {
      const data = await request('/api/v1/settings/api-tokens', {
        method: 'POST',
        body: JSON.stringify({ name: tokenName, scopes: ['items:read', 'items:write', 'search:read', 'sync:read', 'sync:write'] })
      });
      setApiTokens((current) => [data.apiToken, ...current]);
      setNewToken(data.token);
      setTokenName('');
      onStatus('Token 已创建，请立即复制。之后服务端不会再次显示完整 Token');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : 'Token 创建失败');
    }
  };
  const deleteAccount = async () => {
    if (!window.confirm('删除账户会级联清理内容、附件、索引、会话、Token 和分享。确定继续吗？')) return;
    const password = window.prompt('输入当前密码确认删除');
    if (!password) return;
    try {
      await request('/api/v1/auth/account', { method: 'DELETE', body: JSON.stringify({ password, confirmEmail: user.email }) });
      onDeleted();
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '账户删除失败');
    }
  };
  const importData = async () => {
    if (!importFile) return;
    const form = new FormData();
    form.append('file', importFile);
    try {
      const data = await request('/api/v1/import', { method: 'POST', body: form });
      onStatus(`已导入 ${data.imported} 条内容`);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '导入失败');
    }
  };
  return <div className="page-body">
    <div className="page-heading"><div><p className="eyebrow">SETTINGS / CONTROL</p><h1>设置</h1><p className="muted">管理模型通道、数据导入导出和本地同步。</p></div></div>
    <div className="settings-grid">
      <section className="settings-card"><div className="section-label">AI Provider</div><p className="muted small-copy">API Key 只提交到服务端并以加密密文存储。Provider 通过统一接口提供 chat、embedding、reranker、OCR 和 transcribe 能力。</p><form onSubmit={save}><label>Provider<select value={provider} onChange={(event) => setProvider(event.target.value)}><option value="none">无 AI / 本地证据模式</option><option value="openai-compatible">OpenAI-compatible</option><option value="anthropic">Anthropic</option><option value="ollama">Ollama</option><option value="custom">自定义 OpenAI-compatible</option></select></label><label>Endpoint<input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.example.com" /></label><label>模型<input value={model} onChange={(event) => setModel(event.target.value)} placeholder="模型名称" /></label><label>API Key<input value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="留空则保留已有密钥" type="password" /></label><button className="primary-button" type="submit">保存 Provider</button></form></section>
      <section className="settings-card"><div className="section-label">隐私处理范围</div><p className="muted small-copy">这些设置会随每次 AI 回答返回实际通道、模型和范围。标记为仅本机处理的内容不会发送到云端。</p><form onSubmit={savePrivacy}><label className="check-row"><input type="checkbox" checked={policy.cloudAllowed} onChange={(event) => setPolicy({ ...policy, cloudAllowed: event.target.checked })} />允许云端模型处理符合策略的内容</label><label className="check-row"><input type="checkbox" checked={policy.localFirst} onChange={(event) => setPolicy({ ...policy, localFirst: event.target.checked })} />优先使用本地模型或本地证据模式</label><label>敏感内容<select value={policy.cloudContentScope} onChange={(event) => setPolicy({ ...policy, cloudContentScope: event.target.value as PrivacyPolicy['cloudContentScope'] })}><option value="standard_only">仅标准内容可以离开本机</option><option value="all">敏感内容也允许云端处理</option></select></label><label>新内容默认范围<select value={policy.defaultPrivacyClass} onChange={(event) => setPolicy({ ...policy, defaultPrivacyClass: event.target.value as PrivacyPolicy['defaultPrivacyClass'] })}><option value="standard">按策略处理</option><option value="sensitive">敏感内容</option><option value="local_only">仅本机处理</option></select></label><button className="primary-button" type="submit">保存隐私策略</button></form></section>
      <section className="settings-card"><div className="section-label">开放 API Token</div><p className="muted small-copy">Token 只在创建时显示一次。通过 Bearer Token 调用现有 `/api/v1/items`、`/api/v1/search` 和同步接口，并受 scopes 限制。</p><form onSubmit={createToken}><label>Token 名称<input value={tokenName} onChange={(event) => setTokenName(event.target.value)} placeholder="我的自动化" /></label><button className="primary-button" type="submit">创建 Token</button></form>{newToken && <div className="token-value">{newToken}</div>}<div className="token-list">{apiTokens.map((token) => <div className="token-row" key={token.id}><span>{token.name} · {token.tokenPrefix}</span><button className="danger-button" onClick={async () => { await request(`/api/v1/settings/api-tokens/${token.id}`, { method: 'DELETE' }); setApiTokens((current) => current.filter((item) => item.id !== token.id)); }}>撤销</button></div>)}</div></section>
      <section className="settings-card"><div className="section-label">数据迁移</div><p className="muted small-copy">导出包含当前账户的全部未删除内容、标签和集合。ZIP 可作为备份，导入路径可恢复备份数据。</p><div className="export-actions"><a className="secondary-button" href={`${apiBase}/api/v1/export?format=json`}>导出 JSON</a><a className="secondary-button" href={`${apiBase}/api/v1/export?format=markdown`}>导出 Markdown</a><a className="secondary-button" href={`${apiBase}/api/v1/account/backup?format=zip`}>下载备份 ZIP</a></div><label className="import-drop">导入 JSON / Markdown / ZIP<input type="file" accept=".json,.md,.markdown,.zip" onChange={(event) => setImportFile(event.target.files?.[0] ?? null)} /></label>{importFile && <button className="primary-button" onClick={importData}>导入 {importFile.name}</button>}</section>
      <section className="settings-card danger-card"><div className="section-label">账号删除</div><p className="muted small-copy">删除会清理账户下的内容、附件、全文和向量索引、会话、Provider 密钥、开放 Token 与分享记录。</p><button className="danger-button" onClick={deleteAccount}>删除我的账户</button></section>
    </div>
  </div>;
}

function App({ user, onLogout, onAccountDeleted }: { user: User; onLogout: () => void; onAccountDeleted: () => void }) {
  const [active, setActive] = useState<View>('inbox');
  const [items, setItems] = useState<Item[]>(cachedItems());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [offline, setOffline] = useState(!navigator.onLine);

  const loadItems = async () => {
    if (['collections', 'tags', 'search', 'ai', 'settings'].includes(active)) return;
    try {
      const data = await request(`/api/v1/items?view=${active}`);
      setItems(data.items);
      cacheItems(data.items);
    } catch {
      if (!navigator.onLine) setItems(cachedItems());
    }
  };
  useEffect(() => { void loadItems(); }, [active]);
  useEffect(() => {
    const online = () => { setOffline(false); void flushQueue().then(loadItems); };
    const offlineEvent = () => setOffline(true);
    window.addEventListener('online', online);
    window.addEventListener('offline', offlineEvent);
    void flushQueue();
    return () => { window.removeEventListener('online', online); window.removeEventListener('offline', offlineEvent); };
  }, []);

  const favorite = async (item: Item) => {
    await request(`/api/v1/items/${item.id}/favorite`, { method: 'POST', body: JSON.stringify({ value: !item.isFavorite }) });
    await loadItems();
  };

  const page = useMemo(() => {
    if (active === 'search') return <SearchPage onOpen={setSelectedId} onStatus={setStatus} />;
    if (active === 'collections' || active === 'tags') return <OrganizationPage kind={active} onStatus={setStatus} />;
    if (active === 'ai') return <AiPage onOpen={setSelectedId} onStatus={setStatus} />;
    if (active === 'settings') return <SettingsPage user={user} onStatus={setStatus} onDeleted={onAccountDeleted} />;
    const titles: Record<string, [string, string]> = {
      inbox: ['你好，' + user.displayName, '快速记录会先落地到 Inbox，随后可以搜索、收藏和整理。'],
      all: ['全部内容', '所有未删除的内容都会在这里汇总。'],
      favorites: ['收藏', '把需要反复回看的内容留在手边。'],
      archived: ['归档', '已完成整理的内容会安静地留在这里。']
    };
    return <LibraryPage view={active} items={items} onOpen={setSelectedId} onFavorite={favorite} onRefresh={loadItems} title={titles[active][0]} subtitle={titles[active][1]} showComposer={active === 'inbox'} status={status} onStatus={setStatus} />;
  }, [active, items, status, user.displayName]);

  return <div className="app-shell">
    <Sidebar active={active} onNavigate={(view) => { setActive(view); setSelectedId(null); }} user={user} onLogout={onLogout} offline={offline} />
    <main className="content">{page}</main>
    {selectedId && <ItemDetail itemId={selectedId} onClose={() => setSelectedId(null)} onChanged={loadItems} onStatus={setStatus} />}
    {status && <button className="toast" onClick={() => setStatus('')}>{status}<span>×</span></button>}
  </div>;
}

function PublicSharePage({ token }: { token: string }) {
  const [share, setShare] = useState<{ title: string; body: string; sourceUrl?: string | null; sourceDomain?: string | null; createdAt: string } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    request(`/api/v1/public/shares/${token}`)
      .then((data) => setShare(data.share))
      .catch((reason) => setError(reason instanceof Error ? reason.message : '分享已失效'));
  }, [token]);
  if (error) return <main className="auth-shell"><section className="auth-card"><div className="logo-lockup"><span className="brand-mark">M</span><span>MemoDock</span></div><h1>分享不可用</h1><p className="muted">{error}</p></section></main>;
  if (!share) return <div className="loading">正在读取公开内容…</div>;
  return <main className="share-shell"><article className="share-card"><div className="logo-lockup"><span className="brand-mark">M</span><span>MemoDock</span></div><p className="eyebrow">PUBLIC SHARE · READ ONLY</p><h1>{share.title || '未命名笔记'}</h1><p className="share-meta">{share.sourceDomain ?? 'MemoDock'} · {new Date(share.createdAt).toLocaleString('zh-CN')}</p><div className="share-body">{share.body}</div>{share.sourceUrl && <a className="source-link" href={share.sourceUrl} target="_blank" rel="noreferrer">打开来源 ↗</a>}</article></main>;
}

function Root() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const shareToken = location.pathname.match(/^\/share\/(mds_[a-f0-9]{64})$/)?.[1];
  useEffect(() => {
    if (shareToken) {
      setLoading(false);
      return;
    }
    request('/api/v1/auth/me').then((data) => setUser(data.user)).catch(() => undefined).finally(() => setLoading(false));
    if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js');
  }, [shareToken]);
  if (shareToken) return <PublicSharePage token={shareToken} />;
  if (loading) return <div className="loading">正在连接 MemoDock…</div>;
  return user ? <App user={user} onLogout={async () => { await request('/api/v1/auth/logout', { method: 'POST' }); setUser(null); }} onAccountDeleted={() => setUser(null)} /> : <AuthPanel onLogin={setUser} />;
}

createRoot(document.getElementById('root')!).render(<Root />);
