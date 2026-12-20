import { createHash } from 'node:crypto';

export type SiteTemplateRules = {
  title?: string;
  author?: string;
  publishedAt?: string;
  selection?: string;
  metadata?: Record<string, string>;
};

export type SiteTemplateInput = {
  html: string;
  selection?: string;
  metadata?: Record<string, string>;
};

function decodeHtml(value: string) {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_match, code: string) => String.fromCodePoint(Number.parseInt(code, 16)));
}

export function cleanExtractedText(value: string) {
  return decodeHtml(
    value
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  ).replace(/\s+/g, ' ').trim();
}

function attributeValue(attributes: string, attributeName: string) {
  const match = attributes.match(new RegExp(`${attributeName}\\s*=\\s*["']([^"']+)["']`, 'i'));
  return match?.[1] ?? '';
}

function selectorValue(html: string, selector: string, selection: string, metadata: Record<string, string>) {
  const normalized = selector.trim();
  if (!normalized) return '';
  if (normalized === 'selection') return selection;
  if (normalized.startsWith('metadata.')) return metadata[normalized.slice('metadata.'.length)] ?? '';
  if (normalized === 'title') {
    const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    return match ? cleanExtractedText(match[1]) : '';
  }
  if (normalized === 'selection') return selection;

  const metaMatch = normalized.match(/^meta\[(?:name|property)=["']?([^"'\]]+)["']?\]$/i);
  if (metaMatch) {
    const key = metaMatch[1];
    const tag = html.match(new RegExp(`<meta\\b[^>]*(?:name|property)\\s*=\\s*["']${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*>`, 'i'));
    return tag ? decodeHtml(attributeValue(tag[0], 'content')).trim() : '';
  }

  const tagName = normalized.match(/^[a-z][a-z0-9-]*$/i)?.[0];
  if (!tagName) return '';
  const tag = html.match(new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i'));
  return tag ? cleanExtractedText(tag[1]) : '';
}

export function applySiteTemplate(rules: SiteTemplateRules, input: SiteTemplateInput) {
  const metadata = input.metadata ?? {};
  const selection = input.selection?.trim() ?? '';
  const extractedMetadata = Object.fromEntries(
    Object.entries(rules.metadata ?? {}).map(([key, selector]) => [key, selectorValue(input.html, selector, selection, metadata)])
  );
  return {
    title: selectorValue(input.html, rules.title ?? 'title', selection, metadata),
    author: selectorValue(input.html, rules.author ?? '', selection, metadata),
    publishedAt: selectorValue(input.html, rules.publishedAt ?? '', selection, metadata),
    selection: selectorValue(input.html, rules.selection ?? 'selection', selection, metadata),
    metadata: { ...metadata, ...extractedMetadata }
  };
}

export function contentHash(content: string) {
  return createHash('sha256').update(content).digest('hex');
}

export function splitMediaText(text: string, pages?: string[]) {
  const normalizedPages = pages?.map((page) => page.trim()).filter(Boolean);
  if (normalizedPages?.length) return normalizedPages;
  return text
    .split(/\f|\n\s*---\s*page\s+\d+\s*---\s*\n/gi)
    .map((page) => page.trim())
    .filter(Boolean);
}

export function templateMatchesDomain(pattern: string, domain: string) {
  const normalizedPattern = pattern.trim().toLowerCase();
  const normalizedDomain = domain.trim().toLowerCase();
  if (normalizedPattern === normalizedDomain) return true;
  if (normalizedPattern.startsWith('*.')) return normalizedDomain.endsWith(normalizedPattern.slice(1));
  return false;
}
