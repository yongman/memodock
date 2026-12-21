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
import { SettingsPage } from './pages/SettingsPage.js';
import { DiscoveryPage, EvaluationsPage, ReviewPage, SmartViewsPage } from './pages/WorkspacePages.js';
import type { Item, ThemeMode, User, View } from './types.js';

const PRIMARY_NAV: Array<[View, string, IconName]> = [
  ['inbox', 'Inbox', 'inbox'],
  ['all', '全部内容', 'library'],
  ['favorites', '收藏', 'star'],
  ['archived', '归档', 'archive']
];

const ORGANIZE_NAV: Array<[View, string, IconName]> = [
  ['reader', '阅读队列', 'reader'],
  ['collections', '集合', 'collection'],
  ['tags', '标签', 'tag'],
  ['smartViews', '智能视图', 'spark']
];

const EXPLORE_NAV: Array<[View, string, IconName]> = [
  ['ai', 'AI 问答', 'ai'],
  ['memories', 'Agent 记忆', 'message'],
  ['search', '混合搜索', 'search'],
  ['discover', '知识发现', 'discover'],
  ['review', '复习队列', 'review']
];

const ADVANCED_NAV: Array<[View, string, IconName]> = [
  ['templates', '站点模板', 'template'],
  ['evaluations', 'AI 评测', 'eval'],
  ['settings', '设置', 'settings']
];

function SyncIndicator({ offline, compact = false }: { offline: boolean; compact?: boolean }) {
  const queued = loadQueue().length;
  return (
    <span className={`sync-pill ${offline ? 'offline' : ''}`} title={offline ? '离线模式：捕获将暂存本地队列' : '与服务端实时同步'}>
      <span className="status-dot" />
      <span>{offline ? '离线' : compact ? '已同步' : '已同步'}</span>
      {queued > 0 && <span className="sync-queue-count">· {queued} 待传</span>}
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
          <strong>知迹</strong>
          <span>MemoDock</span>
        </div>
      </div>

      <button type="button" className="sidebar-capture-btn" onClick={onQuickCapture}>
        <Icon name="plus" size={15} />
        <span>快速记录</span>
        <kbd className="kbd-chip on-accent">N</kbd>
      </button>

      <div className="sidebar-scroll">
        <div className="sidebar-group">
          <div className="sidebar-label">知识库</div>
          <nav aria-label="知识库">{PRIMARY_NAV.map(renderNavItem)}</nav>
        </div>

        <div className="sidebar-group">
          <div className="sidebar-label">整理与阅读</div>
          <nav aria-label="整理与阅读">{ORGANIZE_NAV.map(renderNavItem)}</nav>
        </div>

        <div className="sidebar-group">
          <div className="sidebar-label">检索与回顾</div>
          <nav aria-label="检索与回顾">{EXPLORE_NAV.map(renderNavItem)}</nav>
        </div>

        <div className="sidebar-group">
          <button
            type="button"
            className="sidebar-label-toggle"
            onClick={() => setShowMore((v) => !v)}
            aria-expanded={showMore}
          >
            <span>配置与扩展</span>
            <Icon name="chevron" size={13} className={showMore ? 'rotated' : ''} />
          </button>
          {showMore && <nav aria-label="配置与扩展">{ADVANCED_NAV.map(renderNavItem)}</nav>}
          {!showMore && (
            <nav aria-label="设置快捷入口">
              {renderNavItem(['settings', '设置', 'settings'])}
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
            aria-label="退出登录"
            title="退出登录"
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
    [[shortcutModifier, 'K'], '打开命令面板与即时搜索'],
    [['N'], '快速记录一条新内容'],
    [['/'], '聚焦全局搜索'],
    [['J', 'K'], '在笔记列表中上下切换'],
    [[shortcutModifier, 'Enter'], '在记录框中立即保存笔记'],
    [[shortcutModifier, 'S'], '在详情编辑模式下保存新版本'],
    [['Esc'], '退出编辑、关闭弹窗或详情抽屉'],
    [['?'], '显示 / 隐藏快捷键列表']
  ];
  return (
    <div
      className="palette-overlay"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="shortcuts-modal" role="dialog" aria-modal="true" aria-label="键盘快捷键">
        <div className="shortcuts-header">
          <div>
            <h3>键盘快捷键</h3>
            <p className="muted small-copy">双手不离键盘，高效捕获与浏览</p>
          </div>
          <button type="button" className="ghost-icon-btn" onClick={onClose} aria-label="关闭快捷键提示">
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
  const [active, setActive] = useState<View>('inbox');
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
        showStatus('当前离线，已显示本地缓存内容');
      } else {
        showStatus(error instanceof Error ? error.message : '内容读取失败，请重试');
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

  const onNavigate = useCallback((view: View) => {
    setActive(view);
    setSelectedId(null);
    setMobileMenuOpen(false);
  }, []);

  const triggerQuickCapture = useCallback(() => {
    setActive('inbox');
    setSelectedId(null);
    setMobileMenuOpen(false);
    setComposerFocusSignal((n) => n + 1);
  }, []);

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
        showStatus(nextVal ? '已加入收藏' : '已取消收藏');
      } catch (error) {
        await loadItems();
        showStatus(error instanceof Error ? error.message : '操作失败');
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
        showStatus(nextArchived ? '已归档' : '已移回 Inbox');
      } catch (error) {
        await loadItems();
        showStatus(error instanceof Error ? error.message : '操作失败');
      }
    },
    [active, loadItems, showStatus]
  );

  const openSearchWithQuery = useCallback((query: string) => {
    setSearchSeed(query);
    setActive('search');
    setSelectedId(null);
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('memodock:search:query', { detail: query })), 0);
  }, []);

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
          theme={theme}
          onThemeChange={setTheme}
          onStatus={showStatus}
          onDeleted={onAccountDeleted}
        />
      );
    }

    const hour = new Date().getHours();
    const greeting = hour < 6 ? '夜深了' : hour < 12 ? '早安' : hour < 18 ? '午安' : '晚上好';

    const titles: Record<string, [string, string]> = {
      inbox: [`${greeting}，${user.displayName}`, ''],
      all: ['全部内容', '你的整个个人知识库，所有未删除记录按时间脉络沉淀于此。'],
      favorites: ['收藏', '反复回看的核心观点、参考资料与精选摘录。'],
      archived: ['归档', '已完成处理但仍保留在全文与 AI 检索中的静默档案。']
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
    active,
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
  const themeTitle = theme === 'dark' ? '深墨模式（点击切换）' : theme === 'light' ? '纸感浅色（点击切换）' : '跟随系统主题（点击切换）';

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="主导航">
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
          <aside className="mobile-drawer" role="dialog" aria-modal="true" aria-label="移动端菜单">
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
            aria-label="打开导航菜单"
          >
            <Icon name="menu" size={19} />
          </button>

          <button
            type="button"
            className="command-trigger"
            onClick={() => setPaletteOpen(true)}
            aria-label="打开命令面板与全局搜索"
          >
            <Icon name="search" size={15} />
            <span>搜索笔记或执行命令…</span>
            <kbd className="kbd-chip">{shortcutModifier} K</kbd>
          </button>

          <div className="header-actions">
            <SyncIndicator offline={offline} compact />
            <button
              type="button"
              className="ghost-icon-btn hide-sm"
              onClick={() => setShortcutsOpen(true)}
              aria-label="查看键盘快捷键"
              title="键盘快捷键 (?)"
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
              aria-label="打开 AI 问答"
            >
              <Icon name="ai" size={15} />
              <span>问 AI</span>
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

      <nav className="mobile-nav" aria-label="移动端底部导航">
        {([
          ['inbox', 'Inbox', 'inbox'],
          ['search', '搜索', 'search'],
          ['ai', 'AI 问答', 'ai'],
          ['reader', '阅读', 'reader']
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
          aria-label="关闭状态提示"
        >
          <span className="toast-dot" />
          <span className="toast-text">{status}</span>
          <Icon name="close" size={14} className="toast-close" />
        </button>
      )}
    </div>
  );
}
