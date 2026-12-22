import { t, formatNumber, useLocale } from './i18n.js';
import { LanguageSelect } from './components/LanguageSelect.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyTheme,
  cachedItems,
  cacheItems,
  flushQueue,
  loadQueue,
  loadThemeMode,
  request,
  saveThemeMode,
  shortcutModifier
} from './api.js';
import { CommandPalette } from './components/CommandPalette.js';
import { BrandLogo, Icon, IconName } from './components/Icons.js';
import { ItemDetail } from './components/ItemDetail.js';
import { ReaderPage, SiteTemplatesPage } from './features.js';
import { AiPage } from './pages/AiPage.js';
import { MemoriesPage } from './pages/MemoriesPage.js';
import { LibraryPage } from './pages/LibraryPage.js';
import { OrganizationPage } from './pages/OrganizationPage.js';
import { SearchPage } from './pages/SearchPage.js';
import { SettingsPage, type SettingsTab } from './pages/SettingsPage.js';
import { DiscoveryPage, EvaluationsPage, ReviewPage, SmartViewsPage } from './pages/WorkspacePages.js';
import type { Item, ThemeMode, User, View } from './types.js';

const mcpHash = '#settings/mcp';
type Route = { view: View; tab?: SettingsTab };
const mcpRoute: Route = { view: 'settings', tab: 'mcp' };

function SyncIndicator({ offline }: { offline: boolean }) {
  const queued = loadQueue().length;
  return (
    <span className={`sync-pill ${offline ? 'offline' : ''}`} title={offline ? t('Offline. Captures will be queued on this device.') : t('Syncing with the server in real time')}>
      <span className="status-dot" />
      <span>{offline ? t('Offline') : t('Synced')}</span>
      {queued > 0 && <span className="sync-queue-count">· {formatNumber(queued)} {t('pending')}</span>}
    </span>
  );
}

function SidebarContent({
  active,
  onNavigate,
  user,
  onLogout,
  offline,
  onQuickCapture
}: {
  active: View;
  onNavigate: (view: View) => void;
  user: User;
  onLogout: () => void;
  offline: boolean;
  onQuickCapture: () => void;
}) {
  const [showMore, setShowMore] = useState(
    ['templates', 'evaluations', 'settings'].includes(active)
  );

  const PRIMARY_NAV: Array<[View, string, IconName]> = [
    ['inbox', t('Inbox'), 'inbox'],
    ['all', t('All items'), 'library'],
    ['favorites', t('Favorites'), 'star'],
    ['archived', t('Archive'), 'archive']
  ];

  const ORGANIZE_NAV: Array<[View, string, IconName]> = [
    ['reader', t('Reading queue'), 'reader'],
    ['collections', t('Collections'), 'collection'],
    ['tags', t('Tags'), 'tag'],
    ['smartViews', t('Smart views'), 'spark']
  ];

  const EXPLORE_NAV: Array<[View, string, IconName]> = [
    ['ai', t('AI Q&A'), 'ai'],
    ['memories', t('Agent memories'), 'message'],
    ['search', t('Hybrid search'), 'search'],
    ['discover', t('Discover'), 'discover'],
    ['review', t('Review queue'), 'review']
  ];

  const ADVANCED_NAV: Array<[View, string, IconName]> = [
    ['templates', t('Site templates'), 'template'],
    ['evaluations', t('AI evaluations'), 'eval'],
    ['settings', t('Settings'), 'settings']
  ];

const renderNavItem = ([view, label, icon]: [View, string, IconName]) => (
    <button
      key={view}
      type="button"
      className={active === view ? 'nav-item active' : 'nav-item'}
      onClick={() => onNavigate(view)}
      aria-current={active === view ? 'page' : undefined}
    >
      <span className="nav-icon"><Icon name={icon} size={16} /></span>
      <span className="nav-label">{label}</span>
    </button>
  );

  return (
    <>
      <div className="sidebar-brand">
        <BrandLogo size={28} />
        <div className="sidebar-brand-text">
          <strong>{t('MemoDock')}</strong>
        </div>
      </div>

      <button type="button" className="sidebar-capture-btn" onClick={onQuickCapture}>
        <Icon name="plus" size={15} />
        <span>{t('Quick capture')}</span>
        <kbd className="kbd-chip on-accent">N</kbd>
      </button>

      <div className="sidebar-scroll">
        <div className="sidebar-group">
          <div className="sidebar-label">{t('Library')}</div>
          <nav aria-label={t('Library')}>{PRIMARY_NAV.map(renderNavItem)}</nav>
        </div>

        <div className="sidebar-group">
          <div className="sidebar-label">{t('Organize & read')}</div>
          <nav aria-label={t('Organize & read')}>{ORGANIZE_NAV.map(renderNavItem)}</nav>
        </div>

        <div className="sidebar-group">
          <div className="sidebar-label">{t('Search & review')}</div>
          <nav aria-label={t('Search & review')}>{EXPLORE_NAV.map(renderNavItem)}</nav>
        </div>

        <div className="sidebar-group">
          <button
            type="button"
            className="sidebar-label-toggle"
            onClick={() => setShowMore((v) => !v)}
            aria-expanded={showMore}
          >
            <span>{t('Settings & tools')}</span>
            <Icon name="chevron" size={13} className={showMore ? 'rotated' : ''} />
          </button>
          {showMore && <nav aria-label={t('Settings & tools')}>{ADVANCED_NAV.map(renderNavItem)}</nav>}
          {!showMore && (
            <nav aria-label={t('Settings shortcut')}>
              {renderNavItem(['settings', t('Settings'), 'settings'])}
            </nav>
          )}
        </div>
      </div>

      <div className="sidebar-footer">
        <SyncIndicator offline={offline} />
        <div className="account-card">
          <div className="avatar-badge">{user.displayName.slice(0, 1).toUpperCase()}</div>
          <div className="account-meta">
            <strong>{user.displayName}</strong>
            <small>{user.email}</small>
          </div>
          <button
            type="button"
            className="ghost-icon-btn"
            onClick={onLogout}
            aria-label={t('Sign out')}
            title={t('Sign out')}
          >
            <Icon name="logout" size={15} />
          </button>
        </div>
      </div>
    </>
  );
}

function ShortcutsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  const rows: Array<[string[], string]> = [
    [[shortcutModifier, 'K'], t('Open the command palette and search')],
    [['N'], t('Capture a new note')],
    [['/'], t('Focus global search')],
    [['J', 'K'], t('Move through notes')],
    [[shortcutModifier, 'Enter'], t('Save a note in the composer')],
    [[shortcutModifier, 'S'], t('Save a new version while editing')],
    [['Esc'], t('Exit editing or close the current dialog or note')],
    [['?'], t('Show or hide keyboard shortcuts')]
  ];
  return (
    <div
      className="palette-overlay"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="shortcuts-modal" role="dialog" aria-modal="true" aria-label={t('Keyboard shortcuts')}>
        <div className="shortcuts-header">
          <div>
            <h3>{t('Keyboard shortcuts')}</h3>
            <p className="muted small-copy">{t('Capture and browse using your keyboard')}</p>
          </div>
          <button type="button" className="ghost-icon-btn" onClick={onClose} aria-label={t('Close shortcuts')}>
            <Icon name="close" size={17} />
          </button>
        </div>
        <div className="shortcuts-list">
          {rows.map(([keys, desc]) => (
            <div className="shortcut-row" key={desc}>
              <span>{desc}</span>
              <span className="shortcut-keys">
                {keys.map((k) => <kbd className="kbd-chip" key={k}>{k}</kbd>)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function App({
  user,
  onLogout,
  onAccountDeleted
}: {
  user: User;
  onLogout: () => void;
  onAccountDeleted: () => void;
}) {
  const locale = useLocale();
  const [route, setRoute] = useState<Route>(() => location.hash === mcpHash ? mcpRoute : { view: 'inbox' });
  const { view: active, tab: settingsTab = 'ai' } = route;
  const [items, setItems] = useState<Item[]>(cachedItems);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [offline, setOffline] = useState(!navigator.onLine);
  const [loadingItems, setLoadingItems] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(loadThemeMode);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchSeed, setSearchSeed] = useState('');
  const [composerFocusSignal, setComposerFocusSignal] = useState(0);

  const detailReturnFocusRef = useRef<HTMLElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => setStatus(''), [locale]);

  const showStatus = useCallback((message: string) => {
    setStatus(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    if (message) {
      toastTimerRef.current = window.setTimeout(() => setStatus(''), 4200);
    }
  }, []);

  useEffect(() => {
    applyTheme(theme);
    saveThemeMode(theme);
    if (theme !== 'system') return;
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const listener = () => applyTheme('system');
    mq?.addEventListener?.('change', listener);
    return () => mq?.removeEventListener?.('change', listener);
  }, [theme]);

  const cycleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'light' ? 'dark' : prev === 'dark' ? 'system' : 'light'));
  }, []);

  const isLibraryView = ['inbox', 'all', 'favorites', 'archived'].includes(active);

  const loadItems = useCallback(async () => {
    if (!['inbox', 'all', 'favorites', 'archived'].includes(active)) return;
    setLoadingItems(true);
    try {
      const data = await request(`/api/v1/items?view=${active}`);
      setItems(data.items ?? []);
      cacheItems(data.items ?? []);
    } catch (error) {
      if (!navigator.onLine) {
        setItems(cachedItems());
        showStatus(t('Offline. Showing cached items.'));
      } else {
        showStatus(error instanceof Error ? error.message : t('Could not load items. Try again.'));
      }
    } finally {
      setLoadingItems(false);
    }
  }, [active, showStatus]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  useEffect(() => {
    const online = () => {
      setOffline(false);
      void flushQueue().then(loadItems);
    };
    const offlineEvent = () => setOffline(true);
    window.addEventListener('online', online);
    window.addEventListener('offline', offlineEvent);
    void flushQueue();
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offlineEvent);
    };
  }, [loadItems]);

  const showRoute = useCallback((next: Route) => {
    setRoute(next);
    setSelectedId(null);
    setMobileMenuOpen(false);
  }, []);

  const onNavigate = useCallback((view: View, tab?: SettingsTab) => {
    const next: Route = { view };
    if (view === 'settings') next.tab = tab ?? (settingsTab === 'mcp' ? 'ai' : settingsTab);

    // Only crossing the MCP deep link adds an entry. Keep its neighbors current.
    if (next.tab === 'mcp' && location.hash !== mcpHash) {
      history.pushState(next, '', mcpHash);
    } else if (next.tab !== 'mcp' && location.hash === mcpHash) {
      history.pushState(next, '', location.pathname + location.search);
    } else {
      history.replaceState(next, '');
    }
    showRoute(next);
  }, [settingsTab, showRoute]);

  useEffect(() => {
    const restoreRoute = (event: PopStateEvent) => {
      if (location.hash === mcpHash) showRoute(mcpRoute);
      else if (event.state?.view) showRoute(event.state);
      else if (settingsTab === 'mcp') showRoute({ view: 'settings', tab: 'ai' });
    };
    window.addEventListener('popstate', restoreRoute);
    return () => window.removeEventListener('popstate', restoreRoute);
  }, [settingsTab, showRoute]);

  const triggerQuickCapture = useCallback(() => {
    onNavigate('inbox');
    setComposerFocusSignal((n) => n + 1);
  }, [onNavigate]);

  const openDetail = useCallback((id: string, trigger?: HTMLElement) => {
    if (!selectedId) {
      detailReturnFocusRef.current =
        trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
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

  // Global keyboard shortcuts
  useEffect(() => {
    const handleShortcut = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
        setShortcutsOpen(false);
        return;
      }

      if (isTyping || paletteOpen || selectedId) return;

      if (event.key === '/') {
        event.preventDefault();
        setPaletteOpen(true);
      } else if (event.key === '?') {
        event.preventDefault();
        setShortcutsOpen((v) => !v);
      } else if (event.key.toLowerCase() === 'n' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        triggerQuickCapture();
      } else if (event.key === 'Escape' && shortcutsOpen) {
        setShortcutsOpen(false);
      } else if ((event.key === 'j' || event.key === 'k') && isLibraryView && items.length > 0) {
        event.preventDefault();
        const cards = Array.from(document.querySelectorAll<HTMLElement>('.item-card, .item-row'));
        if (!cards.length) return;
        const currentIdx = cards.findIndex((el) => el === document.activeElement);
        const nextIdx =
          event.key === 'j'
            ? currentIdx < 0 ? 0 : Math.min(cards.length - 1, currentIdx + 1)
            : currentIdx <= 0 ? 0 : currentIdx - 1;
        cards[nextIdx]?.focus();
      }
    };

    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, [paletteOpen, selectedId, shortcutsOpen, triggerQuickCapture, isLibraryView, items.length]);

  // Optimistic favorite toggle
  const toggleFavorite = useCallback(
    async (item: Item) => {
      const nextVal = !item.isFavorite;
      setItems((prev) =>
        active === 'favorites' && !nextVal
          ? prev.filter((entry) => entry.id !== item.id)
          : prev.map((entry) => (entry.id === item.id ? { ...entry, isFavorite: nextVal } : entry))
      );
      try {
        await request(`/api/v1/items/${item.id}/favorite`, {
          method: 'POST',
          body: JSON.stringify({ value: nextVal })
        });
        showStatus(nextVal ? t('Added to favorites') : t('Removed from favorites'));
      } catch (error) {
        await loadItems();
        showStatus(error instanceof Error ? error.message : t('Action failed'));
      }
    },
    [active, loadItems, showStatus]
  );

  // Optimistic archive toggle
  const toggleArchive = useCallback(
    async (item: Item) => {
      const nextArchived = item.status !== 'archived';
      setItems((prev) =>
        (active === 'inbox' && nextArchived) || (active === 'archived' && !nextArchived)
          ? prev.filter((entry) => entry.id !== item.id)
          : prev.map((entry) =>
              entry.id === item.id ? { ...entry, status: nextArchived ? 'archived' : 'inbox' } : entry
            )
      );
      try {
        await request(`/api/v1/items/${item.id}/archive`, {
          method: 'POST',
          body: JSON.stringify({ archived: nextArchived })
        });
        showStatus(nextArchived ? t('Archived') : t('Moved to Inbox'));
      } catch (error) {
        await loadItems();
        showStatus(error instanceof Error ? error.message : t('Action failed'));
      }
    },
    [active, loadItems, showStatus]
  );

  const openSearchWithQuery = useCallback((query: string) => {
    setSearchSeed(query);
    onNavigate('search');
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('memodock:search:query', { detail: query })), 0);
  }, [onNavigate]);

  const page = useMemo(() => {
    if (active === 'search') return <SearchPage initialQuery={searchSeed} onOpen={openDetail} onStatus={showStatus} />;
    if (active === 'collections' || active === 'tags') {
      return <OrganizationPage kind={active} onOpen={openDetail} onStatus={showStatus} />;
    }
    if (active === 'reader') return <ReaderPage request={request} onOpen={openDetail} onStatus={showStatus} />;
    if (active === 'templates') return <SiteTemplatesPage request={request} onStatus={showStatus} />;
    if (active === 'smartViews') return <SmartViewsPage onOpen={openDetail} onStatus={showStatus} />;
    if (active === 'discover') return <DiscoveryPage onOpen={openDetail} onStatus={showStatus} />;
    if (active === 'review') return <ReviewPage onOpen={openDetail} onStatus={showStatus} />;
    if (active === 'evaluations') return <EvaluationsPage onStatus={showStatus} />;
    if (active === 'ai') return <AiPage onOpen={openDetail} onStatus={showStatus} />;
    if (active === 'memories') return <MemoriesPage onStatus={showStatus} />;
    if (active === 'settings') {
      return (
        <SettingsPage
          user={user}
          tab={settingsTab}
          onSelectTab={tab => onNavigate('settings', tab)}
          theme={theme}
          onThemeChange={setTheme}
          onStatus={showStatus}
          onDeleted={onAccountDeleted}
        />
      );
    }

    const hour = new Date().getHours();
    const greeting = hour < 6 ? t('Hello') : hour < 12 ? t('Good morning') : hour < 18 ? t('Good afternoon') : t('Good evening');

    const titles: Record<string, [string, string]> = {
      inbox: [t('{greeting}, {name}', { greeting, name: user.displayName }), ''],
      all: [t('All items'), t('Browse everything in your library, ordered by date.')],
      favorites: [t('Favorites'), t('Ideas, references, and excerpts you want to revisit.')],
      archived: [t('Archive'), t('Archived items still appear in search and AI answers.')]
    };
    return (
      <LibraryPage
        view={active}
        items={items}
        selectedId={selectedId}
        onOpen={openDetail}
        onFavorite={toggleFavorite}
        onArchive={toggleArchive}
        onRefresh={loadItems}
        title={titles[active][0]}
        subtitle={titles[active][1]}
        showComposer={active === 'inbox'}
        onStatus={showStatus}
        loading={loadingItems}
        composerFocusSignal={composerFocusSignal}
      />
    );
  }, [
    locale,
    active,
    settingsTab,
    onNavigate,
    items,
    selectedId,
    loadingItems,
    openDetail,
    toggleFavorite,
    toggleArchive,
    loadItems,
    showStatus,
    user,
    theme,
    onAccountDeleted,
    searchSeed,
    composerFocusSignal
  ]);

  const themeIcon: IconName = theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'monitor';
  const themeTitle = theme === 'dark' ? t('Dark theme (click to switch)') : theme === 'light' ? t('Light theme (click to switch)') : t('System theme (click to switch)');

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label={t('Main navigation')}>
        <SidebarContent
          active={active}
          onNavigate={onNavigate}
          user={user}
          onLogout={onLogout}
          offline={offline}
          onQuickCapture={triggerQuickCapture}
        />
      </aside>

      {mobileMenuOpen && (
        <div
          className="mobile-drawer-overlay"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMobileMenuOpen(false);
          }}
        >
          <aside className="mobile-drawer" role="dialog" aria-modal="true" aria-label={t('Mobile menu')}>
            <SidebarContent
              active={active}
              onNavigate={onNavigate}
              user={user}
              onLogout={onLogout}
              offline={offline}
              onQuickCapture={triggerQuickCapture}
            />
          </aside>
        </div>
      )}

      <div className="workspace">
        <header className="workspace-header">
          <button
            type="button"
            className="ghost-icon-btn mobile-menu-btn"
            onClick={() => setMobileMenuOpen(true)}
            aria-label={t('Open navigation menu')}
          >
            <Icon name="menu" size={19} />
          </button>

          <button
            type="button"
            className="command-trigger"
            onClick={() => setPaletteOpen(true)}
            aria-label={t('Open command palette and global search')}
          >
            <Icon name="search" size={15} />
            <span className="command-full">{t('Search notes or run a command…')}</span>
            <span className="command-short">{t('Search')}</span>
            <kbd className="kbd-chip">{shortcutModifier} K</kbd>
          </button>

          <div className="header-actions">
            <SyncIndicator offline={offline} />
            <LanguageSelect />
            <button
              type="button"
              className="ghost-icon-btn hide-sm"
              onClick={() => setShortcutsOpen(true)}
              aria-label={t('View keyboard shortcuts')}
              title={t('Keyboard shortcuts (?)')}
            >
              <Icon name="keyboard" size={17} />
            </button>
            <button
              type="button"
              className="ghost-icon-btn"
              onClick={cycleTheme}
              aria-label={themeTitle}
              title={themeTitle}
            >
              <Icon name={themeIcon} size={17} />
            </button>
            <button
              type="button"
              className={`header-ai-btn ${active === 'ai' ? 'active' : ''}`}
              onClick={() => onNavigate('ai')}
              aria-label={t('Open AI Q&A')}
            >
              <Icon name="ai" size={15} />
              <span>{t('Ask AI')}</span>
            </button>
          </div>
        </header>

        <main className="content" aria-live="polite">
          {page}
        </main>
      </div>

      {selectedId && (
        <ItemDetail
          itemId={selectedId}
          onClose={closeDetail}
          onOpen={openDetail}
          onChanged={loadItems}
          onStatus={showStatus}
        />
      )}

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigate={onNavigate}
        onOpenItem={(id) => openDetail(id)}
        onQuickCapture={triggerQuickCapture}
        theme={theme}
        onCycleTheme={cycleTheme}
        onSearchPage={openSearchWithQuery}
      />

      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <nav className="mobile-nav" aria-label={t('Mobile navigation')}>
        {([
          ['inbox', t('Inbox'), 'inbox'],
          ['search', t('Search'), 'search'],
          ['ai', t('AI Q&A'), 'ai'],
          ['reader', t('Read'), 'reader']
        ] as Array<[View, string, IconName]>).map(([view, label, icon]) => (
          <button
            key={view}
            type="button"
            className={active === view ? 'mobile-nav-item active' : 'mobile-nav-item'}
            onClick={() => onNavigate(view)}
            aria-current={active === view ? 'page' : undefined}
          >
            <Icon name={icon} size={18} />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {status && (
        <button
          type="button"
          className="toast"
          onClick={() => setStatus('')}
          role="status"
          aria-label={t('Dismiss notification')}
        >
          <span className="toast-dot" />
          <span className="toast-text">{status}</span>
          <Icon name="close" size={14} className="toast-close" />
        </button>
      )}
    </div>
  );
}
