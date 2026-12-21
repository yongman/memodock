import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';

const baseURL = process.env.SMOKE_BASE_URL ?? 'http://localhost:3000';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ baseURL });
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
    await page.getByRole('tab', { name: '开放 API Token' }).click();
    await page.getByLabel('Token 用途').selectOption('mcp');
    await page.getByLabel('Token 名称').fill('Test agent');
    await click('创建 Token');
    await visible('Test agent');
    await click('撤销');
    await visible('还没有创建 API Token。');

    await click('Agent 记忆');
    await visible('还没有记忆');
    await click('新建记忆');
    await page.getByLabel('新建记忆').fill('Use concise examples');
    await click('保存记忆');
    await visible('Use concise examples');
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
  console.log('PASS: MCP token management, desktop and mobile agent memory management');
} finally {
  await browser.close();
}
