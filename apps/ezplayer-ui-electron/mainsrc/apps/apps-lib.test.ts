// The app library runs inside app processes against the real routes, so it is tested the same
// way: written to a file, imported, and pointed at a small server that answers like the player.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';
import { APPS_LIB_MJS } from './apps-lib';

interface Lib {
    defaults: { fps: number; idleMinutes: number };
    refreshDefaults(): Promise<{ fps: number; idleMinutes: number }>;
    settings(clean: (raw: Record<string, unknown>) => unknown): {
        value: unknown;
        refresh(): Promise<unknown>;
        onChange(cb: (v: unknown) => void): void;
    };
    publishStatus(state: unknown, opts?: { minIntervalMs?: number }): Promise<boolean>;
    events(handler: (ev: { data: unknown }) => void, opts?: { sinceStart?: boolean }): () => void;
    presence: { clients: Map<string, unknown>; load(): Promise<Map<string, unknown>> };
    lease(opts: Record<string, unknown>): Promise<{
        width: number;
        height: number;
        payload: Uint8Array;
        send(): Promise<boolean>;
        close(): Promise<void>;
        lost: boolean;
    }>;
    target(name: string): Promise<{ target?: string; model: string } | null>;
    docs: {
        get(scope: string, key: string): Promise<unknown>;
        put(scope: string, key: string, v: unknown): Promise<boolean>;
    };
    audio(): { state: string; frameFor(now?: number): { level: number } };
}

const seen: { method: string; url: string; body?: unknown }[] = [];
const docsStore: Record<string, unknown> = { 'private/settings': { model: 'Tree', junk: 1 } };
let pending: { data: unknown }[] = [];
let server: http.Server;
let lib: Lib;
let dir: string;

function serve(req: http.IncomingMessage, res: http.ServerResponse): void {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
        const u = new URL(req.url ?? '/', 'http://x');
        const body = raw && req.headers['content-type']?.includes('json') ? JSON.parse(raw) : raw || undefined;
        seen.push({ method: req.method ?? '', url: u.pathname + u.search, body });
        const reply = (code: number, obj: unknown) => {
            res.writeHead(code, { 'content-type': 'application/json' });
            res.end(JSON.stringify(obj));
        };
        const p = u.pathname;
        if (p === '/api/ezp/apps/defaults') return reply(200, { fps: 40, idleMinutes: 7 });
        if (p === '/api/ezp/overlays/targets') {
            return reply(200, {
                ok: true,
                targets: [
                    { model: 'Tree', target: 'Tree', nodeCount: 800, type: 'Tree', buffer: { width: 16, height: 50 } },
                    {
                        model: 'Tree',
                        subModel: 'Star',
                        target: 'Tree/Star',
                        nodeCount: 20,
                        buffer: { width: 5, height: 4 },
                    },
                ],
            });
        }
        if (p === '/api/ezp/overlays' && req.method === 'POST') {
            const b = body as { width: number; height: number; format: string; subModel?: string; model: string };
            if (b.subModel === 'Star')
                return reply(409, { ok: false, error: 'model in use', heldBy: { title: 'Tetris' } });
            const frameBytes = b.format === 'nodes' ? 800 * 3 : b.width * b.height * 3;
            return reply(200, {
                ok: true,
                lease: { id: 7, token: 99, width: b.width, height: b.height, nodeCount: 800, frameBytes },
            });
        }
        if (p.startsWith('/api/ezp/overlays/7/frame')) return reply(200, { ok: true });
        if (p === '/api/ezp/overlays/7' && req.method === 'DELETE') return reply(200, { ok: true });
        const m = p.match(/^\/api\/ezp\/apps\/tree\/(.*)$/);
        if (!m) return reply(404, { error: 'no' });
        if (req.headers['x-ezp-app-token'] !== 'tok') return reply(401, { error: 'token' });
        const rest = m[1];
        if (rest.startsWith('data/')) {
            const key = rest.slice(5);
            if (req.method === 'PUT') {
                docsStore[key] = body;
                return reply(200, { ok: true });
            }
            return docsStore[key] === undefined ? reply(404, {}) : reply(200, docsStore[key]);
        }
        if (rest === 'status') return reply(200, { ok: true, seq: 1 });
        if (rest === 'clients')
            return reply(200, { clients: [{ client: 'p1', source: 'lan', firstSeen: 1, lastSeen: 2 }] });
        if (rest.startsWith('events')) {
            const out = pending.map((e, i) => ({ id: i + 1, ts: Date.now(), source: 'lan', client: 'p1', ...e }));
            pending = [];
            return reply(200, { events: out });
        }
        reply(404, { error: 'no' });
    });
}

beforeAll(async () => {
    server = http.createServer(serve);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ezp-applib-'));
    const file = path.join(dir, 'app.mjs');
    await fsp.writeFile(file, APPS_LIB_MJS);
    Object.assign(process.env, {
        EZP_API_URL: `http://127.0.0.1:${port}`,
        EZP_APP_INSTANCE: 'tree',
        EZP_APP_TOKEN: 'tok',
        EZP_FPS: '20',
        EZP_IDLE_MINUTES: '15',
    });
    lib = (await import(pathToFileURL(file).href)) as Lib;
});

afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await fsp.rm(dir, { recursive: true, force: true });
});

describe('the app library', () => {
    it('reads defaults from the environment and then from the player', async () => {
        expect(lib.defaults).toEqual({ fps: 20, idleMinutes: 15 });
        await lib.refreshDefaults();
        expect(lib.defaults).toEqual({ fps: 40, idleMinutes: 7 });
    });

    it('cleans the settings document and reports changes once', async () => {
        const s = lib.settings((raw) => ({ model: typeof raw.model === 'string' ? raw.model : '' }));
        const changes: unknown[] = [];
        s.onChange((v) => changes.push(v));
        await s.refresh();
        await s.refresh();
        expect(s.value).toEqual({ model: 'Tree' });
        expect(changes).toEqual([{ model: 'Tree' }]);
    });

    it('publishes status only when it changes, at most so often', async () => {
        const fast = { minIntervalMs: 0 };
        expect(await lib.publishStatus({ a: 1 }, fast)).toBe(true);
        expect(await lib.publishStatus({ a: 1 }, fast)).toBe(false);
        expect(await lib.publishStatus({ a: 2 }, fast)).toBe(true);
        // Inside the gap the newest change waits for the gap to end, then goes out once.
        expect(await lib.publishStatus({ a: 3 }, { minIntervalMs: 60 })).toBe(false);
        expect(await lib.publishStatus({ a: 4 }, { minIntervalMs: 60 })).toBe(false);
        await new Promise((r) => setTimeout(r, 120));
        const puts = seen.filter((r) => r.url === '/api/ezp/apps/tree/status');
        expect(puts.map((r) => r.body)).toEqual([{ a: 1 }, { a: 2 }, { a: 4 }]);
    });

    it('opens a buffer lease on a target and sends frames', async () => {
        const l = await lib.lease({ target: 'Tree', name: 'Test' });
        expect([l.width, l.height]).toEqual([16, 50]);
        expect(l.payload.length).toBe(16 * 50 * 3);
        expect(await l.send()).toBe(true);
        await l.close();
        expect(l.lost).toBe(true);
        const open = seen.find((r) => r.method === 'POST' && r.url === '/api/ezp/overlays')!;
        expect(open.body).toMatchObject({ model: 'Tree', format: 'buffer', width: 16, height: 50, mode: 'exclusive' });
    });

    it('names who holds a refused model', async () => {
        await expect(lib.lease({ target: 'Tree/Star', format: 'nodes' })).rejects.toThrow(/model in use \(Tetris\)/);
        await expect(lib.lease({ target: 'Nope' })).rejects.toThrow(/not a model/);
    });

    it('delivers events and keeps presence from the player', async () => {
        const got: unknown[] = [];
        pending = [{ data: { type: 'ezp.presence', state: 'here', source: 'lan' } }, { data: { type: 'add', x: 1 } }];
        const stop = lib.events((ev) => got.push(ev.data));
        await new Promise((r) => setTimeout(r, 150));
        stop();
        expect(got).toEqual([
            { type: 'ezp.presence', state: 'here', source: 'lan' },
            { type: 'add', x: 1 },
        ]);
        expect([...lib.presence.clients.keys()]).toEqual(['p1']);
        await lib.presence.load();
        expect(lib.presence.clients.get('p1')).toMatchObject({ source: 'lan', firstSeen: 1 });
    });

    it('reads and writes documents', async () => {
        expect(await lib.docs.get('private', 'missing')).toBeNull();
        expect(await lib.docs.put('private', 'tree', { n: 1 })).toBe(true);
        expect(await lib.docs.get('private', 'tree')).toEqual({ n: 1 });
    });

    it('is neutral without an audio feed', () => {
        const a = lib.audio();
        expect(a.state).toBe('off');
        expect(a.frameFor().level).toBe(0);
    });
});
