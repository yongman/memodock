import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';

type Requester = (path: string, options?: RequestInit) => Promise<any>;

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
      onStatus('正在录音和转写，完成后点击停止');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '无法访问麦克风');
    }
  };

  const stop = () => {
    recognitionRef.current?.stop?.();
    recorderRef.current?.stop?.();
  };

  return <div className="voice-capture">
    <button type="button" className={recording ? 'voice-button recording' : 'voice-button'} onClick={recording ? stop : start} disabled={!supported}>
      {recording ? '停止语音记录' : '语音转写'}
    </button>
    {transcript && <span className="voice-preview">{transcript.slice(-90)}</span>}
    {!supported && <span className="muted small-copy">此浏览器没有可用的语音识别能力</span>}
  </div>;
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
      setItems(data.items);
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
  return <div className="page-body">
    <div className="page-heading">
      <div><p className="eyebrow">READER / QUEUE</p><h1>阅读队列</h1><p className="muted">把链接和剪藏安排成可继续阅读的内容，进度与稍后提醒会同步保存。</p></div>
      <button className="secondary-button" onClick={load}>{loading ? '读取中…' : '刷新'}</button>
    </div>
    <div className="queue-tabs">{(['all', 'unread', 'reading', 'snoozed', 'read'] as const).map((value) => <button key={value} className={status === value ? 'queue-tab active' : 'queue-tab'} onClick={() => setStatus(value)}>{({ all: '全部', unread: '未读', reading: '阅读中', snoozed: '已提醒', read: '已读' })[value]}</button>)}</div>
    {items.length === 0 ? <div className="empty-state compact"><strong>阅读队列为空</strong><p>从内容详情中标记为阅读中，或者给内容设置稍后提醒。</p></div> : <div className="reader-list">{items.map((item) => <article className="reader-card" key={item.id} tabIndex={0} role="button" aria-label={`打开${item.title || '未命名内容'}`} onClick={(event) => onOpen(item.id, event.currentTarget)} onKeyDown={(event) => {
      if (event.target instanceof HTMLElement && event.target.closest('button, a, input, textarea, select')) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onOpen(item.id, event.currentTarget);
      }
    }}>
      <div className="reader-card-heading"><div><span className="item-meta">{item.sourceDomain || item.sourceUrl || 'MemoDock 内容'}</span><h3>{item.title || '未命名内容'}</h3></div><span className={`reader-status ${item.readerStatus}`}>{({ unread: '未读', reading: '阅读中', snoozed: '已提醒', read: '已读' })[item.readerStatus ?? 'unread']}</span></div>
      <p>{item.snippet || item.body || '没有正文'}</p>
      <div className="reader-card-footer"><span>{Math.round(Number(item.readProgress ?? 0) * 100)}% · {item.linkStatus === 'changed' ? '快照有更新' : item.linkStatus === 'missing' ? '链接失效' : '来源状态正常'}</span><div><button className="link-button" onClick={(event) => { event.stopPropagation(); void update(item, item.readerStatus === 'read' ? 'unread' : 'read'); }}>{item.readerStatus === 'read' ? '标为未读' : '标为已读'}</button><button className="link-button" onClick={(event) => { event.stopPropagation(); void update(item, 'reading'); }}>继续阅读</button></div></div>
    </article>)}</div>}
  </div>;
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
    lineHeight: item.readerSettings?.lineHeight ?? 1.7
  });
  const [quote, setQuote] = useState('');
  const headings = useMemo(() => item.body.split('\n').map((line, index) => {
    const match = line.match(/^#{1,3}\s+(.+)$/);
    return match ? { id: `reader-heading-${index}`, text: match[1] } : null;
  }).filter(Boolean) as Array<{ id: string; text: string }>, [item.body]);
  const saveSettings = async (next: typeof settings) => {
    setSettings(next);
    try {
      await request(`/api/v1/items/${item.id}/reader`, { method: 'POST', body: JSON.stringify({ status: 'reading', settings: next }) });
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '阅读设置保存失败');
    }
  };
  const addHighlight = async (event: FormEvent) => {
    event.preventDefault();
    if (!quote.trim()) return;
    try {
      await request(`/api/v1/items/${item.id}/highlights`, { method: 'POST', body: JSON.stringify({ quote, locator: { source: 'reader' } }) });
      setQuote('');
      onStatus('高亮已保存');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '高亮保存失败');
    }
  };
  return <section className={settings.dark ? 'reader-tools reader-dark' : 'reader-tools'}>
    <div className="reader-toolbar"><button className="link-button" onClick={() => void saveSettings({ ...settings, fontSize: Math.max(12, settings.fontSize - 1) })}>A−</button><span>{settings.fontSize}px</span><button className="link-button" onClick={() => void saveSettings({ ...settings, fontSize: Math.min(32, settings.fontSize + 1) })}>A＋</button><button className="link-button" onClick={() => void saveSettings({ ...settings, dark: !settings.dark })}>{settings.dark ? '浅色' : '深色'}</button><button className="secondary-button" onClick={() => void request(`/api/v1/items/${item.id}/reader`, { method: 'POST', body: JSON.stringify({ status: 'read', progress: 1 }) }).then(() => onStatus('已标记为读完'))}>标记读完</button></div>
    {headings.length > 0 && <nav className="reader-toc"><span className="section-label">目录</span>{headings.map((heading) => <a key={heading.id} href={`#${heading.id}`}>{heading.text}</a>)}</nav>}
    <div className="reader-body" style={{ fontSize: settings.fontSize, lineHeight: settings.lineHeight }}>{item.body.split('\n').map((line, index) => line.match(/^#{1,3}\s+(.+)$/) ? <h3 id={`reader-heading-${index}`} key={index}>{line.replace(/^#{1,3}\s+/, '')}</h3> : <p key={index}>{line || '\u00a0'}</p>)}</div>
    <form className="highlight-form" onSubmit={addHighlight}><input value={quote} onChange={(event) => setQuote(event.target.value)} placeholder="输入要高亮或批注的原文片段" /><button className="primary-button" type="submit">保存高亮</button></form>
    {highlights.length > 0 && <div className="saved-highlights"><span className="section-label">已保存高亮 · {highlights.length}</span>{highlights.map((highlight) => <blockquote key={highlight.id}>{highlight.quote}</blockquote>)}</div>}
  </section>;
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
  const load = () => request('/api/v1/site-templates').then((data) => setTemplates(data.templates)).catch((error) => onStatus(error instanceof Error ? error.message : '站点模板读取失败'));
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
      await request('/api/v1/site-templates', { method: 'POST', body: JSON.stringify({ name, domainPattern, rules, enabled: true }) });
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
      const data = await request('/api/v1/site-templates/preview', { method: 'POST', body: JSON.stringify({ domain: domainPattern || 'example.com', html: previewHtml, selection, rules }) });
      setPreview(data.extracted);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '模板预览失败');
    }
  };
  const toggle = async (template: Template) => {
    await request(`/api/v1/site-templates/${template.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: !template.enabled }) });
    await load();
  };
  return <div className="page-body">
    <div className="page-heading"><div><p className="eyebrow">TEMPLATES / SOURCE EXTRACTION</p><h1>站点模板</h1><p className="muted">为域名定义标题、作者、发布时间和选区的抽取规则。抽取失败时仍会保存 URL、标题和选区。</p></div></div>
    <div className="template-grid">
      <section className="settings-card"><div className="section-label">新建或预览模板</div><form onSubmit={save}><label>名称<input required value={name} onChange={(event) => setName(event.target.value)} placeholder="新闻站点模板" /></label><label>域名匹配<input required value={domainPattern} onChange={(event) => setDomainPattern(event.target.value)} placeholder="example.com 或 *.example.com" /></label><label>标题规则<input value={titleRule} onChange={(event) => setTitleRule(event.target.value)} /></label><label>作者规则<input value={authorRule} onChange={(event) => setAuthorRule(event.target.value)} /></label><label>发布时间规则<input value={publishedRule} onChange={(event) => setPublishedRule(event.target.value)} /></label><label>选区规则<input value={selectionRule} onChange={(event) => setSelectionRule(event.target.value)} /></label><div className="template-variable"><label>元数据变量名<input value={metadataKey} onChange={(event) => setMetadataKey(event.target.value)} placeholder="canonical" /></label><label>元数据规则<input value={metadataRule} onChange={(event) => setMetadataRule(event.target.value)} placeholder="meta[property=og:url]" /></label></div><button className="primary-button" type="submit">保存并启用</button></form><div className="template-preview-input"><label>预览 HTML<textarea value={previewHtml} onChange={(event) => setPreviewHtml(event.target.value)} /></label><label>当前选区<input value={selection} onChange={(event) => setSelection(event.target.value)} /></label><button className="secondary-button" onClick={runPreview}>预览抽取结果</button>{preview && <pre className="preview-result">{JSON.stringify(preview, null, 2)}</pre>}</div></section>
      <section className="settings-card"><div className="section-label">已保存模板 · {templates.length}</div>{templates.length === 0 ? <div className="empty-state compact"><strong>还没有模板</strong><p>先用左侧表单配置一个域名模板。</p></div> : <div className="template-list">{templates.map((template) => <div className="template-row" key={template.id}><div><strong>{template.name}</strong><small>{template.domainPattern}</small></div><div><button className="link-button" onClick={() => void toggle(template)}>{template.enabled ? '停用' : '启用'}</button><button className="link-button" onClick={() => void request(`/api/v1/site-templates/${template.id}/reset`, { method: 'POST' }).then(() => { onStatus('已恢复该域名默认抽取规则'); return load(); })}>恢复默认</button></div></div>)}</div>}</section>
    </div>
  </div>;
}
