import { t, useLocale } from '../i18n.js';
import { KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { formatRelativeDate, request, shortcutModifier, typeLabel } from '../api.js';
import type { Item, ThemeMode, View } from '../types.js';
import { Icon, IconName, itemTypeIcon } from './Icons.js';

type CommandEntry = {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  icon: IconName;
  shortcut?: string;
  run: () => void;
};

export function CommandPalette({
  open,
  onClose,
  onNavigate,
  onOpenItem,
  onQuickCapture,
  theme,
  onCycleTheme,
  onSearchPage
}: {
  open: boolean;
  onClose: () => void;
  onNavigate: (view: View) => void;
  onOpenItem: (id: string) => void;
  onQuickCapture: () => void;
  theme: ThemeMode;
  onCycleTheme: () => void;
  onSearchPage: (query: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Item[]>([]);
  const [searching, setSearching] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setResults([]);
      setActiveIndex(0);
      return;
    }
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const data = await request(`/api/v1/search?q=${encodeURIComponent(trimmed)}&view=all&limit=6`, {
          signal: controller.signal
        });
        setResults(data.items ?? []);
      } catch {
        if (!controller.signal.aborted) setResults([]);
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query]);

  const locale = useLocale();
  const commands = useMemo<CommandEntry[]>(() => {
    const trimmed = query.trim().toLowerCase();
    const list: CommandEntry[] = [];

    if (trimmed) {
      list.push({
        id: 'full-search',
        group: t('Quick actions'),
        label: t('Search text and vectors for “{query}”', { query: query.trim() }),
        subtitle: t('Open search and filter the results'),
        icon: 'search',
        shortcut: 'Enter',
        run: () => {
          onClose();
          onSearchPage(query.trim());
        }
      });
    }

    for (const item of results) {
      list.push({
        id: `item-${item.id}`,
        group: t('Matching notes'),
        label: item.title || t('Untitled note'),
        subtitle: `${typeLabel(item.type)} · ${formatRelativeDate(item.updatedAt)}${item.sourceDomain ? ` · ${item.sourceDomain}` : ''}`,
        icon: itemTypeIcon(item.type),
        run: () => {
          onClose();
          onOpenItem(item.id);
        }
      });
    }

    const actions: CommandEntry[] = [
      {
        id: 'action-capture',
        group: t('Quick actions'),
        label: t('Capture a note'),
        subtitle: t('Open the Inbox and focus the composer'),
        icon: 'plus',
        shortcut: 'N',
        run: () => {
          onClose();
          onQuickCapture();
        }
      },
      {
        id: 'action-theme',
        group: t('Quick actions'),
        label: t('Switch theme (current: {theme})', { theme: theme === 'dark' ? t('Ink') : theme === 'light' ? t('Light paper') : t('System') }),
        subtitle: t('Cycle through light, dark, and system themes'),
        icon: theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'monitor',
        run: () => {
          onCycleTheme();
          onClose();
        }
      }
    ];

    for (const action of actions) {
      if (!trimmed || action.label.toLowerCase().includes(trimmed) || (action.subtitle?.toLowerCase().includes(trimmed) ?? false)) {
        list.push(action);
      }
    }

    const NAV_COMMANDS: Array<{ view: View; label: string; subtitle: string; icon: IconName; keywords: string }> = [
      { view: 'inbox', label: t('Inbox · Quick capture'), subtitle: t('View recent captures and jot down notes'), icon: 'inbox', keywords: 'inbox 收件箱 捕获 首页' },
      { view: 'all', label: t('All items'), subtitle: t('Browse all items in your library'), icon: 'library', keywords: 'all 全部 知识库' },
      { view: 'favorites', label: t('Favorites'), subtitle: t('Revisit your favorite items'), icon: 'star', keywords: 'favorites 收藏 星标' },
      { view: 'archived', label: t('Archive'), subtitle: t('Browse archived items'), icon: 'archive', keywords: 'archived 归档' },
      { view: 'reader', label: t('Reading queue'), subtitle: t('Read later, track progress, and highlight passages'), icon: 'reader', keywords: 'reader 阅读 队列' },
      { view: 'collections', label: t('Collections'), subtitle: t('Organize collections by topic'), icon: 'collection', keywords: 'collections 集合 文件夹' },
      { view: 'tags', label: t('Tags'), subtitle: t('Browse the tag index'), icon: 'tag', keywords: 'tags 标签' },
      { view: 'smartViews', label: t('Smart views'), subtitle: t('Save dynamic search filters'), icon: 'spark', keywords: 'smart views 智能视图 筛选' },
      { view: 'discover', label: t('Discover'), subtitle: t('Explore topics, tags, and your timeline'), icon: 'discover', keywords: 'discover 发现 时间线 主题' },
      { view: 'review', label: t('Review queue'), subtitle: t('Revisit favorites and highlights'), icon: 'review', keywords: 'review 复习 回顾' },
      { view: 'search', label: t('Search the entire library'), subtitle: t('Full-text and vector search'), icon: 'search', keywords: 'search 搜索 查找' },
      { view: 'ai', label: t('Ask your library'), subtitle: t('Get answers with citations from your library'), icon: 'ai', keywords: 'ai ask 问答 对话' },
      { view: 'memories', label: t('Agent memories'), subtitle: t('Search and manage agent memories'), icon: 'message', keywords: 'agent memory mcp 记忆' },
      { view: 'evaluations', label: t('AI evaluations'), subtitle: t('Measure recall and citation accuracy with your questions'), icon: 'eval', keywords: 'evaluations 评测' },
      { view: 'templates', label: t('Site templates'), subtitle: t('Set rules for extracting page metadata'), icon: 'template', keywords: 'templates 站点 模板' },
      { view: 'settings', label: t('Settings'), subtitle: t('AI models, privacy, tokens, and backups'), icon: 'settings', keywords: 'settings 设置 隐私 导出' }
    ];

for (const nav of NAV_COMMANDS) {
      if (
        !trimmed ||
        nav.label.toLowerCase().includes(trimmed) ||
        nav.keywords.toLowerCase().includes(trimmed) ||
        nav.subtitle.toLowerCase().includes(trimmed)
      ) {
        list.push({
          id: `nav-${nav.view}`,
          group: t('Go to'),
          label: nav.label,
          subtitle: nav.subtitle,
          icon: nav.icon,
          run: () => {
            onClose();
            onNavigate(nav.view);
          }
        });
      }
    }

    return list;
  }, [locale, query, results, theme, onClose, onNavigate, onOpenItem, onQuickCapture, onCycleTheme, onSearchPage]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, results.length]);

  if (!open) return null;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((idx) => (commands.length ? (idx + 1) % commands.length : 0));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((idx) => (commands.length ? (idx - 1 + commands.length) % commands.length : 0));
    } else if (event.key === 'Enter' && commands[activeIndex]) {
      event.preventDefault();
      commands[activeIndex].run();
    }
  };

  let lastGroup = '';

  return (
    <div
      className="palette-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="palette-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('Command palette and quick search')}
        onKeyDown={handleKeyDown}
      >
        <div className="palette-input-row">
          <Icon name="search" size={18} className="palette-search-icon" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('Search notes, go to a page, or run an action…')}
            aria-label={t('Search commands or notes')}
          />
          {searching && <span className="palette-spinner" aria-label={t('Searching')} />}
          <kbd className="kbd-chip">Esc</kbd>
        </div>

        <div className="palette-list" role="listbox">
          {commands.length === 0 ? (
            <div className="palette-empty">{t('No matching commands or notes')}</div>
          ) : (
            commands.map((entry, idx) => {
              const showGroup = entry.group !== lastGroup;
              lastGroup = entry.group;
              return (
                <div key={entry.id}>
                  {showGroup && <div className="palette-group">{entry.group}</div>}
                  <button
                    type="button"
                    role="option"
                    aria-selected={idx === activeIndex}
                    className={idx === activeIndex ? 'palette-item active' : 'palette-item'}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={entry.run}
                  >
                    <span className="palette-item-icon">
                      <Icon name={entry.icon} size={16} />
                    </span>
                    <span className="palette-item-text">
                      <strong>{entry.label}</strong>
                      {entry.subtitle && <small>{entry.subtitle}</small>}
                    </span>
                    {entry.shortcut && <kbd className="kbd-chip">{entry.shortcut}</kbd>}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="palette-footer">
          <span><kbd className="kbd-chip">↑</kbd> <kbd className="kbd-chip">↓</kbd> {t('Select')}</span>
          <span><kbd className="kbd-chip">Enter</kbd> {t('Open')}</span>
          <span><kbd className="kbd-chip">{shortcutModifier} K</kbd> {t('Open anytime')}</span>
        </div>
      </div>
    </div>
  );
}
