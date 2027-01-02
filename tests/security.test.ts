import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
// @ts-expect-error plain JavaScript module
import { verifySignature } from '../server/meta.mjs';
import { toCsv } from '../src/lib/exporting';
import { webUrl } from '../src/lib/urls';
import type { AppState } from '../src/store/types';

const SECRET = 'sec-test-secret';
const VERIFY = 'sec-test-verify';
const RELAY = 'sec-test-relay-token-0123456789';
let port = 0;
let base = '';
let serverRef: http.Server;
let dataDir = '';

const sign = (body: string) => 'sha256=' + crypto.createHmac('sha256', SECRET).update(body).digest('hex');

const rawRequest = (opts: { method?: string; path: string; headers?: Record<string, string>; body?: string }) =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: opts.method ?? 'GET', path: opts.path, headers: opts.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neophi-sec-test-'));
  process.env.NEOPHI_NO_LISTEN = '1';
  process.env.META_VERIFY_TOKEN = VERIFY;
  process.env.META_APP_SECRET = SECRET;
  process.env.NEOPHI_DATA = dataDir;
  process.env.NEOPHI_RELAY_TOKEN = RELAY;
  // @ts-expect-error plain JavaScript module
  const mod = await import('../server/index.mjs');
  serverRef = mod.server as http.Server;
  await new Promise<void>((r) => serverRef.listen(0, '127.0.0.1', r));
  port = (serverRef.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
});

afterAll(() => {
  serverRef?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('signature and relay token verification', () => {
  it('rejects multi-byte UTF-8 signatures without throwing RangeError', async () => {
    expect(verifySignature(Buffer.from('payload'), 'sha256=' + 'é'.repeat(64), SECRET)).toBe(false);
    expect(verifySignature(Buffer.from('payload'), null, SECRET)).toBe(false);
    const body = JSON.stringify({ object: 'instagram', entry: [] });
    const res = await fetch(`${base}/webhooks/instagram`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + 'é'.repeat(64) },
      body,
    });
    expect(res.status).toBe(401);
  });

  it('rejects multi-byte UTF-8 relay bearer tokens with 403', async () => {
    const fakeToken = 'é'.repeat(RELAY.length);
    const res = await rawRequest({
      path: '/relay/inbox',
      headers: { host: `127.0.0.1:${port}`, 'x-forwarded-for': '203.0.113.1', authorization: `Bearer ${fakeToken}` },
    });
    expect(res.status).toBe(403);
  });
});

describe('HTTP hardening and input validation', () => {
  it('returns 400 on malformed JSON or non-object bodies instead of 500', async () => {
    for (const [route, payload] of [
      ['/api/inbox/ack', '{not-json'],
      ['/api/inbox/ack', 'null'],
      ['/api/inbox/ack', '[]'],
      ['/replay', 'null'],
      ['/replay', '{bad'],
    ]) {
      const r = await fetch(`${base}${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
      });
      expect(r.status).toBe(400);
    }

    const badWebhook = 'null';
    const wr = await fetch(`${base}/webhooks/instagram`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(badWebhook) },
      body: badWebhook,
    });
    expect(wr.status).toBe(400);

    const badRelayAck = await fetch(`${base}/relay/ack`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${RELAY}` },
      body: 'null',
    });
    expect(badRelayAck.status).toBe(400);
  });

  it('returns 400 on a malformed Host header instead of crashing', async () => {
    const res = await rawRequest({ path: '/api/health', headers: { host: 'bad host name' } });
    expect(res.status).toBe(400);
  });

  it('blocks cross-origin browser requests to local API and replay routes', async () => {
    const evilOrigin = 'https://attacker.example';
    for (const [method, route, body] of [
      ['GET', '/api/inbox', undefined],
      ['POST', '/api/inbox/ack', JSON.stringify({ ids: [] })],
      ['POST', '/api/analyse', JSON.stringify({ input: {} })],
      ['POST', '/replay', JSON.stringify({ object: 'instagram', entry: [] })],
    ] as const) {
      const res = await rawRequest({
        method,
        path: route,
        headers: { host: `127.0.0.1:${port}`, origin: evilOrigin, 'content-type': 'text/plain' },
        body,
      });
      expect(res.status).toBe(403);
    }
    const preflight = await rawRequest({
      method: 'OPTIONS',
      path: '/api/inbox/ack',
      headers: { host: `127.0.0.1:${port}`, origin: evilOrigin },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('sets nosniff and no-store on webhook verification responses', async () => {
    const res = await fetch(`${base}/webhooks/instagram?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=check`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('handles malformed percent-encoding on static paths without throwing', async () => {
    const res = await rawRequest({ path: '/%E0%A4%A', headers: { host: `127.0.0.1:${port}` } });
    expect([400, 404]).toContain(res.status);
  });
});

describe('URL and export safety helpers', () => {
  it('rejects non-http(s) and credential-bearing URLs', () => {
    expect(webUrl('javascript:alert(1)')).toBeNull();
    expect(webUrl('data:text/html,hi')).toBeNull();
    expect(webUrl('https://user:pass@example.com/')).toBeNull();
    expect(webUrl('https://example.com/path')?.href).toBe('https://example.com/path');
  });

  it('prefixes formula-like CSV cells including pipes and leading whitespace', () => {
    const state: AppState = {
      version: 2,
      onboarded: true,
      memories: [
        {
          id: 'm1',
          createdAt: '2026-01-01T00:00:00.000Z',
          title: '=SUM(A1:A2)',
          sample: false,
          source: { channel: 'link', platform: 'web', url: 'https://example.com/' },
          mediaKind: 'none',
          note: '|cmd',
          extraNotes: [],
          noteLanguage: 'en',
          chosenIntent: null,
          private: false,
          status: 'ready',
          sourceNow: 'unsupported',
          analysis: null,
          categoryId: null,
          categoryPinned: false,
          projectIds: [],
          momentPins: [],
          reminderAt: null,
          ledger: [],
        },
      ],
      categories: [],
      projects: [],
      rules: [],
      settings: { features: {}, noteLanguage: 'en', retentionDays: 0, view: 'grid', provider: 'mock' },
      waitlist: [],
    };
    const csv = toCsv(state);
    expect(csv).toContain('"\'=SUM(A1:A2)"');
    expect(csv).toContain('"\'|cmd"');
  });
});
