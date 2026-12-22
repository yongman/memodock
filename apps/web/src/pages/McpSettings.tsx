import { apiBase } from '../api.js';
import { Icon } from '../components/Icons.js';
import { t } from '../i18n.js';

export function McpSettings({ onOpenTokens, onStatus }: {
  onOpenTokens: () => void;
  onStatus: (message: string) => void;
}) {
  const base = new URL(`${apiBase.replace(/\/$/, '')}/`, location.origin);
  const endpoint = new URL('api/v1/mcp', base).href;
  const command = `codex mcp add memodock --url '${endpoint.replaceAll("'", '%27')}' --bearer-token-env-var MEMODOCK_MCP_TOKEN &&
(read -rsp 'MemoDock Token > ' token && MEMODOCK_MCP_TOKEN="$token" codex)`;

  function snippet(text: string, label: string) {
    async function copy() {
      try {
        await navigator.clipboard.writeText(text);
        onStatus(t('Copied to clipboard'));
      } catch {
        onStatus(t('Select the text and copy it manually.'));
      }
    }

    return (
      <div className="mcp-snippet">
        <code>{text}</code>
        <button type="button" className="ghost-xs" onClick={copy}>
          <Icon name="copy" size={13} />
          {label}
        </button>
      </div>
    );
  }

  return (
    <div className="settings-stack mcp-settings" role="tabpanel" aria-label="MCP">
      <section className="surface-card">
        <h2>{t('MCP connection')}</h2>
        <p>{t('Connect a trusted agent to search, read, create, edit and delete notes and shared agent memories on this account.')}</p>
        <p>{t('Access includes archived, sensitive and local-only notes. Deleting a memory is permanent.')}</p>
        {snippet(endpoint, t('Copy URL'))}
        <p>{t('MCP starts with the MemoDock API. Use Streamable HTTP (POST) with Authorization: Bearer <token> on every request. Use HTTPS for remote access.')}</p>
      </section>

      <section className="surface-card">
        <h2>{t('Connect Codex CLI')}</h2>
        <ol>
          <li>
            <h3>{t('Run in Bash')}</h3>
            <p>{t('Install and sign in to Codex CLI first. Run both lines together and wait for the MemoDock Token prompt. Next time, run just the second line.')}</p>
            {snippet(command, t('Copy command'))}
          </li>
          <li>
            <h3>{t('Create a dedicated MCP token')}</h3>
            <p>{t('In API tokens, select MCP and create a token named for your client. Save the full value now. Paste it at the hidden terminal prompt, press Enter and return to this tab.')}</p>
            <button type="button" className="primary-button btn-sm" onClick={onOpenTokens}>
              {t('Go to API tokens')}
            </button>
          </li>
          <li>
            <h3>{t('Verify the connection and try a search')}</h3>
            <p>{t('Enter /mcp in Codex and look for memodock and its 10 tools. Try the prompt below. An empty notes list is valid for a new account.')}</p>
            {snippet(t('Use memodock’s search_notes with limit 3 and no q. List the most recent note titles.'), t('Copy prompt'))}
          </li>
        </ol>
      </section>

      <section className="surface-card">
        <h2>{t('Connection problems')}</h2>
        <details>
          <summary>{t('Cannot connect or HTTP 404')}</summary>
          <p>
            {t('Check the host, port and /api/v1/mcp path from the client machine. localhost refers to that machine. Expect HTTP 200 from the health check.')}
            {' '}<a href={new URL('healthz', base).href} target="_blank" rel="noopener noreferrer">/healthz</a>
          </p>
          <p>{t('For Compose, run docker compose up -d in the project directory. For a host install, run npm run migrate and restart the API.')}</p>
        </details>
        <details>
          <summary>{t('HTTP 401 or missing environment variable')}</summary>
          <p>{t('Run the second line again and paste the full token without the Bearer prefix. If lost or revoked, create a new token. Revoke unused tokens in API tokens.')}</p>
        </details>
        <details>
          <summary>{t('HTTP 403 or 405')}</summary>
          <p>{t('For 403, check for the mcp scope. If the client sends Origin, it must match WEB_ORIGIN or PUBLIC_APP_ORIGIN. For 405, use a Streamable HTTP client that sends POST requests.')}</p>
        </details>
      </section>
    </div>
  );
}
