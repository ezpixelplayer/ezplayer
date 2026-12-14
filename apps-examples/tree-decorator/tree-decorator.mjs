// This code is copyrighted.  The copyright holder is determined as documented in the Github repository history.
// This code is licensed under the Affero General Public License, version 3.0 or later.  Other licenses may be available from the copyright holders.

/**
 * Tree Decorator, an EZPlayer app.
 *
 * Visitors open the app's page on their phone, hang ornaments on a picture of a tree and recolour it;
 * their changes arrive here as app events. The tree is painted into an overlay lease on the grid model
 * the owner picks in the app settings (and, optionally, the star into a lease on a model of its own).
 * While nobody has changed anything for the idle time, the leases are released so the show owns the
 * model again; the decorations are kept and light up again with the next change.
 *
 * Environment (set by the player): EZP_API_URL, EZP_APP_INSTANCE, EZP_APP_TOKEN.
 * Settings come from the instance's private data key "settings", the tree from the key "tree".
 */

import { Tree, DEFAULT_TREE_COLOR } from './tree-model.mjs';

const base = (process.env.EZP_API_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const instance = process.env.EZP_APP_INSTANCE;
const token = process.env.EZP_APP_TOKEN;
if (!instance || !token) {
    console.error('EZP_APP_INSTANCE and EZP_APP_TOKEN must be set (this program is started by the player)');
    process.exit(1);
}

const authHeaders = { 'x-ezp-app-token': token };
const jsonHeaders = { ...authHeaders, 'content-type': 'application/json' };
const appUrl = (path) => `${base}/api/ezp/apps/${encodeURIComponent(instance)}${path}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DEFAULTS = { model: '', starModel: '', fps: 15, idleMinutes: 15, maxDecorations: 40 };
const num = (v, lo, hi, dflt) => {
    const n = Number(v);
    return Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : dflt));
};

// ---- Player API: settings, targets, saved tree, status ----

/** The instance settings, cleaned up; defaults when none are saved yet. */
async function loadSettings() {
    const res = await fetch(appUrl('/data/private/settings'), { headers: authHeaders });
    const s = res.status === 404 ? {} : res.ok ? ((await res.json()) ?? {}) : undefined;
    if (!s) throw new Error(`settings: HTTP ${res.status}`);
    return {
        model: typeof s.model === 'string' ? s.model.trim() : DEFAULTS.model,
        starModel: typeof s.starModel === 'string' ? s.starModel.trim() : DEFAULTS.starModel,
        fps: Math.round(num(s.fps, 5, 30, DEFAULTS.fps)),
        idleMinutes: Math.round(num(s.idleMinutes, 0, 240, DEFAULTS.idleMinutes)),
        maxDecorations: Math.round(num(s.maxDecorations, 5, 100, DEFAULTS.maxDecorations)),
    };
}

async function loadTargets() {
    const res = await fetch(`${base}/api/ezp/overlays/targets`);
    if (!res.ok) throw new Error(`targets: HTTP ${res.status}`);
    return (await res.json()).targets ?? [];
}

async function loadTree(tree) {
    try {
        const res = await fetch(appUrl('/data/private/tree'), { headers: authHeaders });
        if (res.ok) tree.load(await res.json());
    } catch {
        /* nothing saved yet */
    }
}

async function saveTree(tree, config) {
    const res = await fetch(appUrl('/data/private/tree'), {
        method: 'PUT',
        headers: jsonHeaders,
        body: JSON.stringify({ ...tree.snapshot(), max: config.maxDecorations }),
    }).catch(() => undefined);
    return !!res?.ok;
}

async function publishStatus(status) {
    await fetch(appUrl('/status'), { method: 'PUT', headers: jsonHeaders, body: JSON.stringify(status) }).catch(
        () => undefined,
    );
}

// ---- Overlay leases ----

/** Opens an exclusive grid lease on `model`; throws a readable error when it cannot. */
async function openLease(model, name, minW, minH) {
    const target = (await loadTargets()).find((t) => t.model === model);
    if (!target) throw new Error(`"${model}" is not a model that can take an overlay`);
    if (!target.width || !target.height || target.width < minW || target.height < minH) {
        throw new Error(`"${model}" is too small (needs at least ${minW}x${minH})`);
    }
    // The app token puts the instance title on the lease, so a refused lease names who has the model.
    const res = await fetch(`${base}/api/ezp/overlays`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
            model: target.model,
            format: 'grid',
            width: target.width,
            height: target.height,
            mode: 'exclusive',
            blend: 'replace',
            ttlMs: 10_000,
            name,
        }),
    });
    const opened = await res.json().catch(() => ({}));
    if (!opened.ok || !opened.lease) throw new Error(opened.error ?? `HTTP ${res.status}`);
    return { lease: opened.lease, payload: new Uint8Array(opened.lease.frameBytes), seq: 1 };
}

async function closeLease(l) {
    if (!l) return;
    await fetch(`${base}/api/ezp/overlays/${l.lease.id}?token=${l.lease.token}`, { method: 'DELETE' }).catch(
        () => undefined,
    );
}

/** Sends the payload; false when the lease is gone (expired, or the show was reloaded). */
async function sendFrame(l) {
    try {
        const res = await fetch(`${base}/api/ezp/overlays/${l.lease.id}/frame?token=${l.lease.token}&seq=${l.seq++}`, {
            method: 'PUT',
            headers: { 'content-type': 'application/octet-stream' },
            body: l.payload,
        });
        return res.ok;
    } catch {
        return true; // a network blip: keep the lease and try the next frame
    }
}

// ---- Main ----

async function main() {
    let quit = false;
    const poll = new AbortController();
    const stop = () => {
        quit = true;
        poll.abort();
    };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);

    const tree = new Tree();
    let config = { ...DEFAULTS };
    let configError = 'Starting up';
    let configured = false;
    let lastConfigCheck = -Infinity;
    await loadTree(tree);
    tree.max = config.maxDecorations;

    let lightsOn = tree.decorations.length > 0;
    let lastActivity = Date.now();
    let treeLease; // { lease, payload, seq }
    let starLease;
    let leaseError = '';
    let starError = '';
    let lastLeaseTry = 0;
    let lastStarTry = 0;
    let dirty = false;
    let lastSave = 0;
    const startedAt = Date.now();

    const starModelInUse = () => (config.starModel && config.starModel !== config.model ? config.starModel : '');
    const releaseTree = async () => {
        const l = treeLease;
        treeLease = undefined;
        await closeLease(l);
    };
    const releaseStar = async () => {
        const l = starLease;
        starLease = undefined;
        await closeLease(l);
    };

    const handleEvent = (ev) => {
        if (!configured || !ev?.data || typeof ev.data !== 'object') return;
        if (tree.apply(ev.data)) {
            lightsOn = true;
            lastActivity = Date.now();
            dirty = true;
        }
    };

    const pollEvents = async () => {
        let since = 0;
        while (!quit) {
            try {
                const res = await fetch(appUrl(`/events?since=${since}&wait=30`), {
                    headers: authHeaders,
                    signal: poll.signal,
                });
                if (!res.ok) throw new Error(`events: HTTP ${res.status}`);
                const { events = [] } = await res.json();
                for (const ev of events) {
                    since = Math.max(since, ev.id);
                    // Changes queued before this process started were already part of the saved tree.
                    if (ev.ts >= startedAt - 2000) handleEvent(ev);
                }
            } catch (e) {
                if (quit) return;
                console.log(`events: ${e.message}`);
                await sleep(2000);
            }
        }
    };
    // Settings first, so the first visitor changes are not dropped as "not set up".
    try {
        config = await loadSettings();
        tree.max = config.maxDecorations;
        configured = config.model !== '';
        configError = configured ? '' : 'Not set up yet: the owner needs to pick a model in the app settings.';
        lastConfigCheck = Date.now();
    } catch (e) {
        configError = `Player not reachable: ${e.message}`;
    }
    void pollEvents();

    let lastStatusJson = '';
    let lastStatusAt = 0;

    while (!quit) {
        const t0 = Date.now();

        // Settings are re-read every few seconds so the owner can change the model without a restart.
        if (t0 - lastConfigCheck > 5000) {
            lastConfigCheck = t0;
            try {
                config = await loadSettings();
                tree.max = config.maxDecorations;
                configured = config.model !== '';
                configError = configured ? '' : 'Not set up yet: the owner needs to pick a model in the app settings.';
            } catch (e) {
                configured = false;
                configError = `Player not reachable: ${e.message}`;
            }
        }

        const idleMs = config.idleMinutes * 60_000;
        if (lightsOn && idleMs > 0 && t0 - lastActivity > idleMs) lightsOn = false;

        // The tree's model: lit while there is something to show, released otherwise.
        const lit = configured && lightsOn;
        if (treeLease && (!lit || treeLease.lease.model !== config.model)) await releaseTree();
        if (lit && !treeLease && t0 - lastLeaseTry > 5000) {
            lastLeaseTry = t0;
            try {
                treeLease = await openLease(config.model, 'Decorate the Tree', 3, 5);
                leaseError = '';
            } catch (e) {
                leaseError = `Could not light the tree: ${e.message}`;
            }
        }
        if (treeLease) {
            tree.render(treeLease.payload, treeLease.lease.width, treeLease.lease.height, t0, !starLease);
            if (!(await sendFrame(treeLease))) treeLease = undefined;
        }

        // The star's own model, if one is chosen: lit and released along with the tree.
        const starModel = starModelInUse();
        const starLit = lit && starModel !== '';
        if (starLease && (!starLit || starLease.lease.model !== starModel)) await releaseStar();
        if (starLit && !starLease && t0 - lastStarTry > 5000) {
            lastStarTry = t0;
            try {
                starLease = await openLease(starModel, 'Decorate the Tree (star)', 1, 1);
                starError = '';
            } catch (e) {
                starError = `Could not light the star: ${e.message}`;
            }
        }
        if (starLease) {
            tree.renderStar(starLease.payload, starLease.lease.width, starLease.lease.height);
            if (!(await sendFrame(starLease))) starLease = undefined;
        }

        if (dirty && t0 - lastSave > 1000) {
            lastSave = t0;
            if (await saveTree(tree, config)) dirty = false;
        }

        const status = {
            phase: !configured ? 'off' : treeLease ? 'lit' : 'resting',
            treeColor: tree.color ?? DEFAULT_TREE_COLOR,
            decorations: tree.decorations,
            max: tree.max,
            message: !configured
                ? configError
                : leaseError && lightsOn && !treeLease
                  ? leaseError
                  : starError && lightsOn && starModelInUse() && !starLease
                    ? starError
                    : !lightsOn && tree.decorations.length
                      ? 'The lights are resting. Add or change something to light the tree again.'
                      : '',
        };
        const json = JSON.stringify(status);
        if (json !== lastStatusJson || t0 - lastStatusAt > 2000) {
            lastStatusJson = json;
            lastStatusAt = t0;
            await publishStatus(status);
        }

        // Faster while painting; slow enough to stay light when idle, yet quick to show a visitor's change.
        const frameMs = treeLease ? 1000 / config.fps : 200;
        await sleep(Math.max(20, Math.min(frameMs, 200) - (Date.now() - t0)));
    }

    await releaseTree();
    await releaseStar();
    if (dirty) await saveTree(tree, config);
}

main().then(
    () => process.exit(0),
    (e) => {
        console.error(e);
        process.exit(1);
    },
);
