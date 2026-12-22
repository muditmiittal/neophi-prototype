import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { launchBrowser } from './browser.mjs';

await fs.mkdir('SCREENSHOTS', { recursive: true });
const browser = await launchBrowser();
const errors = [];
const waitForSaves = (page, expression) => page.waitForFunction(async (predicate) => {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('neophi-library');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    if (!db.objectStoreNames.contains('saves')) return false;
    const items = await new Promise((resolve, reject) => {
      const request = db.transaction('saves').objectStore('saves').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (predicate === 'seeded') return items.length >= 3;
    if (predicate === 'triaged') return items.some((m) => m.resurfaceDoneAt) && items.some((m) => m.resurfaceSnoozedUntil);
    return items.some((m) => m.note === predicate || m.source.url === predicate);
  } finally {
    db.close();
  }
}, expression);
try {
  const context = await browser.newContext();
  await context.route('http://localhost:8787/api/**', (route) => route.fulfill({
    json: { ok: true, gemini: false, items: [] },
    headers: { 'access-control-allow-origin': '*' },
  }));
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
  page.on('requestfailed', (request) => errors.push(`requestfailed: ${new URL(request.url()).pathname}: ${request.failure()?.errorText}`));
  await page.goto('http://localhost:4173/app');
  await page.getByRole('button', { name: /Load the full sample library/ }).click();
  await page.waitForURL('**/app/today');
  // Explicit synthetic samples, never presented as the user's real activity.
  await waitForSaves(page, 'seeded');
  await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('neophi-library');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction('saves', 'readwrite');
      const saves = transaction.objectStore('saves');
      const read = saves.getAll();
      transaction.onerror = () => reject(transaction.error);
      transaction.oncomplete = () => { db.close(); resolve(); };
      read.onsuccess = () => {
        const [first, second, third] = read.result;
        first.reminderAt = new Date(Date.now() - 60_000).toISOString();
        second.source.channel = 'share';
        second.createdAt = new Date().toISOString();
        second.note = 'कल यह देखना · sample note';
        third.note = null;
        third.momentPins = [{ id: 'sample-pin', from: 0, to: 3, label: 'Sample moment' }];
        for (const item of [first, second, third]) saves.put(item);
      };
    };
  }));
  await page.reload();
  await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt');
    event.prompt = async () => {};
    event.userChoice = Promise.resolve({ outcome: 'dismissed' });
    globalThis.dispatchEvent(event);
  });
  await page.getByRole('complementary', { name: 'Install app' }).waitFor();
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  console.log('Second-visit install hint and dismissal: passed (synthetic browser offer)');
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
    await page.evaluate(async () => { globalThis.scrollTo({ top: 0, behavior: 'instant' }); await globalThis.document.fonts.ready; await new Promise((resolve) => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))); });
    await page.screenshot({ path: `SCREENSHOTS/today-${width}.png`, fullPage: true });
    assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth), false, `overflow at ${width}`);
    console.log(`Today ${width}: rendered, no horizontal overflow`);
  }
  const back = page.getByRole('region', { name: 'Back to this', exact: true });
  await back.getByRole('button', { name: 'Not now', exact: true }).first().click();
  await back.getByRole('button', { name: 'Done', exact: true }).first().click();
  await waitForSaves(page, 'triaged');
  await page.getByRole('button', { name: 'Add your words', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Your exact words' }).fill('  रविवार को देखना · sample  ');
  await page.getByRole('button', { name: 'Keep my words' }).click();
  await waitForSaves(page, '  रविवार को देखना · sample  ');
  console.log('Snooze, Done and verbatim Hindi note: passed');
  await page.goto(`http://localhost:4173/app/capture?title=Shared%20sample&text=${encodeURIComponent('कल देखना https://example.com/reel')}`);
  await page.getByRole('dialog').waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Link', exact: true }).inputValue(), 'https://example.com/reel');
  console.log('Capture prefill: passed');
  const origin = 'http://localhost:4173';
  const link = 'https://example.org/foundation-workflow';
  await context.route(link, (route) => route.fulfill({
    headers: { 'content-type': 'text/html', 'access-control-allow-origin': '*' },
    body: '<meta property="og:title" content="Foundation workflow"><meta property="og:description" content="Preview fixture">',
  }));
  await page.goto(`${origin}/app/share?text=${encodeURIComponent('Shared text ' + link + '?utm_source=test')}`);
  await page.waitForURL('**/app/inbox');
  await waitForSaves(page, link);
  await page.getByRole('heading', { name: 'Foundation workflow' }).waitFor();
  await page.getByRole('link', { name: 'Search', exact: true }).click();
  await page.getByRole('searchbox', { name: 'What do you remember?' }).fill('foundation work');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('combobox', { name: 'Platform' }).selectOption('web');
  await page.getByRole('link', { name: 'Foundation workflow' }).click();
  await page.getByText('Preview fixture').waitFor();
  await page.getByRole('textbox', { name: 'Tags' }).fill('browser-fixture');
  await page.getByRole('button', { name: 'Save tags' }).click();
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'View plans' }).click();
  await page.getByRole('heading', { name: /Pro/ }).first().waitFor();
  await page.getByRole('link', { name: 'Back to Settings' }).click();
  const exported = page.waitForEvent('download');
  await page.getByRole('button', { name: 'JSON (complete)' }).click();
  const data = JSON.parse(await fs.readFile(await (await exported).path(), 'utf8'));
  assert.ok(data.saves.some((save) => save.url === link && save.tags.includes('browser-fixture')));
  const csvDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSV', exact: true }).click();
  const csv = await fs.readFile(await (await csvDownload).path(), 'utf8');
  assert.ok(csv.includes(link) && csv.includes('browser-fixture'));
  const bookmark = 'https://example.net/foundation-bookmark';
  await page.locator('input[accept*=".html"]').setInputFiles({
    name: 'bookmarks.html',
    mimeType: 'text/html',
    buffer: Buffer.from(`<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><A HREF="${bookmark}">Foundation bookmark</A></DL>`),
  });
  await waitForSaves(page, bookmark);
  console.log('Share, durable save, preview, filtered search, tags, Pro, bookmark import and JSON/CSV export: passed');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(`${origin}/app/capture`);
  await page.evaluate(() => navigator.clipboard.writeText('Copied https://example.net/from-clipboard?utm_source=test'));
  await page.getByRole('button', { name: 'Paste from clipboard' }).click();
  assert.equal(await page.getByRole('textbox', { name: 'Link', exact: true }).inputValue(), 'https://example.net/from-clipboard');
  console.log('Clipboard capture: passed');
  const instagram = 'https://www.instagram.com/p/embedFixture';
  let opened = 0;
  await context.route(`${instagram}/embed/`, (route) => {
    opened++;
    return route.fulfill({ contentType: 'text/html', body: '<title>Instagram embed fixture</title>' });
  });
  await page.goto(`${origin}/app/share?url=${encodeURIComponent(instagram)}`);
  await page.waitForURL('**/app/inbox');
  await waitForSaves(page, instagram);
  await page.goto(`${origin}/app/search?q=embedFixture`);
  await page.getByRole('link', { name: 'instagram.com', exact: true }).click();
  assert.equal(await page.locator('iframe').count(), 0);
  const embed = page.waitForResponse(`${instagram}/embed/`);
  await page.getByRole('button', { name: 'Preview on Instagram' }).click();
  await embed;
  assert.equal(opened, 1);
  console.log('Instagram embed requested only after opening the preview: passed');
  console.log(`Online console/page errors: ${errors.length}`);
  await page.waitForLoadState('networkidle');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await context.setOffline(true);
  const offline = 'https://www.instagram.com/p/offlineFixture';
  await page.goto(`${origin}/app/share?url=${encodeURIComponent(offline)}`);
  await page.waitForURL('**/app/inbox');
  await waitForSaves(page, offline);
  assert.equal(await page.locator('iframe').count(), 0);
  console.log('Offline share and deferred Meta embed: passed');
  for (const route of ['today', 'library']) {
    await page.goto(`http://localhost:4173/app/${route}`);
    await page.getByRole('navigation', { name: 'App', exact: true }).waitFor();
    if (route === 'today') await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
    else await page.getByRole('button', { name: /All saves/ }).waitFor();
    console.log(`Offline /app/${route}: passed`);
  }
  await fs.writeFile('SCREENSHOTS/console-errors.json', JSON.stringify(errors, null, 2));
  assert.deepEqual(errors, [], 'Unexpected console or page errors');
  console.log('No console or page errors');
  for (const error of [...new Set(errors)]) console.log(error);
} finally { await fs.writeFile('SCREENSHOTS/console-errors.json', JSON.stringify(errors, null, 2)); await browser.close(); }
