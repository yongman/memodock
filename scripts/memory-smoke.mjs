import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { chromium } from 'playwright-core';

const baseURL = process.env.SMOKE_BASE_URL ?? 'http://localhost:3000';

async function checkSettingsEntry(page, tab) {
  // Check inside the browser so a failure never logs a credential or form value.
  const routeOnly = await page.evaluate(expectedTab => {
    const state = history.state;
    return state?.view === 'settings' && state.tab === expectedTab && Object.keys(state).length === 2;
  }, tab);
  assert.ok(routeOnly, `Expected only the settings route and ${tab} tab in history`);
  assert.equal(new URL(page.url()).hash, tab === 'mcp' ? '#settings/mcp' : '');
}

async function checkSettingsHistory(page) {
  const privacy = page.getByLabel('新捕获内容默认分类');
  const guide = page.getByRole('tabpanel', { name: 'MCP' });
  const tokenName = page.getByLabel('Token 名称');
  async function checkPrivacyDraft() {
    await page.getByRole('tab', { name: '隐私处理范围', selected: true }).waitFor();
    assert.equal(await privacy.inputValue(), 'local_only');
    await checkSettingsEntry(page, 'privacy');
  }

  await page.getByRole('button', { name: 'Agent 记忆', exact: true }).click();
  await page.getByText('还没有记忆', { exact: true }).waitFor();
  await Promise.all([
    page.waitForResponse('**/settings/privacy'),
    page.getByRole('button', { name: '设置', exact: true }).click()
  ]);
  await page.getByRole('tab', { name: '隐私处理范围' }).click();
  await privacy.selectOption('local_only');
  await page.getByRole('tab', { name: 'MCP' }).click();
  await guide.waitFor();
  await page.goBack();
  await checkPrivacyDraft();

  await page.goForward();
  await guide.getByRole('button', { name: '前往开放 API Token' }).click();
  assert.equal(await page.getByLabel('Token 用途').inputValue(), 'mcp');
  await tokenName.fill('Test agent');
  await page.goBack();
  await guide.waitFor();
  await page.goBack();
  await checkPrivacyDraft();
  await page.goForward();
  await guide.waitFor();
  await page.goForward();
  assert.equal(await tokenName.inputValue(), 'Test agent');
  await checkSettingsEntry(page, 'tokens');
}

async function editExpandedNote(page, csrfToken, token) {
  const created = await page.request.post('/api/v1/items', {
    headers: { 'x-csrf-token': csrfToken }, data: { title: 'Short note', body: 'Short' }
  });
  assert.equal(created.status(), 201);
  const { item: { id } } = await created.json();
  const body = '中文笔记内容。'.repeat(50_000);
  const client = new Client({ name: 'editor-smoke', version: '1.0' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL('/api/v1/mcp', baseURL), {
      requestInit: { headers: { authorization: `Bearer ${token}` } }
    }));
    const result = await client.callTool({ name: 'update_note', arguments: { id, body } });
    assert.ok(!result.isError);
  } finally {
    await client.close();
  }

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '打开Short note', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const edit = dialog.getByRole('button', { name: '编辑', exact: true });
  const path = `/api/v1/items/${id}`;
  async function save() {
    const [response] = await Promise.all([
      page.waitForResponse(res => res.request().method() === 'PATCH' && new URL(res.url()).pathname === path),
      dialog.getByRole('button', { name: '保存新版本' }).click()
    ]);
    assert.equal(response.status(), 200);
    await edit.waitFor();
    return response.request().postDataJSON();
  }
  await edit.click();
  await dialog.getByLabel('标题', { exact: true }).fill('Renamed');
  assert.deepEqual(Object.keys(await save()), ['title']);
  await edit.click();
  const editor = dialog.locator('textarea.detail-editor');
  assert.ok((await editor.inputValue()) === body);
  await editor.press('Control+End');
  await page.keyboard.insertText('📚');
  assert.deepEqual(Object.keys(await save()), ['body']);
  const { item, revisions } = await (await page.request.get(path)).json();
  assert.equal(item.title, 'Renamed');
  assert.ok(item.body === body + '📚');
  assert.equal(revisions.length, 4);
  await dialog.getByRole('button', { name: '关闭内容详情' }).click();
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ baseURL, locale: 'zh-CN' });
  page.setDefaultTimeout(10000);
  const email = `memory-${randomUUID()}@example.invalid`;
  const password = randomUUID();
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { email, password, displayName: 'Memory test' }
  });
  assert.equal(registration.status(), 201);
  const { csrfToken } = await registration.json();
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const visible = text => page.getByText(text, { exact: true }).waitFor();
  try {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await click('设置');
    await page.getByRole('tab', { name: 'MCP' }).click();
    assert.equal(new URL(page.url()).hash, '#settings/mcp');
    await page.reload({ waitUntil: 'domcontentloaded' });
    const guide = page.getByRole('tabpanel', { name: 'MCP' });
    const endpoint = new URL('/api/v1/mcp', baseURL).href;
    await guide.getByText(endpoint, { exact: true }).waitFor();
    const command = await guide.getByText(/codex mcp add/).textContent();
    assert.ok(command.includes(`--url '${endpoint}' --bearer-token-env-var MEMODOCK_MCP_TOKEN`));
    await checkSettingsHistory(page);
    await click('创建 Token');
    await visible('Test agent');
    const token = await page.locator('.copy-token-box code').innerText();
    await page.getByRole('tab', { name: 'MCP' }).click();
    assert.ok(!(await guide.innerText()).includes(token));
    await checkSettingsEntry(page, 'mcp');
    await page.goBack();
    await page.getByRole('tab', { name: '开放 API Token', selected: true }).waitFor();
    await checkSettingsEntry(page, 'tokens');
    await editExpandedNote(page, csrfToken, token);
    await click('设置');
    await page.getByRole('tab', { name: '开放 API Token' }).click();
    await click('撤销');
    await visible('还没有创建 API Token。');

    await click('Agent 记忆');
    await visible('还没有记忆');
    await click('新建记忆');
    await page.getByLabel('新建记忆').fill('Use concise examples');
    await click('保存记忆');
    await visible('Use concise examples');
    const language = page.locator('.workspace-header .language-select');
    const updated = page.locator('.memory-entry time');
    assert.equal(await updated.innerText(), '刚刚更新');
    await language.selectOption('en');
    assert.equal(await updated.innerText(), 'Updated just now');
    await language.selectOption('zh-CN');
    await click('编辑');
    await page.getByLabel('编辑记忆').fill('请使用简体中文');
    await click('保存记忆');
    await visible('请使用简体中文');
    await page.getByLabel('搜索记忆').fill('examples');
    await click('搜索');
    await visible('没有匹配的记忆');
    await page.getByLabel('搜索记忆').fill('简体');
    await click('搜索');
    await visible('请使用简体中文');

    await page.setViewportSize({ width: 375, height: 812 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await click('打开导航菜单');
    await click('Agent 记忆');
    await visible('请使用简体中文');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    page.once('dialog', dialog => dialog.accept());
    await click('删除');
    await visible('还没有记忆');
  } finally {
    const cleanup = await page.request.delete('/api/v1/auth/account', {
      headers: { 'x-csrf-token': csrfToken }, data: { password, confirmEmail: email }
    });
    assert.equal(cleanup.status(), 204);
  }
  console.log('PASS: MCP settings history and drafts, token management, editing an expanded note, desktop and mobile agent memory management');
} finally {
  await browser.close();
}
