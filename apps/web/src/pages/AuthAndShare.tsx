import { t, locale, RequestError, type Message } from '../i18n.js';
import { LanguageSelect } from '../components/LanguageSelect.js';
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
  const [error, setError] = useState<Message | ''>('');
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
      setError(err instanceof RequestError ? err.source : 'Request failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="auth-shell">
      <div className="auth-layout">
        <section className="auth-card">
          <LanguageSelect />
          <div className="auth-brand">
            <BrandLogo size={34} />
            <div>
              <div className="brand-title">{t('MemoDock')}</div>
              <small className="brand-tagline">{t('Your personal knowledge base')}</small>
            </div>
          </div>

          <h1>{t('Keep what’s worth coming back to.')}</h1>
          <p className="auth-lead">{t('Capture ideas, trace sources, and see the evidence behind AI answers. You control your data.')}</p>

          <div className="auth-mode-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              className={mode === 'login' ? 'auth-tab active' : 'auth-tab'}
              onClick={() => { setMode('login'); setError(''); }}
            >
              {t('Sign in')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              className={mode === 'register' ? 'auth-tab active' : 'auth-tab'}
              onClick={() => { setMode('register'); setError(''); }}
            >
              {t('Create account')}
            </button>
          </div>

          <form onSubmit={submit}>
            {mode === 'register' && (
              <label>
                {t('Display name')}
                <input
                  autoComplete="name"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder={t('For example, Ray')}
                />
              </label>
            )}
            <label>
              {t('Email')}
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
              {t('Password')}
              <input
                required
                minLength={12}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={t('At least 12 characters')}
              />
            </label>
            {error && <p className="error-banner" role="alert">{t(error)}</p>}
            <button type="submit" className="primary-button wide" disabled={submitting}>
              {submitting ? t('Verifying…') : mode === 'login' ? t('Open MemoDock') : t('Create my library')}
            </button>
          </form>

          <div className="auth-pillars">
            <span><Icon name="inbox" size={13} /> {t('Offline capture')}</span>
            <span><Icon name="search" size={13} /> {t('Full-text + vector')}</span>
            <span><Icon name="shield" size={13} /> {t('Local-first privacy')}</span>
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
  const [error, setError] = useState<Message | ''>('');

  useEffect(() => {
    request(`/api/v1/public/shares/${token}`)
      .then((data) => setShare(data.share))
      .catch((reason) => setError(reason instanceof RequestError ? reason.source : 'This link has expired'));
  }, [token]);

  if (error) {
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <LanguageSelect />
          <div className="auth-brand">
            <BrandLogo size={32} />
            <div className="brand-title">{t('MemoDock')}</div>
          </div>
          <h1>{t('Share unavailable')}</h1>
          <p className="muted">{t(error)}</p>
        </section>
      </main>
    );
  }

  if (!share) {
    return <div className="loading-screen"><span className="palette-spinner" /><span>{t('Loading shared item…')}</span></div>;
  }

  return (
    <main className="share-shell">
      <article className="share-card">
        <div className="share-header">
          <div className="auth-brand">
            <BrandLogo size={28} />
            <div className="brand-title">{t('MemoDock')}</div>
          </div>
          <LanguageSelect />
          <span className="meta-chip">{t('Read-only public share')}</span>
        </div>

        <h1>{share.title || t('Untitled note')}</h1>
        <p className="share-meta">
          {share.sourceDomain ?? 'MemoDock'} · {new Date(share.createdAt).toLocaleString(locale)}
        </p>

        <div className="share-body-wrap">
          <MarkdownView body={share.body} format="markdown" fontSize={17} lineHeight={1.85} serif />
        </div>

        {share.sourceUrl && (
          <a className="meta-chip is-link share-source-link" href={share.sourceUrl} target="_blank" rel="noreferrer">
            <Icon name="link" size={13} />
            <span>{t('View original source')}</span>
            <Icon name="arrow-up-right" size={13} />
          </a>
        )}
      </article>
    </main>
  );
}
