import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

// Serve public/ on localhost so the standalone worker handles multipart shares.
const baseURL = process.env.SHARE_BASE_URL ?? 'http://localhost:8080';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const labels = { en: 'Untitled item', 'zh-CN': '未命名记录' };

async function share(page, name, title = '') {
  const navigation = page.waitForEvent('framenavigated', frame => frame === page.mainFrame());
  await page.evaluate(name => {
    const form = document.createElement('form');
    form.action = '/share-target';
    form.method = 'post';
    form.enctype = 'multipart/form-data';
    const input = document.createElement('input');
    input.name = 'files';
    input.type = 'file';
    const transfer = new DataTransfer();
    transfer.items.add(new File(['pdf'], name, { type: 'application/pdf' }));
    input.files = transfer.files;
    form.append(input);
    document.body.append(form);
    form.submit();
  }, name);
  await navigation;
  await page.waitForFunction(name => document.querySelector('#selected-files')?.textContent === name, name);
  await page.locator('#capture-title').fill(title);
  await page.locator('#capture-form button').click();
  await page.waitForFunction(() => /^(Saved|Already)/.test(document.querySelector('#capture-message').dataset.text));
}

async function exercise(language, other) {
  const page = await browser.newPage({ baseURL, locale: language });
  page.setDefaultTimeout(8000);
  const captures = () => page.evaluate(async () => {
    const { getCaptures } = await import('/lib/store.js');
    return (await getCaptures()).map(({ id, idempotencyKey, title, status }) => ({ id, idempotencyKey, title, status }));
  });
  const select = page.locator('#language');
  try {
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.reload();
    await page.context().setOffline(true);
    await share(page, 'memo.pdf');
    const initial = await captures();
    assert.equal(initial.length, 1);
    assert.equal(initial[0].status, 'pending');
    await select.selectOption(other);
    await share(page, 'memo.pdf');
    await page.reload();
    assert.deepEqual(await captures(), initial);
    assert.equal(await page.locator('.item-title').innerText(), labels[other]);

    // A legacy record contains the localized label and no title provenance.
    await page.evaluate(async title => {
      const { createCaptureKey } = await import('/lib/capture.js');
      const { putCapture } = await import('/lib/store.js');
      const file = new File(['pdf'], 'legacy.pdf', { type: 'application/pdf' });
      await putCapture({
        id: crypto.randomUUID(), title, body: '', sourceUrl: '', captureMethod: 'android_share',
        createdAt: new Date().toISOString(), status: 'pending', idempotencyKey: createCaptureKey({ title, attachments: [file] }),
        attachments: [{ name: file.name, type: file.type, size: file.size, blob: file }]
      });
    }, labels[language]);
    const previous = await captures();
    await share(page, 'legacy.pdf');
    assert.deepEqual(await captures(), previous);

    await share(page, 'literal.pdf', labels[other]);
    await select.selectOption(language);
    await share(page, 'literal.pdf');
    await page.reload();
    const records = await captures();
    assert.equal(records.length, 4);
    assert.equal(records[1].title, labels[other]);
    await page.locator('.item-title').nth(3).waitFor();
    assert.deepEqual((await page.locator('.item-title').allTextContents()).slice(0, 2), [labels[language], labels[other]]);
    console.log(`PASS ${language} → ${other} offline PDF, reload, legacy queue and literal title`);
  } finally {
    await page.context().close();
  }
}

try {
  await exercise('zh-CN', 'en');
  await exercise('en', 'zh-CN');
} finally {
  await browser.close();
}
