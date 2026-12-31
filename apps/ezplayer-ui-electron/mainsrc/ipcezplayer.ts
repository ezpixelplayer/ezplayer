import { setMatrixWindowMovedHandler, syncMatrixWindowsFromSettings } from './matrixWindows.js';
import type { OverlayCommand, OverlayResult } from './workers/overlaytypes.js';
import type { TestTweakCommand, TestTweakResult } from './workers/testtweak.js';
import type { AudioCommand, AudioResult } from './workers/audiotypes.js';
//import { app } from "electron";
import { fileURLToPath } from 'url';
import { ezpVersions } from '../versions.js';

import * as path from 'path';
import * as crypto from 'crypto';

import { BrowserWindow, ipcMain } from 'electron';
import { syncPowerBlock } from './powerblock.js';

import { Worker } from 'node:worker_threads';

import {
    loadPlaylistsAPI,
    loadScheduleAPI,
    loadSequencesAPI,
    loadStatusAPI,
    saveSequencesAPI,
    savePlaylistsAPI,
    saveScheduleAPI,
} from './data/FileStorage.js';

import {
    applySettingsFromRenderer,
    getSettingsCache,
    loadCloudSettingsMeta,
    loadSettingsFromDisk,
    saveCloudSettingsMeta,
} from './data/SettingsStorage.js';
import {
    DEFAULT_CLOUD_SERVICE_URL,
    getCloudConfigCache,
    loadCloudConfigFromDisk,
    updateCloudConfig,
} from './data/CloudConfigStorage.js';
import { loadViewerStatsFromDisk, resetViewerStatsStore } from './data/ViewerStatsStorage.js';
import {
    configureViewerStatsSync,
    getViewerStatsSummary,
    publishViewerStats,
    recordLocalViewerPick,
    recordLocalViewerPickDropped,
    setViewerStatsBroadcaster,
} from './viewerStatsSync.js';
import { atomicWriteFile } from './data/atomicWrite.js';
import { ensureEzplayerSubdir, settingsPath } from './data/SettingsDir.js';
import {
    getCurrentCloudStatus,
    fetchLayoutNow,
    manifestPollNow,
    onCloudPlaylists,
    onCloudSchedule,
    onCloudSettings,
    onCloudStatus,
    onCStatus,
    onHomeServerUrl,
    onInstallSequence,
    onLayoutInstalled,
    onVcResync,
    pollCloudNow,
    scanMediaRightsNow,
    setCloudRemoteControlEnabled,
    setCloudWorkerConfig,
    updateCloudWorkerSequences,
    uploadLayoutNow,
} from './workers/cloudpollparent.js';
import { autoDetectSongFilesFromFseq, extractAudioTagMetadata } from './data/song-file-autodetect.js';
import { checkSongFiles, setSongCheckLayoutChannels } from './data/song-checks.js';
import { batchImportSequences, batchImportSequencesFromFolder } from './data/batch-sequence-import.js';
import {
    deriveAudioForRecord,
    pruneStaleDerivedAudio,
    reconcileDerivedAudio,
    resolveFfmpegBinary,
} from './data/derived-audio.js';

import type {
    CloudCommand,
    CloudAudioMode,
    CloudConfig,
    CloudPlayerSettings,
    CloudPollScheduleEntry,
    CombinedPlayerStatus,
    UIConnectSnapshot,
    FullPlayerState,
    PlaybackItemOrder,
    PlaybackSettings,
    PlaylistRecord,
    ScheduledPlaylist,
    SequenceRecord,
} from '@ezplayer/ezplayer-core';

import { FSEQReaderAsync } from '@ezplayer/epp';

import {
    CLOUD_API_ENDPOINTS,
    cascadePlaylistDeletes,
    cascadeSequenceDeletes,
    mergePlaylists,
    mergeSchedule,
    mergeSequences,
    viewerControlBackends,
} from '@ezplayer/ezplayer-core';
import type { AppSettingsCommand, AudioDevice } from '@ezplayer/ezplayer-core';
import { reportDiagEvent } from './diagnostics.js';
import { dispatchAppSettingsCommand, getAppSettingsState } from './appSettings.js';
import { safeSend } from './safe-send.js';
import { syncAudioOutputsFromSettings, broadcastAudioChunk } from './audioWindows.js';

import type { EZPlayerCommand, ViewerControlResyncResult } from '@ezplayer/ezplayer-core';

import { PlayerCommand, type MainRPCAPI, type PlayWorkerRPCAPI, WorkerToMainMessage } from './workers/playbacktypes.js';
import { RPCClient, RPCServer } from './workers/rpc.js';
import {
    getCurrentShowFolder,
    isValidShowDirectory,
    pickAnotherShowFolder,
    pickCloudShowFolder,
} from '../showfolder.js';
import { forwardBusAudio, getServerStatus, setCloudAudioMode, setRtcOffset } from './server-worker-manager.js';
import { appsLoadShow } from './apps/apps.js';
import {
    dispatchControllerCommand,
    cancelQueuedAutomaticReads,
    deviceIdForAddress,
    setControllerDataHold,
    getControllerOpsState,
    loadControllerRecords,
    loadNetworkPolicies,
    resetControllerOps,
    hasRunningControllerOps,
    setKnownControllers,
    setContentSource,
    queueContentForDistribution,
    maybeDistributeAutomatically,
} from './controller-ops.js';
import type { ControllerCommand, PlayerNStatusContent } from '@ezplayer/ezplayer-core';
import {
    updateFrameBuffer,
    updatePixelPool,
    updateAudioBuffer,
    broadcastToWebSocket,
    pushModelCoordinates,
    clearShowData,
    getRemoteAccessAvailability,
    publishRemoteAccessAvailability,
} from './server-worker-manager.js';
import { getSettingsLinks } from './settingsLinks.js';

// Polyfill for `__dirname` in ES Modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// For better or worse, we'll keep the state here, as globals
export let curSequences: SequenceRecord[] = [];
export let curPlaylists: PlaylistRecord[] = [];
export let curSchedule: ScheduledPlaylist[] = [];
export let curStatus: CombinedPlayerStatus = {};
let lastShowName: string | undefined;
export let curErrors: string[] = [];

/**
 * How long one hold of a controller's data lasts without renewal.  Short, so a
 * crash or a lost release frees the controller quickly; operations that outlive
 * it renew while they work.
 */
const HOLD_LEASE_MS = 60_000;
/** Renewal interval, comfortably inside the lease. */
const HOLD_RENEW_MS = 20_000;

/** True while the player is putting data on the wire. */
function playbackActive(): boolean {
    const status = curStatus.player?.status;
    return status !== undefined && status !== 'Stopped';
}

/**
 * Hold one controller's data for the length of an operation, returning the
 * release.  Nothing is held when no data is flowing, so an idle player behaves
 * as it always did.  Handed to controller-ops, so reads and uploads go through
 * it whatever asked for them — the controller list, the LAN API, the cloud or
 * the CLI.
 */
function holdControllerData(address: string): (() => void) | undefined {
    if (!playbackActive() || !playWorker) return undefined;

    const hold = () =>
        playWorker?.postMessage({
            type: 'frontendcmd',
            cmd: { command: 'holdcontrollerdata', address, leaseMs: HOLD_LEASE_MS },
        } as PlayerCommand);

    hold();
    // An upload outlasts any one lease, so keep renewing until released.
    const renew = setInterval(hold, HOLD_RENEW_MS);
    renew.unref?.();

    return () => {
        clearInterval(renew);
        playWorker?.postMessage({
            type: 'frontendcmd',
            cmd: { command: 'releasecontrollerdata', address },
        } as PlayerCommand);
    };
}
setControllerDataHold(holdControllerData);

// Content distribution needs the show's songs, the distribution policy, and
// whether a show is playing; this module owns all three.
setContentSource(() => ({
    sequences: curSequences,
    playlists: curPlaylists,
    schedule: curSchedule,
    settings: getSettingsCache() ?? undefined,
    showFolder: getCurrentShowFolder() ?? undefined,
    // Only an explicit Stopped counts as idle, as for automatic reads.
    idle: curStatus.player?.status === 'Stopped',
}));

/** How often automatic distribution looks for something to do. The decision
 *  itself (mode, window, poll cadence) is made inside controller-ops. */
const CONTENT_AUTO_TICK_MS = 60_000;
setInterval(() => void maybeDistributeAutomatically(), CONTENT_AUTO_TICK_MS).unref();

/** Last connectivity seen per controller address, to spot when it turns Up. */
const lastConnectivity = new Map<string, string>();
const lastAliveRefresh = new Map<string, number>();
/** One read per controller per minute, so a flapping controller cannot storm. */
const ALIVE_REFRESH_GAP_MS = 60_000;

/**
 * Read a controller's details when we first learn it is alive, since what it
 * reports is newer than anything held from before.
 *
 * A first sighting means every controller at once, each read pausing its data
 * and taking up to tens of seconds, so those wait for a stopped player and a
 * show starting drops whatever is still queued.  A controller that comes back
 * is a single read, allowed mid-show when the recovery setting asks for it.
 */
function refreshControllersNowAlive(status: PlayerNStatusContent): void {
    const refresh = getSettingsCache()?.controllerRefresh;
    // Unset means on: reading controllers as they appear is the helpful default.
    const whenIdle = refresh?.whenIdle !== false;
    const onRecovery = refresh?.onRecovery === true;

    // Only an explicit Stopped counts as idle: before the first player status
    // arrives the schedule may be about to start a show.
    const idle = curStatus.player?.status === 'Stopped';
    const now = Date.now();

    for (const c of status.controllers ?? []) {
        const address = c.address;
        if (!address || !c.connectivity) continue;

        const was = lastConnectivity.get(address);
        lastConnectivity.set(address, c.connectivity);
        if (c.connectivity !== 'Up') continue;

        const firstSighting = was === undefined || was === 'Pending';
        const recovered = was === 'Down';

        // A first sighting is every controller at once, so it waits for an idle
        // player.  One that just came back is a single read, and holding its
        // data makes it answerable even mid-show.
        let why: string | undefined;
        if (firstSighting && idle && whenIdle) why = 'first time seen alive, player idle';
        else if (recovered && (idle ? whenIdle : onRecovery)) why = 'back after being unreachable';
        if (!why) continue;

        const last = lastAliveRefresh.get(address) ?? 0;
        if (now - last < ALIVE_REFRESH_GAP_MS) continue;
        lastAliveRefresh.set(address, now);

        // A controller that was never scanned has no device entry; the status
        // command materializes one from the address.
        const id = deviceIdForAddress(address) ?? `${address}|direct`;
        console.log(`Reading ${c.name ?? address} (${address}): ${why}`);
        void dispatchControllerCommand({ cmd: 'status', id, address, depth: 'full' }, 'auto').catch(() => {
            // The operation reports its own failure; nothing to add here.
        });
    }
}

/**
 * Playback starting ends the automatic reads: the queued ones are dropped, and
 * the controllers they would have covered stay marked unread.
 */
function stopAutomaticReadsForPlayback(): void {
    const dropped = cancelQueuedAutomaticReads();
    if (dropped > 0) console.log(`Playback started: dropped ${dropped} queued controller read(s)`);
}

/** Stamp show/content summary onto curStatus from current state.
 *  Called at every broadcast site so Show Status sees fresh values. */
function applyStatusSummary() {
    const s = getSettingsCache();
    curStatus.show = {
        show_name: lastShowName,
        viewer_control_enabled: s?.viewerControl?.enabled,
        viewer_control_mode: s?.viewerControl?.type,
        viewer_control_backends: s ? viewerControlBackends(s.viewerControl) : undefined,
    };
    const files = curStatus.content?.files;
    const nNeeding = files ? Object.values(files).filter((f) => f.status !== 'installed').length : undefined;
    curStatus.content = {
        ...(curStatus.content ?? {}),
        n_sequences: curSequences.filter((x) => !x.deleted && x.render_enabled !== false).length,
        n_playlists: curPlaylists.filter((x) => !x.deleted).length,
        n_schedules: curSchedule.filter((x) => !x.deleted).length,
        n_needing_download: nNeeding,
        sequence_sync_time: curStatus.content?.lastManifestAt,
        schedule_sync_time: curStatus.content?.lastManifestAt,
    };
}
export let curFrameBuffer: SharedArrayBuffer | undefined = undefined;
let rpcc: RPCClient<PlayWorkerRPCAPI> | undefined = undefined;

/** Forward an overlay lease command to the playback worker. */
export async function playWorkerOverlay(cmd: OverlayCommand): Promise<OverlayResult> {
    if (!rpcc) return { ok: false, error: 'player not running' };
    return rpcc.call('overlay', cmd);
}

/** Forward a Test + Tweak command to the playback worker. */
export async function playWorkerTestTweak(cmd: TestTweakCommand): Promise<TestTweakResult> {
    if (!rpcc) return { ok: false, error: 'player not running' };
    return rpcc.call('testTweak', cmd);
}

/** Forward an audio bus command to the playback worker. */
export async function playWorkerAudio(cmd: AudioCommand): Promise<AudioResult> {
    if (!rpcc) return { ok: false, error: 'player not running' };
    return rpcc.call('audio', cmd);
}

/** Ledger of files the cloud has installed into the show folder. `runGcSweep` deletes
 *  any tracked file no longer referenced by a current sequence record or by live
 *  playback, then drops it from the ledger. Only files recorded here are ever deleted —
 *  never anything the user installed. Persisted to
 *  `<showFolder>/.ezplayer/cloud/installed-files.json` so it survives relaunches. */
interface InstalledFileEntry {
    path: string; // canonical absolute path
    seqId?: string;
    kind?: string;
    fileTime?: number;
}
let installedFiles: InstalledFileEntry[] = [];

function installedFilesPath(showFolder: string): string {
    return path.join(showFolder, '.ezplayer', 'cloud', 'installed-files.json');
}

/** Resolve a (possibly show-relative) record file path to a canonical absolute path. */
function canonFile(p: string | undefined): string | undefined {
    const showFolder = getCurrentShowFolder();
    if (!showFolder || !p) return undefined;
    return path.resolve(showFolder, p);
}

async function loadInstalledFiles(showFolder: string): Promise<void> {
    installedFiles = [];
    try {
        const fsp = await import('fs/promises');
        const raw = await fsp.readFile(installedFilesPath(showFolder), 'utf-8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            for (const e of parsed) {
                if (e && typeof e.path === 'string') installedFiles.push(e);
            }
        }
        if (installedFiles.length > 0) console.log(`[cloud-gc] loaded ${installedFiles.length} tracked files`);
    } catch (e) {
        const code = (e as { code?: string })?.code;
        if (code !== 'ENOENT') console.warn('[cloud-gc] ledger load failed:', e);
    }
}

let ledgerSaveInFlight: Promise<void> | null = null;
async function saveInstalledFiles(): Promise<void> {
    const showFolder = getCurrentShowFolder();
    if (!showFolder) return;
    // Coalesce concurrent writes — last call's snapshot wins.
    if (ledgerSaveInFlight) return ledgerSaveInFlight;
    ledgerSaveInFlight = (async () => {
        try {
            const fsp = await import('fs/promises');
            const file = installedFilesPath(showFolder);
            await fsp.mkdir(path.dirname(file), { recursive: true });
            await fsp.writeFile(file, JSON.stringify(installedFiles, null, 2), 'utf-8');
        } catch (e) {
            console.warn('[cloud-gc] ledger save failed:', e);
        } finally {
            ledgerSaveInFlight = null;
        }
    })();
    return ledgerSaveInFlight;
}

/** Record the files a cloud install just promoted into the show folder root. A
 *  re-render lands at a new versioned path, so its predecessor stops being referenced
 *  by any record and the next sweep reclaims it — no superseded bookkeeping needed. */
function trackInstalledFiles(record: SequenceRecord): void {
    const kinds: ('fseq' | 'audio' | 'video' | 'thumb')[] = ['fseq', 'audio', 'video', 'thumb'];
    const cloud = record.cloud as Record<string, { file_time?: number } | undefined> | undefined;
    let added = 0;
    for (const kind of kinds) {
        const p = canonFile(record.files?.[kind]);
        if (!p) continue;
        if (installedFiles.some((e) => e.path === p)) continue;
        installedFiles.push({ path: p, seqId: record.id, kind, fileTime: cloud?.[kind]?.file_time });
        added += 1;
    }
    if (added > 0) {
        console.log(`[cloud-install] tracking ${added} installed files (ledger size ${installedFiles.length})`);
        void saveInstalledFiles();
    }
}

/** Canonical paths still referenced by a current sequence record or by live playback
 *  (the worker reports its pinned set on pstatus). The union is the GC keep-set. */
function referencedFileSet(): Set<string> {
    const keep = new Set<string>();
    for (const s of curSequences) {
        for (const f of [s.files?.fseq, s.files?.audio, s.files?.video, s.files?.thumb]) {
            const p = canonFile(f);
            if (p) keep.add(p);
        }
    }
    for (const f of curStatus.player?.referencedFiles ?? []) {
        const p = canonFile(f);
        if (p) keep.add(p);
    }
    return keep;
}

async function runGcSweep(): Promise<void> {
    if (installedFiles.length === 0) return;
    // Wait until the worker has reported playback state at least once, so we know the
    // live pinned set rather than assuming nothing is playing.
    if (!curStatus.player) return;

    const keep = referencedFileSet();
    const fsp = await import('fs/promises');
    const remaining: InstalledFileEntry[] = [];
    let deleted = 0;
    for (const entry of installedFiles) {
        if (keep.has(entry.path)) {
            remaining.push(entry); // active or mid-play — keep tracking
            continue;
        }
        try {
            await fsp.unlink(entry.path);
            deleted += 1;
        } catch (e) {
            const code = (e as { code?: string })?.code;
            if (code === 'ENOENT') {
                deleted += 1; // already gone; drop from ledger
            } else {
                remaining.push(entry); // EBUSY/EPERM/etc — keep, retry next sweep
            }
        }
    }
    if (deleted > 0) {
        installedFiles = remaining;
        console.log(`[cloud-gc] swept ${deleted} files (${installedFiles.length} tracked)`);
        void saveInstalledFiles();
    }
}

const derivedAudioItem = (s: SequenceRecord) => ({ audio: s.files?.audio, normalize: s.settings?.normalize });

/** Drop derived audio no current record maps to. Rides the cloud gc trigger. */
async function pruneStaleDerivedAudioNow(): Promise<void> {
    const showFolder = getCurrentShowFolder();
    if (!showFolder) return;
    const live = curSequences.filter((s) => !s.deleted).map(derivedAudioItem);
    await pruneStaleDerivedAudio(showFolder, live).catch((e) => console.warn('[DerivedAudio] prune failed:', e));
}

export function getSequenceThumbnail(id: string) {
    const seq = curSequences?.find((s) => s.id === id);
    if (seq?.files?.thumb) {
        if (path.isAbsolute(seq.files.thumb)) {
            return seq.files.thumb;
        }
        const sf = getCurrentShowFolder();
        if (sf) {
            return path.join(sf, seq.files.thumb);
        }
        return seq.files.thumb;
    }
    return undefined;
}

export function isScheduleActive(): boolean {
    const player = curStatus.player;
    // A graceful stop is still playing until its song and outro finish.
    if (!player || (player.status !== 'Playing' && player.status !== 'Stopping')) return false;
    const nowPlaying = player.now_playing;
    return !!(nowPlaying && nowPlaying.type === 'Scheduled');
}

/** The baked song order of a playback item, from the worker that holds it. */
export async function getPlaybackItemOrder(key: string): Promise<PlaybackItemOrder | undefined> {
    return await rpcc?.call('getPlaybackItemOrder', { key });
}

/** Re-push the Remote Falcon song list; resolves with Remote Falcon's own
 *  answer, so the caller can show a refusal rather than claim success. */
export async function resyncViewerControl(): Promise<ViewerControlResyncResult> {
    try {
        return (await rpcc?.call('resyncViewerControl', {})) ?? { ok: false, message: 'The player is not running' };
    } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
}

/**
 * Tell player RPC to stop playing (for shutdown).
 */
export async function stopPlayerPlayback(): Promise<boolean> {
    try {
        const res = await rpcc?.call('stopPlayback', {});
        return !!res;
    } catch (err) {
        console.error(`Failed to stop player playback: ${err}`);
        return false;
    }
}

/** Show-data writes and show-folder loads run one at a time, so a load's disk
 *  read can't overwrite a write that landed while it was in flight. */
let showDataChain: Promise<unknown> = Promise.resolve();
function withShowData<T>(fn: () => Promise<T>): Promise<T> {
    const next = showDataChain.then(fn);
    showDataChain = next.catch(() => {});
    return next;
}

/** Store and announce playlists changed by a delete elsewhere. Runs inside the show-data chain. */
async function storeCascadedPlaylists(changed: PlaylistRecord[]): Promise<void> {
    if (!changed.length) return;
    curPlaylists = mergePlaylists(changed, curPlaylists);
    const showFolder = getCurrentShowFolder();
    if (showFolder) await savePlaylistsAPI(showFolder, curPlaylists);
    const filtered = curPlaylists.filter((r) => r.deleted !== true);
    safeSend(updateWindow, 'update:playlist', filtered);
    broadcastToWebSocket('playlists', filtered);
}

/** Store and announce schedules changed by a delete elsewhere. Runs inside the show-data chain. */
async function storeCascadedSchedules(changed: ScheduledPlaylist[]): Promise<void> {
    if (!changed.length) return;
    curSchedule = mergeSchedule(changed, curSchedule);
    const showFolder = getCurrentShowFolder();
    if (showFolder) await saveScheduleAPI(showFolder, curSchedule);
    const filtered = curSchedule.filter((r) => r.deleted !== true);
    safeSend(updateWindow, 'update:schedule', filtered);
    broadcastToWebSocket('schedule', filtered);
}

// Exported handler functions that can be called from both IPC and REST endpoints
export function updatePlaylistsHandler(recs: PlaylistRecord[]): Promise<PlaylistRecord[]> {
    return withShowData(async () => {
        const uppl = recs.map((r) => {
            return { ...r, updatedAt: Date.now() };
        });
        const updList = mergePlaylists(uppl, curPlaylists);
        const showFolder = getCurrentShowFolder();
        if (showFolder) {
            await savePlaylistsAPI(showFolder, updList);
        }
        curPlaylists = updList;
        const filtered = updList.filter((r) => r.deleted !== true);
        safeSend(updateWindow, 'update:playlist', filtered);
        broadcastToWebSocket('playlists', filtered);
        // A deleted playlist takes its schedules with it
        const gone = new Set(uppl.filter((r) => r.deleted).map((r) => r.id));
        const cascaded = cascadePlaylistDeletes(gone, curSchedule);
        await storeCascadedSchedules(cascaded);
        scheduleUpdated(
            undefined,
            `${uppl.length} playlist(s), ${gone.size} deleted, ${cascaded.length} schedule(s) cascaded`,
        );
        return filtered;
    });
}

export function updateScheduleHandler(recs: ScheduledPlaylist[]): Promise<ScheduledPlaylist[]> {
    return withShowData(async () => {
        const uppl = recs.map((r) => {
            return { ...r, updatedAt: Date.now() };
        });
        const updList = mergeSchedule(uppl, curSchedule);
        const showFolder = getCurrentShowFolder();
        if (showFolder) {
            await saveScheduleAPI(showFolder, updList);
        }
        curSchedule = updList;
        const filtered = updList.filter((r) => r.deleted !== true);
        safeSend(updateWindow, 'update:schedule', filtered);
        broadcastToWebSocket('schedule', filtered);
        scheduleUpdated(undefined, `${uppl.length} schedule(s), ${uppl.filter((r) => r.deleted).length} deleted`);
        return filtered;
    });
}

/** Adopt cloud-managed player settings (one-way show-builder -> player). Each
 *  of the three groups is taken only when the cloud's `*_updated` stamp beats
 *  the locally-recorded one, so a player-side override survives until a fresh
 *  show-builder save supersedes it. Adopted settings are persisted, the
 *  per-group stamps advanced, and the merged result pushed to the renderer +
 *  playback worker. */
export async function updateSettingsHandler(cloud: CloudPlayerSettings): Promise<void> {
    const showFolder = getCurrentShowFolder();
    const current = getSettingsCache();
    if (!showFolder || !current) return;

    const metaPath = settingsPath(showFolder, 'playbackSettingsCloudMeta.json');
    const meta = await loadCloudSettingsMeta(metaPath);
    const next: PlaybackSettings = { ...current };
    const newMeta = { ...meta };
    const adopted: string[] = [];

    if (
        cloud.playback_settings &&
        cloud.playback_settings_updated !== undefined &&
        cloud.playback_settings_updated > (meta.playback ?? 0)
    ) {
        next.audioSyncAdjust = cloud.playback_settings.audioSyncAdjust;
        next.backgroundSequence = cloud.playback_settings.backgroundSequence;
        next.jukebox = cloud.playback_settings.jukebox;
        newMeta.playback = cloud.playback_settings_updated;
        adopted.push('playback');
    }
    if (
        cloud.volume_control &&
        cloud.volume_control_updated !== undefined &&
        cloud.volume_control_updated > (meta.volume ?? 0)
    ) {
        next.volumeControl = cloud.volume_control;
        newMeta.volume = cloud.volume_control_updated;
        adopted.push('volume');
    }
    if (
        cloud.viewer_control_state &&
        cloud.viewer_control_state_updated !== undefined &&
        cloud.viewer_control_state_updated > (meta.viewerControl ?? 0)
    ) {
        next.viewerControl = cloud.viewer_control_state;
        newMeta.viewerControl = cloud.viewer_control_state_updated;
        adopted.push('viewerControl');
    }

    if (cloud.show_name && cloud.show_name !== lastShowName) {
        lastShowName = cloud.show_name;
        adopted.push('show_name');
    }

    if (adopted.length === 0) return;

    applySettingsFromRenderer(settingsPath(showFolder, 'playbackSettings.json'), next);
    await saveCloudSettingsMeta(metaPath, newMeta);
    syncAudioOutputsFromSettings(next);
    syncMatrixWindowsFromSettings(next);
    safeSend(updateWindow, 'update:playbacksettings', next);
    broadcastToWebSocket('playbackSettings', next);
    playWorker?.postMessage({ type: 'settings', settings: next } as PlayerCommand);
    console.log(`[cloud-settings] adopted from cloud: ${adopted.join(', ')}`);
}

let updateWindow: BrowserWindow | null = null;
let playWorker: Worker | null = null;

let currentHomeServerUrl: string | undefined;
/** Cached so the home-URL listener can resend `cloudidentity` without
 *  rebuilding the rest from disk. */
let lastAppliedCloudCfg: CloudConfig | undefined;

/** Common sequence-upsert path used by both the renderer-driven IPC and the cloud
 *  content sync. Runs `mergeSequences`, persists, broadcasts to renderer + WS, kicks
 *  the playback worker, and refreshes the cloud worker's local-sequences cache. */
function commitSequenceUpdates(uppl: SequenceRecord[]): Promise<SequenceRecord[]> {
    return withShowData(() => commitSequenceUpdatesInner(uppl));
}
async function commitSequenceUpdatesInner(uppl: SequenceRecord[]): Promise<SequenceRecord[]> {
    const showFolder = getCurrentShowFolder();
    // Content that is new to the show, or re-rendered to a new file, is content
    // the devices do not have yet. A re-render lands at a new versioned path,
    // so comparing the fseq path catches both.
    const wasFseq = new Map((curSequences ?? []).map((r) => [r.id, r.files?.fseq]));
    const newlyRendered = uppl
        .filter((r) => !r.deleted && r.files?.fseq && wasFseq.get(r.id) !== r.files.fseq)
        .map((r) => r.files!.fseq!);

    const updList = mergeSequences(uppl, curSequences ?? []);
    if (showFolder) {
        await saveSequencesAPI(showFolder, updList);
    }
    curSequences = updList;
    const filtered = updList.filter((r) => r.deleted !== true);
    safeSend(updateWindow, 'update:sequences', filtered);
    broadcastToWebSocket('sequences', filtered);
    // A deleted song leaves every playlist and schedule that named it, whoever deleted it.
    const gone = new Set(uppl.filter((r) => r.deleted).map((r) => r.id));
    const cascade = cascadeSequenceDeletes(gone, curPlaylists, curSchedule);
    await storeCascadedPlaylists(cascade.playlists);
    await storeCascadedSchedules(cascade.schedules);
    scheduleUpdated(
        undefined,
        `${uppl.length} sequence(s), ${gone.size} deleted, ${cascade.playlists.length} playlist(s) and ${cascade.schedules.length} schedule(s) cascaded`,
    );
    updateCloudWorkerSequences(curSequences);
    if (newlyRendered.length) queueContentForDistribution(newlyRendered);
    return filtered;
}

/** Cloud installs are committed in batches. Each commit rewrites sequences.json,
 *  pushes the full sequence list to the renderer + web clients, restarts the
 *  playback queue (schedupdate) and refreshes the cloud worker's snapshot. */
const INSTALL_COMMIT_MIN_INTERVAL_MS = 1000;
let pendingInstalls = new Map<string, { record: SequenceRecord; showFolder: string | null | undefined }>();
let installCommitTimer: NodeJS.Timeout | undefined;
let lastInstallCommitAt = 0;

async function flushPendingInstalls(): Promise<void> {
    if (installCommitTimer) {
        clearTimeout(installCommitTimer);
        installCommitTimer = undefined;
    }
    lastInstallCommitAt = Date.now();
    const folder = getCurrentShowFolder();
    const queued = [...pendingInstalls.values()];
    pendingInstalls = new Map();
    const batch = queued.filter((p) => p.showFolder === folder).map((p) => p.record);
    if (batch.length !== queued.length) {
        console.warn(
            `[cloud-install] dropped ${queued.length - batch.length} queued installs from a previous show folder`,
        );
    }
    if (batch.length === 0) return;
    // Same code path the renderer uses when it adds a song.
    try {
        await commitSequenceUpdates(batch);
    } catch (e) {
        console.error('[cloud-install] commit failed:', e);
        return;
    }
    // Track the newly-installed files. A re-render lands at a new versioned path,
    // so the old file stops being referenced and the next sweep reclaims it.
    for (const record of batch) trackInstalledFiles(record);
}

function queueInstallCommit(record: SequenceRecord): void {
    pendingInstalls.set(record.id, { record, showFolder: getCurrentShowFolder() });
    if (installCommitTimer) return; // armed; it will commit whatever is queued
    const since = Date.now() - lastInstallCommitAt;
    if (since >= INSTALL_COMMIT_MIN_INTERVAL_MS) {
        void flushPendingInstalls();
        return;
    }
    installCommitTimer = setTimeout(() => void flushPendingInstalls(), INSTALL_COMMIT_MIN_INTERVAL_MS - since);
}

/** Sequence upsert shared by the renderer IPC and the server-worker RPC.
 *  API clients may send show-relative file names and omit ids. */
export async function putSequencesWithDurations(recs: SequenceRecord[]): Promise<SequenceRecord[]> {
    const showFolder = getCurrentShowFolder();
    const uppl = recs.map((r) => {
        return { ...r, updatedAt: Date.now() };
    });
    for (const ups of uppl) {
        if (!ups.id) ups.id = crypto.randomUUID();
        if (!ups.instanceId) ups.instanceId = crypto.randomUUID();
        if (!ups.work) {
            const base = ups.files?.fseq ? path.basename(ups.files.fseq, path.extname(ups.files.fseq)) : '';
            ups.work = { title: base, artist: '', length: 0 };
        }
        if (ups.files && showFolder) {
            for (const key of ['fseq', 'audio', 'thumb'] as const) {
                const p = ups.files[key];
                if (p && !path.isAbsolute(p)) ups.files[key] = path.join(showFolder, p);
            }
        }
        // Pin the normalization choice: new local songs take the setting default,
        // edits that omit it keep the record's value. Cloud songs arrive normalized.
        if (!ups.cloud && ups.settings?.normalize === undefined) {
            const existing = curSequences?.find((s) => s.id === ups.id);
            const normalize = existing?.settings?.normalize ?? getSettingsCache()?.normalizeNewSongs ?? false;
            ups.settings = { ...(ups.settings ?? {}), normalize };
        }
        // A committed song must be playable, so its derived audio is built before save.
        if (!ups.deleted && ups.files?.audio && showFolder) {
            try {
                await deriveAudioForRecord(derivedAudioItem(ups), showFolder);
            } catch (err) {
                const title = ups.work?.title || path.basename(ups.files.audio);
                throw new Error(
                    `Cannot derive playable audio for "${title}": ${err instanceof Error ? err.message : String(err)}`,
                    { cause: err },
                );
            }
        }
        // Logged only; a mismatch never blocks a save.
        if (!ups.deleted && ups.files?.fseq) {
            void checkSongFiles({ fseq: ups.files.fseq, audio: ups.files.audio }, { log: true });
        }
        if (!ups?.work?.length && ups.files?.fseq) {
            // best-effort: a corrupt fseq shouldn't fail the whole upsert
            try {
                const fseq = new FSEQReaderAsync(ups.files.fseq);
                await fseq.open();
                const frameTime = fseq.header!.msperframe; // 50 -> 20FPS, 25 -> 40 FPS, 20 -> 50 FPS, 10 -> 100 FPS
                const nframes = fseq.header!.frames;
                ups.work.length = (frameTime * nframes) / 1000;
                await fseq.close();
            } catch (e) {
                console.warn(`[sequences] could not read FSEQ header for ${ups.files.fseq}:`, e);
            }
        }
    }
    return await commitSequenceUpdates(uppl);
}

// Passes our current info to the player
//  (We may not always do this, if we do not wish to disrupt the playback)
// `why` names what changed, so a schedule the player reinstalls mid-show can be traced to its source.
function scheduleUpdated(forceRestart?: boolean, why = 'show folder') {
    console.log(`[show-data] schedule update: ${why}`);
    playWorker?.postMessage({
        type: 'schedupdate',
        seqs: curSequences,
        pls: curPlaylists,
        showFolder: getCurrentShowFolder() ?? '<no show folder yet>',
        sched: curSchedule.filter((e) => !e.deleted),
        forceRestart,
    } satisfies PlayerCommand);
}

export async function loadShowFolder(forceRestart?: boolean) {
    const showFolder = getCurrentShowFolder();
    if (!showFolder) {
        return;
    }

    // Immediately clear cached show data so stale data is not sent to frontend.
    clearShowData();

    // Reset combined player status.
    curStatus = {};
    syncPowerBlock(undefined);
    curErrors = [];
    // Flush out any pending writes (e.g. downloads) to show data in previous folder.
    // These commit through withShowData, so this must happen before taking it.
    await flushPendingInstalls();

    await withShowData(() => loadShowData(showFolder, forceRestart));
}

async function loadShowData(showFolder: string, forceRestart?: boolean) {
    // All our JSON lives under `.ezplayer/` in the show folder.
    await ensureEzplayerSubdir(showFolder);
    await loadInstalledFiles(showFolder);
    resetControllerOps();
    resetViewerStatsStore();
    await loadControllerRecords(showFolder);
    await loadNetworkPolicies(showFolder);

    curSequences = await loadSequencesAPI(showFolder);
    // Derived audio is disposable; rebuild whatever is missing (recipe bump, deleted
    // files) in the background.
    void reconcileDerivedAudio(curSequences.filter((s) => !s.deleted).map(derivedAudioItem), showFolder);
    curPlaylists = await loadPlaylistsAPI(showFolder);
    curSchedule = await loadScheduleAPI(showFolder);
    await loadSettingsFromDisk(settingsPath(showFolder, 'playbackSettings.json'));
    const cloudConfig = await loadCloudConfigFromDisk(settingsPath(showFolder, 'cloud-config.json'));
    await loadViewerStatsFromDisk(settingsPath(showFolder, 'viewer-stats.json'));
    publishViewerStats();
    const cloudActive = cloudConfig.cloudEnabled !== false;
    setCloudRemoteControlEnabled(cloudConfig.cloudRemoteControlEnabled !== false);
    setCloudAudioMode(cloudConfig.cloudAudioMode ?? 'auto');
    setCloudWorkerConfig(
        cloudActive ? cloudConfig.cloudServiceUrl : '',
        cloudActive ? cloudConfig.playerIdToken : '',
        showFolder,
        curSequences,
        cloudConfig.layoutMeta,
        cloudConfig.layoutSource,
        {
            registrationIntervalMs: cloudConfig.cloudPollIntervals?.registrationMs,
            manifestIntervalMs: cloudConfig.cloudPollIntervals?.manifestMs,
        },
        cloudConfig.cloudPollMode,
        cloudConfig.cloudPollSchedule,
    );

    safeSend(updateWindow, 'update:cloudConfig', cloudConfig);
    safeSend(updateWindow, 'update:cloudStatus', getCurrentCloudStatus());
    broadcastToWebSocket('cloudConfig', cloudConfig);
    broadcastToWebSocket('cloudStatus', getCurrentCloudStatus());
    // Web/cloud clients have no IPC getVersions — the snapshot carries it.
    broadcastToWebSocket('versions', ezpVersions);

    safeSend(updateWindow, 'update:showFolder', showFolder);
    safeSend(
        updateWindow,
        'update:sequences',
        curSequences.filter((s) => !s.deleted),
    );
    safeSend(
        updateWindow,
        'update:playlist',
        curPlaylists.filter((s) => !s.deleted),
    );
    safeSend(
        updateWindow,
        'update:schedule',
        curSchedule.filter((s) => !s.deleted),
    );
    applyStatusSummary();
    safeSend(updateWindow, 'update:combinedstatus', curStatus);
    safeSend(updateWindow, 'update:playbacksettings', getSettingsCache());

    // Broadcast via WebSocket (for React web app)
    broadcastToWebSocket('showFolder', showFolder);
    // Player apps belong to the show: stop the old show's, start this one's.
    await appsLoadShow(showFolder);
    void publishRemoteAccessAvailability();
    broadcastToWebSocket(
        'sequences',
        curSequences.filter((s) => !s.deleted),
    );
    broadcastToWebSocket(
        'playlists',
        curPlaylists.filter((s) => !s.deleted),
    );
    broadcastToWebSocket(
        'schedule',
        curSchedule.filter((s) => !s.deleted),
    );
    broadcastToWebSocket('cStatus', curStatus.content);
    broadcastToWebSocket('nStatus', curStatus.controller);
    broadcastToWebSocket('pStatus', curStatus.player);

    const settings = getSettingsCache();
    if (settings) {
        syncAudioOutputsFromSettings(settings);
        syncMatrixWindowsFromSettings(settings);
        playWorker?.postMessage({
            type: 'settings',
            settings,
        } as PlayerCommand);
        broadcastToWebSocket('playbackSettings', settings);
    }
    // ezvc lives in the playback worker but the cloud identity is only
    // visible here; push it alongside the cloud-worker config.
    lastAppliedCloudCfg = cloudConfig;
    playWorker?.postMessage({
        type: 'cloudidentity',
        cloudUrl: cloudActive ? cloudConfig.cloudServiceUrl : '',
        playerIdToken: cloudActive ? cloudConfig.playerIdToken : '',
        liveUrl: cloudActive ? currentHomeServerUrl : undefined,
    } as PlayerCommand);
    configureViewerStatsSync({
        cloudUrl: cloudActive ? cloudConfig.cloudServiceUrl : '',
        liveUrl: cloudActive ? currentHomeServerUrl : undefined,
        playerToken: cloudActive ? cloudConfig.playerIdToken : '',
    });
    scheduleUpdated(forceRestart);
}

function resendCloudIdentity(): void {
    const cfg = lastAppliedCloudCfg;
    if (!cfg) return;
    const cloudActive = cfg.cloudEnabled !== false;
    playWorker?.postMessage({
        type: 'cloudidentity',
        cloudUrl: cloudActive ? cfg.cloudServiceUrl : '',
        playerIdToken: cloudActive ? cfg.playerIdToken : '',
        liveUrl: cloudActive ? currentHomeServerUrl : undefined,
    } as PlayerCommand);
    configureViewerStatsSync({
        cloudUrl: cloudActive ? cfg.cloudServiceUrl : '',
        liveUrl: cloudActive ? currentHomeServerUrl : undefined,
        playerToken: cloudActive ? cfg.playerIdToken : '',
    });
}

const handlers: MainRPCAPI = {
    add: ({ a, b }) => a + b,
    fail: ({ msg }) => {
        throw new Error(msg);
    },
};

/** Bundled ffmpeg for the cloud worker's rights scan; undefined when the
 *  binary is missing (scan degrades to CRC + tag identifiers). */
function ffmpegPathForRightsScan(): string | undefined {
    try {
        return resolveFfmpegBinary();
    } catch (e) {
        console.warn('[cloud-command] ffmpeg unavailable for rights scan:', (e as Error).message);
        return undefined;
    }
}

/** Single dispatcher for renderer-issued cloud commands. New verbs only need a
 *  variant on `CloudCommand` and a case here. The renderer hits this via either
 *  `ipcCloudCommand` (electron) or the koa server-worker's RPC route (embedded).
 *  Async verbs return a promise so the electron IPC path can surface errors. */
export function dispatchCloudCommand(cmd: CloudCommand): void | Promise<void> {
    switch (cmd.type) {
        case 'syncNow':
            // Pull the manifest. The worker auto-fetches layout at the head of each
            // manifest tick when in cloud-managed mode (cheap when nothing's stale).
            manifestPollNow();
            break;
        case 'fetchLayoutNow':
            fetchLayoutNow();
            break;
        case 'uploadLayoutNow':
            uploadLayoutNow();
            break;
        case 'pollNow':
            pollCloudNow();
            break;
        case 'setPlayerIdToken':
            applyPlayerIdToken(cmd.token);
            break;
        case 'rotatePlayerToken':
            return applyRotatePlayerToken();
        case 'setCloudServiceUrl':
            applyCloudServiceUrl(cmd.url);
            break;
        case 'setLayoutSource':
            applyLayoutSource(cmd.mode);
            break;
        case 'setCloudEnabled':
            applyCloudEnabled(cmd.enabled);
            break;
        case 'setCloudRemoteControlEnabled':
            applyCloudRemoteControlEnabled(cmd.enabled);
            break;
        case 'setCloudAudioMode':
            applyCloudAudioMode(cmd.mode);
            break;
        case 'setCloudPolling':
            applyCloudPolling({
                mode: cmd.mode,
                schedule: cmd.schedule,
                intervals: cmd.intervals,
            });
            break;
        case 'controllerCommand':
            // Fire-and-forget: results reach clients via the broadcast state.
            void dispatchControllerCommand(cmd.command, 'cloud');
            break;
        case 'scanMediaRights':
            scanMediaRightsNow(getSettingsCache()?.mediaFolder, ffmpegPathForRightsScan());
            break;
        default: {
            const _exhaustive: never = cmd;
            console.warn('[cloud-command] unknown verb', _exhaustive);
        }
    }
}

/** Push the current cloud config to the worker. Wraps the long argument list in
 *  one place so applyXxx helpers don't need to know about every field. */
function reconfigureCloudWorker(cfg: CloudConfig) {
    const cloudActive = cfg.cloudEnabled !== false;
    setCloudRemoteControlEnabled(cfg.cloudRemoteControlEnabled !== false);
    setCloudAudioMode(cfg.cloudAudioMode ?? 'auto');
    setCloudWorkerConfig(
        cloudActive ? cfg.cloudServiceUrl : '',
        cloudActive ? cfg.playerIdToken : '',
        getCurrentShowFolder() ?? '',
        curSequences,
        cfg.layoutMeta,
        cfg.layoutSource,
        {
            registrationIntervalMs: cfg.cloudPollIntervals?.registrationMs,
            manifestIntervalMs: cfg.cloudPollIntervals?.manifestMs,
        },
        cfg.cloudPollMode,
        cfg.cloudPollSchedule,
        getSettingsCache()?.mediaFolder,
        ffmpegPathForRightsScan(),
    );
    playWorker?.postMessage({
        type: 'cloudidentity',
        cloudUrl: cloudActive ? cfg.cloudServiceUrl : '',
        playerIdToken: cloudActive ? cfg.playerIdToken : '',
        liveUrl: cloudActive ? currentHomeServerUrl : undefined,
    } as PlayerCommand);
    configureViewerStatsSync({
        cloudUrl: cloudActive ? cfg.cloudServiceUrl : '',
        liveUrl: cloudActive ? currentHomeServerUrl : undefined,
        playerToken: cloudActive ? cfg.playerIdToken : '',
    });
}

function broadcastCloudConfig(cfg: CloudConfig) {
    safeSend(updateWindow, 'update:cloudConfig', cfg);
    broadcastToWebSocket('cloudConfig', cfg);
}

setViewerStatsBroadcaster((summary) => {
    safeSend(updateWindow, 'update:viewerStats', summary);
    broadcastToWebSocket('viewerStats', summary);
});

/** Update the persisted layout-source mode (`xlights` or `cloud`). Reconfigures the
 *  worker so it knows whether to auto-fetch layout at the head of each manifest tick. */
export function applyLayoutSource(mode: 'xlights' | 'cloud') {
    const cfg = updateCloudConfig({ layoutSource: mode });
    reconfigureCloudWorker(cfg);
    broadcastCloudConfig(cfg);
}

/** Update polling configuration (mode / schedule / intervals). Each field is
 *  optional: omitting preserves the existing value (the user wants to be able
 *  to change one knob without re-sending the others). An empty schedule array
 *  explicitly clears the schedule; `undefined` preserves it. */
export function applyCloudPolling(patch: {
    mode?: 'always' | 'scheduled';
    schedule?: CloudPollScheduleEntry[];
    intervals?: { registrationMs?: number; manifestMs?: number };
}) {
    const next: Partial<CloudConfig> = {};
    if (patch.mode !== undefined) next.cloudPollMode = patch.mode;
    if (patch.schedule !== undefined) next.cloudPollSchedule = patch.schedule;
    if (patch.intervals !== undefined) next.cloudPollIntervals = patch.intervals;
    const cfg = updateCloudConfig(next);
    reconfigureCloudWorker(cfg);
    broadcastCloudConfig(cfg);
}

/** Pause/resume the cloud worker. Pausing keeps URL/token saved but parks all polling
 *  and downloads. Implemented by passing empty url/token to the worker — the worker
 *  already short-circuits everything on either being empty. */
export function applyCloudEnabled(enabled: boolean) {
    const cfg = updateCloudConfig({ cloudEnabled: enabled });
    reconfigureCloudWorker(cfg);
    broadcastCloudConfig(cfg);
}

/** Allow / refuse cloud remote control. */
export function applyCloudRemoteControlEnabled(enabled: boolean) {
    const cfg = updateCloudConfig({ cloudRemoteControlEnabled: enabled });
    reconfigureCloudWorker(cfg);
    broadcastCloudConfig(cfg);
}

/** Persist the cloud live-audio policy and push it to the server worker,
 *  which owns the audio bridge and pump. */
export function applyCloudAudioMode(mode: CloudAudioMode) {
    const cfg = updateCloudConfig({ cloudAudioMode: mode });
    reconfigureCloudWorker(cfg);
    broadcastCloudConfig(cfg);
}

/** Update the persisted player ID token and reconfigure the cloud poller. Called from
 *  the renderer (electron IPC) and from the embedded UI (koa worker → RPC). */
export function applyPlayerIdToken(token: string) {
    const cfg = updateCloudConfig({ playerIdToken: token ?? '' });
    reconfigureCloudWorker(cfg);
    broadcastCloudConfig(cfg);
}

/** Update the persisted cloud service URL and reconfigure the cloud poller. */
export function applyCloudServiceUrl(url: string) {
    const cfg = updateCloudConfig({ cloudServiceUrl: url ?? '' });
    reconfigureCloudWorker(cfg);
    broadcastCloudConfig(cfg);
}

/** One-click token rotation. Mints a fresh token, asks the cloud to move the
 *  registration onto it (child rows and home-server binding follow), then
 *  adopts it locally via the normal setPlayerIdToken path. The old token —
 *  and any control URL/QR carrying it — stops working the moment the cloud
 *  transaction lands. Throws on any failure; the local token is untouched. */
export async function applyRotatePlayerToken(): Promise<void> {
    const cfg = getCloudConfigCache();
    const oldToken = cfg.playerIdToken;
    const cloudUrl = cfg.cloudServiceUrl;
    if (!oldToken || !cloudUrl) throw new Error('No registered player token to rotate');
    const newToken = crypto.randomUUID();
    const base = cloudUrl.endsWith('/') ? cloudUrl : `${cloudUrl}/`;
    const res = await fetch(`${base}api/${CLOUD_API_ENDPOINTS.ROTATE_TOKEN}${oldToken}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ new_token: newToken }),
        signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Token rotation failed: HTTP ${res.status}`);
    applyPlayerIdToken(newToken);
}

export async function registerContentHandlers(mainWindow: BrowserWindow | null, nPlayWorker: Worker) {
    updateWindow = mainWindow;
    playWorker = nPlayWorker;

    // A floating matrix window was dragged: remember where it is.
    setMatrixWindowMovedHandler((id, x, y) => {
        const showFolder = getCurrentShowFolder();
        const current = getSettingsCache();
        const outputs = current?.virtualMatrixOutputs;
        if (!showFolder || !current || !outputs?.some((o) => o.id === id)) return;
        const next = {
            ...current,
            virtualMatrixOutputs: outputs.map((o) => (o.id === id ? { ...o, windowX: x, windowY: y } : o)),
        };
        applySettingsFromRenderer(settingsPath(showFolder, 'playbackSettings.json'), next);
        syncMatrixWindowsFromSettings(next);
        safeSend(updateWindow, 'update:playbacksettings', next);
        broadcastToWebSocket('playbackSettings', next);
        playWorker?.postMessage({ type: 'settings', settings: next } as PlayerCommand);
    });

    ipcMain.handle('ipcUIConnect', async (_event): Promise<UIConnectSnapshot> => {
        await loadShowFolder();
        // Return the initial state directly — the invoke reply cannot be lost,
        // unlike update:* pushes racing the renderer's listener registration.
        return {
            showFolder: getCurrentShowFolder() ?? undefined,
            sequences: (curSequences ?? []).filter((s) => !s.deleted),
            playlists: (curPlaylists ?? []).filter((p) => !p.deleted),
            schedule: (curSchedule ?? []).filter((e) => !e.deleted),
            combinedStatus: curStatus,
            playbackSettings: getSettingsCache() ?? undefined,
            cloudConfig: getCloudConfigCache(),
            cloudStatus: getCurrentCloudStatus(),
            controllerops: getControllerOpsState(),
            remoteAccess: await getRemoteAccessAvailability(),
            settingsLinks: getSettingsLinks(),
            appSettings: getAppSettingsState(),
            viewerStats: getViewerStatsSummary(),
        };
    });
    ipcMain.handle('ipcUIDisconnect', async (_event): Promise<void> => {
        return Promise.resolve();
    });

    ipcMain.handle('ipcUIChooseShowFolder', async (_event): Promise<string> => {
        const sf = await pickAnotherShowFolder();
        await loadShowFolder();
        return sf!;
    });
    ipcMain.handle(
        'ipcUIChooseCloudShowFolder',
        async (_event): Promise<{ folder: string; existingInstall: boolean }> => {
            const result = await pickCloudShowFolder();
            if (!result.folder) return { folder: '', existingInstall: false };
            const sf = result.folder;
            await ensureEzplayerSubdir(sf);
            // If the folder already has a cloud-config (existingInstall), obey it —
            // don't silently flip its layoutSource and don't trigger a layout fetch
            // that would overwrite their files. Only seed `layoutSource: 'cloud'`
            // on a fresh seed.
            //
            // Seed via a direct atomic write rather than going through the
            // load-then-update-then-await-loadShowFolder dance: that path raced
            // its own scheduleWrites against `loadShowFolder`'s second
            // `loadCloudConfigFromDisk` and sometimes left the file on disk
            // showing `layoutSource: 'xlights'` despite the user picking Cloud.
            // Writing the seed file synchronously up front means
            // `loadShowFolder` reads what we intended.
            if (!result.existingInstall) {
                const seedPath = settingsPath(sf, 'cloud-config.json');
                // Seed the production cloud URL so a fresh cloud bootstrap can
                // register without the user hand-typing it. Once the file exists,
                // loadCloudConfigFromDisk keeps this value (the FRESH default only
                // applies to a missing/empty file), so '' here left the URL blank.
                const seed = {
                    cloudServiceUrl: DEFAULT_CLOUD_SERVICE_URL,
                    playerIdToken: '',
                    layoutSource: 'cloud' as const,
                };
                await atomicWriteFile(seedPath, JSON.stringify(seed, null, 2));
            }
            await loadShowFolder();
            return { folder: sf, existingInstall: result.existingInstall };
        },
    );
    ipcMain.handle('ipcValidateShowDirectory', async (_event, showDirectory?: string) => {
        return await isValidShowDirectory(showDirectory ?? getCurrentShowFolder());
    });

    ipcMain.handle('ipcGetCloudSequences', async (_event): Promise<SequenceRecord[]> => {
        return Promise.resolve(curSequences);
    });
    ipcMain.handle('ipcPutCloudSequences', async (_event, recs: SequenceRecord[]): Promise<SequenceRecord[]> => {
        // TODO Cloud sync if that makes sense...
        // TODO calculate any effect on the schedule
        return await putSequencesWithDurations(recs);
    });

    ipcMain.handle('ipcAutoDetectSongFilesFromFseq', async (_event, fseqPath: string) => {
        const mediaFolder = getSettingsCache()?.mediaFolder;
        return autoDetectSongFilesFromFseq(fseqPath, { mediaFolder });
    });
    ipcMain.handle('ipcExtractAudioTagMetadata', async (_event, audioPath: string) => {
        return extractAudioTagMetadata(audioPath);
    });
    ipcMain.handle('ipcCheckSongFiles', async (_event, req: { id?: string; fseq?: string; audio?: string }) => {
        const rec = req?.id ? curSequences.find((s) => s.id === req.id) : undefined;
        return checkSongFiles({ fseq: req?.fseq ?? rec?.files?.fseq, audio: req?.audio ?? rec?.files?.audio });
    });
    ipcMain.handle('ipcBatchImportSequences', async (_event, fseqPaths: string[]) => {
        const mediaFolder = getSettingsCache()?.mediaFolder;
        return batchImportSequences(fseqPaths ?? [], {
            mediaFolder,
            showFolder: getCurrentShowFolder() ?? undefined,
            normalize: getSettingsCache()?.normalizeNewSongs,
            onProgress: (p) => safeSend(updateWindow, 'update:batchImportProgress', p),
            existingSequences: curSequences,
            putSequences: putSequencesWithDurations,
        });
    });
    ipcMain.handle('ipcBatchImportSequencesFromFolder', async (_event, folderPath: string) => {
        const mediaFolder = getSettingsCache()?.mediaFolder;
        return batchImportSequencesFromFolder(folderPath, {
            mediaFolder,
            showFolder: getCurrentShowFolder() ?? undefined,
            normalize: getSettingsCache()?.normalizeNewSongs,
            onProgress: (p) => safeSend(updateWindow, 'update:batchImportProgress', p),
            existingSequences: curSequences,
            putSequences: putSequencesWithDurations,
        });
    });

    ipcMain.handle('ipcGetCloudPlaylists', async (_event): Promise<PlaylistRecord[]> => {
        return Promise.resolve(curPlaylists);
        //return await loadPlaylistsAPI(showFolder);
    });
    ipcMain.handle('ipcPutCloudPlaylists', async (_event, recs: PlaylistRecord[]): Promise<PlaylistRecord[]> => {
        return await updatePlaylistsHandler(recs);
    });

    ipcMain.handle('ipcGetCloudSchedule', async (_event): Promise<ScheduledPlaylist[]> => {
        return Promise.resolve(curSchedule);
    });
    ipcMain.handle('ipcPutCloudSchedule', async (_event, recs: ScheduledPlaylist[]): Promise<ScheduledPlaylist[]> => {
        return await updateScheduleHandler(recs);
    });

    ipcMain.handle('ipcResyncViewerControl', async (_event): Promise<ViewerControlResyncResult> => {
        return await resyncViewerControl();
    });

    ipcMain.handle('ipcGetCloudStatus', async (_event): Promise<CombinedPlayerStatus> => {
        return await loadStatusAPI();
    });

    ipcMain.handle('ipcImmediatePlayCommand', async (_event, cmd: EZPlayerCommand): Promise<boolean> => {
        if (cmd.command === 'resetplayback') {
            // The user asked for this, so automatic reads give way to it.
            cancelQueuedAutomaticReads();
            // Reloading clears controller state an operation is still writing to.
            if (hasRunningControllerOps({ ignoreAutomatic: true })) {
                console.warn('[resetplayback] refused: a controller operation is running');
                return false;
            }
            await loadShowFolder(true);
            return true;
        }
        if (!playWorker) {
            console.log(`No player worker`);
            return false;
        }
        playWorker.postMessage({
            type: 'frontendcmd',
            cmd,
        } as PlayerCommand);
        return true;
    });
    ipcMain.on('ipcAudioOutputDevices', (_event, devices: AudioDevice[]) => {
        broadcastToWebSocket('audioOutputDevices', devices);
    });

    ipcMain.handle('ipcSetPlaybackSettings', async (_event, settings: PlaybackSettings): Promise<boolean> => {
        const showFolder = getCurrentShowFolder();
        if (showFolder) applySettingsFromRenderer(settingsPath(showFolder, 'playbackSettings.json'), settings);
        syncAudioOutputsFromSettings(settings);
        syncMatrixWindowsFromSettings(settings);
        playWorker?.postMessage({
            type: 'settings',
            settings,
        } as PlayerCommand);
        // Broadcast to all clients (Electron renderer and web app)
        safeSend(updateWindow, 'update:playbacksettings', settings);
        broadcastToWebSocket('playbackSettings', settings);
        return true;
    });

    ipcMain.handle('ipcGetServerStatus', async (_event) => {
        return getServerStatus();
    });

    // Cloud config / status
    ipcMain.handle('ipcGetCloudConfig', async (_event) => {
        return getCloudConfigCache();
    });
    ipcMain.handle('ipcCloudCommand', async (_event, cmd: CloudCommand) => {
        await dispatchCloudCommand(cmd);
    });
    ipcMain.handle('ipcAppSettingsCommand', async (_event, cmd: AppSettingsCommand) => {
        await dispatchAppSettingsCommand(cmd);
    });
    ipcMain.handle('ipcReportRendererError', async (_event, message: unknown, stack: unknown) => {
        console.error('[renderer-error]', message, stack ?? '');
        reportDiagEvent(
            'renderer-error',
            typeof message === 'string' ? message : String(message),
            typeof stack === 'string' ? stack : undefined,
        );
    });
    ipcMain.handle('ipcGetCloudConnStatus', async (_event) => {
        return getCurrentCloudStatus();
    });
    ipcMain.handle('ipcControllerCommand', async (_event, command: ControllerCommand) => {
        await dispatchControllerCommand(command, 'lan');
    });

    onCloudStatus((status) => {
        safeSend(updateWindow, 'update:cloudStatus', status);
        broadcastToWebSocket('cloudStatus', status);
    });

    onCStatus((cStatus) => {
        // Merge cloud worker's content view + restamp show/summary so Show
        // Status sees fresh sync times every poll, not only at scheduleUpdated.
        curStatus.content = { ...(curStatus.content ?? {}), ...cStatus };
        applyStatusSummary();
        safeSend(updateWindow, 'playback:cstatus', curStatus.content);
        safeSend(updateWindow, 'update:combinedstatus', curStatus);
        broadcastToWebSocket('cStatus', curStatus.content);
        // Opportunistic gc — runs whenever the worker reports back, no-op when
        // queue is empty or player isn't idle.
        void runGcSweep();
        void pruneStaleDerivedAudioNow();
    });

    onLayoutInstalled((layoutMeta) => {
        // Persist the cloud meta so future fetches can short-circuit when nothing
        // has changed (the worker uses this on the next setConfig).
        const cfg = updateCloudConfig({ layoutMeta });
        safeSend(updateWindow, 'update:cloudConfig', cfg);
        broadcastToWebSocket('cloudConfig', cfg);

        // Layout files (xlights_rgbeffects.xml / xlights_networks.xml plus anything
        // unpacked from the layout zip) just changed under us. Re-run the same
        // pipeline a "set show folder" runs: re-read all show JSON, broadcast,
        // push schedupdate to playback so models/coords get recomputed. Force
        // restart so any in-flight playback picks up the new layout.
        console.log('[cloud-install] layout changed — reloading show folder');
        void loadShowFolder(true);
    });

    onCloudPlaylists((playlists) => {
        // Run cloud-arrived playlists through the same merge path renderer-driven
        // writes use — last-write-wins by `updatedAt` against the local store.
        void updatePlaylistsHandler(playlists).catch((e) => {
            console.error('[cloud-install] playlists merge failed:', e);
        });
    });

    onCloudSchedule((schedule) => {
        void updateScheduleHandler(schedule).catch((e) => {
            console.error('[cloud-install] schedule merge failed:', e);
        });
    });

    // Cloud lost our viewer-control state (it restarted) — relay to the
    // playback worker so the ezvc poller re-pushes a full snapshot.
    onVcResync(() => {
        playWorker?.postMessage({ type: 'vcResync' } as PlayerCommand);
    });

    onHomeServerUrl((url) => {
        if (url === currentHomeServerUrl) return;
        currentHomeServerUrl = url;
        resendCloudIdentity();
    });

    onCloudSettings((settings) => {
        void updateSettingsHandler(settings).catch((e) => {
            console.error('[cloud-settings] settings adopt failed:', e);
        });
    });

    onInstallSequence(async (record) => {
        // If the cloud didn't provide a thumb but did give us audio, extract embedded
        // cover art the same way Add Song does. Writes a sibling image file in the show
        // folder root and stamps `cloud.thumb` so future manifest ticks don't loop.
        if (!record.files?.thumb && record.files?.audio) {
            try {
                const meta = await extractAudioTagMetadata(record.files.audio);
                if (meta.imageFile) {
                    record.files = { ...record.files, thumb: meta.imageFile };
                    record.cloud = {
                        ...(record.cloud ?? {}),
                        thumb: { file_id: `mp3:${path.basename(meta.imageFile)}`, file_time: Date.now() },
                    };
                }
            } catch (e) {
                console.warn('[cloud-install] cover-art extract failed:', e);
            }
        }
        queueInstallCommit(record);
    });

    /// Connection from player worker thread

    const rpcs = new RPCServer<MainRPCAPI>(playWorker, handlers);
    rpcc = new RPCClient<PlayWorkerRPCAPI>(playWorker);

    playWorker.on('message', (msg: WorkerToMainMessage) => {
        switch (msg.type) {
            case 'audioChunk': {
                if (msg.chunk.rtcOffsetMs !== undefined) setRtcOffset(msg.chunk.rtcOffsetMs);
                broadcastAudioChunk(msg.chunk, msg.volumeSF, msg.outputGains, msg.busGain);
                forwardBusAudio(msg.chunk);
                break;
            }
            case 'pixelpool': {
                updatePixelPool(msg.buffer, msg.manifest);
                setSongCheckLayoutChannels(msg.manifest?.totalChannels);
                break;
            }
            case 'pixelbuffer': {
                curFrameBuffer = msg.buffer;
                // Update server worker with new frame buffer
                if (msg.buffer) {
                    updateFrameBuffer(msg.buffer);
                }
                break;
            }
            case 'audiobuffer': {
                updateAudioBuffer(msg.buffer);
                break;
            }
            case 'stats': {
                safeSend(mainWindow, 'playback:stats', msg.stats);
                broadcastToWebSocket('playbackStatistics', msg.stats);
                break;
            }
            case 'cstatus': {
                // Merge instead of replace so cloud-content fields (files map, etc.) on
                // curStatus.content survive playback's status updates.
                const merged = { ...(curStatus.content ?? {}), ...msg.status };
                curStatus = { ...curStatus, content: merged, content_updated: Date.now() };
                safeSend(mainWindow, 'playback:cstatus', merged);
                broadcastToWebSocket('cStatus', merged);
                break;
            }
            case 'viewerPick': {
                recordLocalViewerPick(msg);
                break;
            }
            case 'viewerPickDropped': {
                recordLocalViewerPickDropped(msg);
                break;
            }
            case 'nstatus': {
                // Merge so any second writer's fields on curStatus.controller (e.g.
                // cross-source controller info) survive playback's pushes.
                const merged = { ...(curStatus.controller ?? {}), ...msg.status };
                curStatus = { ...curStatus, controller: merged, controller_updated: Date.now() };
                safeSend(mainWindow, 'playback:nstatus', merged);
                broadcastToWebSocket('nStatus', merged);
                refreshControllersNowAlive(msg.status);
                break;
            }
            case 'pstatus': {
                // The worker's pstatus is a complete snapshot of playback state.
                if (curStatus.player?.status === 'Stopped' && msg.status?.status !== 'Stopped') {
                    stopAutomaticReadsForPlayback();
                }
                curStatus = { ...curStatus, player: msg.status, player_updated: Date.now() };
                syncPowerBlock(msg.status);
                safeSend(mainWindow, 'playback:pstatus', msg.status);
                broadcastToWebSocket('pStatus', msg.status);
                break;
            }
            case 'modelCoordinates': {
                pushModelCoordinates(msg.coords3D, msg.coords2D, msg.viewObjects, msg.layoutSettings, msg.movingHeads);
                if (msg.controllers) setKnownControllers(msg.controllers);
                break;
            }
            case 'knownControllers': {
                setKnownControllers(msg.controllers);
                break;
            }
            case 'rpc': {
                rpcs.dispatchRequest(msg.rpc).catch((e) => {
                    console.error(`THIS SHOULD NOT HAPPEN - RPC should SEND ERROR BACK - ${e}`);
                });
                break;
            }
            case 'rpc-response': {
                rpcc!.dispatchResponse(msg.response);
                break;
            }
        }
    });
}

/**
 * Get current show data for sending to newly connected WebSocket clients
 * This allows the React web app to receive all existing data on first connection
 */
export function getCurrentShowData(): FullPlayerState {
    return {
        showFolder: getCurrentShowFolder() || undefined,
        sequences: curSequences.filter((seq) => !seq.deleted),
        playlists: curPlaylists.filter((pl) => !pl.deleted),
        schedule: curSchedule.filter((item) => !item.deleted),
        pStatus: curStatus.player,
        cStatus: curStatus.content,
        nStatus: curStatus.controller,
    };
}
