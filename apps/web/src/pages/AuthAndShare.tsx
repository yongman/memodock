import { FormEvent, useEffect, useState } from 'react';
import { request } from '../api.js';
import { BrandLogo, Icon } from '../components/Icons.js';
import { MarkdownView } from '../components/MarkdownView.js';
import type { User } from '../types.js';

export function AuthPanel({ onLogin }: { onLogin: (user: User) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setError('');
    setSubmitting(true);
    try {
      const data = await request(`/api/v1/auth/${mode}`, {
        method: 'POST',
        body: JSON.stringify({ email, password, ...(mode === 'register' ? { displayName } : {}) })
      });
      onLogin(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : '请求失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="auth-shell">
      <div className="auth-layout">
        <section className="auth-card">
          <div className="auth-brand">
            <BrandLogo size={34} />
            <div>
              <div className="brand-title">知迹 · MemoDock</div>
              <small className="brand-tagline">个人知识港湾</small>
            </div>
          </div>

          <h1>把值得回来的内容，停靠在一个地方。</h1>
          <p className="auth-lead">捕获优先、来源可追溯、AI 可解释、数据完全由你掌控。</p>

          <div className="auth-mode-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              className={mode === 'login' ? 'auth-tab active' : 'auth-tab'}
              onClick={() => { setMode('login'); setError(''); }}
            >
              登录
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              className={mode === 'register' ? 'auth-tab active' : 'auth-tab'}
              onClick={() => { setMode('register'); setError(''); }}
            >
              创建账户
            </button>
          </div>

          <form onSubmit={submit}>
            {mode === 'register' && (
              <label>
                显示名称
                <input
                  autoComplete="name"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="例如 Ray"
                />
              </label>
            )}
            <label>
              邮箱
              <input
                required
                autoComplete="email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
              />
            </label>
            <label>
              密码
              <input
                required
                minLength={12}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="至少 12 位字符"
              />
            </label>
            {error && <p className="error-banner" role="alert">{error}</p>}
            <button type="submit" className="primary-button wide" disabled={submitting}>
              {submitting ? '正在验证…' : mode === 'login' ? '进入知迹工作台' : '创建个人知识库'}
            </button>
          </form>

          <div className="auth-pillars">
            <span><Icon name="inbox" size={13} /> 离线可捕获</span>
            <span><Icon name="search" size={13} /> 全文 + 向量</span>
            <span><Icon name="shield" size={13} /> 本地优先隐私</span>
          </div>
        </section>
      </div>
    </main>
  );
}

export function PublicSharePage({ token }: { token: string }) {
  const [share, setShare] = useState<{
    title: string;
    body: string;
    sourceUrl?: string | null;
    sourceDomain?: string | null;
    createdAt: string;
  } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    request(`/api/v1/public/shares/${token}`)
      .then((data) => setShare(data.share))
      .catch((reason) => setError(reason instanceof Error ? reason.message : '分享已失效'));
  }, [token]);

  if (error) {
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <div className="auth-brand">
            <BrandLogo size={32} />
            <div className="brand-title">知迹 · MemoDock</div>
          </div>
          <h1>分享不可用</h1>
          <p className="muted">{error}</p>
        </section>
      </main>
    );
  }

  if (!share) {
    return <div className="loading-screen"><span className="palette-spinner" /><span>正在读取公开内容…</span></div>;
  }

  return (
    <main className="share-shell">
      <article className="share-card">
        <div className="share-header">
          <div className="auth-brand">
            <BrandLogo size={28} />
            <div className="brand-title">知迹 · MemoDock</div>
          </div>
          <span className="meta-chip">只读公开分享</span>
        </div>

        <h1>{share.title || '未命名笔记'}</h1>
        <p className="share-meta">
          {share.sourceDomain ?? 'MemoDock'} · {new Date(share.createdAt).toLocaleString('zh-CN')}
        </p>

        <div className="share-body-wrap">
          <MarkdownView body={share.body} format="markdown" fontSize={17} lineHeight={1.85} serif />
        </div>

        {share.sourceUrl && (
          <a className="meta-chip is-link share-source-link" href={share.sourceUrl} target="_blank" rel="noreferrer">
            <Icon name="link" size={13} />
            <span>查看原文来源</span>
            <Icon name="arrow-up-right" size={13} />
          </a>
        )}
      </article>
    </main>
  );
}
