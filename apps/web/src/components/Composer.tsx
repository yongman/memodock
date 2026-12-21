import { DragEvent, FormEvent, KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { queueCapture, request, shortcutModifier } from '../api.js';
import { createClientId } from '../client-id.js';
import { VoiceCapture } from '../features.js';
import type { Item } from '../types.js';
import { Icon } from './Icons.js';

const URL_ONLY_RE = /^https?:\/\/[^\s]+$/i;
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
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [selectedType, setSelectedType] = useState<Item['type'] | null>(null);
  const [format, setFormat] = useState('markdown');
  const [customSource, setCustomSource] = useState<string | null>(null);
  const [privacyClass, setPrivacyClass] = useState<Item['privacyClass']>('standard');
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saved' | 'queued' | 'error'>('idle');
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const bodyInputRef = useRef<HTMLTextAreaElement>(null);

  const optionsId = useId();
  const trimmedBody = body.trim();
  const link = URL_ONLY_RE.test(trimmedBody) ? trimmedBody : '';
  const sourceUrl = customSource ?? link;
  const type = selectedType ?? (link ? 'link' : 'note');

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
  }, [body]);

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
    setTitle('');
    setBody('');
    setCustomSource(null);
    setSelectedType(null);
    setFile(null);
    setExpanded(false);
    onSaved();
    window.requestAnimationFrame(() => bodyInputRef.current?.focus());
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!trimmedBody && !file) {
      setSaveState('error');
      onStatus('写点内容或拖入附件后再保存');
      bodyInputRef.current?.focus();
      return;
    }
    const payload = {
      title: title.trim(),
      body,
      type: file ? (file.type.startsWith('image/') ? 'image' : 'file') : type,
      contentFormat: format,
      privacyClass,
      ...(sourceUrl.trim() ? { sourceUrl: sourceUrl.trim() } : {})
    };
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
      onStatus('已保存到 Inbox');
    } catch (error) {
      if (!navigator.onLine && !file) {
        queueCapture(payload);
        clearDraft();
        setSaveState('queued');
        onStatus('已进入离线队列，恢复网络后自动上传');
      } else {
        setSaveState('error');
        onStatus(error instanceof Error ? error.message : '保存失败');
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
            onChange={(event) => setBody(event.target.value)}
            onKeyDown={handleBodyKeyDown}
            placeholder="记下灵感、粘贴链接或拖入文件…"
            aria-label="记录正文"
            rows={1}
          />
        </div>

        {file && (
          <div className="composer-file-pill">
            <Icon name="paperclip" size={14} />
            <span>{file.name}</span>
            <small>{Math.max(1, Math.round(file.size / 1024))} KB</small>
            <button type="button" onClick={() => setFile(null)} aria-label="移除附件">
              <Icon name="close" size={13} />
            </button>
          </div>
        )}

        <div className="composer-footer">
          <div className="composer-footer-left">
            <label className="icon-tool-btn" title="添加附件（或直接拖拽到卡片）">
              <Icon name="paperclip" size={15} />
              <span>附件</span>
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
              <span>{expanded ? '收起选项' : '更多选项'}</span>
              <Icon name="chevron" size={15} />
            </button>
          </div>

          <div className="composer-footer-right">
            <span className={`composer-status-hint ${saveState}`} role="status" aria-live="polite">
              {saving
                ? '正在写入…'
                : saveState === 'saved'
                ? '已保存'
                : saveState === 'queued'
                ? '已入离线队列'
                : saveState === 'error'
                ? '保存失败'
                : `${shortcutModifier} + Enter`}
            </span>
            <button type="submit" className="primary-button" disabled={saving}>
              <span>{saving ? '保存中…' : '保存笔记'}</span>
              <Icon name="arrow-up" size={15} />
            </button>
          </div>
        </div>

        <div id={optionsId} className="composer-meta-bar" hidden={!expanded}>
          <input
            className="composer-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="标题（可选）"
            aria-label="笔记标题"
          />
          <div className="composer-pills">
            <div className="segmented-mini" role="group" aria-label="内容类型">
              {([['note', '笔记'], ['link', '链接'], ['clip', '剪藏']] as const).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  className={type === val ? 'seg-btn active' : 'seg-btn'}
                  aria-pressed={type === val}
                  onClick={() => setSelectedType(val)}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <select
              className="compact-select"
              value={format}
              onChange={(event) => setFormat(event.target.value)}
              aria-label="内容格式"
            >
              <option value="markdown">Markdown</option>
              <option value="plain">纯文本</option>
              <option value="code">代码</option>
            </select>

            <select
              className="compact-select"
              value={privacyClass}
              onChange={(event) => setPrivacyClass(event.target.value as Item['privacyClass'])}
              aria-label="隐私范围"
            >
              <option value="standard">按策略处理</option>
              <option value="sensitive">敏感内容</option>
              <option value="local_only">仅本机处理</option>
            </select>
          </div>

          <div className="composer-source-row">
            <span className="composer-source-icon"><Icon name="link" size={14} /></span>
            <input
              value={sourceUrl}
              onChange={(event) => setCustomSource(event.target.value)}
              onInvalid={(event) => {
                if (!expanded) {
                  event.preventDefault();
                  onStatus('请展开更多选项，检查来源 URL');
                }
              }}
              placeholder="来源 URL（可选，便于溯源）"
              type="url"
              aria-label="来源 URL"
            />
          </div>
          {detectedUrl && (
            <div className="composer-url-hint">
              <Icon name="link" size={13} />
              <span>检测到链接</span>
              <button
                type="button"
                className="text-chip-action"
                onClick={() => {
                  setCustomSource(detectedUrl);
                  setSelectedType('link');
                }}
              >
                设为来源 URL
              </button>
            </div>
          )}
        </div>
      </form>
      {dragging && (
        <div className="composer-drop-mask">
          <Icon name="paperclip" size={22} />
          <span>松开即可作为附件保存到本条笔记</span>
        </div>
      )}
    </section>
  );
}
