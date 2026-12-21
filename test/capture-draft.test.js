import test from 'node:test';
import assert from 'node:assert/strict';
import { captureFields, emptyDraft, updateDraftBody } from '../apps/web/src/capture-draft.ts';

const url = 'https://example.com/guide';

test('a fresh capture leaves privacy to the account after a draft with overrides', () => {
  const custom = { ...emptyDraft, contentFormat: 'code', privacyClass: 'sensitive' };
  const first = captureFields(updateDraftBody(custom, 'const value = 1;'));
  assert.equal(first.privacyClass, 'sensitive');
  assert.equal(first.contentFormat, 'code');

  const next = captureFields(updateDraftBody(emptyDraft, '普通笔记'));
  assert.deepEqual(next, { title: '', body: '普通笔记', contentFormat: 'markdown', type: 'note' });
  assert.equal(captureFields({ ...emptyDraft, privacyClass: 'standard' }).privacyClass, 'standard');
});

test('a standalone URL keeps its source when annotated, including in queued JSON', () => {
  const pasted = updateDraftBody(emptyDraft, url);
  const annotated = updateDraftBody(pasted, `${url}\n下次阅读从第 3 节开始。`);
  const fields = JSON.parse(JSON.stringify(captureFields(annotated)));
  assert.equal(fields.type, 'link');
  assert.equal(fields.sourceUrl, url);
  assert.ok(!('privacyClass' in fields));
  assert.equal(captureFields({ ...annotated, selectedType: 'link' }).sourceUrl, url);
});

test('automatic sources follow replacement links and disappear when removed', () => {
  const pasted = updateDraftBody(emptyDraft, url);
  const replaced = updateDraftBody(pasted, `${url}/next`);
  assert.equal(captureFields(replaced).sourceUrl, `${url}/next`);
  const removed = captureFields(updateDraftBody(replaced, `See ${url}/next-page`));
  assert.equal(removed.type, 'note');
  assert.ok(!('sourceUrl' in removed));
});

test('manual source, type and source removal take precedence over detection', () => {
  const pasted = updateDraftBody(emptyDraft, url);
  const edited = { ...pasted, customSource: ' https://example.org/original ', selectedType: 'clip' };
  const fields = captureFields(updateDraftBody(edited, `${url}\nComment`));
  assert.equal(fields.type, 'clip');
  assert.equal(fields.sourceUrl, 'https://example.org/original');
  const cleared = updateDraftBody({ ...edited, customSource: '' }, `${url}\nComment`);
  assert.ok(!('sourceUrl' in captureFields(cleared)));
});
