/**
 * EZPlayer viewer-control sync worker for the `'ezplayer'` backend
 * (`ViewerControlState.type === 'ezplayer'`).
 *
 * The cloud owns the mode/policy, so the worker is thin: it pushes state and
 * polls `GET /api/player/vc/next/:player_token`, and the cloud returns the
 * pick for whatever mode it's running. Auth is the player's own cloud
 * identity (player_token in the path + cloudUrl), the same identity the cloud
 * bridge/checkin uses — no user-supplied token.
 *
 * Endpoints:
 *   POST /api/player/vc/playlists/:player_token  { songs }
 *   POST /api/player/vc/playing/:player_token    VcPlayingUpdate
 *   POST /api/player/vc/enabled/:player_token    { enabled }
 *   POST /api/player/vc/schedule/:player_token   { schedule }
 *   GET  /api/player/vc/next/:player_token        -> { mode, songId }
 */

import { parentPort } from 'worker_threads';
import type { VcPlayingUpdate, VcScheduleEntry, VcSong } from '@ezplayer/ezplayer-core';
import { trustSystemCAs } from '../trustSystemCAs.js';
import { errorDetail } from '../errorDetail.js';

// Trust the OS cert store before any cloud fetch in this worker.
trustSystemCAs();

export interface EzvcConfig {
    /** The player's cloud base URL (same one the checkin/bridge uses). */
    cloudUrl?: string;
    /** The player's registration token (cloud `:player_token`). */
    playerToken?: string;
    /** IANA timezone the player is operating in (e.g. `'America/New_York'`).
     *  Sent piggybacked on `/api/player/vc/enabled` so viewer pages can format
     *  show-local times for off-zone viewers. Static for a given player. */
    tz?: string;
    defaultTimeoutMs?: number;
}

/** What the cloud returns from `/next`. `songId` is a sequence id the player
 *  can hand straight to `processCommand('playsong')` — no index lookup.
 *  `centralEpoch` is generated at central startup; when it flips, the player
 *  knows central lost its in-RAM state and re-pushes catalog/playlists/schedule. */
export interface EzvcNextToPlay {
    mode: 'off' | 'request' | 'vote';
    songId: string | null;
    centralEpoch?: string;
}

/** The viewer page's own repeat rule, as the cloud engine runs it. */
export interface EzvcCloudRules {
    mode: 'off' | 'request' | 'vote';
    minBetweenSameSong: number;
    repeatMatch: 'exact' | 'title-artist' | 'title';
}

/** What `/settings` answers; only the rule fields the player compares are read. */
interface EzvcSettingsResponse {
    mode?: string;
    settings?: { minBetweenSameSong?: unknown; repeatMatch?: unknown };
}

/** How long the cloud's rules are trusted before they are read again. */
const RULES_REFRESH_MS = 5 * 60_000;

// Parent -> Worker
export type EzvcWorkerInMessage =
    | { type: 'setConfig'; config: EzvcConfig }
    | { type: 'updatePlayback'; update: VcPlayingUpdate }
    | { type: 'setControlEnabled'; enabled: boolean }
    | { type: 'syncPlaylists'; songs: VcSong[] }
    | { type: 'syncSchedule'; schedule: VcScheduleEntry[]; requestWindows: VcScheduleEntry[] }
    | { type: 'syncCatalog'; catalog: VcSong[] }
    | { type: 'requestNextSuggestion' };

// Worker -> Parent
export type EzvcWorkerOutMessage =
    | { type: 'log'; level: 'info' | 'warn' | 'error'; msg: string }
    | { type: 'configStatus'; ok: true }
    | { type: 'configStatus'; ok: false; error: string }
    | { type: 'playbackUpdated'; nowPlaying?: string; nextScheduled?: string }
    | { type: 'controlUpdated'; enabled: boolean }
    | { type: 'playlistsSynced'; count: number }
    | { type: 'scheduleSynced'; scheduleCount: number; requestWindowCount: number }
    | { type: 'catalogSynced'; count: number }
    | { type: 'nextSuggestion'; suggestion: EzvcNextToPlay | null }
    | { type: 'cloudRules'; rules: EzvcCloudRules }
    /** Central's epoch changed (restarted) — main thread should re-push
     *  every state it owns (catalog, playlists, schedule, enabled). */
    | { type: 'resyncRequired' };

export class EzvcApiClient {
    private readonly baseUrl: string;
    private readonly playerToken: string;
    private readonly tz?: string;
    private readonly defaultTimeoutMs: number;

    constructor(config: EzvcConfig) {
        this.playerToken = config.playerToken ?? '';
        this.baseUrl = (config.cloudUrl ?? '').replace(/\/+$/, '');
        this.tz = config.tz;
        this.defaultTimeoutMs = config.defaultTimeoutMs ?? 10_000;

        if (!this.baseUrl) throw new Error('cloudUrl must be provided');
        if (!this.playerToken || this.playerToken.length <= 1) {
            throw new Error('playerToken must be provided');
        }
    }

    private path(segment: string): string {
        return `${this.baseUrl}/api/player/vc/${segment}/${encodeURIComponent(this.playerToken)}`;
    }

    private async request<T = unknown>(
        method: 'GET' | 'POST',
        url: string,
        body?: unknown,
        timeoutMs?: number,
    ): Promise<T | undefined> {
        const controller = new AbortController();
        const to = setTimeout(() => controller.abort(), timeoutMs ?? this.defaultTimeoutMs);
        try {
            const res = await fetch(url, {
                method,
                headers: {
                    Accept: 'application/json',
                    ...(method === 'POST' ? { 'Content-Type': 'application/json; charset=UTF-8' } : {}),
                },
                ...(body !== undefined && method === 'POST' ? { body: JSON.stringify(body) } : {}),
                signal: controller.signal,
            });
            if (!res.ok) {
                const text = await res.text().catch(() => '');
                throw new Error(`${method} ${url} failed: ${res.status} ${res.statusText}${text ? ` – ${text}` : ''}`);
            }
            const ct = res.headers.get('content-type') || '';
            if (ct.includes('application/json')) return (await res.json()) as T;
            return (await res.text()) as unknown as T;
        } catch (err) {
            if (err instanceof Error && err.name === 'AbortError') {
                throw new Error(`${method} ${url} timed out after ${timeoutMs ?? this.defaultTimeoutMs} ms`, {
                    cause: err,
                });
            }
            throw err;
        } finally {
            clearTimeout(to);
        }
    }

    syncPlaylists(songs: VcSong[]): Promise<unknown> {
        return this.request('POST', this.path('playlists'), { songs });
    }

    /** Cloud maps the postApi param by name, so the VcPlayingUpdate must be
     *  wrapped under `update` (same convention as `{ show: … }` elsewhere) —
     *  a bare body would arrive as an empty object on the cloud side. */
    updatePlaying(update: VcPlayingUpdate): Promise<unknown> {
        return this.request('POST', this.path('playing'), { update });
    }

    setEnabled(enabled: boolean): Promise<unknown> {
        return this.request('POST', this.path('enabled'), { enabled, tz: this.tz });
    }

    syncSchedule(schedule: VcScheduleEntry[], requestWindows: VcScheduleEntry[]): Promise<unknown> {
        return this.request('POST', this.path('schedule'), { schedule, requestWindows });
    }

    syncCatalog(catalog: VcSong[]): Promise<unknown> {
        return this.request('POST', this.path('catalog'), { catalog });
    }

    getNext(timeoutMs?: number): Promise<EzvcNextToPlay | undefined> {
        return this.request<EzvcNextToPlay>('GET', this.path('next'), undefined, timeoutMs);
    }

    /** The page's rules, or undefined from a cloud that does not serve them yet. */
    async getRules(): Promise<EzvcCloudRules | undefined> {
        let res: EzvcSettingsResponse | undefined;
        try {
            res = await this.request<EzvcSettingsResponse>('GET', this.path('settings'));
        } catch (e) {
            if (e instanceof Error && / 404 /.test(e.message)) return undefined;
            throw e;
        }
        if (!res || typeof res !== 'object') return undefined;
        const mode = res.mode === 'request' || res.mode === 'vote' ? res.mode : 'off';
        const n = res.settings?.minBetweenSameSong;
        const m = res.settings?.repeatMatch;
        return {
            mode,
            minBetweenSameSong: typeof n === 'number' && n >= 0 ? n : 0,
            repeatMatch: m === 'exact' || m === 'title' ? m : 'title-artist',
        };
    }
}

if (!parentPort) {
    throw new Error('ezvcsync must be run as a worker thread');
}

let client: EzvcApiClient | null = null;
let config: EzvcConfig | null = null;

// Last state we believe the cloud has, to suppress redundant calls.
let lastEnabled: boolean | null = null;
let lastPlaylistHash: string | null = null;
let lastScheduleHash: string | null = null;
let lastCatalogHash: string | null = null;
let lastPlayingHash: string | null = null;

// An unchanged feed is sent again once it is this old (the cloud holds show state in memory only).
/** Now-playing doubles as the player's heartbeat to the box. */
const PLAYING_RESEND_MS = 15_000;
/** Enabled / playlists / schedule / catalog. */
const FEED_RESEND_MS = 4 * 60_000;
const lastSentAt: Record<string, number> = Object.create(null);

/** True when `key` was sent with this same content recently enough to skip. */
function sentRecently(key: string, unchanged: boolean, resendMs: number): boolean {
    return unchanged && Date.now() - (lastSentAt[key] ?? 0) < resendMs;
}
/** Last `centralEpoch` we observed in a vc/next response. Central regenerates
 *  it on every process start; when it flips here, central lost its in-RAM
 *  viewer-control state and we need to re-push our hash-suppressed sync calls. */
let lastCentralEpoch: string | null = null;

function checkCentralEpoch(observed: string | undefined): void {
    if (!observed) return;
    if (lastCentralEpoch === null) {
        lastCentralEpoch = observed;
        return;
    }
    if (lastCentralEpoch !== observed) {
        lastCentralEpoch = observed;
        lastEnabled = null;
        lastPlaylistHash = null;
        lastScheduleHash = null;
        lastCatalogHash = null;
        lastPlayingHash = null;
        send({ type: 'log', level: 'info', msg: 'central epoch changed; clearing hashes and requesting resync' });
        send({ type: 'resyncRequired' });
    }
}

const inFlight: Record<string, boolean> = Object.create(null);

function send(msg: EzvcWorkerOutMessage) {
    parentPort!.postMessage(msg);
}

function ensureClient(): EzvcApiClient {
    if (!config) throw new Error('ezplayer viewer-control configuration not set');
    if (!client) client = new EzvcApiClient(config);
    return client;
}

async function runGuarded(key: string, fn: () => Promise<void>) {
    if (inFlight[key]) return;
    inFlight[key] = true;
    try {
        await fn();
    } catch (e) {
        send({ type: 'log', level: 'error', msg: errorDetail(e) });
    } finally {
        inFlight[key] = false;
    }
}

let lastRulesAt = 0;

/** Read the page's rules when they may have changed since the last look. */
async function handleSyncRules(force = false) {
    if (!force && Date.now() - lastRulesAt < RULES_REFRESH_MS) return;
    // Marked before the read, so a failing cloud is asked again only after the refresh gap.
    lastRulesAt = Date.now();
    await runGuarded('rules', async () => {
        const rules = await ensureClient().getRules();
        if (rules) send({ type: 'cloudRules', rules });
    });
}

function handleSetConfig(newConfig: EzvcConfig) {
    config = newConfig;
    client = null; // force recreation
    lastRulesAt = 0;
    lastEnabled = null;
    lastPlaylistHash = null;
    lastScheduleHash = null;
    lastCatalogHash = null;
    lastPlayingHash = null;
    for (const k of Object.keys(lastSentAt)) delete lastSentAt[k];
    try {
        ensureClient(); // validate eagerly so bad config surfaces now
        send({ type: 'configStatus', ok: true });
        void handleSyncRules(true);
    } catch (e) {
        send({ type: 'configStatus', ok: false, error: errorDetail(e) });
    }
}

async function handleUpdatePlayback(update: VcPlayingUpdate) {
    const c = ensureClient();
    await runGuarded('updatePlayback', async () => {
        const hash = JSON.stringify(update);
        if (sentRecently('playing', hash === lastPlayingHash, PLAYING_RESEND_MS)) return;
        await c.updatePlaying(update);
        lastPlayingHash = hash;
        lastSentAt['playing'] = Date.now();
        send({ type: 'playbackUpdated', nowPlaying: update.nowPlaying, nextScheduled: update.nextScheduled });
    });
}

async function handleSetControlEnabled(enabled: boolean) {
    const c = ensureClient();
    await runGuarded('setControlEnabled', async () => {
        if (sentRecently('enabled', lastEnabled === enabled, FEED_RESEND_MS)) return;
        await c.setEnabled(enabled);
        lastEnabled = enabled;
        lastSentAt['enabled'] = Date.now();
        send({ type: 'controlUpdated', enabled });
    });
}

async function handleSyncPlaylists(songs: VcSong[]) {
    const c = ensureClient();
    await runGuarded('syncPlaylists', async () => {
        const hash = JSON.stringify(songs);
        if (sentRecently('playlists', hash === lastPlaylistHash, FEED_RESEND_MS)) return;
        await c.syncPlaylists(songs);
        lastPlaylistHash = hash;
        lastSentAt['playlists'] = Date.now();
        send({ type: 'playlistsSynced', count: songs.length });
    });
}

async function handleSyncSchedule(schedule: VcScheduleEntry[], requestWindows: VcScheduleEntry[]) {
    const c = ensureClient();
    await runGuarded('syncSchedule', async () => {
        const hash = JSON.stringify([schedule, requestWindows]);
        if (sentRecently('schedule', hash === lastScheduleHash, FEED_RESEND_MS)) return;
        await c.syncSchedule(schedule, requestWindows);
        lastScheduleHash = hash;
        lastSentAt['schedule'] = Date.now();
        send({
            type: 'scheduleSynced',
            scheduleCount: schedule.length,
            requestWindowCount: requestWindows.length,
        });
    });
}

async function handleSyncCatalog(catalog: VcSong[]) {
    const c = ensureClient();
    await runGuarded('syncCatalog', async () => {
        const hash = JSON.stringify(catalog);
        if (sentRecently('catalog', hash === lastCatalogHash, FEED_RESEND_MS)) return;
        await c.syncCatalog(catalog);
        lastCatalogHash = hash;
        lastSentAt['catalog'] = Date.now();
        send({ type: 'catalogSynced', count: catalog.length });
    });
}

async function handleRequestNextSuggestion() {
    void handleSyncRules();
    await runGuarded('nextSuggestion', async () => {
        const c = ensureClient();
        const res = await c.getNext();
        if (!res) return;
        checkCentralEpoch(res.centralEpoch);
        send({ type: 'nextSuggestion', suggestion: { mode: res.mode, songId: res.songId } });
    });
}

parentPort.on('message', async (msg: EzvcWorkerInMessage) => {
    try {
        switch (msg.type) {
            case 'setConfig':
                handleSetConfig(msg.config);
                break;
            case 'updatePlayback':
                await handleUpdatePlayback(msg.update);
                break;
            case 'setControlEnabled':
                await handleSetControlEnabled(msg.enabled);
                break;
            case 'syncPlaylists':
                await handleSyncPlaylists(msg.songs);
                break;
            case 'syncSchedule':
                await handleSyncSchedule(msg.schedule, msg.requestWindows);
                break;
            case 'syncCatalog':
                await handleSyncCatalog(msg.catalog);
                break;
            case 'requestNextSuggestion':
                await handleRequestNextSuggestion();
                break;
            default:
                send({
                    type: 'log',
                    level: 'warn',
                    msg: `Unknown message type: ${(msg as { type: string }).type}`,
                });
        }
    } catch (e) {
        const err = e as Error;
        send({
            type: 'log',
            level: 'error',
            msg: `Error handling message ${msg.type}: ${err?.stack || err?.message || String(err)}`,
        });
    }
});
