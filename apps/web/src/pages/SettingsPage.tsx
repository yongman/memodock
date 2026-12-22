import { t, providerLabel, locale } from '../i18n.js';
import { LanguageSelect } from '../components/LanguageSelect.js';
import { FormEvent, useEffect, useState } from 'react';
import { apiBase, request } from '../api.js';
import { Icon } from '../components/Icons.js';
import { McpSettings } from './McpSettings.js';
import type { PrivacyPolicy, ProviderSetting, ThemeMode, User } from '../types.js';

type SettingsTab = 'ai' | 'privacy' | 'tokens' | 'data' | 'account';

export function SettingsPage({
  user,
  showMcp,
  onNavigate,
  theme,
  onThemeChange,
  onStatus,
  onDeleted
}: {
  user: User;
  showMcp: boolean;
  onNavigate: (view: 'settings' | 'mcp') => void;
  theme: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  onStatus: (message: string) => void;
  onDeleted: () => void;
}) {
  const [selectedTab, setTab] = useState<SettingsTab>('ai');
  const tab = showMcp ? 'mcp' : selectedTab;
  const [providers, setProviders] = useState<ProviderSetting[]>([]);
  const [serverDefault, setServerDefault] = useState<Pick<ProviderSetting, 'provider' | 'baseUrl' | 'model'> | null>(null);
  const [providerReady, setProviderReady] = useState(false);
  const [provider, setProvider] = useState('none');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [savedPrivacy, setSavedPrivacy] = useState<{ policy: PrivacyPolicy; hasSavedPolicy: boolean }>();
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
  const savedProvider = providers.find(entry => entry.provider === provider);
  const selectedSetting = savedProvider ?? (serverDefault?.provider === provider ? serverDefault : null);
  const keepKey = savedProvider?.hasApiKey && (savedProvider.baseUrl ?? '') === baseUrl.trim();
  const canActivate = savedPrivacy?.hasSavedPolicy === false && provider !== 'none' && Boolean(model.trim());
  const privacyBlocksChat = savedPrivacy?.hasSavedPolicy && (savedPrivacy.policy.localFirst || !savedPrivacy.policy.cloudAllowed);

  function selectProvider(name: string, setting?: Pick<ProviderSetting, 'baseUrl' | 'model'> | null) {
    setProvider(name);
    setBaseUrl(setting?.baseUrl ?? '');
    setModel(setting?.model ?? '');
    setApiKey('');
  }

  useEffect(() => {
    const loadFailed = (error: unknown) => onStatus(error instanceof Error ? error.message : t('Could not load settings'));
    request('/api/v1/settings/privacy').then(data => {
      setPolicy(data.policy);
      setSavedPrivacy(data);
    }).catch(loadFailed);
    request('/api/v1/settings/api-tokens').then(data => setApiTokens(data.apiTokens ?? [])).catch(loadFailed);
    request('/api/v1/settings/providers')
      .then(providerData => {
        const list: ProviderSetting[] = providerData.providers ?? [];
        setProviders(list);
        setServerDefault(providerData.serverDefault ?? null);
        const activeProvider = list.find((p) => p.isDefault) ?? list[0] ?? providerData.serverDefault;
        if (activeProvider) selectProvider(activeProvider.provider, activeProvider);
        setProviderReady(true);
      })
      .catch(loadFailed);
  }, []);

  const saveProvider = async (action: 'save-only' | 'activate' | 'update') => {
    if (!providerReady || !savedPrivacy) return;
    setProviderReady(false);
    try {
      const saved = await request(`/api/v1/settings/providers/${provider}`, {
        method: 'PUT',
        body: JSON.stringify({
          baseUrl: baseUrl.trim() || undefined,
          model: model.trim() || undefined,
          apiKey: apiKey || undefined,
          action,
          isDefault: true
        })
      });
      setApiKey('');
      setServerDefault(null);
      setProviders([saved.provider, ...providers.filter(entry => entry.provider !== provider)
        .map(entry => ({ ...entry, isDefault: false }))]);
      setSavedPrivacy({ policy: saved.policy, hasSavedPolicy: saved.hasSavedPolicy });
      if (action === 'activate') setPolicy(saved.policy);
      if (provider !== 'none' && !saved.provider.model) {
        onStatus(t('Settings saved. Chat will use local evidence until you enter a model name.'));
      } else if (saved.requiresKey && !saved.provider.hasApiKey) {
        onStatus(t('Enter an API key for this provider to use it in chat.'));
      } else if (provider !== 'none' && (saved.policy.localFirst || !saved.policy.cloudAllowed)) {
        onStatus(t('Provider saved. Privacy settings keep chat in local evidence mode.'));
      } else {
        onStatus(t('Model settings saved. Keys are encrypted on the server.'));
      }
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Save failed'));
    } finally {
      setProviderReady(true);
    }
  };

  const savePrivacy = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const data = await request('/api/v1/settings/privacy', { method: 'PUT', body: JSON.stringify(policy) });
      setPolicy(data.policy);
      setSavedPrivacy({ policy: data.policy, hasSavedPolicy: true });
      onStatus(t('Privacy policy saved'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Save failed'));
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
      onStatus(t('Token created. Copy it now.'));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not create token'));
    }
  };

  const deleteAccount = async () => {
    if (!window.confirm(t('Delete this account and all items, attachments, indexes, conversations, tokens, and shares?'))) return;
    const password = window.prompt(t('Enter your current password to confirm deletion'));
    if (!password) return;
    try {
      await request('/api/v1/auth/account', {
        method: 'DELETE',
        body: JSON.stringify({ password, confirmEmail: user.email })
      });
      onDeleted();
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Could not delete account'));
    }
  };

  const importData = async () => {
    if (!importFile) return;
    const form = new FormData();
    form.append('file', importFile);
    try {
      const data = await request('/api/v1/import', { method: 'POST', body: form });
      setImportFile(null);
      onStatus(t('Imported: {count}', { count: data.imported }));
    } catch (error) {
      onStatus(error instanceof Error ? error.message : t('Import failed'));
    }
  };

  function selectTab(key: SettingsTab | 'mcp') {
    if (key !== 'mcp') setTab(key);
    onNavigate(key === 'mcp' ? 'mcp' : 'settings');
  }

  const tabs: Array<[SettingsTab | 'mcp', string]> = [
    ['ai', t('Appearance & AI')],
    ['privacy', t('Privacy settings')],
    ['mcp', 'MCP'],
    ['tokens', t('API tokens')],
    ['data', t('Import & export')],
    ['account', t('Account security')]
  ];

  return (
    <div className="page-body">
      <div className="page-heading">
        <div>
          <h1>{t('Settings')}</h1>
          <p className="page-subtitle">{t('Manage appearance, models, privacy, and your data.')}</p>
        </div>
        <a
          className="secondary-button"
          href="https://github.com/yongman/memodock"
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t('GitHub repository (opens in a new tab)')}
        >
          {t('GitHub repository')}
          <Icon name="arrow-up-right" size={14} />
        </a>
      </div>

      <div className="settings-tabs" role="tablist" aria-label={t('Settings sections')}>
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={tab === key ? 'filter-pill active' : 'filter-pill'}
            onClick={() => selectTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'ai' && (
        <div className="settings-stack">
          <section className="surface-card">
            <div className="section-label">{t('Appearance')}</div>
            <label className="language-setting">{t('Language')}<LanguageSelect /></label>
            <p className="muted small-copy">{t('Choose a theme for reading and writing.')}</p>
            <div className="theme-selector">
              {([
                ['light', t('Light paper'), 'sun'],
                ['dark', t('Dark ink'), 'moon'],
                ['system', t('System'), 'monitor']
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
            <div className="section-label">{t('AI provider')}</div>
            <p className="muted small-copy">
              {t('Your API key is stored on the server using AES-256-GCM encryption and is never sent back to the browser. Local evidence mode works without an external key.')}
            </p>
            {serverDefault && (
              <p className="muted small-copy">
                {t('Using server defaults. Saving creates personal settings with a separate API key.')}
              </p>
            )}
            {providers.length > 0 && (
              <div className="configured-providers">
                {providers.map((entry) => (
                  <span key={providerLabel(entry.provider)} className={`meta-chip ${entry.isDefault ? 'is-accent' : ''}`}>
                    {providerLabel(entry.provider)}{entry.model ? ` · ${entry.model}` : ''}{entry.hasApiKey ? ` ${t('· Key configured')}` : ''}
                  </span>
                ))}
              </div>
            )}
            <form onSubmit={event => {
              event.preventDefault();
              void saveProvider(canActivate || privacyBlocksChat ? 'save-only' : 'update');
            }}>
              <label>
                {t('Provider')}
                <select disabled={!providerReady} value={provider} onChange={(event) => {
                  const name = event.target.value;
                  selectProvider(name, [...providers, serverDefault].find(entry => entry?.provider === name));
                }}>
                  <option value="none">{t('No AI / local evidence')}</option>
                  <option value="openai-compatible">{t('OpenAI-compatible')}</option>
                  <option value="anthropic">Anthropic</option>
                  <option value="ollama">{providerLabel('ollama')}</option>
                  <option value="custom">{t('Custom OpenAI-compatible provider')}</option>
                </select>
              </label>
              {provider !== 'none' && (
                <>
                  <label>
                    {t('Endpoint URL')}
                    <input
                      value={baseUrl}
                      onChange={(event) => setBaseUrl(event.target.value)}
                      placeholder={selectedSetting?.baseUrl === null
                        ? t('Leave blank to keep the default endpoint')
                        : 'https://api.example.com'}
                    />
                  </label>
                  {(provider === 'openai-compatible' || provider === 'custom') && (
                    <p className="muted small-copy">{t('Enter an HTTP or HTTPS address directly. No host or port approval is needed.')}</p>
                  )}
                  <label>
                    {t('Model name')}
                    <input value={model} onChange={(event) => setModel(event.target.value)} placeholder={t('For example, gpt-4o-mini / claude-3-5-sonnet / qwen2.5')} />
                  </label>
                  <label>
                    {t('API Key')}
                    <input value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={keepKey ? t('Leave blank to keep the existing key') : ''} type="password" />
                  </label>
                  {savedProvider?.hasApiKey && !keepKey && (
                    <p className="muted small-copy">{t('Changing the URL clears the saved key. Enter a key for the new address if needed.')}</p>
                  )}
                  {canActivate && (
                    <p className="muted small-copy">
                      {t('Using the model turns off local-first processing. Q&A and evaluations send your question and matching standard items to the provider. Cloud indexing can also process standard items.')}
                    </p>
                  )}
                  {privacyBlocksChat && (
                    <p className="muted small-copy">
                      {t('To use this model, allow cloud processing and turn off local-first processing in Privacy settings.')}
                      {' '}<button type="button" className="secondary-button btn-sm" onClick={() => setTab('privacy')}>{t('Privacy settings')}</button>
                    </p>
                  )}
                </>
              )}
              <div className="row-actions">
                {canActivate && (
                  <button className="primary-button" disabled={!providerReady} type="button" onClick={() => void saveProvider('activate')}>
                    {t('Save and use model')}
                  </button>
                )}
                <button className={canActivate ? 'secondary-button' : 'primary-button'} disabled={!providerReady || !savedPrivacy} type="submit">
                  {canActivate ? t('Save only') : t('Save provider settings')}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {tab === 'privacy' && (
        <section className="surface-card">
          <div className="section-label">{t('Privacy and data processing')}</div>
          <p className="muted small-copy">{t('This policy applies to Q&A, evaluations, and vector indexing. Local-only items sync to your MemoDock server and are excluded from cloud requests.')}</p>
          <form onSubmit={savePrivacy}>
            <label className="check-card">
              <input
                type="checkbox"
                checked={policy.cloudAllowed}
                onChange={(event) => setPolicy({ ...policy, cloudAllowed: event.target.checked })}
              />
              <div>
                <strong>{t('Allow cloud models to process eligible content')}</strong>
                <small>{t('Cloud Q&A and evaluations send the original question. Disable this option and save before running private evaluations.')}</small>
              </div>
            </label>
            <label className="check-card">
              <input
                type="checkbox"
                checked={policy.localFirst}
                onChange={(event) => setPolicy({ ...policy, localFirst: event.target.checked })}
              />
              <div>
                <strong>{t('Prefer local models or local evidence')}</strong>
                <small>{t('Process Q&A, evaluations, and vector indexing on your MemoDock server.')}</small>
              </div>
            </label>
            <div className="edit-two-col">
              <label>
                {t('Sensitive content policy')}
                <select
                  value={policy.cloudContentScope}
                  onChange={(event) => setPolicy({ ...policy, cloudContentScope: event.target.value as PrivacyPolicy['cloudContentScope'] })}
                >
                  <option value="standard_only">{t('Send only standard content to cloud models')}</option>
                  <option value="all">{t('Allow standard and sensitive content in cloud requests')}</option>
                </select>
              </label>
              <label>
                {t('Default privacy for new captures')}
                <select
                  value={policy.defaultPrivacyClass}
                  onChange={(event) => setPolicy({ ...policy, defaultPrivacyClass: event.target.value as PrivacyPolicy['defaultPrivacyClass'] })}
                >
                  <option value="standard">{t('Apply account policy')}</option>
                  <option value="sensitive">{t('Sensitive content')}</option>
                  <option value="local_only">{t('Process locally only')}</option>
                </select>
              </label>
            </div>
            <div className="row-actions">
              <button className="primary-button" type="submit">{t('Save privacy policy')}</button>
            </div>
          </form>
        </section>
      )}

      {tab === 'mcp' && (
        <McpSettings
          onStatus={onStatus}
          onOpenTokens={() => {
            onStatus('');
            setTokenType('mcp');
            setNewToken('');
            selectTab('tokens');
            window.scrollTo(0, 0);
          }}
        />
      )}

      {tab === 'tokens' && (
        <section className="surface-card">
          <div className="section-label">{t('API tokens')}</div>
          <p className="muted small-copy">{t('The full token appears only once. Revocation takes effect immediately.')}</p>
          <form className="inline-create" onSubmit={createToken}>
            <select aria-label={t('Token purpose')} value={tokenType} onChange={event => setTokenType(event.target.value)}>
              <option value="api">{t('API · Clipping, search, and sync')}</option>
              <option value="mcp">{t('MCP · Notes and agent memories')}</option>
            </select>
            {tokenType === 'mcp' && <span className="muted small-copy">{t('Agents can read, create, edit, and delete this account’s notes and memories.')}</span>}
            <input aria-label={t('Token name')} required maxLength={80} value={tokenName} onChange={(event) => setTokenName(event.target.value)} placeholder={t('Token name')} />
            <button className="primary-button" type="submit">{t('Create token')}</button>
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
                    onStatus(t('Token copied to clipboard'));
                  } catch {
                    onStatus(t('Select the entire token and copy it manually.'));
                  }
                }}
              >
                <Icon name="copy" size={13} />
                <span>{t('Copy')}</span>
              </button>
            </div>
          )}

          <div className="token-list">
            {apiTokens.length === 0 ? (
              <p className="muted small-copy empty-inline">{t('No API tokens yet.')}</p>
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
                        onStatus(t('Token revoked'));
                      } catch {
                        onStatus(t('Could not revoke token. Try again.'));
                      }
                    }}
                  >
                    {t('Revoke')}
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      )}

      {tab === 'data' && (
        <section className="surface-card">
          <div className="section-label">{t('Import & export')}</div>
          <p className="muted small-copy">{t('Export all your items, tags, and collections, or restore a JSON, Markdown, or ZIP backup.')}</p>
          <div className="export-actions">
            <a className="secondary-button" href={`${apiBase}/api/v1/export?format=json`}>{t('Export JSON')}</a>
            <a className="secondary-button" href={`${apiBase}/api/v1/export?format=markdown&language=${locale}`}>{t('Export Markdown')}</a>
            <a className="secondary-button" href={`${apiBase}/api/v1/account/backup?format=zip&language=${locale}`}>{t('Download full ZIP backup')}</a>
          </div>
          <label className="import-drop">
            <Icon name="file" size={18} />
            <span>{importFile ? t('Ready to import: {file}', { file: importFile.name }) : t('Choose a JSON, Markdown, or ZIP backup')}</span>
            <input type="file" accept=".json,.md,.markdown,.zip" onChange={(event) => setImportFile(event.target.files?.[0] ?? null)} />
          </label>
          {importFile && (
            <div className="row-actions">
              <button type="button" className="primary-button" onClick={importData}>{t('Import file')} {importFile.name}</button>
            </div>
          )}
        </section>
      )}

      {tab === 'account' && (
        <section className="surface-card danger-card">
          <div className="section-label">{t('Account deletion')}</div>
          <p className="muted small-copy">
            {t('Signed in as')} <strong>{user.displayName}</strong> ({user.email}){t('. Deleting your account removes all notes, attachments, full-text and vector indexes, conversations, provider keys, API tokens, and public shares.')}
          </p>
          <button type="button" className="danger-button" onClick={deleteAccount}>
            <Icon name="trash" size={14} />
            <span>{t('Permanently delete my account')}</span>
          </button>
        </section>
      )}
    </div>
  );
}
