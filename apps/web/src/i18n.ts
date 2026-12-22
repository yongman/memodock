import { useSyncExternalStore } from 'react';
import { chinese } from './messages.js';

export type Locale = 'en' | 'zh-CN';
export type Message = keyof typeof chinese;
const preference = 'memodock-language';
const listeners = new Set<() => void>();

export function resolveLocale(saved: unknown, browser: string): Locale {
  if (saved === 'zh-CN' || saved === 'en') return saved;
  return /^zh(?:-|$)/i.test(browser) ? 'zh-CN' : 'en';
}

function initialLocale() {
  let saved;
  try {
    saved = localStorage.getItem(preference);
  } catch {
    // Storage may be blocked in private browsing.
  }
  return resolveLocale(saved, globalThis.navigator?.language ?? 'en');
}

// The root subscribes for the entire tree. Async callbacks use the same
// live locale without making data fetching or queue effects depend on it.
export let locale = initialLocale();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLocale() {
  return useSyncExternalStore(subscribe, () => locale);
}

export function setLocale(next: Locale) {
  locale = resolveLocale(next, 'en');
  try {
    localStorage.setItem(preference, locale);
  } catch {
    // Keep the selection for this session.
  }
  updateDocument();
  listeners.forEach(listener => listener());
}

export function updateDocument() {
  document.documentElement.lang = locale;
  document.title = t('MemoDock');
  document.querySelector('meta[name="description"]')?.setAttribute('content', t('Your personal knowledge base'));
  document.querySelector('link[rel="manifest"]')?.setAttribute('href',
    locale === 'zh-CN' ? '/manifest.webmanifest' : '/manifest.en.webmanifest');
}

export function formatNumber(value: number) {
  return value.toLocaleString(locale);
}

// English source messages double as readable fallbacks. Only interpolate the
// template itself, never re-interpret placeholders in names or note titles.
export function t(source: Message, values?: Record<string, string | number>): string {
  const text = locale === 'zh-CN' && Object.hasOwn(chinese, source) ? chinese[source] || source : source;
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (_, name) => {
    const value = values[name];
    return typeof value === 'number' ? formatNumber(value) : value ?? '';
  });
}

export function itemCount(count: number) {
  return t(count === 1 ? '{count} item' : '{count} items', { count });
}

export function matchCount(count: number) {
  return t(count === 1 ? '{count} match' : '{count} matches', { count });
}

export function providerLabel(provider: string) {
  switch (provider) {
    case 'local': return t('Local');
    case 'local-fallback': return t('Local fallback');
    case 'none': return t('Local evidence');
    case 'custom': return t('Custom');
    case 'openai-compatible': return t('OpenAI-compatible');
    case 'anthropic': return 'Anthropic';
    case 'ollama': return 'Ollama';
    default: return provider;
  }
}

const errors: Record<string, Message> = {
  invalid_credentials: 'Incorrect email or password.',
  email_taken: 'An account with this email already exists.',
  account_confirmation_failed: 'Check your password and confirmation email.',
  validation_error: 'Check the fields and try again.',
  item_conflict: 'This item changed. Reload it and try again.',
  organization_suggestion_conflict: 'This item changed. Reload it and try again.',
  share_not_found: 'This link has expired',
  unsafe_provider_url: 'Check the provider URL and allowed hosts.',
  provider_error: 'The model provider is unavailable.',
  invalid_import: 'Choose a valid MemoDock backup.',
  import_too_large: 'Import up to 2,000 items at a time.',
  file_too_large: 'Choose a file up to 25 MB.',
  csrf_invalid: 'Refresh the page and sign in again.',
  session_required: 'Refresh the page and sign in again.'
};

export class RequestError extends Error {
  readonly source: Message;

  constructor(source: Message) {
    super(t(source));
    this.source = source;
  }
}

const providerUrlErrors: Record<string, Message> = {
  endpoint_required: 'Enter the endpoint URL for this provider.',
  https_required: 'This provider requires HTTPS for this address.',
  lan_endpoint: 'This LAN address is not allowed. Ask the administrator to add its IP and port to OPENAI_COMPATIBLE_LAN_ENDPOINTS.',
  ollama_host: 'Ask the administrator to check OLLAMA_ALLOWED_HOSTS for this host.',
  private_address: 'This private address is blocked. For a compatible LAN service, use an approved private IPv4 address and port.',
  dns_failed: 'The server could not resolve the provider hostname.',
  invalid_url: 'Enter an HTTP or HTTPS base URL without credentials, query or fragment.'
};

export function requestError(status: number, code?: string, reason?: string): RequestError {
  if (code === 'unsafe_provider_url' && reason && Object.hasOwn(providerUrlErrors, reason)) {
    return new RequestError(providerUrlErrors[reason]);
  }
  if (code && Object.hasOwn(errors, code)) return new RequestError(errors[code]);
  switch (status) {
    case 0: return new RequestError('Cannot reach the server. Check your connection.');
    case 401: return new RequestError('Refresh the page and sign in again.');
    case 403: return new RequestError('Access denied.');
    case 404: return new RequestError('This resource is unavailable.');
    case 413: return new RequestError('The upload is too large.');
    case 429: return new RequestError('Too many requests. Try again later.');
    default: return new RequestError(status >= 500 ? 'Server error. Try again later.' : 'Request failed');
  }
}
