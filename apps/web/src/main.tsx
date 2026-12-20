import { FormEvent, KeyboardEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ReaderPage, ReaderTools, SiteTemplatesPage, VoiceCapture } from './features.js';
import { createClientId } from './client-id.js';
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
  aiSummary?: string | null;
  topics?: string[];
  sourceTitle?: string | null;
  sourceAuthor?: string | null;
  sourceSnapshotVersion?: number;
  readerStatus?: 'unread' | 'reading' | 'read' | 'snoozed';
  readProgress?: number;
  readerSettings?: { fontSize?: number; dark?: boolean; lineHeight?: number };
  linkStatus?: string;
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
type ItemDetails = {
  item: Item;
  revisions: Revision[];
  attachments: Array<{ id: string; fileName: string; contentType: string; byteSize: number }>;
  highlights: Array<{ id: string; quote: string; locator?: Record<string, unknown> }>;
  actionItems?: Array<{ id: string; text: string; status: string }>;
  entities?: Array<{ id: string; name: string; entityType: string }>;
};
type RelatedGroup = { id: string; title: string; body: string; type: string; sourceUrl?: string | null; relationType?: string; score?: number };
type OrganizationSuggestion = {
  id: string;
  baseRevision: number;
  modelVersion: string;
  status: string;
  payload: {
    summary?: string;
    tags?: string[];
    topics?: string[];
    entities?: Array<{ name: string; entityType?: string }>;
    actionItems?: string[];
  };
};
type SmartView = { id: string; name: string; description: string; query: Record<string, string>; itemCount?: number };
type View = 'inbox' | 'all' | 'favorites' | 'archived' | 'reader' | 'collections' | 'tags' | 'smartViews' | 'discover' | 'review' | 'evaluations' | 'templates' | 'search' | 'ai' | 'settings';

const apiBase = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000';
const queueKey = 'memodock-offline-queue';
const recentKey = 'memodock-recent-cache';
let csrfToken = '';

async function request(path: string, options: RequestInit = {}) {
  const isForm = options.body instanceof FormData;
  const headers = new Headers(options.headers);
  if (!isForm && !headers.has('content-type')) headers.set('content-type', 'application/json');
  if (options.method && !['GET', 'HEAD', 'OPTIONS'].includes(options.method.toUpperCase()) && csrfToken) {
    headers.set('x-csrf-token', csrfToken);
  }
  const response = await fetch(`${apiBase}${path}`, { ...options, credentials: 'include', headers });
  const data = response.status === 204 ? null : await response.json();
  if (data?.csrfToken) csrfToken = data.csrfToken;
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
  queue.push({ clientEventId: createClientId(), entityType: 'item', operation: 'create', payload });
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

type IconName = 'inbox' | 'library' | 'star' | 'archive' | 'reader' | 'collection' | 'tag' | 'spark' | 'discover' | 'review' | 'search' | 'ai' | 'settings' | 'plus' | 'arrow-up' | 'close' | 'menu' | 'check' | 'chevron';

const iconPaths: Record<IconName, ReactNode> = {
  inbox: <><path d="M4 5.5h16v13H4z" /><path d="m4 14 3.2-3.4h9.6L20 14" /><path d="M9 15.5h6" /></>,
  library: <><path d="M5 4.5h14v15H5z" /><path d="M8 8h8M8 11.5h8M8 15h5" /></>,
  star: <path d="m12 3 2.75 5.58 6.16.9-4.46 4.35 1.05 6.14L12 17.07 6.5 19.97l1.05-6.14L3.1 9.48l6.16-.9z" />,
  archive: <><path d="M4 7h16v13H4z" /><path d="M3 4h18v3H3zM9 11h6" /></>,
  reader: <><path d="M4 5.5c2.5-1 5-.6 8 1.2v12c-3-1.8-5.5-2.2-8-1.2z" /><path d="M20 5.5c-2.5-1-5-.6-8 1.2v12c3-1.8 5.5-2.2 8-1.2z" /></>,
  collection: <><path d="M4 7.5h16v12H4z" /><path d="M7 4.5h10l2 3H5z" /></>,
  tag: <path d="m4 5.5 7.7-.2L20 13.6 13.6 20 5.3 11.7zM8 8.2h.01" />,
  spark: <path d="m12 3 1.35 5.65L19 10l-5.65 1.35L12 17l-1.35-5.65L5 10l5.65-1.35zM19 16l.55 2.45L22 19l-2.45.55L19 22l-.55-2.45L16 19l2.45-.55z" />,
  discover: <><circle cx="12" cy="12" r="8.5" /><path d="m15.8 8.2-2.1 5.5-5.5 2.1 2.1-5.5z" /></>,
  review: <><path d="M5 7.5h14M5 12h14M5 16.5h9" /><path d="M3.5 7.5h.01M3.5 12h.01M3.5 16.5h.01" /></>,
  search: <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 4.5 4.5" /></>,
  ai: <><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8" /><circle cx="12" cy="12" r="3.7" /></>,
  settings: <><circle cx="12" cy="12" r="3.2" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-1.9 1.9-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1.03 1.56V20h-2.7v-.08a1.7 1.7 0 0 0-1.03-1.56 1.7 1.7 0 0 0-1.88.34l-.06.06-1.9-1.9.06-.06A1.7 1.7 0 0 0 7.8 15a1.7 1.7 0 0 0-1.56-1.03H6v-2.7h.24A1.7 1.7 0 0 0 7.8 10a1.7 1.7 0 0 0-.34-1.88L7.4 8.06l1.9-1.9.06.06a1.7 1.7 0 0 0 1.88.34 1.7 1.7 0 0 0 1.03-1.56V5h2.7v.08A1.7 1.7 0 0 0 16 6.56a1.7 1.7 0 0 0 1.88-.34l.06-.06 1.9 1.9-.06.06A1.7 1.7 0 0 0 19.4 10a1.7 1.7 0 0 0 1.56 1.03H21v2.7h-.08A1.7 1.7 0 0 0 19.4 15z" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  'arrow-up': <><path d="M12 19V5M6.5 10.5 12 5l5.5 5.5" /></>,
  close: <><path d="m6 6 12 12M18 6 6 18" /></>,
  menu: <><path d="M4 7h16M4 12h16M4 17h16" /></>,
  check: <path d="m5 12 4.2 4.2L19 6.5" />,
  chevron: <path d="m7 10 5 5 5-5" />
};

function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{iconPaths[name]}</svg>;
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
  const primary: Array<[View, string, IconName]> = [
    ['inbox', 'Inbox', 'inbox'],
    ['all', '全部内容', 'library'],
    ['favorites', '收藏', 'star'],
    ['archived', '归档', 'archive']
  ];
  const workspace: Array<[View, string, IconName]> = [
    ['reader', '阅读队列', 'reader'],
    ['collections', '集合', 'collection'],
    ['tags', '标签', 'tag']
  ];
  const tools: Array<[View, string, IconName]> = [
    ['smartViews', '智能视图', 'spark'],
    ['discover', '知识发现', 'discover'],
    ['review', '复习队列', 'review'],
    ['evaluations', 'AI 评测', 'ai']
  ];
  const secondary: Array<[View, string, IconName]> = [
    ['search', '全局搜索', 'search'],
    ['ai', 'AI 问答', 'ai'],
    ['templates', '站点模板', 'collection'],
    ['settings', '设置', 'settings']
  ];
  const renderNavItem = ([view, label, icon]: [View, string, IconName]) => (
    <button key={view} className={active === view ? 'nav-item active' : 'nav-item'} onClick={() => onNavigate(view)} aria-current={active === view ? 'page' : undefined}>
      <span className="nav-icon"><Icon name={icon} size={17} /></span>
      <span className="nav-label">{label}</span>
    </button>
  );
  return <aside className="sidebar">
    <div className="brand"><span className="brand-mark"><span>M</span></span><span>MemoDock</span><span className="brand-subtitle">个人知识库</span></div>
    <p className="sidebar-label">知识库</p>
    <nav aria-label="知识库">{primary.map(renderNavItem)}</nav>
    <p className="sidebar-label">整理</p>
    <nav aria-label="整理">{workspace.map(renderNavItem)}</nav>
    <p className="sidebar-label">工作台</p>
    <nav aria-label="工作台">{tools.map(renderNavItem)}</nav>
    <div className="sidebar-spacer" />
    <nav className="sidebar-secondary" aria-label="辅助功能">{secondary.map(renderNavItem)}</nav>
    <div className="sidebar-footer">
      <SyncPill offline={offline} />
      <div className="account-row"><div className="avatar small">{user.displayName.slice(0, 1).toUpperCase()}</div><div><strong>{user.displayName}</strong><small>{user.email}</small></div></div>
      <button className="link-button sidebar-logout" onClick={onLogout}>退出登录</button>
    </div>
  </aside>;
}

function WorkspaceHeader({ active, onNavigate, offline }: { active: View; onNavigate: (view: View) => void; offline: boolean }) {
  const [query, setQuery] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!query.trim()) {
      onNavigate('search');
      return;
    }
    onNavigate('search');
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('memodock:search', { detail: query.trim() })), 0);
  };
  return <header className="workspace-header">
    <form className="global-search" onSubmit={submit}>
      <Icon name="search" size={17} />
      <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索笔记、集合、标签或来源…" aria-label="全局搜索" />
      <kbd>⌘ K</kbd>
    </form>
    <div className="header-actions">
      <span className={`header-sync ${offline ? 'offline' : ''}`}><span className="status-dot" />{offline ? '离线' : '已同步'}</span>
      <button className={active === 'ai' ? 'header-icon active' : 'header-icon'} onClick={() => onNavigate('ai')} aria-label="打开 AI 问答"><Icon name="ai" size={18} /></button>
      <button className="header-avatar" onClick={() => onNavigate('settings')} aria-label="打开设置">M</button>
    </div>
  </header>;
}

function MobileNav({ active, onNavigate }: { active: View; onNavigate: (view: View) => void }) {
  const items: Array<[View, string, IconName]> = [['inbox', 'Inbox', 'inbox'], ['search', '搜索', 'search'], ['ai', 'AI 问答', 'ai'], ['settings', '设置', 'settings']];
  return <nav className="mobile-nav" aria-label="移动端导航">{items.map(([view, label, icon]) => <button key={view} className={active === view ? 'mobile-nav-item active' : 'mobile-nav-item'} onClick={() => onNavigate(view)} aria-current={active === view ? 'page' : undefined}><Icon name={icon} size={18} /><span>{label}</span></button>)}</nav>;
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
  const [saveState, setSaveState] = useState<'idle' | 'saved' | 'queued' | 'error'>('idle');
  const bodyInputRef = useRef<HTMLTextAreaElement>(null);

  const handleBodyKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!body.trim() && !file) {
      setSaveState('error');
      onStatus('写点内容或选择附件后再保存');
      return;
    }
    const payload = { title, body, type: file ? (file.type.startsWith('image/') ? 'image' : 'file') : type, contentFormat: format, privacyClass, ...(sourceUrl ? { sourceUrl } : {}) };
    setSaving(true);
    setSaveState('idle');
    onStatus('正在保存…');
    try {
      const data = await request('/api/v1/items', {
        method: 'POST',
        headers: { 'Idempotency-Key': createClientId() },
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
      setSaveState('saved');
      onStatus('已保存到 Inbox');
      onSaved();
      window.requestAnimationFrame(() => bodyInputRef.current?.focus());
    } catch (error) {
      if (!navigator.onLine && !file) {
        queueCapture(payload);
        setTitle('');
        setBody('');
        setSourceUrl('');
        setSaveState('queued');
        onStatus('已进入离线队列，恢复网络后自动上传');
        onSaved();
        window.requestAnimationFrame(() => bodyInputRef.current?.focus());
      } else {
        setSaveState('error');
        onStatus(error instanceof Error ? error.message : '保存失败');
      }
    } finally {
      setSaving(false);
    }
  };

  return <section className={saving ? 'capture-card is-saving' : 'capture-card'} aria-busy={saving}>
    <div className="capture-heading"><div><p className="eyebrow">QUICK CAPTURE</p><h2>现在在想什么？</h2></div><span className="capture-hint">⌘ / Ctrl + Enter 保存</span></div>
    <form onSubmit={save}>
      <input className="title-input" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="标题（可选）" />
      <textarea ref={bodyInputRef} value={body} onChange={(event) => { setBody(event.target.value); if (saveState !== 'idle') setSaveState('idle'); }} onKeyDown={handleBodyKeyDown} placeholder="写下一段想法、Markdown、代码、链接或稍后整理的素材…" aria-label="记录正文" />
      <div className="composer-tools">
        <select value={type} onChange={(event) => setType(event.target.value as Item['type'])}><option value="note">文字笔记</option><option value="link">链接</option><option value="clip">剪藏</option></select>
        <select value={format} onChange={(event) => setFormat(event.target.value)}><option value="plain">纯文本</option><option value="markdown">Markdown</option><option value="code">代码</option></select>
        <select value={privacyClass} onChange={(event) => setPrivacyClass(event.target.value as Item['privacyClass'])}><option value="standard">可按策略处理</option><option value="sensitive">敏感内容</option><option value="local_only">仅本机处理</option></select>
        <input value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} placeholder="来源 URL（可选）" type="url" />
        <label className="file-button">附件<input type="file" onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></label>
      </div>
      <VoiceCapture request={request} onSaved={onSaved} onStatus={onStatus} />
      {file && <div className="file-chip">{file.name}<button type="button" onClick={() => setFile(null)}>×</button></div>}
      <div className="capture-actions"><span>原始内容会先落地，索引状态随后更新</span><button type="submit" disabled={saving}>{saving ? '保存中…' : '保存笔记 ↗'}</button></div>
      <p className={`capture-feedback ${saveState}`} role="status" aria-live="polite">
        {saving ? '正在保存，完成后会出现在下方内容列表。' : saveState === 'saved' ? '已保存。可以继续记录下一条。' : saveState === 'queued' ? '已放入离线队列，恢复网络后会自动上传。' : saveState === 'error' ? '没有保存成功，请检查内容后重试。' : ''}
      </p>
    </form>
  </section>;
}

function ItemCard({ item, onOpen, onFavorite }: { item: Item; onOpen: (trigger: HTMLElement) => void; onFavorite: () => void }) {
  const typeLabel = item.type === 'link' ? '链接' : item.type === 'clip' ? '剪藏' : item.type === 'image' ? '图片' : item.type === 'file' ? '文件' : '笔记';
  const openWithKeyboard = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen(event.currentTarget);
    }
  };
  return <article className="item-card" onClick={(event) => onOpen(event.currentTarget)} onKeyDown={openWithKeyboard} role="button" tabIndex={0} aria-label={`打开${item.title || '未命名笔记'}`}>
    <div className="item-card-top"><span className="item-type">{item.type === 'link' ? '↗' : item.type === 'clip' ? '▣' : item.type === 'image' ? '▧' : item.type === 'file' ? '□' : '✦'}</span><span className="item-meta">{typeLabel} · {new Date(item.updatedAt).toLocaleDateString('zh-CN')}</span><button className={`icon-button ${item.isFavorite ? 'selected' : ''}`} onClick={(event) => { event.stopPropagation(); onFavorite(); }} aria-label={item.isFavorite ? '取消收藏' : '收藏'} aria-pressed={item.isFavorite}>♥</button></div>
    <h3>{item.title || '未命名笔记'}</h3>
    <p className="item-snippet">{item.snippet || item.body || '没有正文'}</p>
    <div className="item-card-bottom">
      <div className="tag-row">{(item.tags ?? []).slice(0, 3).map((tag) => <span className="tag" key={tag.id}>#{tag.name}</span>)}{item.sourceDomain && <span className="tag source-tag">{item.sourceDomain}</span>}</div>
      <span className={`index-state ${item.indexStatus === 'failed' ? 'failed' : ''}`} title={item.indexStatus === 'failed' ? item.indexError ?? '索引失败' : undefined}>{item.indexStatus === 'indexed' ? '已索引' : item.indexStatus === 'failed' ? '索引失败' : '索引中'}</span>
    </div>
  </article>;
}

function ItemDetail({ itemId, onClose, onOpen, onChanged, onStatus }: { itemId: string; onClose: () => void; onOpen: (id: string) => void; onChanged: () => void; onStatus: (message: string) => void }) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const loadControllerRef = useRef<AbortController | null>(null);
  const itemIdRef = useRef(itemId);
  const itemVersionRef = useRef(0);
  const previousItemIdRef = useRef(itemId);
  if (previousItemIdRef.current !== itemId) {
    previousItemIdRef.current = itemId;
    itemVersionRef.current += 1;
  }
  itemIdRef.current = itemId;
  const [details, setDetails] = useState<ItemDetails | null>(null);
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [allCollections, setAllCollections] = useState<Collection[]>([]);
  const [related, setRelated] = useState<{ similar: RelatedGroup[]; related: RelatedGroup[]; duplicates: RelatedGroup[]; backlinks: RelatedGroup[]; outgoing: RelatedGroup[] }>({ similar: [], related: [], duplicates: [], backlinks: [], outgoing: [] });
  const [suggestions, setSuggestions] = useState<OrganizationSuggestion[]>([]);
  const [showRelated, setShowRelated] = useState(true);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [selectedCollections, setSelectedCollections] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [format, setFormat] = useState('plain');
  const [privacyClass, setPrivacyClass] = useState<Item['privacyClass']>('standard');
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [loadingDetails, setLoadingDetails] = useState(true);
  const loadDetails = async () => {
    const version = itemVersionRef.current;
    const targetItemId = itemId;
    if (itemIdRef.current !== targetItemId) return false;
    const controller = new AbortController();
    loadControllerRef.current?.abort();
    loadControllerRef.current = controller;
    setDetails(null);
    setLoadingDetails(true);
    try {
      const [data, tagData, collectionData, relatedData, suggestionData] = await Promise.all([
        request(`/api/v1/items/${targetItemId}`, { signal: controller.signal }),
        request('/api/v1/tags', { signal: controller.signal }),
        request('/api/v1/collections', { signal: controller.signal }),
        request(`/api/v1/items/${targetItemId}/related`, { signal: controller.signal }),
        request(`/api/v1/items/${targetItemId}/organization-suggestions`, { signal: controller.signal })
      ]);
      if (controller.signal.aborted || version !== itemVersionRef.current || itemIdRef.current !== targetItemId || data.item.id !== targetItemId) return false;
      setDetails(data);
      setAllTags(tagData.tags);
      setAllCollections(collectionData.collections);
      setRelated(relatedData);
      setSuggestions(suggestionData.suggestions);
      setSelectedTags((data.item.tags ?? []).map((tag: Tag) => tag.id));
      setSelectedCollections((data.item.collections ?? []).map((collection: Collection) => collection.id));
      setTitle(data.item.title);
      setBody(data.item.body);
      setFormat(data.item.contentFormat ?? 'plain');
      setPrivacyClass(data.item.privacyClass ?? 'standard');
      return true;
    } catch (error) {
      if (controller.signal.aborted || version !== itemVersionRef.current || itemIdRef.current !== targetItemId) return false;
      onStatus(error instanceof Error ? error.message : '读取失败');
      return false;
    } finally {
      if (!controller.signal.aborted && version === itemVersionRef.current && itemIdRef.current === targetItemId) {
        setLoadingDetails(false);
      }
    }
  };
  useEffect(() => {
    setEditing(false);
    setSaving(false);
    void loadDetails();
    return () => loadControllerRef.current?.abort();
  }, [itemId]);
  useEffect(() => {
    const handleDialogKeyDown = (event: globalThis.KeyboardEvent) => {
      const panel = panelRef.current;
      if (!panel) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter((element) => element.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!panel.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleDialogKeyDown);
    return () => document.removeEventListener('keydown', handleDialogKeyDown);
  }, [onClose]);
  useEffect(() => {
    closeButtonRef.current?.focus();
  }, [itemId]);
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);
  const detailTitleId = `detail-title-${itemId}`;
  const detailsForItem = details?.item.id === itemId ? details : null;
  if (!detailsForItem) return <div className="detail-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <aside ref={panelRef} className="detail-panel" role="dialog" tabIndex={-1} aria-modal="true" aria-labelledby={detailTitleId} aria-busy={loadingDetails}>
      <div className="detail-header"><div><span className="eyebrow">CONTENT DETAIL</span><h2 id={detailTitleId}>正在打开内容…</h2></div><button ref={closeButtonRef} className="close-button" onClick={onClose} aria-label="关闭内容详情" title="关闭"><Icon name="close" size={21} /></button></div>
      <div className="loading-inline">正在读取内容…</div>
    </aside>
  </div>;
  const item = detailsForItem.item;
  const save = async () => {
    const version = itemVersionRef.current;
    const targetItemId = itemId;
    setSaving(true);
    try {
      await request(`/api/v1/items/${targetItemId}`, { method: 'PATCH', body: JSON.stringify({ title, body, contentFormat: format, privacyClass }) });
      await request(`/api/v1/items/${targetItemId}/tags`, { method: 'PUT', body: JSON.stringify({ tagIds: selectedTags }) });
      await request(`/api/v1/items/${targetItemId}/collections`, { method: 'PUT', body: JSON.stringify({ collectionIds: selectedCollections }) });
      if (version !== itemVersionRef.current || itemIdRef.current !== targetItemId) return;
      onStatus('已保存新版本');
      if (!await loadDetails()) return;
      if (version !== itemVersionRef.current || itemIdRef.current !== targetItemId) return;
      onChanged();
      setEditing(false);
    } catch (error) {
      if (version !== itemVersionRef.current || itemIdRef.current !== targetItemId) return;
      onStatus(error instanceof Error ? error.message : '保存失败');
    } finally {
      if (version === itemVersionRef.current && itemIdRef.current === targetItemId) setSaving(false);
    }
  };
  const cancelEditing = () => {
    setTitle(item.title);
    setBody(item.body);
    setFormat(item.contentFormat ?? 'plain');
    setPrivacyClass(item.privacyClass ?? 'standard');
    setSelectedTags((item.tags ?? []).map((tag) => tag.id));
    setSelectedCollections((item.collections ?? []).map((collection) => collection.id));
    setEditing(false);
  };
  const remove = async () => {
    if (!window.confirm('删除后内容不会再出现在搜索和 AI 引用中，确定删除吗？')) return;
    await request(`/api/v1/items/${itemId}`, { method: 'DELETE' });
    onStatus('内容已删除');
    onChanged();
    onClose();
  };
  const previewOrganization = async () => {
    try {
      await request('/api/v1/ai/organize/preview', { method: 'POST', body: JSON.stringify({ itemId }) });
      await loadDetails();
      onStatus('已生成整理建议，请确认后写入');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '生成建议失败');
    }
  };
  const commitOrganization = async (suggestion: OrganizationSuggestion) => {
    try {
      await request('/api/v1/ai/organize/commit', {
        method: 'POST',
        body: JSON.stringify({ suggestionId: suggestion.id, fields: ['summary', 'tags', 'topics', 'entities', 'actionItems'] })
      });
      await loadDetails();
      onChanged();
      onStatus('已确认 AI 整理建议');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '确认建议失败');
    }
  };
  const rejectOrganization = async (suggestion: OrganizationSuggestion) => {
    try {
      await request('/api/v1/ai/organize/reject', { method: 'POST', body: JSON.stringify({ suggestionId: suggestion.id }) });
      await loadDetails();
      onStatus('已拒绝整理建议');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '拒绝建议失败');
    }
  };
  const revertOrganization = async (suggestion: OrganizationSuggestion) => {
    try {
      await request('/api/v1/ai/organize/revert', { method: 'POST', body: JSON.stringify({ suggestionId: suggestion.id }) });
      await loadDetails();
      onChanged();
      onStatus('已撤销这次整理写入');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '撤销失败');
    }
  };
  const relatedGroups: Array<[string, RelatedGroup[]]> = [
    ['相似内容', related.similar],
    ['可能相关', related.related],
    ['重复内容', related.duplicates],
    ['反向链接', related.backlinks]
  ];
  return <div className="detail-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <aside ref={panelRef} className="detail-panel" role="dialog" tabIndex={-1} aria-modal="true" aria-labelledby={detailTitleId} aria-busy={loadingDetails}>
    <div className="detail-header"><div><span className="eyebrow">CONTENT DETAIL</span><h2 id={detailTitleId}>{editing ? title || '未命名笔记' : item.title || '未命名笔记'}</h2></div><button ref={closeButtonRef} className="close-button" onClick={onClose} aria-label="关闭内容详情" title="关闭"><Icon name="close" size={21} /></button></div>
    <div className="detail-actions"><button className="primary-button" onClick={() => setEditing(true)} disabled={editing}>编辑</button><button className="secondary-button" onClick={() => request(`/api/v1/items/${itemId}/favorite`, { method: 'POST', body: JSON.stringify({ value: !item.isFavorite }) }).then(onChanged)}>{item.isFavorite ? '已收藏' : '收藏'}</button><button className="secondary-button" onClick={() => request(`/api/v1/items/${itemId}/archive`, { method: 'POST', body: JSON.stringify({ archived: item.status !== 'archived' }) }).then(onChanged)}>{item.status === 'archived' ? '移出归档' : '归档'}</button><button className="danger-button" onClick={remove}>删除</button></div>
    {editing ? <>
      <div className="detail-editing-note">编辑模式</div>
      <label>标题<input value={title} onChange={(event) => setTitle(event.target.value)} /></label>
      <label>格式<select value={format} onChange={(event) => setFormat(event.target.value)}><option value="plain">纯文本</option><option value="markdown">Markdown</option><option value="code">代码</option></select></label>
      <label>处理范围<select value={privacyClass} onChange={(event) => setPrivacyClass(event.target.value as Item['privacyClass'])}><option value="standard">可按策略处理</option><option value="sensitive">敏感内容</option><option value="local_only">仅本机处理</option></select></label>
      <label>正文<textarea className="detail-editor" value={body} onChange={(event) => setBody(event.target.value)} /></label>
      <div className="detail-organizers">
        <div><div className="section-label">标签</div><div className="check-list">{allTags.length ? allTags.map((tag) => <label className="check-row" key={tag.id}><input type="checkbox" checked={selectedTags.includes(tag.id)} onChange={(event) => setSelectedTags((current) => event.target.checked ? [...current, tag.id] : current.filter((id) => id !== tag.id))} />#{tag.name}</label>) : <small className="muted">先在标签页面创建标签</small>}</div></div>
        <div><div className="section-label">集合</div><div className="check-list">{allCollections.length ? allCollections.map((collection) => <label className="check-row" key={collection.id}><input type="checkbox" checked={selectedCollections.includes(collection.id)} onChange={(event) => setSelectedCollections((current) => event.target.checked ? [...current, collection.id] : current.filter((id) => id !== collection.id))} />{collection.name}</label>) : <small className="muted">先在集合页面创建集合</small>}</div></div>
      </div>
      <div className="detail-edit-actions"><button className="primary-button wide" disabled={saving} onClick={save}>{saving ? '保存中…' : '保存新版本'}</button><button className="secondary-button wide" disabled={saving} onClick={cancelEditing}>取消编辑</button></div>
    </> : <section className="detail-readonly" aria-label="只读内容">
      <div className="detail-readonly-meta"><span>{format === 'markdown' ? 'Markdown' : format === 'code' ? '代码' : '纯文本'}</span><span>{privacyClass === 'local_only' ? '仅本机处理' : privacyClass === 'sensitive' ? '敏感内容' : '可按策略处理'}</span></div>
      <article className="detail-content">{item.body || '这条笔记还没有正文。点击“编辑”添加内容。'}</article>
    </section>}
    {item.sourceUrl && <a className="source-link" href={item.sourceUrl} target="_blank" rel="noreferrer">打开来源 ↗</a>}
    <ReaderTools item={item} highlights={detailsForItem.highlights} request={request} onStatus={onStatus} />
    <section className="history-section organization-suggestion-section">
      <div className="section-heading compact-heading"><div><div className="section-label">AI 整理</div><small className="muted">摘要、标签、主题、实体和行动项都需要确认后才会写入。</small></div><button className="secondary-button" onClick={previewOrganization}>生成建议</button></div>
      {suggestions.slice(0, 3).map((suggestion) => <div className="suggestion-card" key={suggestion.id}>
        <div className="suggestion-card-header"><span className={`suggestion-status ${suggestion.status}`}>{suggestion.status === 'pending' ? '待确认' : suggestion.status === 'accepted' ? '已写入' : suggestion.status === 'rejected' ? '已拒绝' : '已撤销'}</span><small>模型 {suggestion.modelVersion}</small></div>
        <p>{suggestion.payload.summary || '没有摘要建议'}</p>
        <div className="tag-row">{(suggestion.payload.tags ?? []).map((tag) => <span className="tag" key={tag}>#{tag}</span>)}</div>
        {suggestion.status === 'pending' && <div className="suggestion-actions"><button className="primary-button" onClick={() => commitOrganization(suggestion)}>确认写入</button><button className="secondary-button" onClick={() => rejectOrganization(suggestion)}>拒绝</button></div>}
        {suggestion.status === 'accepted' && <button className="link-button" onClick={() => revertOrganization(suggestion)}>撤销这次写入</button>}
      </div>)}
      {suggestions.length === 0 && <p className="muted small-copy">还没有建议，点击“生成建议”开始。</p>}
    </section>
    {item.aiSummary && <section className="history-section"><div className="section-label">已确认摘要</div><p className="detail-summary">{item.aiSummary}</p></section>}
    {detailsForItem.entities?.length ? <section className="history-section"><div className="section-label">实体页</div><div className="tag-row">{detailsForItem.entities.map((entity) => <span className="tag entity-tag" key={entity.id}>{entity.name}</span>)}</div></section> : null}
    {detailsForItem.actionItems?.length ? <section className="history-section"><div className="section-label">行动项</div><div className="action-list">{detailsForItem.actionItems.map((action) => <div className="action-row" key={action.id}><span className={action.status === 'done' ? 'action-done' : ''}>{action.text}</span><small>{action.status}</small></div>)}</div></section> : null}
    <section className="history-section">
      <div className="section-heading compact-heading"><div className="section-label">相关内容</div><button className="link-button" onClick={() => setShowRelated((value) => !value)}>{showRelated ? '关闭侧栏' : '展开'}</button></div>
      {showRelated && relatedGroups.map(([label, entries]) => entries.length ? <div className="related-group" key={label}><div className="section-label">{label}</div>{entries.map((entry) => <button className="related-row" key={`${label}-${entry.id}`} onClick={() => onOpen(entry.id)}><span>{entry.title || '未命名笔记'}</span><small>{entry.sourceUrl || entry.relationType || '回到原文'}</small></button>)}</div> : null)}
      {showRelated && !relatedGroups.some(([, entries]) => entries.length) && <p className="muted small-copy">暂时没有可展示的相关内容。</p>}
    </section>
    <section className="history-section"><div className="section-label">版本历史 · {detailsForItem.revisions.length}</div>{detailsForItem.revisions.slice(0, 8).map((revision) => <div className="revision-row" key={revision.id}><span>v{revision.revisionNumber}</span><span>{new Date(revision.createdAt).toLocaleString('zh-CN')}</span><button className="link-button" onClick={() => { setTitle(revision.title); setBody(revision.body); setEditing(true); }}>恢复到草稿</button></div>)}</section>
    {detailsForItem.attachments.length > 0 && <section className="history-section"><div className="section-label">附件</div>{detailsForItem.attachments.map((attachment) => <a className="attachment-row" key={attachment.id} href={`${apiBase}/api/v1/attachments/${attachment.id}/download`} target="_blank" rel="noreferrer">{attachment.fileName}<span>{Math.round(attachment.byteSize / 1024)} KB</span></a>)}</section>}
    </aside>
  </div>;
}

function LibraryPage({ view, items, onOpen, onFavorite, onRefresh, title, subtitle, showComposer, status, onStatus, loading = false }: {
  view: View;
  items: Item[];
  onOpen: (id: string, trigger?: HTMLElement) => void;
  onFavorite: (item: Item) => void;
  onRefresh: () => void;
  title: string;
  subtitle: string;
  showComposer: boolean;
  status: string;
  onStatus: (message: string) => void;
  loading?: boolean;
}) {
  return <div className="page-body">
    <div className="page-heading"><div><p className="eyebrow">{view.toUpperCase()} / MEMODOCK</p><h1>{title}</h1><p className="muted">{subtitle}</p></div><button className="secondary-button" onClick={onRefresh}>刷新</button></div>
    {showComposer && <><Composer onSaved={onRefresh} onStatus={onStatus} /><div className="status-line">{status}</div></>}
    <section className="library-section"><div className="section-heading"><div><p className="eyebrow">RECENT CONTENT</p><h2>{items.length} 条内容</h2></div><span className="muted small-copy">默认按最近更新排序</span></div>
      {loading ? <div className="item-grid" aria-label="正在加载内容">{[1, 2, 3, 4].map((entry) => <div className="item-skeleton" key={entry}><span /><span /><span /></div>)}</div> : items.length === 0 ? <div className="empty-state"><span><Icon name="inbox" size={26} /></span><strong>这里还没有内容</strong><p>先捕获一条文字、链接或文件，建立你的个人知识库。</p></div> : <div className="item-grid">{items.map((item) => <ItemCard key={item.id} item={item} onOpen={(trigger) => onOpen(item.id, trigger)} onFavorite={() => onFavorite(item)} />)}</div>}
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
  useEffect(() => {
    const handleQuery = (event: Event) => {
      const nextQuery = (event as CustomEvent<string>).detail;
      setQuery(nextQuery);
      void (async () => {
        setLoading(true);
        try {
          const data = await request(`/api/v1/search?q=${encodeURIComponent(nextQuery)}&view=all`);
          setItems(data.items);
        } catch (error) {
          onStatus(error instanceof Error ? error.message : '搜索失败');
        } finally {
          setLoading(false);
        }
      })();
    };
    window.addEventListener('memodock:search:query', handleQuery);
    return () => window.removeEventListener('memodock:search:query', handleQuery);
  }, [onStatus]);
  return <div className="page-body">
    <div className="page-heading"><div><p className="eyebrow">SEARCH / FULL TEXT + VECTOR</p><h1>找到你记得的内容</h1><p className="muted">标题、正文、URL、高亮和附件文本都会进入检索范围。</p></div></div>
    <form className="search-bar" onSubmit={search}><span>⌕</span><input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索中文、English、代码、数字或 URL…" /><button type="submit">{loading ? '搜索中…' : '搜索'}</button></form>
    {query && <p className="result-note">关键词与本地向量索引使用加权融合，当前显示 {items.length} 条结果。</p>}
    {loading ? <div className="item-grid" aria-label="正在搜索">{[1, 2].map((entry) => <div className="item-skeleton" key={entry}><span /><span /><span /></div>)}</div> : items.length > 0 ? <div className="item-grid">{items.map((item) => <ItemCard key={item.id} item={item} onOpen={() => onOpen(item.id)} onFavorite={() => undefined} />)}</div> : query ? <div className="empty-state compact"><strong>没有找到匹配内容</strong><p>换一个关键词，或尝试搜索来源域名、代码片段和标签。</p></div> : <div className="empty-state compact"><strong>从搜索开始</strong><p>输入一个关键词，MemoDock 会在标题、正文、来源和附件文本中查找。</p></div>}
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

function SmartViewsPage({ onOpen, onStatus }: { onOpen: (id: string) => void; onStatus: (message: string) => void }) {
  const [views, setViews] = useState<SmartView[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState<Tag[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [query, setQuery] = useState({ q: '', type: '', sourceDomain: '', after: '', before: '', in: 'all', tagId: '', collectionId: '' });
  const [items, setItems] = useState<Item[]>([]);
  const [selected, setSelected] = useState<SmartView | null>(null);
  const load = async () => {
    try {
      const data = await request('/api/v1/smart-views');
      setViews(data.views);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '读取智能视图失败');
    }
  };
  useEffect(() => {
    void load();
    Promise.all([request('/api/v1/tags'), request('/api/v1/collections')])
      .then(([tagData, collectionData]) => {
        setTags(tagData.tags);
        setCollections(collectionData.collections);
      })
      .catch(() => undefined);
  }, []);
  const create = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await request('/api/v1/smart-views', {
        method: 'POST',
        body: JSON.stringify({
          name,
          description,
          query: Object.fromEntries(Object.entries(query).filter(([, value]) => value))
        })
      });
      setName('');
      setDescription('');
      await load();
      onStatus('智能视图已保存');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '保存智能视图失败');
    }
  };
  const openView = async (view: SmartView) => {
    try {
      const data = await request(`/api/v1/smart-views/${view.id}/items`);
      setSelected(view);
      setItems(data.items);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '读取视图内容失败');
    }
  };
  const remove = async (view: SmartView) => {
    try {
      await request(`/api/v1/smart-views/${view.id}`, { method: 'DELETE' });
      if (selected?.id === view.id) {
        setSelected(null);
        setItems([]);
      }
      await load();
      onStatus('智能视图已删除');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '删除智能视图失败');
    }
  };
  return <div className="page-body">
    <div className="page-heading"><div><p className="eyebrow">SMART VIEWS / SAVED SEARCHES</p><h1>智能视图</h1><p className="muted">保存 tag、type、source、时间范围和 Inbox 范围的动态检索条件。</p></div></div>
    <section className="settings-card smart-view-builder">
      <div className="section-label">保存搜索条件</div>
      <form onSubmit={create}>
        <div className="inline-create"><input required value={name} onChange={(event) => setName(event.target.value)} placeholder="视图名称，例如“最近的网页剪藏”" /><input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="一句描述（可选）" /><button type="submit">保存</button></div>
        <div className="filter-grid"><input value={query.q} onChange={(event) => setQuery({ ...query, q: event.target.value })} placeholder="关键词" /><select value={query.in} onChange={(event) => setQuery({ ...query, in: event.target.value })}><option value="all">全部内容</option><option value="inbox">Inbox</option><option value="favorites">收藏</option><option value="archived">归档</option></select><select value={query.type} onChange={(event) => setQuery({ ...query, type: event.target.value })}><option value="">全部类型</option><option value="note">文字</option><option value="link">链接</option><option value="clip">剪藏</option><option value="image">图片</option><option value="file">文件</option></select><select value={query.tagId} onChange={(event) => setQuery({ ...query, tagId: event.target.value })}><option value="">全部标签</option>{tags.map((tag) => <option value={tag.id} key={tag.id}>#{tag.name}</option>)}</select><select value={query.collectionId} onChange={(event) => setQuery({ ...query, collectionId: event.target.value })}><option value="">全部集合</option>{collections.map((collection) => <option value={collection.id} key={collection.id}>{collection.name}</option>)}</select><input value={query.sourceDomain} onChange={(event) => setQuery({ ...query, sourceDomain: event.target.value })} placeholder="来源域名" /><input type="date" value={query.after} onChange={(event) => setQuery({ ...query, after: event.target.value })} /><input type="date" value={query.before} onChange={(event) => setQuery({ ...query, before: event.target.value })} /></div>
      </form>
    </section>
    <section className="library-section"><div className="section-heading"><div><p className="eyebrow">SAVED SEARCHES</p><h2>{views.length} 个视图</h2></div></div><div className="organization-list">{views.map((view) => <div className="organization-row smart-view-row" key={view.id}><button className="smart-view-main" onClick={() => openView(view)}><span className="organization-icon">⌁</span><div><strong>{view.name}</strong><small>{view.description || JSON.stringify(view.query)}</small></div></button><button className="danger-button" onClick={() => remove(view)}>删除</button></div>)}</div>{selected && <div className="smart-view-results"><div className="section-heading"><div><div className="section-label">{selected.name}</div><h2>{items.length} 条结果</h2></div></div><div className="item-grid">{items.map((item) => <ItemCard key={item.id} item={item} onOpen={() => onOpen(item.id)} onFavorite={() => undefined} />)}</div></div>}{!views.length && <div className="empty-state compact"><strong>还没有智能视图</strong><p>把常用的过滤条件保存下来，后续内容会动态进入。</p></div>}</section>
  </div>;
}

function DiscoveryPage({ onOpen, onStatus }: { onOpen: (id: string) => void; onStatus: (message: string) => void }) {
  const [data, setData] = useState<{ topics: Array<{ topic: string; count: number }>; tags: Array<{ name: string; count: number }>; timeline: Array<{ day: string; count: number; items: Array<{ id: string; title: string }> }> }>({ topics: [], tags: [], timeline: [] });
  useEffect(() => {
    request('/api/v1/discovery/overview').then(setData).catch((error) => onStatus(error instanceof Error ? error.message : '读取知识发现失败'));
  }, []);
  return <div className="page-body">
    <div className="page-heading"><div><p className="eyebrow">DISCOVERY / TOPICS + TIMELINE</p><h1>知识发现</h1><p className="muted">从已确认的主题、标签和时间线回看知识库的变化。</p></div></div>
    <div className="discovery-grid"><section className="settings-card"><div className="section-label">主题综述</div><div className="topic-cloud">{data.topics.map((topic) => <span className="topic-bubble" key={topic.topic} style={{ fontSize: `${12 + Math.min(topic.count * 2, 12)}px` }}>{topic.topic}<small>{topic.count}</small></span>)}</div>{!data.topics.length && <p className="muted small-copy">确认 AI 整理建议后，这里会出现主题。</p>}</section><section className="settings-card"><div className="section-label">标签分布</div><div className="organization-list compact-list">{data.tags.map((tag) => <div className="organization-row" key={tag.name}><strong>#{tag.name}</strong><span className="count">{tag.count} 条</span></div>)}</div></section></div>
    <section className="settings-card timeline-card"><div className="section-label">时间线</div><div className="timeline-list">{data.timeline.map((day) => <div className="timeline-row" key={day.day}><div className="timeline-date">{new Date(day.day).toLocaleDateString('zh-CN')}</div><div><strong>{day.count} 条内容</strong><div className="timeline-items">{day.items.slice(0, 4).map((item) => <button className="link-button" key={item.id} onClick={() => onOpen(item.id)}>{item.title || '未命名笔记'}</button>)}</div></div></div>)}</div></section>
  </div>;
}

function ReviewPage({ onOpen, onStatus }: { onOpen: (id: string) => void; onStatus: (message: string) => void }) {
  const [queue, setQueue] = useState<Array<{ id: string; itemId: string; title: string; body: string; queueType: string; highlights: Array<{ quote: string }> }>>([]);
  const load = async () => {
    try {
      const data = await request('/api/v1/review/queue?limit=50');
      setQueue(data.queue);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '读取复习队列失败');
    }
  };
  useEffect(() => { void load(); }, []);
  const build = async () => {
    try {
      const data = await request('/api/v1/review/queue/build', { method: 'POST', body: JSON.stringify({ queueType: 'review' }) });
      await load();
      onStatus(`已加入 ${data.queued} 条可复习内容`);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '生成复习队列失败');
    }
  };
  const complete = async (id: string) => {
    await request(`/api/v1/review/queue/${id}/complete`, { method: 'POST' });
    await load();
  };
  const snooze = async (id: string) => {
    await request(`/api/v1/review/queue/${id}/snooze`, { method: 'POST', body: JSON.stringify({ days: 1 }) });
    await load();
  };
  return <div className="page-body">
    <div className="page-heading"><div><p className="eyebrow">REVIEW / HIGHLIGHTS + FAVORITES</p><h1>复习队列</h1><p className="muted">把高亮和收藏变成可选的回看节奏，完成状态由你控制。</p></div><button className="secondary-button" onClick={build}>生成队列</button></div>
    <div className="review-list">{queue.map((entry) => <article className="review-card" key={entry.id}><div><div className="section-label">{entry.queueType}</div><h3>{entry.title || '未命名笔记'}</h3><p>{entry.highlights?.[0]?.quote || entry.body.slice(0, 220)}</p></div><div className="review-actions"><button className="link-button" onClick={() => onOpen(entry.itemId)}>打开原文</button><button className="secondary-button" onClick={() => snooze(entry.id)}>明天再看</button><button className="primary-button" onClick={() => complete(entry.id)}>完成</button></div></article>)}{!queue.length && <div className="empty-state"><strong>复习队列为空</strong><p>点击“生成队列”，从收藏和高亮中创建一组可选复习内容。</p></div>}</div>
  </div>;
}

function EvaluationsPage({ onStatus }: { onStatus: (message: string) => void }) {
  const [sets, setSets] = useState<Array<{ id: string; name: string; description: string; questionCount: number }>>([]);
  const [setName, setSetName] = useState('');
  const [selectedSet, setSelectedSet] = useState('');
  const [question, setQuestion] = useState('');
  const [runId, setRunId] = useState('');
  const [metrics, setMetrics] = useState<Record<string, number | null> | null>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  const load = async () => {
    try {
      const data = await request('/api/v1/evaluations/sets');
      setSets(data.sets);
      if (!selectedSet && data.sets[0]) setSelectedSet(data.sets[0].id);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '读取评测集失败');
    }
  };
  useEffect(() => { void load(); }, []);
  const createSet = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await request('/api/v1/evaluations/sets', { method: 'POST', body: JSON.stringify({ name: setName }) });
      setSetName('');
      await load();
      onStatus('评测集已保存');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '创建评测集失败');
    }
  };
  const addQuestion = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedSet || !question.trim()) return;
    try {
      await request(`/api/v1/evaluations/sets/${selectedSet}/questions`, { method: 'POST', body: JSON.stringify({ question }) });
      setQuestion('');
      await load();
      onStatus('问题已加入评测集');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '加入问题失败');
    }
  };
  const run = async () => {
    if (!selectedSet) return;
    try {
      const data = await request('/api/v1/evaluations/runs', { method: 'POST', body: JSON.stringify({ setId: selectedSet }) });
      setRunId(data.runId);
      setMetrics(data.metrics);
      onStatus('评测运行完成');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '运行评测失败');
    }
  };
  const importSet = async () => {
    if (!importFile) return;
    try {
      const parsed = JSON.parse(await importFile.text()) as unknown;
      const imported = Array.isArray(parsed)
        ? { name: importFile.name.replace(/\.json$/i, ''), description: '', questions: parsed }
        : parsed as { name?: string; description?: string; questions?: unknown[] };
      await request('/api/v1/evaluations/sets/import', {
        method: 'POST',
        body: JSON.stringify({ name: imported.name ?? importFile.name.replace(/\.json$/i, ''), description: imported.description ?? '', questions: imported.questions ?? [] })
      });
      setImportFile(null);
      await load();
      onStatus('个人问题集已导入');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '导入问题集失败');
    }
  };
  return <div className="page-body">
    <div className="page-heading"><div><p className="eyebrow">EVALUATION / RECALL + CITATIONS</p><h1>AI 评测</h1><p className="muted">导入个人问题集并记录 Recall@10、引用正确率、拒答率、延迟和检索通道。</p></div></div>
    <section className="settings-card"><div className="section-label">评测集</div><form className="inline-create" onSubmit={createSet}><input required value={setName} onChange={(event) => setSetName(event.target.value)} placeholder="例如：项目决策集" /><button type="submit">创建</button></form><div className="evaluation-set-list">{sets.map((entry) => <button className={selectedSet === entry.id ? 'evaluation-set selected' : 'evaluation-set'} key={entry.id} onClick={() => setSelectedSet(entry.id)}><strong>{entry.name}</strong><small>{entry.questionCount} 个问题</small></button>)}</div></section>
    <section className="settings-card"><div className="section-label">添加个人问题</div><form onSubmit={addQuestion}><textarea value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="输入一个应该能从知识库回答的问题" /><button className="primary-button" type="submit">加入当前评测集</button></form><div className="evaluation-import"><label className="import-drop">导入 JSON 问题集<input type="file" accept=".json,application/json" onChange={(event) => setImportFile(event.target.files?.[0] ?? null)} /></label>{importFile && <button className="secondary-button" onClick={importSet}>导入 {importFile.name}</button>}</div><div className="evaluation-actions"><button className="secondary-button" onClick={run} disabled={!selectedSet}>运行评测</button>{runId && <a className="secondary-button" href={`${apiBase}/api/v1/evaluations/runs/${runId}/export`}>导出结果 CSV</a>}</div>{metrics && <div className="metric-grid"><div><strong>{(Number(metrics.recallAt10 ?? 0) * 100).toFixed(1)}%</strong><small>Recall@10</small></div><div><strong>{metrics.citationAccuracy === null ? '未设定' : `${(Number(metrics.citationAccuracy) * 100).toFixed(1)}%`}</strong><small>引用正确率</small></div><div><strong>{(Number(metrics.abstentionRate ?? 0) * 100).toFixed(1)}%</strong><small>无答案拒答率</small></div><div><strong>{Math.round(Number(metrics.latencyMs ?? 0))} ms</strong><small>平均延迟</small></div></div>}</section>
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
    setMessages((previous) => [...previous, { id: createClientId(), role: 'user', content: current, createdAt: new Date().toISOString() }]);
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
  const [loadingItems, setLoadingItems] = useState(false);
  const detailReturnFocusRef = useRef<HTMLElement | null>(null);

  const loadItems = async () => {
    if (['collections', 'tags', 'reader', 'templates', 'smartViews', 'discover', 'review', 'evaluations', 'search', 'ai', 'settings'].includes(active)) return;
    setLoadingItems(true);
    try {
      const data = await request(`/api/v1/items?view=${active}`);
      setItems(data.items);
      cacheItems(data.items);
    } catch (error) {
      if (!navigator.onLine) {
        setItems(cachedItems());
        setStatus('当前离线，已显示最近缓存的内容');
      } else {
        setStatus(error instanceof Error ? error.message : '内容读取失败，请重试');
      }
    } finally {
      setLoadingItems(false);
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
  useEffect(() => {
    const handleShortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onNavigate('search');
      }
    };
    const handleGlobalSearch = (event: Event) => {
      const query = (event as CustomEvent<string>).detail;
      onNavigate('search');
      window.setTimeout(() => window.dispatchEvent(new CustomEvent('memodock:search:query', { detail: query })), 0);
    };
    window.addEventListener('keydown', handleShortcut);
    window.addEventListener('memodock:search', handleGlobalSearch);
    return () => {
      window.removeEventListener('keydown', handleShortcut);
      window.removeEventListener('memodock:search', handleGlobalSearch);
    };
  }, []);

  const onNavigate = (view: View) => {
    setActive(view);
    setSelectedId(null);
  };

  const openDetail = useCallback((id: string, trigger?: HTMLElement) => {
    if (!selectedId) {
      detailReturnFocusRef.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    }
    setSelectedId(id);
  }, [selectedId]);

  const closeDetail = useCallback(() => {
    setSelectedId(null);
    window.requestAnimationFrame(() => {
      const returnFocus = detailReturnFocusRef.current;
      if (returnFocus?.isConnected) returnFocus.focus();
      detailReturnFocusRef.current = null;
    });
  }, []);

  const favorite = async (item: Item) => {
    await request(`/api/v1/items/${item.id}/favorite`, { method: 'POST', body: JSON.stringify({ value: !item.isFavorite }) });
    await loadItems();
  };

  const page = useMemo(() => {
    if (active === 'search') return <SearchPage onOpen={openDetail} onStatus={setStatus} />;
    if (active === 'collections' || active === 'tags') return <OrganizationPage kind={active} onStatus={setStatus} />;
    if (active === 'reader') return <ReaderPage request={request} onOpen={openDetail} onStatus={setStatus} />;
    if (active === 'templates') return <SiteTemplatesPage request={request} onStatus={setStatus} />;
    if (active === 'smartViews') return <SmartViewsPage onOpen={openDetail} onStatus={setStatus} />;
    if (active === 'discover') return <DiscoveryPage onOpen={openDetail} onStatus={setStatus} />;
    if (active === 'review') return <ReviewPage onOpen={openDetail} onStatus={setStatus} />;
    if (active === 'evaluations') return <EvaluationsPage onStatus={setStatus} />;
    if (active === 'ai') return <AiPage onOpen={openDetail} onStatus={setStatus} />;
    if (active === 'settings') return <SettingsPage user={user} onStatus={setStatus} onDeleted={onAccountDeleted} />;
    const titles: Record<string, [string, string]> = {
      inbox: ['你好，' + user.displayName, '快速记录会先落地到 Inbox，随后可以搜索、收藏和整理。'],
      all: ['全部内容', '所有未删除的内容都会在这里汇总。'],
      favorites: ['收藏', '把需要反复回看的内容留在手边。'],
      archived: ['归档', '已完成整理的内容会安静地留在这里。']
    };
    return <LibraryPage view={active} items={items} onOpen={openDetail} onFavorite={favorite} onRefresh={loadItems} title={titles[active][0]} subtitle={titles[active][1]} showComposer={active === 'inbox'} status={status} onStatus={setStatus} loading={loadingItems} />;
  }, [active, items, loadingItems, openDetail, status, user.displayName]);

  return <div className="app-shell">
    <Sidebar active={active} onNavigate={onNavigate} user={user} onLogout={onLogout} offline={offline} />
    <div className="workspace">
      <WorkspaceHeader active={active} onNavigate={onNavigate} offline={offline} />
      <main className="content" aria-live="polite">{page}</main>
    </div>
    {selectedId && <ItemDetail itemId={selectedId} onClose={closeDetail} onOpen={openDetail} onChanged={loadItems} onStatus={setStatus} />}
    <MobileNav active={active} onNavigate={onNavigate} />
    {status && <button className="toast" onClick={() => setStatus('')} role="status" aria-label="关闭状态提示">{status}<span><Icon name="close" size={15} /></span></button>}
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
