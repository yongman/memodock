import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chooseLanguage, loadLanguage } from '../src/i18n.js';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('the clipper follows the UI language until explicitly changed', () => {
  assert.equal(chooseLanguage(undefined, 'zh-CN'), 'zh-CN');
  assert.equal(chooseLanguage('zh-CN', 'en-US'), 'zh-CN');
  assert.equal(chooseLanguage('en', 'zh-CN'), 'en');
  assert.equal(chooseLanguage('invalid', 'fr'), 'en');
});

test('both catalogs cover manifest and page labels, with readable missing-message fallback', async ctx => {
  const en = JSON.parse(await read('_locales/en/messages.json'));
  const zh = JSON.parse(await read('_locales/zh_CN/messages.json'));
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  for (const key of Object.keys(en)) assert.ok(en[key].message && zh[key].message, key);
  const manifest = await read('manifest.json');
  assert.equal(JSON.parse(manifest).default_locale, 'en');
  for (const [, key] of manifest.matchAll(/__MSG_(\w+?)__/g)) assert.ok(en[key], key);
  for (const file of ['src/options.html', 'src/popup.html']) {
    for (const [, key] of (await read(file)).matchAll(/data-i18n[\w-]*="(\w+)"/g)) assert.ok(en[key], key);
  }
  delete zh.ready;
  globalThis.chrome = {
    storage: { local: { get: async () => ({ language: 'zh-CN' }) } },
    runtime: { getURL: path => path },
    i18n: { getUILanguage: () => 'en' }
  };
  ctx.after(() => delete globalThis.chrome);
  ctx.mock.method(globalThis, 'fetch', async path => Response.json(path.includes('zh_CN') ? zh : en));
  const { text } = await loadLanguage();
  assert.equal(text('save'), '保存设置');
  assert.equal(text('ready'), 'Ready');
  assert.equal(text('unknown'), en.requestError.message);
});
