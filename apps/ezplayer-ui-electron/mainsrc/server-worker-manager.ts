import type { LayoutManifest } from '@ezplayer/epp';
import { listDisplays, setMatrixWindowsWebPort, syncMatrixWindowsFromSettings } from './matrixWindows.js';
import type { OverlayCommand } from './workers/overlaytypes.js';
import type { TestTweakCommand } from './workers/testtweak.js';
import type { AudioCommand } from './workers/audiotypes.js';
/**
 * Server Worker Manager - manages the Koa server running in a worker thread
 */

import { Worker } from 'node:worker_threads';
import * as path from 'path';
import * as fs from 'fs';
import { fileURLToPath } from 'url';
import type { AudioChunk, CloudAudioMode } from '@ezplayer/ezplayer-core';
import { app, BrowserWindow } from 'electron';
import type {
    ServerWorkerToMainMessage,
    MainToServerWorkerMessage,
    ServerWorkerRPCAPI,
    RemoteAccessAvailability,
} from './workers/serverworkertypes.js';
import {
    updatePlaylistsHandler,
    updateScheduleHandler,
    curFrameBuffer,
    loadShowFolder,
    dispatchCloudCommand,
    putSequencesWithDurations,
    playWorkerOverlay,
    playWorkerTestTweak,
    playWorkerAudio,
    getPlaybackItemOrder,
} from './ipcezplayer.js';
import { getCurrentShowFolder } from '../showfolder.js';
import { updateShowFolderLock } from './showfolder-lock.js';
import { reportDiagEvent } from './diagnostics.js';
import { buildSupportBundle, supportBundleName } from './diagbundle.js';
import { getSettingsCache } from './data/SettingsStorage.js';
import { getCloudConfigCache } from './data/CloudConfigStorage.js';
import { safeSend } from './safe-send.js';
import { syncAudioOutputsFromSettings } from './audioWindows.js';
import { applySettingsFromRenderer } from './data/SettingsStorage.js';
import { isFeatureEnabled } from './remoteaccess.js';
import {
    killShellSession,
    resizeShellSession,
    setShellEventSink,
    shellRuntimeAvailable,
    shutdownShellSessions,
    startShellSession,
    writeToShellSession,
} from './shell-session.js';
import {
    dispatchControllerCommand,
    setControllerOpsBroadcaster,
    refreshInterfaces,
    hasRunningControllerOps,
    cancelQueuedAutomaticReads,
    watchInterfaces,
} from './controller-ops.js';
import { dispatchUpdateCommand, setAutoUpdateOpsBroadcaster, publishAutoUpdateOps } from './ipcautoupdate.js';
import { dispatchAppSettingsCommand, setAppSettingsBroadcaster } from './appSettings.js';
import { ezpVersions } from '../versions.js';
import { appsCommand, appsSawStatus, appsServerReady, appsTraffic } from './apps/apps.js';
import type { AppsAuthEntry } from './workers/serverworkertypes.js';
export type { AppsAuthEntry };
import type {
    PlaybackSettings,
    EZPlayerCommand,
    PlaylistRecord,
    ScheduledPlaylist,
    SequenceRecord,
} from '@ezplayer/ezplayer-core';
import { ViewObject, LayoutSettings, type MhFixtureInfo, type PlayerCommand } from './workers/playbacktypes.js';
import { getSettingsLinks } from './settingsLinks.js';

// Polyfill for `__dirname` in ES Modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface ServerWorkerConfig {
    port: number;
    portSource: string;
    playWorker: Worker | null;
    mainWindow: BrowserWindow | null;
    getMainWindow: () => BrowserWindow | null;
    distDir?: string; // Optional: base directory for workers (defaults to __dirname)
    kioskPort?: number;
    kioskPortSource?: string;
    /** Refuse file uploads relayed from the cloud (see --no-cloud-uploads). */
    noCloudUploads?: boolean;
}

export interface ServerStatus {
    port: number;
    portSource: string;
    status: 'listening' | 'stopped' | 'error';
    /** Actual bound kiosk port + source, present when kiosk mode is enabled. */
    kioskPort?: number;
    kioskPortSource?: string;
}

let serverWorker: Worker | null = null;
let currentServerStatus: ServerStatus | null = null;
let playWorkerRef: Worker | null = null;
let getMainWindowRef: (() => BrowserWindow | null) | null = null;
let kioskPortRef: number | undefined = undefined;
let kioskPortSourceRef: string | undefined = undefined;
let noCloudUploadsRef = false;

export function getServerStatus(): ServerStatus | null {
    return currentServerStatus;
}

// RPC handlers for server worker requests (write operations only — reads use pushed cache)
const rpcHandlers: ServerWorkerRPCAPI = {
    updatePlaylistsHandler: async (playlists: unknown[]) => {
        return await updatePlaylistsHandler(playlists as PlaylistRecord[]);
    },
    updateScheduleHandler: async (schedules: unknown[]) => {
        return await updateScheduleHandler(schedules as ScheduledPlaylist[]);
    },
    putSequences: async (recs: unknown[]) => {
        return await putSequencesWithDurations(recs as SequenceRecord[]);
    },
    applySettingsFromRenderer: (settingsPath: string, settings: unknown) => {
        applySettingsFromRenderer(settingsPath, settings as PlaybackSettings);
    },
    overlayCommand: (cmd: unknown) => playWorkerOverlay(cmd as OverlayCommand),
    testTweakCommand: (cmd: unknown) => playWorkerTestTweak(cmd as TestTweakCommand),
    audioCommand: (cmd: unknown) => playWorkerAudio(cmd as AudioCommand),
    appsCommand: (cmd) => appsCommand(cmd),
    appsSawStatus: (instance) => appsSawStatus(instance),
    appsTraffic: (counts) => appsTraffic(counts),
    listDisplays: async () => listDisplays(),
    sendPlayerCommand: (command: unknown) => {
        const cmd = command as EZPlayerCommand;
        if (cmd.command === 'resetplayback') {
            // The user asked for this, so automatic reads give way to it.
            cancelQueuedAutomaticReads();
            // Reloading clears controller state an operation is still writing to.
            if (hasRunningControllerOps({ ignoreAutomatic: true })) {
                console.warn('[resetplayback] refused: a controller operation is running');
                return;
            }
            // Same path as folder change: reload everything and force worker restart
            loadShowFolder(true);
            return;
        }
        if (playWorkerRef) {
            playWorkerRef.postMessage({
                type: 'frontendcmd',
                cmd: command,
            });
        }
    },
    getPlaybackItemOrder: async (key: string) => await getPlaybackItemOrder(key),
    sendPlaybackSettings: (settings: unknown) => {
        const playbackSettings = settings as PlaybackSettings;
        syncAudioOutputsFromSettings(playbackSettings);
        syncMatrixWindowsFromSettings(playbackSettings);
        if (playWorkerRef) {
            playWorkerRef.postMessage({
                type: 'settings',
                settings: playbackSettings,
            });
        }
        const mainWindow = getMainWindowRef?.();
        safeSend(mainWindow, 'update:playbacksettings', settings);
    },
    sendToMainWindow: (channel: string, ...args: unknown[]) => {
        const mainWindow = getMainWindowRef?.();
        safeSend(mainWindow, channel, ...args);
    },
    cloudCommand: async (cmd) => {
        await dispatchCloudCommand(cmd);
    },
    updateCommand: async (cmd) => {
        await dispatchUpdateCommand(cmd);
    },
    appSettingsCommand: async (cmd) => {
        await dispatchAppSettingsCommand(cmd);
    },
    controllerCommand: async (command, origin) => {
        return dispatchControllerCommand(command, origin);
    },
    shellStart: async (sessionId, cols, rows, showFolder) => {
        return startShellSession(sessionId, cols, rows, showFolder);
    },
    shellInput: (sessionId, data) => {
        writeToShellSession(sessionId, data);
    },
    shellResize: (sessionId, cols, rows) => {
        resizeShellSession(sessionId, cols, rows);
    },
    shellKill: (sessionId) => {
        killShellSession(sessionId);
    },
    remoteAccessReloadConfig: async () => {
        return publishRemoteAccessAvailability();
    },
    buildSupportBundle: async (level) => {
        const data = await buildSupportBundle(level, {
            showFolder: getCurrentShowFolder() ?? undefined,
            playbackSettings: getSettingsCache(),
            cloudConfig: getCloudConfigCache(),
        });
        return { name: supportBundleName(level), data };
    },
};

/**
 * Re-read the remote-access config and tell every connected UI which tiles to
 * offer.
 */
export async function publishRemoteAccessAvailability(): Promise<RemoteAccessAvailability> {
    const state = await getRemoteAccessAvailability();
    broadcastToWebSocket('remoteAccess', state);
    safeSend(getMainWindowRef?.(), 'update:remoteaccess', state);
    return state;
}

/** Which remote-access features are on offer for the open show. */
export async function getRemoteAccessAvailability(): Promise<RemoteAccessAvailability> {
    const showFolder = getCurrentShowFolder() ?? undefined;
    const [shellConfigured, filesConfigured, ptyUsable] = await Promise.all([
        isFeatureEnabled(showFolder, 'shell'),
        isFeatureEnabled(showFolder, 'files'),
        shellRuntimeAvailable(),
    ]);
    return { shell: shellConfigured && ptyUsable, files: filesConfigured };
}

/**
 * Sets up and starts the Koa server in a worker thread
 * @param config Server configuration
 */
export async function setUpServerWorker(config: ServerWorkerConfig): Promise<void> {
    const { port, portSource, playWorker, mainWindow, getMainWindow, distDir, kioskPort, kioskPortSource } = config;
    playWorkerRef = playWorker;
    getMainWindowRef = getMainWindow;
    kioskPortRef = kioskPort;
    kioskPortSourceRef = kioskPortSource;
    noCloudUploadsRef = config.noCloudUploads === true;

    console.log(`🌐 Starting Koa server worker on port ${port} (source: ${portSource})`);

    // Create worker thread - use the same pattern as playback worker in main.ts
    // Use distDir if provided (from main.ts's __dirname), otherwise use local __dirname
    const baseDir = distDir || __dirname;
    const workerPath = path.join(baseDir, 'workers', 'server-worker.js');
    console.log(`[server-worker-manager] Worker path: ${workerPath}`);
    console.log(`[server-worker-manager] Base dir: ${baseDir}`);

    // Check if file exists for better error messages
    if (!fs.existsSync(workerPath)) {
        console.error(`[server-worker-manager] ERROR: Worker file not found at ${workerPath}`);
        console.error(`[server-worker-manager] Please ensure server-worker.ts is compiled. Run: pnpm build:main`);
        throw new Error(`Server worker file not found: ${workerPath}`);
    }

    serverWorker = new Worker(workerPath);

    // pty output flows main -> worker -> the one authenticated /terminal socket.
    setShellEventSink((event) => {
        serverWorker?.postMessage({ type: 'shellEvent', event } satisfies MainToServerWorkerMessage);
    });

    // Controller-ops state goes to both front-ends: WebSocket clients and the
    // electron renderer. refreshInterfaces() publishes the first snapshot.
    setControllerOpsBroadcaster((s) => {
        broadcastToWebSocket('controllerops', s);
        safeSend(getMainWindowRef?.(), 'update:controllerops', s);
    });
    refreshInterfaces();
    // The playback worker reopens its senders on a change; it does not list interfaces itself.
    watchInterfaces(() => playWorkerRef?.postMessage({ type: 'interfaceschanged' } satisfies PlayerCommand));

    // Software-update ops state goes to LAN/cloud WS clients the same way.
    // (The Electron push channel is handled inside ipcautoupdate itself.)
    setAutoUpdateOpsBroadcaster((s) => {
        broadcastToWebSocket('autoUpdateOps', s);
    });

    // App-global settings go to both front-ends like controller ops.
    setAppSettingsBroadcaster((s) => {
        broadcastToWebSocket('appSettings', s);
        safeSend(getMainWindowRef?.(), 'update:appsettings', s);
    });

    // Handle messages from server worker
    let readyReceived = false;
    serverWorker.on('message', (msg: ServerWorkerToMainMessage) => {
        switch (msg.type) {
            case 'ready':
                if (!readyReceived) {
                    // First ready message - worker is ready to receive init
                    readyReceived = true;
                    initializeServerWorker(port, portSource, mainWindow);
                }
                // Subsequent ready messages are ignored (they come after server starts)
                break;
            case 'status':
                currentServerStatus = {
                    port: msg.port,
                    portSource: msg.portSource,
                    status: msg.status,
                    kioskPort: msg.kioskPort,
                    kioskPortSource: msg.kioskPortSource,
                };
                setMatrixWindowsWebPort(msg.status === 'listening' ? msg.port : undefined);
                console.log(
                    `[server-worker-manager] Server status: ${msg.status} on port ${msg.port}` +
                        (msg.kioskPort ? ` (kiosk ${msg.kioskPort})` : ''),
                );
                if (msg.status === 'listening') {
                    void publishRemoteAccessAvailability();
                    // Seed the broadcaster's key cache so late-joining LAN/cloud
                    // clients get update state in their first snapshot.
                    publishAutoUpdateOps();
                    // App processes need the web port, and the worker needs their secrets.
                    if (lastAppsAuth) setAppsAuth(lastAppsAuth);
                    void appsServerReady();
                    // Record what we actually bound.
                    const showFolder = getCurrentShowFolder();
                    if (showFolder) {
                        void updateShowFolderLock(showFolder, {
                            pid: process.pid,
                            webPort: msg.port,
                            kioskPort: msg.kioskPort,
                        }).catch((err) => console.warn('[server-worker-manager] could not record ports:', err));
                    }
                }
                break;
            case 'busAudioWanted':
                wantedBuses = new Set(msg.buses);
                break;
            case 'request':
                // Handle RPC request from server worker
                handleRPCRequest(msg.id, msg.method, msg.args);
                break;
            case 'broadcast':
                // Worker thread sent a broadcast message back to main thread
                // This shouldn't happen in normal operation since main thread initiates broadcasts
                // But we keep this handler in case we need it in the future
                // (removed logging to reduce noise)
                break;
            case 'error':
                console.error(`[server-worker-manager] Server worker error: ${msg.error}`);
                currentServerStatus = {
                    port,
                    portSource,
                    status: 'error',
                };
                break;
        }
    });

    serverWorker.on('error', (err) => {
        console.error('[server-worker-manager] Worker error:', err);
        reportDiagEvent('worker-error', `server-worker: ${err.message}`, err.stack);
        currentServerStatus = {
            port,
            portSource,
            status: 'error',
        };
    });

    serverWorker.on('exit', (code) => {
        console.log(`[server-worker-manager] Server worker exited with code ${code}`);
        currentServerStatus = {
            port,
            portSource,
            status: 'stopped',
        };
        serverWorker = null;
    });

    // Wait for worker to send initial ready message.
    const w = serverWorker;
    await new Promise<void>((resolve, reject) => {
        if (!w) {
            reject(new Error('Server worker was not created'));
            return;
        }
        const timeout = setTimeout(() => {
            w.off('message', onMessage);
            reject(new Error('Server worker initialization timeout - worker did not send ready message'));
        }, 10000);

        const onMessage = (msg: ServerWorkerToMainMessage) => {
            if (msg.type === 'ready') {
                clearTimeout(timeout);
                w.off('message', onMessage);
                resolve();
            }
        };
        w.on('message', onMessage);
    });
}

/**
 * Initialize the server worker with configuration
 */
function initializeServerWorker(port: number, portSource: string, _mainWindow: BrowserWindow | null) {
    if (!serverWorker) return;

    // Determine static path for React web app
    let staticPath: string;
    if (app.isPackaged) {
        staticPath = path.join(process.resourcesPath, 'webapp');
    } else {
        const possiblePaths = [
            path.join(process.cwd(), 'apps/ezplayer-ui-embedded/dist'),
            path.join(__dirname, '../../ezplayer-ui-embedded/dist'),
            path.join(__dirname, '../ezplayer-ui-embedded/dist'),
        ];

        staticPath = '';
        for (const possiblePath of possiblePaths) {
            try {
                if (fs.existsSync(possiblePath)) {
                    staticPath = possiblePath;
                    break;
                }
            } catch {
                // Ignore
            }
        }

        if (!staticPath) {
            console.warn(`⚠️ React build not found! Please run: pnpm --filter @ezplayer/ui-embedded build:web`);
            staticPath = possiblePaths[0];
        }
    }

    const indexPath = path.join(staticPath, 'index.html');

    const initMessage: MainToServerWorkerMessage = {
        type: 'init',
        data: {
            port,
            portSource,
            staticPath,
            indexPath,
            kioskPort: kioskPortRef,
            kioskPortSource: kioskPortSourceRef,
            appVersion: ezpVersions.version,
            noCloudUploads: noCloudUploadsRef,
        },
    };

    serverWorker.postMessage(initMessage);
    // Fixed for the life of the process; the broadcaster replays it to each new client.
    const settingsLinks = getSettingsLinks();
    if (settingsLinks.length) broadcastToWebSocket('settingsLinks', settingsLinks);
    if (lastCloudAudioMode) {
        serverWorker.postMessage({
            type: 'cloudAudioMode',
            mode: lastCloudAudioMode,
        } satisfies MainToServerWorkerMessage);
    }
    if (lastRtcOffsetMs !== undefined) {
        serverWorker.postMessage({ type: 'rtcOffset', offsetMs: lastRtcOffsetMs } satisfies MainToServerWorkerMessage);
    }

    // Send initial frame buffer if available
    if (curFrameBuffer) {
        updateFrameBuffer(curFrameBuffer);
    }
}

/**
 * Handle RPC request from server worker
 */
async function handleRPCRequest(id: string, method: string, args: unknown[]) {
    if (!serverWorker) return;

    try {
        const handler = rpcHandlers[method as keyof ServerWorkerRPCAPI];
        if (!handler) {
            throw new Error(`Unknown RPC method: ${method}`);
        }

        const result = await (handler as (...args: unknown[]) => unknown)(...args);
        const response: MainToServerWorkerMessage = {
            type: 'response',
            id,
            result,
        };
        serverWorker.postMessage(response);
    } catch (error) {
        const response: MainToServerWorkerMessage = {
            type: 'response',
            id,
            error: (error as Error | undefined)?.message || 'Unknown error',
        };
        serverWorker.postMessage(response);
    }
}

/**
 * Update frame buffer in server worker
 */
/** Hand the canonical frame pool (and its layout manifest) to the server worker. */
export function updatePixelPool(buffer: SharedArrayBuffer | undefined, manifest: LayoutManifest | undefined) {
    if (!serverWorker) return;
    const message: MainToServerWorkerMessage = { type: 'updatePixelPool', buffer, manifest };
    serverWorker.postMessage(message);
}

export function updateFrameBuffer(buffer: SharedArrayBuffer) {
    if (!serverWorker) return;

    const message: MainToServerWorkerMessage = {
        type: 'updateFrameBuffer',
        buffer,
    };
    // SharedArrayBuffer must NOT be in the transferList — it is automatically
    // shared (not transferred) via structured clone when referenced in the message.
    serverWorker.postMessage(message);
}

/** Buses somebody is subscribed to, as the server worker last reported. */
let wantedBuses = new Set<string>();

/** Pass a bus chunk to the server worker when that bus has subscribers. */
export function forwardBusAudio(chunk: AudioChunk): void {
    if (!serverWorker || !chunk.bus || !wantedBuses.has(chunk.bus)) return;
    serverWorker.postMessage({ type: 'busAudio', chunk } satisfies MainToServerWorkerMessage);
}

/**
 * Update audio buffer in server worker
 */
export function updateAudioBuffer(buffer: SharedArrayBuffer) {
    if (!serverWorker) return;

    const message: MainToServerWorkerMessage = {
        type: 'updateAudioBuffer',
        buffer,
    };
    serverWorker.postMessage(message);
}

/**
 * Forward WebSocket broadcast to server worker
 * This allows the main process to broadcast updates to WebSocket clients in the worker thread
 */
export function broadcastToWebSocket(key: string, value: unknown) {
    if (!serverWorker) return;

    const message: MainToServerWorkerMessage = {
        type: 'broadcast',
        key,
        value,
    };
    serverWorker.postMessage(message);
}

let lastAppsAuth: Record<string, AppsAuthEntry> | undefined;

/** The app instances the worker serves, with their secrets. Remembered for a worker started later. */
export function setAppsAuth(instances: Record<string, AppsAuthEntry>) {
    lastAppsAuth = instances;
    serverWorker?.postMessage({ type: 'appsAuth', instances } satisfies MainToServerWorkerMessage);
}

/**
 * Open the cloud-bridge WebSocket inside the server worker. The worker dials
 * `wsUrl`, registers the resulting socket with its broadcaster, and arms a
 * TTL timer to auto-close if the cloud goes silent. Same sessionId with a
 * live socket is idempotent (refreshes TTL); a dropped socket redials.
 */
let lastCloudAudioMode: CloudAudioMode | undefined;

/** Cloud live-audio policy (see `CloudConfig.cloudAudioMode`). Remembered so
 *  a server worker started later still gets it. */
export function setCloudAudioMode(mode: CloudAudioMode) {
    lastCloudAudioMode = mode;
    serverWorker?.postMessage({ type: 'cloudAudioMode', mode } satisfies MainToServerWorkerMessage);
}

let lastRtcOffsetMs: number | undefined;

/** Player RTC minus Date.now(), from the playback worker. The server worker stamps the
 *  listener stream and answers the time endpoint in RTC so listeners sync to the clock
 *  the stamps are on. Forwarded only when it moves. */
export function setRtcOffset(offsetMs: number) {
    if (lastRtcOffsetMs !== undefined && Math.abs(offsetMs - lastRtcOffsetMs) < 0.5) return;
    lastRtcOffsetMs = offsetMs;
    serverWorker?.postMessage({ type: 'rtcOffset', offsetMs } satisfies MainToServerWorkerMessage);
}

export function cloudBridgeOpen(
    wsUrl: string,
    proxyWsUrl: string | undefined,
    audioWsUrl: string | undefined,
    sessionId: string,
    ttlSeconds: number,
) {
    if (!serverWorker) return;
    const message: MainToServerWorkerMessage = {
        type: 'cloudBridgeOpen',
        wsUrl,
        proxyWsUrl,
        audioWsUrl,
        sessionId,
        ttlSeconds,
    };
    serverWorker.postMessage(message);
}

/**
 * Tear down the cloud-bridge WebSocket. With `sessionId`, only closes if it
 * matches the active session (stale closes are ignored). Without, closes any
 * currently-open bridge — used on config changes where the player_token may
 * have rotated and we don't want the previous session leaking traffic.
 */
export function cloudBridgeClose(sessionId?: string) {
    if (!serverWorker) return;
    const message: MainToServerWorkerMessage = {
        type: 'cloudBridgeClose',
        ...(sessionId !== undefined ? { sessionId } : {}),
    };
    serverWorker.postMessage(message);
}

/**
 * Clear all cached show data in the server worker.
 * Called when the show folder changes so stale data is never served.
 */
export function clearShowData() {
    if (!serverWorker) return;

    const message: MainToServerWorkerMessage = {
        type: 'clearShowData',
    };
    serverWorker.postMessage(message);
}

/**
 * Push model coordinates to server worker cache
 */
export function pushModelCoordinates(
    coords3D: unknown,
    coords2D: unknown,
    viewObjects?: Array<ViewObject>,
    layoutSettings?: LayoutSettings,
    movingHeads?: Array<MhFixtureInfo>,
) {
    if (!serverWorker) return;

    const message: MainToServerWorkerMessage = {
        type: 'pushModelCoordinates',
        coords3D,
        coords2D,
        viewObjects,
        layoutSettings,
        movingHeads,
    };
    serverWorker.postMessage(message);
}

/**
 * Shutdown the server worker
 */
export async function shutdownServerWorker(): Promise<void> {
    // No shell should outlive the player, even if the worker is already gone.
    shutdownShellSessions();
    if (!serverWorker) return;

    const shutdownMessage: MainToServerWorkerMessage = {
        type: 'shutdown',
    };
    serverWorker.postMessage(shutdownMessage);

    // Wait for worker to exit gracefully
    await new Promise<void>((resolve) => {
        if (!serverWorker) {
            resolve();
            return;
        }

        const timeout = setTimeout(() => {
            if (serverWorker) {
                serverWorker.terminate();
            }
            resolve();
        }, 5000);

        serverWorker.on('exit', () => {
            clearTimeout(timeout);
            resolve();
        });
    });

    serverWorker = null;
    currentServerStatus = null;
}
