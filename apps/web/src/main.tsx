import { t, useLocale, updateDocument } from './i18n.js';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { applyTheme, loadThemeMode, request } from './api.js';
import { App } from './App.js';
import { AuthPanel, PublicSharePage } from './pages/AuthAndShare.js';
import type { User } from './types.js';
import './styles.css';

updateDocument();
applyTheme(loadThemeMode());

function Root() {
  useLocale();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const shareToken = location.pathname.match(/^\/share\/(mds_[a-f0-9]{64})$/)?.[1];

  useEffect(() => {
    if (shareToken) {
      setLoading(false);
      return;
    }
    request('/api/v1/auth/me')
      .then((data) => setUser(data.user))
      .catch(() => undefined)
      .finally(() => setLoading(false));
    if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js');
  }, [shareToken]);

  if (shareToken) return <PublicSharePage token={shareToken} />;
  if (loading) {
    return (
      <div className="loading-screen">
        <span className="palette-spinner" />
        <span>{t('Connecting to MemoDock…')}</span>
      </div>
    );
  }
  return user ? (
    <App
      user={user}
      onLogout={async () => {
        await request('/api/v1/auth/logout', { method: 'POST' });
        setUser(null);
      }}
      onAccountDeleted={() => setUser(null)}
    />
  ) : (
    <AuthPanel onLogin={setUser} />
  );
}

createRoot(document.getElementById('root')!).render(<Root />);
