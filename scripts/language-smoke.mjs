import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const baseURL = process.env.SMOKE_BASE_URL ?? 'http://localhost:3000';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });

async function exercise(language, width) {
  const chinese = language === 'zh-CN';
  const other = chinese ? 'en' : 'zh-CN';
  const context = await browser.newContext({ baseURL, locale: language, viewport: { width, height: 812 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const email = `language-${randomUUID()}@example.invalid`;
  const password = randomUUID();
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { email, password, displayName: 'Ray' }
  });
  assert.equal(registration.status(), 201);
  const { csrfToken } = await registration.json();
  const button = name => page.getByRole('button', { name, exact: true });
  const header = page.locator('.workspace-header .language-select');
  const dialog = page.getByRole('dialog');
  const writes = [];
  page.on('request', request => {
    if (request.method() !== 'GET') writes.push(request.method());
  });
  async function fits() {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  async function navigate(name, advanced = false) {
    if (width < 768) await page.locator('.mobile-menu-btn').click();
    if (advanced) await page.locator('.sidebar-label-toggle:visible[aria-expanded=false]').click();
    await page.locator('.nav-item:visible').getByText(name, { exact: true }).click();
  }
  async function expectToast(message) {
    await page.locator('.toast').getByText(message, { exact: true }).click();
  }
  try {
    await page.addInitScript(() => {
      window.SpeechRecognition ??= class {};
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException('Requested device not found', 'NotFoundError');
      };
    });
    await page.goto('/');
    assert.equal(await header.inputValue(), language);
    assert.equal(await page.title(), chinese ? '知迹 · MemoDock' : 'MemoDock');
    const body = page.locator('.composer-body');
    for (const next of [other, language]) {
      await header.selectOption(next);
      assert.ok(await body.evaluate(el => el.clientHeight >= el.scrollHeight), `${next} placeholder at ${width}px`);
    }
    await page.locator('.voice-capture-inline button').click();
    await expectToast(chinese ? '无法访问麦克风' : 'Cannot access the microphone');
    const original = 'orchard memo 收件箱 {title}';
    await body.fill(original);
    await header.selectOption(other);
    assert.equal(await body.inputValue(), original);
    assert.equal(await page.locator('html').getAttribute('lang'), other);
    await header.selectOption(language);
    assert.deepEqual(writes, []);
    await button(chinese ? '更多选项' : 'More options').click();
    await page.locator('.composer-meta-bar select').first().selectOption('code');
    await button(chinese ? '保存笔记' : 'Save note').click();
    const card = page.locator('.item-card').first();
    await card.waitFor();
    await fits();
    await card.click();
    assert.equal(await dialog.locator('.md-code-header > span').innerText(), chinese ? '代码' : 'Code');
    await button(chinese ? '编辑' : 'Edit').click();
    const editor = dialog.locator('.detail-editor');
    const updated = `${original} edited`;
    await editor.fill(updated);
    writes.length = 0;
    const select = dialog.locator('.language-select');
    await select.selectOption(other);
    assert.equal(await editor.inputValue(), updated);
    await select.selectOption(language);
    assert.deepEqual(writes, []);
    await fits();
    await button(chinese ? '保存新版本' : 'Save new version').click();
    await dialog.getByText(chinese ? '整理 & 历史' : 'Organize & history').click();
    await button(chinese ? '生成只读分享链接' : 'Create read-only link').click();
    const url = await dialog.locator('.copy-token-box code').innerText();
    const share = await page.context().newPage();
    await share.goto(url);
    assert.match(await share.locator('.share-body-wrap').innerText(), /orchard memo 收件箱 \{title\} edited/);
    assert.equal(await share.locator('.language-select').inputValue(), language);
    await share.close();
    await button(chinese ? '关闭内容详情' : 'Close item details').click();
    await navigate(chinese ? '混合搜索' : 'Hybrid search');
    await page.locator('.search-hero-bar input').fill('orchard');
    await page.locator('.search-hero-bar button[type=submit]').click();
    await card.waitFor();
    await fits();
    await navigate(chinese ? 'AI 问答' : 'AI Q&A');
    await page.locator('.chat-composer textarea').fill('orchard');
    await page.locator('.chat-composer button').click();
    assert.ok((await page.locator('.citation-card small').first().innerText()).includes(updated));
    const answer = await page.locator('.assistant .chat-bubble').innerText();
    assert.match(answer, chinese ? /基于 MemoDock/ : /Evidence from/);
    const citation = page.locator('.citation-card strong').first();
    assert.equal(await citation.innerText(), chinese ? '未命名笔记' : 'Untitled note');
    await header.selectOption(other);
    assert.equal(await citation.innerText(), chinese ? 'Untitled note' : '未命名笔记');
    await button(chinese ? 'New chat' : '新对话').click();
    await page.getByRole('button', { name: chinese ? /Chat history/ : /历史对话/ }).click();
    await page.locator('.ai-history-item').first().click();
    assert.equal(await citation.innerText(), chinese ? 'Untitled note' : '未命名笔记');
    assert.equal(await page.locator('.assistant .chat-bubble').innerText(), answer);
    assert.equal(await page.locator('.citation-card small').first().innerText(), updated);
    await header.selectOption(language);
    await fits();
    await page.locator('.citation-card').first().click();
    await button(chinese ? '关闭内容详情' : 'Close item details').click();
    for (const [en, zh] of [['Tags', '标签'], ['Collections', '集合']]) {
      const [group, name] = chinese ? [zh, en] : [en, zh];
      await navigate(group);
      const form = page.locator('.inline-create-card');
      await form.locator('input').first().fill(name);
      await form.locator('button').click();
      const label = page.locator('main strong').filter({ hasText: name });
      await label.waitFor();
      await header.selectOption(other);
      await label.waitFor();
      await header.selectOption(language);
    }
    await navigate(chinese ? '智能视图' : 'Smart views');
    await page.locator('.smart-view-builder input[type=date]').first().waitFor();
    if (width < 768) {
      await page.setViewportSize({ width: 320, height: 812 });
      await fits();
      await page.setViewportSize({ width, height: 812 });
    }
    await navigate(chinese ? 'AI 评测' : 'AI evaluations', true);
    const importSet = async content => {
      await page.locator('.evaluation-import input').setInputFiles({
        name: 'questions.json', mimeType: 'application/json', buffer: Buffer.from(content)
      });
      await page.locator('.evaluation-import button').click();
    };
    await importSet('{');
    await expectToast(chinese ? '请选择有效的 JSON 问题集。' : 'Choose a valid JSON question set.');
    await importSet('[]');
    await expectToast(chinese ? '请检查输入内容后重试。' : 'Check the fields and try again.');
    await navigate(chinese ? '设置' : 'Settings');
    await page.getByRole('tab', { name: chinese ? '数据导出与迁移' : 'Import & export' }).click();
    const [markdown] = await Promise.all([
      page.waitForEvent('download'),
      page.getByText(chinese ? '导出 Markdown' : 'Export Markdown').click()
    ]);
    const text = await readFile(await markdown.path(), 'utf8');
    assert.ok(text.startsWith(chinese ? '# 未命名笔记\n\n\n创建时间：' : '# Untitled note\n\n\nCreated: '));
    assert.ok(text.endsWith(updated));
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByText(chinese ? '导出 JSON' : 'Export JSON').click()
    ]);
    const backup = await readFile(await download.path());
    assert.equal(JSON.parse(backup).items[0].body, updated);
    await page.locator('.import-drop input').setInputFiles({
      name: 'notes.json', mimeType: 'application/json', buffer: backup
    });
    const [response] = await Promise.all([
      page.waitForResponse(result => result.url().endsWith('/api/v1/import')),
      button(chinese ? '开始导入 notes.json' : 'Import file notes.json').click()
    ]);
    assert.equal((await response.json()).imported, 1);
    await page.getByText(chinese ? '已导入 1 条内容' : 'Imported: 1').waitFor();
    await fits();
    await page.getByRole('tab', { name: chinese ? '外观与 AI 模型' : 'Appearance & AI' }).click();
    await page.locator('.language-setting select').selectOption(other);
    await page.reload();
    assert.equal(await header.inputValue(), other);
    await page.context().setOffline(true);
    await body.fill(original);
    await page.locator('.composer-footer button[type=submit]').click();
    await page.locator('.composer-status-hint.queued').waitFor({ state: 'attached' });
    const queue = () => page.evaluate(() => localStorage.getItem('memodock-offline-queue'));
    const before = await queue();
    assert.equal(JSON.parse(before)[0].payload.body, original);
    await header.selectOption(language);
    assert.equal(await queue(), before);
    await page.context().setOffline(false);
    await page.waitForFunction(() => localStorage.getItem('memodock-offline-queue') === '[]');
    assert.deepEqual(errors, []);
    console.log(`PASS ${language}, ${width}px: capture, voice errors, code, edit, share, search, citations, history, collections, tags, smart views, evaluations, import/export, settings, offline sync`);
  } finally {
    await page.context().setOffline(false);
    const cleanup = await page.request.delete('/api/v1/auth/account', {
      headers: { 'x-csrf-token': csrfToken }, data: { password, confirmEmail: email }
    });
    assert.equal(cleanup.status(), 204);
    await page.context().close();
  }
}

try {
  for (const language of ['en', 'zh-CN']) {
    for (const width of [1280, 375]) await exercise(language, width);
  }
} finally {
  await browser.close();
}
