// Local synthetic-only browser proof. Build the app, then start Vite on 127.0.0.1:5173;
// then set PHONE_CHROMIUM and run: node --test scripts/durability.browser.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';

const dev = 'http://127.0.0.1:5173';
const launch = { executablePath: process.env.PHONE_CHROMIUM || '/usr/bin/chromium',
  headless: true, args: ['--no-sandbox', '--disable-background-networking'] };
const display = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

async function isolate(context, origin) {
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort('blockedbyclient');
    if (/^\/(?:api|webhooks)\//.test(url.pathname)) return route.fulfill({ status: 503, body: 'Synthetic offline' });
    return route.continue();
  });
}
async function app(page, rest = '/app/library') {
  await page.goto(dev + rest, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async () => {
    const st = await import('/src/store/store.ts');
    await st.startStorage();
    if (!st.getState().onboarded) { st.finishOnboarding(); await st.flushLocal(); }
  });
}
const persisted = (page) => page.evaluate(async () => {
  const st = await import('/src/store/store.ts');
  const { IndexedDbSaveRepository } = await import('/src/store/repository.ts');
  const db = new IndexedDbSaveRepository(indexedDB);
  return (await db.load(st.getState())).state.memories.filter(m => !m.sample);
});
const capture = (page, url, note) => page.evaluate(async ({ url, note }) => {
  const st = await import('/src/store/store.ts');
  const item = st.capture({ url, note, noteLanguage: 'hi', chosenIntent: null, isPrivate: true });
  return { ...item, saved: await st.flushLocal(), status: st.getSaveStatus(item.id).state };
}, { url, note });

async function fixture(body) {
  const browser = await chromium.launch(launch);
  try {
    const context = await browser.newContext({ ...display, serviceWorkers: 'block' });
    await isolate(context, dev);
    const page = await context.newPage();
    await app(page);
    await body(context, page);
  } finally { await browser.close(); }
}

test('a warmed PWA can save offline, close Chromium and open the same save without a network', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'neophi-offline-browser-'));
  const holder = net.createServer();
  holder.listen(0, '127.0.0.1');
  await once(holder, 'listening');
  const port = holder.address().port;
  await new Promise(resolve => holder.close(resolve));
  const built = 'http://127.0.0.1:' + port;
  const server = spawn(process.execPath, ['scripts/serve.mjs'], {
    env: { PATH: process.env.PATH, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe']
  });
  const exited = once(server, 'exit');
  let context;
  try {
    await Promise.race([once(server.stdout, 'data'), exited.then(() => { throw Error('Built preview exited early'); })]);
    context = await chromium.launchPersistentContext(dir, { ...launch, ...display, serviceWorkers: 'allow' });
    await isolate(context, built);
    const page = context.pages()[0];
    await page.goto(built + '/app', { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Start empty' }).click();
    await page.waitForFunction(async () => navigator.serviceWorker.controller && (await caches.match('/app')));
    await context.setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await page.goto(built + '/app/capture', { waitUntil: 'domcontentloaded' });
    const note = 'परीक्षण केवल ऑफलाइन';
    await page.getByRole('textbox', { name: 'Link', exact: true }).fill('https://example.invalid/cold-offline');
    await page.getByPlaceholder('Your own reason, in your own words').fill(note);
    await page.getByRole('checkbox', { name: /Private/ }).check();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForURL('**/app/m/*');
    await page.getByText('Saved on this device', { exact: true }).first().waitFor();
    const detail = page.url();
    await context.close();
    // Restart the browser with the origin physically unavailable, not just a mocked request.
    server.kill();
    await exited;
    await assert.rejects(fetch(built + '/app'));
    context = await chromium.launchPersistentContext(dir, { ...launch, ...display, serviceWorkers: 'allow' });
    await isolate(context, built);
    const reopen = context.pages()[0];
    await context.setOffline(true);
    await reopen.goto(detail, { waitUntil: 'domcontentloaded' });
    await reopen.getByText(note, { exact: true }).first().waitFor();
  } finally {
    if (server.exitCode === null && server.signalCode === null) server.kill();
    await exited;
    await context?.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test('closing a tab during an unfinished IndexedDB commit recovers its save on next open', async () => fixture(async (context, page) => {
  const saved = await page.evaluate(async () => {
    const st = await import('/src/store/store.ts');
    const { IndexedDbSaveRepository } = await import('/src/store/repository.ts');
    const repo = new IndexedDbSaveRepository(indexedDB);
    const base = await repo.load(st.getState());
    st.__configureStoreForTest({ load: b => repo.load(b), commit: () => new Promise(() => {}) }, base);
    const result = st.capture({ url: 'https://example.invalid/interrupted', note: 'परीक्षण अधूरा', noteLanguage: 'hi', chosenIntent: null, isPrivate: true });
    const queued = Object.keys(localStorage).some(k => k.startsWith('neophi.wal.v1.') && localStorage.getItem(k)?.includes(result.id));
    return { id: result.id, queued, status: st.getSaveStatus(result.id).state };
  });
  assert.equal(saved.queued, true);
  assert.equal(saved.status, 'waiting');
  await page.close({ runBeforeUnload: false });
  const reopened = await context.newPage();
  await app(reopened);
  await reopened.evaluate(async () => (await import('/src/store/store.ts')).flushLocal());
  assert((await persisted(reopened)).some(m => m.id === saved.id && m.note === 'परीक्षण अधूरा'));
}));

test('a refused IndexedDB quota reports Needs help, and Retry keeps its exact note after reload', async () => fixture(async (_context, page) => {
  await page.evaluate(async () => {
    const st = await import('/src/store/store.ts');
    const { IndexedDbSaveRepository } = await import('/src/store/repository.ts');
    const repo = new IndexedDbSaveRepository(indexedDB);
    const base = await repo.load(st.getState());
    st.__configureStoreForTest({ load: b => repo.load(b), commit: (b, n) =>
      globalThis.syntheticAllowWrite ? repo.commit(b, n) : Promise.reject(new DOMException('Synthetic quota', 'QuotaExceededError'))
    }, base);
  });
  const saved = await capture(page, 'https://example.invalid/quota', 'परीक्षण जगह');
  assert.equal(saved.saved, false);
  assert.equal(saved.status, 'needs_help');
  assert.equal((await persisted(page)).length, 0);
  await page.evaluate(async () => {
    globalThis.syntheticAllowWrite = true;
    const st = await import('/src/store/store.ts');
    if (!await st.retryPendingSave()) throw Error('Retry did not commit');
  });
  await page.reload();
  assert((await persisted(page)).some(m => m.id === saved.id && m.note === 'परीक्षण जगह'));
}));

test('two independent tabs both save without losing either exact note', async () => fixture(async (context, a) => {
  const b = await context.newPage();
  await app(b);
  const results = await Promise.all([
    capture(a, 'https://example.invalid/a', 'परीक्षण पहला'),
    capture(b, 'https://example.invalid/b', 'परीक्षण दूसरा'),
  ]);
  assert(results.every(x => x.saved));
  await a.reload();
  assert.deepEqual((await persisted(a)).map(m => m.note).sort(), ['परीक्षण दूसरा', 'परीक्षण पहला']);
}));

test('simultaneously saving the same normalized link keeps one record and both notes', async () => fixture(async (context, a) => {
  const b = await context.newPage();
  await app(b);
  const results = await Promise.all([
    capture(a, 'https://example.invalid/demo/?utm_source=a', 'परीक्षण पहला'),
    capture(b, 'https://example.invalid/demo#fragment', 'परीक्षण दूसरा'),
  ]);
  assert(results.every(x => x.saved));
  await a.reload();
  const records = await persisted(a);
  assert.equal(records.length, 1);
  assert.deepEqual([records[0].note, ...records[0].extraNotes.map(n => n.text)].sort(), ['परीक्षण दूसरा', 'परीक्षण पहला']);
}));

test('Chromium’s real IndexedDB quota rejects the write and the journal survives until Retry', async () => fixture(async (context, page) => {
  const cdp = await context.newCDPSession(page);
  // Chromium CDP Storage.overrideQuotaForOrigin (experimental) affects only this disposable origin.
  await cdp.send('Storage.overrideQuotaForOrigin', { origin: dev, quotaSize: 32768 });
  const quota = await cdp.send('Storage.getUsageAndQuota', { origin: dev });
  assert.equal(quota.quota, 32768, 'test quota reached actual Chromium');
  const saved = await page.evaluate(async () => {
    const st = await import('/src/store/store.ts');
    // Non-compressible fixture bytes ensure the real browser accounting sees the writes.
    const bytes = new Uint8Array(1536 * 1024);
    for (let i = 0; i < bytes.length; i += 16_384) crypto.getRandomValues(bytes.subarray(i, i + 16_384));
    let binary = '';
    for (let i = 0; i < bytes.length; i += 16_384) binary += String.fromCharCode(...bytes.subarray(i, i + 16_384));
    const result = st.capture({ url: 'https://example.invalid/indexeddb-quota', note: 'परीक्षण असली कोटा',
      noteLanguage: 'hi', chosenIntent: null, isPrivate: true,
      upload: { thumb: 'data:image/png;base64,' + btoa(binary), mediaKind: 'image', local: { width: 1, height: 1 }, fileName: 'synthetic.png' },
    });
    return { id: result.id, saved: await st.flushLocal(), status: st.getSaveStatus(result.id).state };
  });
  assert.equal(saved.saved, false);
  assert.equal(saved.status, 'needs_help');
  assert.equal((await persisted(page)).length, 0);
  const hasJournal = await page.evaluate(id => Object.keys(localStorage).some(k =>
    k.startsWith('neophi.wal.v1.') && localStorage.getItem(k)?.includes(id)), saved.id);
  assert.equal(hasJournal, true);
  await cdp.send('Storage.overrideQuotaForOrigin', { origin: dev });
  await page.evaluate(async () => {
    const st = await import('/src/store/store.ts');
    if (!await st.retryPendingSave()) throw Error('Retry did not commit');
  });
  await page.reload();
  assert((await persisted(page)).some(m => m.id === saved.id && m.note === 'परीक्षण असली कोटा'));
}));
