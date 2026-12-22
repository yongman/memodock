import { t, formatNumber } from '../i18n.js';
import { DragEvent, FormEvent, KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { queueCapture, request, shortcutModifier } from '../api.js';
import { captureFields, emptyDraft, updateDraftBody } from '../capture-draft.js';
import { createClientId } from '../client-id.js';
import { VoiceCapture } from '../features.js';
import type { Item } from '../types.js';
import { Icon } from './Icons.js';

const FIRST_URL_RE = /https?:\/\/[^\s<>"']+/i;

export function Composer({
  onSaved,
  onStatus,
  autoFocusSignal = 0
}: {
  onSaved: () => void;
  onStatus: (message: string) => void;
  autoFocusSignal?: number;
}) {
  const [draft, setDraft] = useState(emptyDraft);
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saved' | 'queued' | 'error'>('idle');
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const bodyInputRef = useRef<HTMLTextAreaElement>(null);

  const optionsId = useId();
  const fields = captureFields(draft);
  const { body, sourceUrl, type } = fields;
  const placeholder = t('Jot down an idea, paste a link, or drop a file…');

  useEffect(() => {
    if (autoFocusSignal > 0) {
      window.requestAnimationFrame(() => bodyInputRef.current?.focus());
    }
  }, [autoFocusSignal]);

  useLayoutEffect(() => {
    const el = bodyInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [body, placeholder]);

  const handleBodyKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!event.nativeEvent.isComposing && (event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  };

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(true);
  };

  const handleDragLeave = () => {
    setDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    const dropped = event.dataTransfer.files?.[0];
    if (dropped) setFile(dropped);
  };

  const detectedUrl = !sourceUrl ? body.match(FIRST_URL_RE)?.[0] : null;

  const clearDraft = () => {
    setDraft(emptyDraft);
    setFile(null);
    setExpanded(false);
    onSaved();
    window.requestAnimationFrame(() => bodyInputRef.current?.focus());
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!body.trim() && !file) {
      setSaveState('error');
      onStatus(t('Add text or a file before saving.'));
      bodyInputRef.current?.focus();
      return;
    }
    const payload = file
      ? { ...fields, type: file.type.startsWith('image/') ? 'image' : 'file' }
      : fields;
    setSaving(true);
    setSaveState('idle');
    try {
      const data = await request('/api/v1/items', {
        method: 'POST',
        headers: { 'Idempotency-Key': createClientId() },
        body: JSON.stringify(payload)
      });
      if (file) {
        const form = new FormData();
        form.append('file', file);
        await request(`/api/v1/items/${data.item.id}/attachments`, { method: 'POST', body: form });
      }
      clearDraft();
      setSaveState('saved');
      onStatus(t('Saved to Inbox'));
    } catch (error) {
      if (!navigator.onLine && !file) {
        queueCapture(payload);
        clearDraft();
        setSaveState('queued');
        onStatus(t('Queued offline. Upload will resume when you reconnect.'));
      } else {
        setSaveState('error');
        onStatus(error instanceof Error ? error.message : t('Save failed'));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      className={`composer-card ${saving ? 'is-saving' : ''} ${dragging ? 'is-dragging' : ''}`}
      aria-busy={saving}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <form onSubmit={save} onChange={() => setSaveState('idle')}>
        <div className="composer-prompt">
          <Icon name="chevron-right" size={22} />
          <textarea
            ref={bodyInputRef}
            className="composer-body"
            value={body}
            onChange={(event) => setDraft(updateDraftBody(draft, event.target.value))}
            onKeyDown={handleBodyKeyDown}
            placeholder={placeholder}
            aria-label={t('Note body')}
            rows={1}
          />
        </div>

        {file && (
          <div className="composer-file-pill">
            <Icon name="paperclip" size={14} />
            <span>{file.name}</span>
            <small>{formatNumber(Math.max(1, Math.round(file.size / 1024)))} KB</small>
            <button type="button" onClick={() => setFile(null)} aria-label={t('Remove attachment')}>
              <Icon name="close" size={13} />
            </button>
          </div>
        )}

        <div className="composer-footer">
          <div className="composer-footer-left">
            <label className="icon-tool-btn" title={t('Attach a file or drop it here')}>
              <Icon name="paperclip" size={15} />
              <span>{t('Attach')}</span>
              <input
                type="file"
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                  event.target.value = '';
                }}
              />
            </label>
            <VoiceCapture request={request} onSaved={onSaved} onStatus={onStatus} />
            <button
              type="button"
              className={`icon-tool-btn ${expanded ? 'active' : ''}`}
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              aria-controls={optionsId}
            >
              <span>{expanded ? t('Fewer options') : t('More options')}</span>
              <Icon name="chevron" size={15} />
            </button>
          </div>

          <div className="composer-footer-right">
            <span className={`composer-status-hint ${saveState}`} role="status" aria-live="polite">
              {saving
                ? t('Writing…')
                : saveState === 'saved'
                ? t('Saved')
                : saveState === 'queued'
                ? t('Queued offline')
                : saveState === 'error'
                ? t('Save failed')
                : `${shortcutModifier} + Enter`}
            </span>
            <button type="submit" className="primary-button" disabled={saving}>
              <span>{saving ? t('Saving…') : t('Save note')}</span>
              <Icon name="arrow-up" size={15} />
            </button>
          </div>
        </div>

        <div id={optionsId} className="composer-meta-bar" hidden={!expanded}>
          <input
            className="composer-title"
            value={draft.title}
            onChange={(event) => setDraft({ ...draft, title: event.target.value })}
            placeholder={t('Title (optional)')}
            aria-label={t('Note title')}
          />
          <div className="composer-pills">
            <div className="segmented-mini" role="group" aria-label={t('Item type')}>
              {([['note', t('Note')], ['link', t('Link')], ['clip', t('Clip')]] as const).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  className={type === val ? 'seg-btn active' : 'seg-btn'}
                  aria-pressed={type === val}
                  onClick={() => setDraft({ ...draft, selectedType: val })}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <select
              className="compact-select"
              value={draft.contentFormat}
              onChange={(event) => setDraft({ ...draft, contentFormat: event.target.value })}
              aria-label={t('Format')}
            >
              <option value="markdown">Markdown</option>
              <option value="plain">{t('Plain text')}</option>
              <option value="code">{t('Code')}</option>
            </select>

            <select
              className="compact-select"
              value={draft.privacyClass ?? ''}
              onChange={(event) => {
                const privacyClass = (event.target.value || undefined) as Item['privacyClass'];
                setDraft({ ...draft, privacyClass });
              }}
              aria-label={t('Privacy')}
            >
              <option value="">{t('Account default')}</option>
              <option value="standard">{t('Apply account policy')}</option>
              <option value="sensitive">{t('Sensitive content')}</option>
              <option value="local_only">{t('Process locally only')}</option>
            </select>
          </div>

          <div className="composer-source-row">
            <span className="composer-source-icon"><Icon name="link" size={14} /></span>
            <input
              value={sourceUrl ?? ''}
              onChange={(event) => setDraft({ ...draft, customSource: event.target.value })}
              onInvalid={(event) => {
                if (!expanded) {
                  event.preventDefault();
                  onStatus(t('Open More options and check the source URL.'));
                }
              }}
              placeholder={t('Source URL (optional)')}
              type="url"
              aria-label={t('Source URL')}
            />
          </div>
          {detectedUrl && (
            <div className="composer-url-hint">
              <Icon name="link" size={13} />
              <span>{t('Link detected')}</span>
              <button
                type="button"
                className="text-chip-action"
                onClick={() => setDraft({ ...draft, customSource: detectedUrl, selectedType: 'link' })}
              >
                {t('Use as source URL')}
              </button>
            </div>
          )}
        </div>
      </form>
      {dragging && (
        <div className="composer-drop-mask">
          <Icon name="paperclip" size={22} />
          <span>{t('Drop to attach this file to the note')}</span>
        </div>
      )}
    </section>
  );
}
