import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chinese } from '../apps/web/src/messages.ts';
import { itemCount, matchCount, requestError, resolveLocale, setLocale, t } from '../apps/web/src/i18n.ts';

test('explicit preferences override browser language, invalid preferences fall back safely', () => {
  assert.equal(resolveLocale('en', 'zh-CN'), 'en');
  assert.equal(resolveLocale('zh-CN', 'en-US'), 'zh-CN');
  assert.equal(resolveLocale('invalid', 'zh-Hans-CN'), 'zh-CN');
  assert.equal(resolveLocale(null, 'en-GB'), 'en');
  assert.equal(resolveLocale(null, 'fr-FR'), 'en');
  assert.equal(resolveLocale('constructor', ''), 'en');
});

test('all translations preserve named substitutions and have readable source text', () => {
  const slots = text => (text.match(/\{\w+\}/g) ?? []).sort();
  for (const [source, translation] of Object.entries(chinese)) {
    assert.ok(source.trim() && translation.trim(), source);
    assert.deepEqual(slots(source), slots(translation), source);
  }
});

test('language updates are local, preserve literal user text and tolerate unavailable storage', tctx => {
  const writes = [];
  const document = { documentElement: {}, querySelector: () => null };
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: { setItem: (...args) => writes.push(args) }, configurable: true
  });
  tctx.after(() => {
    delete globalThis.document;
    delete globalThis.localStorage;
  });
  setLocale('zh-CN');
  assert.deepEqual(writes, [['memodock-language', 'zh-CN']]);
  assert.equal(document.documentElement.lang, 'zh-CN');
  assert.equal(t('Open {title}', { title: 'Inbox $& {title}' }), '打开Inbox $& {title}');
  assert.equal(t('A missing translation'), 'A missing translation');
  assert.equal(requestError(401, 'invalid_credentials').message, '邮箱或密码错误。');
  assert.equal(requestError(400, 'unsafe_provider_url').message, '请检查模型服务地址。');
  assert.match(requestError(400, 'unsafe_provider_url', 'invalid_url').message, /HTTP 或 HTTPS.*凭据/);
  assert.match(requestError(400, 'unsafe_provider_url', 'private_address').message, /公网地址/);
  assert.match(requestError(400, 'unsafe_provider_url', 'https_required').message, /需要使用 HTTPS/);
  assert.match(requestError(400, 'unsafe_provider_url', 'endpoint_required').message, /明确填写.*服务地址/);
  assert.equal(itemCount(1234), '1,234 条内容');
  localStorage.setItem = () => { throw new Error('blocked'); };
  setLocale('en');
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(document.title, 'MemoDock');
  assert.equal(matchCount(1), '1 match');
  assert.equal(matchCount(0), '0 matches');
  assert.equal(requestError(502, 'unknown').message, 'Server error. Try again later.');
  assert.match(requestError(400, 'unsafe_provider_url', 'ollama_host').message, /OLLAMA_ALLOWED_HOSTS/);
  assert.match(requestError(400, 'unsafe_provider_url', 'invalid_url').message, /HTTP or HTTPS.*credentials/);
  assert.match(requestError(400, 'unsafe_provider_url', 'private_address').message, /public address/);
  assert.match(requestError(400, 'unsafe_provider_url', 'https_required').message, /requires HTTPS/);
  assert.match(requestError(400, 'unsafe_provider_url', 'endpoint_required').message, /Enter the endpoint URL/);
});

for (const directory of ['public', 'apps/web/public']) {
  test(`${directory} localized manifests preserve installation and share contracts`, async () => {
    const load = async file => JSON.parse(await readFile(new URL(`../${directory}/${file}`, import.meta.url)));
    const zh = await load('manifest.webmanifest');
    const en = await load('manifest.en.webmanifest');
    assert.equal(en.lang, 'en');
    assert.equal(zh.lang, 'zh-CN');
    assert.notEqual(en.description, zh.description);
    assert.deepEqual({ ...en, lang: zh.lang, description: zh.description }, zh);
  });
}
