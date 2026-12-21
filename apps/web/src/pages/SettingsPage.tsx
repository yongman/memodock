import { FormEvent, useEffect, useState } from 'react';
import { apiBase, request } from '../api.js';
import { Icon } from '../components/Icons.js';
import type { PrivacyPolicy, ProviderSetting, ThemeMode, User } from '../types.js';

type SettingsTab = 'ai' | 'privacy' | 'tokens' | 'data' | 'account';

export function SettingsPage({
  user,
  theme,
  onThemeChange,
  onStatus,
  onDeleted
}: {
  user: User;
  theme: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  onStatus: (message: string) => void;
  onDeleted: () => void;
}) {
  const [tab, setTab] = useState<SettingsTab>('ai');
  const [providers, setProviders] = useState<ProviderSetting[]>([]);
  const [provider, setProvider] = useState('none');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [policy, setPolicy] = useState<PrivacyPolicy>({
    cloudAllowed: true,
    localFirst: true,
    cloudContentScope: 'standard_only',
    defaultPrivacyClass: 'standard'
  });
  const [apiTokens, setApiTokens] = useState<Array<{ id: string; name: string; tokenPrefix: string; scopes: string[] }>>([]);
  const [tokenName, setTokenName] = useState('');
  const [tokenType, setTokenType] = useState('api');
  const [newToken, setNewToken] = useState('');
  const [importFile, setImportFile] = useState<File | null>(null);

  useEffect(() => {
    Promise.all([
      request('/api/v1/settings/privacy'),
      request('/api/v1/settings/api-tokens'),
      request('/api/v1/settings/providers').catch(() => ({ providers: [] }))
    ])
      .then(([privacyData, tokenData, providerData]) => {
        if (privacyData?.policy) setPolicy(privacyData.policy);
        setApiTokens(tokenData?.apiTokens ?? []);
        const list: ProviderSetting[] = providerData?.providers ?? [];
        setProviders(list);
        const activeProvider = list.find((p) => p.isDefault) ?? list[0];
        if (activeProvider) {
          setProvider(activeProvider.provider);
          setBaseUrl(activeProvider.baseUrl ?? '');
          setModel(activeProvider.model ?? '');
        }
      })
      .catch((error) => onStatus(error instanceof Error ? error.message : '设置读取失败'));
  }, []);

  const saveProvider = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await request(`/api/v1/settings/providers/${provider}`, {
        method: 'PUT',
        body: JSON.stringify({
          baseUrl: baseUrl || undefined,
          model: model || undefined,
          apiKey: apiKey || undefined,
          isDefault: true
        })
      });
      setApiKey('');
      const refreshed = await request('/api/v1/settings/providers').catch(() => ({ providers }));
      setProviders(refreshed.providers ?? []);
      onStatus('模型设置已保存，密钥仅加密存储在服务端');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '保存失败');
    }
  };

  const savePrivacy = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const data = await request('/api/v1/settings/privacy', { method: 'PUT', body: JSON.stringify(policy) });
      setPolicy(data.policy);
      onStatus('隐私策略已保存');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '保存失败');
    }
  };

  const createToken = async (event: FormEvent) => {
    event.preventDefault();
    if (!tokenName.trim()) return;
    try {
      const data = await request('/api/v1/settings/api-tokens', {
        method: 'POST',
        body: JSON.stringify({
          name: tokenName.trim(),
          scopes: tokenType === 'mcp' ? ['mcp'] : ['items:read', 'items:write', 'search:read', 'sync:read', 'sync:write']
        })
      });
      setApiTokens((current) => [data.apiToken, ...current]);
      setNewToken(data.token);
      setTokenName('');
      onStatus('Token 已创建，请立即复制保存');
    } catch (error) {
      onStatus(error instanceof Error ? error.message : 'Token 创建失败');
    }
  };

  const deleteAccount = async () => {
    if (!window.confirm('删除账户会级联清理所有内容、附件、索引、会话、Token 和分享记录。确定继续吗？')) return;
    const password = window.prompt('输入当前密码确认删除');
    if (!password) return;
    try {
      await request('/api/v1/auth/account', {
        method: 'DELETE',
        body: JSON.stringify({ password, confirmEmail: user.email })
      });
      onDeleted();
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '账户删除失败');
    }
  };

  const importData = async () => {
    if (!importFile) return;
    const form = new FormData();
    form.append('file', importFile);
    try {
      const data = await request('/api/v1/import', { method: 'POST', body: form });
      setImportFile(null);
      onStatus(`已导入 ${data.imported} 条内容`);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : '导入失败');
    }
  };

  const tabs: Array<[SettingsTab, string]> = [
    ['ai', '外观与 AI 模型'],
    ['privacy', '隐私处理范围'],
    ['tokens', '开放 API Token'],
    ['data', '数据导出与迁移'],
    ['account', '账号安全']
  ];

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>设置</h1>
          <p className="page-subtitle">掌控你的外观偏好、模型通道、隐私边界与个人数据主权。</p>
        </div>
        <a
          className="secondary-button"
          href="https://github.com/yongman/memodock"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="GitHub 开源仓库（在新标签页打开）"
        >
          GitHub 开源仓库
          <Icon name="arrow-up-right" size={14} />
        </a>
      </div>

      <div className="settings-tabs" role="tablist" aria-label="设置分类">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={tab === key ? 'filter-pill active' : 'filter-pill'}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'ai' && (
        <div className="settings-stack">
          <section className="surface-card">
            <div className="section-label">界面外观</div>
            <p className="muted small-copy">选择最适合你当前阅读与写作环境的光感主题。</p>
            <div className="theme-selector">
              {([
                ['light', '温润纸感', 'sun'],
                ['dark', '松烟深墨', 'moon'],
                ['system', '跟随系统', 'monitor']
              ] as const).map(([mode, label, icon]) => (
                <button
                  key={mode}
                  type="button"
                  className={theme === mode ? 'theme-option active' : 'theme-option'}
                  onClick={() => onThemeChange(mode)}
                >
                  <Icon name={icon} size={17} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="surface-card">
            <div className="section-label">AI Provider 通道</div>
            <p className="muted small-copy">
              API Key 仅提交至服务端并经 AES-256-GCM 加密存储，不会回传浏览器。无外部密钥时仍可使用本地证据模式。
            </p>
            {providers.length > 0 && (
              <div className="configured-providers">
                {providers.map((entry) => (
                  <span key={entry.provider} className={`meta-chip ${entry.isDefault ? 'is-accent' : ''}`}>
                    {entry.provider}{entry.model ? ` · ${entry.model}` : ''}{entry.hasApiKey ? ' · 已配置密钥' : ''}
                  </span>
                ))}
              </div>
            )}
            <form onSubmit={saveProvider}>
              <label>
                Provider
                <select value={provider} onChange={(event) => setProvider(event.target.value)}>
                  <option value="none">无 AI / 本地证据模式</option>
                  <option value="openai-compatible">OpenAI-compatible</option>
                  <option value="anthropic">Anthropic</option>
                  <option value="ollama">Ollama（本机 / 局域网）</option>
                  <option value="custom">自定义 OpenAI-compatible</option>
                </select>
              </label>
              {provider !== 'none' && (
                <>
                  <label>
                    Endpoint URL
                    <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.example.com" />
                  </label>
                  <label>
                    模型名称
                    <input value={model} onChange={(event) => setModel(event.target.value)} placeholder="例如 gpt-4o-mini / claude-3-5-sonnet / qwen2.5" />
                  </label>
                  <label>
                    API Key
                    <input value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="留空则保留已有密钥" type="password" />
                  </label>
                </>
              )}
              <div className="row-actions">
                <button className="primary-button" type="submit">保存 Provider 设置</button>
              </div>
            </form>
          </section>
        </div>
      )}

      {tab === 'privacy' && (
        <section className="surface-card">
          <div className="section-label">隐私与数据处理边界</div>
          <p className="muted small-copy">问答、评测和向量索引都遵循此策略。「仅本机处理」的条目仍会同步到你的知迹服务器，但会从云端模型请求中排除。</p>
          <form onSubmit={savePrivacy}>
            <label className="check-card">
              <input
                type="checkbox"
                checked={policy.cloudAllowed}
                onChange={(event) => setPolicy({ ...policy, cloudAllowed: event.target.checked })}
              />
              <div>
                <strong>允许云端模型处理符合策略的内容</strong>
                <small>云端问答和评测会发送问题原文。运行私密评测前，请关闭此选项并保存隐私策略。</small>
              </div>
            </label>
            <label className="check-card">
              <input
                type="checkbox"
                checked={policy.localFirst}
                onChange={(event) => setPolicy({ ...policy, localFirst: event.target.checked })}
              />
              <div>
                <strong>优先使用本地模型或本地证据模式</strong>
                <small>开启后，问答、评测和向量索引都在知迹服务器上处理。</small>
              </div>
            </label>
            <div className="edit-two-col">
              <label>
                敏感内容策略
                <select
                  value={policy.cloudContentScope}
                  onChange={(event) => setPolicy({ ...policy, cloudContentScope: event.target.value as PrivacyPolicy['cloudContentScope'] })}
                >
                  <option value="standard_only">仅允许标准内容使用云端模型</option>
                  <option value="all">允许标准和敏感内容使用云端模型</option>
                </select>
              </label>
              <label>
                新捕获内容默认分类
                <select
                  value={policy.defaultPrivacyClass}
                  onChange={(event) => setPolicy({ ...policy, defaultPrivacyClass: event.target.value as PrivacyPolicy['defaultPrivacyClass'] })}
                >
                  <option value="standard">按策略处理</option>
                  <option value="sensitive">敏感内容</option>
                  <option value="local_only">仅本机处理</option>
                </select>
              </label>
            </div>
            <div className="row-actions">
              <button className="primary-button" type="submit">保存隐私策略</button>
            </div>
          </form>
        </section>
      )}

      {tab === 'tokens' && (
        <section className="surface-card">
          <div className="section-label">开放 API Token</div>
          <p className="muted small-copy">完整 Token 仅在创建时展示一次。撤销后立即失效。</p>
          <form className="inline-create" onSubmit={createToken}>
            <select aria-label="Token 用途" value={tokenType} onChange={event => setTokenType(event.target.value)}>
              <option value="api">开放 API · 剪藏、检索与同步</option>
              <option value="mcp">MCP · 笔记与 Agent 记忆</option>
            </select>
            {tokenType === 'mcp' && <span className="muted small-copy">允许 Agent 读取、新建、修改和删除本账号的笔记与记忆。</span>}
            <input aria-label="Token 名称" required maxLength={80} value={tokenName} onChange={(event) => setTokenName(event.target.value)} placeholder="Token 名称" />
            <button className="primary-button" type="submit">创建 Token</button>
          </form>

          {newToken && (
            <div className="copy-token-box">
              <code>{newToken}</code>
              <button
                type="button"
                className="ghost-xs"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(newToken);
                    onStatus('Token 已复制到剪贴板');
                  } catch {
                    onStatus('请选中完整 Token 手动复制');
                  }
                }}
              >
                <Icon name="copy" size={13} />
                <span>复制</span>
              </button>
            </div>
          )}

          <div className="token-list">
            {apiTokens.length === 0 ? (
              <p className="muted small-copy empty-inline">还没有创建 API Token。</p>
            ) : (
              apiTokens.map((token) => (
                <div className="token-row" key={token.id}>
                  <div>
                    <strong>{token.name}</strong>
                    <small className="mono-small">{token.scopes.includes('mcp') ? 'MCP' : 'API'} · {token.tokenPrefix}…</small>
                  </div>
                  <button
                    type="button"
                    className="danger-button btn-sm"
                    onClick={async () => {
                      try {
                        await request(`/api/v1/settings/api-tokens/${token.id}`, { method: 'DELETE' });
                        setApiTokens((current) => current.filter((item) => item.id !== token.id));
                        if (newToken.startsWith(token.tokenPrefix)) setNewToken('');
                        onStatus('Token 已撤销');
                      } catch {
                        onStatus('Token 撤销失败，请重试');
                      }
                    }}
                  >
                    撤销
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      )}

      {tab === 'data' && (
        <section className="surface-card">
          <div className="section-label">数据导出与迁移</div>
          <p className="muted small-copy">你的数据完全属于你。随时导出全部未删除内容、标签和集合，或从 JSON / Markdown / ZIP 备份一键恢复。</p>
          <div className="export-actions">
            <a className="secondary-button" href={`${apiBase}/api/v1/export?format=json`}>导出 JSON</a>
            <a className="secondary-button" href={`${apiBase}/api/v1/export?format=markdown`}>导出 Markdown</a>
            <a className="secondary-button" href={`${apiBase}/api/v1/account/backup?format=zip`}>下载完整备份 ZIP</a>
          </div>
          <label className="import-drop">
            <Icon name="file" size={18} />
            <span>{importFile ? `准备导入：${importFile.name}` : '点击选择 JSON / Markdown / ZIP 备份文件'}</span>
            <input type="file" accept=".json,.md,.markdown,.zip" onChange={(event) => setImportFile(event.target.files?.[0] ?? null)} />
          </label>
          {importFile && (
            <div className="row-actions">
              <button type="button" className="primary-button" onClick={importData}>开始导入 {importFile.name}</button>
            </div>
          )}
        </section>
      )}

      {tab === 'account' && (
        <section className="surface-card danger-card">
          <div className="section-label">账号与不可逆操作</div>
          <p className="muted small-copy">
            当前登录账号：<strong>{user.displayName}</strong>（{user.email}）。删除账户将级联清除所有笔记、附件、全文与向量索引、对话、Provider 密钥、API Token 及公开分享。
          </p>
          <button type="button" className="danger-button" onClick={deleteAccount}>
            <Icon name="trash" size={14} />
            <span>永久删除我的账户</span>
          </button>
        </section>
      )}
    </div>
  );
}
