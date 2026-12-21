import { KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { formatRelativeDate, request, shortcutModifier, typeLabel } from '../api.js';
import type { Item, ThemeMode, View } from '../types.js';
import { Icon, IconName, itemTypeIcon } from './Icons.js';

type CommandEntry = {
  id: string;
  group: '内容匹配' | '快速跳转' | '快捷操作';
  label: string;
  subtitle?: string;
  icon: IconName;
  shortcut?: string;
  run: () => void;
};

const NAV_COMMANDS: Array<{ view: View; label: string; subtitle: string; icon: IconName; keywords: string }> = [
  { view: 'inbox', label: 'Inbox · 快速捕获', subtitle: '查看新捕获的内容并快速记录', icon: 'inbox', keywords: 'inbox 收件箱 捕获 首页' },
  { view: 'all', label: '全部内容', subtitle: '浏览所有未删除的知识条目', icon: 'library', keywords: 'all 全部 知识库' },
  { view: 'favorites', label: '收藏', subtitle: '反复回看的精选内容', icon: 'star', keywords: 'favorites 收藏 星标' },
  { view: 'archived', label: '归档', subtitle: '已整理归档的内容', icon: 'archive', keywords: 'archived 归档' },
  { view: 'reader', label: '阅读队列', subtitle: '稍后阅读、进度与高亮批注', icon: 'reader', keywords: 'reader 阅读 队列' },
  { view: 'collections', label: '集合', subtitle: '按主题整理的集合目录', icon: 'collection', keywords: 'collections 集合 文件夹' },
  { view: 'tags', label: '标签', subtitle: '轻量标签索引', icon: 'tag', keywords: 'tags 标签' },
  { view: 'smartViews', label: '智能视图', subtitle: '动态保存的检索条件', icon: 'spark', keywords: 'smart views 智能视图 筛选' },
  { view: 'discover', label: '知识发现', subtitle: '主题云、标签分布与时间线', icon: 'discover', keywords: 'discover 发现 时间线 主题' },
  { view: 'review', label: '复习队列', subtitle: '回看收藏与高亮片段', icon: 'review', keywords: 'review 复习 回顾' },
  { view: 'search', label: '全局混合搜索', subtitle: '全文 + 向量语义检索', icon: 'search', keywords: 'search 搜索 查找' },
  { view: 'ai', label: 'AI 知识问答', subtitle: '基于个人知识库证据的带引用回答', icon: 'ai', keywords: 'ai ask 问答 对话' },
  { view: 'memories', label: 'Agent 记忆', subtitle: '搜索和管理 Agent 记忆', icon: 'message', keywords: 'agent memory mcp 记忆' },
  { view: 'evaluations', label: 'AI 评测', subtitle: '个人问题集与 Recall/引用指标', icon: 'eval', keywords: 'evaluations 评测' },
  { view: 'templates', label: '站点模板', subtitle: '网页来源元数据抽取规则', icon: 'template', keywords: 'templates 站点 模板' },
  { view: 'settings', label: '设置', subtitle: 'AI 模型、隐私范围、Token 与备份', icon: 'settings', keywords: 'settings 设置 隐私 导出' }
];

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

  const commands = useMemo<CommandEntry[]>(() => {
    const trimmed = query.trim().toLowerCase();
    const list: CommandEntry[] = [];

    if (trimmed) {
      list.push({
        id: 'full-search',
        group: '快捷操作',
        label: `在全文与向量中搜索 “${query.trim()}”`,
        subtitle: '打开完整搜索页并筛选结果',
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
        group: '内容匹配',
        label: item.title || '未命名笔记',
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
        group: '快捷操作',
        label: '新建快速记录',
        subtitle: '跳转到 Inbox 并聚焦输入框',
        icon: 'plus',
        shortcut: 'N',
        run: () => {
          onClose();
          onQuickCapture();
        }
      },
      {
        id: 'action-theme',
        group: '快捷操作',
        label: `切换外观主题（当前：${theme === 'dark' ? '深墨' : theme === 'light' ? '温润纸感' : '跟随系统'}）`,
        subtitle: '在浅色纸感、深色墨韵与跟随系统之间切换',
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

    for (const nav of NAV_COMMANDS) {
      if (
        !trimmed ||
        nav.label.toLowerCase().includes(trimmed) ||
        nav.keywords.toLowerCase().includes(trimmed) ||
        nav.subtitle.toLowerCase().includes(trimmed)
      ) {
        list.push({
          id: `nav-${nav.view}`,
          group: '快速跳转',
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
  }, [query, results, theme, onClose, onNavigate, onOpenItem, onQuickCapture, onCycleTheme, onSearchPage]);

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
        aria-label="命令面板与快速搜索"
        onKeyDown={handleKeyDown}
      >
        <div className="palette-input-row">
          <Icon name="search" size={18} className="palette-search-icon" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索笔记、跳转页面或执行操作…"
            aria-label="搜索命令或笔记"
          />
          {searching && <span className="palette-spinner" aria-label="搜索中" />}
          <kbd className="kbd-chip">Esc</kbd>
        </div>

        <div className="palette-list" role="listbox">
          {commands.length === 0 ? (
            <div className="palette-empty">没有匹配的命令或笔记</div>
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
          <span><kbd className="kbd-chip">↑</kbd> <kbd className="kbd-chip">↓</kbd> 选择</span>
          <span><kbd className="kbd-chip">Enter</kbd> 打开</span>
          <span><kbd className="kbd-chip">{shortcutModifier} K</kbd> 随时唤起</span>
        </div>
      </div>
    </div>
  );
}
