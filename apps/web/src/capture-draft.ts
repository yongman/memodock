import type { Item } from './types.js';

export type CaptureDraft = {
  title: string;
  body: string;
  contentFormat: string;
  privacyClass?: Item['privacyClass'];
  selectedType?: Item['type'];
  detectedSource?: string;
  customSource?: string;
};

export const emptyDraft: CaptureDraft = { title: '', body: '', contentFormat: 'markdown' };

export function updateDraftBody(draft: CaptureDraft, body: string): CaptureDraft {
  const text = body.trim();
  let detectedSource = draft.detectedSource;
  if (/^https?:\/\/\S+$/i.test(text)) {
    detectedSource = text;
  } else if (detectedSource && !body.match(/https?:\/\/[^\s<>"']+/gi)?.includes(detectedSource)) {
    detectedSource = undefined;
  }
  return { ...draft, body, detectedSource };
}

export function captureFields(draft: CaptureDraft) {
  // An explicitly cleared source stays empty even if the body still contains the link.
  const sourceUrl = draft.customSource?.trim() ?? draft.detectedSource;
  return {
    title: draft.title.trim(),
    body: draft.body,
    type: draft.selectedType ?? (draft.detectedSource ? 'link' : 'note'),
    contentFormat: draft.contentFormat,
    ...(draft.privacyClass ? { privacyClass: draft.privacyClass } : {}),
    ...(sourceUrl ? { sourceUrl } : {})
  };
}
