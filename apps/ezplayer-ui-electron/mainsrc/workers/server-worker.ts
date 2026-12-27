import { FramePool, type LayoutManifest } from '@ezplayer/epp';
import { MATRIX_PAGE_HTML } from './matrixpage.js';
import { MatrixReaders } from './matrix-readers.js';
import type { OverlayCommand } from './overlaytypes.js';
import type { TestTweakCommand } from './testtweak.js';
import type { AudioCommand } from './audiotypes.js';
import type { AudioLeaseRequest } from './audiobus.js';
import type { OverlayLeaseRequest } from '@ezplayer/epp';
/**
 * Server worker - runs Koa server in a worker thread
 */

import { parentPort } from 'worker_threads';
import Koa from 'koa';
import getRawBody from 'raw-body';
import WebSocket, { WebSocketServer } from 'ws';
import { createServer } from 'http';
import httpMod from 'http';
import httpsMod from 'https';
import * as path from 'path';
import * as fs from 'fs';
import fsp from 'fs/promises';
import Router from '@koa/router';
import { send } from '@koa/send';
import serve from 'koa-static';
import { fileURLToPath } from 'url';
import type {
    ControllerOpsState,
    EZPlayerCommand,
    FullPlayerState,
    PlaybackSettings,
    PlaybackStatistics,
    PlayerPStatusContent,
    PlaylistRecord,
    ScheduledPlaylist,
    SequenceRecord,
} from '@ezplayer/ezplayer-core';
import { LatestFrameRingBuffer, AudioChunkRingBuffer, isSupportBundleLevel } from '@ezplayer/ezplayer-core';
import {
    AUDIO_BUS_MAIN,
    AudioWireCodec,
    MAX_AUDIO_BUSES,
    addAudioListener,
    audioBusesFull,
    audioListenerNames,
    buildAudioWireFrame,
    cleanAudioBus,
    isAudioName,
    removeAudioBus,
    removeAudioListener,
    resolveAudioBuses,
    upsertAudioBus,
} from '@ezplayer/ezplayer-core';
import type { AudioBusConfig, AudioChunk } from '@ezplayer/ezplayer-core';
import type { AudioBridgeControlMessage, CloudAudioMode, VirtualMatrixStatus } from '@ezplayer/ezplayer-core';
import * as os from 'os';
import {
    activeWindowDescriptions,
    describeVolume,
    headlineDefaultVolume,
    replaceVolumeSchedule,
    setDefaultVolume,
} from './volume-settings.js';
import {
    describeBrightness,
    describeWindow as describeBrightnessWindow,
    replaceBrightnessSchedule,
    setDefaultBrightness,
} from './brightness-settings.js';
import { AudioStreamEncoder } from './audio-stream-encoder.js';
import { AudioAnalyzer, type AnalysisFrame } from './audio-analysis.js';
import { BufferPool } from '@ezplayer/epp';
import { ZstdCodec, ZstdSimple } from 'zstd-codec';
import type {
    ServerWorkerData,
    ServerWorkerToMainMessage,
    MainToServerWorkerMessage,
    ServerWorkerRPCAPI,
} from './serverworkertypes.js';
import { WebSocketBroadcaster } from '../websocket-broadcaster.js';
import { closeActiveTerminal, createTerminalWss, dispatchShellEvent, terminalEndpointEnabled } from './terminal-ws.js';
import { closeFileManagerSessions, createFileManagerWss, fileManagerEndpointEnabled } from './filemanager-ws.js';
import {
    createFileApiRouter,
    registerSequenceApiRoutes,
    listFileNamesCore,
    chunkUploadCore,
    putSequencesCore,
    autodetectSequenceCore,
    audioMetadataCore,
    checkSongFilesCore,
    batchImportSequencesCore,
    type FileApiDeps,
} from './file-api.js';
import { setSongCheckLayoutChannels } from '../data/song-checks.js';
import { registerFppCompatRoutes } from './fppcompat/fpp-api.js';
import {
    createProxyMiddleware,
    createProxyRefererRescue,
    attachWebSocketProxy,
    parseTargetUrl,
    isLanProxyTarget,
} from './proxy-middleware.js';
import { http09Request, isHeaderlessResponse } from './http09-fallback.js';
import { registerScanApiRoutes } from './scan-api.js';
import { registerControllersApiRoutes } from './controllers-api.js';
import { SceneObjectRegistry } from './scene-objects.js';
import { dispatchSceneRead, registerSceneReadRoutes, registerSceneWriteRoutes } from './scene-objects-api.js';
import {
    AppsRuntime,
    appsPagesMiddleware,
    attachAppsLiveUpgrade,
    registerAppsRoutes,
    type AppsApiDeps,
} from './apps-api.js';
import { ViewObject, LayoutSettings, type MhFixtureInfo } from './playbacktypes.js';
import { trustSystemCAs } from '../trustSystemCAs.js';
import { throwLater } from '../faultinject.js';

// Trust the OS cert store before this worker's TLS (cloud WS bridge).
trustSystemCAs();

if (!parentPort) throw new Error('No parentPort in worker');

// `@koa/bodyparser` used to populate this; we now do it ourselves (see `jsonBody`).
declare module 'koa' {
    interface Request {
        body?: unknown;
    }
}

// Minimal JSON body parser, replacing `@koa/bodyparser`. That package pulled in
// `co-body`, which depends on `type-is@1`, while koa itself uses `type-is@2` — the
// two-version split broke electron-builder's asar dependency collection (the v2 copy
// was dropped, so the packaged app crashed with ERR_MODULE_NOT_FOUND 'type-is'). We
// only ever receive JSON on POST routes, so this covers it: `ctx.is('json')` uses
// koa's own type-is, and `raw-body` reads/limits the stream. Non-JSON or proxied
// requests stream through untouched (this stays after the proxy middleware).
const jsonBody = () => async (ctx: Koa.Context, next: Koa.Next) => {
    if (ctx.method !== 'GET' && ctx.method !== 'HEAD' && ctx.is('json')) {
        const raw = await getRawBody(ctx.req, { encoding: 'utf8', limit: '10mb' });
        try {
            ctx.request.body = raw ? JSON.parse(raw) : {};
        } catch {
            ctx.throw(400, 'Invalid JSON body');
        }
    }
    await next();
};

const ASSET_MIME_TYPES: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.bmp': 'image/bmp',
    '.obj': 'text/plain',
    '.mtl': 'text/plain',
};

function inferMimeType(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    return ASSET_MIME_TYPES[ext] ?? 'application/octet-stream';
}

async function exists(path: string): Promise<boolean> {
    try {
        await fsp.access(path, fs.constants.F_OK);
        return true;
    } catch {
        return false;
    }
}

/** Resolve thumbnail path from cached sequences (replicates ipcezplayer logic locally) */
function getSequenceThumbnailLocal(sequenceId: string): string | undefined {
    const sequences = wsBroadcaster.get('sequences') as SequenceRecord[] | undefined;
    const seq = sequences?.find((s) => s.id === sequenceId);
    if (seq?.files?.thumb) {
        if (path.isAbsolute(seq.files.thumb)) {
            return seq.files.thumb;
        }
        const sf = wsBroadcaster.get('showFolder');
        if (sf) {
            return path.join(sf, seq.files.thumb);
        }
        return seq.files.thumb;
    }
    return undefined;
}

// RPC client for calling main thread functions
class MainThreadRPC {
    private pendingRequests = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

    // Most RPCs are quick (30s). A network scan runs the discovery engine to its
    // own cap (~120s), so it gets a longer leash.
    private static readonly TIMEOUT_MS: Partial<Record<keyof ServerWorkerRPCAPI, number>> = {
        controllerCommand: 900_000,
        buildSupportBundle: 120_000,
    };

    call<K extends keyof ServerWorkerRPCAPI>(
        method: K,
        ...args: Parameters<ServerWorkerRPCAPI[K]>
    ): Promise<Awaited<ReturnType<ServerWorkerRPCAPI[K]>>> {
        return new Promise((resolve, reject) => {
            const id = `${Date.now()}-${Math.random()}`;
            // Store resolve with proper type casting
            this.pendingRequests.set(id, {
                resolve: resolve as (value: unknown) => void,
                reject,
            });

            const message: ServerWorkerToMainMessage = {
                type: 'request',
                id,
                method: method as string,
                args: args as unknown[],
            };

            parentPort!.postMessage(message);

            const timeoutMs = MainThreadRPC.TIMEOUT_MS[method] ?? 30000;
            setTimeout(() => {
                if (this.pendingRequests.has(id)) {
                    this.pendingRequests.delete(id);
                    reject(new Error(`RPC timeout for ${method}`));
                }
            }, timeoutMs);
        });
    }

    handleResponse(id: string, result?: unknown, error?: string) {
        const pending = this.pendingRequests.get(id);
        if (!pending) {
            console.warn(`[server-worker] No pending request for id: ${id}`);
            return;
        }
        this.pendingRequests.delete(id);
        if (error) {
            pending.reject(new Error(error));
        } else {
            pending.resolve(result);
        }
    }
}

const rpc = new MainThreadRPC();
throwLater('server-worker-throw', 3000);

const wsBroadcaster = new WebSocketBroadcaster();

// Display-only objects injected into the live preview (see scene-objects.ts).
const sceneObjects = new SceneObjectRegistry();
// Frees expired leases even when no viewer is polling.
setInterval(() => sceneObjects.sweep(), 5_000).unref();

// Player apps: events, status, documents and pages (see apps-api.ts). Main tells us
// which instances exist through `appsAuth` messages.
const appsDeps: AppsApiDeps = {
    appsCommand: (cmd) => rpc.call('appsCommand', cmd),
    sawStatus: (name) => {
        void rpc.call('appsSawStatus', name).catch(() => {});
    },
    getState: (key) => wsBroadcaster.get(key) as FullPlayerState[typeof key] | undefined,
    setState: (key, value) => wsBroadcaster.set(key, value),
};
const appsRuntime = new AppsRuntime(appsDeps);
// Visitor requests per instance reach the usage ledger in main every few seconds.
setInterval(() => {
    const traffic = appsRuntime.takeTraffic();
    if (traffic) void rpc.call('appsTraffic', traffic).catch(() => {});
}, 10_000).unref();

/** The port the web server actually bound (after any EADDRINUSE walk-up). Set
 *  once the listener is up; used to dial our own remote-access sockets from the
 *  cloud bridge. */
let boundWebPort: number | undefined;

/** Loopback WebSocket paths the cloud bridge may reach. Each is password-gated
 *  behind its own endpoint; this set only says "this is one of ours, not a LAN
 *  device address". */
const REMOTE_ACCESS_WS_PATHS = new Set(['/terminal', '/filemanager']);

// -- remote shell -------------------------------------------------------------
// The pty itself lives in main (native addon, privileged operation); this
// worker owns the socket and relays bytes; the password gate lives with the
/** The show folder the player currently has open — where the shell password
 *  lives. Read through the broadcaster so it always reflects the live value. */
const currentShowFolder = (): string | undefined => wsBroadcaster.get('showFolder') as string | undefined;

const terminalWss = createTerminalWss({
    getShowFolder: currentShowFolder,
    shellStart: (sessionId, cols, rows, showFolder) => rpc.call('shellStart', sessionId, cols, rows, showFolder),
    shellInput: (sessionId, data) => {
        void rpc.call('shellInput', sessionId, data).catch((err) => {
            console.error('[terminal] shellInput failed:', err);
        });
    },
    shellResize: (sessionId, cols, rows) => {
        void rpc.call('shellResize', sessionId, cols, rows).catch((err) => {
            console.error('[terminal] shellResize failed:', err);
        });
    },
    shellKill: (sessionId) => {
        void rpc.call('shellKill', sessionId).catch((err) => {
            console.error('[terminal] shellKill failed:', err);
        });
    },
});

/** True only for the actual peer address of a loopback connection. Deliberately
 *  ignores `X-Forwarded-For` and friends — a header a remote caller controls is
 *  no basis for a "local only" decision. */
function isLoopbackAddress(remote: string): boolean {
    const addr = remote.startsWith('::ffff:') ? remote.slice(7) : remote;
    return addr === '127.0.0.1' || addr === '::1' || addr.startsWith('127.');
}

const fileManagerWss = createFileManagerWss({ getShowFolder: currentShowFolder });

/** Route a remote-access upgrade, refusing it unless that feature has a
 *  password configured. Checked per-upgrade (not cached) so `--clear` shuts the
 *  door immediately, whether or not the CLI managed to nudge us. */
function attachRemoteAccessUpgrade(
    server: ReturnType<typeof createServer>,
    pathToMatch: string,
    wss: WebSocketServer,
    isEnabled: (showFolder: string | undefined) => Promise<boolean>,
): void {
    server.on('upgrade', (req, socket, head) => {
        const pathname = (req.url ?? '').split('?')[0];
        if (pathname !== pathToMatch) return; // leave for the other upgrade handlers
        void isEnabled(currentShowFolder()).then((enabled) => {
            if (!enabled) {
                socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
                socket.destroy();
                return;
            }
            wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
        });
    });
}

const currentPlaybackSettings = () => wsBroadcaster.get('playbackSettings') as PlaybackSettings | undefined;
const currentPStatus = () => wsBroadcaster.get('pStatus') as PlayerPStatusContent | undefined;

/** Persist, push to the live player and re-broadcast — the one path every
 *  settings write takes, so the UI, the disk and the player agree. */
async function applyPlaybackSettings(settings: PlaybackSettings): Promise<void> {
    const showFolder = currentShowFolder();
    if (showFolder) {
        const settingsPath = path.join(showFolder, '.ezplayer', 'playbackSettings.json');
        await rpc.call('applySettingsFromRenderer', settingsPath, settings);
    }
    await rpc.call('sendPlaybackSettings', settings);
    wsBroadcaster.set('playbackSettings', settings);
    reportBusAudioWanted();
}

/** Reply body for a volume write: the state after it, and whether the default
 *  is what the listener hears right now or a schedule window is in effect. */
function volumeReply(settings: PlaybackSettings): Record<string, unknown> {
    const volume = describeVolume(settings, currentPStatus());
    const active = activeWindowDescriptions(volume);
    return {
        success: true,
        defaultInEffect: active.length === 0,
        ...(active.length > 0
            ? {
                  warning: `A scheduled volume window is in effect (${active.join('; ')}); the default applies when it ends`,
              }
            : {}),
        volume,
    };
}

/** `setvolume`: a level writes the default volume (the player's slew then ramps
 *  the live level to it); only `mute` goes to the player as a live change. */
async function handleSetVolume(cmd: {
    volume?: unknown;
    mute?: boolean;
}): Promise<{ status: number; body: Record<string, unknown> }> {
    let reply: Record<string, unknown> = { success: true };
    if (cmd.volume !== undefined) {
        const settings = currentPlaybackSettings();
        if (!settings) return { status: 503, body: { error: 'Playback settings not loaded yet' } };
        const r = setDefaultVolume(settings, cmd.volume);
        if (!r.ok) return { status: r.status, body: { error: r.error } };
        await applyPlaybackSettings(r.settings);
        reply = volumeReply(r.settings);
    }
    if (cmd.mute !== undefined) await rpc.call('sendPlayerCommand', { command: 'setvolume', mute: cmd.mute });
    return { status: 200, body: { ...reply, message: 'Command sent' } };
}

/** Reply body for a brightness write: the state after it, and whether the
 *  defaults are what the lights show right now or a schedule window is in effect. */
function brightnessReply(settings: PlaybackSettings): Record<string, unknown> {
    const brightness = describeBrightness(settings, currentPStatus());
    const w = brightness.activeWindow;
    return {
        success: true,
        defaultInEffect: !w,
        ...(w
            ? {
                  warning: `A scheduled brightness window is in effect (${describeBrightnessWindow(w)}); the default applies when it ends`,
              }
            : {}),
        brightness,
    };
}

/** `setbrightness`: writes the default brightness and/or color temperature; the
 *  player's slew then ramps the live values to them. */
async function handleSetBrightness(cmd: {
    brightness?: unknown;
    colorTemperature?: unknown;
}): Promise<{ status: number; body: Record<string, unknown> }> {
    const settings = currentPlaybackSettings();
    if (!settings) return { status: 503, body: { error: 'Playback settings not loaded yet' } };
    const r = setDefaultBrightness(settings, cmd.brightness, cmd.colorTemperature);
    if (!r.ok) return { status: r.status, body: { error: r.error } };
    await applyPlaybackSettings(r.settings);
    return { status: 200, body: { ...brightnessReply(r.settings), message: 'Command sent' } };
}

// Forward client → server WebSocket commands to main via RPC. Main pushes
// resulting state back to all clients via the broadcast channel. These three
// branches let the cloud bridge drive everything the LAN HTTP endpoints can
// (cloud config, player commands, playback settings) without round-tripping
// through HTTP — important since cloud viewers only have the WS path.
wsBroadcaster.setClientMessageHandler((msg) => {
    if (msg.type === 'cloudCommand') {
        void rpc.call('cloudCommand', msg.cmd).catch((err) => {
            console.error('[server-worker] cloudCommand failed:', err);
        });
    } else if (msg.type === 'playerCommand') {
        const cmd = msg.cmd as EZPlayerCommand | undefined;
        const run = cmd?.command === 'setvolume' ? handleSetVolume(cmd) : rpc.call('sendPlayerCommand', msg.cmd);
        void run.catch((err) => {
            console.error('[server-worker] playerCommand failed:', err);
        });
    } else if (msg.type === 'settings') {
        void applyPlaybackSettings(msg.settings as PlaybackSettings).catch((err) => {
            console.error('[server-worker] settings failed:', err);
        });
    } else if (msg.type === 'updatePlaylists') {
        void rpc.call('updatePlaylistsHandler', msg.data).catch((err) => {
            console.error('[server-worker] updatePlaylists failed:', err);
        });
    } else if (msg.type === 'updateSchedule') {
        void rpc.call('updateScheduleHandler', msg.data).catch((err) => {
            console.error('[server-worker] updateSchedule failed:', err);
        });
    } else if (msg.type === 'controllerCommand') {
        // LAN WS trigger for a controller op. Results flow
        // back via the broadcast `controllerops` state.
        void rpc.call('controllerCommand', msg.command, 'lan').catch((err) => {
            console.error('[server-worker] controllerCommand failed:', err);
        });
    } else if (msg.type === 'updateCommand') {
        // Software-update verb. Results flow back via the
        // broadcast `autoUpdateOps` state.
        void rpc.call('updateCommand', msg.cmd).catch((err) => {
            console.error('[server-worker] updateCommand failed:', err);
        });
    } else if (msg.type === 'appSettingsCommand') {
        // App-global settings verb. Results flow back via the
        // broadcast `appSettings` state.
        void rpc.call('appSettingsCommand', msg.cmd).catch((err) => {
            console.error('[server-worker] appSettingsCommand failed:', err);
        });
    }
});

// Side cache for model coordinates (pushed from main thread on show folder load)
let cachedModelCoordinates3D: unknown = {};
let cachedModelCoordinates2D: unknown = {};
let cachedViewObjects: Array<ViewObject> = [];
let cachedLayoutSettings: LayoutSettings = {};
let cachedMovingHeads: Array<MhFixtureInfo> = [];

let curFrameBuffer: SharedArrayBuffer | undefined = undefined;
// Canonical frame pool from the playback worker, read by the /api/ezp/pool endpoints.
let curPixelPool: FramePool | undefined = undefined;
let curPoolManifest: LayoutManifest | undefined = undefined;
const matrixReaders = new MatrixReaders();
/** Longest a frame request may wait for the next frame. */
const MATRIX_MAX_WAIT_MS = 2000;
const VIRTUAL_ADAPTER = /vethernet|vmware|virtualbox|hyper-v|wsl|docker|^br-|^veth|tailscale|zerotier|loopback/i;

/** What the Virtual Matrix settings show: open readers, and this computer's LAN addresses. */
function virtualMatrixStatus(port: number | string | undefined): VirtualMatrixStatus {
    const suffix = port ? `:${port}` : '';
    const real: string[] = [];
    const virtual: string[] = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
        for (const a of list ?? []) {
            if (a.family !== 'IPv4' || a.internal) continue;
            (VIRTUAL_ADAPTER.test(name) ? virtual : real).push(`http://${a.address}${suffix}`);
        }
    }
    // Adapters of virtual machines and tunnels last: other computers rarely reach those.
    return { readers: matrixReaders.list(), lanUrls: [...real, ...virtual] };
}
let curAudioRing: AudioChunkRingBuffer | undefined = undefined;
let serverStarted = false;

// ZSTD codec handle for frame compression (initialized in startServer)
let zstdSimple: ZstdSimple | undefined = undefined;

// Handle messages from main thread
parentPort.on('message', async (msg: MainToServerWorkerMessage) => {
    if (msg.type === 'init') {
        if (!serverStarted) {
            serverStarted = true;
            await startServer(msg.data);
        }
    } else if (msg.type === 'response') {
        rpc.handleResponse(msg.id, msg.result, msg.error);
    } else if (msg.type === 'updatePixelPool') {
        try {
            curPixelPool = msg.buffer ? new FramePool(msg.buffer) : undefined;
        } catch (e) {
            console.error('[server-worker] bad pixel pool:', e);
            curPixelPool = undefined;
        }
        curPoolManifest = msg.manifest;
        setSongCheckLayoutChannels(msg.manifest?.totalChannels);
    } else if (msg.type === 'updateFrameBuffer') {
        curFrameBuffer = msg.buffer;
    } else if (msg.type === 'updateAudioBuffer') {
        curAudioRing = new AudioChunkRingBuffer(msg.buffer, false);
        audioPumpAfterSeq = curAudioRing.latestSeq;
        // A new ring (playback restarted) counts from 0 again: the analysis must not wait for the old ring's count.
        analysisAfterSeq = curAudioRing.latestSeq;
        if (analyzer) analyzer = new AudioAnalyzer();
    } else if (msg.type === 'busAudio') {
        sendBusAudio(msg.chunk);
    } else if (msg.type === 'cloudAudioMode') {
        setCloudAudioMode(msg.mode);
    } else if (msg.type === 'rtcOffset') {
        rtcOffsetMs = msg.offsetMs;
    } else if (msg.type === 'broadcast') {
        // A remote-access session belongs to the show it was opened against —
        // its password lives in that show's folder. Switching shows revokes it
        // rather than carrying it into a show that may not permit it at all.
        if (msg.key === 'showFolder' && msg.value !== wsBroadcaster.get('showFolder')) {
            closeActiveTerminal('the player switched to a different show folder');
            closeFileManagerSessions('the player switched to a different show folder');
        }
        // Forward broadcast from main thread to WebSocket clients
        wsBroadcaster.set(msg.key as keyof FullPlayerState, msg.value as FullPlayerState[keyof FullPlayerState]);
        // The buses sent to listeners may have changed.
        if (msg.key === 'playbackSettings') reportBusAudioWanted();
    } else if (msg.type === 'clearShowData') {
        // Show folder changed — clear all cached data so stale data is never served
        cachedModelCoordinates3D = {};
        cachedModelCoordinates2D = {};
        cachedViewObjects = [];
        cachedLayoutSettings = {};
        cachedMovingHeads = [];
        curFrameBuffer = undefined;
        curPixelPool = undefined;
        curPoolManifest = undefined;
    } else if (msg.type === 'pushModelCoordinates') {
        cachedModelCoordinates3D = msg.coords3D;
        cachedModelCoordinates2D = msg.coords2D;
        if (msg.viewObjects) {
            cachedViewObjects = msg.viewObjects;
        }
        if (msg.layoutSettings) {
            cachedLayoutSettings = msg.layoutSettings;
        }
        if (msg.movingHeads) {
            cachedMovingHeads = msg.movingHeads;
        }
    } else if (msg.type === 'shellEvent') {
        dispatchShellEvent(msg.event);
    } else if (msg.type === 'appsAuth') {
        appsRuntime.setInstances(msg.instances);
    } else if (msg.type === 'cloudBridgeOpen') {
        openCloudBridge(msg.wsUrl, msg.proxyWsUrl, msg.audioWsUrl, msg.sessionId, msg.ttlSeconds);
    } else if (msg.type === 'cloudBridgeClose') {
        closeCloudBridge(msg.sessionId);
        closeCloudProxyBridge(msg.sessionId);
        closeCloudAudioBridge(msg.sessionId);
    } else if (msg.type === 'shutdown') {
        process.exit(0);
    }
});

// -- cloud bridge -------------------------------------------------------------
//
// The cloud emits `openCloudWS` in a checkin response when a remote viewer is
// attached on the cloud side. We dial that URL and hand the resulting socket
// to the broadcaster as if it were a freshly-connected LAN client. The
// existing per-key coalescing + backpressure + heartbeat machinery already
// handles WAN latency; nothing here needs to know it's "the cloud."
//
// Session lifecycle is owned here (not in cloudpollparent) so a transient WS
// drop can be self-healed: the cloud will keep re-emitting `openCloudWS` with
// the same sessionId on every checkin while a viewer is attached, and we use
// each one to (a) refresh TTL, (b) redial if our socket has died.

interface CloudBridge {
    sessionId: string;
    /** WS URL we dialed. Compared on re-entry so a routing change forces a
     *  redial even when sessionId is unchanged. */
    url: string;
    ws: WebSocket;
    /** Live = handshake completed; we don't redial during the dial itself. */
    open: boolean;
    ttlTimer: NodeJS.Timeout;
}
let cloudBridge: CloudBridge | undefined;

/** Bounds a dial; an unbounded CONNECTING socket counts as alive and blocks redial forever. */
const BRIDGE_HANDSHAKE_TIMEOUT_MS = 15_000;
const BRIDGE_PING_INTERVAL_MS = 30_000;

/** A link that dies silently leaves the socket OPEN forever, which also blocks redial;
 *  ping it and terminate (close → next checkin redials) when a full interval hears nothing. */
function watchBridgeLiveness(ws: WebSocket, label: string): void {
    let heard = true;
    const mark = () => {
        heard = true;
    };
    ws.on('pong', mark);
    ws.on('ping', mark);
    ws.on('message', mark);
    const timer = setInterval(() => {
        if (!heard) {
            console.warn(`[server-worker] ${label} silent for ${BRIDGE_PING_INTERVAL_MS / 1000}s; terminating`);
            ws.terminate();
            return;
        }
        heard = false;
        try {
            ws.ping();
        } catch {
            /* closing; close handler cleans up */
        }
    }, BRIDGE_PING_INTERVAL_MS);
    ws.once('close', () => clearInterval(timer));
}

/** Open, or still dialing (CONNECTING). Anything else is dead and gets redialed. */
function bridgeAlive(b: { ws: WebSocket; open: boolean }): boolean {
    return b.open || b.ws.readyState === WebSocket.CONNECTING;
}

function openCloudBridge(
    wsUrl: string,
    proxyWsUrl: string | undefined,
    audioWsUrl: string | undefined,
    sessionId: string,
    ttlSeconds: number,
) {
    if (proxyWsUrl) openCloudProxyBridge(proxyWsUrl, sessionId, ttlSeconds);
    if (audioWsUrl) openCloudAudioBridge(audioWsUrl, sessionId, ttlSeconds);

    // Same session + same URL + a socket that is open OR still dialing: keep it and
    // refresh the TTL. Redialing over a CONNECTING socket would tear down a dial
    // still completing a slow handshake, so the bridge would never come up.
    if (cloudBridge && cloudBridge.sessionId === sessionId && cloudBridge.url === wsUrl && bridgeAlive(cloudBridge)) {
        clearTimeout(cloudBridge.ttlTimer);
        cloudBridge.ttlTimer = setTimeout(() => closeCloudBridge(sessionId), ttlSeconds * 1000);
        return;
    }
    // Same session + dead socket (close fired but cloud still wants the bridge),
    // or different session: tear down any existing bridge and dial.
    if (cloudBridge) {
        clearTimeout(cloudBridge.ttlTimer);
        try {
            cloudBridge.ws.close();
        } catch {
            /* ignore */
        }
        cloudBridge = undefined;
    }
    let ws: WebSocket;
    try {
        ws = new WebSocket(wsUrl, { handshakeTimeout: BRIDGE_HANDSHAKE_TIMEOUT_MS });
    } catch (err) {
        console.error('[server-worker] cloud bridge dial failed:', err);
        return;
    }
    const ttlTimer = setTimeout(() => closeCloudBridge(sessionId), ttlSeconds * 1000);
    cloudBridge = { sessionId, url: wsUrl, ws, open: false, ttlTimer };

    ws.on('open', () => {
        if (cloudBridge?.ws === ws) cloudBridge.open = true;
        console.log(`[server-worker] cloud bridge open sessionId=${sessionId.slice(0, 8)}... ttl=${ttlSeconds}s`);
        watchBridgeLiveness(ws, 'cloud bridge');
        // Hand the live socket to the broadcaster. From here it's just another
        // Conn — first round dumps a snapshot of every cached key, subsequent
        // updates fan out via the existing set() path. The cloud relay
        // forwards each frame to whatever browser viewer is attached.
        wsBroadcaster.attachClient(ws);
    });
    ws.on('error', (err) => {
        if (cloudBridge?.ws !== ws) return; // superseded / closed by us
        console.error('[server-worker] cloud bridge error:', err);
    });
    ws.on('close', () => {
        if (cloudBridge?.ws === ws) {
            console.log('[server-worker] cloud bridge socket closed');
            clearTimeout(cloudBridge.ttlTimer);
            cloudBridge = undefined;
        }
    });
}

function closeCloudBridge(sessionId?: string) {
    if (!cloudBridge) return;
    if (sessionId !== undefined && cloudBridge.sessionId !== sessionId) return;
    clearTimeout(cloudBridge.ttlTimer);
    try {
        cloudBridge.ws.close();
    } catch {
        /* ignore */
    }
    cloudBridge = undefined;
}

// -- cloud proxy bridge (HTTP-over-WS) ----------------------------------------
// Cloud sends `httpProxyRequest` envelopes; we dispatch via `dispatchHttpProxy`
// and reply with `httpProxyResponse` (single-shot) or `httpProxyChunk` frames.

interface CloudProxyBridge {
    sessionId: string;
    url: string;
    ws: WebSocket;
    open: boolean;
    ttlTimer: NodeJS.Timeout;
}
let cloudProxyBridge: CloudProxyBridge | undefined;

function openCloudProxyBridge(wsUrl: string, sessionId: string, ttlSeconds: number) {
    if (
        cloudProxyBridge &&
        cloudProxyBridge.sessionId === sessionId &&
        cloudProxyBridge.url === wsUrl &&
        bridgeAlive(cloudProxyBridge)
    ) {
        clearTimeout(cloudProxyBridge.ttlTimer);
        cloudProxyBridge.ttlTimer = setTimeout(() => closeCloudProxyBridge(sessionId), ttlSeconds * 1000);
        return;
    }
    if (cloudProxyBridge) {
        clearTimeout(cloudProxyBridge.ttlTimer);
        try {
            cloudProxyBridge.ws.close();
        } catch {
            /* ignore */
        }
        cloudProxyBridge = undefined;
    }
    let ws: WebSocket;
    try {
        ws = new WebSocket(wsUrl, { handshakeTimeout: BRIDGE_HANDSHAKE_TIMEOUT_MS });
    } catch (err) {
        console.error('[server-worker] cloud proxy bridge dial failed:', err);
        return;
    }
    const ttlTimer = setTimeout(() => closeCloudProxyBridge(sessionId), ttlSeconds * 1000);
    cloudProxyBridge = { sessionId, url: wsUrl, ws, open: false, ttlTimer };

    // Device WebSocket relays for this bridge (cloud wsProxy* envelopes ↔ a
    // real WS to the device). Keyed by the cloud-assigned wsId.
    const deviceWs = new Map<string, WebSocket>();
    const MAX_DEVICE_WS = 8;
    const wsSend = (obj: Record<string, unknown>) => {
        try {
            ws.send(JSON.stringify(obj));
        } catch {
            /* bridge gone; close handler cleans up */
        }
    };
    const closeDeviceWs = (wsId: string, code?: number, reason?: string) => {
        const t = deviceWs.get(wsId);
        if (!t) return;
        deviceWs.delete(wsId);
        try {
            if (code === 1000 || (code !== undefined && code >= 3000 && code <= 4999)) t.close(code, reason);
            else t.close();
        } catch {
            /* already closing */
        }
    };
    /** Wire an outbound socket into the cloud relay under `wsId`. Shared by the
     *  LAN-device path and the loopback remote-access paths. */
    const relayWs = (wsId: string, t: WebSocket) => {
        deviceWs.set(wsId, t);
        t.on('open', () => wsSend({ type: 'wsProxyOpened', wsId }));
        t.on('message', (data, isBinary) => {
            const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer);
            wsSend({ type: 'wsProxyData', wsId, dataBase64: buf.toString('base64'), binary: isBinary });
        });
        t.on('close', (code, reason) => {
            if (!deviceWs.delete(wsId)) return;
            wsSend({ type: 'wsProxyClose', wsId, code, reason: reason.toString() });
        });
        t.on('error', () => {
            if (deviceWs.delete(wsId)) wsSend({ type: 'wsProxyClose', wsId, reason: 'device socket error' });
            try {
                t.close();
            } catch {
                /* ignore */
            }
        });
    };

    const openDeviceWs = (wsId: string, pathStr: string) => {
        const fail = (reason: string) => wsSend({ type: 'wsProxyClose', wsId, reason });
        if (deviceWs.size >= MAX_DEVICE_WS) return fail('too many device sockets');

        // These are us, not a LAN device: loop back to our own server so a cloud
        // viewer lands on exactly the same endpoint, and the same password
        // check, as a LAN viewer. Nothing is relaxed by routing here — every
        // guard that protects these features lives behind those sockets.
        if (REMOTE_ACCESS_WS_PATHS.has(pathStr)) {
            if (boundWebPort === undefined) return fail('server not listening yet');
            let t: WebSocket;
            try {
                t = new WebSocket(`ws://127.0.0.1:${boundWebPort}${pathStr}`, { handshakeTimeout: 15_000 });
            } catch (e) {
                return fail(`dial failed: ${(e as Error).message}`);
            }
            return relayWs(wsId, t);
        }

        if (!pathStr.startsWith('/proxy/')) return fail('not a device path');
        const target = parseTargetUrl(pathStr);
        if (!target) return fail('bad target');
        if (!isLanProxyTarget(target.hostname)) return fail('target not on a LAN');
        if (!proxyTargetAllowed(target.hostname)) return fail('network disallowed by policy');
        const wsProto = target.protocol === 'https:' ? 'wss:' : 'ws:';
        let t: WebSocket;
        try {
            t = new WebSocket(`${wsProto}//${target.host}${target.pathname}${target.search}`, {
                rejectUnauthorized: false,
                handshakeTimeout: 15_000,
            });
        } catch (e) {
            return fail(`dial failed: ${(e as Error).message}`);
        }
        relayWs(wsId, t);
    };

    ws.on('open', () => {
        if (cloudProxyBridge?.ws === ws) cloudProxyBridge.open = true;
        console.log(`[server-worker] cloud proxy bridge open sessionId=${sessionId.slice(0, 8)}...`);
        watchBridgeLiveness(ws, 'cloud proxy bridge');
    });
    ws.on('message', (raw) => {
        // Errors at any layer become a 500 with the same reqId so the cloud's
        // pending promise resolves instead of timing out.
        let reqId: string | undefined;
        try {
            const msg = JSON.parse(raw.toString()) as {
                type?: string;
                reqId?: string;
                path?: string;
                query?: Record<string, string>;
                method?: string;
                headers?: Record<string, string>;
                bodyBase64?: string;
                wsId?: string;
                dataBase64?: string;
                binary?: boolean;
                code?: number;
                reason?: string;
            };
            if (msg?.type === 'wsProxyOpen' && typeof msg.wsId === 'string') {
                openDeviceWs(msg.wsId, msg.path ?? '');
                return;
            }
            if (msg?.type === 'wsProxyData' && typeof msg.wsId === 'string') {
                const t = deviceWs.get(msg.wsId);
                if (t && t.readyState === WebSocket.OPEN && typeof msg.dataBase64 === 'string') {
                    t.send(Buffer.from(msg.dataBase64, 'base64'), { binary: !!msg.binary });
                }
                return;
            }
            if (msg?.type === 'wsProxyClose' && typeof msg.wsId === 'string') {
                closeDeviceWs(msg.wsId, msg.code, msg.reason);
                return;
            }
            if (msg?.type !== 'httpProxyRequest' || typeof msg.reqId !== 'string') return;
            reqId = msg.reqId;
            void dispatchHttpProxy(msg.path ?? '', msg.query, {
                method: msg.method,
                headers: msg.headers,
                bodyBase64: msg.bodyBase64,
            }).then((res) => {
                sendProxyResponse(ws, reqId!, res);
            });
        } catch (err) {
            console.error('[server-worker] proxy message handling failed:', err);
            if (reqId) {
                try {
                    ws.send(JSON.stringify({ type: 'httpProxyResponse', reqId, status: 500 }));
                } catch {
                    /* ignore */
                }
            }
        }
    });
    ws.on('error', (err) => {
        if (cloudProxyBridge?.ws !== ws) return; // superseded / closed by us
        console.error('[server-worker] cloud proxy bridge error:', err);
    });
    ws.on('close', () => {
        for (const wsId of [...deviceWs.keys()]) closeDeviceWs(wsId);
        if (cloudProxyBridge?.ws === ws) {
            console.log('[server-worker] cloud proxy bridge socket closed');
            clearTimeout(cloudProxyBridge.ttlTimer);
            cloudProxyBridge = undefined;
        }
    });
}

function closeCloudProxyBridge(sessionId?: string) {
    if (!cloudProxyBridge) return;
    if (sessionId !== undefined && cloudProxyBridge.sessionId !== sessionId) return;
    clearTimeout(cloudProxyBridge.ttlTimer);
    try {
        cloudProxyBridge.ws.close();
    } catch {
        /* ignore */
    }
    cloudProxyBridge = undefined;
}

// -- live audio fan-out ---------------------------------------------------------
// One pump reads new ring chunks, encodes each once (opus — see
// audio-stream-encoder.ts) and pushes the wire frame to every LAN listener on
// `/api/ezp/audiostream` and, when wanted, up the cloud audio bridge. The pump
// only runs while someone is listening: LAN sockets are counted here; cloud
// listeners are reported by the relay as `{ type: 'listeners', count }` text
// messages on the bridge socket.

/** How often the pump checks for new chunks. Chunks are ~100 ms; 20 ms keeps
 *  the added latency to one tick. */
const AUDIO_PUSH_INTERVAL_MS = 20;
/** Keep streaming this long after the last cloud listener leaves, so a page
 *  refresh doesn't cost a fresh spin-up. */
const CLOUD_AUDIO_LINGER_MS = 30_000;
/** A socket further behind than this is skipped rather than buffered. */
const AUDIO_MAX_BUFFERED_BYTES = 256 * 1024;

const lanAudioClients = new Set<WebSocket>();
const audioStreamWss = new WebSocketServer({ noServer: true });
audioStreamWss.on('connection', (ws) => {
    lanAudioClients.add(ws);
    ws.on('close', () => {
        lanAudioClients.delete(ws);
    });
    ws.on('error', () => {
        lanAudioClients.delete(ws);
    });
    ensureAudioPump();
});

/**
 * A client receiving injected-audio buses: a subscriber to one bus by name,
 * or a listener that gave its own name and gets the buses settings send to it.
 */
interface BusAudioClient {
    ws: WebSocket;
    bus?: string;
    listener?: string;
    /** 16-bit samples asked for; floats otherwise. */
    s16: boolean;
    address: string;
}
const busAudioClients = new Set<BusAudioClient>();
const busAudioWss = new WebSocketServer({ noServer: true });
let busAudioSeq = 0;
let busAudioWantedSent = '';

function joinBusAudio(client: BusAudioClient): void {
    busAudioClients.add(client);
    const leave = () => {
        if (busAudioClients.delete(client)) reportBusAudioWanted();
    };
    client.ws.on('close', leave);
    client.ws.on('error', leave);
    reportBusAudioWanted();
    // A listener seen for the first time is kept in settings, so buses can be sent to it.
    const name = client.listener;
    if (!name) return;
    void audioSettingsTurn(async () => {
        const settings = currentPlaybackSettings();
        if (!settings || audioListenerNames(settings).includes(name)) return;
        await applyPlaybackSettings(addAudioListener(settings, name));
    }).catch((err) => console.error('[server-worker] could not save audio listener:', err));
}

/** The tail of the audio settings changes in progress. */
let audioSettingsQueue: Promise<unknown> = Promise.resolve();

/**
 * Run one change to the audio settings after those already under way. A
 * change reads the settings inside its turn, so two made at once (two
 * programs each naming a new bus, say) both end up stored.
 */
function audioSettingsTurn<T>(change: () => Promise<T>): Promise<T> {
    const turn = audioSettingsQueue.then(change, change);
    audioSettingsQueue = turn.catch(() => undefined);
    return turn;
}

/** The names of the listeners each bus is sent to, as of the last settings change. */
let busListeners = new Map<string, string[]>();

/** Tell main which buses somebody receives, when that changes. */
function reportBusAudioWanted(): void {
    busListeners = new Map(resolveAudioBuses(currentPlaybackSettings()).map((b) => [b.name, b.listeners]));
    const sentTo = busListeners;
    const buses = new Set<string>();
    for (const c of busAudioClients) {
        if (c.bus) buses.add(c.bus);
        else for (const [bus, names] of sentTo) if (names.includes(c.listener!)) buses.add(bus);
    }
    const list = [...buses].sort();
    const key = list.join('\n');
    if (key === busAudioWantedSent) return;
    busAudioWantedSent = key;
    parentPort?.postMessage({ type: 'busAudioWanted', buses: list } satisfies ServerWorkerToMainMessage);
}

/** Listeners known from settings or connected now, with the buses sent to each. */
function audioListenerStatus() {
    const sentTo = busListeners;
    const names = new Set(audioListenerNames(currentPlaybackSettings()));
    for (const c of busAudioClients) if (c.listener) names.add(c.listener);
    return [...names].map((name) => {
        const addresses = [...busAudioClients].filter((c) => c.listener === name).map((c) => c.address);
        return {
            name,
            connected: addresses.length > 0,
            addresses,
            buses: [...sentTo].filter(([, to]) => to.includes(name)).map(([bus]) => bus),
        };
    });
}

/** One bus chunk to those who receive that bus, as uncompressed PCM: a bus is too sparse and too prompt for the opus stream. */
function sendBusAudio(chunk: AudioChunk): void {
    if (!chunk.bus || busAudioClients.size === 0) return;
    const sentTo = busListeners.get(chunk.bus) ?? [];
    const floats = new Float32Array(chunk.buffer);
    const frames = floats.length / chunk.channels;
    const header = {
        serverNow: rtcNow(),
        playAt: chunk.clockTime ?? chunk.playAtRealTime,
        incarnation: chunk.incarnation,
        seq: ++busAudioSeq,
        sampleRate: chunk.sampleRate,
        channels: chunk.channels,
        preSkip: 0,
        frames,
        hopFrames: frames,
    };
    let f32: Uint8Array | undefined;
    let s16: Uint8Array | undefined;
    for (const client of busAudioClients) {
        if (client.bus ? client.bus !== chunk.bus : !sentTo.includes(client.listener!)) continue;
        const ws = client.ws;
        if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > AUDIO_MAX_BUFFERED_BYTES) continue;
        let frame: Uint8Array;
        if (client.s16) {
            if (!s16) {
                const ints = new Int16Array(floats.length);
                for (let i = 0; i < floats.length; i++) {
                    ints[i] = Math.round(Math.max(-1, Math.min(1, floats[i])) * 32767);
                }
                s16 = buildAudioWireFrame({ codec: AudioWireCodec.PcmS16, ...header }, new Uint8Array(ints.buffer));
            }
            frame = s16;
        } else {
            f32 ??= buildAudioWireFrame({ codec: AudioWireCodec.PcmF32, ...header }, new Uint8Array(chunk.buffer));
            frame = f32;
        }
        try {
            ws.send(frame, { binary: true });
        } catch {
            /* per-client */
        }
    }
}

/** LAN / kiosk listeners: `ws://<player>/api/ezp/audiostream`; with
 *  `?bus=NAME` one injected-audio bus; with `?listener=NAME` the buses
 *  settings send to that listener. Same trust level as the rest of the
 *  LAN API (none). */
function attachAudioStreamUpgrade(server: ReturnType<typeof createServer>): void {
    server.on('upgrade', (req, socket, head) => {
        let url: URL;
        try {
            url = new URL(req.url ?? '', 'http://localhost');
        } catch {
            return; // not a target of ours; the other upgrade handlers see it too
        }
        if (url.pathname !== '/api/ezp/audiostream') return; // leave for the other upgrade handlers
        const bus = url.searchParams.get('bus');
        const listener = url.searchParams.get('listener');
        const s16 = url.searchParams.get('format') === 's16';
        const address = req.socket.remoteAddress ?? '';
        if (bus && bus !== AUDIO_BUS_MAIN) {
            busAudioWss.handleUpgrade(req, socket, head, (ws) => joinBusAudio({ ws, bus, s16, address }));
            return;
        }
        if (listener !== null) {
            if (!isAudioName(listener)) {
                socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
                return;
            }
            busAudioWss.handleUpgrade(req, socket, head, (ws) => joinBusAudio({ ws, listener, s16, address }));
            return;
        }
        audioStreamWss.handleUpgrade(req, socket, head, (ws) => audioStreamWss.emit('connection', ws, req));
    });
}

let audioEncoder: AudioStreamEncoder | undefined;
let audioPumpTimer: NodeJS.Timeout | undefined;
/** Last ring seq forwarded. */
let audioPumpAfterSeq = 0;
/**
 * The player's RTC minus its Date.now(), pushed from the playback worker with every
 * audio chunk. Audio chunks are stamped in RTC (the smoothed clock the lights run on), so
 * the listener stream's serverNow and the /api/ezp/time answer are given in RTC too:
 * listeners then sync to the one clock the stamps are on, and a wall-clock step on this
 * machine cannot open a gap between the two.
 */
let rtcOffsetMs = 0;
function rtcNow(): number {
    return Date.now() + rtcOffsetMs;
}

let cloudAudioMode: CloudAudioMode = 'auto';
/** Listener count last reported by the relay. Undefined until it says — an
 *  older relay never does, and then we stream whenever the bridge is up. */
let cloudListenerCount: number | undefined;
let cloudAudioLingerUntil = 0;

function setCloudAudioMode(mode: CloudAudioMode): void {
    if (cloudAudioMode === mode) return;
    cloudAudioMode = mode;
    console.log(`[server-worker] cloud audio mode: ${mode}`);
    if (mode === 'never') closeCloudAudioBridge();
    ensureAudioPump();
}

function cloudAudioWanted(): boolean {
    if (!cloudAudioBridge?.open || cloudAudioMode === 'never') return false;
    if (cloudAudioMode === 'always' || cloudListenerCount === undefined) return true;
    return cloudListenerCount > 0 || Date.now() < cloudAudioLingerUntil;
}

function ensureAudioPump(): void {
    if (lanAudioClients.size === 0 && !cloudAudioWanted()) {
        stopAudioPump();
        return;
    }
    if (audioPumpTimer) return;
    // Start clean: nobody can use history, and the first chunks a new
    // listener hears should be the ones playing now.
    audioPumpAfterSeq = curAudioRing?.latestSeq ?? 0;
    audioEncoder ??= new AudioStreamEncoder();
    console.log('[server-worker] audio pump started');
    audioPumpTimer = setInterval(audioPumpTick, AUDIO_PUSH_INTERVAL_MS);
}

function stopAudioPump(): void {
    if (!audioPumpTimer) return;
    clearInterval(audioPumpTimer);
    audioPumpTimer = undefined;
    // Let listeners hear the queued tail, and start a fresh stream next time.
    if (audioEncoder) {
        const toCloud = cloudAudioWanted();
        for (const frame of audioEncoder.flush(Date.now())) sendAudioFrame(frame, toCloud);
    }
    console.log('[server-worker] audio pump stopped');
}

function audioPumpTick(): void {
    const toCloud = cloudAudioWanted();
    if (lanAudioClients.size === 0 && !toCloud) {
        stopAudioPump();
        return;
    }
    if (!curAudioRing || !audioEncoder) return;
    const chunks = curAudioRing.readAfter(audioPumpAfterSeq);
    if (chunks.length === 0) return;
    const serverNow = rtcNow();
    for (const chunk of chunks) {
        audioPumpAfterSeq = chunk.seq;
        let frames: Uint8Array[];
        try {
            frames = audioEncoder.push(chunk, serverNow);
        } catch (err) {
            console.error('[server-worker] audio encode failed:', err);
            continue;
        }
        for (const frame of frames) sendAudioFrame(frame, toCloud);
    }
}

function sendAudioFrame(frame: Uint8Array, toCloud: boolean): void {
    {
        for (const client of lanAudioClients) {
            if (client.readyState !== WebSocket.OPEN || client.bufferedAmount > AUDIO_MAX_BUFFERED_BYTES) continue;
            try {
                client.send(frame, { binary: true });
            } catch {
                /* per-client */
            }
        }
        const cloud = cloudAudioBridge;
        if (toCloud && cloud?.open && cloud.ws.readyState === WebSocket.OPEN) {
            if (cloud.ws.bufferedAmount > AUDIO_MAX_BUFFERED_BYTES) return;
            try {
                cloud.ws.send(frame, { binary: true });
            } catch (err) {
                console.error('[server-worker] audio bridge send failed:', err);
            }
        }
    }
}

// -- cloud audio bridge ---------------------------------------------------------
// Outbound socket to the relay. Binary frames go up; the relay sends text
// -- audio analysis for apps -----------------------------------------------------
// `ws://<player>/api/ezp/audio/analysis` pushes one small JSON frame per block of the
// show's audio (see audio-analysis.ts), stamped with the player-clock time it is for,
// so an app can flash on the beat without decoding anything. Runs only while someone
// listens, or polls `GET /api/ezp/audio/analysis` for the latest frames.

const ANALYSIS_INTERVAL_MS = 50;
const ANALYSIS_RECENT_MAX = 48;
const ANALYSIS_POLL_LINGER_MS = 10_000;
const analysisClients = new Set<WebSocket>();
const analysisWss = new WebSocketServer({ noServer: true });
let analyzer: AudioAnalyzer | undefined;
let analysisTimer: NodeJS.Timeout | undefined;
let analysisAfterSeq = 0;
const analysisRecent: AnalysisFrame[] = [];
let analysisPollUntil = 0;

function attachAudioAnalysisUpgrade(server: ReturnType<typeof createServer>): void {
    server.on('upgrade', (req, socket, head) => {
        const pathname = (req.url ?? '').split('?')[0];
        if (pathname !== '/api/ezp/audio/analysis') return; // leave for the other upgrade handlers
        analysisWss.handleUpgrade(req, socket, head, (ws) => {
            analysisClients.add(ws);
            const leave = () => {
                analysisClients.delete(ws);
                ensureAnalysisPump();
            };
            ws.on('close', leave);
            ws.on('error', leave);
            ws.on('message', () => {});
            ws.send(JSON.stringify({ type: 'hello', serverNow: rtcNow() }));
            ensureAnalysisPump();
        });
    });
}

function ensureAnalysisPump(): void {
    if (analysisClients.size === 0 && Date.now() > analysisPollUntil) {
        if (analysisTimer) {
            clearInterval(analysisTimer);
            analysisTimer = undefined;
            analysisRecent.length = 0;
        }
        return;
    }
    if (analysisTimer) return;
    analysisAfterSeq = curAudioRing?.latestSeq ?? 0;
    analyzer ??= new AudioAnalyzer();
    analysisTimer = setInterval(analysisTick, ANALYSIS_INTERVAL_MS);
}

function analysisTick(): void {
    if (analysisClients.size === 0 && Date.now() > analysisPollUntil) {
        ensureAnalysisPump();
        return;
    }
    if (!curAudioRing || !analyzer) return;
    if (curAudioRing.latestSeq < analysisAfterSeq) analysisAfterSeq = 0; // a ring that started over
    for (const chunk of curAudioRing.readAfter(analysisAfterSeq)) {
        analysisAfterSeq = chunk.seq;
        for (const frame of analyzer.push(chunk)) {
            analysisRecent.push(frame);
            if (analysisRecent.length > ANALYSIS_RECENT_MAX) analysisRecent.shift();
            const json = JSON.stringify(frame);
            for (const ws of analysisClients) {
                if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 64 * 1024) continue;
                try {
                    ws.send(json);
                } catch {
                    /* per-client */
                }
            }
        }
    }
}

// control messages (listener counts) down. Dialed whenever the cloud asks
// (unless the audio mode is `never`); audio only flows while wanted.

interface CloudAudioBridge {
    sessionId: string;
    url: string;
    ws: WebSocket;
    open: boolean;
    ttlTimer: NodeJS.Timeout;
}
let cloudAudioBridge: CloudAudioBridge | undefined;

function openCloudAudioBridge(wsUrl: string, sessionId: string, ttlSeconds: number) {
    if (cloudAudioMode === 'never') {
        closeCloudAudioBridge();
        return;
    }
    if (
        cloudAudioBridge &&
        cloudAudioBridge.sessionId === sessionId &&
        cloudAudioBridge.url === wsUrl &&
        bridgeAlive(cloudAudioBridge)
    ) {
        clearTimeout(cloudAudioBridge.ttlTimer);
        cloudAudioBridge.ttlTimer = setTimeout(() => closeCloudAudioBridge(sessionId), ttlSeconds * 1000);
        return;
    }
    if (cloudAudioBridge) {
        clearTimeout(cloudAudioBridge.ttlTimer);
        try {
            cloudAudioBridge.ws.close();
        } catch {
            /* ignore */
        }
        cloudAudioBridge = undefined;
    }
    let ws: WebSocket;
    try {
        ws = new WebSocket(wsUrl, { handshakeTimeout: BRIDGE_HANDSHAKE_TIMEOUT_MS });
    } catch (err) {
        console.error('[server-worker] cloud audio bridge dial failed:', err);
        return;
    }
    const ttlTimer = setTimeout(() => closeCloudAudioBridge(sessionId), ttlSeconds * 1000);
    cloudAudioBridge = { sessionId, url: wsUrl, ws, open: false, ttlTimer };
    cloudListenerCount = undefined;
    cloudAudioLingerUntil = 0;

    ws.on('open', () => {
        if (cloudAudioBridge?.ws !== ws) return;
        cloudAudioBridge.open = true;
        console.log(`[server-worker] cloud audio bridge open sessionId=${sessionId.slice(0, 8)}...`);
        watchBridgeLiveness(ws, 'cloud audio bridge');
        ensureAudioPump();
    });
    ws.on('message', (data, isBinary) => {
        if (isBinary || cloudAudioBridge?.ws !== ws) return;
        let msg: AudioBridgeControlMessage | undefined;
        try {
            msg = JSON.parse(data.toString()) as AudioBridgeControlMessage;
        } catch {
            return;
        }
        if (msg?.type !== 'listeners' || typeof msg.count !== 'number') return;
        const prev = cloudListenerCount;
        cloudListenerCount = msg.count;
        if (msg.count === 0 && (prev ?? 0) > 0) cloudAudioLingerUntil = Date.now() + CLOUD_AUDIO_LINGER_MS;
        if (prev !== msg.count) console.log(`[server-worker] cloud audio listeners: ${msg.count}`);
        ensureAudioPump();
    });
    ws.on('error', (err) => {
        if (cloudAudioBridge?.ws !== ws) return; // superseded / closed by us
        console.error('[server-worker] cloud audio bridge error:', err);
    });
    ws.on('close', () => {
        if (cloudAudioBridge?.ws === ws) {
            console.log('[server-worker] cloud audio bridge socket closed');
            clearTimeout(cloudAudioBridge.ttlTimer);
            cloudAudioBridge = undefined;
            ensureAudioPump();
        }
    });
}

function closeCloudAudioBridge(sessionId?: string) {
    if (!cloudAudioBridge) return;
    if (sessionId !== undefined && cloudAudioBridge.sessionId !== sessionId) return;
    clearTimeout(cloudAudioBridge.ttlTimer);
    try {
        cloudAudioBridge.ws.close();
    } catch {
        /* ignore */
    }
    cloudAudioBridge = undefined;
    ensureAudioPump();
}

/** Single-shot under PROXY_CHUNK_SIZE; larger bodies stream via httpProxyChunk
 *  frames (last marked `end: true`). */
const PROXY_CHUNK_SIZE = 512 * 1024;

function sendProxyResponse(
    ws: WebSocket,
    reqId: string,
    res: { status: number; headers?: Record<string, string>; body?: Buffer },
): void {
    const body = res.body;
    try {
        if (!body || body.length <= PROXY_CHUNK_SIZE) {
            ws.send(
                JSON.stringify({
                    type: 'httpProxyResponse',
                    reqId,
                    status: res.status,
                    headers: res.headers,
                    bodyBase64: body && body.length > 0 ? body.toString('base64') : undefined,
                }),
            );
            return;
        }
        // Chunked path: status+headers first, then body in PROXY_CHUNK_SIZE pieces.
        ws.send(
            JSON.stringify({
                type: 'httpProxyResponse',
                reqId,
                status: res.status,
                headers: res.headers,
                chunked: true,
            }),
        );
        let seq = 0;
        for (let off = 0; off < body.length; off += PROXY_CHUNK_SIZE) {
            const end = off + PROXY_CHUNK_SIZE >= body.length;
            const slice = body.subarray(off, off + PROXY_CHUNK_SIZE);
            ws.send(
                JSON.stringify({
                    type: 'httpProxyChunk',
                    reqId,
                    seq,
                    bodyBase64: slice.toString('base64'),
                    ...(end ? { end: true } : {}),
                }),
            );
            seq += 1;
        }
    } catch (err) {
        console.error('[server-worker] proxy response send failed:', err);
    }
}

/** Non-GET proxied bodies are chunk-sized by the client (≤1MB); anything
 *  bigger than this is a protocol violation, not a big upload. */
const PROXY_MAX_BODY_BYTES = 2 * 1024 * 1024;
/** Set by --no-cloud-uploads: files reach this player over the LAN only. */
let noCloudUploads = false;

function proxyJson(res: { status: number; body: unknown }): {
    status: number;
    headers: Record<string, string>;
    body: Buffer;
} {
    return {
        status: res.status,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify(res.body ?? null), 'utf8'),
    };
}

/** Cloud-side writes: chunked file upload plus the EZP-native sequence
 *  endpoints. Same validation cores as the Koa routes in file-api.ts. */
async function dispatchProxyWrite(
    pathStr: string,
    method: string,
    req: { headers?: Record<string, string>; bodyBase64?: string } | undefined,
): Promise<{ status: number; headers?: Record<string, string>; body?: Buffer }> {
    const showFolder = wsBroadcaster.get('showFolder') as string | undefined;
    const body = req?.bodyBase64 ? Buffer.from(req.bodyBase64, 'base64') : Buffer.alloc(0);
    if (body.length > PROXY_MAX_BODY_BYTES) return { status: 413 };

    if (method === 'PATCH') {
        const m = pathStr.match(/^\/api\/file\/([^/?]+)$/);
        if (!m) return { status: 404 };
        if (noCloudUploads) {
            return proxyJson({
                status: 403,
                body: { error: 'This player does not accept file uploads from the cloud' },
            });
        }
        return proxyJson(await chunkUploadCore(showFolder, decodeURIComponent(m[1]), req?.headers ?? {}, body));
    }

    if (method === 'POST') {
        let parsed: unknown;
        try {
            parsed = body.length > 0 ? JSON.parse(body.toString('utf8')) : undefined;
        } catch {
            return { status: 400 };
        }
        if (pathStr === '/api/ezp/sequences') {
            const deps: FileApiDeps = {
                getShowFolder: () => showFolder,
                getSequences: () => wsBroadcaster.get('sequences') as SequenceRecord[] | undefined,
                putSequences: async (recs) => await rpc.call('putSequences', recs),
            };
            return proxyJson(await putSequencesCore(deps, parsed));
        }
        if (pathStr === '/api/ezp/sequences/autodetect') {
            return proxyJson(
                await autodetectSequenceCore(showFolder, (parsed as { fseq?: unknown } | undefined)?.fseq),
            );
        }
        if (pathStr === '/api/ezp/sequences/audio-metadata') {
            return proxyJson(await audioMetadataCore(showFolder, (parsed as { audio?: unknown } | undefined)?.audio));
        }
        if (pathStr === '/api/ezp/sequences/check') {
            return proxyJson(
                await checkSongFilesCore(
                    {
                        getShowFolder: () => showFolder,
                        getSequences: () => wsBroadcaster.get('sequences') as SequenceRecord[] | undefined,
                        getMediaFolder: () =>
                            (wsBroadcaster.get('playbackSettings') as PlaybackSettings | undefined)?.mediaFolder,
                    },
                    parsed,
                ),
            );
        }
        if (pathStr === '/api/ezp/sequences/batch-import') {
            const deps: FileApiDeps = {
                getShowFolder: () => showFolder,
                getSequences: () => wsBroadcaster.get('sequences') as SequenceRecord[] | undefined,
                putSequences: async (recs) => await rpc.call('putSequences', recs),
                getMediaFolder: () =>
                    (wsBroadcaster.get('playbackSettings') as PlaybackSettings | undefined)?.mediaFolder,
                getNormalizeNewSongs: () =>
                    (wsBroadcaster.get('playbackSettings') as PlaybackSettings | undefined)?.normalizeNewSongs,
            };
            const p = parsed as
                { fseqNames?: unknown; companionAudioNames?: unknown; allowExistingAudio?: unknown } | undefined;
            return proxyJson(
                await batchImportSequencesCore(
                    showFolder,
                    deps,
                    p?.fseqNames,
                    p?.companionAudioNames,
                    p?.allowExistingAudio,
                ),
            );
        }
    }
    return { status: 404 };
}

/** Response-size cap for device pages bridged over the WS proxy. Controller
 *  web UIs are small; anything bigger is a misdirected request. */
const DEVICE_PROXY_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

/** Per-network policy check for proxy targets: an IP inside a CIDR whose
 *  persisted policy says `allow: false` is refused. Policies ride the broadcast
 *  `controllerops` state; non-IP hostnames (`.local`) pass — policy is CIDR-based. */
function proxyTargetAllowed(hostname: string): boolean {
    const m = hostname.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (!m) return true;
    const ops = wsBroadcaster.get('controllerops') as
        { networkPolicies?: { cidr: string; allow?: boolean }[] } | undefined;
    const policies = ops?.networkPolicies;
    if (!policies?.length) return true;
    const ipNum = hostname.split('.').reduce((a, o) => ((a << 8) + (Number(o) & 0xff)) >>> 0, 0);
    let verdict = true;
    let bestBits = -1;
    for (const p of policies) {
        const pm = p.cidr.match(/^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/);
        if (!pm) continue;
        const bits = Number(pm[2]);
        const net = pm[1].split('.').reduce((a, o) => ((a << 8) + (Number(o) & 0xff)) >>> 0, 0);
        const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
        if ((ipNum & mask) === (net & mask) && bits > bestBits) {
            bestBits = bits;
            verdict = p.allow !== false;
        }
    }
    return verdict;
}

/** Bridge a `/proxy/<target>/…` request to a LAN device — the cloud analogue of
 *  the Koa `createProxyMiddleware` route. Targets are limited to LAN addresses
 *  (isLanProxyTarget) so the player token cannot open-proxy the internet; nested
 *  FPP hops (`/proxy/<fpp>/proxy/<ip>/…`) terminate one hop at a time. */
async function dispatchDeviceProxy(
    pathStr: string,
    query: Record<string, string> | undefined,
    req?: { method?: string; headers?: Record<string, string>; bodyBase64?: string },
): Promise<{ status: number; headers?: Record<string, string>; body?: Buffer }> {
    const qs = query && Object.keys(query).length > 0 ? `?${new URLSearchParams(query).toString()}` : '';
    const target = parseTargetUrl(pathStr + qs);
    if (!target) return { status: 400 };
    if (!isLanProxyTarget(target.hostname)) return { status: 403 };
    if (!proxyTargetAllowed(target.hostname)) return { status: 403 };

    const method = (req?.method ?? 'GET').toUpperCase();
    const body = req?.bodyBase64 ? Buffer.from(req.bodyBase64, 'base64') : undefined;
    if (body && body.length > PROXY_MAX_BODY_BYTES) return { status: 413 };

    const transport = target.protocol === 'https:' ? httpsMod : httpMod;
    const outHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(req?.headers ?? {})) {
        const lower = k.toLowerCase();
        if (lower === 'host' || lower === 'connection' || lower === 'transfer-encoding' || lower === 'upgrade')
            continue;
        outHeaders[k] = v;
    }
    outHeaders['host'] = target.host;

    return new Promise((resolve) => {
        const proxyReq = transport.request(
            {
                hostname: target.hostname,
                port: target.port || (target.protocol === 'https:' ? 443 : 80),
                path: target.pathname + target.search,
                method,
                headers: outHeaders,
                timeout: 30_000,
                rejectUnauthorized: false,
            },
            (proxyRes) => {
                const chunks: Buffer[] = [];
                let size = 0;
                let aborted = false;
                proxyRes.on('data', (c: Buffer) => {
                    size += c.length;
                    if (size > DEVICE_PROXY_MAX_RESPONSE_BYTES) {
                        aborted = true;
                        proxyReq.destroy();
                        resolve({ status: 502 });
                        return;
                    }
                    chunks.push(c);
                });
                proxyRes.on('end', () => {
                    if (aborted) return;
                    const headers: Record<string, string> = {};
                    for (const [k, v] of Object.entries(proxyRes.headers)) {
                        if (v === undefined) continue;
                        const lower = k.toLowerCase();
                        if (lower === 'connection' || lower === 'transfer-encoding' || lower === 'keep-alive') continue;
                        headers[k] = Array.isArray(v) ? v.join(', ') : v;
                    }
                    resolve({ status: proxyRes.statusCode ?? 502, headers, body: Buffer.concat(chunks) });
                });
                proxyRes.on('error', () => {
                    if (!aborted) resolve({ status: 502 });
                });
            },
        );
        proxyReq.on('timeout', () => {
            proxyReq.destroy();
            resolve({ status: 504 });
        });
        proxyReq.on('error', (err: NodeJS.ErrnoException) => {
            // Header-less device (AlphaPix): redo the request on a raw socket.
            if (!isHeaderlessResponse(err)) {
                resolve({ status: 502 });
                return;
            }
            void http09Request({
                hostname: target.hostname,
                port: Number(target.port) || (target.protocol === 'https:' ? 443 : 80),
                path: target.pathname + target.search,
                method,
                contentType: findHeader(outHeaders, 'content-type'),
                body,
                maxBytes: DEVICE_PROXY_MAX_RESPONSE_BYTES,
            }).then(
                (res) => resolve({ status: res.status, headers: res.headers, body: res.body }),
                () => resolve({ status: 502 }),
            );
        });
        if (body) proxyReq.write(body);
        proxyReq.end();
    });
}

/** Case-insensitive header lookup. */
function findHeader(headers: Record<string, string>, name: string): string | undefined {
    const entry = Object.entries(headers).find(([k]) => k.toLowerCase() === name);
    return entry?.[1];
}

/** Forward a proxied request to our own web server, buffered both ways. */
function dispatchSelfForward(
    pathStr: string,
    query: Record<string, string> | undefined,
    req?: { method?: string; headers?: Record<string, string>; bodyBase64?: string },
): Promise<{ status: number; headers?: Record<string, string>; body?: Buffer }> {
    if (!boundWebPort) return Promise.resolve({ status: 503 });
    const body = req?.bodyBase64 ? Buffer.from(req.bodyBase64, 'base64') : undefined;
    if (body && body.length > PROXY_MAX_BODY_BYTES) return Promise.resolve({ status: 413 });
    const qs = query && Object.keys(query).length > 0 ? `?${new URLSearchParams(query).toString()}` : '';
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req?.headers ?? {})) {
        const lower = k.toLowerCase();
        if (lower === 'host' || lower === 'connection' || lower === 'transfer-encoding' || lower === 'upgrade')
            continue;
        if (lower === 'x-ezp-source') continue; // ours to set
        headers[k] = v;
    }
    headers['x-ezp-source'] = 'cloud';
    headers['host'] = `127.0.0.1:${boundWebPort}`;
    return new Promise((resolve) => {
        const fwd = httpMod.request(
            {
                hostname: '127.0.0.1',
                port: boundWebPort,
                path: pathStr + qs,
                method: (req?.method ?? 'GET').toUpperCase(),
                headers,
                timeout: 65_000,
            },
            (res) => {
                const chunks: Buffer[] = [];
                let size = 0;
                res.on('data', (c: Buffer) => {
                    size += c.length;
                    if (size <= DEVICE_PROXY_MAX_RESPONSE_BYTES) chunks.push(c);
                });
                res.on('end', () => {
                    if (size > DEVICE_PROXY_MAX_RESPONSE_BYTES) return resolve({ status: 502 });
                    const out: Record<string, string> = {};
                    for (const [k, v] of Object.entries(res.headers)) {
                        if (v === undefined) continue;
                        const lower = k.toLowerCase();
                        if (lower === 'connection' || lower === 'transfer-encoding' || lower === 'keep-alive') continue;
                        out[k] = Array.isArray(v) ? v.join(', ') : v;
                    }
                    resolve({ status: res.statusCode ?? 502, headers: out, body: Buffer.concat(chunks) });
                });
                res.on('error', () => resolve({ status: 502 }));
            },
        );
        fwd.on('timeout', () => {
            fwd.destroy();
            resolve({ status: 504 });
        });
        fwd.on('error', () => resolve({ status: 502 }));
        fwd.end(body);
    });
}

/** Dispatch HTTP-over-WS proxy requests; mirrors the Koa route per path. */
async function dispatchHttpProxy(
    pathStr: string,
    query: Record<string, string> | undefined,
    req?: { method?: string; headers?: Record<string, string>; bodyBase64?: string },
): Promise<{ status: number; headers?: Record<string, string>; body?: Buffer }> {
    const method = (req?.method ?? 'GET').toUpperCase();
    // Device web-UI bridge — must run before the method split so device POSTs
    // (login forms, config writes) work too.
    if (pathStr.startsWith('/proxy/')) return dispatchDeviceProxy(pathStr, query, req);
    // App pages, events, status, documents, show inputs and Test + Tweak: our own Koa
    // routes answer these, so forward to ourselves and mark the traffic as the cloud's.
    if (
        pathStr.startsWith('/apps/') ||
        pathStr.startsWith('/api/ezp/apps') ||
        pathStr.startsWith('/api/ezp/inputs/') ||
        pathStr.startsWith('/api/ezp/testtweak')
    ) {
        return dispatchSelfForward(pathStr, query, req);
    }
    if (method !== 'GET') return dispatchProxyWrite(pathStr, method, req);

    // GET /api/files/:dirName — show-folder name listing for the cloud file
    // picker (FPP-shaped path, so match it before the legacy-alias rewrite).
    const filesMatch = pathStr.match(/^\/api\/files\/([^/?]+)$/);
    if (filesMatch) {
        const showFolder = wsBroadcaster.get('showFolder') as string | undefined;
        const mediaFolder = (wsBroadcaster.get('playbackSettings') as PlaybackSettings | undefined)?.mediaFolder;
        return proxyJson(await listFileNamesCore(showFolder, decodeURIComponent(filesMatch[1]), mediaFolder));
    }

    // Cloud endpoints deployed before the /api/ezp move still forward bare
    // /api/* read paths; accept both until that fleet is updated.
    if (!pathStr.startsWith('/api/ezp/') && pathStr.startsWith('/api/')) {
        pathStr = '/api/ezp/' + pathStr.slice('/api/'.length);
    }

    // /api/ezp/getimage — id in path or query. Query form is preferred for cloud
    // because some hosting providers' edge proxies reject `%7C` (composite-id
    // pipe) in URL paths.
    const getimagePath = pathStr.match(/^\/api\/ezp\/getimage\/([^/?]+)$/);
    const getimageQuery = pathStr === '/api/ezp/getimage' ? query?.id : undefined;
    if (getimagePath || getimageQuery) {
        const raw = getimagePath ? getimagePath[1] : getimageQuery!;
        const sequenceId = decodeURIComponent(raw);
        const sanitized = sequenceId.replace(/[^a-zA-Z0-9\-_|]/g, '');
        if (sanitized !== sequenceId) return { status: 400 };
        const file = getSequenceThumbnailLocal(sequenceId);
        if (!file) return { status: 404 };
        try {
            const buf = await fsp.readFile(file);
            return {
                status: 200,
                headers: { 'content-type': inferMimeType(file) },
                body: buf,
            };
        } catch (err) {
            console.error('[server-worker] proxy getimage read failed:', err);
            return { status: 500 };
        }
    }

    // Layout caches — read directly from the module-level vars the Koa
    // routes also serve. JSON-stringified and returned as a Buffer for
    // uniform chunking behavior on the wire.
    if (pathStr === '/api/ezp/model-coordinates') return jsonResult(cachedModelCoordinates3D);
    if (pathStr === '/api/ezp/model-coordinates-2d') return jsonResult(cachedModelCoordinates2D);
    if (pathStr === '/api/ezp/view-objects') return jsonResult(cachedViewObjects);
    if (pathStr === '/api/ezp/layout-settings') return jsonResult(cachedLayoutSettings);
    if (pathStr === '/api/ezp/moving-heads') return jsonResult(cachedMovingHeads);

    // Injected scene objects: the viewer feed and uploaded asset bytes.
    const sceneRead = dispatchSceneRead(sceneObjects, pathStr, query);
    if (sceneRead) return sceneRead;

    // /api/ezp/show-file?path=… — OBJ/MTL/textures for the 3D viewer.
    // Same validation as the Koa route; deviations would create a path the
    // LAN-only consumer can hit but cloud can't (or vice versa).
    if (pathStr === '/api/ezp/show-file') {
        return dispatchShowFile(query?.path);
    }

    // /api/ezp/frames-zstd — live channel-data frames, zstd-compressed. Owner-
    // only diagnostic over WAN; the LAN path serves uncompressed frames too
    // but for WAN the bandwidth saving is meaningful. Mirrors the Koa route's
    // wire format: [frameSize u32 LE][seq u32 LE][zstd payload].
    if (pathStr === '/api/ezp/frames-zstd') {
        return dispatchFramesZstd();
    }

    // The Virtual Matrix settings tile reads these three when it is opened over the cloud.
    if (pathStr === '/api/ezp/displays') return jsonResult({ displays: await rpc.call('listDisplays') });
    if (pathStr === '/api/ezp/matrix/status') return jsonResult(virtualMatrixStatus(boundWebPort));
    if (pathStr === '/api/ezp/overlays/targets') {
        const detail = query?.detail === 'submodels' || query?.detail === 'nodes' ? query.detail : undefined;
        const model = query?.model ? query.model : undefined;
        const groups = query?.groups === '1';
        const res = await rpc.call('overlayCommand', { op: 'targets', model, detail, groups });
        if (res.ok) return jsonResult(res);
        return { ...jsonResult(res), status: res.error === 'player not running' ? 503 : 400 };
    }

    // /api/ezp/time — server-clock sample for client RTT/offset estimation.
    if (pathStr === '/api/ezp/time') {
        return jsonResult({ now: rtcNow(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    }

    return { status: 404 };
}

function dispatchFramesZstd(): { status: number; headers?: Record<string, string>; body?: Buffer } {
    if (!curFrameBuffer) return { status: 204 };
    if (!zstdSimple) return { status: 503 };
    const frameReader = new LatestFrameRingBuffer({
        buffer: curFrameBuffer,
        frameSize: 0,
        slotCount: 0,
        isWriter: false,
    });
    const result = frameReader.tryReadLatest();
    if (!result) return { status: 204 };
    if (!result.bytes) return { status: 500 };
    const compressed = zstdSimple.compress(result.bytes, 1) as Uint8Array;
    const totalSize = 8 + compressed.byteLength;
    const buf = Buffer.allocUnsafe(totalSize);
    buf.writeUInt32LE(result.frameSizeBytes, 0);
    buf.writeUInt32LE(result.seq, 4);
    buf.set(compressed, 8);
    return {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
        body: buf,
    };
}

function jsonResult(value: unknown): { status: number; headers: Record<string, string>; body: Buffer } {
    return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify(value ?? null), 'utf8'),
    };
}

async function dispatchShowFile(
    filePath: string | undefined,
): Promise<{ status: number; headers?: Record<string, string>; body?: Buffer }> {
    const showFolder = wsBroadcaster.get('showFolder') as string | undefined;
    if (!showFolder) return { status: 400 };
    if (!filePath) return { status: 400 };
    if (path.isAbsolute(filePath) || /^[a-zA-Z]:[\\/]/.test(filePath)) return { status: 400 };
    const segments = filePath.replace(/\\/g, '/').split('/');
    if (segments.some((s) => s === '..')) return { status: 403 };
    const allowedExt = new Set(['.obj', '.mtl', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tga', '.dds']);
    const ext = path.extname(filePath).toLowerCase();
    if (!allowedExt.has(ext)) return { status: 403 };
    try {
        const resolvedShowFolder = path.resolve(showFolder);
        const resolvedPath = path.resolve(resolvedShowFolder, filePath);
        const inFolder =
            resolvedPath.toLowerCase().startsWith(resolvedShowFolder.toLowerCase() + path.sep) ||
            resolvedPath.toLowerCase() === resolvedShowFolder.toLowerCase();
        if (!inFolder) return { status: 403 };
        if (!(await exists(resolvedPath))) return { status: 404 };
        const buf = await fsp.readFile(resolvedPath);
        return {
            status: 200,
            headers: { 'content-type': inferMimeType(resolvedPath) },
            body: buf,
        };
    } catch (err) {
        console.error('[server-worker] proxy show-file read failed:', err);
        return { status: 500 };
    }
}

/** Bind `server` to `preferredPort`; on EADDRINUSE, walk up to
 *  `preferredPort + maxAttempts - 1`. Reports actual bound port. The Server
 *  instance is reusable after a failed listen — we don't recreate it. */
async function listenWithFallback(
    server: ReturnType<typeof createServer>,
    preferredPort: number,
    maxAttempts: number,
    label: string,
): Promise<number> {
    for (let i = 0; i < maxAttempts; i++) {
        const candidate = preferredPort + i;
        try {
            await new Promise<void>((resolve, reject) => {
                const onError = (err: NodeJS.ErrnoException) => {
                    server.removeListener('listening', onListening);
                    reject(err);
                };
                const onListening = () => {
                    server.removeListener('error', onError);
                    resolve();
                };
                server.once('error', onError);
                server.once('listening', onListening);
                server.listen(candidate);
            });
            if (candidate !== preferredPort) {
                console.warn(
                    `[server-worker] ${label}: preferred port ${preferredPort} unavailable, bound ${candidate}`,
                );
            }
            return candidate;
        } catch (err) {
            const e = err as NodeJS.ErrnoException;
            if (e.code !== 'EADDRINUSE') throw e;
        }
    }
    throw new Error(`[server-worker] ${label}: no free port in ${preferredPort}..${preferredPort + maxAttempts - 1}`);
}

async function startServer(config: ServerWorkerData) {
    const { port, portSource, kioskPort, kioskPortSource } = config;
    noCloudUploads = config.noCloudUploads === true;
    if (noCloudUploads) console.log('[server-worker] Cloud file uploads disabled (--no-cloud-uploads)');

    // Initialize ZSTD codec for frame compression (non-blocking, best-effort)
    try {
        ZstdCodec.run((zstd) => {
            zstdSimple = new zstd.Simple();
            console.log('[server-worker] ZSTD codec initialized');
        });
    } catch (err) {
        console.warn('[server-worker] ZSTD codec failed to initialize, /api/ezp/frames-zstd will be unavailable:', err);
    }

    console.log(`[server-worker] Starting Koa web server on port ${port} (source: ${portSource})`);
    const router = new Router();
    const webApp = new Koa();

    // Proxy middleware must be before bodyParser so it can stream raw request bodies
    webApp.use(createProxyRefererRescue());
    webApp.use(createProxyMiddleware(proxyTargetAllowed));
    // App pages (static or proxied to the instance) also stream bodies through.
    webApp.use(appsPagesMiddleware(appsRuntime));

    // File-transfer routes stream raw bodies, so they also sit before jsonBody().
    // Deliberately NOT mounted on the kiosk app: the public jukebox port gets no
    // file upload/download/delete surface.
    const fileApiDeps: FileApiDeps = {
        getShowFolder: () => wsBroadcaster.get('showFolder') as string | undefined,
        getSequences: () => wsBroadcaster.get('sequences') as SequenceRecord[] | undefined,
        putSequences: async (recs) => await rpc.call('putSequences', recs),
        getMediaFolder: () => (wsBroadcaster.get('playbackSettings') as PlaybackSettings | undefined)?.mediaFolder,
        getNormalizeNewSongs: () =>
            (wsBroadcaster.get('playbackSettings') as PlaybackSettings | undefined)?.normalizeNewSongs,
    };
    const fileApiRouter = createFileApiRouter(fileApiDeps);
    webApp.use(fileApiRouter.routes());
    webApp.use(fileApiRouter.allowedMethods());

    // Add body parser middleware for JSON requests
    webApp.use(jsonBody());

    // EZP-native sequence registration/autodetect (JSON bodies, shared router).
    registerSequenceApiRoutes(router, fileApiDeps);

    // FPP-compat surface (status/info/version/commands/volume) — same paths a
    // real FPP serves, translated onto the cached state + command bridge.
    registerFppCompatRoutes(router, {
        getShowFolder: () => wsBroadcaster.get('showFolder') as string | undefined,
        getPStatus: () => wsBroadcaster.get('pStatus') as PlayerPStatusContent | undefined,
        getSequences: () => wsBroadcaster.get('sequences') as SequenceRecord[] | undefined,
        getPlaylists: () => wsBroadcaster.get('playlists') as PlaylistRecord[] | undefined,
        getSchedule: () => wsBroadcaster.get('schedule') as ScheduledPlaylist[] | undefined,
        sendPlayerCommand: async (cmd) => {
            await rpc.call('sendPlayerCommand', cmd);
        },
        updatePlaylists: async (recs) => await rpc.call('updatePlaylistsHandler', recs),
        updateSchedule: async (recs) => await rpc.call('updateScheduleHandler', recs),
        putSequences: async (recs) => await rpc.call('putSequences', recs),
        getControllerOps: () => wsBroadcaster.get('controllerops') as ControllerOpsState | undefined,
        volume: {
            getVolume: () => {
                const settings = currentPlaybackSettings();
                if (!settings) return undefined;
                const overview = describeVolume(settings);
                return {
                    defaultVolume: headlineDefaultVolume(overview),
                    activeWindows: activeWindowDescriptions(overview),
                };
            },
            setDefaultVolume: async (level) => {
                const settings = currentPlaybackSettings();
                if (!settings) throw new Error('Playback settings not loaded yet');
                const r = setDefaultVolume(settings, level);
                if (!r.ok) throw new Error(r.error);
                await applyPlaybackSettings(r.settings);
            },
        },
        appVersion: config.appVersion ?? '0.0.0',
    });

    // ----------------------------------------------
    // API: GET /api/ezp/getimage?id=… (preferred) or /api/ezp/getimage/:sequenceId
    // (legacy). Cloud-sourced ids are `<user>|<vseq>`; some hosting edges
    // reject `%7C` in URL paths, so the preferred caller-side form is the
    // query-string variant. Both shapes are accepted so a new browser
    // bundle against an old player still resolves, and vice versa.
    // ----------------------------------------------
    const serveGetImage = async (ctx: Koa.Context, sequenceId: string | undefined) => {
        if (!sequenceId) {
            ctx.status = 400;
            ctx.body = { error: 'Sequence ID is required' };
            return;
        }

        // Sanitize sequence ID to prevent path traversal. The id is only used
        // as a cache key — the actual file path is read from the cached
        // SequenceRecord, not constructed from the id — so the rule just has
        // to keep `/`, `\`, and `.` out.
        const sanitizedId = sequenceId.replace(/[^a-zA-Z0-9\-_|]/g, '');
        if (sanitizedId !== sequenceId) {
            ctx.status = 400;
            ctx.body = { error: 'Invalid sequence ID' };
            return;
        }

        try {
            const seqfile = getSequenceThumbnailLocal(sequenceId);

            if (!seqfile) {
                ctx.status = 404;
                ctx.body = { error: 'Image not found for sequence ID' };
                return;
            }

            ctx.type = inferMimeType(seqfile);
            await send(ctx, path.basename(seqfile), { root: path.dirname(seqfile) });
        } catch (error) {
            console.error('[server-worker] Error getting sequence thumbnail:', error);
            ctx.status = 500;
            ctx.body = { error: 'Internal server error' };
        }
    };

    router.get('/api/ezp/getimage', async (ctx) => {
        await serveGetImage(ctx, ctx.query.id as string | undefined);
    });
    router.get('/api/ezp/getimage/:sequenceId', async (ctx) => {
        await serveGetImage(ctx, ctx.params.sequenceId);
    });

    // ----------------------------------------------
    // API: GET /api/ezp/hello
    // ----------------------------------------------
    router.get('/api/ezp/hello', async (ctx) => {
        // File and FPP routes need the show folder; until it loads they answer errors.
        ctx.body = { message: 'Hello from Koa + Electron!', showLoaded: wsBroadcaster.get('showFolder') !== undefined };
    });

    // ----------------------------------------------
    // API: POST /api/ezp/shell/reload — LOOPBACK ONLY
    //
    // The `EZPlayer shell` CLI calls this after changing the password so a
    // running player picks it up without a restart.
    // ----------------------------------------------
    router.post('/api/ezp/shell/reload', async (ctx) => {
        const remote = ctx.socket.remoteAddress ?? '';
        if (!isLoopbackAddress(remote)) {
            ctx.status = 403;
            ctx.body = { error: 'this endpoint is loopback-only' };
            return;
        }
        const state = await rpc.call('remoteAccessReloadConfig');
        // Revoking should take effect on sessions already in flight, not just
        // on the next login.
        if (!state.shell) closeActiveTerminal('the remote shell was disabled');
        if (!state.files) closeFileManagerSessions('the file manager was disabled');
        ctx.body = state;
    });

    // ----------------------------------------------
    // API: GET /api/ezp/playback-item/:key — the baked song order of a loaded
    // playback item (a shuffled show's order exists only in the engine). Asked
    // for on demand by the detailed playback view; too big to ride the status.
    // ----------------------------------------------
    router.get('/api/ezp/playback-item/:key', async (ctx) => {
        try {
            const order = await rpc.call('getPlaybackItemOrder', ctx.params.key as string);
            if (!order) {
                ctx.status = 404;
                ctx.body = { error: 'No such playback item' };
                return;
            }
            ctx.body = order;
        } catch (error) {
            console.error('[server-worker] Error reading playback item:', error);
            ctx.status = 500;
            ctx.body = { error: 'Internal server error' };
        }
    });

    // ----------------------------------------------
    // API: GET /api/ezp/current-show (local cache read)
    // ----------------------------------------------
    router.get('/api/ezp/current-show', async (ctx) => {
        ctx.body = {
            showFolder: wsBroadcaster.get('showFolder'),
            sequences: wsBroadcaster.get('sequences') ?? [],
            playlists: wsBroadcaster.get('playlists') ?? [],
            schedule: wsBroadcaster.get('schedule') ?? [],
            pStatus: wsBroadcaster.get('pStatus'),
            cStatus: wsBroadcaster.get('cStatus'),
            nStatus: wsBroadcaster.get('nStatus'),
        };
    });

    // ----------------------------------------------
    // API: GET /api/ezp/playback-stats — the playback worker's latest
    // PlaybackStatistics (pushed about once a second) plus the player status.
    // Drives `EZPlayer play` / `EZPlayer stats`; 503 until the worker has
    // reported once (e.g. still starting).
    // ----------------------------------------------
    router.get('/api/ezp/playback-stats', async (ctx) => {
        const stats = wsBroadcaster.get('playbackStatistics') as PlaybackStatistics | undefined;
        if (!stats) {
            ctx.status = 503;
            ctx.body = { error: 'playback statistics not available yet' };
            return;
        }
        ctx.body = {
            stats,
            pStatus: wsBroadcaster.get('pStatus'),
            serverNow: rtcNow(),
        };
    });

    // ----------------------------------------------
    // API: GET /api/ezp/debug-show-folder - diagnostic endpoint
    // ----------------------------------------------
    router.get('/api/ezp/debug-show-folder', async (ctx) => {
        const showFolder = wsBroadcaster.get('showFolder');
        const state = wsBroadcaster.getState();
        ctx.body = {
            showFolder,
            hasShowFolder: !!showFolder,
            allStateKeys: Object.keys(state),
            state: state,
        };
    });

    // ----------------------------------------------
    // API: POST /api/ezp/player-command
    // ----------------------------------------------
    router.post('/api/ezp/player-command', async (ctx) => {
        try {
            const command = ctx.request.body as EZPlayerCommand;
            if (!command || !command.command) {
                ctx.status = 400;
                ctx.body = { error: 'Invalid command format' };
                return;
            }
            if (command.command === 'setvolume') {
                const reply = await handleSetVolume(command);
                ctx.status = reply.status;
                ctx.body = reply.body;
                return;
            }
            if (command.command === 'setbrightness') {
                const reply = await handleSetBrightness(command);
                ctx.status = reply.status;
                ctx.body = reply.body;
                return;
            }
            await rpc.call('sendPlayerCommand', command);
            ctx.body = { success: true, message: 'Command sent' };
        } catch (error) {
            console.error('[server-worker] Error processing player command:', error);
            ctx.status = 500;
            ctx.body = { error: 'Internal server error' };
        }
    });

    // ----------------------------------------------
    // API: POST /api/playlists
    // ----------------------------------------------
    router.post('/api/ezp/playlists', async (ctx) => {
        try {
            const playlists = ctx.request.body;
            if (!Array.isArray(playlists)) {
                ctx.status = 400;
                ctx.body = { error: 'Invalid playlists format. Expected array.' };
                return;
            }
            const result = await rpc.call('updatePlaylistsHandler', playlists);
            ctx.body = { success: true, playlists: result };
        } catch (error) {
            console.error('[server-worker] Error processing playlists update:', error);
            ctx.status = 500;
            ctx.body = { error: 'Internal server error' };
        }
    });

    // ----------------------------------------------
    // API: POST /api/schedules
    // ----------------------------------------------
    router.post('/api/ezp/schedules', async (ctx) => {
        try {
            const schedules = ctx.request.body;
            if (!Array.isArray(schedules)) {
                ctx.status = 400;
                ctx.body = { error: 'Invalid schedules format. Expected array.' };
                return;
            }
            const result = await rpc.call('updateScheduleHandler', schedules);
            ctx.body = { success: true, schedules: result };
        } catch (error) {
            console.error('[server-worker] Error processing schedules update:', error);
            ctx.status = 500;
            ctx.body = { error: 'Internal server error' };
        }
    });

    // ----------------------------------------------
    // API: GET/POST /api/ezp/playback-settings — the whole object
    //      GET/POST /api/ezp/playback-settings/<key>[/<sub>...] — one part of it
    // ----------------------------------------------

    /** Keys a part path may start with. Anything else is rejected, not written. */
    const SETTINGS_KEYS = new Set<keyof PlaybackSettings>([
        'audioSyncAdjust',
        'normalizeNewSongs',
        'backgroundSequence',
        'viewerControl',
        'volumeControl',
        'brightnessControl',
        'jukebox',
        'testSequenceTags',
        'sendIdleBlackFrames',
        'defaultFps',
        'sync',
        'controllerRefresh',
        'managePortSettings',
        'advanced',
        'mediaFolder',
        'useDefaultAudioOutput',
        'audioOutputs',
        'audioBuses',
        'audioListeners',
        'virtualMatrixOutputs',
    ]);
    /** The player reads these unconditionally; a part write may not remove them. */
    const REQUIRED_KEYS = new Set<string>(['viewerControl', 'volumeControl']);
    const PART_ROUTE = /^\/api\/ezp\/playback-settings\/(.+)$/;

    /** Split and vet a part path; answers the request itself when it is bad. */
    const partPath = (ctx: Koa.Context): string[] | undefined => {
        const captured = (ctx.captures as string[] | undefined)?.[0] ?? '';
        const segs = captured
            .split('/')
            .filter((s: string) => s.length > 0)
            .map((s: string) => decodeURIComponent(s));
        if (segs.length === 0 || !SETTINGS_KEYS.has(segs[0] as keyof PlaybackSettings)) {
            ctx.status = 404;
            ctx.body = { error: `Unknown playback setting '${segs[0] ?? ''}'` };
            return undefined;
        }
        if (segs.some((s) => s === '__proto__' || s === 'constructor' || s === 'prototype')) {
            ctx.status = 400;
            ctx.body = { error: 'Invalid settings path' };
            return undefined;
        }
        return segs;
    };
    const isPlainObject = (v: unknown): v is Record<string, unknown> =>
        !!v && typeof v === 'object' && !Array.isArray(v);

    router.get('/api/ezp/playback-settings', async (ctx) => {
        const settings = currentPlaybackSettings();
        if (!settings) {
            ctx.status = 503;
            ctx.body = { error: 'Playback settings not loaded yet' };
            return;
        }
        ctx.body = settings;
    });

    router.post('/api/ezp/playback-settings', async (ctx) => {
        try {
            const settings = ctx.request.body;
            if (!isPlainObject(settings)) {
                ctx.status = 400;
                ctx.body = { error: 'Invalid playback settings format. Expected object.' };
                return;
            }
            await applyPlaybackSettings(settings as unknown as PlaybackSettings);
            ctx.body = { success: true };
        } catch (error) {
            console.error('[server-worker] Error processing playback settings update:', error);
            ctx.status = 500;
            ctx.body = { error: 'Internal server error' };
        }
    });

    // One part, addressed by its path in the object (`sync/multisync`,
    // `volumeControl/defaultVolume`). GET answers 404 while it is unset.
    router.get(PART_ROUTE, async (ctx) => {
        const settings = currentPlaybackSettings();
        if (!settings) {
            ctx.status = 503;
            ctx.body = { error: 'Playback settings not loaded yet' };
            return;
        }
        const segs = partPath(ctx);
        if (!segs) return;
        let cur: unknown = settings;
        for (const s of segs) {
            if (!isPlainObject(cur) || !(s in cur)) {
                ctx.status = 404;
                ctx.body = { error: `Playback setting '${segs.join('/')}' is not set` };
                return;
            }
            cur = cur[s];
        }
        ctx.body = cur === undefined ? null : cur;
    });

    // POST replaces just that part — any JSON value, `null` to unset an optional
    // one — and leaves the rest of the settings as they are. Missing parents
    // are created, so `sync/multisync` works before `sync` exists.
    router.post(PART_ROUTE, async (ctx) => {
        try {
            const settings = currentPlaybackSettings();
            if (!settings) {
                ctx.status = 503;
                ctx.body = { error: 'Playback settings not loaded yet; POST the whole object first' };
                return;
            }
            const segs = partPath(ctx);
            if (!segs) return;
            const value = ctx.request.body;
            if (value === undefined) {
                ctx.status = 400;
                ctx.body = { error: 'Expected a JSON body' };
                return;
            }
            if (value === null && segs.length === 1 && REQUIRED_KEYS.has(segs[0])) {
                ctx.status = 400;
                ctx.body = { error: `'${segs[0]}' is required and cannot be unset` };
                return;
            }
            // Copy the spine so the cached object is never mutated in place.
            const next = { ...settings } as Record<string, unknown>;
            let cur = next;
            for (const s of segs.slice(0, -1)) {
                const child = cur[s];
                if (child !== undefined && !isPlainObject(child)) {
                    ctx.status = 400;
                    ctx.body = { error: `'${s}' is not an object; set it whole instead` };
                    return;
                }
                cur[s] = { ...(child ?? {}) };
                cur = cur[s] as Record<string, unknown>;
            }
            const leaf = segs[segs.length - 1];
            if (value === null) delete cur[leaf];
            else cur[leaf] = value;
            await applyPlaybackSettings(next as unknown as PlaybackSettings);
            ctx.body = { success: true };
        } catch (error) {
            console.error('[server-worker] Error processing playback settings part update:', error);
            ctx.status = 500;
            ctx.body = { error: 'Internal server error' };
        }
    });

    // ----------------------------------------------
    // API: GET  /api/ezp/volume — default, windows and live level per output
    //      POST /api/ezp/volume { volume, target? } — set the default(s)
    //      GET/POST /api/ezp/volume/:target/schedule — one output's windows
    // Outputs are addressed by id (`default`, or an AudioOutputConfig id),
    // which the part-path route cannot do for the audioOutputs array.
    // ----------------------------------------------
    const settingsOr503 = (ctx: Koa.Context): PlaybackSettings | undefined => {
        const settings = currentPlaybackSettings();
        if (!settings) {
            ctx.status = 503;
            ctx.body = { error: 'Playback settings not loaded yet' };
        }
        return settings;
    };

    router.get('/api/ezp/volume', (ctx) => {
        const settings = settingsOr503(ctx);
        if (settings) ctx.body = describeVolume(settings, currentPStatus());
    });

    router.post('/api/ezp/volume', async (ctx) => {
        const settings = settingsOr503(ctx);
        if (!settings) return;
        try {
            const body = ctx.request.body as { volume?: unknown; target?: unknown } | undefined;
            const target = typeof body?.target === 'string' ? body.target : undefined;
            const r = setDefaultVolume(settings, body?.volume, target);
            if (!r.ok) {
                ctx.status = r.status;
                ctx.body = { error: r.error };
                return;
            }
            await applyPlaybackSettings(r.settings);
            ctx.body = volumeReply(r.settings);
        } catch (error) {
            console.error('[server-worker] Error setting default volume:', error);
            ctx.status = 500;
            ctx.body = { error: 'Internal server error' };
        }
    });

    router.get('/api/ezp/volume/:target/schedule', (ctx) => {
        const settings = settingsOr503(ctx);
        if (!settings) return;
        const target = describeVolume(settings).targets.find((t) => t.id === ctx.params.target);
        if (!target) {
            ctx.status = 404;
            ctx.body = { error: `Unknown volume target '${ctx.params.target}'` };
            return;
        }
        ctx.body = target.schedule;
    });

    router.post('/api/ezp/volume/:target/schedule', async (ctx) => {
        const settings = settingsOr503(ctx);
        if (!settings) return;
        try {
            const r = replaceVolumeSchedule(settings, String(ctx.params.target), ctx.request.body);
            if (!r.ok) {
                ctx.status = r.status;
                ctx.body = { error: r.error };
                return;
            }
            await applyPlaybackSettings(r.settings);
            ctx.body = volumeReply(r.settings);
        } catch (error) {
            console.error('[server-worker] Error replacing volume schedule:', error);
            ctx.status = 500;
            ctx.body = { error: 'Internal server error' };
        }
    });

    // ----------------------------------------------
    // API: GET  /api/ezp/brightness — defaults, windows and live values
    //      POST /api/ezp/brightness { brightness?, colorTemperature? } — set the defaults
    //      GET/POST /api/ezp/brightness/schedule — the windows
    // One control for the whole display, so no target id.
    // ----------------------------------------------
    router.get('/api/ezp/brightness', (ctx) => {
        const settings = settingsOr503(ctx);
        if (settings) ctx.body = describeBrightness(settings, currentPStatus());
    });

    router.post('/api/ezp/brightness', async (ctx) => {
        const settings = settingsOr503(ctx);
        if (!settings) return;
        try {
            const body = ctx.request.body as { brightness?: unknown; colorTemperature?: unknown } | undefined;
            const r = setDefaultBrightness(settings, body?.brightness, body?.colorTemperature);
            if (!r.ok) {
                ctx.status = r.status;
                ctx.body = { error: r.error };
                return;
            }
            await applyPlaybackSettings(r.settings);
            ctx.body = brightnessReply(r.settings);
        } catch (error) {
            console.error('[server-worker] Error setting default brightness:', error);
            ctx.status = 500;
            ctx.body = { error: 'Internal server error' };
        }
    });

    router.get('/api/ezp/brightness/schedule', (ctx) => {
        const settings = settingsOr503(ctx);
        if (settings) ctx.body = describeBrightness(settings).schedule;
    });

    router.post('/api/ezp/brightness/schedule', async (ctx) => {
        const settings = settingsOr503(ctx);
        if (!settings) return;
        try {
            const r = replaceBrightnessSchedule(settings, ctx.request.body);
            if (!r.ok) {
                ctx.status = r.status;
                ctx.body = { error: r.error };
                return;
            }
            await applyPlaybackSettings(r.settings);
            ctx.body = brightnessReply(r.settings);
        } catch (error) {
            console.error('[server-worker] Error replacing brightness schedule:', error);
            ctx.status = 500;
            ctx.body = { error: 'Internal server error' };
        }
    });

    // ----------------------------------------------
    // API: GET /api/ezp/model-coordinates - get model coordinates for 3D preview (local cache)
    // ----------------------------------------------
    router.get('/api/ezp/model-coordinates', async (ctx) => {
        ctx.body = cachedModelCoordinates3D;
    });

    // ----------------------------------------------
    // API: GET /api/ezp/model-coordinates-2d - get 2D model coordinates for 2D preview (local cache)
    // ----------------------------------------------
    router.get('/api/ezp/model-coordinates-2d', async (ctx) => {
        ctx.body = cachedModelCoordinates2D;
    });

    // ----------------------------------------------
    // API: GET /api/ezp/view-objects - get view objects (meshes) from XML (local cache)
    // ----------------------------------------------
    router.get('/api/ezp/view-objects', async (ctx) => {
        ctx.body = cachedViewObjects;
    });

    // ----------------------------------------------
    // API: GET /api/ezp/layout-settings - get layout settings (background image, preview size) from XML
    // ----------------------------------------------
    router.get('/api/ezp/layout-settings', async (ctx) => {
        ctx.body = cachedLayoutSettings;
    });

    // ----------------------------------------------
    // API: GET /api/ezp/moving-heads - get DMX moving head fixture definitions from XML
    // ----------------------------------------------
    router.get('/api/ezp/moving-heads', async (ctx) => {
        ctx.body = cachedMovingHeads;
    });

    // ----------------------------------------------
    // API: GET /api/ezp/show-file - serve files for OBJ/MTL/textures used by 3D viewer
    // Only accepts show-folder-relative paths (no absolute paths).
    // ----------------------------------------------
    router.get('/api/ezp/show-file', async (ctx) => {
        const filePath = ctx.query.path as string;
        const showFolder = wsBroadcaster.get('showFolder') as string | undefined;

        if (!showFolder) {
            ctx.status = 400;
            ctx.body = { error: 'Show folder not set' };
            return;
        }

        if (!filePath) {
            ctx.status = 400;
            ctx.body = { error: 'File path is required' };
            return;
        }

        // Reject absolute paths (drive letters or leading slash)
        if (path.isAbsolute(filePath) || /^[a-zA-Z]:[\\/]/.test(filePath)) {
            ctx.status = 400;
            ctx.body = { error: 'Absolute paths are not allowed — use show-folder-relative paths' };
            return;
        }

        // Reject path-traversal attempts
        const segments = filePath.replace(/\\/g, '/').split('/');
        if (segments.some((s) => s === '..')) {
            ctx.status = 403;
            ctx.body = { error: 'Path traversal not allowed' };
            return;
        }

        // Security: only serve a limited set of file types used by the 3D viewer.
        const allowedExt = new Set(['.obj', '.mtl', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tga', '.dds']);
        const ext = path.extname(filePath).toLowerCase();
        if (!allowedExt.has(ext)) {
            ctx.status = 403;
            ctx.body = { error: `File type not allowed: ${ext || '<none>'}` };
            return;
        }

        try {
            const resolvedShowFolder = path.resolve(showFolder);
            const resolvedPath = path.resolve(resolvedShowFolder, filePath);

            // Defense-in-depth: verify resolved path is still within show folder
            if (
                !resolvedPath.toLowerCase().startsWith(resolvedShowFolder.toLowerCase() + path.sep) &&
                resolvedPath.toLowerCase() !== resolvedShowFolder.toLowerCase()
            ) {
                ctx.status = 403;
                ctx.body = { error: 'Resolved path outside show folder' };
                return;
            }

            if (!(await exists(resolvedPath))) {
                ctx.status = 404;
                ctx.body = { error: 'File not found' };
                return;
            }

            ctx.type = inferMimeType(resolvedPath);
            await send(ctx, path.basename(resolvedPath), { root: path.dirname(resolvedPath) });
        } catch (error) {
            console.error('[server-worker] Error serving show file:', error);
            ctx.status = 500;
            ctx.body = { error: 'Internal server error' };
        }
    });

    // ----------------------------------------------
    // API: GET /api/ezp/frames - binary frame data for 3D viewer
    // ----------------------------------------------
    const frameBufferPool = new BufferPool();

    // ----------------------------------------------
    // Overlay leases: an external producer paints a model (or the whole
    // display) through a lease; payloads arrive over UDP (see overlaytypes.ts
    // and epp Overlays.ts) or as a raw PUT for simple clients.
    // ----------------------------------------------
    const overlayCall = async (ctx: Koa.Context, cmd: OverlayCommand) => {
        try {
            const res = await rpc.call('overlayCommand', cmd);
            if (!res.ok) {
                // Not up yet (player starting) is a 503; a model another exclusive lease holds is a 409; a bad request is a 400.
                ctx.status = res.error === 'player not running' ? 503 : res.code === 'conflict' ? 409 : 400;
                ctx.body = res;
                return;
            }
            ctx.body = res;
        } catch (error) {
            console.error('[server-worker] overlay command failed:', error);
            ctx.status = 500;
            ctx.body = { ok: false, error: 'Internal server error' };
        }
    };
    const overlayId = (ctx: Koa.Context) => Number(ctx.params.id);
    const overlayToken = (ctx: Koa.Context) => Number(ctx.query.token ?? ctx.get('x-ezp-token') ?? 0);
    // Models only by default; detail=submodels adds submodels, detail=nodes adds per-node coordinates.
    router.get('/api/ezp/overlays/targets', (ctx) => {
        const detail = ctx.query.detail === 'submodels' || ctx.query.detail === 'nodes' ? ctx.query.detail : undefined;
        const model = typeof ctx.query.model === 'string' && ctx.query.model ? ctx.query.model : undefined;
        return overlayCall(ctx, { op: 'targets', model, detail, groups: ctx.query.groups === '1' });
    });
    router.get('/api/ezp/overlays', (ctx) => overlayCall(ctx, { op: 'list' }));
    router.post('/api/ezp/overlays', (ctx) => {
        // An app that sends its token holds the lease under its instance title; nobody can claim one in the body.
        const { owner: _claimed, ...request } = (ctx.request.body ?? {}) as OverlayLeaseRequest;
        const owner = appsRuntime.ownerOf(ctx.get('x-ezp-app-token') || undefined);
        return overlayCall(ctx, { op: 'open', request: owner ? { ...request, owner } : request });
    });
    router.delete('/api/ezp/overlays/:id', (ctx) =>
        overlayCall(ctx, { op: 'close', id: overlayId(ctx), token: overlayToken(ctx) }),
    );
    router.post('/api/ezp/overlays/:id/keepalive', (ctx) =>
        overlayCall(ctx, { op: 'keepalive', id: overlayId(ctx), token: overlayToken(ctx) }),
    );
    router.put('/api/ezp/overlays/:id/frame', async (ctx) => {
        const raw = await getRawBody(ctx.req, { limit: '16mb' });
        const seq = Number(ctx.query.seq ?? Date.now() & 0x7fffffff);
        await overlayCall(ctx, {
            op: 'frame',
            id: overlayId(ctx),
            token: overlayToken(ctx),
            seq,
            data: new Uint8Array(raw),
        });
    });

    // ----------------------------------------------
    // Audio injection: an external producer streams PCM or plays uploaded
    // clips into a named bus through a lease (see audiobus.ts). Buses beyond
    // the built-in two are kept in playback settings.
    // ----------------------------------------------
    const audioCall = async (ctx: Koa.Context, cmd: AudioCommand) => {
        try {
            const res = await rpc.call('audioCommand', cmd);
            if (!res.ok) {
                ctx.status = res.error === 'player not running' ? 503 : /^unknown lease/.test(res.error) ? 404 : 400;
            }
            ctx.body = res;
        } catch (error) {
            console.error('[server-worker] audio command failed:', error);
            ctx.status = 500;
            ctx.body = { ok: false, error: 'Internal server error' };
        }
    };
    const audioRef = (ctx: Koa.Context) => ({
        id: Number(ctx.params.id),
        token: Number(ctx.query.token ?? ctx.get('x-ezp-token') ?? 0),
    });
    const optionalNumber = (v: unknown) => (v === undefined || v === '' ? undefined : Number(v));
    const audioBody = (ctx: Koa.Context) => (ctx.request.body ?? {}) as Record<string, unknown>;

    router.get('/api/ezp/audio/buses', (ctx) => audioCall(ctx, { op: 'buses' }));
    const refuse = (ctx: Koa.Context, status: number, error: string) => {
        ctx.status = status;
        ctx.body = { ok: false, error };
        return false;
    };
    const busesFull = `the player has all ${MAX_AUDIO_BUSES} of its audio buses; remove one first`;

    router.post('/api/ezp/audio/buses', async (ctx) => {
        const r = cleanAudioBus(ctx.request.body);
        if (!r.ok) return void refuse(ctx, 400, r.error);
        const stored = await audioSettingsTurn(async () => {
            const settings = settingsOr503(ctx);
            if (!settings) return false;
            if (audioBusesFull(settings, r.bus.name)) return refuse(ctx, 400, busesFull);
            await applyPlaybackSettings(upsertAudioBus(settings, r.bus));
            return true;
        });
        if (stored) await audioCall(ctx, { op: 'buses' });
    });
    router.delete('/api/ezp/audio/buses/:name', async (ctx) => {
        const name = String(ctx.params.name);
        const removed = await audioSettingsTurn(async () => {
            const settings = settingsOr503(ctx);
            if (!settings) return false;
            const buses = resolveAudioBuses(settings);
            const bus = buses.find((b) => b.name === name);
            const stored = Array.isArray(settings.audioBuses) && settings.audioBuses.some((b) => b?.name === name);
            if (!stored)
                return refuse(ctx, bus ? 400 : 404, bus ? `${name} is built in` : `no audio bus named ${name}`);
            await applyPlaybackSettings(removeAudioBus(settings, name));
            return true;
        });
        if (removed) await audioCall(ctx, { op: 'buses' });
    });

    router.get('/api/ezp/audio/listeners', (ctx) => {
        ctx.body = { ok: true, listeners: audioListenerStatus() };
    });
    router.delete('/api/ezp/audio/listeners/:name', async (ctx) => {
        const name = String(ctx.params.name);
        const removed = await audioSettingsTurn(async () => {
            const settings = settingsOr503(ctx);
            if (!settings) return false;
            if (!audioListenerStatus().some((l) => l.name === name)) {
                return refuse(ctx, 404, `no audio listener named ${name}`);
            }
            await applyPlaybackSettings(removeAudioListener(settings, name));
            return true;
        });
        if (removed) ctx.body = { ok: true, listeners: audioListenerStatus() };
    });

    router.get('/api/ezp/audio/leases', (ctx) => audioCall(ctx, { op: 'list' }));
    router.post('/api/ezp/audio/leases', async (ctx) => {
        // As with overlays: an app's token puts its instance on the lease; nobody can claim one in the body.
        const { owner: _claimed, ...claimed } = audioBody(ctx) as AudioLeaseRequest;
        const owner = appsRuntime.ownerOf(ctx.get('x-ezp-app-token') || undefined);
        const request: AudioLeaseRequest = owner ? { ...claimed, owner } : claimed;
        // A lease on a bus nobody has defined registers it, so it shows in settings.
        let newBus: AudioBusConfig | undefined;
        const ready = await audioSettingsTurn(async () => {
            const settings = currentPlaybackSettings();
            const bus = request.bus;
            if (bus === undefined || !settings || resolveAudioBuses(settings).some((b) => b.name === bus)) return true;
            const r = cleanAudioBus({ name: bus });
            if (!r.ok) return refuse(ctx, 400, `bus ${r.error}`);
            if (audioBusesFull(settings, r.bus.name)) return refuse(ctx, 400, busesFull);
            newBus = r.bus;
            await applyPlaybackSettings(upsertAudioBus(settings, newBus));
            return true;
        });
        if (ready) await audioCall(ctx, { op: 'open', request, newBus });
    });
    router.delete('/api/ezp/audio/leases/:id', (ctx) => audioCall(ctx, { op: 'close', ...audioRef(ctx) }));
    router.post('/api/ezp/audio/leases/:id/keepalive', (ctx) => audioCall(ctx, { op: 'keepalive', ...audioRef(ctx) }));
    router.post('/api/ezp/audio/leases/:id/gain', (ctx) =>
        audioCall(ctx, { op: 'gain', ...audioRef(ctx), gain: Number(audioBody(ctx).gain) }),
    );
    router.put('/api/ezp/audio/leases/:id/stream', async (ctx) => {
        const raw = await getRawBody(ctx.req, { limit: '8mb' });
        await audioCall(ctx, {
            op: 'stream',
            ...audioRef(ctx),
            data: new Uint8Array(raw),
            at: optionalNumber(ctx.query.at),
            seq: optionalNumber(ctx.query.seq),
        });
    });
    router.put('/api/ezp/audio/leases/:id/clips/:name', async (ctx) => {
        const raw = await getRawBody(ctx.req, { limit: '64mb' });
        await audioCall(ctx, {
            op: 'clip',
            ...audioRef(ctx),
            name: String(ctx.params.name),
            data: new Uint8Array(raw),
        });
    });
    router.delete('/api/ezp/audio/leases/:id/clips/:name', (ctx) =>
        audioCall(ctx, { op: 'unclip', ...audioRef(ctx), name: String(ctx.params.name) }),
    );
    router.post('/api/ezp/audio/leases/:id/play', (ctx) => {
        const b = audioBody(ctx);
        return audioCall(ctx, {
            op: 'play',
            ...audioRef(ctx),
            request: {
                clip: String(b.clip ?? ''),
                at: optionalNumber(b.at),
                gain: optionalNumber(b.gain),
                loop: b.loop === true,
            },
        });
    });
    router.post('/api/ezp/audio/leases/:id/stop', (ctx) => {
        const b = audioBody(ctx);
        return audioCall(ctx, {
            op: 'stop',
            ...audioRef(ctx),
            voice: optionalNumber(b.voice),
            fadeMs: optionalNumber(b.fadeMs),
        });
    });

    // ----------------------------------------------
    // Canonical frame pool: RGB per node in layout order. The manifest says
    // which nodes belong to which model; /pool/model/:name serves one model's
    // run (row-major for grids) for virtual matrix outputs and other viewers.
    // ----------------------------------------------
    router.get('/api/ezp/pool/manifest', (ctx) => {
        if (!curPoolManifest) {
            ctx.status = 204;
            return;
        }
        ctx.set('Cache-Control', 'no-store');
        ctx.body = curPoolManifest;
    });
    // Binary: u16 width, u16 height, u32 seq, u8 stride, u8 flags (bit0: rows bottom-first), u16 reserved, then pixels.
    // ?after=SEQ answers 204 when nothing is newer; with &wait=MS it first waits that long for a newer frame.
    router.get('/api/ezp/pool/model/:name', async (ctx) => {
        ctx.set('Access-Control-Allow-Origin', '*');
        ctx.set('Cache-Control', 'no-store');
        const after = Number(ctx.query.after ?? -1);
        const wait = Math.min(MATRIX_MAX_WAIT_MS, Math.max(0, Number(ctx.query.wait) || 0));
        if (wait > 0 && curPixelPool && curPixelPool.latestSeq() === after) await curPixelPool.waitForSeq(after, wait);
        // Read these after the wait: a layout change replaces both.
        const pool = curPixelPool;
        const manifest = curPoolManifest;
        if (!pool || !manifest) {
            ctx.status = 204;
            return;
        }
        // Exact name first; a hand-typed URL may get the case wrong.
        const wanted = String(ctx.params.name);
        const lower = wanted.toLowerCase();
        const m =
            manifest.models.find((x) => x.name === wanted) ??
            manifest.models.find((x) => x.name.toLowerCase() === lower);
        if (!m || m.nodeStart < 0) {
            ctx.status = 404;
            ctx.body = { error: 'no such pixel model' };
            return;
        }
        // The layout's own spelling of the name, for the page's title.
        ctx.set('X-EZP-Model', encodeURIComponent(m.name));
        ctx.set('Access-Control-Expose-Headers', 'X-EZP-Model');
        const one = (v: unknown) => (typeof v === 'string' && v !== '' ? v.slice(0, 64) : undefined);
        const painted = Number(ctx.query.painted);
        const note = (served: boolean) =>
            matrixReaders.note({
                model: m.name,
                client: one(ctx.query.client),
                output: one(ctx.query.out),
                ip: ctx.ip,
                seq: pool.latestSeq(),
                served,
                painted: Number.isFinite(painted) && ctx.query.painted !== undefined ? painted : undefined,
            });
        const f = pool.acquireLatest();
        if (!f) {
            note(false);
            ctx.status = 204;
            return;
        }
        try {
            if (f.seq === after) {
                note(false);
                ctx.status = 204;
                return;
            }
            const stride = pool.pixelStride;
            const w = m.grid?.width ?? m.nodeCount;
            const h = m.grid?.height ?? 1;
            const bytes = m.nodeCount * stride;
            const out = frameBufferPool.get(12 + bytes);
            out.writeUInt16LE(w, 0);
            out.writeUInt16LE(h, 2);
            out.writeUInt32LE(f.seq >>> 0, 4);
            out.writeUInt8(stride, 8);
            out.writeUInt8(1, 9);
            out.writeUInt16LE(0, 10);
            out.set(f.bytes.subarray(m.nodeStart * stride, m.nodeStart * stride + bytes), 12);
            ctx.res.on('finish', () => frameBufferPool.release(out));
            ctx.type = 'application/octet-stream';
            ctx.body = out.subarray(0, 12 + bytes);
            note(true);
        } finally {
            pool.release(f.slot);
        }
    });
    // Who is reading model pixels and how fast, plus where other computers can reach the /matrix page.
    router.get('/api/ezp/matrix/status', (ctx) => {
        ctx.set('Access-Control-Allow-Origin', '*');
        ctx.set('Cache-Control', 'no-store');
        ctx.body = virtualMatrixStatus(ctx.URL.port);
    });
    router.get('/api/ezp/displays', async (ctx) => {
        try {
            ctx.body = { displays: await rpc.call('listDisplays') };
        } catch (e) {
            ctx.status = 500;
            ctx.body = { error: (e as Error).message };
        }
    });
    router.get('/matrix', (ctx) => {
        ctx.type = 'text/html';
        ctx.body = MATRIX_PAGE_HTML;
    });

    router.get('/api/ezp/frames', async (ctx) => {
        // CORS headers for Electron renderer (file:// origin)
        ctx.set('Access-Control-Allow-Origin', '*');
        ctx.set('Access-Control-Allow-Methods', 'GET, OPTIONS');

        // No buffer available yet
        if (!curFrameBuffer) {
            ctx.status = 204;
            return;
        }

        // Recreate reader, for now
        const frameReader = new LatestFrameRingBuffer({
            buffer: curFrameBuffer,
            frameSize: 0, // Will be read from header
            slotCount: 0, // Will be read from header
            isWriter: false,
        });

        // Read latest frame
        const result = frameReader?.tryReadLatest();
        if (!result) {
            ctx.status = 204;
            return;
        }

        if (!result.bytes) {
            console.error('[server-worker] WFT HAPPENED TO THE ADTA BYTES');
            ctx.status = 500;
            return;
        }

        // Get a recycled buffer for header + frame data
        const totalSize = 8 + result.frameSizeBytes;
        const responseBuffer = frameBufferPool.get(totalSize);

        // Write header: frameSize (uint32 LE) + seq (uint32 LE)
        responseBuffer.writeUInt32LE(result.frameSizeBytes, 0);
        responseBuffer.writeUInt32LE(result.seq, 4);

        // Copy frame data from SharedArrayBuffer into response buffer
        responseBuffer.set(result.bytes, 8);

        // Release buffer back to pool when response finishes
        ctx.res.on('finish', () => {
            frameBufferPool.release(responseBuffer);
        });

        ctx.set('Cache-Control', 'no-store');
        ctx.type = 'application/octet-stream';
        // Use subarray to return only the used portion (pool may give larger buffer)
        ctx.body = responseBuffer.subarray(0, totalSize);
    });

    // ----------------------------------------------
    // API: GET /api/ezp/frames-zstd - ZSTD-compressed binary frame data for 3D viewer
    // Wire format: [frameSize u32 LE][seq u32 LE][zstd-compressed frame bytes]
    // ----------------------------------------------
    router.get('/api/ezp/frames-zstd', async (ctx) => {
        ctx.set('Access-Control-Allow-Origin', '*');
        ctx.set('Access-Control-Allow-Methods', 'GET, OPTIONS');

        if (!curFrameBuffer) {
            ctx.status = 204;
            return;
        }

        // Fall back to uncompressed if codec not yet initialized
        if (!zstdSimple) {
            ctx.status = 503;
            ctx.body = 'ZSTD codec not yet initialized';
            return;
        }

        const frameReader = new LatestFrameRingBuffer({
            buffer: curFrameBuffer,
            frameSize: 0,
            slotCount: 0,
            isWriter: false,
        });

        const result = frameReader?.tryReadLatest();
        if (!result) {
            ctx.status = 204;
            return;
        }

        if (!result.bytes) {
            ctx.status = 500;
            return;
        }

        // Compress frame data at level 1 (fastest)
        const compressed = zstdSimple.compress(result.bytes, 1) as Uint8Array;

        // Build response: 8-byte header (uncompressed frameSize + seq) + compressed payload
        const totalSize = 8 + compressed.byteLength;
        const responseBuffer = frameBufferPool.get(totalSize);

        // Write header: frameSize (uint32 LE) = uncompressed size, seq (uint32 LE)
        responseBuffer.writeUInt32LE(result.frameSizeBytes, 0);
        responseBuffer.writeUInt32LE(result.seq, 4);

        // Copy compressed data after header
        responseBuffer.set(compressed, 8);

        ctx.res.on('finish', () => {
            frameBufferPool.release(responseBuffer);
        });

        ctx.set('Cache-Control', 'no-store');
        ctx.type = 'application/octet-stream';
        ctx.body = responseBuffer.subarray(0, totalSize);
    });

    // ----------------------------------------------
    // API: GET /api/ezp/time - server Date.now() for client clock-offset estimation
    // Client measures RTT and computes offset = serverTime - clientTime + RTT/2
    // ----------------------------------------------
    // The latest analysis frames for pollers; polling keeps the analyzer running a while.
    router.get('/api/ezp/audio/analysis', (ctx) => {
        ctx.set('Access-Control-Allow-Origin', '*');
        ctx.set('Cache-Control', 'no-store');
        analysisPollUntil = Date.now() + ANALYSIS_POLL_LINGER_MS;
        ensureAnalysisPump();
        ctx.body = { serverNow: rtcNow(), frames: analysisRecent };
    });

    router.get('/api/ezp/time', async (ctx) => {
        ctx.set('Access-Control-Allow-Origin', '*');
        ctx.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
        ctx.set('Cache-Control', 'no-store');
        ctx.body = { now: rtcNow(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
    });

    // Scene object reads (viewer feed, asset bytes); writes are web-app-only below.
    registerSceneReadRoutes(router, sceneObjects);

    webApp.use(router.routes());
    webApp.use(router.allowedMethods());

    // Scan + controllers APIs (and FPP-compat GET /api/proxies) — their OWN
    // router, mounted on the web app ONLY, never the kiosk: scans probe the
    // LAN, controller commands mutate state/devices, and /api/proxies pairs
    // with the web-only /proxy/ bridge.
    const scanRouter = new Router();
    const controllerCommandRpc = (
        command: Parameters<ServerWorkerRPCAPI['controllerCommand']>[0],
        origin: Parameters<ServerWorkerRPCAPI['controllerCommand']>[1],
    ) => rpc.call('controllerCommand', command, origin);
    registerScanApiRoutes(scanRouter, {
        controllerCommand: controllerCommandRpc,
    });
    registerControllersApiRoutes(scanRouter, {
        controllerCommand: controllerCommandRpc,
        // State reads come from the worker's cached `controllerops` broadcast.
        getControllerOpsState: () =>
            (wsBroadcaster.get('controllerops') as ControllerOpsState | undefined) ?? {
                interfaces: [],
                devices: {},
                operations: {},
                known: [],
                networkPolicies: [],
            },
        isIpAllowed: proxyTargetAllowed,
    });
    // Scene object writes change what every viewer sees, so not on the kiosk.
    registerSceneWriteRoutes(scanRouter, sceneObjects);
    // Player apps: owner commands, instance events/status/documents, show inputs. Web app only.
    registerAppsRoutes(scanRouter, appsRuntime, appsDeps);
    // Test + Tweak: the show's tweak document (per-model output trims, wiring
    // overrides, test groups, saved patterns) and the running test pattern.
    // Web app only: these change what the lights do.
    const testTweakCall = async (ctx: Koa.Context, cmd: TestTweakCommand) => {
        try {
            const res = await rpc.call('testTweakCommand', cmd);
            // Not up yet (player starting) is a 503; a bad request is a 400.
            if (!res.ok) ctx.status = res.error === 'player not running' ? 503 : 400;
            ctx.body = res;
        } catch (error) {
            console.error('[server-worker] test+tweak command failed:', error);
            ctx.status = 500;
            ctx.body = { ok: false, error: 'Internal server error' };
        }
    };
    // ?xlgroups=1 adds the show's xLights model groups, flattened to models and submodels.
    scanRouter.get('/api/ezp/testtweak', (ctx) =>
        testTweakCall(ctx, { op: 'get', ...(ctx.query.xlgroups === '1' ? { xlGroups: true } : {}) }),
    );
    scanRouter.put('/api/ezp/testtweak/doc', (ctx) => testTweakCall(ctx, { op: 'setDoc', doc: ctx.request.body }));
    scanRouter.post('/api/ezp/testtweak/test', (ctx) => testTweakCall(ctx, { op: 'start', test: ctx.request.body }));
    scanRouter.delete('/api/ezp/testtweak/test', (ctx) => testTweakCall(ctx, { op: 'stop' }));

    // Support zip; web app only, like the routes above. ?level= picks what it holds.
    scanRouter.get('/api/ezp/support/logs.zip', async (ctx) => {
        const level = ctx.query.level ?? 'logs';
        if (!isSupportBundleLevel(level)) {
            ctx.status = 400;
            ctx.body = 'level must be logs, setup, or layout';
            return;
        }
        const { name, data } = await rpc.call('buildSupportBundle', level);
        ctx.set('Content-Disposition', `attachment; filename="${name}"`);
        ctx.type = 'application/zip';
        ctx.body = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    });
    webApp.use(scanRouter.routes());
    webApp.use(scanRouter.allowedMethods());

    // ----------------------------
    // Local mode uses /assets and optional frontend dev-server proxy
    // ----------------------------
    if (process.env.APP_MODE === 'local') {
        console.log('[server-worker] Local mode enabled. Serving /assets from local assets folder.');
        webApp.use(async (ctx, next) => {
            ctx.set('Access-Control-Allow-Origin', '*');
            ctx.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
            ctx.set('Access-Control-Allow-Headers', 'Content-Type');
            if (ctx.method === 'OPTIONS') {
                ctx.status = 204;
                return;
            }
            await next();
        });
    }

    // Determine static path for React web app
    let staticPath: string;
    if (config.staticPath) {
        staticPath = config.staticPath;
    } else {
        const __filename = fileURLToPath(import.meta.url);
        const __dirname = path.dirname(__filename);
        const possiblePaths = [
            path.join(process.cwd(), 'apps/ezplayer-ui-embedded/dist'),
            path.join(__dirname, '../../ezplayer-ui-embedded/dist'),
            path.join(__dirname, '../ezplayer-ui-embedded/dist'),
        ];

        staticPath = '';
        for (const possiblePath of possiblePaths) {
            if (await exists(possiblePath)) {
                staticPath = possiblePath;
                break;
            }
        }

        if (!staticPath) {
            console.warn(
                `[server-worker] React build not found! Please run: pnpm --filter @ezplayer/ui-embedded build:web`,
            );
            staticPath = possiblePaths[0];
        }
    }

    const indexPath = config.indexPath || path.join(staticPath, 'index.html');

    // Create HTTP server
    const httpServer = createServer(webApp.callback());

    // Static file serving middleware
    webApp.use(
        serve(staticPath, {
            index: false,
        }),
    );

    // JavaScript MIME type middleware
    webApp.use(async (ctx, next) => {
        await next();
        if ((ctx.path.endsWith('.js') || ctx.path.endsWith('.mjs')) && ctx.status === 200) {
            ctx.type = 'application/javascript; charset=utf-8';
        }
    });

    // Fallback to index.html for SPA routing
    webApp.use(async (ctx) => {
        if (ctx.path.startsWith('/api/') || ctx.path.startsWith('/assets/')) {
            return;
        }

        if (await exists(indexPath)) {
            ctx.type = 'text/html';
            ctx.body = fs.readFileSync(indexPath, 'utf-8');
        } else {
            ctx.status = 404;
            ctx.body = 'React app not built. Please run: cd apps/ezplayer-ui-embedded && pnpm build:web';
        }
    });

    let boundPort: number;
    try {
        boundPort = await listenWithFallback(httpServer, port, 10, 'Koa');
    } catch (err) {
        console.error('[server-worker] HTTP server bind failed:', err);
        parentPort!.postMessage({
            type: 'status',
            status: 'error',
            port,
            portSource,
        } satisfies ServerWorkerToMainMessage);
        return;
    }
    boundWebPort = boundPort;
    console.log(`[server-worker] Koa server running at http://localhost:${boundPort}`);
    console.log(`[server-worker] WebSocket server available at ws://localhost:${boundPort}/ws`);
    // Reused below so the post-kiosk status re-asserts the actual web port + source.
    const webPortSource = boundPort === port ? portSource : `${portSource} (fallback from ${port})`;
    parentPort!.postMessage({
        type: 'status',
        status: 'listening',
        port: boundPort,
        portSource: webPortSource,
    } satisfies ServerWorkerToMainMessage);

    httpServer.on('error', (err) => {
        console.error('[server-worker] HTTP server error:', err);
        parentPort!.postMessage({
            type: 'status',
            status: 'error',
            port: boundPort,
            portSource,
        } satisfies ServerWorkerToMainMessage);
    });

    httpServer.on('close', () => {
        parentPort!.postMessage({
            type: 'status',
            status: 'stopped',
            port: boundPort,
            portSource,
        } satisfies ServerWorkerToMainMessage);
    });

    // Attach WebSocket proxy for /proxy/ paths (before main WSS)
    attachWebSocketProxy(httpServer, proxyTargetAllowed);

    // Route `/ws` upgrades ourselves: ws's `{ server, path }` option 400s
    // every non-`/ws` upgrade, killing the `/proxy/<ip>/…` WebSockets that
    // attachWebSocketProxy handles. Ignoring non-`/ws` upgrades here lets
    // both upgrade handlers coexist.
    const attachWsPath = (server: ReturnType<typeof createServer>, target: WebSocketServer): void => {
        server.on('upgrade', (req, socket, head) => {
            const pathname = (req.url ?? '').split('?')[0];
            if (pathname !== '/ws') return; // leave for attachWebSocketProxy / others
            target.handleUpgrade(req, socket, head, (ws) => target.emit('connection', ws, req));
        });
    };

    // Create WebSocket server
    const wss = new WebSocketServer({ noServer: true });
    attachWsPath(httpServer, wss);

    // Initialize WebSocket broadcaster with the WebSocket server
    wsBroadcaster.attach(wss);

    // The remote-access endpoints get their own sockets rather than channels on
    // `/ws`, because the broadcaster there is lossy by design.
    attachRemoteAccessUpgrade(httpServer, '/terminal', terminalWss, terminalEndpointEnabled);
    attachRemoteAccessUpgrade(httpServer, '/filemanager', fileManagerWss, fileManagerEndpointEnabled);
    attachAudioStreamUpgrade(httpServer);
    attachAudioAnalysisUpgrade(httpServer);
    attachAppsLiveUpgrade(httpServer, appsRuntime);

    // ----------------------------
    // Kiosk server — second port, same API, limited sidebar
    // ----------------------------
    if (kioskPort) {
        console.log(`[server-worker] Starting kiosk server on port ${kioskPort} (source: ${kioskPortSource})`);

        const kioskApp = new Koa();

        // No proxy middleware on the kiosk: the `/proxy/<host>/…` bridge reaches
        // arbitrary LAN/show-net hosts (controllers), which must never be exposed
        // on the anonymous jukebox surface. Proxying is web-app-only.

        // Body parser
        kioskApp.use(jsonBody());

        // Reuse the same API router
        kioskApp.use(router.routes());
        kioskApp.use(router.allowedMethods());

        // Local mode CORS
        if (process.env.APP_MODE === 'local') {
            kioskApp.use(async (ctx, next) => {
                ctx.set('Access-Control-Allow-Origin', '*');
                ctx.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
                ctx.set('Access-Control-Allow-Headers', 'Content-Type');
                if (ctx.method === 'OPTIONS') {
                    ctx.status = 204;
                    return;
                }
                await next();
            });
        }

        // Static file serving (same assets)
        kioskApp.use(serve(staticPath, { index: false }));

        // JavaScript MIME type middleware
        kioskApp.use(async (ctx, next) => {
            await next();
            if ((ctx.path.endsWith('.js') || ctx.path.endsWith('.mjs')) && ctx.status === 200) {
                ctx.type = 'application/javascript; charset=utf-8';
            }
        });

        // SPA fallback — inject kiosk mode flag into index.html
        kioskApp.use(async (ctx) => {
            if (ctx.path.startsWith('/api/') || ctx.path.startsWith('/assets/')) {
                return;
            }

            if (await exists(indexPath)) {
                const html = fs.readFileSync(indexPath, 'utf-8');
                ctx.type = 'text/html';
                ctx.body = html.replace('<head>', '<head><script>window.__EZPLAYER_MODE__="kiosk"</script>');
            } else {
                ctx.status = 404;
                ctx.body = 'React app not built. Please run: cd apps/ezplayer-ui-embedded && pnpm build:web';
            }
        });

        const kioskHttpServer = createServer(kioskApp.callback());

        let kioskBoundPort: number;
        try {
            kioskBoundPort = await listenWithFallback(kioskHttpServer, kioskPort, 10, 'Kiosk');
        } catch (err) {
            console.error('[server-worker] Kiosk HTTP server bind failed:', err);
            return;
        }
        console.log(`[server-worker] Kiosk server running at http://localhost:${kioskBoundPort}`);
        console.log(`[server-worker] Kiosk WebSocket available at ws://localhost:${kioskBoundPort}/ws`);

        // Re-report status now that the kiosk port is known, including the actual web port
        // so the renderer's Show Status page can list both bound ports.
        parentPort!.postMessage({
            type: 'status',
            status: 'listening',
            port: boundPort,
            portSource: webPortSource,
            kioskPort: kioskBoundPort,
            kioskPortSource:
                kioskBoundPort === kioskPort ? kioskPortSource : `${kioskPortSource} (fallback from ${kioskPort})`,
        } satisfies ServerWorkerToMainMessage);

        kioskHttpServer.on('error', (err) => {
            console.error('[server-worker] Kiosk HTTP server error:', err);
        });

        // No `/proxy/` WebSocket bridge on the kiosk either (see above) — only the
        // app's own `/ws` is served here.

        // Create WebSocket server for kiosk (shares the same broadcaster)
        const kioskWss = new WebSocketServer({ noServer: true });
        attachWsPath(kioskHttpServer, kioskWss);
        wsBroadcaster.attach(kioskWss);
        attachAudioStreamUpgrade(kioskHttpServer);
    }
}

// Signal that we're ready to receive init message (sent immediately when worker starts)
parentPort.postMessage({ type: 'ready' } satisfies ServerWorkerToMainMessage);
