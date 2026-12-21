import { t, formatNumber, itemCount, matchCount, locale, RequestError } from '../i18n.js';
import { FormEvent, useEffect, useState } from 'react';
import { apiBase, request, typeLabel } from '../api.js';
import { Icon } from '../components/Icons.js';
import { ItemCard } from '../components/ItemCard.js';
import type { Collection, Item, SmartView, Tag } from '../types.js';

export function SmartViewsPage({
  onOpen,
  onStatus
}: {
  onOpen: (id: string, trigger?: HTMLElement) => void;
  onStatus: (message: string) => void;
}) {
  const [views, setViews] = useState<SmartView[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState<Tag[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [query, setQuery] = useState({
    q: '',
    type: '',
    sourceDomain: '',
    after: '',
    before: '',
    in: 'all',
    tagId: '',
    collectionId: ''
  });
  const [items, setItems] = useState<Item[]>([]);
  const [selected, setSelected] = useState<SmartView | null>(null);
  const [showBuilder, setShowBuilder] = useState(false);

  function describeFilters(filters: SmartView['query']) {
    const scopes: Record<string, string> = {
      inbox: t('Inbox'), favorites: t('Favorites'), archived: t('Archive')
    };
    const formatDate = (date: string) => new Date(date).toLocaleDateString(locale, { timeZone: 'UTC' });
    return [
      scopes[filters.in || filters.view] || t('Everywhere'),
      filters.type && typeLabel(filters.type),
      filters.q,
      filters.sourceDomain,
      tags.find(tag => tag.id === filters.tagId)?.name,
      collections.find(collection => collection.id === filters.collectionId)?.name,
      filters.after && `${t('Start date')} ${formatDate(filters.after)}`,
      filters.before && `${t('End date')} ${formatDate(filters.before)}`
    ].filter(Boolean).join(' · ');
  }

  const load = async () => {
    try {
      const data = await request('/api/v1/smart-views');
      setViews(data.views ?? []);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not load smart views'));
    }
  };

  useEffect(() => {
    void load();
    Promise.all([request('/api/v1/tags'), request('/api/v1/collections')])
      .then(([tagData, collectionData]) => {
        setTags(tagData.tags ?? []);
        setCollections(collectionData.collections ?? []);
      })
      .catch(() => undefined);
  }, []);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await request('/api/v1/smart-views', {
        method: 'POST',
        body: JSON.stringify({
          name,
          description,
          query: Object.fromEntries(Object.entries(query).filter(([, value]) => value))
        })
      });
      setName('');
      setDescription('');
      setShowBuilder(false);
      await load();
      onStatus(t('Smart view saved'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not save smart view'));
    }
  };

  const openView = async (view: SmartView) => {
    try {
      const data = await request(`/api/v1/smart-views/${view.id}/items`);
      setSelected(view);
      setItems(data.items ?? []);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not load view results'));
    }
  };

  const remove = async (view: SmartView) => {
    try {
      await request(`/api/v1/smart-views/${view.id}`, { method: 'DELETE' });
      if (selected?.id === view.id) {
        setSelected(null);
        setItems([]);
      }
      await load();
      onStatus(t('Smart view deleted'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not delete smart view'));
    }
  };

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>{t('Smart views')}</h1>
          <p className="page-subtitle">{t('Save filters by tag, type, domain, and date range. New matches appear automatically.')}</p>
        </div>
        <button type="button" className="primary-button btn-sm" onClick={() => setShowBuilder((v) => !v)}>
          <Icon name={showBuilder ? 'close' : 'plus'} size={14} />
          <span>{showBuilder ? t('Close form') : t('New view')}</span>
        </button>
      </div>

      {(showBuilder || views.length === 0) && (
        <section className="surface-card smart-view-builder">
          <div className="section-label">{t('Set dynamic filters')}</div>
          <form onSubmit={create}>
            <div className="inline-create">
              <input required value={name} onChange={(event) => setName(event.target.value)} placeholder={t('View name, e.g. Recent web clips')} />
              <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder={t('Short description (optional)')} />
              <button type="submit" className="primary-button">{t('Save view')}</button>
            </div>
            <div className="filter-grid">
              <input value={query.q} onChange={(event) => setQuery({ ...query, q: event.target.value })} placeholder={t('Keyword')} />
              <select aria-label={t('Search in')} value={query.in} onChange={(event) => setQuery({ ...query, in: event.target.value })}>
                <option value="all">{t('Everywhere')}</option>
                <option value="inbox">{t('Inbox')}</option>
                <option value="favorites">{t('Favorites')}</option>
                <option value="archived">{t('Archive')}</option>
              </select>
              <select aria-label={t('Filter by item type')} value={query.type} onChange={(event) => setQuery({ ...query, type: event.target.value })}>
                <option value="">{t('All types')}</option>
                <option value="note">{t('Text note')}</option>
                <option value="link">{t('Link')}</option>
                <option value="clip">{t('Clip')}</option>
                <option value="image">{t('Image')}</option>
                <option value="file">{t('File')}</option>
              </select>
              <select aria-label={t('Tags')} value={query.tagId} onChange={(event) => setQuery({ ...query, tagId: event.target.value })}>
                <option value="">{t('All tags')}</option>
                {tags.map((tag) => <option value={tag.id} key={tag.id}>#{tag.name}</option>)}
              </select>
              <select aria-label={t('Collections')} value={query.collectionId} onChange={(event) => setQuery({ ...query, collectionId: event.target.value })}>
                <option value="">{t('All collections')}</option>
                {collections.map((collection) => <option value={collection.id} key={collection.id}>{collection.name}</option>)}
              </select>
              <input value={query.sourceDomain} onChange={(event) => setQuery({ ...query, sourceDomain: event.target.value })} placeholder={t('Source domain')} />
              <input type="date" value={query.after} onChange={(event) => setQuery({ ...query, after: event.target.value })} aria-label={t('Start date')} />
              <input type="date" value={query.before} onChange={(event) => setQuery({ ...query, before: event.target.value })} aria-label={t('End date')} />
            </div>
          </form>
        </section>
      )}

      <section className="library-section">
        <div className="section-heading">
          <div>
            <span className="section-label">{t('Saved views')}</span>
            <h2>{t('Views: {count}', { count: views.length })}</h2>
          </div>
        </div>
        {views.length > 0 ? (
          <div className="org-grid">
            {views.map((view) => (
              <div
                className={`org-card ${selected?.id === view.id ? 'active' : ''}`}
                key={view.id}
                role="button"
                tabIndex={0}
                onClick={() => void openView(view)}
                onKeyDown={(e) => {
                  if (e.target instanceof HTMLElement && e.target.closest('button')) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    void openView(view);
                  }
                }}
              >
                <span className="org-card-icon"><Icon name="spark" size={16} /></span>
                <div className="org-card-text">
                  <strong>{view.name}</strong>
                  <small>{view.description || describeFilters(view.query)}</small>
                </div>
                <button
                  type="button"
                  className="ghost-icon-btn is-danger org-delete-btn"
                  onClick={(e) => { e.stopPropagation(); void remove(view); }}
                  aria-label={t('Delete {name}', { name: view.name })}
                  title={t('Delete')}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty-state compact">
            <div className="empty-icon-ring"><Icon name="spark" size={22} /></div>
            <strong>{t('No smart views yet')}</strong>
            <p>{t('Save your favorite filter combinations to see up-to-date results anytime.')}</p>
          </div>
        )}

        {selected && (
          <div className="drilldown-section">
            <div className="section-heading">
              <div>
                <span className="section-label">{t('View results ·')} {selected.name}</span>
                <h2>{matchCount(items.length)}</h2>
              </div>
            </div>
            {items.length === 0 ? (
              <div className="empty-state compact">
                <strong>{t('No matches in this view')}</strong>
                <p>{t('New items that match these filters will appear here.')}</p>
              </div>
            ) : (
              <div className="item-grid">
                {items.map((item) => (
                  <ItemCard key={item.id} item={item} onOpen={(trigger) => onOpen(item.id, trigger)} />
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

export function DiscoveryPage({
  onOpen,
  onStatus
}: {
  onOpen: (id: string, trigger?: HTMLElement) => void;
  onStatus: (message: string) => void;
}) {
  const [data, setData] = useState<{
    topics: Array<{ topic: string; count: number }>;
    tags: Array<{ name: string; count: number }>;
    timeline: Array<{ day: string; count: number; items: Array<{ id: string; title: string }> }>;
  }>({ topics: [], tags: [], timeline: [] });

  useEffect(() => {
    request('/api/v1/discovery/overview')
      .then(setData)
      .catch((error) => onStatus(error instanceof Error ? error.message : t('Could not load discovery data')));
  }, []);

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>{t('Discover')}</h1>
          <p className="page-subtitle">{t('Explore topics, tags, and the history of your library.')}</p>
        </div>
      </div>

      <div className="discovery-grid">
        <section className="surface-card">
          <div className="section-label">{t('Topic map')}</div>
          {data.topics.length > 0 ? (
            <div className="topic-cloud">
              {data.topics.map((topic) => (
                <span
                  className="topic-bubble"
                  key={topic.topic}
                  style={{ fontSize: `${13 + Math.min(topic.count * 1.5, 9)}px` }}
                >
                  {topic.topic}
                  <small>{formatNumber(topic.count)}</small>
                </span>
              ))}
            </div>
          ) : (
            <p className="muted small-copy empty-inline">{t('Approve AI suggestions on a note to see topics here.')}</p>
          )}
        </section>

        <section className="surface-card">
          <div className="section-label">{t('Tag distribution')}</div>
          {data.tags.length > 0 ? (
            <div className="compact-stat-list">
              {data.tags.map((tag) => (
                <div className="stat-bar-row" key={tag.name}>
                  <strong>#{tag.name}</strong>
                  <span className="count-badge">{itemCount(tag.count)}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted small-copy empty-inline">{t('No tags yet.')}</p>
          )}
        </section>
      </div>

      <section className="surface-card timeline-card">
        <div className="section-label">{t('Timeline')}</div>
        {data.timeline.length > 0 ? (
          <div className="timeline-list">
            {data.timeline.map((day) => (
              <div className="timeline-row" key={day.day}>
                <div className="timeline-date">{new Date(day.day).toLocaleDateString(locale, { timeZone: 'UTC' })}</div>
                <div className="timeline-content">
                  <div className="timeline-count">{itemCount(day.count)}</div>
                  <div className="timeline-items">
                    {day.items.slice(0, 6).map((item) => (
                      <button
                        type="button"
                        className="timeline-chip"
                        key={item.id}
                        onClick={(event) => onOpen(item.id, event.currentTarget)}
                      >
                        {item.title || t('Untitled note')}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted small-copy empty-inline">{t('Start adding notes to see your activity by date.')}</p>
        )}
      </section>
    </div>
  );
}

export function ReviewPage({
  onOpen,
  onStatus
}: {
  onOpen: (id: string, trigger?: HTMLElement) => void;
  onStatus: (message: string) => void;
}) {
  const [queue, setQueue] = useState<
    Array<{ id: string; itemId: string; title: string; body: string; queueType: string; highlights: Array<{ quote: string }> }>
  >([]);

  const load = async () => {
    try {
      const data = await request('/api/v1/review/queue?limit=50');
      setQueue(data.queue ?? []);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not load review queue'));
    }
  };

  useEffect(() => { void load(); }, []);

  const build = async () => {
    try {
      const data = await request('/api/v1/review/queue/build', { method: 'POST', body: JSON.stringify({ queueType: 'review' }) });
      await load();
      onStatus(t('Added to review queue: {count}', { count: data.queued }));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not build review queue'));
    }
  };

  const complete = async (id: string) => {
    await request(`/api/v1/review/queue/${id}/complete`, { method: 'POST' });
    await load();
    onStatus(t('Review complete'));
  };

  const snooze = async (id: string) => {
    await request(`/api/v1/review/queue/${id}/snooze`, { method: 'POST', body: JSON.stringify({ days: 1 }) });
    await load();
    onStatus(t('Deferred until tomorrow'));
  };

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>{t('Review queue')}</h1>
          <p className="page-subtitle">{t('Revisit favorites and highlights now or save them for later.')}</p>
        </div>
        <button type="button" className="primary-button btn-sm" onClick={build}>
          <Icon name="spark" size={14} />
          <span>{t('Build review queue')}</span>
        </button>
      </div>

      {queue.length === 0 ? (
        <div className="empty-state">
          <div className="empty-icon-ring"><Icon name="review" size={24} /></div>
          <strong>{t('Review queue is empty')}</strong>
          <p>{t('Select Build review queue to create cards from your favorites and highlights.')}</p>
        </div>
      ) : (
        <div className="review-list">
          {queue.map((entry) => (
            <article className="review-card" key={entry.id}>
              <div className="review-card-body">
                <span className="meta-chip">{entry.queueType === 'favorite' ? t('Favorite') : entry.queueType === 'highlight' ? t('Highlight') : t('Review')}</span>
                <h3>{entry.title || t('Untitled note')}</h3>
                <blockquote className="review-quote">
                  {entry.highlights?.[0]?.quote || entry.body.slice(0, 220)}
                </blockquote>
              </div>
              <div className="review-actions">
                <button type="button" className="link-button" onClick={(e) => onOpen(entry.itemId, e.currentTarget)}>
                  {t('View source')}
                </button>
                <button type="button" className="secondary-button btn-sm" onClick={() => void snooze(entry.id)}>
                  {t('Review tomorrow')}
                </button>
                <button type="button" className="primary-button btn-sm" onClick={() => void complete(entry.id)}>
                  <Icon name="check" size={14} />
                  <span>{t('Done')}</span>
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

function formatPercent(value: unknown) {
  return Number(value ?? 0).toLocaleString(locale, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function EvaluationsPage({ onStatus }: { onStatus: (message: string) => void }) {
  const [sets, setSets] = useState<Array<{ id: string; name: string; description: string; questionCount: number }>>([]);
  const [setName, setSetName] = useState('');
  const [selectedSet, setSelectedSet] = useState('');
  const [question, setQuestion] = useState('');
  const [runId, setRunId] = useState('');
  const [metrics, setMetrics] = useState<Record<string, number | null> | null>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [running, setRunning] = useState(false);

  const load = async () => {
    try {
      const data = await request('/api/v1/evaluations/sets');
      setSets(data.sets ?? []);
      if (!selectedSet && data.sets?.[0]) setSelectedSet(data.sets[0].id);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not load evaluation sets'));
    }
  };

  useEffect(() => { void load(); }, []);

  const createSet = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await request('/api/v1/evaluations/sets', { method: 'POST', body: JSON.stringify({ name: setName }) });
      setSetName('');
      await load();
      onStatus(t('Evaluation set created'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not create evaluation set'));
    }
  };

  const addQuestion = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedSet || !question.trim()) return;
    try {
      await request(`/api/v1/evaluations/sets/${selectedSet}/questions`, {
        method: 'POST',
        body: JSON.stringify({ question })
      });
      setQuestion('');
      await load();
      onStatus(t('Question added'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not add question'));
    }
  };

  const run = async () => {
    if (!selectedSet || running) return;
    setRunning(true);
    try {
      const data = await request('/api/v1/evaluations/runs', { method: 'POST', body: JSON.stringify({ setId: selectedSet }) });
      setRunId(data.runId);
      setMetrics(data.metrics);
      onStatus(t('Evaluation complete'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Evaluation failed'));
    } finally {
      setRunning(false);
    }
  };

  const importSet = async () => {
    if (!importFile) return;
    try {
      const parsed = JSON.parse(await importFile.text()) as unknown;
      const imported = Array.isArray(parsed)
        ? { name: importFile.name.replace(/\.json$/i, ''), description: '', questions: parsed }
        : (parsed as { name?: string; description?: string; questions?: unknown[] });
      await request('/api/v1/evaluations/sets/import', {
        method: 'POST',
        body: JSON.stringify({
          name: imported.name ?? importFile.name.replace(/\.json$/i, ''),
          description: imported.description ?? '',
          questions: imported.questions ?? []
        })
      });
      setImportFile(null);
      await load();
      onStatus(t('Question set imported'));
    } catch (error) {
      onStatus(t(error instanceof RequestError ? error.source : 'Choose a valid JSON question set.'));
    }
  };

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>{t('AI evaluations')}</h1>
          <p className="page-subtitle">{t('Measure Recall@10, citation accuracy, abstention rate, and average latency using your own questions.')}</p>
        </div>
      </div>

      <div className="settings-stack">
        <section className="surface-card">
          <div className="section-label">{t('Evaluation sets')}</div>
          <form className="inline-create" onSubmit={createSet}>
            <input required value={setName} onChange={(event) => setSetName(event.target.value)} placeholder={t('For example, Project decisions and architecture')} />
            <button type="submit" className="primary-button">{t('Create evaluation set')}</button>
          </form>
          {sets.length > 0 && (
            <div className="evaluation-set-list">
              {sets.map((entry) => (
                <button
                  type="button"
                  className={selectedSet === entry.id ? 'evaluation-set selected' : 'evaluation-set'}
                  key={entry.id}
                  onClick={() => setSelectedSet(entry.id)}
                >
                  <strong>{entry.name}</strong>
                  <small>{t('Questions: {count}', { count: entry.questionCount })}</small>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="surface-card">
          <div className="section-label">{t('Add questions and run evaluations')}</div>
          <form onSubmit={addQuestion}>
            <textarea
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder={t('Enter a question your library should answer…')}
            />
            <div className="row-actions">
              <button className="primary-button btn-sm" type="submit" disabled={!selectedSet}>{t('Add to current set')}</button>
              <button className="secondary-button btn-sm" type="button" onClick={run} disabled={!selectedSet || running}>
                {running ? t('Evaluating…') : t('Run evaluation')}
              </button>
              {runId && (
                <a className="secondary-button btn-sm" href={`${apiBase}/api/v1/evaluations/runs/${runId}/export`}>
                  {t('Export CSV')}
                </a>
              )}
            </div>
          </form>

          <div className="evaluation-import">
            <label className="import-drop">
              <Icon name="file" size={18} />
              <span>{importFile ? t('Selected: {file}', { file: importFile.name }) : t('Choose a JSON question set to import')}</span>
              <input type="file" accept=".json,application/json" onChange={(event) => setImportFile(event.target.files?.[0] ?? null)} />
            </label>
            {importFile && (
              <button type="button" className="primary-button btn-sm" onClick={importSet}>
                {t('Import')} {importFile.name}
              </button>
            )}
          </div>

          {metrics && (
            <div className="metric-grid">
              <div className="metric-card">
                <strong>{formatPercent(metrics.recallAt10)}</strong>
                <small>Recall@10</small>
              </div>
              <div className="metric-card">
                <strong>{metrics.citationAccuracy === null ? t('Not set') : formatPercent(metrics.citationAccuracy)}</strong>
                <small>{t('Citation accuracy')}</small>
              </div>
              <div className="metric-card">
                <strong>{formatPercent(metrics.abstentionRate)}</strong>
                <small>{t('Abstention rate')}</small>
              </div>
              <div className="metric-card">
                <strong>{formatNumber(Math.round(Number(metrics.latencyMs ?? 0)))} ms</strong>
                <small>{t('Average latency')}</small>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
