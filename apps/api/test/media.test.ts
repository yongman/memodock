import assert from 'node:assert/strict';
import test from 'node:test';
import { applySiteTemplate, cleanExtractedText, splitMediaText, templateMatchesDomain } from '../src/media.js';

test('site templates extract source metadata and selection from untrusted HTML', () => {
  const result = applySiteTemplate(
    {
      title: 'h1',
      author: 'meta[name=author]',
      publishedAt: 'meta[property=article:published_time]',
      selection: 'selection',
      metadata: { canonical: 'meta[property=og:url]' }
    },
    {
      html: '<title>Ignored</title><h1> 文章标题 </h1><meta name="author" content="Ada &amp; Lin"><meta property="article:published_time" content="2026-12-20"><meta property="og:url" content="https://example.com/a">',
      selection: '选中的内容'
    }
  );
  assert.equal(result.title, '文章标题');
  assert.equal(result.author, 'Ada & Lin');
  assert.equal(result.publishedAt, '2026-12-20');
  assert.equal(result.selection, '选中的内容');
  assert.equal(result.metadata.canonical, 'https://example.com/a');
});

test('media text keeps PDF page boundaries when form-feed pages are provided', () => {
  assert.deepEqual(splitMediaText('第一页\f第二页'), ['第一页', '第二页']);
  assert.deepEqual(splitMediaText('', [' page 1 ', '', 'page 2']), ['page 1', 'page 2']);
});

test('template domain matching supports exact and wildcard domains', () => {
  assert.equal(templateMatchesDomain('example.com', 'example.com'), true);
  assert.equal(templateMatchesDomain('*.example.com', 'news.example.com'), true);
  assert.equal(templateMatchesDomain('*.example.com', 'example.org'), false);
  assert.equal(cleanExtractedText('<script>bad()</script><p>Hello&nbsp;world</p>'), 'Hello world');
});
