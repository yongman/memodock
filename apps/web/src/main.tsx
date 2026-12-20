import { FormEvent, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

type User = { id: string; email: string; displayName: string };
type Item = { id: string; title: string; body: string; type: string; createdAt: string };
const apiBase = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000';

async function request(path: string, options: RequestInit = {}) {
  const response = await fetch(`${apiBase}${path}`, {
    ...options,
    credentials: 'include',
    headers: { 'content-type': 'application/json', ...(options.headers ?? {}) }
  });
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(data?.error?.message ?? '请求失败');
  return data;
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
      <div className="eyebrow">MEMODOCK / PERSONAL KNOWLEDGE</div>
      <h1>把灵感停靠在一个可追溯的地方。</h1>
      <p className="muted">先从快速记录开始，后续接入剪藏、搜索和带引用问答。</p>
      <form onSubmit={submit}>
        {mode === 'register' && <label>显示名称<input value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="Ray" /></label>}
        <label>邮箱<input required type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" /></label>
        <label>密码<input required minLength={8} type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="至少 8 位" /></label>
        {error && <p className="error">{error}</p>}
        <button type="submit">{mode === 'login' ? '登录 MemoDock' : '创建账户'}</button>
      </form>
      <button className="link-button" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
        {mode === 'login' ? '还没有账户？创建一个' : '已有账户？返回登录'}
      </button>
    </section>
  </main>;
}

function App({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [body, setBody] = useState('');
  const [title, setTitle] = useState('');
  const [status, setStatus] = useState('');
  const loadItems = async () => {
    const data = await request('/api/v1/items');
    setItems(data.items);
  };
  useEffect(() => { void loadItems(); }, []);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!body.trim()) return;
    setStatus('保存中…');
    try {
      await request('/api/v1/items', { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ title, body }) });
      setTitle('');
      setBody('');
      setStatus('已保存到 Inbox');
      await loadItems();
    } catch (err) {
      setStatus(err instanceof Error ? err.message : '保存失败');
    }
  };
  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark">M</span><span>MemoDock</span></div>
      <nav>
        <a className="active">Inbox <span>⌘</span></a><a>全部内容</a><a>收藏</a><a>归档</a><a>集合</a><a>标签</a><a>搜索</a><a>AI 问答</a>
      </nav>
      <div className="sidebar-footer"><span className="status-dot" /> 已连接 · 数据库就绪<button className="link-button" onClick={onLogout}>退出登录</button></div>
    </aside>
    <main className="content">
      <header className="topbar"><div><p className="eyebrow">MONDAY / INBOX</p><h1>你好，{user.displayName}</h1></div><div className="avatar">{user.displayName.slice(0, 1).toUpperCase()}</div></header>
      <section className="capture-card"><div className="capture-heading"><div><p className="eyebrow">QUICK CAPTURE</p><h2>现在在想什么？</h2></div><span className="capture-hint">⌘ + Enter 保存</span></div>
        <form onSubmit={save}><input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="标题（可选）" /><textarea value={body} onChange={(event) => setBody(event.target.value)} placeholder="写下一段想法、链接或稍后整理的素材…" /><div className="capture-actions"><span>{status || '默认保存到 Inbox'}</span><button type="submit">保存笔记 <span>↗</span></button></div></form>
      </section>
      <section className="recent"><div className="section-heading"><div><p className="eyebrow">RECENT NOTES</p><h2>最近捕获</h2></div><button className="ghost">查看全部 →</button></div>
        {items.length === 0 ? <div className="empty">还没有内容。写下第一条笔记，建立你的个人知识库。</div> : <div className="item-list">{items.map((item) => <article className="item" key={item.id}><div className="item-type">{item.type === 'note' ? '✦' : '↗'}</div><div><h3>{item.title || '未命名笔记'}</h3><p>{item.body}</p><time>{new Date(item.createdAt).toLocaleString('zh-CN')}</time></div></article>)}</div>}
      </section>
    </main>
  </div>;
}

function Root() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => { request('/api/v1/auth/me').then((data) => setUser(data.user)).catch(() => undefined).finally(() => setLoading(false)); }, []);
  if (loading) return <div className="loading">正在连接 MemoDock…</div>;
  return user ? <App user={user} onLogout={async () => { await request('/api/v1/auth/logout', { method: 'POST' }); setUser(null); }} /> : <AuthPanel onLogin={setUser} />;
}

createRoot(document.getElementById('root')!).render(<Root />);
