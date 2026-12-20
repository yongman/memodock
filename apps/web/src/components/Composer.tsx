import { DragEvent, FormEvent, KeyboardEvent, useEffect, useRef, useState } from 'react';
import { queueCapture, request } from '../api.js';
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
  const [type, setType] = useState<Item['type']>('note');
  const [format, setFormat] = useState('markdown');
  const [sourceUrl, setSourceUrl] = useState('');
  const [privacyClass, setPrivacyClass] = useState<Item['privacyClass']>('standard');
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saved' | 'queued' | 'error'>('idle');
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const bodyInputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (autoFocusSignal > 0) {
      setExpanded(true);
      window.requestAnimationFrame(() => bodyInputRef.current?.focus());
    }
  }, [autoFocusSignal]);

  // Auto-grow textarea height smoothly
  useEffect(() => {
    const el = bodyInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(Math.max(el.scrollHeight, expanded ? 104 : 64), 360);
    el.style.height = `${nextHeight}px`;
  }, [body, expanded]);

  const handleBodyChange = (nextBody: string) => {
    setBody(nextBody);
    if (saveState !== 'idle') setSaveState('idle');
    // Smart URL detection when pasting a standalone link
    if (!sourceUrl && URL_ONLY_RE.test(nextBody.trim())) {
      setSourceUrl(nextBody.trim());
      if (type === 'note') setType('link');
    }
  };

  const handleBodyKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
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
    if (dropped) {
      setFile(dropped);
      setExpanded(true);
    }
  };

  const detectedUrl = !sourceUrl ? body.match(FIRST_URL_RE)?.[0] : null;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!body.trim() && !file) {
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
      setTitle('');
      setBody('');
      setSourceUrl('');
      setFile(null);
      setType('note');
      setSaveState('saved');
      onStatus('已保存到 Inbox');
      onSaved();
      window.requestAnimationFrame(() => bodyInputRef.current?.focus());
    } catch (error) {
      if (!navigator.onLine && !file) {
        queueCapture(payload);
        setTitle('');
        setBody('');
        setSourceUrl('');
        setType('note');
        setSaveState('queued');
        onStatus('已进入离线队列，恢复网络后自动上传');
        onSaved();
        window.requestAnimationFrame(() => bodyInputRef.current?.focus());
      } else {
        setSaveState('error');
        onStatus(error instanceof Error ? error.message : '保存失败');
      }
    } finally {
      setSaving(false);
    }
  };

  const hasContent = Boolean(title.trim() || body.trim() || file || sourceUrl.trim());

  return (
    <section
      className={`composer-card ${expanded || hasContent ? 'is-expanded' : ''} ${saving ? 'is-saving' : ''} ${dragging ? 'is-dragging' : ''}`}
      aria-busy={saving}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <form onSubmit={save}>
        {(expanded || hasContent) && (
          <input
            className="composer-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="标题（可选）"
            aria-label="笔记标题"
          />
        )}

        <textarea
          ref={bodyInputRef}
          className="composer-body"
          value={body}
          onFocus={() => setExpanded(true)}
          onChange={(event) => handleBodyChange(event.target.value)}
          onKeyDown={handleBodyKeyDown}
          placeholder="记录灵感、粘贴链接、Markdown、代码片段，或直接拖入文件…"
          aria-label="记录正文"
          rows={expanded ? 3 : 2}
        />

        {detectedUrl && (
          <div className="composer-url-hint">
            <Icon name="link" size={13} />
            <span>检测到链接</span>
            <button
              type="button"
              className="text-chip-action"
              onClick={() => {
                setSourceUrl(detectedUrl);
                setType('link');
                setExpanded(true);
              }}
            >
              设为来源 URL
            </button>
          </div>
        )}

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

        {(expanded || hasContent) && (
          <div className="composer-meta-bar">
            <div className="composer-pills">
              <div className="segmented-mini" role="group" aria-label="内容类型">
                {([['note', '笔记'], ['link', '链接'], ['clip', '剪藏']] as const).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    className={type === val ? 'seg-btn active' : 'seg-btn'}
                    onClick={() => setType(val)}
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
                onChange={(event) => setSourceUrl(event.target.value)}
                placeholder="来源 URL（可选，便于溯源）"
                type="url"
                aria-label="来源 URL"
              />
            </div>
          </div>
        )}

        <div className="composer-footer">
          <div className="composer-footer-left">
            <label className="icon-tool-btn" title="添加附件（或直接拖拽到卡片）">
              <Icon name="paperclip" size={15} />
              <span>附件</span>
              <input type="file" onChange={(event) => { setFile(event.target.files?.[0] ?? null); setExpanded(true); }} />
            </label>
            <VoiceCapture request={request} onSaved={onSaved} onStatus={onStatus} />
            <button
              type="button"
              className={`icon-tool-btn ${expanded ? 'active' : ''}`}
              onClick={() => setExpanded((v) => !v)}
              title="展开或收起更多字段"
            >
              <Icon name="sliders" size={15} />
              <span>{expanded ? '收起选项' : '更多选项'}</span>
            </button>
          </div>

          <div className="composer-footer-right">
            <span className={`composer-status-hint ${saveState}`} role="status" aria-live="polite">
              {saving
                ? '正在写入…'
                : saveState === 'saved'
                ? '已落地 Inbox'
                : saveState === 'queued'
                ? '已入离线队列'
                : saveState === 'error'
                ? '请补充内容后重试'
                : '⌘ + Enter'}
            </span>
            <button type="submit" className="primary-button" disabled={saving}>
              <span>{saving ? '保存中…' : '保存笔记'}</span>
              <Icon name="arrow-up" size={15} />
            </button>
          </div>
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
