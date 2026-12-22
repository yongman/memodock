import { t, locale, requestError } from './i18n.js';
import { createClientId } from './client-id.js';
import type { Item, ThemeMode } from './types.js';

export const apiBase = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000';

export const shortcutModifier = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

const queueKey = 'memodock-offline-queue';
const recentKey = 'memodock-recent-cache';
const themeKey = 'memodock-theme-mode';
const recentSearchKey = 'memodock-recent-searches';
const layoutKey = 'memodock-library-layout';

let csrfToken = '';

export async function request(path: string, options: RequestInit = {}) {
  const isForm = options.body instanceof FormData;
  const headers = new Headers(options.headers);
  if (options.body != null && !isForm && !headers.has('content-type')) headers.set('content-type', 'application/json');
  if (options.method && !['GET', 'HEAD', 'OPTIONS'].includes(options.method.toUpperCase()) && csrfToken) {
    headers.set('x-csrf-token', csrfToken);
  }
  let response: Response;
  try {
    response = await fetch(`${apiBase}${path}`, { ...options, credentials: 'include', headers });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw requestError(0);
  }
  const data = response.status === 204 ? null : await response.json().catch(() => {
    throw requestError(response.status);
  });
  if (data?.csrfToken) csrfToken = data.csrfToken;
  if (!response.ok) throw requestError(response.status, data?.error?.code, data?.error?.details?.reason);
  return data;
}

export type QueuedEvent = {
  clientEventId: string;
  entityType: 'item';
  operation: 'create';
  payload: Record<string, unknown>;
};

export function loadQueue(): QueuedEvent[] {
  try {
    return JSON.parse(localStorage.getItem(queueKey) ?? '[]');
  } catch {
    return [];
  }
}

export function saveQueue(queue: QueuedEvent[]) {
  localStorage.setItem(queueKey, JSON.stringify(queue));
}

export function queueCapture(payload: Record<string, unknown>) {
  const queue = loadQueue();
  queue.push({ clientEventId: createClientId(), entityType: 'item', operation: 'create', payload });
  saveQueue(queue);
}

export async function flushQueue() {
  const queue = loadQueue();
  if (!queue.length || !navigator.onLine) return;
  try {
    const result = await request('/api/v1/sync/push', { method: 'POST', body: JSON.stringify({ events: queue }) });
    const failed = new Set((result.failed ?? []).map((entry: { clientEventId: string }) => entry.clientEventId));
    saveQueue(queue.filter((entry) => failed.has(entry.clientEventId)));
  } catch {
    // Keep queue local until connectivity recovers.
  }
}

export function cacheItems(items: Item[]) {
  try {
    localStorage.setItem(recentKey, JSON.stringify(items.slice(0, 24)));
  } catch {
    // Ignore storage quota errors.
  }
}

export function cachedItems(): Item[] {
  try {
    return JSON.parse(localStorage.getItem(recentKey) ?? '[]') as Item[];
  } catch {
    return [];
  }
}

export function loadThemeMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(themeKey);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // Ignore storage errors.
  }
  return 'system';
}

export function saveThemeMode(mode: ThemeMode) {
  try {
    localStorage.setItem(themeKey, mode);
  } catch {
    // Ignore storage errors.
  }
}

export function applyTheme(mode: ThemeMode) {
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const resolved = mode === 'system' ? (prefersDark ? 'dark' : 'light') : mode;
  document.documentElement.dataset.theme = resolved;
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', resolved === 'dark' ? '#101620' : '#F4F7FA');
}

export function loadRecentSearches(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(recentSearchKey) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string').slice(0, 8) : [];
  } catch {
    return [];
  }
}

export function pushRecentSearch(term: string): string[] {
  const clean = term.trim();
  if (!clean) return loadRecentSearches();
  const next = [clean, ...loadRecentSearches().filter((v) => v !== clean)].slice(0, 8);
  try {
    localStorage.setItem(recentSearchKey, JSON.stringify(next));
  } catch {
    // Ignore storage errors.
  }
  return next;
}

export function loadLibraryLayout(): 'grid' | 'list' {
  try {
    return localStorage.getItem(layoutKey) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

export function saveLibraryLayout(layout: 'grid' | 'list') {
  try {
    localStorage.setItem(layoutKey, layout);
  } catch {
    // Ignore storage errors.
  }
}

const relativeDates = {
  en: new Intl.RelativeTimeFormat('en'),
  'zh-CN': new Intl.RelativeTimeFormat('zh-CN')
};

export function formatRelativeDate(iso: string, context: 'standalone' | 'updated' = 'standalone'): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diffMin = Math.floor((Date.now() - date.getTime()) / 60_000);
  if (diffMin < 1) return context === 'updated' ? t('Updated just now') : t('Just now');
  const time = formatElapsedTime(date, diffMin);
  return context === 'updated' ? t('Updated {time}', { time }) : time;
}

function formatElapsedTime(date: Date, diffMin: number) {
  const relative = relativeDates[locale];
  if (diffMin < 60) return relative.format(-diffMin, 'minute');
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return relative.format(-diffHour, 'hour');
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return relative.format(-diffDay, 'day');
  return date.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}

export function typeLabel(type: string): string {
  switch (type) {
    case 'link': return t('Link');
    case 'clip': return t('Clip');
    case 'image': return t('Image');
    case 'file': return t('File');
    default: return t('Note');
  }
}

export function privacyLabel(privacyClass?: string): string {
  switch (privacyClass) {
    case 'local_only': return t('Local only');
    case 'sensitive': return t('Sensitive');
    default: return t('Use policy');
  }
}
