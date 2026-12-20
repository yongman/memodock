import { FormEvent, useEffect, useState } from 'react';
import { apiBase, request } from '../api.js';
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

  const load = async () => {
    try {
      const data = await request('/api/v1/smart-views');
      setViews(data.views ?? []);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '读取智能视图失败');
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
      onStatus('智能视图已保存');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '保存智能视图失败');
    }
  };

  const openView = async (view: SmartView) => {
    try {
      const data = await request(`/api/v1/smart-views/${view.id}/items`);
      setSelected(view);
      setItems(data.items ?? []);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '读取视图内容失败');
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
      onStatus('智能视图已删除');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '删除智能视图失败');
    }
  };

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>智能视图</h1>
          <p className="page-subtitle">保存标签、类型、来源域名与时间范围的动态检索规则，新内容会自动归入。</p>
        </div>
        <button type="button" className="primary-button btn-sm" onClick={() => setShowBuilder((v) => !v)}>
          <Icon name={showBuilder ? 'close' : 'plus'} size={14} />
          <span>{showBuilder ? '收起新建' : '新建视图'}</span>
        </button>
      </div>

      {(showBuilder || views.length === 0) && (
        <section className="surface-card smart-view-builder">
          <div className="section-label">定义动态筛选条件</div>
          <form onSubmit={create}>
            <div className="inline-create">
              <input required value={name} onChange={(event) => setName(event.target.value)} placeholder="视图名称，例如「最近的网页剪藏」" />
              <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="一句描述（可选）" />
              <button type="submit" className="primary-button">保存视图</button>
            </div>
            <div className="filter-grid">
              <input value={query.q} onChange={(event) => setQuery({ ...query, q: event.target.value })} placeholder="关键词" />
              <select value={query.in} onChange={(event) => setQuery({ ...query, in: event.target.value })}>
                <option value="all">全部范围</option>
                <option value="inbox">Inbox</option>
                <option value="favorites">收藏</option>
                <option value="archived">归档</option>
              </select>
              <select value={query.type} onChange={(event) => setQuery({ ...query, type: event.target.value })}>
                <option value="">全部类型</option>
                <option value="note">文字笔记</option>
                <option value="link">链接</option>
                <option value="clip">剪藏</option>
                <option value="image">图片</option>
                <option value="file">文件</option>
              </select>
              <select value={query.tagId} onChange={(event) => setQuery({ ...query, tagId: event.target.value })}>
                <option value="">全部标签</option>
                {tags.map((tag) => <option value={tag.id} key={tag.id}>#{tag.name}</option>)}
              </select>
              <select value={query.collectionId} onChange={(event) => setQuery({ ...query, collectionId: event.target.value })}>
                <option value="">全部集合</option>
                {collections.map((collection) => <option value={collection.id} key={collection.id}>{collection.name}</option>)}
              </select>
              <input value={query.sourceDomain} onChange={(event) => setQuery({ ...query, sourceDomain: event.target.value })} placeholder="来源域名" />
              <input type="date" value={query.after} onChange={(event) => setQuery({ ...query, after: event.target.value })} aria-label="起始日期" />
              <input type="date" value={query.before} onChange={(event) => setQuery({ ...query, before: event.target.value })} aria-label="结束日期" />
            </div>
          </form>
        </section>
      )}

      <section className="library-section">
        <div className="section-heading">
          <div>
            <span className="section-label">已保存视图</span>
            <h2>{views.length} 个视图</h2>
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
                  <small>{view.description || JSON.stringify(view.query)}</small>
                </div>
                <button
                  type="button"
                  className="ghost-icon-btn is-danger org-delete-btn"
                  onClick={(e) => { e.stopPropagation(); void remove(view); }}
                  aria-label={`删除 ${view.name}`}
                  title="删除"
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty-state compact">
            <div className="empty-icon-ring"><Icon name="spark" size={22} /></div>
            <strong>还没有智能视图</strong>
            <p>把常用的过滤组合保存下来，随时一键查看动态结果。</p>
          </div>
        )}

        {selected && (
          <div className="drilldown-section">
            <div className="section-heading">
              <div>
                <span className="section-label">视图结果 · {selected.name}</span>
                <h2>{items.length} 条匹配内容</h2>
              </div>
            </div>
            {items.length === 0 ? (
              <div className="empty-state compact">
                <strong>当前视图暂无匹配条目</strong>
                <p>后续捕获符合条件的内容时会自动出现在这里。</p>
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
      .catch((error) => onStatus(error instanceof Error ? error.message : '读取知识发现失败'));
  }, []);

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>知识发现</h1>
          <p className="page-subtitle">从已确认的主题、标签密度和时间脉络中，回看你的知识沉淀轨迹。</p>
        </div>
      </div>

      <div className="discovery-grid">
        <section className="surface-card">
          <div className="section-label">主题星图</div>
          {data.topics.length > 0 ? (
            <div className="topic-cloud">
              {data.topics.map((topic) => (
                <span
                  className="topic-bubble"
                  key={topic.topic}
                  style={{ fontSize: `${13 + Math.min(topic.count * 1.5, 9)}px` }}
                >
                  {topic.topic}
                  <small>{topic.count}</small>
                </span>
              ))}
            </div>
          ) : (
            <p className="muted small-copy empty-inline">在笔记详情中确认 AI 整理建议后，这里会汇聚你的知识主题。</p>
          )}
        </section>

        <section className="surface-card">
          <div className="section-label">标签分布</div>
          {data.tags.length > 0 ? (
            <div className="compact-stat-list">
              {data.tags.map((tag) => (
                <div className="stat-bar-row" key={tag.name}>
                  <strong>#{tag.name}</strong>
                  <span className="count-badge">{tag.count} 条</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted small-copy empty-inline">还没有标签记录。</p>
          )}
        </section>
      </div>

      <section className="surface-card timeline-card">
        <div className="section-label">记录时间线</div>
        {data.timeline.length > 0 ? (
          <div className="timeline-list">
            {data.timeline.map((day) => (
              <div className="timeline-row" key={day.day}>
                <div className="timeline-date">{new Date(day.day).toLocaleDateString('zh-CN')}</div>
                <div className="timeline-content">
                  <div className="timeline-count">{day.count} 条记录</div>
                  <div className="timeline-items">
                    {day.items.slice(0, 6).map((item) => (
                      <button
                        type="button"
                        className="timeline-chip"
                        key={item.id}
                        onClick={(event) => onOpen(item.id, event.currentTarget)}
                      >
                        {item.title || '未命名笔记'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted small-copy empty-inline">开始记录后，这里会按日期串联你的知识足迹。</p>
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
      onStatus(error instanceof Error ? error.message : '读取复习队列失败');
    }
  };

  useEffect(() => { void load(); }, []);

  const build = async () => {
    try {
      const data = await request('/api/v1/review/queue/build', { method: 'POST', body: JSON.stringify({ queueType: 'review' }) });
      await load();
      onStatus(`已加入 ${data.queued} 条可复习内容`);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '生成复习队列失败');
    }
  };

  const complete = async (id: string) => {
    await request(`/api/v1/review/queue/${id}/complete`, { method: 'POST' });
    await load();
    onStatus('已完成本次回看');
  };

  const snooze = async (id: string) => {
    await request(`/api/v1/review/queue/${id}/snooze`, { method: 'POST', body: JSON.stringify({ days: 1 }) });
    await load();
    onStatus('已推迟到明天再看');
  };

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>复习队列</h1>
          <p className="page-subtitle">将收藏与高亮片段转化为轻量回看节奏，随时完成或延后。</p>
        </div>
        <button type="button" className="primary-button btn-sm" onClick={build}>
          <Icon name="spark" size={14} />
          <span>生成复习队列</span>
        </button>
      </div>

      {queue.length === 0 ? (
        <div className="empty-state">
          <div className="empty-icon-ring"><Icon name="review" size={24} /></div>
          <strong>复习队列为空</strong>
          <p>点击右上角「生成复习队列」，从你的收藏与高亮批注中抽取回看卡片。</p>
        </div>
      ) : (
        <div className="review-list">
          {queue.map((entry) => (
            <article className="review-card" key={entry.id}>
              <div className="review-card-body">
                <span className="meta-chip">{entry.queueType}</span>
                <h3>{entry.title || '未命名笔记'}</h3>
                <blockquote className="review-quote">
                  {entry.highlights?.[0]?.quote || entry.body.slice(0, 220)}
                </blockquote>
              </div>
              <div className="review-actions">
                <button type="button" className="link-button" onClick={(e) => onOpen(entry.itemId, e.currentTarget)}>
                  查看原文
                </button>
                <button type="button" className="secondary-button btn-sm" onClick={() => void snooze(entry.id)}>
                  明天再看
                </button>
                <button type="button" className="primary-button btn-sm" onClick={() => void complete(entry.id)}>
                  <Icon name="check" size={14} />
                  <span>完成</span>
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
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
      onStatus(error instanceof Error ? error.message : '读取评测集失败');
    }
  };

  useEffect(() => { void load(); }, []);

  const createSet = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await request('/api/v1/evaluations/sets', { method: 'POST', body: JSON.stringify({ name: setName }) });
      setSetName('');
      await load();
      onStatus('评测集已创建');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '创建评测集失败');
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
      onStatus('问题已加入评测集');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '加入问题失败');
    }
  };

  const run = async () => {
    if (!selectedSet || running) return;
    setRunning(true);
    try {
      const data = await request('/api/v1/evaluations/runs', { method: 'POST', body: JSON.stringify({ setId: selectedSet }) });
      setRunId(data.runId);
      setMetrics(data.metrics);
      onStatus('评测运行完成');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '运行评测失败');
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
      onStatus('个人问题集已导入');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '导入问题集失败');
    }
  };

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>AI 评测</h1>
          <p className="page-subtitle">用你自己的问题集量化 Recall@10、引用正确率、无答案拒答率与平均延迟。</p>
        </div>
      </div>

      <div className="settings-stack">
        <section className="surface-card">
          <div className="section-label">评测集</div>
          <form className="inline-create" onSubmit={createSet}>
            <input required value={setName} onChange={(event) => setSetName(event.target.value)} placeholder="例如：项目决策与架构集" />
            <button type="submit" className="primary-button">创建评测集</button>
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
                  <small>{entry.questionCount} 个问题</small>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="surface-card">
          <div className="section-label">添加问题与运行评测</div>
          <form onSubmit={addQuestion}>
            <textarea
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="输入一个应该能从你的知识库找到答案的问题…"
            />
            <div className="row-actions">
              <button className="primary-button btn-sm" type="submit" disabled={!selectedSet}>加入当前评测集</button>
              <button className="secondary-button btn-sm" type="button" onClick={run} disabled={!selectedSet || running}>
                {running ? '评测运行中…' : '运行评测'}
              </button>
              {runId && (
                <a className="secondary-button btn-sm" href={`${apiBase}/api/v1/evaluations/runs/${runId}/export`}>
                  导出结果 CSV
                </a>
              )}
            </div>
          </form>

          <div className="evaluation-import">
            <label className="import-drop">
              <Icon name="file" size={18} />
              <span>{importFile ? `已选择：${importFile.name}` : '点击选择 JSON 问题集文件导入'}</span>
              <input type="file" accept=".json,application/json" onChange={(event) => setImportFile(event.target.files?.[0] ?? null)} />
            </label>
            {importFile && (
              <button type="button" className="primary-button btn-sm" onClick={importSet}>
                导入 {importFile.name}
              </button>
            )}
          </div>

          {metrics && (
            <div className="metric-grid">
              <div className="metric-card">
                <strong>{(Number(metrics.recallAt10 ?? 0) * 100).toFixed(1)}%</strong>
                <small>Recall@10</small>
              </div>
              <div className="metric-card">
                <strong>{metrics.citationAccuracy === null ? '未设定' : `${(Number(metrics.citationAccuracy) * 100).toFixed(1)}%`}</strong>
                <small>引用正确率</small>
              </div>
              <div className="metric-card">
                <strong>{(Number(metrics.abstentionRate ?? 0) * 100).toFixed(1)}%</strong>
                <small>无答案拒答率</small>
              </div>
              <div className="metric-card">
                <strong>{Math.round(Number(metrics.latencyMs ?? 0))} ms</strong>
                <small>平均延迟</small>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
