import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './components/Icons.js';
import type { Requester } from './types.js';

type QueueItem = {
  id: string;
  title: string;
  body: string;
  sourceUrl?: string | null;
  sourceDomain?: string | null;
  readerStatus?: 'unread' | 'reading' | 'read' | 'snoozed';
  readProgress?: number;
  remindAt?: string | null;
  linkStatus?: string;
  snippet?: string;
};

type Highlight = { id: string; quote: string; locator?: Record<string, unknown> };

type Template = {
  id: string;
  name: string;
  domainPattern: string;
  rules: {
    title?: string;
    author?: string;
    publishedAt?: string;
    selection?: string;
    metadata?: Record<string, string>;
  };
  enabled: boolean;
};

export function VoiceCapture({
  request,
  onSaved,
  onStatus
}: {
  request: Requester;
  onSaved: () => void;
  onStatus: (message: string) => void;
}) {
  const [recording, setRecording] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [supported, setSupported] = useState(true);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recognitionRef = useRef<any>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const transcriptRef = useRef('');
  const chunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    const speech = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    setSupported(Boolean(speech && navigator.mediaDevices && window.MediaRecorder));
    return () => {
      recognitionRef.current?.abort?.();
      recorderRef.current?.stop?.();
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const start = async () => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition || !navigator.mediaDevices || !window.MediaRecorder) {
      onStatus('当前浏览器不支持语音转写，请使用最新版 Chrome 或 Edge');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      transcriptRef.current = '';
      setTranscript('');
      const recorder = new MediaRecorder(stream);
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunksRef.current.push(event.data);
      };
      recorder.onstop = async () => {
        const text = transcriptRef.current.trim();
        const audio = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        stream.getTracks().forEach((track) => track.stop());
        setRecording(false);
        if (!text) {
          onStatus('没有识别到文字，原始音频未上传');
          return;
        }
        const form = new FormData();
        form.append('transcript', text);
        form.append('provider', 'browser-speech');
        form.append('keepAudio', 'true');
        form.append('audio', new File([audio], `voice-${Date.now()}.webm`, { type: audio.type }));
        try {
          await request('/api/v1/voice/capture', { method: 'POST', body: form });
          setTranscript('');
          onStatus('语音已保存为可编辑草稿，原始音频已保留');
          onSaved();
        } catch (error) {
          onStatus(error instanceof Error ? error.message : '语音草稿保存失败');
        }
      };
      const recognition = new SpeechRecognition();
      recognition.lang = 'zh-CN';
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.onresult = (event: any) => {
        let next = '';
        for (let index = 0; index < event.results.length; index += 1) {
          next += event.results[index][0].transcript;
        }
        transcriptRef.current = next;
        setTranscript(next);
      };
      recognition.onerror = () => onStatus('语音识别出现问题，请停止后重试');
      recognitionRef.current = recognition;
      recorder.start();
      recognition.start();
      setRecording(true);
      onStatus('正在录音与转写，完成后点击停止');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '无法访问麦克风');
    }
  };

  const stop = () => {
    recognitionRef.current?.stop?.();
    recorderRef.current?.stop?.();
  };

  return (
    <div className="voice-capture-inline">
      <button
        type="button"
        className={recording ? 'icon-tool-btn is-recording' : 'icon-tool-btn'}
        onClick={recording ? stop : start}
        disabled={!supported}
        title={supported ? (recording ? '点击停止并保存语音草稿' : '浏览器语音实时转写') : '当前浏览器不支持语音识别'}
      >
        <Icon name={recording ? 'stop' : 'mic'} size={15} />
        <span>{recording ? '停止录音' : '语音'}</span>
      </button>
      {transcript && <span className="voice-preview">{transcript.slice(-60)}</span>}
    </div>
  );
}

export function ReaderPage({
  request,
  onOpen,
  onStatus
}: {
  request: Requester;
  onOpen: (id: string, trigger?: HTMLElement) => void;
  onStatus: (message: string) => void;
}) {
  const [status, setStatus] = useState<'all' | 'unread' | 'reading' | 'read' | 'snoozed'>('all');
  const [items, setItems] = useState<QueueItem[]>([]);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const data = await request(`/api/v1/reading-queue?status=${status}`);
      setItems(data.items ?? []);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '阅读队列读取失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, [status]);

  const update = async (item: QueueItem, nextStatus: QueueItem['readerStatus']) => {
    try {
      await request(`/api/v1/items/${item.id}/reader`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus, progress: nextStatus === 'read' ? 1 : item.readProgress ?? 0 })
      });
      await load();
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '阅读状态更新失败');
    }
  };

  const statusLabels: Record<string, string> = {
    all: '全部',
    unread: '未读',
    reading: '阅读中',
    snoozed: '稍后提醒',
    read: '已读完'
  };

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>阅读队列</h1>
          <p className="page-subtitle">把链接和网页剪藏整理成沉浸式稍后阅读清单，进度与高亮自动同步。</p>
        </div>
        <button type="button" className="secondary-button btn-sm" onClick={load} disabled={loading}>
          <Icon name="refresh" size={14} className={loading ? 'spin' : ''} />
          <span>刷新</span>
        </button>
      </div>

      <div className="filter-pills queue-pills" role="tablist">
        {(['all', 'unread', 'reading', 'snoozed', 'read'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={status === value}
            className={status === value ? 'filter-pill active' : 'filter-pill'}
            onClick={() => setStatus(value)}
          >
            {statusLabels[value]}
          </button>
        ))}
      </div>

      {items.length === 0 ? (
        <div className="empty-state compact">
          <div className="empty-icon-ring"><Icon name="reader" size={22} /></div>
          <strong>阅读队列为空</strong>
          <p>捕获链接或剪藏，或在笔记详情中标记「阅读中」即可加入此处。</p>
        </div>
      ) : (
        <div className="reader-list">
          {items.map((item) => {
            const pct = Math.round(Number(item.readProgress ?? 0) * 100);
            return (
              <article
                className="reader-card"
                key={item.id}
                tabIndex={0}
                role="button"
                aria-label={`打开${item.title || '未命名内容'}`}
                onClick={(event) => onOpen(item.id, event.currentTarget)}
                onKeyDown={(event) => {
                  if (event.target instanceof HTMLElement && event.target.closest('button, a, input, textarea, select')) return;
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onOpen(item.id, event.currentTarget);
                  }
                }}
              >
                <div className="reader-card-heading">
                  <div>
                    <span className="source-pill">{item.sourceDomain || item.sourceUrl || 'MemoDock 内容'}</span>
                    <h3>{item.title || '未命名内容'}</h3>
                  </div>
                  <span className={`reader-status status-${item.readerStatus ?? 'unread'}`}>
                    {statusLabels[item.readerStatus ?? 'unread']}
                  </span>
                </div>
                <p className="reader-snippet">{item.snippet || item.body || '暂无正文'}</p>
                <div className="reader-progress-track">
                  <div className="reader-progress-fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="reader-card-footer">
                  <span>
                    进度 {pct}% · {item.linkStatus === 'changed' ? '快照有更新' : item.linkStatus === 'missing' ? '原链接失效' : '来源正常'}
                  </span>
                  <div className="reader-card-actions">
                    <button
                      type="button"
                      className="link-button"
                      onClick={(event) => {
                        event.stopPropagation();
                        void update(item, item.readerStatus === 'read' ? 'unread' : 'read');
                      }}
                    >
                      {item.readerStatus === 'read' ? '标为未读' : '标为已读'}
                    </button>
                    <button
                      type="button"
                      className="secondary-button btn-sm"
                      onClick={(event) => {
                        event.stopPropagation();
                        void update(item, 'reading');
                      }}
                    >
                      继续阅读
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ReaderTools({
  item,
  highlights,
  request,
  onStatus
}: {
  item: QueueItem & { readerSettings?: { fontSize?: number; dark?: boolean; lineHeight?: number } };
  highlights: Highlight[];
  request: Requester;
  onStatus: (message: string) => void;
}) {
  const [settings, setSettings] = useState({
    fontSize: item.readerSettings?.fontSize ?? 17,
    dark: item.readerSettings?.dark ?? false,
    lineHeight: item.readerSettings?.lineHeight ?? 1.75
  });
  const [quote, setQuote] = useState('');
  const headings = useMemo(
    () =>
      item.body
        .split('\n')
        .map((line, index) => {
          const match = line.match(/^#{1,3}\s+(.+)$/);
          return match ? { id: `reader-heading-${index}`, text: match[1] } : null;
        })
        .filter(Boolean) as Array<{ id: string; text: string }>,
    [item.body]
  );

  const saveSettings = async (next: typeof settings) => {
    setSettings(next);
    try {
      await request(`/api/v1/items/${item.id}/reader`, {
        method: 'POST',
        body: JSON.stringify({ status: 'reading', settings: next })
      });
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '阅读设置保存失败');
    }
  };

  const addHighlight = async (event: FormEvent) => {
    event.preventDefault();
    if (!quote.trim()) return;
    try {
      await request(`/api/v1/items/${item.id}/highlights`, {
        method: 'POST',
        body: JSON.stringify({ quote, locator: { source: 'reader' } })
      });
      setQuote('');
      onStatus('高亮已保存');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '高亮保存失败');
    }
  };

  return (
    <section className={settings.dark ? 'reader-tools reader-dark' : 'reader-tools'}>
      <div className="reader-toolbar">
        <button type="button" className="ghost-xs" onClick={() => void saveSettings({ ...settings, fontSize: Math.max(12, settings.fontSize - 1) })}>A−</button>
        <span>{settings.fontSize}px</span>
        <button type="button" className="ghost-xs" onClick={() => void saveSettings({ ...settings, fontSize: Math.min(32, settings.fontSize + 1) })}>A＋</button>
        <button type="button" className="ghost-xs" onClick={() => void saveSettings({ ...settings, dark: !settings.dark })}>{settings.dark ? '浅色' : '深色'}</button>
      </div>
      {headings.length > 0 && (
        <nav className="reader-toc-box">
          <span className="section-label">目录</span>
          <div className="reader-toc-links">
            {headings.map((heading) => <a key={heading.id} href={`#${heading.id}`}>{heading.text}</a>)}
          </div>
        </nav>
      )}
      <form className="highlight-composer" onSubmit={addHighlight}>
        <input value={quote} onChange={(event) => setQuote(event.target.value)} placeholder="输入要高亮或批注的原文片段" />
        <button className="primary-button btn-sm" type="submit">保存高亮</button>
      </form>
      {highlights.length > 0 && (
        <div className="highlight-cards">
          {highlights.map((highlight) => <blockquote className="highlight-quote" key={highlight.id}>{highlight.quote}</blockquote>)}
        </div>
      )}
    </section>
  );
}

export function SiteTemplatesPage({ request, onStatus }: { request: Requester; onStatus: (message: string) => void }) {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [name, setName] = useState('');
  const [domainPattern, setDomainPattern] = useState('');
  const [titleRule, setTitleRule] = useState('title');
  const [authorRule, setAuthorRule] = useState('meta[name=author]');
  const [publishedRule, setPublishedRule] = useState('meta[property=article:published_time]');
  const [selectionRule, setSelectionRule] = useState('selection');
  const [metadataKey, setMetadataKey] = useState('canonical');
  const [metadataRule, setMetadataRule] = useState('meta[property=og:url]');
  const [previewHtml, setPreviewHtml] = useState('<title>示例标题</title><meta name="author" content="MemoDock"><h1>正文标题</h1>');
  const [selection, setSelection] = useState('');
  const [preview, setPreview] = useState<any>(null);

  const load = () =>
    request('/api/v1/site-templates')
      .then((data) => setTemplates(data.templates ?? []))
      .catch((error) => onStatus(error instanceof Error ? error.message : '站点模板读取失败'));

  useEffect(() => { void load(); }, []);

  const rules = {
    title: titleRule,
    author: authorRule,
    publishedAt: publishedRule,
    selection: selectionRule,
    metadata: metadataKey && metadataRule ? { [metadataKey]: metadataRule } : {}
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await request('/api/v1/site-templates', {
        method: 'POST',
        body: JSON.stringify({ name, domainPattern, rules, enabled: true })
      });
      setName('');
      setDomainPattern('');
      await load();
      onStatus('站点模板已保存');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '站点模板保存失败');
    }
  };

  const runPreview = async () => {
    try {
      const data = await request('/api/v1/site-templates/preview', {
        method: 'POST',
        body: JSON.stringify({ domain: domainPattern || 'example.com', html: previewHtml, selection, rules })
      });
      setPreview(data.extracted);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '模板预览失败');
    }
  };

  const toggle = async (template: Template) => {
    await request(`/api/v1/site-templates/${template.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: !template.enabled })
    });
    await load();
  };

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>站点模板</h1>
          <p className="page-subtitle">为常用域名定制标题、作者、发布时间与选区的抽取规则，抽取失败时仍会安全兜底。</p>
        </div>
      </div>

      <div className="template-grid">
        <section className="surface-card">
          <div className="section-label">新建与实时预览</div>
          <form onSubmit={save}>
            <div className="edit-two-col">
              <label>模板名称<input required value={name} onChange={(event) => setName(event.target.value)} placeholder="新闻或技术博客模板" /></label>
              <label>域名匹配<input required value={domainPattern} onChange={(event) => setDomainPattern(event.target.value)} placeholder="example.com 或 *.example.com" /></label>
            </div>
            <div className="edit-two-col">
              <label>标题规则<input value={titleRule} onChange={(event) => setTitleRule(event.target.value)} /></label>
              <label>作者规则<input value={authorRule} onChange={(event) => setAuthorRule(event.target.value)} /></label>
            </div>
            <div className="edit-two-col">
              <label>发布时间规则<input value={publishedRule} onChange={(event) => setPublishedRule(event.target.value)} /></label>
              <label>选区规则<input value={selectionRule} onChange={(event) => setSelectionRule(event.target.value)} /></label>
            </div>
            <div className="edit-two-col">
              <label>元数据变量名<input value={metadataKey} onChange={(event) => setMetadataKey(event.target.value)} placeholder="canonical" /></label>
              <label>元数据规则<input value={metadataRule} onChange={(event) => setMetadataRule(event.target.value)} placeholder="meta[property=og:url]" /></label>
            </div>
            <div className="row-actions">
              <button className="primary-button" type="submit">保存并启用</button>
            </div>
          </form>

          <div className="template-preview-input">
            <label>预览 HTML<textarea value={previewHtml} onChange={(event) => setPreviewHtml(event.target.value)} /></label>
            <label>当前选区<input value={selection} onChange={(event) => setSelection(event.target.value)} placeholder="可选的页面选区文本" /></label>
            <div className="row-actions">
              <button type="button" className="secondary-button btn-sm" onClick={runPreview}>运行抽取预览</button>
            </div>
            {preview && <pre className="preview-result">{JSON.stringify(preview, null, 2)}</pre>}
          </div>
        </section>

        <section className="surface-card">
          <div className="section-label">已保存模板 · {templates.length}</div>
          {templates.length === 0 ? (
            <div className="empty-state compact">
              <div className="empty-icon-ring"><Icon name="template" size={22} /></div>
              <strong>还没有模板</strong>
              <p>使用左侧表单为常用网站配置精准抽取规则。</p>
            </div>
          ) : (
            <div className="template-list">
              {templates.map((template) => (
                <div className="template-row" key={template.id}>
                  <div>
                    <strong>{template.name}</strong>
                    <small className="mono-small">{template.domainPattern}</small>
                  </div>
                  <div className="template-row-actions">
                    <button type="button" className="link-button" onClick={() => void toggle(template)}>
                      {template.enabled ? '停用' : '启用'}
                    </button>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        void request(`/api/v1/site-templates/${template.id}/reset`, { method: 'POST' }).then(() => {
                          onStatus('已恢复该域名默认抽取规则');
                          return load();
                        })
                      }
                    >
                      恢复默认
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
