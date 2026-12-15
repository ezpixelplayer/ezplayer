// The app library for Node app processes: the player-side glue every example and contributed app
// used to copy (settings loop, events long poll, leases, status, documents) plus the newer
// pieces (defaults, presence, audio analysis). The player writes it to `<show>/apps/_lib/app.mjs`
// on every show load, names the file in `EZP_APP_LIB`, and serves the same text at
// `/apps/_app.mjs`; an app loads it with `await import(pathToFileURL(process.env.EZP_APP_LIB).href)`.
// Plain ES module, Node 22, no dependencies, so a single app folder stays build-free.

export const APPS_LIB_VERSION = 1;

export const APPS_LIB_MJS = String.raw`// EZPlayer app library v${APPS_LIB_VERSION}. Written by the player; edits here are lost on the next show load.
// Usage: const ezp = await import(pathToFileURL(process.env.EZP_APP_LIB)); see the manual's "Writing an app".

const env = process.env;
export const version = ${APPS_LIB_VERSION};
export const base = (env.EZP_API_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
export const instance = env.EZP_APP_INSTANCE ?? '';
export const appId = env.EZP_APP_ID ?? '';
export const dataDir = env.EZP_APP_DATA_DIR ?? '';
export const showFolder = env.EZP_SHOW_FOLDER ?? '';
const token = env.EZP_APP_TOKEN ?? '';
if (!instance || !token) {
    console.error('EZP_APP_INSTANCE and EZP_APP_TOKEN must be set (this program is started by the player)');
    process.exit(1);
}

export const auth = { 'x-ezp-app-token': token };
const json = { ...auth, 'content-type': 'application/json' };
/** A route of this instance: url('/status'). */
export const url = (path) => base + '/api/ezp/apps/' + encodeURIComponent(instance) + path;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const num = (v, lo, hi, dflt) => {
    const n = Number(v);
    return Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : dflt));
};

// ---- Stopping ----
const stopper = new AbortController();
/** Aborts when the player asks the process to stop. Pass it to long waits. */
export const stopping = stopper.signal;
export const isStopping = () => stopping.aborted;
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => stopper.abort());
/** Run cb once when the player asks the process to stop. */
export const onStop = (cb) => stopping.addEventListener('abort', cb, { once: true });

async function getJson(u, init) {
    const res = await fetch(u, init);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + u);
    return res.json();
}

// ---- Player defaults: what every app assumes unless its settings say otherwise ----
export const defaults = {
    fps: Math.round(num(env.EZP_FPS, 5, 60, 20)),
    idleMinutes: Math.round(num(env.EZP_IDLE_MINUTES, 0, 1440, 15)),
};
/** Re-read the owner's defaults (Options → Defaults for apps); failures keep the last values. */
export async function refreshDefaults() {
    try {
        const d = await getJson(base + '/api/ezp/apps/defaults');
        if (d) {
            defaults.fps = Math.round(num(d.fps, 5, 60, defaults.fps));
            defaults.idleMinutes = Math.round(num(d.idleMinutes, 0, 1440, defaults.idleMinutes));
        }
    } catch {
        /* the player is busy; last values stand */
    }
    return defaults;
}

// ---- Documents ----
export const docs = {
    async get(scope, key) {
        const res = await fetch(url('/data/' + scope + '/' + encodeURIComponent(key)), { headers: auth });
        if (res.status === 404) return null;
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return (res.headers.get('content-type') ?? '').includes('json') ? res.json() : res.text();
    },
    async put(scope, key, value, contentType) {
        const isRaw = typeof value === 'string' || value instanceof Uint8Array;
        const res = await fetch(url('/data/' + scope + '/' + encodeURIComponent(key)), {
            method: 'PUT',
            headers: { ...auth, 'content-type': contentType ?? (isRaw ? 'application/octet-stream' : 'application/json') },
            body: isRaw ? value : JSON.stringify(value),
        });
        return res.ok;
    },
    async remove(scope, key) {
        const res = await fetch(url('/data/' + scope + '/' + encodeURIComponent(key)), { method: 'DELETE', headers: auth });
        return res.ok;
    },
};

// ---- Settings: the owner's private "settings" document, re-read every few seconds ----
/**
 * settings(clean) → { value, error, refresh(), start(ms), stop(), onChange(cb) }
 * clean(raw) turns whatever is saved (or {}) into the shape the app wants; it runs on every read.
 * Also refreshes the player defaults on the same cadence.
 */
export function settings(clean, { key = 'settings', everyMs = 5000 } = {}) {
    const listeners = [];
    let timer;
    let last = '';
    const s = {
        value: clean({}),
        error: '',
        async refresh() {
            try {
                const raw = (await docs.get('private', key)) ?? {};
                s.value = clean(typeof raw === 'object' && raw ? raw : {});
                s.error = '';
            } catch (e) {
                s.error = 'Player not reachable: ' + e.message;
            }
            await refreshDefaults();
            const now = JSON.stringify([s.value, defaults]);
            if (now !== last) {
                last = now;
                for (const cb of listeners) cb(s.value, defaults);
            }
            return s.value;
        },
        start(ms = everyMs) {
            s.stop();
            timer = setInterval(() => void s.refresh(), ms);
            timer.unref?.();
            return s.refresh();
        },
        stop() {
            if (timer) clearInterval(timer);
            timer = undefined;
        },
        onChange(cb) {
            listeners.push(cb);
            return () => listeners.splice(listeners.indexOf(cb), 1);
        },
    };
    onStop(() => s.stop());
    return s;
}

// ---- Status out: deduplicated, rate limited, and repeated every couple of seconds so pages see the app is alive ----
let lastStatusJson = '';
let lastStatusAt = 0;
let statusTimer;
/**
 * publishStatus(state, { heartbeatMs, minIntervalMs }): sends when the status changed (at most once
 * per minIntervalMs; a change inside the gap is sent when the gap ends) or when heartbeatMs passed.
 * Live numbers can go in the status every frame without flooding the pages.
 */
export async function publishStatus(state, { heartbeatMs = 2000, minIntervalMs = 100 } = {}) {
    const j = JSON.stringify(state);
    const now = Date.now();
    if (j === lastStatusJson && now - lastStatusAt < heartbeatMs) return false;
    const wait = minIntervalMs - (now - lastStatusAt);
    if (wait > 0) {
        // Keep the newest; send it when the gap ends.
        pendingStatus = j;
        statusTimer ??= setTimeout(() => {
            statusTimer = undefined;
            const p = pendingStatus;
            pendingStatus = undefined;
            if (p !== undefined && p !== lastStatusJson) void putStatus(p);
        }, wait);
        return false;
    }
    await putStatus(j);
    return true;
}
let pendingStatus;
async function putStatus(j) {
    lastStatusJson = j;
    lastStatusAt = Date.now();
    await fetch(url('/status'), { method: 'PUT', headers: json, body: j }).catch(() => undefined);
}

// ---- Presence: which visitor pages are open, kept from the player's ezp.presence events ----
export const presence = {
    /** client id → { client, source, firstSeen, lastSeen } */
    clients: new Map(),
    _join: [],
    _leave: [],
    onJoin(cb) {
        presence._join.push(cb);
    },
    onLeave(cb) {
        presence._leave.push(cb);
    },
    /** Ask the player who is there now (a process that just started has missed the arrivals). */
    async load() {
        const r = await getJson(url('/clients'), { headers: auth }).catch(() => null);
        presence.clients.clear();
        for (const c of r?.clients ?? []) presence.clients.set(c.client, c);
        return presence.clients;
    },
    _apply(ev) {
        const d = ev.data;
        if (d.state === 'here') {
            const rec = { client: ev.client, source: d.source, firstSeen: ev.ts, lastSeen: ev.ts };
            presence.clients.set(ev.client, rec);
            for (const cb of presence._join) cb(rec, ev);
        } else if (d.state === 'gone') {
            const rec = presence.clients.get(ev.client);
            presence.clients.delete(ev.client);
            for (const cb of presence._leave) cb(rec ?? { client: ev.client, source: d.source }, ev);
        }
    },
};

// ---- Events in: long poll until the player stops us ----
/**
 * events(handler, { sinceStart }) → stop()
 * handler(ev) gets every visitor event; presence events feed "presence" and are passed on too.
 * With sinceStart (the default), events queued before this process started are skipped: they were
 * handled by the last run, or belong to a state the app has already saved.
 */
export function events(handler, { sinceStart = true, waitSeconds = 30 } = {}) {
    const startedAt = Date.now();
    const ctl = new AbortController();
    onStop(() => ctl.abort());
    (async () => {
        let since = 0;
        while (!ctl.signal.aborted) {
            try {
                const res = await fetch(url('/events?since=' + since + '&wait=' + waitSeconds), {
                    headers: auth,
                    signal: ctl.signal,
                });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                const { events: list = [] } = await res.json();
                for (const ev of list) {
                    since = Math.max(since, ev.id);
                    if (ev.data?.type === 'ezp.presence') presence._apply(ev);
                    if (sinceStart && ev.ts < startedAt - 2000) continue;
                    try {
                        await handler(ev);
                    } catch (e) {
                        console.error('event handler failed:', e);
                    }
                }
            } catch (e) {
                if (ctl.signal.aborted) return;
                console.log('events: ' + e.message);
                await sleep(2000);
            }
        }
    })();
    return () => ctl.abort();
}

// ---- Overlay targets and leases ----
/** Models that can take an overlay; query like { detail: 'submodels', model: 'Tree' }. */
export async function targets(query = {}) {
    const q = new URLSearchParams();
    if (query.detail) q.set('detail', query.detail);
    if (query.model) q.set('model', query.model);
    if (query.groups) q.set('groups', '1');
    const r = await getJson(base + '/api/ezp/overlays/targets' + (q.size ? '?' + q : ''));
    return r?.targets ?? [];
}
/** One target by its lease name ("Model" or "Model/Submodel"), with its shape; null when gone. */
export async function target(name) {
    const slash = name.indexOf('/');
    const model = slash > 0 ? name.slice(0, slash) : name;
    const rows = await targets({ detail: 'submodels', model });
    return rows.find((t) => (t.target ?? t.model) === name || (!t.subModel && t.model === name)) ?? null;
}

/**
 * lease({ target, format, name, mode, blend, ttlMs, width, height, channels, min })
 * Opens an exclusive lease on the target and returns { info, payload, width, height, nodeCount,
 * send(), close(), lost }. format 'buffer' (the default) paints the xLights render buffer, so any
 * model works; 'grid' needs a dense grid; 'nodes' is one color per node. A refused lease throws a
 * message that names who has the model.
 */
export async function lease(opts) {
    const t = await target(opts.target);
    if (!t) throw new Error('"' + opts.target + '" is not a model that can take an overlay');
    const format = opts.format ?? 'buffer';
    const min = opts.min ?? {};
    const w = format === 'grid' ? t.width : (t.buffer?.width ?? t.width);
    const h = format === 'grid' ? t.height : (t.buffer?.height ?? t.height);
    if (format !== 'nodes' && (!w || !h)) throw new Error('"' + opts.target + '" has no ' + format + ' to paint');
    if ((min.width && w < min.width) || (min.height && h < min.height) || (min.nodes && t.nodeCount < min.nodes)) {
        throw new Error('"' + opts.target + '" is too small for this app');
    }
    const body = {
        model: t.model,
        subModel: t.subModel,
        format,
        mode: opts.mode ?? 'exclusive',
        blend: opts.blend ?? 'replace',
        ttlMs: opts.ttlMs ?? 10_000,
        name: opts.name ?? instance,
        channels: opts.channels,
        width: format === 'nodes' ? undefined : (opts.width ?? w),
        height: format === 'nodes' ? undefined : (opts.height ?? h),
        opacity: opts.opacity,
    };
    const res = await fetch(base + '/api/ezp/overlays', { method: 'POST', headers: json, body: JSON.stringify(body) });
    const opened = await res.json().catch(() => ({}));
    if (!opened.ok || !opened.lease) {
        const who = opened.heldBy?.title ?? opened.heldBy?.name;
        throw new Error(opened.error ? opened.error + (who ? ' (' + who + ')' : '') : 'HTTP ' + res.status);
    }
    const info = opened.lease;
    const l = {
        target: opts.target,
        info,
        payload: new Uint8Array(info.frameBytes),
        width: info.width,
        height: info.height,
        nodeCount: info.nodeCount,
        seq: 1,
        lost: false,
        /** Send the payload; false (and lost) when the lease is gone: expired, or the show was reloaded. */
        async send() {
            try {
                const r = await fetch(base + '/api/ezp/overlays/' + info.id + '/frame?token=' + info.token + '&seq=' + l.seq++, {
                    method: 'PUT',
                    headers: { 'content-type': 'application/octet-stream' },
                    body: l.payload,
                });
                if (!r.ok) l.lost = true;
                return r.ok;
            } catch {
                return true; // a network blip: keep the lease and try the next frame
            }
        },
        async close() {
            l.lost = true;
            openLeases.delete(l);
            await fetch(base + '/api/ezp/overlays/' + info.id + '?token=' + info.token, { method: 'DELETE' }).catch(() => undefined);
        },
    };
    openLeases.add(l);
    return l;
}
/** Leases still open; the player gets them back when the process is asked to stop. */
const openLeases = new Set();
onStop(() => {
    for (const l of openLeases) void l.close();
});

// ---- Audio analysis: the show's audio as a few numbers, ahead of time ----
/**
 * audio() → { start(), stop(), state, frameFor(nowMs?), latest }
 * Frames are { playAt, level, peak, bands[8], onset } on the player clock; frameFor() returns the
 * one for right now (or a neutral frame when nothing is playing). state: off, connecting, active,
 * unavailable (no WebSocket in this Node).
 */
export function audio({ maxQueue = 64 } = {}) {
    const neutral = { playAt: 0, level: 0, peak: 0, bands: [0, 0, 0, 0, 0, 0, 0, 0], onset: false, neutral: true };
    let ws;
    let queue = [];
    let retry = 1000;
    let offset = 0;
    let wanted = false;
    const a = {
        state: 'off',
        latest: neutral,
        /** When the last frame arrived (ms, this clock); 0 before any. */
        lastFrameAt: 0,
        /** True while frames keep coming: connected and the show is playing something. */
        get hearing() {
            return a.state === 'active' && Date.now() - a.lastFrameAt < 2000;
        },
        /** Connect, unless already connecting, connected, or known unavailable. */
        start() {
            if (a.state !== 'off') return;
            wanted = true;
            connect();
        },
        stop() {
            wanted = false;
            queue = [];
            a.state = 'off';
            if (ws) ws.close();
            ws = undefined;
        },
        /** The frame that is playing now; onsets are reported once, on the first call that sees them. */
        frameFor(now = Date.now()) {
            const t = now + offset;
            while (queue.length > 1 && queue[1].playAt <= t) queue.shift();
            const f = queue[0];
            if (!f || Math.abs(f.playAt - t) > 1000) return neutral;
            const out = f;
            if (f.onset) queue[0] = { ...f, onset: false };
            return out;
        },
    };
    function connect() {
        if (!wanted || ws) return;
        if (typeof WebSocket !== 'function') {
            a.state = 'unavailable';
            return;
        }
        a.state = 'connecting';
        try {
            ws = new WebSocket(base.replace(/^http/, 'ws') + '/api/ezp/audio/analysis');
        } catch {
            ws = undefined;
            a.state = 'unavailable';
            return;
        }
        ws.onmessage = (ev) => {
            let msg;
            try {
                msg = JSON.parse(ev.data);
            } catch {
                return;
            }
            if (msg.type === 'hello') {
                offset = msg.serverNow - Date.now();
                a.state = 'active';
                retry = 1000;
            } else if (msg.type === 'analysis') {
                a.lastFrameAt = Date.now();
                a.latest = msg;
                queue.push(msg);
                if (queue.length > maxQueue) queue.shift();
            }
        };
        ws.onclose = () => {
            ws = undefined;
            queue = [];
            if (!wanted) return;
            a.state = 'connecting';
            setTimeout(connect, retry);
            retry = Math.min(retry * 2, 30_000);
        };
        ws.onerror = () => ws?.close();
    }
    onStop(() => a.stop());
    return a;
}

// ---- The frame loop ----
/**
 * loop(step, { idleMs }) runs step(now) until the player stops the process. step returns true
 * while it is painting (then it runs at defaults.fps) and false while idle (then every idleMs).
 */
export async function loop(step, { idleMs = 200, minMs = 10 } = {}) {
    while (!isStopping()) {
        const t0 = Date.now();
        let busy = false;
        try {
            busy = (await step(t0)) === true;
        } catch (e) {
            console.error('loop step failed:', e);
        }
        const period = busy ? 1000 / defaults.fps : idleMs;
        await sleep(Math.max(minMs, period - (Date.now() - t0)));
    }
}
`;
