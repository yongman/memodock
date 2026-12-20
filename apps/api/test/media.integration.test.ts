import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../src/server.js';

const enabled = process.env.MEMODOCK_INTEGRATION_TESTS === '1';

test('site templates, reader state, snapshot history and media processing work together', { skip: !enabled }, async () => {
  const app = await buildApp();
  const email = `media-${randomUUID()}@example.com`;
  try {
    const register = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password: 'password123', displayName: 'Media' }
    });
    assert.equal(register.statusCode, 201);
    const cookieHeader = register.headers['set-cookie'];
    assert.ok(cookieHeader);
    const cookie = Array.isArray(cookieHeader)
      ? cookieHeader.map((value) => value.split(';')[0]).join('; ')
      : cookieHeader.split(';')[0];
    const csrfToken = register.json().csrfToken;
    assert.ok(csrfToken);
    const writeHeaders = (extra: Record<string, string> = {}) => ({
      ...extra,
      cookie,
      'x-csrf-token': csrfToken
    });

    const boundary = `----memodock-${randomUUID()}`;
    const voiceBody = Buffer.from([
      `--${boundary}\r\nContent-Disposition: form-data; name="transcript"\r\n\r\n浏览器语音草稿\r\n`,
      `--${boundary}\r\nContent-Disposition: form-data; name="provider"\r\n\r\nbrowser-speech\r\n`,
      `--${boundary}\r\nContent-Disposition: form-data; name="keepAudio"\r\n\r\ntrue\r\n`,
      `--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="voice.webm"\r\nContent-Type: audio/webm\r\n\r\n`,
      'fake-audio',
      `\r\n--${boundary}--\r\n`
    ].join(''));
    const voice = await app.inject({
      method: 'POST',
      url: '/api/v1/voice/capture',
      headers: writeHeaders({ 'content-type': `multipart/form-data; boundary=${boundary}` }),
      payload: voiceBody
    });
    assert.equal(voice.statusCode, 201);
    assert.equal(voice.json().item.captureMethod, 'voice');
    assert.equal(voice.json().item.body, '浏览器语音草稿');
    assert.equal(voice.json().attachment.fileName, 'voice.webm');

    const template = await app.inject({
      method: 'POST',
      url: '/api/v1/site-templates',
      headers: writeHeaders(),
      payload: {
        name: 'News',
        domainPattern: 'news.example.com',
        rules: {
          title: 'h1',
          author: 'meta[name=author]',
          publishedAt: 'meta[property=article:published_time]',
          selection: 'selection'
        }
      }
    });
    assert.equal(template.statusCode, 201);

    const preview = await app.inject({
      method: 'POST',
      url: '/api/v1/site-templates/preview',
      headers: writeHeaders(),
      payload: {
        domain: 'news.example.com',
        html: '<h1>模板标题</h1><meta name="author" content="作者">',
        selection: '选区文本'
      }
    });
    assert.equal(preview.statusCode, 200);
    assert.equal(preview.json().extracted.title, '模板标题');
    assert.equal(preview.json().extracted.author, '作者');
    assert.equal(preview.json().extracted.selection, '选区文本');

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: writeHeaders(),
      payload: {
        title: '阅读测试',
        body: '原始正文',
        type: 'link',
        sourceUrl: 'https://news.example.com/article'
      }
    });
    assert.equal(created.statusCode, 201);
    const itemId = created.json().item.id;

    const reader = await app.inject({
      method: 'POST',
      url: `/api/v1/items/${itemId}/reader`,
      headers: writeHeaders(),
      payload: { status: 'reading', progress: 0.35, settings: { fontSize: 19, dark: true } }
    });
    assert.equal(reader.statusCode, 200);
    assert.equal(reader.json().reader.readerStatus, 'reading');
    assert.equal(Number(reader.json().reader.readProgress), 0.35);

    const firstSnapshot = await app.inject({
      method: 'POST',
      url: `/api/v1/items/${itemId}/snapshot`,
      headers: writeHeaders(),
      payload: { content: '<article>版本一</article>', sourceUrl: 'https://news.example.com/article' }
    });
    assert.equal(firstSnapshot.statusCode, 201);
    assert.equal(firstSnapshot.json().changed, false);

    const repeatedSnapshot = await app.inject({
      method: 'POST',
      url: `/api/v1/items/${itemId}/snapshot`,
      headers: writeHeaders(),
      payload: { content: '<article>版本一</article>', sourceUrl: 'https://news.example.com/article' }
    });
    assert.equal(repeatedSnapshot.statusCode, 200);
    assert.equal(repeatedSnapshot.json().currentVersion, 1);

    const secondSnapshot = await app.inject({
      method: 'POST',
      url: `/api/v1/items/${itemId}/snapshot`,
      headers: writeHeaders(),
      payload: { content: '<article>版本二</article>', sourceUrl: 'https://news.example.com/article' }
    });
    assert.equal(secondSnapshot.statusCode, 201);
    assert.equal(secondSnapshot.json().changed, true);

    const snapshots = await app.inject({
      method: 'GET',
      url: `/api/v1/items/${itemId}/snapshots`,
      headers: { cookie }
    });
    assert.equal(snapshots.statusCode, 200);
    assert.equal(snapshots.json().snapshots.length, 2);

    const processed = await app.inject({
      method: 'POST',
      url: `/api/v1/items/${itemId}/media/process`,
      headers: writeHeaders({ 'idempotency-key': 'pdf-process-1' }),
      payload: {
        kind: 'pdf',
        pages: ['第一页', '第二页'],
        provider: 'local-pdf-text'
      }
    });
    assert.equal(processed.statusCode, 200);
    assert.equal(processed.json().chunks[1].page, 2);
    assert.equal(processed.json().item.sourceMetadata.pdf.provider, 'local-pdf-text');
    assert.equal(processed.json().item.captureStatus, 'processed');

    const repeatedProcess = await app.inject({
      method: 'POST',
      url: `/api/v1/items/${itemId}/media/process`,
      headers: writeHeaders({ 'idempotency-key': 'pdf-process-1' }),
      payload: {
        kind: 'pdf',
        pages: ['第一页', '第二页'],
        provider: 'local-pdf-text'
      }
    });
    assert.equal(repeatedProcess.statusCode, 200);
    assert.equal(repeatedProcess.json().job.id, processed.json().job.id);

    const jobs = await app.inject({
      method: 'GET',
      url: `/api/v1/processing-jobs?itemId=${itemId}`,
      headers: { cookie }
    });
    assert.equal(jobs.statusCode, 200);
    assert.equal(jobs.json().jobs[0].status, 'completed');
  } finally {
    await app.close();
  }
});
