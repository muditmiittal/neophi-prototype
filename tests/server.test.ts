// Exercise the webhook and relay with synthetic signed deliveries and a local HTTP server.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const SECRET = 'test-secret';
const VERIFY = 'test-verify';
const RELAY = 'test-relay-token-0123456789';
let base = '';
let serverRef: http.Server;
let dataDir = '';
const sign = (body: string) => 'sha256=' + crypto.createHmac('sha256', SECRET).update(body).digest('hex');
const post = (p: string, body: string, headers: Record<string, string> = {}) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neophi-test-'));
  process.env.NEOPHI_NO_LISTEN = '1';
  process.env.META_VERIFY_TOKEN = VERIFY;
  process.env.META_APP_SECRET = SECRET;
  process.env.NEOPHI_DATA = dataDir;
  process.env.NEOPHI_RELAY_TOKEN = RELAY;
  const previousKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'synthetic-test-key';
  // @ts-expect-error plain JavaScript module
  const mod = await import('../server/index.mjs').finally(() => {
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  });
  serverRef = mod.server as http.Server;
  await new Promise<void>((r) => serverRef.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(serverRef.address() as AddressInfo).port}`;
});
afterAll(() => { serverRef?.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const shareBody = (mid: string, note?: string) => JSON.stringify({ object: 'instagram', entry: [{ id: 'ig1', time: 1, messaging: [
  { sender: { id: 'u1' }, recipient: { id: 'ig1' }, timestamp: 1000, message: { mid, attachments: [{ type: 'ig_reel', payload: { url: 'https://www.instagram.com/reel/example/', title: 'Dosa batter trick', reel_video_id: 'r1' } }] } },
  ...(note ? [{ sender: { id: 'u1' }, recipient: { id: 'ig1' }, timestamp: 2000, message: { mid: mid + 'n', text: note } }] : []),
] }] });

describe('Instagram webhook on the server', () => {
  it('answers Meta\'s verification only with the right token', async () => {
    const ok = await fetch(`${base}/webhooks/instagram?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=abc123`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('abc123');
    expect((await fetch(`${base}/webhooks/instagram?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=x`)).status).toBe(403);
  });
  it('refuses an unsigned or wrongly signed delivery', async () => {
    const body = shareBody('m-bad');
    expect((await post('/webhooks/instagram', body)).status).toBe(401);
    expect((await post('/webhooks/instagram', body, { 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) })).status).toBe(401);
  });
  it('keeps the permalink and exact note from a signed share, then acknowledges it', async () => {
    const body = shareBody('m-1', 'Sunday dosa for Maa');
    const r = await post('/webhooks/instagram', body, { 'x-hub-signature-256': sign(body) });
    expect(r.status).toBe(200);
    expect((await r.json()).received).toBe(1);
    const inbox = (await (await fetch(`${base}/api/inbox`)).json()).items as Array<Record<string, unknown>>;
    const item = inbox.find((i) => i.mid === 'm-1')!;
    expect(item.note).toBe('Sunday dosa for Maa');
    expect(item.permalink).toBe('https://www.instagram.com/reel/example/');
    expect(item).not.toHaveProperty('title');
    expect(item).not.toHaveProperty('mediaFetch');
    expect(fs.readFileSync(path.join(dataDir, 'inbox.json'), 'utf8')).not.toContain('Dosa batter trick');
    const ack = await post('/api/inbox/ack', JSON.stringify({ ids: [item.id] }));
    expect((await ack.json()).acknowledged).toBe(1);
    const after = (await (await fetch(`${base}/api/inbox`)).json()).items as Array<Record<string, unknown>>;
    expect(after.find((i) => i.mid === 'm-1')).toBeUndefined();
  });
  it('does not fetch shared media or send Meta posts for analysis', async () => {
    const share = shareBody('video-1', 'Maa ke liye  🥞');
    const actualFetch = globalThis.fetch;
    const requests: string[] = [];
    const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).startsWith(base)) return actualFetch(url, init);
      requests.push(String(url));
      return new Response(null, { status: 404 });
    });
    try {
      await post('/webhooks/instagram', share, { 'x-hub-signature-256': sign(share) });
      for (const input of [{ dmMid: 'video-1' }, { url: 'https://m.facebook.com/reel/123' }]) {
        const response = await post('/api/analyse', JSON.stringify({ input }));
        expect(response.status).toBe(422);
      }
      expect(requests).toEqual([]);
    } finally {
      mock.mockRestore();
    }
  });

  it('imports a share and its notes once across webhook retries', async () => {
    const share = shareBody('m-retried', '  same words  ');
    const note = JSON.stringify({ object: 'instagram', entry: [{ messaging: [{
      sender: { id: 'u1' }, timestamp: 3000, message: { mid: 'm-retried-follow-up', text: '  same words  ' },
    }] }] });
    for (const body of [share, share, note, note]) await post('/webhooks/instagram', body, { 'x-hub-signature-256': sign(body) });
    await sleep(400);
    const { items } = await (await fetch(`${base}/api/inbox`)).json();
    expect(items.filter((item: { mid?: string }) => item.mid === 'm-retried')).toHaveLength(1);
    const notes = items.filter((item: { parentMid?: string }) => item.parentMid === 'm-retried');
    expect(notes).toHaveLength(1);
    expect(notes[0].text).toBe('  same words  ');
  });
  it('turns a note that arrives in a later delivery into a note event for the imported save', async () => {
    const body = shareBody('m-2');
    await post('/webhooks/instagram', body, { 'x-hub-signature-256': sign(body) });
    await sleep(300);
    const first = (await (await fetch(`${base}/api/inbox`)).json()).items as Array<Record<string, unknown>>;
    expect(first.find((i) => i.mid === 'm-2')).toBeUndefined(); // still inside the 20 second wait
    const late = JSON.stringify({ object: 'instagram', entry: [{ id: 'ig1', time: 2, messaging: [{ sender: { id: 'u1' }, recipient: { id: 'ig1' }, timestamp: 3000, message: { mid: 'late1', text: 'bought this for the pooja room' } }] }] });
    await post('/webhooks/instagram', late, { 'x-hub-signature-256': sign(late) });
    const items = (await (await fetch(`${base}/api/inbox`)).json()).items as Array<Record<string, unknown>>;
    const withNote = items.find((i) => i.mid === 'm-2');
    expect(withNote?.note).toBe('bought this for the pooja room'); // not yet imported, so it travels with the share
  });
});

describe('the relay between the public host and the laptop', () => {
  const proxied = { 'x-forwarded-for': '203.0.113.9' };
  const auth = { ...proxied, authorization: `Bearer ${RELAY}` };
  it('refuses every relay route without the token, even a nearly right one', async () => {
    for (const h of [proxied, { ...proxied, authorization: 'Bearer wrong' }, { ...proxied, authorization: `Bearer ${RELAY.slice(0, -1)}x` }]) {
      expect((await fetch(`${base}/relay/inbox`, { headers: h })).status).toBe(403);
      expect((await fetch(`${base}/relay/media/m-r1`, { headers: h })).status).toBe(403);
      expect((await fetch(`${base}/relay/ack`, { method: 'POST', headers: h, body: '{}' })).status).toBe(403);
    }
  });
  it('hands a permalink and note to the laptop, then clears both', async () => {
    const body = shareBody('m-r1', 'for the relay test');
    await post('/webhooks/instagram', body, { 'x-hub-signature-256': sign(body) });
    await sleep(400);
    const items = (await (await fetch(`${base}/relay/inbox`, { headers: auth })).json()).items as Array<Record<string, unknown>>;
    const item = items.find((i) => i.mid === 'm-r1')!;
    expect(item.note).toBe('for the relay test');
    expect(item.permalink).toBe('https://www.instagram.com/reel/example/');
    const shapes = (await (await fetch(`${base}/relay/shapes`, { headers: auth })).json()).shapes as Array<Record<string, unknown>>;
    expect(shapes.some((x) => x.attachmentType === 'ig_reel' && x.hasPermalink && x.urlHost === 'www.instagram.com')).toBe(true);
    expect(JSON.stringify(shapes)).not.toContain('Dosa batter trick');
    const ack = await fetch(`${base}/relay/ack`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ ids: [item.id] }) });
    expect((await ack.json()).acknowledged).toBe(1);
    expect((await fetch(`${base}/relay/media/m-r1`, { headers: auth })).status).toBe(404);
    const after = (await (await fetch(`${base}/relay/inbox`, { headers: auth })).json()).items as Array<Record<string, unknown>>;
    expect(after.find((i) => i.mid === 'm-r1')).toBeUndefined();
  });
});

describe('the public address', () => {
  it('shows health but nothing that costs money or exposes saves when a proxy header is present', async () => {
    const proxied = { 'x-forwarded-for': '203.0.113.9' };
    expect((await fetch(`${base}/api/health`, { headers: proxied })).status).toBe(200);
    expect(await (await fetch(`${base}/api/health`, { headers: proxied })).json()).toEqual({ ok: true });
    for (const p of ['/api/inbox', '/api/inbox/ack', '/api/embed', '/api/analyse', '/replay']) {
      const r = await fetch(base + p, { method: p === '/api/inbox' ? 'GET' : 'POST', headers: { ...proxied, 'content-type': 'application/json' }, body: p === '/api/inbox' ? undefined : '{}' });
      expect(r.status).toBe(403);
    }
  });
  it('still lets the webhook through the proxy', async () => {
    const proxied = { 'x-forwarded-for': '203.0.113.9' };
    const r = await fetch(`${base}/webhooks/instagram?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=ok`, { headers: proxied });
    expect(r.status).toBe(200);
  });
});
