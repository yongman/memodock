import { t, formatNumber, locale, RequestError } from './i18n.js';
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
      onStatus(t('Voice transcription is unavailable. Try a recent version of Chrome or Edge.'));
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
          onStatus(t('No speech recognized. The audio stayed on this device.'));
          return;
        }
        const form = new FormData();
        form.append('transcript', text);
        form.append('provider', 'browser-speech');
        form.append('keepAudio', 'true');
        form.append('title', t('Voice note · {date}', { date: new Date().toLocaleString(locale) }));
        form.append('audio', new File([audio], `voice-${Date.now()}.webm`, { type: audio.type }));
        try {
          await request('/api/v1/voice/capture', { method: 'POST', body: form });
          setTranscript('');
          onStatus(t('Voice draft saved with the original audio'));
          onSaved();
        } catch (error) {
          onStatus(t(error instanceof RequestError ? error.source : 'Could not save voice draft'));
        }
      };
      const recognition = new SpeechRecognition();
      recognition.lang = locale;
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
      recognition.onerror = () => onStatus(t('Speech recognition failed. Stop recording and try again.'));
      recognitionRef.current = recognition;
      recorder.start();
      recognition.start();
      setRecording(true);
      onStatus(t('Recording and transcribing. Select Stop when finished.'));
    } catch {
      const recorder = recorderRef.current;
      if (recorder) {
        recorder.onstop = null;
        if (recorder.state !== 'inactive') recorder.stop();
      }
      streamRef.current?.getTracks().forEach(track => track.stop());
      onStatus(t('Cannot access the microphone'));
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
        title={supported ? (recording ? t('Stop and save voice draft') : t('Transcribe speech in the browser')) : t('This browser does not support speech recognition')}
      >
        <Icon name={recording ? 'stop' : 'mic'} size={15} />
        <span>{recording ? t('Stop recording') : t('Voice')}</span>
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
      onStatus(error instanceof Error ? error.message : t('Could not load the reading queue'));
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
      onStatus(error instanceof Error ? error.message : t('Could not update reading status'));
    }
  };

  const statusLabels: Record<string, string> = {
    all: t('All'),
    unread: t('Unread'),
    reading: t('Reading'),
    snoozed: t('Remind me later'),
    read: t('Finished')
  };

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>{t('Reading queue')}</h1>
          <p className="page-subtitle">{t('Keep links and clips for later. Reading progress and highlights sync automatically.')}</p>
        </div>
        <button type="button" className="secondary-button btn-sm" onClick={load} disabled={loading}>
          <Icon name="refresh" size={14} className={loading ? 'spin' : ''} />
          <span>{t('Refresh')}</span>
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
          <strong>{t('Your reading queue is empty')}</strong>
          <p>{t('Capture a link or clip, or mark a note as Reading to add it here.')}</p>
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
                aria-label={t('Open {title}', { title: item.title || t('Untitled item') })}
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
                    <span className="source-pill">{item.sourceDomain || item.sourceUrl || t('MemoDock item')}</span>
                    <h3>{item.title || t('Untitled item')}</h3>
                  </div>
                  <span className={`reader-status status-${item.readerStatus ?? 'unread'}`}>
                    {statusLabels[item.readerStatus ?? 'unread']}
                  </span>
                </div>
                <p className="reader-snippet">{item.body ? item.snippet || item.body : t('No body text')}</p>
                <div className="reader-progress-track">
                  <div className="reader-progress-fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="reader-card-footer">
                  <span>
                    {t('Progress')} {pct}% · {item.linkStatus === 'changed' ? t('Snapshot updated') : item.linkStatus === 'missing' ? t('Source unavailable') : t('Source available')}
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
                      {item.readerStatus === 'read' ? t('Mark unread') : t('Mark read')}
                    </button>
                    <button
                      type="button"
                      className="secondary-button btn-sm"
                      onClick={(event) => {
                        event.stopPropagation();
                        void update(item, 'reading');
                      }}
                    >
                      {t('Continue reading')}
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
      onStatus(error instanceof Error ? error.message : t('Could not save reading preferences'));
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
      onStatus(t('Highlight saved'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not save highlight'));
    }
  };

  return (
    <section className={settings.dark ? 'reader-tools reader-dark' : 'reader-tools'}>
      <div className="reader-toolbar">
        <button type="button" className="ghost-xs" aria-label={t('Decrease font size')} onClick={() => void saveSettings({ ...settings, fontSize: Math.max(12, settings.fontSize - 1) })}>A−</button>
        <span>{settings.fontSize}px</span>
        <button type="button" className="ghost-xs" aria-label={t('Increase font size')} onClick={() => void saveSettings({ ...settings, fontSize: Math.min(32, settings.fontSize + 1) })}>A＋</button>
        <button type="button" className="ghost-xs" onClick={() => void saveSettings({ ...settings, dark: !settings.dark })}>{settings.dark ? t('Light') : t('Dark')}</button>
      </div>
      {headings.length > 0 && (
        <nav className="reader-toc-box">
          <span className="section-label">{t('Outline')}</span>
          <div className="reader-toc-links">
            {headings.map((heading) => <a key={heading.id} href={`#${heading.id}`}>{heading.text}</a>)}
          </div>
        </nav>
      )}
      <form className="highlight-composer" onSubmit={addHighlight}>
        <input value={quote} onChange={(event) => setQuote(event.target.value)} placeholder={t('Enter the passage to highlight or annotate')} />
        <button className="primary-button btn-sm" type="submit">{t('Save highlight')}</button>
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
  const [editedHtml, setPreviewHtml] = useState<string>();
  const previewHtml = editedHtml ?? t('<title>Sample title</title><meta name="author" content="MemoDock"><h1>Article heading</h1>');
  const [selection, setSelection] = useState('');
  const [preview, setPreview] = useState<any>(null);

  const load = () =>
    request('/api/v1/site-templates')
      .then((data) => setTemplates(data.templates ?? []))
      .catch((error) => onStatus(error instanceof Error ? error.message : t('Could not load site templates')));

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
      onStatus(t('Site template saved'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not save site template'));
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
      onStatus(error instanceof Error ? error.message : t('Could not preview template'));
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
          <h1>{t('Site templates')}</h1>
          <p className="page-subtitle">{t('Customize how titles, authors, dates, and selections are extracted for each domain. Default rules apply if extraction fails.')}</p>
        </div>
      </div>

      <div className="template-grid">
        <section className="surface-card">
          <div className="section-label">{t('New template and preview')}</div>
          <form onSubmit={save}>
            <div className="edit-two-col">
              <label>{t('Template name')}<input required value={name} onChange={(event) => setName(event.target.value)} placeholder={t('News or tech blog')} /></label>
              <label>{t('Domain pattern')}<input required value={domainPattern} onChange={(event) => setDomainPattern(event.target.value)} placeholder={t('example.com or *.example.com')} /></label>
            </div>
            <div className="edit-two-col">
              <label>{t('Title rule')}<input value={titleRule} onChange={(event) => setTitleRule(event.target.value)} /></label>
              <label>{t('Author rule')}<input value={authorRule} onChange={(event) => setAuthorRule(event.target.value)} /></label>
            </div>
            <div className="edit-two-col">
              <label>{t('Publication date rule')}<input value={publishedRule} onChange={(event) => setPublishedRule(event.target.value)} /></label>
              <label>{t('Selection rule')}<input value={selectionRule} onChange={(event) => setSelectionRule(event.target.value)} /></label>
            </div>
            <div className="edit-two-col">
              <label>{t('Metadata variable')}<input value={metadataKey} onChange={(event) => setMetadataKey(event.target.value)} placeholder="canonical" /></label>
              <label>{t('Metadata rule')}<input value={metadataRule} onChange={(event) => setMetadataRule(event.target.value)} placeholder="meta[property=og:url]" /></label>
            </div>
            <div className="row-actions">
              <button className="primary-button" type="submit">{t('Save and enable')}</button>
            </div>
          </form>

          <div className="template-preview-input">
            <label>{t('Preview HTML')}<textarea value={previewHtml} onChange={(event) => setPreviewHtml(event.target.value)} /></label>
            <label>{t('Current selection')}<input value={selection} onChange={(event) => setSelection(event.target.value)} placeholder={t('Selected text (optional)')} /></label>
            <div className="row-actions">
              <button type="button" className="secondary-button btn-sm" onClick={runPreview}>{t('Preview extraction')}</button>
            </div>
            {preview && <pre className="preview-result">{JSON.stringify(preview, null, 2)}</pre>}
          </div>
        </section>

        <section className="surface-card">
          <div className="section-label">{t('Saved templates ·')} {formatNumber(templates.length)}</div>
          {templates.length === 0 ? (
            <div className="empty-state compact">
              <div className="empty-icon-ring"><Icon name="template" size={22} /></div>
              <strong>{t('No templates yet')}</strong>
              <p>{t('Use the form to set extraction rules for your favorite sites.')}</p>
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
                      {template.enabled ? t('Disable') : t('Enable')}
                    </button>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        void request(`/api/v1/site-templates/${template.id}/reset`, { method: 'POST' }).then(() => {
                          onStatus(t('Default extraction rules restored for this domain'));
                          return load();
                        })
                      }
                    >
                      {t('Restore defaults')}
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
