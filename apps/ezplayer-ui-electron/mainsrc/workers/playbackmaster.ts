import * as path from 'path';
import fsp from 'fs/promises';
import { parentPort, workerData } from 'worker_threads';
import { type Transferable } from 'node:worker_threads';

import type {
    PlayerCommand,
    PlayWorkerRPCAPI,
    MainRPCAPI,
    WorkerToMainMessage,
    PlaybackWorkerData,
    ViewObject,
    LayoutSettings,
} from './playbacktypes';
import { RPCClient, RPCServer } from './rpc';
import { ClockConverter } from '../../sharedsrc/ClockConverter';

import type {
    SequenceRecord,
    PlaylistRecord,
    ScheduledPlaylist,
    PlayAction,
    PlaybackActions,
    PlaybackLogDetail,
    PrefetchCacheStats,
    PlaybackStatistics,
    PlayingItem,
    PlayerPStatusContent,
    PlayerNStatusContent,
    PlaybackSettings,
    EZPlayerCommand,
    VcDropReason,
    VcSong,
    VcPlayingItem,
    VcScheduleEntry,
    KnownController,
    ControllerPortIntent,
    ControllerModelIntent,
    ControllerOutputIntent,
    ControllerSerialPortIntent,
    ControllerPanelMatrixIntent,
    ControllerVirtualMatrixIntent,
} from '@ezplayer/ezplayer-core';
import {
    AudioChunkRingBuffer,
    dropUnusedTrailingOutputs,
    getActiveViewerControlSchedule,
    getScheduleTimes,
    getSeqTimesMS,
    LatestFrameRingBuffer,
    PlayerRunState,
    modelSpreadsAcrossPorts,
    DEFAULT_REPEAT_MATCH,
    type RepeatMatch,
    portIntentFromModelIntents,
    songVolumeScale,
    resolveVolumeTargets,
    scheduledBrightness,
    COLOR_TEMPERATURE_NEUTRAL_K,
    type VolumeTarget,
    viewerControlBackends,
    viewerControlSchedule,
    type ViewerControlResyncResult,
} from '@ezplayer/ezplayer-core';

if (!parentPort) throw new Error('No parentPort in worker');

import {
    FSeqPrefetchCache,
    ModelRec,
    controllersFromParsedXlights,
    readControllersFromXlights,
    syncRemotesFromXlights,
    SyncRemoteTarget,
    ControllerState,
    type Sender,
    FrameReference,
    CacheStats,
    loadXmlFile,
    resolveShowAssetPath,
    ExplicitControllerDesc,
    readControllerRecordOverrides,
    OverlayConflictError,
    type OverlayLeaseInfo,
    overlayHolderLabel,
    PATTERN_PAYLOAD_MAX,
} from '@ezplayer/epp';

import {
    getAllLayoutGroups,
    getAllModelGroups,
    flattenModelGroups,
    getAllModelCoordinates,
    getAllMovingHeads,
    getAllViewObjects,
    getAllViewpoints,
    getControllersAndModelChannels,
    getLayoutSettings,
    GetNodeResult,
    SubModelResult,
    type ControllersAndModelChannels,
    type MhFixtureInfo,
    type ModelParseOptions,
    type XlControllerInfo,
    type XlModelChannelInfo,
    migrateToFormat,
} from 'xllayoutcalcs';
import { rulerFromLayout } from './layout-ruler.js';

// Unused-attribute warnings are only actionable in the parser library itself.
const PARSE_OPTS: ModelParseOptions = { warnUnusedAttrs: false };

import { buildInterleavedAudioChunkFromSegments, MP3PrefetchCache } from './mp3decodecache';
import { audioCacheSeconds, formatAudioLength, maxSongSeconds } from './audioLengthLimit';
import { AsyncBatchLogger } from './logger';

import { monitorEventLoopDelay, performance } from 'perf_hooks';
import { startAsyncCounts, startELDMonitor, startGCLogging } from './perfmon';
import { begin as hirezTimerBegin } from '../win-hirez-timer/winhirestimer';

import process from 'node:process';
import { networkInterfaces, totalmem } from 'node:os';
import { isIPv4 } from 'node:net';
import { OverallFrameSendStats, resetFrameSendStats, xbusySleep } from './framesend';
import { PixelPipeline, blendModeFromSettings } from './pixelpipeline';
import type { OverlayCommand, OverlayResult } from './overlaytypes';
import { TestTweakService, type TestTweakCommand, type TestTweakResult } from './testtweak';
import { AudioInject } from './audioinject';
import type { AudioCommand, AudioResult } from './audiotypes';
import { MultiSyncSender, type MultiSyncConfig, type SyncFrameInfo } from './multisync';
import { fileBaseName } from './pathnames';

import { decompressZlibWithWorker, decompressZStdWithWorker, getZstdStats, resetZstdStats } from './zstdparent';
import { setPingConfig, getLatestPingStats, stopPing } from './pingparent';
import type { PingTarget } from './pingworker';

import {
    resyncRF,
    resyncRFPlaylist,
    sendRFInitiateCheck,
    setRFConfig,
    setRFControlEnabled,
    setRFNowPlaying,
    setRFPlaylist,
    setRFWarningCallback,
} from './rfparent';
import { PlaylistSyncItem } from './rfsync';
import {
    sendEzvcInitiateCheck,
    setEzvcCatalog,
    setEzvcConfig,
    setEzvcControlEnabled,
    setEzvcPlaylist,
    setEzvcResyncCallback,
    setEzvcRulesCallback,
    setEzvcPlaying,
    setEzvcSchedule,
} from './ezvcparent';
import type { EzvcCloudRules } from './ezvcsync';
import { randomUUID } from 'node:crypto';
import { playableAudioPath } from '../data/derived-audio.js';
import { throwLater } from '../faultinject.js';

//import { setThreadAffinity } from '../affinity/affinity.js';
//setThreadAffinity([3]);

// Helpful header for every line
function tag(msg: string) {
    const name = workerData?.name ?? 'unnamed';
    return `[worker ${name}] ${msg}`;
}

// Log lifecycle
console.info(tag('booting'));

// Catch truly fatal programming errors
process.on('uncaughtException', (err) => {
    console.error(tag('uncaughtException'), {
        name: err.name,
        message: err.message,
        stack: err.stack,
        cause: err.cause,
    });
    // Ensure non-zero exit so main 'exit' handler knows it wasn't clean.
    process.exitCode = 1;
    forwardUncaught('uncaughtException', err);
});

// Promote unhandled rejections to real failures (or at least log them)
process.on('unhandledRejection', (reason, _promise) => {
    console.error(tag('unhandledRejection'), { reason });
    process.exitCode = 1;
    forwardUncaught('unhandledRejection', reason);
});

/** Forward to main for reporting; must not throw. */
function forwardUncaught(what: 'uncaughtException' | 'unhandledRejection', reason: unknown) {
    try {
        const r = reason as { message?: unknown; stack?: unknown } | undefined;
        send({
            type: 'uncaught',
            what,
            message: String(r?.message ?? reason),
            stack: typeof r?.stack === 'string' ? r.stack : undefined,
        });
    } catch {
        /* parent port gone */
    }
}

// When the event loop is about to go idle; good for final flushes
process.on('beforeExit', (code) => {
    console.warn(tag(`beforeExit code=${code}`));
});

// Always runs right before termination (even after uncaughtException)
process.on('exit', (code) => {
    console.warn(tag(`exit code=${code}`));
});

// Parent port lifecycle (closed if main thread dies or calls worker.terminate())
parentPort.on('close', () => {
    console.warn(tag('parentPort closed'));
});

const playLogger = new AsyncBatchLogger({
    filePath: (workerData as PlaybackWorkerData).logFile,
    maxQueue: 1000,
});

function emitError(msg: string) {
    playbackStats.lastError = msg;
    playLogger.log(msg);
    console.log(msg);
}

/** Per-file throttle for the "audio still decoding" notice (see the audio loop). */
const audioPendingLoggedAt = new Map<string, number>();
const AUDIO_PENDING_LOG_INTERVAL_MS = 5_000;

function emitWarning(msg: string) {
    playLogger.log(msg);
    console.log(msg);
}

function emitInfo(msg: string) {
    playLogger.log(msg);
    console.log(msg);
}

function emitAudioDebug(msg: string) {
    return;
    playLogger.log(msg);
    console.log(msg);
}

function emitFrameDebug(msg: string) {
    return;
    playLogger.log(msg);
    console.log(msg);
}

////////
// Possibly useful for perf monitoring

const logGargbageCollection = true;
if (logGargbageCollection) {
    startGCLogging((l) => playLogger.log(l));
}

const logEventLoop = false;
if (logEventLoop) {
    startELDMonitor((l) => playLogger.log(l));
}

const logAsyncs = false;
if (logAsyncs) {
    startAsyncCounts();
}

// Frame pacing wants the 1 ms Windows multimedia timer (waits are otherwise on
// a ~15.6 ms quantum). Best effort; xbusySleep adapts to what it observes.
if (process.platform === 'win32') {
    try {
        if (hirezTimerBegin()) emitInfo('Windows 1 ms timer resolution enabled for playback');
        else emitWarning('Windows 1 ms timer resolution unavailable; frame pacing will spin-wait more');
    } catch (e) {
        emitWarning(`Windows 1 ms timer resolution failed: ${(e as Error).message}`);
    }
}

const sleepms = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function sleepUntil(dn: number) {
    const cur = Date.now();
    const st = Math.max(dn - cur, 0);
    await sleepms(st);
}

///////
// That there is one instance going
let running: Promise<void> | undefined;

///////
// IPC
function send(msg: WorkerToMainMessage, buffers?: Transferable[]) {
    parentPort!.postMessage(msg, buffers);
}

const handlers: PlayWorkerRPCAPI = {
    add: ({ a, b }) => a + b,
    fail: ({ msg }) => {
        throw new Error(msg);
    },
    resyncViewerControl: async (_args: Record<string, never>) => resyncRemoteFalcon(),
    stopPlayback: async (_args: Record<string, never>) => {
        // Send black frame once as part of shutdown behavior
        isStopped = true;
        await stopPing(); // Cleanly shut down native pinger before exit
        return true;
    },
    getModelCoordinates: async (_args: Record<string, never>) => {
        const coords: Record<string, GetNodeResult> = {};
        if (modelCoordinates) {
            for (const [name, coord] of modelCoordinates.entries()) {
                coords[name] = coord;
            }
        }
        return coords;
    },
    getModelCoordinates2D: async (_args: Record<string, never>) => {
        const coords: Record<string, GetNodeResult> = {};
        if (modelCoordinates2D) {
            for (const [name, coord] of modelCoordinates2D.entries()) {
                coords[name] = coord;
            }
        }
        return coords;
    },
    getFrameExportBuffer: async () => {
        return frameExportBuffer;
    },
    overlay: async (cmd: OverlayCommand): Promise<OverlayResult> => overlayCommand(cmd),
    testTweak: async (cmd: TestTweakCommand): Promise<TestTweakResult> => testTweak.command(cmd),
    audio: async (cmd: AudioCommand): Promise<AudioResult> => audioInject.command(cmd),
    getPlaybackItemOrder: async ({ key }) => {
        return foregroundPlayerRunState.getItemOrder(key) ?? backgroundPlayerRunState.getItemOrder(key);
    },
};

function playingItemDesc(item?: PlayAction, runState?: PlayerRunState) {
    if (!item?.seqId) return '<Unknown>';
    const nps = (runState ?? foregroundPlayerRunState).sequencesById.get(item.seqId);
    const parts = [nps?.work?.title, nps?.work?.artist, nps?.sequence?.vendor].filter((p): p is string => !!p);
    return parts.length ? parts.join(' - ') : '<Unknown>';
}

// TODO: Should this move to the run state?
function actionToPlayingItem(interactive: boolean, pla: PlayAction, runState?: PlayerRunState) {
    return {
        type: interactive ? 'Immediate' : 'Scheduled',
        item: 'Song', // TODO
        title: playingItemDesc(pla, runState),
        sequence_id: pla.seqId,
        at: pla.atTime,
        until: pla.atTime + (pla.durationMS ?? 0),
    } as PlayingItem;
}

function groupIdsForActions(group: PlaybackActions) {
    return group.type === 'interactive'
        ? { playlist_id: group.playlistId, schedule_id: group.scheduleId, request_id: group.requestId }
        : { schedule_id: group.scheduleId };
}

/** Current/next background item for the existing Background slot. Same sources as
 *  foreground now-playing + Up Next (stack, due heap, then upcoming schedules). */
function backgroundPlayingItemFromRunState(runState: PlayerRunState): PlayingItem | undefined {
    const ps = runState.getUpcomingItems(600_000, 24 * 3600 * 1000);
    const firstAction = (group?: PlaybackActions, requireStarted?: boolean): PlayingItem | undefined => {
        if (!group?.actions?.length) return undefined;
        const groupIds = groupIdsForActions(group);
        for (const pla of group.actions) {
            if (pla.end) continue;
            if (requireStarted && pla.atTime > runState.currentTime) continue;
            return { ...actionToPlayingItem(false, pla, runState), ...groupIds };
        }
        return undefined;
    };
    const firstFrom = (groups?: PlaybackActions[]) =>
        (groups ?? []).map((g) => firstAction(g, false)).find((item) => !!item);
    return (
        firstAction(ps.curPLActions, true) ??
        firstAction(ps.curPLActions, false) ??
        firstFrom(ps.heapSchedules) ??
        firstFrom(ps.upcomingSchedules) ??
        runState.getUpcomingSchedules()[0]
    );
}

/** The foreground song that has actually started, if any. */
function currentForegroundPlayingItem(): PlayingItem | undefined {
    const ps = foregroundPlayerRunState.getUpcomingItems(600_000, 24 * 3600 * 1000);
    const pla = ps.curPLActions?.actions?.find((a) => !a.end && a.atTime <= foregroundPlayerRunState.currentTime);
    return pla ? actionToPlayingItem(false, pla) : undefined;
}

function sendPlayerStateUpdate() {
    const ps = foregroundPlayerRunState.getUpcomingItems(600_000, 24 * 3600 * 1000);
    const playStatus: PlayerPStatusContent = {
        ptype: 'EZP',
        status: 'Stopped',
        reported_time: Date.now(),
        now_playing: undefined,
        background_now_playing: undefined,
        upcoming: [],
        volume: {
            level: volume,
            muted,
            mode: volumeMode,
            outputs:
                volumeMode === 'outputs'
                    ? volumeTargetsNow.map((t) => ({
                          id: t.id,
                          label: t.label,
                          deviceId: t.deviceId,
                          groupId: t.groupId,
                          level: outputLevels.get(t.id) ?? t.level,
                      }))
                    : undefined,
        },
        brightness: {
            level: Math.round(brightnessNow),
            colorTemperature: Math.round(colorTemperatureNow),
            scheduled: brightnessScheduled,
        },
    };
    playStatus.engine_time = foregroundPlayerRunState.currentTime;
    if (ps.curPLActions?.actions?.length) {
        const group = ps.curPLActions;
        const groupIds = groupIdsForActions(group);
        // Only "now playing" if it has actually started; a not-yet-started action
        // (within the readahead window) is upcoming, not playing.
        const pla = group.actions.find((a) => !a.end && a.atTime <= foregroundPlayerRunState.currentTime);
        if (pla) {
            playStatus.now_playing = { ...actionToPlayingItem(false, pla), ...groupIds };
            playStatus.status = isPaused ? 'Paused' : stoppingGracefully ? 'Stopping' : 'Playing';
            // Where the song is at the engine clock. `offsetMS` is the offset at
            // `atTime`; add the time since then.
            const sampledAt = foregroundPlayerRunState.currentTime;
            const contentMS = contentTimeMS(pla.seq, (pla.offsetMS ?? 0) + (sampledAt - pla.atTime));
            playStatus.position = {
                content_ms: contentMS,
                audio_ms: pla.seq?.files?.audio ? audioPositionMS(contentMS) : undefined,
                sampled_at: sampledAt,
            };
        }
    }
    // Over once nothing is playing: a later schedule must not inherit it.
    if (!playStatus.now_playing) stoppingGracefully = false;
    playStatus.background_now_playing = backgroundPlayingItemFromRunState(backgroundPlayerRunState);
    playStatus.queue = foregroundPlayerRunState.getQueueItems();
    // The songs to come, as the engine will choose them — through requests, a
    // resumed show and the next show alike — then the shows due to start.
    playStatus.upcoming = [
        ...foregroundPlayerRunState.predictUpcoming(600_000, 10),
        ...foregroundPlayerRunState.getUpcomingSchedules(),
    ];
    playStatus.view = foregroundPlayerRunState.getStatusView({
        paused: isPaused,
        ending: stoppingGracefully && !!playStatus.now_playing,
    });
    playStatus.suspendedItems = foregroundPlayerRunState.getHeapItems();
    playStatus.preemptedItems = foregroundPlayerRunState.getStackItems();

    const referencedFiles = new Set<string>();
    for (const f of foregroundPlayerRunState.referencedFileCounts().keys()) referencedFiles.add(f);
    for (const f of backgroundPlayerRunState.referencedFileCounts().keys()) referencedFiles.add(f);
    playStatus.referencedFiles = [...referencedFiles];

    send({ type: 'pstatus', status: playStatus });
}

/**
 * How to check one controller is reachable.  A controller behind an FPP proxy
 * cannot answer ICMP, because the proxy forwards HTTP only, so it is confirmed
 * through the proxy's own path; others are pinged, with their web service as a
 * fallback for controllers that drop ICMP.
 */
function pingTargetFor(address: string, proxy?: string): PingTarget {
    const host = (h: string) => (h.includes(':') ? `[${h}]` : h);
    if (proxy) return { address, icmp: false, webUrl: `http://${host(proxy)}/proxy/${address}/` };
    return { address, icmp: true, webUrl: `http://${host(address)}/` };
}

const lastSenderOpen = new Map<string, number>();
/** How often one controller's sender is opened or reopened. */
const SENDER_OPEN_GAP_MS = 30_000;
/** Addresses that turned reachable since the last pass. */
const recoveredAddresses = new Set<string>();
/** Passes in a row (about one a second) in which a sender's error count grew; this many reopen it. */
const SEND_ERROR_PASSES = 5;
const sendErrorRuns = new Map<string, { errors: number; run: number }>();
/** Set when the main process reports a network interface change; the next sender pass acts on it. */
let interfacesChangedPending = false;
/** Senders found on wrong interface, with the one they should use. */
const misroutedSenders = new Map<string, string>();
/** The records' Force Local IPs of the current show; a forced interface is the operator's call. */
let curForceLocalIPs: Record<string, string> = {};

/** This computer's IPv4 networks, re-read every few seconds and on an interface change. */
let localNets: { address: string; netmask: string }[] = [];
let localNetsReadAt = 0;
const LOCAL_NETS_REFRESH_MS = 10_000;

function ipv4ToInt(ip: string): number {
    return ip.split('.').reduce((n, o) => ((n << 8) | Number(o)) >>> 0, 0);
}

/** The address of this computer's interface on the same subnet as `ip`, if any. */
function onLinkInterfaceFor(ip: string): string | undefined {
    const now = Date.now();
    if (now - localNetsReadAt > LOCAL_NETS_REFRESH_MS) {
        localNetsReadAt = now;
        localNets = Object.values(networkInterfaces())
            .flat()
            .filter((i): i is NonNullable<typeof i> => !!i && i.family === 'IPv4' && !i.internal)
            .map((i) => ({ address: i.address, netmask: i.netmask }));
    }
    const target = ipv4ToInt(ip);
    for (const n of localNets) {
        const mask = ipv4ToInt(n.netmask);
        if ((ipv4ToInt(n.address) & mask) === (target & mask)) return n.address;
    }
    return undefined;
}

/**
 * The interface a sender should use when its socket is bound on another.
 *
 * Windows can route a UDP connect() to the wrong interface when the
 *  target is unreachable, and sends it out the wrong NIC even once
 *  the target ARPs.
 * A fresh socket fixes this condition.
 */
function senderOffInterface(c: ControllerState): string | undefined {
    const local = c.report?.localAddress;
    if (c.report?.status !== 'open' || !local) return undefined;
    if (c.xlRecord?.forceLocalIP || curForceLocalIPs[c.setup.name]) return undefined;
    const dest = (c.xlRecord?.fppProxy || c.setup.address)?.trim() ?? '';
    if (!isIPv4(dest) || !isIPv4(local)) return undefined;
    const wanted = onLinkInterfaceFor(dest);
    return wanted && wanted !== local ? wanted : undefined;
}

/** Whether this pass's error count makes a run long enough to give up on the socket. */
function sendErrorsPersist(key: string, errors: number | undefined): boolean {
    if (errors === undefined) return false;
    const prev = sendErrorRuns.get(key);
    const run = prev && errors > prev.errors ? prev.run + 1 : 0;
    sendErrorRuns.set(key, { errors, run });
    return run >= SEND_ERROR_PASSES;
}

/**
 * Give a controller a working data sender, in either of two cases where it
 * would otherwise receive nothing for the rest of the show:
 *  - it never opened — an address that would not resolve, or a ForceLocalIP
 *    interface that was absent — so there is no sender at all;
 *  - it has been away and is reachable again, where a fresh socket and a fresh
 *    DDP stream are what reloading the schedule would give the whole show.
 *
 * The senders live in the output worker; this thread decides which
 * controllers are due and asks the worker to open them, then records the
 * worker's reports. The worker's scheduler sizes its per-sender state from
 * the job each frame, so a sender that appears or is replaced is picked up on
 * the next one.
 */
async function openOrReopenSenders(): Promise<void> {
    const pipeline = curPipeline;
    if (!pipeline || !controllerStates) return;
    const states = controllerStates;

    // A network interface that appeared, went away or changed address leaves
    // every open socket on whatever route it had: give them all a fresh one.
    const now = Date.now();
    const interfacesChanged = interfacesChangedPending;
    interfacesChangedPending = false;
    if (interfacesChanged) {
        emitInfo("Network interfaces changed; reopening the controllers' data senders");
        localNetsReadAt = 0;
    }
    const wanted: { index: number; why: string }[] = [];
    states.forEach((c, index) => {
        if (!c.setup.usable) return;
        const key = c.setup.address?.trim() ?? '';
        const failed = c.report?.status === 'error';
        const recovered = recoveredAddresses.has(key);
        const misrouted = misroutedSenders.get(key);
        const erring = sendErrorsPersist(key, pipeline.senderStats(c.setup.name)?.errors);
        const why = failed
            ? 'opened on retry'
            : recovered
              ? 'reopened after coming back'
              : misrouted
                ? `reopened: its socket was sending from ${c.report?.localAddress} instead of ${misrouted}`
                : erring
                  ? 'reopened after repeated send errors'
                  : interfacesChanged
                    ? 'reopened after a network interface change'
                    : undefined;
        if (!why) return;
        // A recovery waits for the gap rather than being thrown away by it.
        if (now - (lastSenderOpen.get(key) ?? 0) < SENDER_OPEN_GAP_MS) return;
        recoveredAddresses.delete(key);
        misroutedSenders.delete(key);
        sendErrorRuns.delete(key);
        lastSenderOpen.set(key, now);
        wanted.push({ index, why });
    });
    if (!wanted.length) return;

    const results = await pipeline.reopenControllers(wanted.map((w) => w.index));
    for (const w of wanted) {
        const c = states[w.index];
        const report = results.get(w.index);
        if (report) c.report = report;
        if (report?.status === 'open') {
            const from = report.localAddress ? ` from ${report.localAddress}` : '';
            emitInfo(`Controller ${c.setup.name} (${c.setup.address}) ${w.why}; it is now getting data${from}`);
        } else {
            // c.report carries the reason; the next window tries again.
            emitWarning(
                `Controller ${c.setup.name} (${c.setup.address}) could not be opened: ${report?.error ?? 'unknown'}`,
            );
        }
    }
}

/** Controllers whose data is held for a read: the senders held and the lease that frees them. */
const dataHolds = new Map<string, { lease: NodeJS.Timeout; senders: Sender[] }>();

/**
 * The senders for one controller: every show record at the address xLights
 * gave it, however it is spelled, plus any whose socket resolved a hostname
 * to that IP.
 */
function sendersFor(address: string): Sender[] {
    const key = address.trim().toLowerCase();
    return (controllerStates ?? [])
        .filter((c) => c.setup.address?.trim().toLowerCase() === key || c.sender?.destination?.() === key)
        .map((c) => c.sender)
        .filter((s): s is Sender => s !== undefined);
}

/** Send again, except where another hold still covers the sender. */
function resumeUnheld(senders: Sender[]): void {
    const held = [...dataHolds.values()].flatMap((h) => h.senders);
    for (const s of senders) if (!held.includes(s)) s.resume();
}

/**
 * Stop sending to one controller so it can answer a read or accept an upload.
 * Its lights hold their last frame meanwhile.
 */
function holdControllerData(address: string, leaseMs: number): void {
    const existing = dataHolds.get(address);
    const senders = existing?.senders ?? sendersFor(address);
    if (!senders.length) return;

    if (existing) clearTimeout(existing.lease);
    else {
        for (const s of senders) s.suspend();
        emitInfo(`Holding data to ${address} while it is read`);
    }

    const lease = setTimeout(() => {
        dataHolds.delete(address);
        resumeUnheld(senders);
        emitWarning(`Hold on ${address} expired after ${Math.round(leaseMs / 1000)}s; sending again`);
    }, leaseMs);
    lease.unref?.();
    dataHolds.set(address, { lease, senders });
}

function releaseControllerData(address: string): void {
    const held = dataHolds.get(address);
    if (!held) return;
    clearTimeout(held.lease);
    dataHolds.delete(address);
    resumeUnheld(held.senders);
    emitInfo(`Sending to ${address} again`);
}

/** Connectivity per controller on the previous pass, to spot a recovery. */
const lastSeenConnectivity = new Map<string, string>();

/**
 * Addresses this show checks for reachability, which is a wider set than the
 * controllers it sends pixel data to: a player or a remote plays from its own
 * copy and takes only sync, yet it is still up or down and still drives its
 * part of the display. Kept here so the status pass can tell "not watched"
 * from "watched and silent" -- the first is N/A, the second is Down.
 */
const watchedAddresses = new Set<string>();

function sendControllerStateUpdate() {
    const stats = getLatestPingStats();
    const cstatus: PlayerNStatusContent = {
        controllers: [],
    };
    cstatus.n_models = modelRecs?.length;
    cstatus.n_channels = Math.max(
        ...(controllerStates ?? []).map((e: ControllerState) => e.setup.startCh + e.setup.nCh),
    );
    for (const c of controllerStates ?? []) {
        // The key the ping targets were registered under, so a stored address
        // with stray whitespace still finds its own stats.
        const address = c.setup.address?.trim() ?? '';
        const pstat = stats.stats?.[address];
        const checks = pstat?.via === 'web' ? 'web checks' : 'pings';
        const pss = pstat ? `${pstat.nReplies} out of ${pstat.outOf} ${checks}` : '';
        // Watched, not usable: a player or a remote has no data sender and is
        // still pinged, so reading liveness off `usable` reported every one of
        // them N/A -- a grey dot and a record that never left "absent".
        const connectivity = !watchedAddresses.has(address)
            ? 'N/A'
            : !pstat?.outOf
              ? 'Pending'
              : pstat.nReplies > 0
                ? 'Up'
                : 'Down';
        // Coming back from Down is the moment to give this controller a fresh
        // sender; Pending is just the state before the first ping round. Only a
        // controller that has a sender, since that is all this set reopens.
        if (c.setup.usable && connectivity === 'Up' && lastSeenConnectivity.get(address) === 'Down') {
            recoveredAddresses.add(address);
        }
        // Checked only while it answers, since a connect to a silent controller
        // can land on the wrong interface again.
        if (c.setup.usable && connectivity === 'Up') {
            const shouldUse = senderOffInterface(c);
            if (shouldUse) misroutedSenders.set(address, shouldUse);
        }
        lastSeenConnectivity.set(address, connectivity);
        cstatus.controllers?.push({
            name: c.setup.name,
            description: c.xlRecord?.description,
            type: c.xlRecord?.type,
            proto: c.setup.proto,
            protoDetails: '',
            model: `${c.xlRecord?.vendor} ${c.xlRecord?.model} ${c.xlRecord?.variant}`,
            address: c.setup.address,
            state: c.xlRecord?.activeState,
            status: c.setup.skipped ? 'skipped' : c.setup.usable ? c.report?.status : 'unusable',
            notices: [c.setup.summary, c.report?.notice].filter((n): n is string => !!n),
            errors: c.report?.error ? [c.report!.error!] : [],
            connectivity,
            reachedVia: pstat?.via,
            senderStats: curPipeline?.senderStats(c.setup.name),
            pingSummary: pss,
            reported_time: stats.latestUpdate,
            startCh: c.setup.startCh,
            nCh: c.setup.nCh,
        });
    }
    send({ type: 'nstatus', status: cstatus });
}

let lastRFCheck: number = Date.now();

// With both backends on, each round asks the built-in request line first and polls
// Remote Falcon only when that had nothing (see the ezvc suggestion callback). The
// two checks fire in the same tick because they share the timing. Remote Falcon is
// held only while the built-in window is open: the two schedules may differ, and a
// closed built-in window sends no check, so nothing would release the hold.
let rfCheckDeferred = false;
let rfCheckDeferredAt = 0;
/** If the built-in check never answers (cloud unreachable), stop holding Remote Falcon. */
const RF_DEFER_MAX_MS = 3000;
function initiateRFCheck() {
    const vc = latestSettings?.viewerControl;
    const bothOn = !!vc && !!getActiveViewerControlSchedule(vc, 'ezplayer') && !!ezvcCloudUrl && !!ezvcPlayerToken;
    if (!bothOn) {
        sendRFInitiateCheck();
        return;
    }
    const now = Date.now();
    if (rfCheckDeferred && now - rfCheckDeferredAt > RF_DEFER_MAX_MS) {
        rfCheckDeferred = false;
        sendRFInitiateCheck();
        return;
    }
    rfCheckDeferred = true;
    rfCheckDeferredAt = now;
}
function releaseDeferredRFCheck() {
    if (!rfCheckDeferred) return;
    rfCheckDeferred = false;
    sendRFInitiateCheck();
}

/** The RF song list for a playlist, or undefined when there is no such
 *  playlist (renamed since the schedule entry was written).  Undefined rather
 *  than empty: an empty list would clear the list on the site. */
function remotePlaylistItems(playlistName: string | undefined): PlaylistSyncItem[] | undefined {
    const pl = curPlaylists?.find((p) => !p.deleted && p.title.toLowerCase() === playlistName?.toLowerCase());
    if (!pl) return undefined;
    const items: PlaylistSyncItem[] = [];
    for (const i of pl.items) {
        const s = foregroundPlayerRunState.sequencesById.get(i.id);
        if (!s) continue;
        items.push({
            playlistType: 'SEQUENCE',
            playlistDuration: s.work.length,
            playlistIndex: i.sequence,
            playlistName: `${s.work.title} - ${s.work.artist}${s.sequence?.vendor ? ' - ' + s.sequence.vendor : ''}`,
        });
    }
    return items;
}

/** Remote Falcon refuses a playlist sync with more songs than this. */
const RF_MAX_PLAYLIST_SONGS = 500;
let rfTrimWarnedFor = 0;

/** The first 500 songs of a longer list, said once per size; a longer sync is refused whole. */
function trimForRemoteFalcon(items: PlaylistSyncItem[]): PlaylistSyncItem[] {
    if (items.length <= RF_MAX_PLAYLIST_SONGS) return items;
    if (rfTrimWarnedFor !== items.length) {
        rfTrimWarnedFor = items.length;
        emitWarning(
            `Remote Falcon takes at most ${RF_MAX_PLAYLIST_SONGS} songs; the playlist has ${items.length}, so only the first ${RF_MAX_PLAYLIST_SONGS} are offered there`,
        );
    }
    return items.slice(0, RF_MAX_PLAYLIST_SONGS);
}

/** The Remote Falcon song list for a playlist, cut to what Remote Falcon takes. */
function trimmedRemotePlaylistItems(playlistName: string | undefined): PlaylistSyncItem[] | undefined {
    const items = remotePlaylistItems(playlistName);
    return items && trimForRemoteFalcon(items);
}

/** The playlist Remote Falcon should be showing: the active window's, or
 *  outside show hours the last configured entry's (last wins overlaps). */
function remoteFalconPlaylistName(): string | undefined {
    const vc = latestSettings?.viewerControl;
    if (!vc) return undefined;
    const active = getActiveViewerControlSchedule(vc, 'remote-falcon');
    if (active) return active.playlist;
    const entries = viewerControlSchedule(vc, 'remote-falcon');
    return entries.length ? entries[entries.length - 1].playlist : undefined;
}

/** Re-push the song list whatever the worker believes RF already has, and
 *  report what RF said.  Works outside show hours, when there is no active
 *  entry to take the playlist name from. */
async function resyncRemoteFalcon(): Promise<ViewerControlResyncResult> {
    const vc = latestSettings?.viewerControl;
    if (!vc?.remoteFalconToken) return { ok: false, message: 'No Remote Falcon token is set' };
    resyncRF();
    const name = remoteFalconPlaylistName();
    const items = trimmedRemotePlaylistItems(name);
    if (!items) {
        return {
            ok: false,
            message: name ? `There is no playlist named "${name}"` : 'No Remote Falcon schedule entry is configured',
        };
    }
    const res = await resyncRFPlaylist(items);
    if (res.ok) emitInfo(`Sent ${items.length} songs to Remote Falcon`);
    // A failure is already reported through setRFWarningCallback.
    sendRemoteUpdate(); // now-playing and enabled were forgotten too
    return res;
}

function sendRemoteUpdate() {
    const settings = latestSettings;
    if (!settings || !settings.viewerControl?.remoteFalconToken) {
        //emitInfo("No RF token");
        return;
    }
    const rfStat = getActiveViewerControlSchedule(settings.viewerControl, 'remote-falcon');
    if (!rfStat) {
        //emitInfo('Disable RF');
        setRFControlEnabled(false);
        return;
    } else {
        //emitInfo('Enable RF');
        setRFControlEnabled(true);
    }
    const now_playing = currentForegroundPlayingItem();
    const upcoming = foregroundPlayerRunState.predictUpcoming(600_000, 1)[0];
    //emitInfo("Set RF Now Playing");
    setRFNowPlaying(now_playing?.title, upcoming?.title);
    const items = trimmedRemotePlaylistItems(rfStat.playlist);
    //emitInfo(`Set RF Now Playlists ${JSON.stringify(items)}`);
    if (items) setRFPlaylist(items);
    if (now_playing) {
        const diff = (now_playing.until ?? 0) - foregroundPlayerRunState.currentTime;
        if (diff >= 3000 && diff < 4000) {
            //emitInfo("Initiate while-playing RF check");
            initiateRFCheck();
        }
    } else {
        const dn = Date.now();
        if (dn - lastRFCheck > 5000) {
            lastRFCheck = dn;
            //emitInfo("Initiate idle RF check");
            initiateRFCheck();
        }
    }
}

// ---- Viewer-pick repeat guard ---------------------------------------------
// Remote Falcon and the viewer page each apply their own cooldown, but neither
// sees the other's picks or the playlist's own plays. The player has the whole
// picture, so it drops a pick that would repeat a song too soon. The history is
// the run state's RepeatGuard, which also lets a scheduled playlist pass over a
// song that just played.

/** Why a viewer pick of `songId` should be dropped, or undefined to play it. */
function viewerPickDropReason(songId: string): { reason: VcDropReason; songsAgo?: number } | undefined {
    const fs = foregroundPlayerRunState;
    const n = fs.repeatGuard.spacing;
    if (!(n > 0)) return undefined;
    // Another take on the same song counts as the song, per the repeat match setting.
    const same = (id: string | undefined) => !!id && fs.repeatGuard.sameSong(id, songId);
    if (same(currentForegroundPlayingItem()?.sequence_id)) return { reason: 'playing' };
    if (same(fs.immediateItem?.seqId) || fs.interactiveQueue.some((q) => same(q.seqId))) {
        return { reason: 'queued' };
    }
    if (same(fs.predictUpcoming(600_000, 1)[0]?.sequence_id)) return { reason: 'next' };
    const since = fs.repeatGuard.songsSince(songId);
    if (since !== undefined && since < n) return { reason: 'recent', songsAgo: since };
    return undefined;
}

const DROP_REASON_TEXT: Record<VcDropReason, string> = {
    playing: 'playing now',
    next: 'up next',
    queued: 'already requested',
    recent: 'played recently',
};

/** True if the pick may play; logs and records it when it is dropped. */
function admitViewerPick(songId: string, source: 'remote-falcon' | 'viewer'): boolean {
    const drop = viewerPickDropReason(songId);
    if (!drop) return true;
    const title = curSequences?.find((s) => s.id === songId)?.work?.title;
    const ago = drop.songsAgo !== undefined ? ` (${drop.songsAgo} song${drop.songsAgo === 1 ? '' : 's'} ago)` : '';
    emitWarning(`Dropped ${source} pick of "${title ?? songId}": ${DROP_REASON_TEXT[drop.reason]}${ago}`);
    // Viewer-page picks are counted by the cloud; Remote Falcon's only here.
    if (source === 'remote-falcon') send({ type: 'viewerPick', source, songId, title });
    send({ type: 'viewerPickDropped', source, songId, title, reason: drop.reason, songsAgo: drop.songsAgo });
    return false;
}

// ---- EZPlayer viewer control (ViewerControlState.type === 'ezplayer') ------
// Gated by the main schedule (`getActiveViewerControlSchedule`), which Remote
// Falcon shares unless it has its own. The cloud owns the mode/policy, so the
// suggestion is a sequence id we can play directly; no index mapping needed.
let ezvcCloudUrl: string | undefined = undefined;
let ezvcPlayerToken: string | undefined = undefined;
let ezvcConfigInitialized = false;
let lastEzvcKey: string | undefined = undefined;
let lastEzvcCheck: number = Date.now();

/** The viewer page's repeat rule, as last read from the cloud. */
let cloudViewerRules: EzvcCloudRules | undefined;
let lastRulesWarning: string | undefined;
/** Broader matches drop more picks. */
const REPEAT_MATCH_RANK: Record<RepeatMatch, number> = { exact: 0, 'title-artist': 1, title: 2 };
const REPEAT_MATCH_TEXT: Record<RepeatMatch, string> = {
    exact: 'the one sequence',
    'title-artist': 'same title and artist',
    title: 'same title',
};

/**
 * Set the repeat guard from this player's settings, falling back to the viewer
 * page's rule where a setting is unset. A rule stricter than the page's is
 * called out once: the page would accept picks this player then drops.
 */
function applyRepeatRules(): void {
    const vc = latestSettings?.viewerControl;
    const cloud = cloudViewerRules;
    const spacing = Math.max(0, Math.floor(vc?.minSongsBetweenRepeats ?? cloud?.minBetweenSameSong ?? 0));
    const match: RepeatMatch = vc?.repeatMatch ?? cloud?.repeatMatch ?? DEFAULT_REPEAT_MATCH;
    foregroundPlayerRunState.repeatGuard.spacing = spacing;
    foregroundPlayerRunState.repeatMatch = match;

    let warning: string | undefined;
    if (cloud && cloud.mode !== 'off' && spacing > 0) {
        const stricter =
            spacing > cloud.minBetweenSameSong || REPEAT_MATCH_RANK[match] > REPEAT_MATCH_RANK[cloud.repeatMatch];
        if (stricter) {
            warning =
                `This player's repeat rule (${spacing} songs between repeats, ${REPEAT_MATCH_TEXT[match]}) is stricter ` +
                `than the viewer page's (${cloud.minBetweenSameSong}, ${REPEAT_MATCH_TEXT[cloud.repeatMatch]}), so the page ` +
                'will accept picks this player then drops. Loosen Songs between repeats here, or tighten the rule in the show settings.';
        }
    }
    if (warning !== lastRulesWarning) {
        lastRulesWarning = warning;
        if (warning) emitWarning(warning);
    }
}

/** Whether the schedule playing this item has "other schedules interrupt immediately" on. */
function scheduleInterruptsAtOnce(item: PlayingItem): boolean {
    if (!item.schedule_id) return false;
    return curSchedule?.find((s) => s.id === item.schedule_id)?.preferHardCutIn === true;
}
let lastEzvcPlayingKey: string | undefined = undefined;
/** When now-playing was last offered to the worker; re-offered on a timer because the
 *  worker may drop or fail a push. */
let lastEzvcPlayingOfferedAt = 0;
const EZVC_PLAYING_REOFFER_MS = 5_000;

/** ScheduleDays → JS day numbers (0=Sun .. 6=Sat) for the request-window
 *  feed. Best-effort; the calendar UI interprets. */
const SCHEDULE_DAYS_TO_NUMS: Record<string, number[]> = {
    all: [0, 1, 2, 3, 4, 5, 6],
    'weekend-fri-sat': [5, 6],
    'weekend-sat-sun': [6, 0],
    'weekday-mon-fri': [1, 2, 3, 4, 5],
    'weekday-sun-thu': [0, 1, 2, 3, 4],
    sunday: [0],
    monday: [1],
    tuesday: [2],
    wednesday: [3],
    thursday: [4],
    friday: [5],
    saturday: [6],
};

function configureEzvc() {
    if (!ezvcCloudUrl || !ezvcPlayerToken) return;
    const key = `${ezvcCloudUrl}|${ezvcPlayerToken}`;
    if (ezvcConfigInitialized && key === lastEzvcKey) return;
    ezvcConfigInitialized = true;
    lastEzvcKey = key;
    // New target: reset our now-playing dedup along with the worker's.
    lastEzvcPlayingKey = undefined;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    setEzvcConfig({ cloudUrl: ezvcCloudUrl, playerToken: ezvcPlayerToken, tz }, (next) => {
        if (!next.songId) {
            // Nothing requested on the viewer page: Remote Falcon's turn.
            releaseDeferredRFCheck();
            return;
        }
        if (!admitViewerPick(next.songId, 'viewer')) {
            // Dropped, so nothing from the built-in line this round: Remote Falcon's turn.
            releaseDeferredRFCheck();
            return;
        }
        rfCheckDeferred = false; // the built-in line had something; Remote Falcon sits this round out
        processCommand({
            command: 'playsong',
            immediate: false,
            songId: next.songId,
            requestId: randomUUID(),
            priority: 3,
            source: 'viewer',
        });
    });
    setEzvcRulesCallback((rules) => {
        cloudViewerRules = rules;
        applyRepeatRules();
    });
    setEzvcResyncCallback(() => {
        // Reset our own dedup so sendEzvcUpdate() pushes the full snapshot.
        // The worker has already cleared its hash caches.
        lastEzvcPlayingKey = undefined;
        sendEzvcUpdate();
    });
}

// Jukebox eligibility — duplicate of jukeboxFilter (the worker can't pull a
// React package). 'nojukebox' is always excluded; excluded tags veto; included
// tags (when non-empty) are required as any-match. Tags trimmed + lowercased.
const JUKEBOX_ALWAYS_EXCLUDED = ['nojukebox'];
function normalizeTagList(tags: string[] | undefined): string[] {
    return (tags ?? []).map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0);
}
function songMatchesAnyTag(songTags: string[] | undefined, list: string[]): boolean {
    if (!songTags || songTags.length === 0 || list.length === 0) return false;
    const set = new Set(normalizeTagList(songTags));
    return list.some((t) => set.has(t));
}
function isSongAllowedForJukebox(
    songTags: string[] | undefined,
    excludedTags: string[] | undefined,
    includedTags: string[] | undefined,
): boolean {
    const excluded = Array.from(new Set([...JUKEBOX_ALWAYS_EXCLUDED, ...normalizeTagList(excludedTags)]));
    const included = normalizeTagList(includedTags);
    if (songMatchesAnyTag(songTags, excluded)) return false;
    if (included.length === 0) return true;
    return songMatchesAnyTag(songTags, included);
}

function sendEzvcUpdate() {
    const settings = latestSettings;
    if (!settings) return;
    if (!ezvcCloudUrl || !ezvcPlayerToken) return;

    // Display feeds report for any cloud-connected player; interactive control
    // runs only when type === 'ezplayer' and its schedule window is open.
    const vc = settings.viewerControl;
    const ezOn = viewerControlBackends(vc).includes('ezplayer');
    const ezWindow = getActiveViewerControlSchedule(vc, 'ezplayer');
    setEzvcControlEnabled(!!ezWindow);

    // ---- now-playing + the upcoming song lineup ("what's coming") ---------
    const now_playing = currentForegroundPlayingItem();
    const upcomingItems = foregroundPlayerRunState.predictUpcoming(600_000, 12);
    const toVc = (pi: PlayingItem | undefined): VcPlayingItem | undefined =>
        pi ? { songId: pi.sequence_id, title: pi.title, at: pi.at, until: pi.until } : undefined;
    const upcomingVc = upcomingItems.map((p) => toVc(p)).filter((x): x is VcPlayingItem => x !== undefined);

    // Push on lineup-identity change, not per-tick timestamp drift; the page
    // interpolates between pushes.
    const lineupKey = `${now_playing?.sequence_id ?? ''}|` + upcomingVc.map((u) => u.songId ?? '').join(',');
    const offerAtMs = Date.now();
    if (lineupKey !== lastEzvcPlayingKey || offerAtMs - lastEzvcPlayingOfferedAt >= EZVC_PLAYING_REOFFER_MS) {
        lastEzvcPlayingKey = lineupKey;
        lastEzvcPlayingOfferedAt = offerAtMs;
        setEzvcPlaying({
            nowPlaying: now_playing?.sequence_id ?? undefined,
            nextScheduled: upcomingItems[0]?.sequence_id ?? undefined,
            now: toVc(now_playing),
            upcoming: upcomingVc,
        });
    }

    // Operating hours come from `curSchedule` (the calendar's source of truth),
    // not the playback engine's horizon-bounded lookahead — so future
    // occurrences days/weeks out still surface. Future-only, soonest first.
    const nowMs = Date.now();
    const showWindows: VcScheduleEntry[] = (curSchedule ?? [])
        .filter((s) => s.scheduleType !== 'background' && !s.deleted && s.enabled !== false)
        .map((s) => {
            const { startTimeMS, endTimeMS } = getScheduleTimes(s);
            return { s, startTimeMS, endTimeMS };
        })
        .filter((x) => Number.isFinite(x.endTimeMS) && x.endTimeMS >= nowMs)
        .sort((a, b) => a.startTimeMS - b.startTimeMS)
        .slice(0, 60)
        .map((x) => ({
            title: x.s.playlistTitle || x.s.title || 'Show',
            start: new Date(x.startTimeMS).toISOString(),
            end: new Date(x.endTimeMS).toISOString(),
        }));
    // Request windows: the viewer page's schedule entries (never Remote Falcon's own).
    const reqWindows: VcScheduleEntry[] = (ezOn ? (vc?.schedule ?? []) : []).map((e) => ({
        title: e.playlist,
        start: e.startTime,
        end: e.endTime,
        daysOfWeek: SCHEDULE_DAYS_TO_NUMS[e.days],
    }));
    setEzvcSchedule(showWindows, reqWindows);

    // ---- static catalog: jukebox-filtered sequences ----------------------
    // Artwork is resolved cloud-side via per-song proxy; no local paths here.
    const jukebox = settings.jukebox;
    const catalog: VcSong[] = (curSequences ?? [])
        .filter((seq) => !seq.deleted && seq.render_enabled !== false)
        .filter((seq) => isSongAllowedForJukebox(seq.settings?.tags, jukebox?.excludedTags, jukebox?.includedTags))
        .map((seq) => ({
            id: seq.id,
            title: seq.work?.title || seq.id,
            artist: seq.work?.artist || undefined,
            vendor: seq.sequence?.vendor || undefined,
            durationMs: seq.work?.length ? seq.work.length * 1000 : undefined,
        }))
        .sort((a, b) => a.title.localeCompare(b.title));
    setEzvcCatalog(catalog);

    // ---- interactive-only: needs the active window's playlist ------------
    if (!ezWindow) return;

    const pl = curPlaylists?.find((p) => !p.deleted && p.title.toLowerCase() === ezWindow.playlist.toLowerCase());
    if (pl) {
        const songs: VcSong[] = [];
        for (const i of pl.items) {
            const s = foregroundPlayerRunState.sequencesById.get(i.id);
            if (!s) continue;
            songs.push({
                id: i.id,
                title: s.work.title,
                artist: s.work.artist,
                vendor: s.sequence?.vendor || undefined,
                // SongDetails.length is seconds; the wire wants ms.
                durationMs: s.work.length * 1000,
            });
        }
        setEzvcPlaylist(songs);
    }

    if (now_playing) {
        const diff = (now_playing.until ?? 0) - foregroundPlayerRunState.currentTime;
        if (diff >= 3000 && diff < 4000) {
            sendEzvcInitiateCheck();
        } else if (
            now_playing.type === 'Scheduled' &&
            !foregroundPlayerRunState.immediateItem &&
            foregroundPlayerRunState.interactiveQueue.length === 0 &&
            scheduleInterruptsAtOnce(now_playing)
        ) {
            // The schedule lets a pick cut in mid-song, so ask as often as when idle,
            // but only while the schedule itself is playing: a pick that is playing
            // or waiting is not to be cut into by the next one.
            const dn = Date.now();
            if (dn - lastEzvcCheck > 5000) {
                lastEzvcCheck = dn;
                sendEzvcInitiateCheck();
            }
        }
    } else {
        const dn = Date.now();
        if (dn - lastEzvcCheck > 5000) {
            lastEzvcCheck = dn;
            sendEzvcInitiateCheck();
        }
    }
}

// Max volume slew rate: ramp 1% per this many ms toward the target. The playback
// loop cadence varies wildly (tight while a show runs, much slower when idle), so
// we scale the step to elapsed time rather than moving a fixed 1% per call — that
// way the UI never crawls when the loop is slow, while staying gentle on the ear:
// a 200ms gap moves ~20%, a 50ms gap ~5%, and a full 0-100 swing takes ~1s.
const VOLUME_SLEW_INTERVAL_MS = 10;
let lastVolCheck: number = Date.now();
function doVolumeAdjust(dn: number) {
    const settings = latestSettings;
    if (!settings || !settings.volumeControl) {
        lastVolCheck = dn; // unconfigured: keep the slew clock fresh, don't bank credit
        return;
    }
    // One resolver for every output (default sink, or each named device with its
    // own schedule). The worker owns the slew and mute; main just applies gains.
    const resolved = resolveVolumeTargets(settings);
    volumeMode = resolved.mode;
    volumeTargetsNow = resolved.targets;
    for (const id of [...outputLevels.keys()]) {
        if (!resolved.targets.some((t) => t.id === id)) outputLevels.delete(id);
    }
    let maxDiff = 0;
    for (const t of resolved.targets) {
        const cur = outputLevels.get(t.id);
        if (cur === undefined) {
            outputLevels.set(t.id, t.level); // a new output starts at its target
            continue;
        }
        maxDiff = Math.max(maxDiff, Math.abs(t.level - cur));
    }
    if (maxDiff === 0) {
        lastVolCheck = dn; // at target: reset so a future change starts from now
        recomputeVolumeGains();
        return;
    }

    const elapsed = dn - lastVolCheck;
    if (elapsed < VOLUME_SLEW_INTERVAL_MS) return; // throttle: at most 1% per interval

    // One 1% step per whole interval elapsed, capped by the remaining distance.
    const maxSteps = Math.floor(elapsed / VOLUME_SLEW_INTERVAL_MS);
    let used = 0;
    for (const t of resolved.targets) {
        const cur = outputLevels.get(t.id)!;
        const diff = t.level - cur;
        if (diff === 0) continue;
        const step = Math.min(Math.abs(diff), maxSteps);
        outputLevels.set(t.id, cur + Math.sign(diff) * step);
        used = Math.max(used, step);
    }
    // Consume only the time we used so a sub-interval remainder carries forward.
    lastVolCheck += used * VOLUME_SLEW_INTERVAL_MS;
    recomputeVolumeGains();
}

// Brightness slews like volume: 1% per 10 ms, and 100 K per 10 ms for color
// temperature, so a full swing of either takes about a second. Unlike volume
// there is one control for the whole display.
const BRIGHTNESS_SLEW_INTERVAL_MS = 10;
const COLOR_TEMPERATURE_SLEW_K = 100;
let lastBrightnessCheck: number = Date.now();
function doBrightnessAdjust(dn: number) {
    const target = scheduledBrightness(latestSettings?.brightnessControl);
    brightnessScheduled = target.window !== null;
    const levelDiff = target.brightness - brightnessNow;
    const tempDiff = target.colorTemperature - colorTemperatureNow;
    if (levelDiff === 0 && tempDiff === 0) {
        lastBrightnessCheck = dn;
        return;
    }
    const elapsed = dn - lastBrightnessCheck;
    if (elapsed < BRIGHTNESS_SLEW_INTERVAL_MS) return;
    const maxSteps = Math.floor(elapsed / BRIGHTNESS_SLEW_INTERVAL_MS);
    const levelStep = Math.min(Math.abs(levelDiff), maxSteps);
    const tempStep = Math.min(Math.abs(tempDiff), maxSteps * COLOR_TEMPERATURE_SLEW_K);
    brightnessNow += Math.sign(levelDiff) * levelStep;
    colorTemperatureNow += Math.sign(tempDiff) * tempStep;
    const used = Math.max(levelStep, Math.ceil(tempStep / COLOR_TEMPERATURE_SLEW_K));
    lastBrightnessCheck += used * BRIGHTNESS_SLEW_INTERVAL_MS;
}

/** Derive the per-output gains, the headline `volume`, and the listener-ring
 *  gain from the current levels and mute. */
function recomputeVolumeGains() {
    const gains: Record<string, number> = {};
    let headline = 0;
    for (const t of volumeTargetsNow) {
        const lvl = outputLevels.get(t.id) ?? t.level;
        gains[t.id] = muted ? 0 : lvl / 100;
        headline = Math.max(headline, lvl);
    }
    if (volumeTargetsNow.length === 0) headline = volumeMode === 'default' ? 100 : 0;
    volume = headline;
    outputGains = gains;
    // Legacy single gain, consumed by main for the default-sink window when a
    // chunk carries no per-output gains. Listeners never see it (see sendAudioChunk).
    volumeSF = muted ? 0 : volumeMode === 'default' ? volume / 100 : 1;
}

/////////
// Commanded songs wait for their audio
//
// A jukebox / viewer / Remote Falcon pick names a song whose mp3 may not be decoded
// yet, and a fixed start delay cannot be long enough for a cold decode without making
// every pick sluggish. So the decode is requested the moment the command arrives, and
// the start is held — lights and audio together — until the audio is there, up to a cap.

/** Longest a commanded song is held for its audio before playing lights-only after all. */
const INTERACTIVE_AUDIO_WAIT_MAX_MS = 5_000;
/** requestId -> when the hold began. */
const interactiveAudioWaitSince = new Map<string, number>();

function audioFileFor(seq: SequenceRecord | undefined): string | undefined {
    let saf = seq?.files?.audio;
    if (saf && !path.isAbsolute(saf)) saf = path.join(showFolder!, saf);
    return saf || undefined;
}

/** Ask the decoder for a commanded song's audio right now, at top priority. */
function requestAudioDecodeNow(seq: SequenceRecord, startTime: number): void {
    const saf = audioFileFor(seq);
    if (!saf || !mp3Cache) return;
    const durationMs = seq.work?.length ? seq.work.length * 1000 : 600_000;
    mp3Cache.prefetchMP3({
        mp3file: saf,
        needByTime: startTime,
        neededThroughTime: startTime + durationMs,
        estDurationSec: durationMs / 1000,
        tier: 0,
        expiry: startTime + 7 * 24 * 3600_000,
        normalize: !!seq.settings?.normalize,
    });
    mp3Cache.dispatch();
}

/** True when the song's audio is decoded, has no audio, or failed (nothing to wait for). */
function interactiveAudioReady(seqId: string): boolean {
    const seq = foregroundPlayerRunState.sequencesById.get(seqId) ?? curSequences?.find((x) => x.id === seqId);
    const saf = audioFileFor(seq);
    if (!saf || !mp3Cache) return true;
    // A settled decode, success or failure, is nothing to wait for. Polled every tick while a
    // song is held, so this must not count as a cache miss or touch the entry.
    return mp3Cache.isSettled(saf, !!seq?.settings?.normalize);
}

/**
 * Push back any interactive start, immediate or queued, that would begin within the audio
 * lead while its audio is still decoding, so the audio generator never reaches an
 * undecoded song. Runs every tick after the prefetch pass.
 */
function holdInteractiveStartsForAudio(now: number): void {
    const horizon = now + playbackParams.sendAudioInAdvanceMs + playbackParams.sendAudioChunkMs;
    const activeRequestIds = new Set<string>();
    const hold = (cmd: { seqId?: string; startTime: number; requestId: string }): boolean => {
        activeRequestIds.add(cmd.requestId);
        if (!cmd.seqId || cmd.startTime > horizon) return false;
        if (interactiveAudioReady(cmd.seqId)) {
            interactiveAudioWaitSince.delete(cmd.requestId);
            return false;
        }
        const stored = interactiveAudioWaitSince.get(cmd.requestId);
        if (stored !== undefined && stored < 0) return false; // gave up on this one already
        const since = stored ?? now;
        interactiveAudioWaitSince.set(cmd.requestId, since);
        if (now - since > INTERACTIVE_AUDIO_WAIT_MAX_MS) {
            // Once per song: a negative `since` marks the warning as already given.
            if (since > 0) {
                interactiveAudioWaitSince.set(cmd.requestId, -since);
                emitWarning(
                    `Audio for ${cmd.seqId} still not decoded after ${INTERACTIVE_AUDIO_WAIT_MAX_MS} ms; starting without it.`,
                );
            }
            return false;
        }
        cmd.startTime = horizon;
        return true;
    };
    const fs = foregroundPlayerRunState;
    if (fs.immediateItem) hold(fs.immediateItem);
    let moved = false;
    for (const cmd of fs.interactiveQueue) moved = hold(cmd) || moved;
    if (moved) fs.interactiveQueue.sort((a, b) => a.startTime - b.startTime);
    // Requests that left the queue (stopped, skipped, or started without audio) never return.
    for (const requestId of interactiveAudioWaitSince.keys()) {
        if (!activeRequestIds.has(requestId)) interactiveAudioWaitSince.delete(requestId);
    }
}

/////////
// Inbound messages
function processCommand(cmd: EZPlayerCommand) {
    switch (cmd.command) {
        case 'playsong':
            {
                emitInfo(`PLAY CMD: ${cmd?.command}: ${cmd?.songId}`);
                stoppingGracefully = false;
                // latestSchedule (maybe not yet installed by the loop) is newer than curSequences
                const liveSequences = latestSchedule?.seqs || curSequences;
                const seq = liveSequences?.find((s) => s.id === cmd.songId);
                if (!seq) {
                    emitError(`Unable to identify sequence ${cmd.songId}`);
                    return false;
                }
                const startTime = foregroundPlayerRunState.currentTime + playbackParams.interactiveCommandPrefetchDelay;
                requestAudioDecodeNow(seq, startTime);
                foregroundPlayerRunState.addInteractiveCommand({
                    immediate: cmd.immediate,
                    requestId: cmd.requestId,
                    startTime,
                    seqId: cmd.songId,
                });

                if (cmd.immediate) {
                    audioPlayerRunTime = Math.min(audioPlayerRunTime, startTime); // Possibly overlap audio
                }

                emitInfo(`Enqueue: Current length ${foregroundPlayerRunState.interactiveQueue.length}`);
                if (cmd.source === 'jukebox' || cmd.source === 'remote-falcon') {
                    // Viewer-page picks are counted by the cloud; these two only the player sees.
                    send({ type: 'viewerPick', source: cmd.source, songId: cmd.songId, title: seq.work?.title });
                }
                sendPlayerStateUpdate();
                if (!running) {
                    running = processQueue(); // kick off first song
                }
            }
            break;
        case 'endsong': {
            emitInfo('Skip command received');
            foregroundPlayerRunState.skipCurrentSequence(cmd.songId, foregroundPlayerRunState.currentTime);
            audioPlayerRunTime = foregroundPlayerRunState.currentTime;
            ++curAudioSyncNum;
            break;
        }
        case 'deleterequest': {
            emitInfo(`Delete ${cmd.requestId}`);
            if (foregroundPlayerRunState.removeInteractiveCommand(cmd.requestId)) {
                // It was playing: cut its audio over, as stopnow does.
                audioPlayerRunTime = foregroundPlayerRunState.currentTime;
                ++curAudioSyncNum;
            }
            sendPlayerStateUpdate();
            break;
        }
        case 'clearrequests': {
            foregroundPlayerRunState.removeInteractiveCommands();
            sendPlayerStateUpdate();
            break;
        }
        case 'setvolume': {
            // Only mute is live here. A level is a default-volume settings write
            // (server worker); applied as an override it would be slewed straight
            // back toward the schedule.
            if (cmd.mute !== undefined) {
                muted = cmd.mute;
                recomputeVolumeGains();
                sendPlayerStateUpdate(); // keep pStatus.volume fresh for status polls
            }
            break;
        }
        case 'pause': {
            if (!isPaused) {
                isPaused = true;
                foregroundPlayerRunState.pause(foregroundPlayerRunState.currentTime);
                ++curAudioSyncNum;
                sendPlayerStateUpdate();
                emitInfo('Paused');
            }
            break;
        }
        case 'resume': {
            if (isPaused) {
                isPaused = false;
                foregroundPlayerRunState.resume(targetFrameRTC);
                audioPlayerRunTime = foregroundPlayerRunState.currentTime;
                ++curAudioSyncNum;
                sendPlayerStateUpdate();
                emitInfo('Resumed');
            }
            break;
        }
        case 'resetstats': {
            resetCumulativeCounters();
            break;
        }
        case 'resyncviewercontrol': {
            // Fire and forget; the RPC form below is the one that reports back.
            void resyncRemoteFalcon();
            break;
        }
        case 'holdcontrollerdata': {
            holdControllerData(cmd.address, cmd.leaseMs);
            break;
        }
        case 'releasecontrollerdata': {
            releaseControllerData(cmd.address);
            break;
        }
        case 'activateoutput':
        case 'suppressoutput': {
            // Frames are still produced (and published to the preview ring buffer);
            // only the controller output (UDP) is gated. Used for dry-run/benchmark
            // playback where no controllers are reachable.
            outputSuppressed = cmd.command === 'suppressoutput';
            curPipeline?.settings({ outputEnabled: !outputSuppressed });
            emitInfo(outputSuppressed ? 'Controller output suppressed' : 'Controller output active');
            break;
        }
        case 'playplaylist':
            {
                emitInfo(`PLAY CMD: ${cmd?.command}: ${cmd?.playlistId}`);
                stoppingGracefully = false;
                const livePlaylists = latestSchedule?.pls || curPlaylists;
                const pl = livePlaylists?.find((p) => p.id === cmd.playlistId);
                if (!pl) {
                    emitError(`Unable to identify playlist ${cmd.playlistId}`);
                    return false;
                }
                const startTime = foregroundPlayerRunState.currentTime + playbackParams.interactiveCommandPrefetchDelay;
                foregroundPlayerRunState.addInteractiveCommand({
                    immediate: cmd.immediate,
                    requestId: cmd.requestId,
                    startTime,
                    playlistId: cmd.playlistId,
                    loop: cmd.loop,
                });

                if (cmd.immediate) {
                    audioPlayerRunTime = Math.min(audioPlayerRunTime, startTime); // Possibly overlap audio
                }

                emitInfo(`Enqueue playlist: Current length ${foregroundPlayerRunState.interactiveQueue.length}`);
                sendPlayerStateUpdate();
                if (!running) {
                    running = processQueue(); // kick off first song
                }
            }
            break;
        case 'reloadcontrollers':
            break;
        case 'resetplayback':
            break;
        case 'stopgraceful': {
            emitInfo('Stop graceful command received');
            stoppingGracefully = true;
            foregroundPlayerRunState.stopGracefully(foregroundPlayerRunState.currentTime);
            sendPlayerStateUpdate();
            break;
        }
        case 'stopitem': {
            emitInfo(`Stop item ${cmd.key}${cmd.graceful ? ' gracefully' : ''}`);
            const was = foregroundPlayerRunState.stopItem(
                cmd.key,
                !!cmd.graceful,
                foregroundPlayerRunState.currentTime,
            );
            if (was === 'playing') {
                if (cmd.graceful) {
                    stoppingGracefully = true;
                } else {
                    // Cut its audio over, as stopnow does.
                    stoppingGracefully = false;
                    audioPlayerRunTime = foregroundPlayerRunState.currentTime;
                    ++curAudioSyncNum;
                }
            }
            sendPlayerStateUpdate();
            break;
        }
        case 'stopnow': {
            emitInfo('Stop now command received');
            stoppingGracefully = false;
            foregroundPlayerRunState.stopImmediately(foregroundPlayerRunState.currentTime);
            audioPlayerRunTime = foregroundPlayerRunState.currentTime;
            ++curAudioSyncNum;
            sendPlayerStateUpdate();
            break;
        }
    }
}

parentPort.on('message', async (command: PlayerCommand) => {
    switch (command.type) {
        case 'schedupdate': {
            latestSchedule = command;
            const folderChanged =
                command.showFolder &&
                command.showFolder !== '<no show folder yet>' &&
                command.showFolder !== showFolder;

            if (command.showFolder && command.showFolder !== '<no show folder yet>') {
                showFolder = command.showFolder;
            }

            const fullRestart = folderChanged || command.forceRestart;

            if (fullRestart) {
                pendingFullRebuild = true;
                if (running) {
                    shouldRestart = true;
                    await running; // wait for loop to exit
                    running = undefined;
                }

                // A full restart is a new measurement run: drop the previous show's
                // counters and last error (before the reload, so its errors still show).
                resetCumulativeCounters();

                // Load XML coordinates eagerly and push to server
                try {
                    await loadXmlCoordinates();
                } catch (err) {
                    emitError(`[Worker Message] Failed to load XML coordinates: ${err}`);
                }
            }

            // Set pendingSchedule after old loop has exited. Updates that arrived
            // while this one waited are newer, and the old loop may have taken one.
            pendingSchedule = latestSchedule;

            if (!running) {
                shouldRestart = false;
                running = processQueue();
            }
            break;
        }
        case 'frontendcmd': {
            const cmd = command.cmd;
            processCommand(cmd);
            break;
        }
        case 'settings': {
            const settings = command.settings;
            dispatchSettings(settings);
            break;
        }
        case 'interfaceschanged': {
            interfacesChangedPending = true;
            break;
        }
        case 'cloudidentity': {
            // Fall back to cloudUrl when no election has happened yet.
            ezvcCloudUrl = command.liveUrl || command.cloudUrl || undefined;
            ezvcPlayerToken = command.playerIdToken || undefined;
            configureEzvc();
            break;
        }
        case 'vcResync': {
            // Cloud has no live viewer-control state for us (it restarted).
            // Forget the ezvc dedup keys and re-arm so the next sendEzvcUpdate
            // re-pushes the full snapshot. `lastEzvcKey = undefined` bypasses
            // configureEzvc's same-key guard; the re-config makes the ezvc
            // worker clear its own per-call hashes (handleSetConfig resets them).
            lastEzvcPlayingKey = undefined;
            lastEzvcKey = undefined;
            configureEzvc();
            break;
        }
        case 'rpc':
            rpcs.dispatchRequest(command.rpc).catch((e) => {
                emitError(`THIS SHOULD NOT HAPPEN - RPC should SEND ERROR BACK - ${e}`);
            });
            break;
        case 'rpc-response':
            rpcc.dispatchResponse(command.response);
            break;
    }
});

send({ type: 'ready' });

const rpcs = new RPCServer<PlayWorkerRPCAPI>(parentPort, handlers);
const rpcc = new RPCClient<MainRPCAPI>(parentPort);

throwLater('playback-worker-throw', 3000);

///////
// Playback params
const playbackParams = {
    audioTimeAdjMs: 0, // If > 0, push music into future; if < 0, pull it in
    // Audio generation lead (all consumers). A browser listener must receive a chunk
    // earlier than its own output latency plus transit, or it cannot be played at the
    // stamp: phone outputs report ~300 ms, cloud transit ~100 ms.
    sendAudioInAdvanceMs: 700,
    sendAudioChunkMs: 100, // The "hop": how far each chunk advances. Multiple of 10 for 44100kHz.
    audioCrossfadeMs: 10, // Trailing overlap appended to each music chunk; ramped to crossfade seams.
    mp3CacheSeconds: 3600, // Set from RAM below; memory is reused in ~5s chunks
    audioMemFraction: 0.25, // The decoded audio cache may use this much of RAM...
    audioCacheCeilingSeconds: 10400, // ...up to about 4 GB
    nextSongHeadroomSeconds: 300, // Cache room kept free beyond the longest song, to prefetch the next
    maxAudioSeconds: Number.POSITIVE_INFINITY, // Set from the cache size below
    audioPrefetchTime: 30_000, // forward-run horizon for audio; decode is fast, beyond this is margins
    fseqSpace: 1_000_000_000,
    idleSleepInterval: 200,
    // Earliest a commanded song starts. Its audio may not have decoded by then; the start
    // is then held by holdInteractiveStartsForAudio() rather than played without sound.
    interactiveCommandPrefetchDelay: 500,
    timePollInterval: 200,
    scheduleLoadTime: 25 * 3600 * 1000,
    foregroundFseqPrefetchTime: 2 * 1000,
    backgroundFseqPrefetchTime: 2 * 1000,
    dontSleepIfDurationLessThan: 2,
    skipFrameIfLateByMoreThan: 5,
    // Frames are composed this far ahead of their wire time so the output worker can pace the send.
    composeLeadMs: 50,
};

type ResolvedPlay = {
    seqId: string;
    seq?: SequenceRecord;
    atTime: number;
    offsetMS: number;
    durationMS?: number;
};

/** Slot offset -> time into the material, applying lead/trail settings.
 *  Negative while a positive lead pads; shifted forward when a negative
 *  lead trims the start. May run past the material's end (trail pad). */
function contentTimeMS(seq: SequenceRecord | undefined, slotOffsetMS: number): number {
    if (!seq?.settings) return slotOffsetMS;
    const t = getSeqTimesMS(seq);
    return slotOffsetMS - t.startLeadToSeqMS + t.startTrimOffSeqMS;
}

/** The audio file's playback position as heard on this player's speakers when the
 *  lights show `contentMS` into the sequence: the sync adjust pushes the music
 *  later (positive) or earlier (negative) than the lights. */
function audioPositionMS(contentMS: number): number {
    return contentMS - playbackParams.audioTimeAdjMs;
}

/** What the MultiSync master describes for the output at `contentMS` into a
 *  sequence: the fseq frame while inside the file, and the audio position
 *  while that is inside the file's span too. Pads report neither. */
function syncFrameInfo(
    fsf: string,
    seq: SequenceRecord | undefined,
    contentMS: number,
    header: { frames: number; msperframe: number },
): SyncFrameInfo {
    const info: SyncFrameInfo = {};
    const durationMS = header.frames * header.msperframe;
    if (contentMS >= 0 && contentMS < durationMS) {
        const frameNumber = Math.floor(contentMS / header.msperframe);
        info.seq = {
            file: fileBaseName(fsf),
            frameNumber,
            secondsElapsed: (frameNumber * header.msperframe) / 1000,
        };
    }
    const audio = seq?.files?.audio;
    if (audio) {
        const audioMS = audioPositionMS(contentMS);
        if (audioMS >= 0 && audioMS < durationMS) {
            info.media = { file: fileBaseName(audio), secondsElapsed: audioMS / 1000 };
        }
    }
    return info;
}

/** Prefetch confidence tiers (lower = higher priority). */
const PREFETCH_TIER = { HAPPY: 0, BACKGROUND: 1, SPECULATIVE: 2 } as const;

// Speculative branches (skip / down-stack) only need the immediate target ready, not
// the whole post-skip timeline — look just a few seconds ahead, never beyond the
// committed horizon.
const SPECULATIVE_HORIZON_MS = 5000;

/**
 * Run a fork of the player state forward over `horizon` and return the sequences it
 * actually plays — the current play plus future starts, with preemptions resolved by
 * the run itself. This is the prefetch "generation": the concrete near-future play
 * list, instead of the union of every schedule/stack/queue source.
 *
 * `mutate` applies a hypothetical command (skip, stop) to the fork first, so the same
 * enumerator yields the speculative "what would play if they skipped" branches.
 */
function enumerateResolvedPlays(
    runState: PlayerRunState | undefined,
    fromTime: number,
    horizon: number,
    schedahead: number,
    mutate?: (snap: PlayerRunState, at: number) => void,
): ResolvedPlay[] {
    if (!runState) return [];
    const plays: ResolvedPlay[] = [];
    const seen = new Set<string>();
    try {
        const snap = runState.snapshot();
        if (mutate) mutate(snap, fromTime);

        // The current play started before `fromTime`, so it isn't a future log event —
        // take it from the resolved current action.
        const cur = snap.getUpcomingItems(horizon, schedahead, 1)?.curPLActions?.actions?.[0];
        if (cur && !cur.end && cur.seqId && cur.seq) {
            plays.push({
                seqId: cur.seqId,
                seq: cur.seq,
                atTime: cur.atTime,
                offsetMS: cur.offsetMS ?? 0,
                durationMS: cur.durationMS,
            });
            seen.add(`${cur.seqId}@${cur.atTime}`);
        }

        // Future starts within the horizon, resolved (preemptions and all) by the run.
        const log = snap.readOutScheduleUntil(fromTime + horizon, 200);
        const starts = log.filter(
            (l) => (l.eventType === 'Sequence Started' || l.eventType === 'Sequence Resumed') && !!l.sequenceId,
        );
        for (let i = 0; i < starts.length; i++) {
            const s = starts[i];
            const key = `${s.sequenceId}@${s.eventTime}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const seq = snap.sequencesById.get(s.sequenceId!);
            const nextTime = i + 1 < starts.length ? starts[i + 1].eventTime : fromTime + horizon;
            const durationMS = seq?.work?.length ? seq.work.length * 1000 : nextTime - s.eventTime;
            plays.push({ seqId: s.sequenceId!, seq, atTime: s.eventTime, offsetMS: s.timeIntoSeqMS ?? 0, durationMS });
        }
    } catch (e) {
        emitError(`enumerateResolvedPlays failed: ${(e as Error).message}`);
    }
    return plays;
}

let latestSettings: PlaybackSettings | undefined = undefined;
let lastRfRemoteToken: string | undefined = undefined;
let rfConfigInitialized = false;

/** The show's own sync remotes, from the layout. Refreshed with the controllers. */
let showSyncRemotes: SyncRemoteTarget[] = [];

/**
 * The multisync settings in force: the hand-kept remote list plus the show's
 * own remotes. A remote reached only through a proxy is left out — sync is UDP
 * straight to the device, and the warning for that is raised when the
 * controllers load.
 */
/**
 * Work out whether sync goes out, and to whom.
 *
 * The layout's remotes are added to whatever the operator listed by hand, and a
 * proxied remote is left out because sync is UDP straight to the device and a
 * proxy forwards HTTP only. `auto` then decides by the result: if there is
 * nobody to sync, sending it is pointless, and if there is anybody, not
 * sending it means they sit idle through the show.
 *
 * No setting, or a saved setting with no `mode`, also means `auto`; `enabled`
 * alone is honoured only when true, as an older build's "on".
 */
function multisyncConfigFor(cfg: MultiSyncConfig | undefined): MultiSyncConfig | undefined {
    cfg ??= { remotes: [] };
    const listed = (cfg.remotes ?? []).map((r) => r.trim()).filter((r) => r.length > 0);
    const have = new Set(listed.map((r) => r.replace(/:\d+$/, '').toLowerCase()));
    const added: string[] = [];
    for (const r of showSyncRemotes) {
        if (r.proxy || have.has(r.address.toLowerCase())) continue;
        have.add(r.address.toLowerCase());
        added.push(r.address);
    }
    const remotes = added.length ? [...listed, ...added] : listed;
    // An explicit list is reason enough on its own: an xSchedule remote the
    // operator typed in is someone to sync, whatever the layout says.
    const mode = cfg.mode ?? (cfg.enabled ? 'on' : 'auto');
    const enabled = mode === 'on' ? true : mode === 'off' ? false : remotes.length > 0;
    return { ...cfg, enabled, ...(added.length ? { remotes } : {}) };
}

function dispatchSettings(settings: PlaybackSettings) {
    latestSettings = settings;
    multiSync.configure(multisyncConfigFor(settings.sync?.multisync));
    sendIdleBlackFrames = settings.sendIdleBlackFrames !== false;
    curPipeline?.settings({ blackFramesEnabled: sendIdleBlackFrames });
    applySendSlotFraction(settings);
    applyRepeatRules();
    const nasa = settings.audioSyncAdjust ?? 0;
    if (nasa != playbackParams.audioTimeAdjMs) {
        playbackParams.audioTimeAdjMs = nasa;
        ++curAudioSyncNum;
    }
    audioInject.configure(settings, nasa);
    audioInject.listen(settings.advanced?.audioPort ?? 4050);
    // Only reconfigure the RF worker when the input it cares about actually
    // changes. Settings get pushed on every auto-save (often), and each call
    // would otherwise reset the RF worker's cached state and log.
    const nextToken = settings.viewerControl.remoteFalconToken;
    if (!rfConfigInitialized || nextToken !== lastRfRemoteToken) {
        rfConfigInitialized = true;
        lastRfRemoteToken = nextToken;
        setRFWarningCallback((msg) => emitWarning(`Remote Falcon: ${msg}`));
        setRFConfig(
            {
                remoteToken: nextToken,
            },
            (next) => {
                const settings = latestSettings;
                if (!settings) return;
                const rfc = getActiveViewerControlSchedule(settings.viewerControl, 'remote-falcon');
                if (!rfc) return;
                const pl = curPlaylists?.find((pl) => pl.title.toLowerCase() === rfc?.playlist.toLowerCase());
                if (!pl) return;
                const s = pl.items.find((seq) => seq.sequence === next.playlistIndex);
                if (!s) return;
                if (!admitViewerPick(s.id, 'remote-falcon')) return;
                processCommand({
                    command: 'playsong',
                    immediate: false,
                    songId: s.id,
                    requestId: randomUUID(),
                    priority: 3,
                    source: 'remote-falcon',
                });
            },
        );
    }
}

////////
// Playback stats
const playbackStats: PlaybackStatistics = {
    iteration: 0,
    sentFramesCumulative: 0,
    worstLagHistorical: 0,
    worstAdvanceHistorical: 0,
    avgSendTime: 0,
    maxSendTimeHistorical: 0,
    missedFramesCumulative: 0,
    missedHeadersCumulative: 0,
    skippedFramesCumulative: 0,
    missedBackgroundFramesCumulative: 0,
    framesSkippedDueToManyOutstandingFramesCumulative: 0,
    sentAudioChunksCumulative: 0,
    skippedAudioChunksCumulative: 0,
    cframesSkippedDueToDirectiveCumulative: 0,
    cframesSkippedDueToIncompletePriorCumulative: 0,
    cpacketsDroppedBySenderCumulative: 0,
    lastError: undefined as string | undefined,

    measurementPeriod: 0,
    idleTimePeriod: 0,
    sendTimePeriod: 0,

    audioDecode: {
        fileReadTimeCumulative: 0,
        decodeTimeCumulative: 0,
    },

    // Sequence Decompress
    sequenceDecompress: {
        fileReadTimeCumulative: 0,
        decompressTimeCumulative: 0,
    },

    // Effects Processing
    effectsProcessing: {
        backgroundBlendTimePeriod: 0,
    },
};

// Scale cache budgets to available RAM so we fit on smaller devices. The audio
// cache is a fraction of RAM and the longest song must fit it with room to
// prefetch the next; the FSEQ default suits 8 GB+ boards and is trimmed on ~4 GB
// boards. Warn (surfaced to the UI via playbackStats.lastError) on memory too
// small to run reliably (~2 GB and below).
{
    const totalMemBytes = totalmem();
    const totalMemGB = totalMemBytes / 1e9;
    playbackParams.mp3CacheSeconds = audioCacheSeconds(
        totalMemBytes,
        playbackParams.audioMemFraction,
        playbackParams.audioCacheCeilingSeconds,
    );
    playbackParams.maxAudioSeconds = maxSongSeconds(
        playbackParams.mp3CacheSeconds,
        playbackParams.nextSongHeadroomSeconds,
    );
    if (totalMemGB < 6) {
        playbackParams.fseqSpace = 256_000_000; // 256 MB of decompressed frames
    }
    emitInfo(
        `System RAM ${totalMemGB.toFixed(1)} GB → mp3 cache ${playbackParams.mp3CacheSeconds}s, ` +
            `fseq cache ${Math.round(playbackParams.fseqSpace / 1e6)} MB, ` +
            `max audio length ${formatAudioLength(playbackParams.maxAudioSeconds)}`,
    );
    if (totalMemGB < 2.5) {
        emitError(
            `Low system memory: ${totalMemGB.toFixed(1)} GB. EZPlayer recommends at least 4 GB; ` +
                `audio/FSEQ caches were reduced and playback may be unstable.`,
        );
    }
}

function resetCumulativeCounters() {
    playbackStats.iteration = 0;
    playbackStats.worstAdvanceHistorical = 0;
    playbackStats.worstLagHistorical = 0;
    playbackStats.maxSendTimeHistorical = 0;

    playbackStats.missedHeadersCumulative = 0;
    playbackStats.missedBackgroundFramesCumulative = 0;
    playbackStats.missedFramesCumulative = 0;

    playbackStats.sentFramesCumulative = 0;
    playbackStats.skippedFramesCumulative = 0;
    playbackStats.framesSkippedDueToManyOutstandingFramesCumulative = 0;

    playbackStats.cframesSkippedDueToDirectiveCumulative = 0;
    playbackStats.cframesSkippedDueToIncompletePriorCumulative = 0;
    playbackStats.cpacketsDroppedBySenderCumulative = 0;

    playbackStats.sentAudioChunksCumulative = 0;
    playbackStats.skippedAudioChunksCumulative = 0;

    playbackStats.lastError = undefined;

    resetOutputStatsBase();
    resetZstdStats();

    // Temp diagnostic
    const fsstats = fseqCache?.getStats();
    emitInfo(`Logging out the FSEQ backing pool...`);
    if (fsstats) {
        for (const dpi of fsstats.decompPool) {
            emitInfo(
                `Decomp Pool: size: ${dpi.size}, count: ${dpi.total}, used: ${dpi.inUse}; ${dpi.size * dpi.total} footprint`,
            );
        }
    }
    fseqCache?.resetStats();
    mp3Cache?.resetStats();
}

// Event-loop delay of the playback thread, reported per measurement period.
const loopDelayHist = monitorEventLoopDelay({ resolution: 2 });
loopDelayHist.enable();

const playbackStatsAgg: OverallFrameSendStats = {
    nSends: 0,
    intervalStart: 0,
    totalSendTime: 0,
    totalIdleTime: 0,
    totalMixTime: 0,
};

///////
// Clockkeeping
const rtcConverter = new ClockConverter('mrtc', 0, performance.now());
// Seed now — computeTime() returns 0 until the first sample arrives.
rtcConverter.addSample(Date.now(), performance.now());

const _pollTimes = setInterval(async () => {
    const pn = performance.now();
    const realTime = Date.now();
    rtcConverter.addSample(realTime, pn);
}, playbackParams.timePollInterval);

///////
// The actual variables here
let showFolder: string | undefined = undefined;
let isPaused = false;
/** A graceful stop is in progress: still playing, but ending at the next
 *  convenient point. Reported as "Stopping". */
let stoppingGracefully = false;
/** Headline level for status / legacy consumers (see recomputeVolumeGains). */
let volume = 100;
let muted = false;
/** Current (slewed) level per output target id. */
const outputLevels = new Map<string, number>();
let volumeMode: 'default' | 'outputs' = 'default';
let volumeTargetsNow: VolumeTarget[] = [];
/** Linear gain per output key, mute applied; shipped with every audio chunk. */
let outputGains: Record<string, number> = {};
/** Live (slewed) output brightness 0..100 and color temperature in kelvin. */
let brightnessNow = 100;
let colorTemperatureNow = COLOR_TEMPERATURE_NEUTRAL_K;
/** True while a schedule window, not the default, sets the brightness targets. */
let brightnessScheduled = false;
let curAudioSyncNum = 1;
let pendingSchedule: PlayerCommand | undefined = undefined;
/** The newest schedupdate received. A handler still awaiting may hold an older one. */
let latestSchedule: Extract<PlayerCommand, { type: 'schedupdate' }> | undefined = undefined;
let curSequences: SequenceRecord[] | undefined = undefined;
let curPlaylists: PlaylistRecord[] | undefined = undefined;
let curSchedule: ScheduledPlaylist[] | undefined = undefined;
let modelRecs: ModelRec[] | undefined = undefined;
let controllerStates: ControllerState[] | undefined = undefined;
/**
 * A model as the viewers are given it.  The viewers can undo an xLights dimming
 * curve baked into the data they are fed, which they need for a file played
 * straight (the cloud, an older player).  The data this player feeds them has
 * no curve in it: the curve is undone on the way in and applied once, on the
 * way out to the controllers.  So the viewers are told gamma 1 at full
 * brightness, and correct nothing.
 */
function viewerCoords(nr: GetNodeResult): GetNodeResult {
    return nr.colorProfile ? { ...nr, colorProfile: { ...nr.colorProfile, allGamma: 1, allBrightness: 1 } } : nr;
}

let modelCoordinates: Map<string, GetNodeResult> | undefined = undefined;
let modelCoordinates2D: Map<string, GetNodeResult> | undefined = undefined;
let modelSubModels = new Map<string, SubModelResult[]>();
let parsedControllerDoc: ControllersAndModelChannels | undefined = undefined;

let viewObjects: ViewObject[] = [];
let layoutSettings: LayoutSettings = {};
let movingHeads: MhFixtureInfo[] = [];

let backgroundPlayerRunState: PlayerRunState = new PlayerRunState(Date.now());
let foregroundPlayerRunState: PlayerRunState = new PlayerRunState(Date.now());
// Separate time (within foregroundPlayerRunState)... we will front-run the audio a bit.
//  Audio up to this time has already been sent out.
//  If you send this back in time (say to pick up the start of an immediate play) audio will overlap.  C'est la vie.
let audioPlayerRunTime: number = foregroundPlayerRunState.currentTime;
let targetFrameRTC: number = foregroundPlayerRunState.currentTime;

let volumeSF = 1.0; // Most representations are 0-100, not this one

// Thread-safe stop flag to prevent further frame sending after stop
let isStopped = false;
// Set when the show folder changes while processQueue is running.
// processQueue detects this, breaks out of its loop, and the handler
// starts a fresh processQueue that reinitializes controllers & frame buffer.
let shouldRestart = false;
const multiSync = new MultiSyncSender();
let sendIdleBlackFrames = true;
/** Most of a frame interval the paced send may spread a frame's packets over; 0 sends one burst per frame. */
let maxSlotFraction = 0.5;

function pacedSendDescription(fraction: number): string {
    return fraction > 0 ? `Paced send: slot fraction ${fraction}` : 'Paced send off: each frame goes out as one burst';
}

/** Take the slot fraction from settings; unset or out of range means the default. */
function applySendSlotFraction(settings: PlaybackSettings) {
    const f = settings.advanced?.sendSlotFraction;
    const next = f !== undefined && Number.isFinite(f) && f >= 0 && f <= 0.95 ? f : 0.5;
    if (next === maxSlotFraction) return;
    maxSlotFraction = next;
    emitInfo(pacedSendDescription(next));
    curPipeline?.settings({ maxSlotFraction: next });
}
/** `suppressoutput` command: frames are produced but no packets go to controllers. */
let outputSuppressed = false;
let curPipeline: PixelPipeline | undefined;

// Set when the next installNewSchedule() must do a full rebuild of the run states
// (folder change or an explicit forceRestart / "reload" from the UI) rather than a
// nondisruptive reconcile. This is the nuclear path: it discards live runtime state
// (interactive queue, immediate item, stopped schedules, exact cursor position).
let pendingFullRebuild = false;

let mp3Cache: MP3PrefetchCache | undefined = undefined;
let fseqCache: FSeqPrefetchCache | undefined = undefined;

/////
// Update time variables
let lastPRSSchedUpdate: number = 0;

////////
// Build a filename index of the show folder tree in a single pass.
// Returns a Map from lowercase filename to show-folder-relative path (forward slashes).
// When multiple files share the same name, the shallowest one wins.
////////
async function buildShowFolderIndex(folder: string, maxDepth = 5): Promise<Map<string, string>> {
    const index = new Map<string, string>();

    async function scan(dir: string, depth: number): Promise<void> {
        if (depth > maxDepth) return;
        let entries: import('fs').Dirent[];
        try {
            entries = await fsp.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }
        const subdirs: string[] = [];
        for (const entry of entries) {
            if (entry.isFile()) {
                const key = entry.name.toLowerCase();
                // Shallowest wins — don't overwrite if already found at a higher level
                if (!index.has(key)) {
                    const abs = path.join(dir, entry.name);
                    index.set(key, path.relative(folder, abs).replace(/\\/g, '/'));
                }
            } else if (entry.isDirectory()) {
                subdirs.push(path.join(dir, entry.name));
            }
        }
        // Recurse into subdirectories (breadth-first by level)
        for (const sub of subdirs) {
            await scan(sub, depth + 1);
        }
    }

    await scan(folder, 0);
    return index;
}

// Resolve a file path from the XML to a show-folder-relative path.
// resolveShowAssetPath (epp) handles foreign-platform absolute paths too —
// a layout authored on Windows and copied to a Linux player carries C:\...
// refs that POSIX path.isAbsolute doesn't recognize as absolute.
const resolveFilePathFromIndex = resolveShowAssetPath;

/** Test + Tweak: the show's tweak document, its wiring overrides and the running test pattern. */
const testTweak = new TestTweakService({
    log: (level, msg) => (level === 'error' ? emitError(msg) : level === 'warn' ? emitWarning(msg) : emitInfo(msg)),
    onWiringChanged: () => {
        if (parsedControllerDoc)
            send({ type: 'knownControllers', controllers: deriveKnownControllers(parsedControllerDoc) });
    },
});

/** Vertical matrices of the layout last loaded; the matrix intents need them and the XML is not kept. */
let lastVerticalMatrices: ReadonlySet<string> = new Set<string>();

/** The xLights controllers with their upload intent, wiring overrides applied. */
function deriveKnownControllers(parsed: ControllersAndModelChannels): KnownController[] {
    const { controllers, models } = parsed;
    const portIntent = buildPortIntent(models);
    const modelIntents = buildModelIntents(models);
    const serialIntent = buildSerialIntent(models);
    const matrixIntent = buildMatrixIntents(models, lastVerticalMatrices);
    return controllers.map((c) =>
        xlControllerToKnown(
            c,
            portIntent.get(c.name),
            modelIntents.get(c.name),
            serialIntent.get(c.name),
            matrixIntent.panels.get(c.name),
            matrixIntent.virtuals.get(c.name),
        ),
    );
}

////////
// Load XML coordinates independently (can be called before processQueue)
////////
async function loadXmlCoordinates() {
    if (!showFolder) {
        emitWarning(`[loadXmlCoordinates] showFolder not set, skipping XML load`);
        return;
    }
    await testTweak.load(showFolder);

    const xmlPath = path.join(showFolder, `xlights_rgbeffects.xml`);
    const netPath = path.join(showFolder, `xlights_networks.xml`);

    let xrgb;
    let xnet;
    try {
        xrgb = await loadXmlFile(xmlPath);
        migrateToFormat(xrgb, 'x2026_3');
        xnet = await loadXmlFile(netPath);
    } catch (err) {
        emitError(`[loadXmlCoordinates] Failed to load XML file: ${err}`);
        xrgb = null;
        xnet = null;
    }

    modelCoordinates = new Map<string, GetNodeResult>();
    modelCoordinates2D = new Map<string, GetNodeResult>();
    modelSubModels = new Map<string, SubModelResult[]>();
    movingHeads = [];
    layoutSettings = {};
    parsedControllerDoc = undefined;
    testTweak.setShow([], []);
    let knownControllers: KnownController[] = [];

    if (xrgb && xnet) {
        const gmc2d = getAllModelCoordinates(xrgb, xnet, true, PARSE_OPTS);
        const gmc3d = getAllModelCoordinates(xrgb, xnet, false, PARSE_OPTS);

        // Extract moving head fixture definitions
        try {
            movingHeads = getAllMovingHeads(xrgb, xnet, PARSE_OPTS);
            emitInfo(`[loadXmlCoordinates] Found ${movingHeads.length} moving head fixture(s)`);
        } catch (mhErr) {
            emitWarning(`[loadXmlCoordinates] Error extracting moving heads: ${mhErr}`);
        }

        // Best-effort: a parse failure yields no controllers.
        try {
            const parsed = getControllersAndModelChannels(xrgb, xnet, {
                ...PARSE_OPTS,
                // Surface library-side skips in the warning log, not console.
                logger: (msg) => emitWarning(msg),
            });
            parsedControllerDoc = parsed;
            lastVerticalMatrices = verticalMatrixNames(xrgb);
            // xLights groups, offered to Test + Tweak as flat lists; groups that reach no model of this show are left out.
            const modelNames = new Set(parsed.models.map((m) => m.name));
            const xlGroups = flattenModelGroups(getAllModelGroups(xrgb), (n) => modelNames.has(n))
                .filter((g) => g.models.length + g.subModels.length > 0)
                .map((g) => ({ name: g.name, models: g.models, subModels: g.subModels }));
            testTweak.setShow(parsed.models, parsed.controllers, xlGroups);
            knownControllers = deriveKnownControllers(parsed);
            emitInfo(`[loadXmlCoordinates] Found ${knownControllers.length} xLights controller(s)`);
        } catch (cErr) {
            emitWarning(`[loadXmlCoordinates] Error extracting controllers: ${cErr}`);
        }

        if (xrgb.documentElement.tagName !== 'xrgb') {
            emitError(`[loadXmlCoordinates] XML root element is not 'xrgb', got: ${xrgb.documentElement.tagName}`);
        } else {
            // Active models only for the viewers; the library parses every
            // model and surfaces the Active flag on ModelResult.
            for (const [name, mr] of gmc3d.models) {
                if (!mr.active) continue;
                modelCoordinates.set(name, viewerCoords(mr.nodeResult));
                if (mr.subModels?.length) modelSubModels.set(name, mr.subModels);
                const nr2d = gmc2d.models.get(name)?.nodeResult;
                if (nr2d) {
                    modelCoordinates2D.set(name, viewerCoords(nr2d));
                }
            }

            emitInfo(
                `[loadXmlCoordinates] Loaded ${modelCoordinates.size} models with 3D coordinates and ${modelCoordinates2D.size} models with 2D coordinates`,
            );

            // Build a file index of the show folder tree once, up front.
            // This replaces N separate recursive directory scans with a single pass.
            const resolvedShow = showFolder ? path.resolve(showFolder) : '';
            let fileIndex = new Map<string, string>();
            if (resolvedShow) {
                try {
                    fileIndex = await buildShowFolderIndex(resolvedShow);
                    emitInfo(`[loadXmlCoordinates] Built file index: ${fileIndex.size} files`);
                } catch (indexErr) {
                    emitWarning(`[loadXmlCoordinates] Failed to build file index: ${indexErr}`);
                }
            }

            // Parse view_objects (meshes like house models)
            try {
                viewObjects = [];

                for (const vo of getAllViewObjects(xrgb)) {
                    // Process Mesh objects with OBJ files
                    if (vo.displayAs === 'Mesh' && vo.objFile && vo.active) {
                        const resolvedObjFile = resolveFilePathFromIndex(vo.objFile, resolvedShow, fileIndex);
                        if (!resolvedObjFile) {
                            emitWarning(
                                `[loadXmlCoordinates] Could not resolve "${vo.objFile}" for view object "${vo.name}"`,
                            );
                            continue;
                        }

                        viewObjects.push({
                            name: vo.name,
                            displayAs: vo.displayAs,
                            objFile: resolvedObjFile,
                            worldPosX: vo.worldPosX,
                            worldPosY: vo.worldPosY,
                            worldPosZ: vo.worldPosZ,
                            scaleX: vo.scaleX,
                            scaleY: vo.scaleY,
                            scaleZ: vo.scaleZ,
                            rotateX: vo.rotateX,
                            rotateY: vo.rotateY,
                            rotateZ: vo.rotateZ,
                            brightness: vo.brightness,
                            active: vo.active,
                        });
                    } else if (vo.displayAs === 'Image' && vo.imageFile && vo.active) {
                        // Process Image view objects (textured planes)
                        const resolvedImageFile = resolveFilePathFromIndex(vo.imageFile, resolvedShow, fileIndex);
                        if (!resolvedImageFile) {
                            emitWarning(
                                `[loadXmlCoordinates] Could not resolve image "${vo.imageFile}" for view object "${vo.name}"`,
                            );
                            continue;
                        }

                        viewObjects.push({
                            name: vo.name,
                            displayAs: vo.displayAs,
                            imageFile: resolvedImageFile,
                            worldPosX: vo.worldPosX,
                            worldPosY: vo.worldPosY,
                            worldPosZ: vo.worldPosZ,
                            scaleX: vo.scaleX,
                            scaleY: vo.scaleY,
                            scaleZ: vo.scaleZ,
                            rotateX: vo.rotateX,
                            rotateY: vo.rotateY,
                            rotateZ: vo.rotateZ,
                            brightness: vo.brightness,
                            transparency: vo.transparency,
                            active: vo.active,
                        });
                    }
                }

                // Surface Image *models* as ImagePlane view objects too.  The
                // model carries imageInfo (path, off-brightness, white-as-alpha,
                // custom tint) and a world transform matrix that already encodes
                // position/rotation/scale in xLights units, so we pass the matrix
                // through verbatim and let the renderer apply it.
                let imageModelCount = 0;
                for (const [modelName, modelEntry] of gmc3d.models.entries()) {
                    const nr = modelEntry.nodeResult;
                    if (!nr.imageInfo) continue;
                    // Deactivated Image models don't render — same filter the
                    // pixel-model loop applies.
                    if (!modelEntry.active) continue;
                    const resolvedImageFile = resolveFilePathFromIndex(nr.imageInfo.imageFile, resolvedShow, fileIndex);
                    if (!resolvedImageFile) {
                        emitWarning(
                            `[loadXmlCoordinates] Could not resolve image "${nr.imageInfo.imageFile}" for image model "${modelName}"`,
                        );
                        continue;
                    }
                    viewObjects.push({
                        name: modelName,
                        displayAs: 'Image',
                        imageFile: resolvedImageFile,
                        // Identity placeholders — the renderer uses worldMatrix instead.
                        worldPosX: 0,
                        worldPosY: 0,
                        worldPosZ: 0,
                        scaleX: 1,
                        scaleY: 1,
                        scaleZ: 1,
                        rotateX: 0,
                        rotateY: 0,
                        rotateZ: 0,
                        active: true,
                        startChannel: modelEntry.channelMapping.firstChannel,
                        channelsPerNode: modelEntry.channelMapping.channelsPerNode,
                        nodeCount: modelEntry.channelMapping.totalNodes,
                        modelName,
                        imageInfo: nr.imageInfo,
                        worldMatrix: Array.from(nr.toWorldCoords as Float32Array),
                    });
                    imageModelCount++;
                }

                emitInfo(
                    `[loadXmlCoordinates] Loaded ${viewObjects.length} view objects (meshes + images${imageModelCount ? ` incl. ${imageModelCount} image model${imageModelCount === 1 ? '' : 's'}` : ''})`,
                );
            } catch (parseErr) {
                emitError(`[loadXmlCoordinates] Error parsing view_objects element: ${parseErr}`);
            }

            // Parse layout <settings> element (backgroundImage, previewWidth, etc.)
            try {
                const parsedSettings = getLayoutSettings(xrgb);

                if (parsedSettings.backgroundImage) {
                    const resolved = resolveFilePathFromIndex(parsedSettings.backgroundImage, resolvedShow, fileIndex);
                    if (resolved) {
                        layoutSettings.backgroundImage = resolved;
                    } else {
                        emitWarning(
                            `[loadXmlCoordinates] Could not resolve backgroundImage "${parsedSettings.backgroundImage}"`,
                        );
                    }
                }
                if (parsedSettings.backgroundBrightness !== undefined) {
                    layoutSettings.backgroundBrightness = parsedSettings.backgroundBrightness;
                }
                if (parsedSettings.previewWidth !== undefined) {
                    layoutSettings.previewWidth = parsedSettings.previewWidth;
                }
                if (parsedSettings.previewHeight !== undefined) {
                    layoutSettings.previewHeight = parsedSettings.previewHeight;
                }
                if (parsedSettings.scaleImage !== undefined) {
                    layoutSettings.scaleImage = parsedSettings.scaleImage;
                }
                if (parsedSettings.layoutMode3D !== undefined) {
                    layoutSettings.layoutMode3D = parsedSettings.layoutMode3D;
                }
                // The ruler lives among the view objects, but it is a fact about the whole layout.
                const ruler = rulerFromLayout(xrgb);
                if (ruler) layoutSettings.ruler = ruler;

                if (layoutSettings.backgroundImage) {
                    emitInfo(
                        `[loadXmlCoordinates] Layout settings: bg="${layoutSettings.backgroundImage}" brightness=${layoutSettings.backgroundBrightness} preview=${layoutSettings.previewWidth}x${layoutSettings.previewHeight} fill=${layoutSettings.scaleImage}`,
                    );
                }
            } catch (parseErr) {
                emitError(`[loadXmlCoordinates] Error parsing settings element: ${parseErr}`);
            }

            // backgroundImage paths are show-folder-relative; resolve them here.
            try {
                layoutSettings.modelGroups = getAllModelGroups(xrgb);
                const parsedGroups = getAllLayoutGroups(xrgb);
                if (parsedGroups.length > 0) {
                    layoutSettings.layoutGroups = parsedGroups.map((g) => ({
                        name: g.name,
                        backgroundImage: g.backgroundImage
                            ? resolveFilePathFromIndex(g.backgroundImage, resolvedShow, fileIndex) || undefined
                            : undefined,
                        posX: g.posX,
                        posY: g.posY,
                        paneWidth: g.paneWidth,
                        paneHeight: g.paneHeight,
                        backgroundBrightness: g.backgroundBrightness,
                        backgroundAlpha: g.backgroundAlpha,
                        scaleImage: g.scaleImage,
                    }));

                    const names = parsedGroups
                        .slice(0, 8)
                        .map((g) => g.name)
                        .join(', ');
                    emitInfo(
                        `[loadXmlCoordinates] layoutGroups parsed: ${parsedGroups.length}` +
                            (names ? `; groups=[${names}]` : ''),
                    );
                } else {
                    emitWarning('[loadXmlCoordinates] No <layoutGroups> section found in xlights_rgbeffects.xml');
                }
            } catch (parseErr) {
                emitError(`[loadXmlCoordinates] Error parsing layoutGroups element: ${parseErr}`);
            }

            // Named viewpoints (saved 3D camera poses) — surfaced for the Preview3D viewpoint chooser.
            try {
                const vpResult = getAllViewpoints(xrgb);
                if (vpResult.viewpoints.length > 0 || vpResult.default2D || vpResult.default3D) {
                    layoutSettings.viewpoints = vpResult;
                    emitInfo(
                        `[loadXmlCoordinates] viewpoints parsed: ${vpResult.viewpoints.length}` +
                            (vpResult.default3D ? '; has default3D' : '') +
                            (vpResult.default2D ? '; has default2D' : ''),
                    );
                }
            } catch (parseErr) {
                emitError(`[loadXmlCoordinates] Error parsing Viewpoints element: ${parseErr}`);
            }
        }
    }

    // Push loaded coordinates to main thread so server worker cache stays current
    const coords3D: Record<string, GetNodeResult> = {};
    for (const [name, coord] of modelCoordinates.entries()) {
        coords3D[name] = coord;
    }
    const coords2D: Record<string, GetNodeResult> = {};
    for (const [name, coord] of modelCoordinates2D.entries()) {
        coords2D[name] = coord;
    }
    send({
        type: 'modelCoordinates',
        coords3D,
        coords2D,
        viewObjects,
        layoutSettings,
        movingHeads,
        controllers: knownControllers,
    });
}

/** xLights controller record → the lean KnownController the reconcile grid
 *  uses. Only an explicit `Inactive` state counts as disabled; empty strings
 *  collapse to undefined. */
function xlControllerToKnown(
    c: XlControllerInfo,
    ports?: ControllerPortIntent[],
    modelIntents?: ControllerModelIntent[],
    serialPorts?: ControllerSerialPortIntent[],
    panelMatrices?: ControllerPanelMatrixIntent[],
    virtualMatrices?: ControllerVirtualMatrixIntent[],
): KnownController {
    // The controller Description may carry our [MFT:<ms>] min-frame-time tag.
    const mft = new ExplicitControllerDesc(c.description ?? '').minFrameTime;
    const maxFps = mft > 0 ? Math.round(1000 / mft) : undefined;
    const enableState =
        c.activeState === 'Active'
            ? ('enabled' as const)
            : c.activeState === 'Inactive'
              ? ('disabled' as const)
              : c.activeState === 'xLights Only'
                ? ('xlightsOnly' as const)
                : undefined;
    return {
        name: c.name,
        address: c.address || undefined,
        active: c.activeState !== 'Inactive',
        enableState,
        vendor: c.vendor || undefined,
        model: c.model || undefined,
        variant: c.variant || undefined,
        defaultBrightness: c.defaultBrightnessUnderFullControl,
        defaultGamma: c.defaultGammaUnderFullControl,
        fullxLightsControl: c.fullxLightsControl,
        protocol: c.protocol || undefined,
        proxy: c.fppProxy || undefined,
        monitor: c.monitor,
        priority: c.priority,
        suppressDuplicates: c.suppressDuplicates,
        forceLocalIP: c.forceLocalIP || undefined,
        startChannel: c.startChannel,
        channelCount: c.maxChannels,
        ports: ports && ports.length ? ports : undefined,
        modelIntents: modelIntents && modelIntents.length ? modelIntents : undefined,
        serialPorts: serialPorts && serialPorts.length ? serialPorts : undefined,
        panelMatrices: panelMatrices && panelMatrices.length ? panelMatrices : undefined,
        virtualMatrices: virtualMatrices && virtualMatrices.length ? virtualMatrices : undefined,
        outputs: dropUnusedTrailingOutputs(xlControllerOutputs(c), [
            ...(modelIntents ?? []),
            ...(serialPorts ?? []),
            ...(panelMatrices ?? []),
            ...(virtualMatrices ?? []),
        ]),
        maxFps,
        source: 'xlights',
    };
}

/**
 * Serial protocol names. A model on
 * one of these plugs into a serial (DMX/Renard/LOR/etc) connector, not a pixel port,
 * so it must never be counted as pixels — 50 DMX channels are not 17 pixels.
 */
const SERIAL_PROTOCOLS = new Set([
    'dmx',
    'dmx512',
    'dmx-open',
    'opendmx',
    'dmx-pro',
    'lor',
    'renard',
    'genericserial',
    'pixelnet',
    'pixelnet-lynx',
    'pixelnet-open',
]);

/**
 * LED panel matrix protocols. A model on one of these is drawn on a HUB75 or
 * ColorLight matrix the controller owns, not strung off a pixel port — treating
 * it as pixels uploads a 192x32 panel as a pixel string on "port 1".
 */
const PANEL_MATRIX_PROTOCOLS = new Set([
    'led panel matrix',
    'led panel matrix - hat/cap/cape',
    'led panel matrix - colorlight',
]);

/** The HDMI/framebuffer virtual matrix protocol. */
const VIRTUAL_MATRIX_PROTOCOL = 'virtual matrix';

function isPanelMatrixProtocol(protocol: string | undefined): boolean {
    return !!protocol && PANEL_MATRIX_PROTOCOLS.has(protocol.toLowerCase());
}

function isVirtualMatrixProtocol(protocol: string | undefined): boolean {
    return !!protocol && protocol.toLowerCase() === VIRTUAL_MATRIX_PROTOCOL;
}

/** Neither pixel nor serial: matrices have their own upload paths. */
function isMatrixProtocol(protocol: string | undefined): boolean {
    return isPanelMatrixProtocol(protocol) || isVirtualMatrixProtocol(protocol);
}

function isSerialProtocol(protocol: string | undefined): boolean {
    return !!protocol && SERIAL_PROTOCOLS.has(protocol.toLowerCase());
}

/** Serial-port intent per controller: models on serial protocols grouped by
 *  port, in channel order, with the port's total channel span. */
function buildSerialIntent(models: XlModelChannelInfo[]): Map<string, ControllerSerialPortIntent[]> {
    const byKey = new Map<string, { controller: string; port: number; models: XlModelChannelInfo[] }>();
    for (const m of models) {
        if (!m.controllerName || m.controllerPort <= 0 || !isSerialProtocol(m.controllerProtocol)) continue;
        const key = `${m.controllerName}\u0000${m.controllerPort}`;
        const g = byKey.get(key) ?? { controller: m.controllerName, port: m.controllerPort, models: [] };
        g.models.push(m);
        byKey.set(key, g);
    }
    const out = new Map<string, ControllerSerialPortIntent[]>();
    for (const g of byKey.values()) {
        g.models.sort((a, b) => a.startChannel - b.startChannel);
        const first = g.models[0];
        const last = g.models[g.models.length - 1];
        // The frame starts where the first fixture's DMX address puts it: a PAR
        // addressed at channel 10 sits nine channels into the frame.
        const startChannel = first.startChannel - (Math.max(1, first.controllerConnection?.dmxChannel ?? 1) - 1);
        const arr = out.get(g.controller) ?? [];
        arr.push({
            port: g.port,
            models: g.models.map((m) => m.name),
            modelChannels: g.models.map((m) => ({
                name: m.name,
                startChannel: m.startChannel,
                channels: m.channelCount,
            })),
            // The span the port must carry: frame start through the last
            // model's last channel (gaps between models included).
            channels: last.startChannel + last.channelCount - startChannel,
            startChannel,
            // The name is the controller's own: xLights writes whichever
            // spelling the target's capability list declares (a Falcon "dmx",
            // an FPP TTY cape "DMX-Open" or "DMX-Pro"), and the upload check
            // validates against that same list. The flavours differ on the
            // wire, so the name is carried through and each driver narrows it
            // to what its hardware does.
            protocol: first.controllerProtocol,
        });
        out.set(g.controller, arr);
    }
    for (const arr of out.values()) arr.sort((a, b) => a.port - b.port);
    return out;
}

/** The controller's outputs as upload intent: E131/ArtNet one entry per
 *  universe, DDP and friends one block spanning the channel range. */
function xlControllerOutputs(c: XlControllerInfo): ControllerOutputIntent[] | undefined {
    const proto = (c.protocol || '').toLowerCase();
    if ((proto === 'e131' || proto === 'artnet') && c.universeSizes.length > 0) {
        const outs: ControllerOutputIntent[] = [];
        let ch = c.startChannel;
        for (let i = 0; i < c.universeSizes.length; i++) {
            outs.push({
                type: proto,
                universe: c.universeNumbers[i],
                startChannel: ch,
                channels: c.universeSizes[i],
            });
            ch += c.universeSizes[i];
        }
        return outs;
    }
    if (!c.maxChannels) return undefined;
    const type = proto || 'ddp';
    return [
        {
            type,
            // xLights keeps the output's id in the <network> BaudRate attribute
            // for every protocol, DDP included.
            universe: c.universeNumbers[0],
            startChannel: c.startChannel,
            channels: c.maxChannels,
            ...(type === 'ddp' ? { keepChannelNumbers: c.keepChannelNumbers } : {}),
        },
    ];
}

/** One model's rich upload intent. Absent fields stay absent — set-vs-unset
 *  semantics matter downstream. Protocol may be '' when xLights has none. */
function modelIntentOf(m: XlModelChannelInfo): ControllerModelIntent {
    const cc = m.controllerConnection;
    const intent: ControllerModelIntent = {
        name: m.name,
        controllerPort: m.controllerPort,
        protocol: m.controllerProtocol || '',
        startChannel: m.startChannel,
        nodeCount: m.nodeCount,
        channels: m.channelCount,
    };
    // Downstream sizing (per-string channel spans) must not guess 3 for RGBW.
    if (m.nodeCount > 0 && m.channelCount % m.nodeCount === 0) {
        intent.channelsPerPixel = m.channelCount / m.nodeCount;
    }
    if (cc) {
        if (cc.brightness !== undefined) intent.brightness = cc.brightness;
        if (cc.gamma !== undefined) intent.gamma = cc.gamma;
        if (cc.colorOrder !== undefined) intent.colorOrder = cc.colorOrder;
        if (cc.nullNodes !== undefined) intent.nullPixels = cc.nullNodes;
        if (cc.endNullNodes !== undefined) intent.endNullPixels = cc.endNullNodes;
        if (cc.groupCount !== undefined) intent.groupCount = cc.groupCount;
        if (cc.reverse !== undefined) intent.reverse = cc.reverse;
        if (cc.zigZag !== undefined) intent.zigZag = cc.zigZag;
        if (cc.smartRemote !== undefined && cc.smartRemote > 0) intent.smartRemote = cc.smartRemote;
        if (cc.smartRemoteType !== undefined) intent.smartRemoteType = cc.smartRemoteType;
        if (cc.ts !== undefined) intent.ts = cc.ts;
        if (cc.srCascadeOnPort !== undefined) intent.srCascadeOnPort = cc.srCascadeOnPort;
        if (cc.srMaxCascade !== undefined) intent.srMaxCascade = cc.srMaxCascade;
    }
    // Per-string spans put each string on its own port downstream, so a model
    // xLights wires as one line (arches, candy canes) is left as one string.
    if (
        modelSpreadsAcrossPorts(m.displayAs) &&
        m.numPhysicalStrings > 1 &&
        m.stringStartChannels.length === m.numPhysicalStrings &&
        m.stringNodeCounts.length === m.numPhysicalStrings
    ) {
        intent.stringStartChannels = m.stringStartChannels;
        intent.stringNodeCounts = m.stringNodeCounts;
    }
    return intent;
}

/** Per-model upload intent grouped by controller name. Only models with a
 *  protocol qualify. */
/**
 * Names of the layout's vertical matrices. The parsed model info does not keep
 * orientation, and the layout spells it two ways: `DisplayAs="Vert Matrix"`,
 * or since the 2026.3 format `DisplayAs="Matrix"` with `Vertical="true"`.
 */
function verticalMatrixNames(xrgb: {
    getElementsByTagName(tag: string): ArrayLike<{ getAttribute(name: string): string | null }>;
}): Set<string> {
    const names = new Set<string>();
    const models = xrgb.getElementsByTagName('model');
    for (let i = 0; i < models.length; i++) {
        const el = models[i];
        const displayAs = el.getAttribute('DisplayAs');
        if (displayAs === 'Vert Matrix' || (displayAs === 'Matrix' && el.getAttribute('Vertical') === 'true')) {
            const name = el.getAttribute('name');
            if (name) names.add(name);
        }
    }
    return names;
}

/**
 * A matrix model's size in pixels, the way xLights sizes a virtual matrix: a
 * vertical matrix is its strings wide and a string's nodes tall, anything else
 * the other way round. Falls back to 64x32, xLights' own default, when the
 * model's strings do not describe a grid.
 */
function matrixSize(m: XlModelChannelInfo, vertical: boolean): { width: number; height: number } {
    const strings = m.numPhysicalStrings || 0;
    const perString = m.stringNodeCounts?.[0] ?? (strings > 0 ? Math.floor(m.nodeCount / strings) : 0);
    if (strings <= 0 || perString <= 0) return { width: 64, height: 32 };
    return vertical ? { width: strings, height: perString } : { width: perString, height: strings };
}

/** Panel and virtual matrix intent per controller. */
function buildMatrixIntents(
    models: XlModelChannelInfo[],
    verticalMatrices: ReadonlySet<string>,
): {
    panels: Map<string, ControllerPanelMatrixIntent[]>;
    virtuals: Map<string, ControllerVirtualMatrixIntent[]>;
} {
    const panelGroups = new Map<string, { controller: string; port: number; models: XlModelChannelInfo[] }>();
    const virtuals = new Map<string, ControllerVirtualMatrixIntent[]>();

    for (const m of models) {
        if (!m.controllerName || m.controllerPort <= 0) continue;
        if (isPanelMatrixProtocol(m.controllerProtocol)) {
            const key = `${m.controllerName}\u0000${m.controllerPort}`;
            const g = panelGroups.get(key) ?? { controller: m.controllerName, port: m.controllerPort, models: [] };
            g.models.push(m);
            panelGroups.set(key, g);
        } else if (isVirtualMatrixProtocol(m.controllerProtocol)) {
            const arr = virtuals.get(m.controllerName) ?? [];
            arr.push({
                port: m.controllerPort,
                model: m.name,
                startChannel: m.startChannel,
                channels: m.channelCount,
                ...matrixSize(m, verticalMatrices.has(m.name)),
            });
            virtuals.set(m.controllerName, arr);
        }
    }

    const panels = new Map<string, ControllerPanelMatrixIntent[]>();
    for (const g of panelGroups.values()) {
        g.models.sort((a, b) => a.startChannel - b.startChannel);
        const first = g.models[0];
        const last = g.models[g.models.length - 1];
        const arr = panels.get(g.controller) ?? [];
        arr.push({
            port: g.port,
            models: g.models.map((m) => m.name),
            startChannel: first.startChannel,
            channels: last.startChannel + last.channelCount - first.startChannel,
            protocol: first.controllerProtocol,
            ...matrixSize(first, verticalMatrices.has(first.name)),
        });
        panels.set(g.controller, arr);
    }
    for (const arr of panels.values()) arr.sort((a, b) => a.port - b.port);
    for (const arr of virtuals.values()) arr.sort((a, b) => a.port - b.port || a.startChannel - b.startChannel);
    return { panels, virtuals };
}

function buildModelIntents(models: XlModelChannelInfo[]): Map<string, ControllerModelIntent[]> {
    const by = new Map<string, ControllerModelIntent[]>();
    for (const m of models) {
        if (!m.controllerName || m.controllerPort <= 0 || !m.controllerProtocol) continue;
        if (isSerialProtocol(m.controllerProtocol)) continue; // see buildSerialIntent
        if (isMatrixProtocol(m.controllerProtocol)) continue; // see buildMatrixIntents
        const arr = by.get(m.controllerName) ?? [];
        arr.push(modelIntentOf(m));
        by.set(m.controllerName, arr);
    }
    testTweak.rewriteIntents(by, modelIntentOf);
    for (const arr of by.values()) arr.sort((a, b) => a.startChannel - b.startChannel);
    return by;
}

/** Per-PHYSICAL-port intent, keyed by controller name — expands multi-string
 *  models and smart-remote cascades onto every port they really land on.
 *  Models without a protocol still count here (unlike buildModelIntents). */
function buildPortIntent(models: XlModelChannelInfo[]): Map<string, ControllerPortIntent[]> {
    const byController = new Map<string, ControllerModelIntent[]>();
    for (const m of models) {
        if (!m.controllerName || m.controllerPort <= 0) continue;
        if (isSerialProtocol(m.controllerProtocol)) continue; // see buildSerialIntent
        if (isMatrixProtocol(m.controllerProtocol)) continue; // see buildMatrixIntents
        const arr = byController.get(m.controllerName) ?? [];
        arr.push(modelIntentOf(m));
        byController.set(m.controllerName, arr);
    }
    testTweak.rewriteIntents(byController, modelIntentOf);
    const out = new Map<string, ControllerPortIntent[]>();
    for (const [name, intents] of byController) {
        intents.sort((a, b) => a.startChannel - b.startChannel);
        out.set(name, portIntentFromModelIntents(intents));
    }
    return out;
}

let frameExportBuffer: SharedArrayBuffer | undefined = undefined;

let audioExportBuffer: SharedArrayBuffer | undefined = undefined;
let audioExportRing: AudioChunkRingBuffer | undefined = undefined;

/**
 * Apply a complementary raised-cosine ramp to the first and last `overlapFrames`
 * frames of an interleaved buffer, in place. Adjacent chunks share `overlapFrames`
 * of identical audio scheduled at the same time; the rising head of one and the
 * falling tail of the previous sum to unity, so the seam reconstructs exactly while
 * the per-buffer resampling edge artifact is weighted to zero. Mutates `interleaved`.
 */
function applyCrossfadeRamp(interleaved: Float32Array, channels: number, overlapFrames: number) {
    const totalFrames = interleaved.length / channels;
    if (overlapFrames <= 0 || totalFrames < overlapFrames * 2) return;
    for (let k = 0; k < overlapFrames; k++) {
        const theta = (Math.PI * (k + 0.5)) / overlapFrames;
        const rise = 0.5 - 0.5 * Math.cos(theta); // 0 -> 1 across the head
        const fall = 0.5 + 0.5 * Math.cos(theta); // 1 -> 0 across the tail (rise + fall === 1)
        const headBase = k * channels;
        const tailBase = (totalFrames - overlapFrames + k) * channels;
        for (let ch = 0; ch < channels; ch++) {
            interleaved[headBase + ch] *= rise;
            interleaved[tailBase + ch] *= fall;
        }
    }
}

/** Injected audio: clients stream and play sounds into named buses (see audiobus.ts). */
const audioInject = new AudioInject({
    mainLeadMs: playbackParams.sendAudioInAdvanceMs + playbackParams.sendAudioChunkMs,
    now: () => rtcConverter.computeTime(performance.now()),
    log: (level, msg) => (level === 'warn' ? emitWarning(msg) : emitInfo(msg)),
    emit: (chunk, gain) => {
        const buf = chunk.samples.buffer as ArrayBuffer;
        send(
            {
                type: 'audioChunk',
                volumeSF,
                outputGains,
                busGain: muted ? 0 : gain,
                chunk: {
                    bus: chunk.bus,
                    sampleRate: 48000,
                    channels: 2,
                    buffer: buf,
                    // Stamped like the show audio: the speaker trim moves it with the lights.
                    playAtRealTime: chunk.playAt + playbackParams.audioTimeAdjMs,
                    clockTime: chunk.playAt,
                    incarnation: chunk.incarnation,
                    advanceSamples: chunk.samples.length,
                    rtcOffsetMs: rtcConverter.computeTime(performance.now()) - Date.now(),
                },
            },
            [buf],
        );
    },
});

/**
 * Publish unity-gain samples to the ring buffer (web/cloud listeners, who set
 * their own volume), then send the same PCM to main for the Electron audio
 * windows, which apply the per-output gains.
 */
function sendAudioChunk(
    samplesUnity: Float32Array,
    playAtRealTime: number,
    incarnation: number,
    sampleRate: number,
    channels: number,
    advanceSamples: number,
) {
    // Sound injected into the show audio joins here, so the speakers and the
    // listeners both get it, crossfaded at the seams like the song.
    const lightsTime = playAtRealTime - playbackParams.audioTimeAdjMs;
    if (audioInject.engine.mainPending(lightsTime)) {
        if (channels === 1) {
            const stereo = new Float32Array(samplesUnity.length * 2);
            for (let i = 0; i < samplesUnity.length; i++) stereo[i * 2] = stereo[i * 2 + 1] = samplesUnity[i];
            samplesUnity = stereo;
            channels = 2;
            advanceSamples *= 2;
        }
        audioInject.engine.mixMain(samplesUnity, channels, sampleRate, lightsTime, advanceSamples / channels);
    } else {
        const frames = samplesUnity.length / channels;
        audioInject.engine.mainSent(lightsTime, sampleRate, advanceSamples / channels, frames);
    }
    // Web/cloud listeners are an independent path: they get the song at unity, never
    // modulated by the local output schedules or mute (they have their own volume).
    // Nor by the local speaker sync adjustment: `playAtRealTime` arrives with
    // `audioTimeAdjMs` folded in for the Electron audio windows (which play at the
    // stamp on the raw context clock, so the user trims their own output latency
    // with that setting). The stream carries the lights' time — browser listeners
    // compensate their own output latency themselves.
    audioExportRing?.publish(
        samplesUnity,
        playAtRealTime - playbackParams.audioTimeAdjMs,
        incarnation,
        sampleRate,
        channels,
        advanceSamples,
        1,
    );
    const buf = samplesUnity.buffer as ArrayBuffer;
    send(
        {
            type: 'audioChunk',
            volumeSF,
            outputGains,
            chunk: {
                sampleRate,
                channels,
                buffer: buf,
                playAtRealTime,
                incarnation,
                advanceSamples,
                rtcOffsetMs: rtcConverter.computeTime(performance.now()) - Date.now(),
            },
        },
        [buf],
    );
}

////////
// Actual logic loops
////////
async function processQueue() {
    if (!showFolder && pendingSchedule?.type === 'schedupdate') {
        showFolder = pendingSchedule.showFolder;
    }

    if (!showFolder) {
        emitError(`[processQueue] showFolder is not set! Cannot proceed.`);
        return;
    }

    if (!mp3Cache) {
        mp3Cache = new MP3PrefetchCache({
            log: emitInfo,
            now: rtcConverter.computeTime(performance.now()),
            mp3SpaceSeconds: playbackParams.mp3CacheSeconds,
            maxAudioSeconds: playbackParams.maxAudioSeconds,
            totalMemBytes: totalmem(),
            // Map record audio -> precomputed derived file. Never builds here; a
            // missing derivation surfaces as an audio error for the song.
            resolveFile: (audioFile, opts) => {
                if (!showFolder) throw new Error(`No show folder to resolve audio for ${audioFile}`);
                return playableAudioPath(audioFile, showFolder, opts);
            },
        });
    }

    emitInfo(pacedSendDescription(maxSlotFraction));

    try {
        if (!modelCoordinates || modelCoordinates.size === 0) {
            await loadXmlCoordinates();
        }

        // What our own records in the show folder add to the layout: frame-rate
        // overrides, the address to send from, and the part a controller plays,
        // which xLights cannot say.
        const { fpsOverrides, roles, forceLocalIPs } = await readControllerRecordOverrides(showFolder!);
        curForceLocalIPs = forceLocalIPs;
        // Fall back to a disk read only when no parsed doc is available.
        const { controllers, models } = parsedControllerDoc
            ? controllersFromParsedXlights(parsedControllerDoc, roles)
            : await readControllersFromXlights(
                  showFolder!,
                  {
                      warnUnusedAttrs: false,
                      // Surface library-side skips in the warning log, not console.
                      logger: (msg) => emitWarning(msg),
                  },
                  roles,
              );
        showSyncRemotes = syncRemotesFromXlights(controllers);
        // Watched: every controller the layout gives an address, except one it
        // marks Inactive. Being unusable as a *sender* is not the same as
        // being uninteresting -- a remote takes sync instead of pixel data and
        // a second player runs the show itself, yet both drive part of the
        // display, and one that is down costs that part with nothing else to
        // say so. An Inactive controller is out of the show by instruction.
        const watched = new Map<string, PingTarget>();
        for (const c of controllers) {
            const xc = c.xlRecord;
            const address = c.setup.address?.trim();
            if (!address || !xc || xc.activeState === 'Inactive' || xc.type !== 'Ethernet') continue;
            if (!watched.has(address)) watched.set(address, pingTargetFor(address, xc.fppProxy));
        }
        watchedAddresses.clear();
        for (const address of watched.keys()) watchedAddresses.add(address);
        setPingConfig({
            targets: [...watched.values()],
            // Pings are cheap; a whole show's controllers go out in one burst.
            concurrency: 64,
            maxSamples: 10,
            intervalS: 5,
        });
        modelRecs = models;
        controllerStates = controllers;

        // Controllers the layout marks "xLights Only" play their own copy of
        // the show and are driven by sync, not pixel data (they were skipped
        // above). Tell the sync sender about them.
        if (showSyncRemotes.length) {
            emitInfo(`Show remotes (sync, no pixel data): ${showSyncRemotes.map((r) => r.name).join(', ')}`);
            for (const r of showSyncRemotes) {
                if (r.proxy) {
                    emitWarning(
                        `${r.name} is a show remote reached only through ${r.proxy}; sync cannot be proxied, so it will not follow`,
                    );
                }
            }
            // Read the resolved config, not the stored flag: under `auto` the
            // stored `enabled` is false and sync still goes out.
            if (!multisyncConfigFor(latestSettings?.sync?.multisync)?.enabled) {
                emitWarning(
                    `The layout marks ${showSyncRemotes.length} controller(s) as remotes, but sync sending is off — they will not play in step`,
                );
            }
        }
        multiSync.configure(multisyncConfigFor(latestSettings?.sync?.multisync));

        for (const c of controllers) {
            const xc = c.xlRecord;
            const cs = c.setup;
            emitInfo(
                `Controller: ${xc?.name} ${xc?.address} ${xc?.activeState} ${xc?.type} ${xc?.universeNumbers} ${xc?.universeSizes} ${xc?.keepChannelNumbers}`,
            );
            emitInfo(
                `Setup: ${cs.usable ? 'Usable' : 'Unusable'} ${cs.name} - ${cs.address} - ${cs?.proto} - ${cs?.nCh}@${cs?.startCh}`,
            );
            emitInfo('');
        }
        // Start with the channel ceiling implied by the configured DMX controllers.
        let nChannels = Math.max(0, ...(controllers ?? []).map((e) => e.setup.startCh - 1 + e.setup.nCh));

        // Extend to cover every model's actual channel extent.
        //   This handles models not yet wired to a controller
        let modelChannelMax = 0;
        for (const coord of modelCoordinates?.values() ?? []) {
            const last = coord.channelMapping?.lastChannel;
            if (last != null && last >= 0) modelChannelMax = Math.max(modelChannelMax, last + 1);
        }

        // MH fixtures may not appear in modelCoordinates if DmxMovingHead models
        // carry no renderable 3D nodes, so include them explicitly.
        // MOC - TODO REMOVE - what is the point?  Should work in above loop.
        for (const mh of movingHeads) {
            modelChannelMax = Math.max(modelChannelMax, mh.channelOffset + mh.numChannels);
        }

        if (modelChannelMax > nChannels) {
            emitInfo(
                `[processQueue] Frame buffer extended: ${nChannels} → ${modelChannelMax} ch` +
                    ` (models use channels beyond controller range)`,
            );
            nChannels = modelChannelMax;
        }

        // The output worker is the writer; this thread only hands the buffer out.
        // No models or controllers: there is no frame to export.
        frameExportBuffer = undefined;
        if (nChannels > 0) {
            frameExportBuffer = LatestFrameRingBuffer.allocate(nChannels, 4, true) as SharedArrayBuffer;
            new LatestFrameRingBuffer({
                buffer: frameExportBuffer,
                frameSize: nChannels,
                slotCount: 4,
                isWriter: true,
            });
        }

        // The pipeline owns the layout, the frame pool, and the output worker (sockets included).
        const pipeline = await PixelPipeline.create({
            models: parsedControllerDoc?.models ?? [],
            coords: modelCoordinates,
            subModels: modelSubModels,
            controllers,
            nChannels,
            openOpts: { ddpPort: latestSettings?.advanced?.ddpPort, fpsOverrides, forceLocalIPs },
            settings: { outputEnabled: !outputSuppressed, blackFramesEnabled: sendIdleBlackFrames, maxSlotFraction },
            legacyRing: frameExportBuffer,
            overlayPort: latestSettings?.advanced?.overlayPort ?? 4049,
            log: (level, msg) =>
                level === 'error' ? emitError(msg) : level === 'warn' ? emitWarning(msg) : emitInfo(msg),
        });
        curPipeline = pipeline;
        testTweak.attach(pipeline);
        for (const c of controllers) {
            const r = c.report;
            const from = r?.localAddress ? ` from ${r.localAddress}` : '';
            emitInfo(`Status: ${r?.name}: ${r?.status}(${r?.error})${from}${r?.notice ? ` ${r.notice}` : ''}`);
        }

        // Frames are cached in canonical form for this layout; a new layout means a new cache.
        if (fseqCache) await fseqCache.shutdown();
        fseqCache = new FSeqPrefetchCache(
            {
                now: performance.now(),
                fseqSpace: playbackParams.fseqSpace,
                decompZstd: decompressZStdWithWorker,
                decompZlib: decompressZlibWithWorker,
                canonicalizer: pipeline.canonicalizer,
            },
            emitError,
            emitWarning,
            emitInfo,
        );
        send({ type: 'pixelbuffer', buffer: frameExportBuffer });
        send({ type: 'pixelpool', buffer: pipeline.pool.buffer, manifest: pipeline.manifest });

        // Allocate audio ring buffer: 50 slots × 12000 max samples ≈ 2.3 MB
        audioExportBuffer = AudioChunkRingBuffer.allocate(50, 12000);
        audioExportRing = new AudioChunkRingBuffer(audioExportBuffer, true);
        send({ type: 'audiobuffer', buffer: audioExportBuffer });
    } catch (e) {
        const err = e as Error;
        emitError(`[processQueue] CRITICAL ERROR in processQueue: ${err.message}`);
        emitError(`[processQueue] Error name: ${err.name}`);
        emitError(`[processQueue] Error stack: ${err.stack}`);
        console.error(`[processQueue] Full error object:`, e);
        playbackStats.lastError = err.message;
    }

    if (!curPipeline || !fseqCache) {
        emitError('[processQueue] pipeline did not start; playback loop not entered');
        return;
    }
    const pipeline = curPipeline;
    // Narrowed for the loop body; the cache is only replaced by a fresh processQueue.
    const fseqCacheNow = fseqCache;

    emitInfo(`Player running`);

    let iteration = -1;

    // We have a conceptual real time that we follow; this typically follows RTC.
    //  But we use perf.now() to get times because it is higher resolution
    // The schedule time is kept in the player run states
    const initialPN = performance.now();
    const initialRTC = rtcConverter.computeTime(initialPN);

    targetFrameRTC = initialRTC;

    let lastStatsUpdatePN = initialPN;
    let lastPStatusUpdatePN = initialPN;
    let lastNStatusUpdatePN = initialPN;
    let lastRFUpdatePN = initialPN;

    try {
        while (true) {
            // Check if playback has been stopped - exit loop to prevent further frame sending
            if (isStopped) {
                await sleepms(60); // the output worker sends a final black as it closes
                multiSync.onIdle();
                emitInfo('Playback stopped - exiting playback loop');
                break;
            }

            // Show folder changed — break so the handler can start a fresh
            // processQueue with new controllers and frame buffer.
            if (shouldRestart) {
                emitInfo('Show folder changed - restarting processQueue');
                multiSync.onIdle();
                break;
            }

            ++iteration;

            const curPN = performance.now();

            // Resync the frame clock if it falls well behind real time.
            const wallRTC = rtcConverter.computeTime(curPN);
            if (targetFrameRTC < wallRTC - 5000) {
                emitWarning(
                    `Frame clock ${((wallRTC - targetFrameRTC) / 1000).toFixed(1)}s behind real time — resyncing`,
                );
                targetFrameRTC = wallRTC;
            }

            if (curPN - lastStatsUpdatePN >= 1000 && iteration % 4 === 0) {
                function toCacheStat(s: CacheStats): PrefetchCacheStats {
                    return {
                        totalItems: s.totalItems,
                        referencedItems: s.referencedItems,
                        readyItems: s.readyItems,
                        pendingItems: s.pendingItems,
                        errorItems: s.erroredItems,
                        inProgressItems: s.fetchesInProgress,

                        budget: s.totalBudgetLimit,
                        used: s.prefetchBudgetUsed + s.cacheBudgetUsed,

                        refHitsCumulative: s.refHits,
                        refMissesCumulative: s.refMisses,
                        expiredItemsCumulative: s.expiredItems,
                        evictedItemsCumulative: s.evictedItems,

                        completedRequestsCumulative: s.completedRequests,
                        erroredRequestsCumulative: s.erroredRequests,
                    };
                }
                const astat = mp3Cache.getStats();
                playbackStats.audioDecode = {
                    fileReadTimeCumulative: astat.fileReadTimeCumulative,
                    decodeTimeCumulative: astat.decodeTimeCumulative,
                };
                playbackStats.audioPrefetch = { decodeCache: toCacheStat(astat.mp3Prefetch) };
                const fseqStats = fseqCache.getStats();
                playbackStats.sequenceDecompress = {
                    decompressTimeCumulative: getZstdStats().decompTime,
                    fileReadTimeCumulative: fseqStats.fileReadTimeCumulative,
                };
                playbackStats.fseqPrefetch = {
                    totalMem: fseqStats.totalDecompMem,
                    headerCache: toCacheStat(fseqStats.headerPrefetch),
                    chunkCache: toCacheStat(fseqStats.decompPrefetch),
                };
                playbackStats.effectsProcessing = {
                    backgroundBlendTimePeriod: playbackStatsAgg.totalMixTime,
                };
                send({ type: 'stats', stats: playbackStats });
                lastStatsUpdatePN += 1000 * Math.floor((curPN - lastStatsUpdatePN) / 1000);
            }
            if (curPN - lastPStatusUpdatePN >= 1000 && iteration % 4 === 1) {
                playbackStats.iteration = iteration;
                pullOutputStats(pipeline);
                playbackStats.measurementPeriod = curPN - playbackStatsAgg.intervalStart;
                playbackStats.idleTimePeriod = playbackStatsAgg.totalIdleTime;
                // Histogram values are ns; max is 0 while no sample landed.
                playbackStats.loopDelay = {
                    p50: loopDelayHist.percentile(50) / 1e6,
                    p99: loopDelayHist.percentile(99) / 1e6,
                    max: loopDelayHist.max / 1e6,
                };
                loopDelayHist.reset();
                sendPlayerStateUpdate();
                playbackStats.maxSendTimeHistorical = 0;
                pipeline.resetPeriodGauges();
                resetFrameSendStats(playbackStatsAgg, curPN);
                lastPStatusUpdatePN += 1000 * Math.floor((curPN - lastPStatusUpdatePN) / 1000);
            }
            if (curPN - lastNStatusUpdatePN >= 1000 && iteration % 4 === 2) {
                sendControllerStateUpdate();
                void openOrReopenSenders();
                lastNStatusUpdatePN += 1000 * Math.floor((curPN - lastNStatusUpdatePN) / 1000);
            }
            if (iteration % 4 === 3) {
                doVolumeAdjust(Date.now());
                doBrightnessAdjust(Date.now());
                if (curPN - lastRFUpdatePN >= 1000) {
                    sendRemoteUpdate();
                    sendEzvcUpdate();
                    lastRFUpdatePN += 1000 * Math.floor((curPN - lastRFUpdatePN) / 1000);
                }
            }

            // See if a schedule update has been passed in.  If so, do something.
            if (installNewSchedule()) {
                const initializeTime = rtcConverter.computeTime(curPN); // MoC - Review
                // scheduleType is absent on entries that predate background schedules
                const mainSched = (curSchedule ?? []).filter((s) => (s.scheduleType ?? 'main') === 'main');
                const bgSched = (curSchedule ?? []).filter((s) => s.scheduleType === 'background');
                const errs: string[] = [];

                // Rebuild when forced (reload / folder change) or when nothing is
                // playing, since there is nothing to disturb. Otherwise reconcile the
                // update into the running state so unrelated edits don't interrupt it.
                const playing = foregroundPlayerRunState.isPlaying || backgroundPlayerRunState.isPlaying;

                if (pendingFullRebuild || !playing) {
                    // A forced rebuild (reload / folder change) intentionally forgets
                    // manually stopped schedules so they restart; an incidental rebuild doesn't
                    const preserveStops = !pendingFullRebuild;
                    pendingFullRebuild = false;
                    emitInfo(`New schedule installed (rebuild)`);
                    const preserveFGFseqTime = foregroundPlayerRunState?.currentTime || initializeTime;
                    const preserveBGFseqTime = backgroundPlayerRunState?.currentTime || initializeTime;
                    const preserveFGStops = foregroundPlayerRunState.stoppedIds;
                    const preserveBGStops = backgroundPlayerRunState.stoppedIds;
                    const preserveRepeatGuard = foregroundPlayerRunState.repeatGuard;
                    const prevForeground = foregroundPlayerRunState;
                    foregroundPlayerRunState = new PlayerRunState(initializeTime);
                    foregroundPlayerRunState.repeatGuard = preserveRepeatGuard;
                    applyRepeatRules(); // the new state's rules, with the carried history
                    backgroundPlayerRunState = new PlayerRunState(initializeTime);
                    if (preserveStops) {
                        foregroundPlayerRunState.stoppedIds = new Map(preserveFGStops);
                        backgroundPlayerRunState.stoppedIds = new Map(preserveBGStops);
                    }
                    foregroundPlayerRunState.setUpSequences(curSequences ?? [], curPlaylists ?? [], mainSched, errs);
                    backgroundPlayerRunState.setUpSequences(curSequences ?? [], curPlaylists ?? [], bgSched, errs);
                    // Includes a play sent while the player was still starting.
                    foregroundPlayerRunState.adoptPendingRequests(prevForeground);
                    foregroundPlayerRunState.addTimeRangeToSchedule(
                        initializeTime,
                        initializeTime + playbackParams.scheduleLoadTime,
                    );
                    backgroundPlayerRunState.addTimeRangeToSchedule(
                        initializeTime,
                        initializeTime + playbackParams.scheduleLoadTime,
                    );
                    lastPRSSchedUpdate = initializeTime + playbackParams.scheduleLoadTime;

                    // Make these caught up to the correct times from the last trip through...
                    foregroundPlayerRunState.runUntil(preserveFGFseqTime);
                    backgroundPlayerRunState.runUntil(preserveBGFseqTime);
                } else {
                    emitInfo(`New schedule installed (reconcile)`);
                    // Rebuild heap/upcoming over the window already loaded ahead of now.
                    const refillEnd = Math.max(lastPRSSchedUpdate, initializeTime);
                    foregroundPlayerRunState.applyDataUpdate(
                        curSequences ?? [],
                        curPlaylists ?? [],
                        mainSched,
                        errs,
                        initializeTime,
                        refillEnd,
                    );
                    backgroundPlayerRunState.applyDataUpdate(
                        curSequences ?? [],
                        curPlaylists ?? [],
                        bgSched,
                        errs,
                        initializeTime,
                        refillEnd,
                    );
                }

                if (errs.length) {
                    emitError(`New schedule install errors: ${errs.join('\n')}`);
                }

                sendPlayerStateUpdate();
            }

            // Make sure we see a day in advance
            if (lastPRSSchedUpdate < targetFrameRTC + (playbackParams.scheduleLoadTime * 24) / 25) {
                foregroundPlayerRunState.addTimeRangeToSchedule(
                    lastPRSSchedUpdate,
                    targetFrameRTC + playbackParams.scheduleLoadTime,
                );
                backgroundPlayerRunState.addTimeRangeToSchedule(
                    lastPRSSchedUpdate,
                    targetFrameRTC + playbackParams.scheduleLoadTime,
                );
                lastPRSSchedUpdate = targetFrameRTC + playbackParams.scheduleLoadTime;
            }

            // TODO: Divvy up the tasks so they are not all on each iteration: music, fseq, bg, status update to FE
            const doAudioPrefetch = true;
            const doFseqPrefetch = true;

            if (doAudioPrefetch) {
                mp3Cache.setNow(targetFrameRTC);
                mp3Cache.beginGeneration(); // new prefetch pass: items requested below are "live"
                const audioH = playbackParams.audioPrefetchTime;
                const sched = playbackParams.scheduleLoadTime;
                const prefetchAudio = (plays: ResolvedPlay[], tier: number) => {
                    for (const play of plays) {
                        let saf = play.seq?.files?.audio;
                        if (saf && !path.isAbsolute(saf)) saf = path.join(showFolder!, saf);
                        if (!saf) continue;
                        mp3Cache!.prefetchMP3({
                            mp3file: saf,
                            needByTime: play.atTime,
                            neededThroughTime: play.atTime + (play.durationMS ?? 600000),
                            estDurationSec: play.durationMS ? play.durationMS / 1000 : undefined,
                            tier,
                            expiry: targetFrameRTC + 7 * 24 * 3600_000,
                            normalize: !!play.seq?.settings?.normalize,
                        });
                    }
                };
                // Audio is foreground-only: happy path + speculative skip / down-stack branches.
                const specH = Math.min(audioH, SPECULATIVE_HORIZON_MS);
                prefetchAudio(
                    enumerateResolvedPlays(foregroundPlayerRunState, targetFrameRTC, audioH, sched),
                    PREFETCH_TIER.HAPPY,
                );
                prefetchAudio(
                    enumerateResolvedPlays(foregroundPlayerRunState, targetFrameRTC, specH, sched, (s, at) =>
                        s.skipCurrentSequence(undefined, at),
                    ),
                    PREFETCH_TIER.SPECULATIVE,
                );
                prefetchAudio(
                    enumerateResolvedPlays(foregroundPlayerRunState, targetFrameRTC, specH, sched, (s, at) =>
                        s.stopImmediately(at),
                    ),
                    PREFETCH_TIER.SPECULATIVE,
                );
                mp3Cache.dispatch();
                holdInteractiveStartsForAudio(targetFrameRTC);
            }

            if (doFseqPrefetch) {
                fseqCache.setNow(targetFrameRTC);
                fseqCache.beginGeneration(); // new prefetch pass (covers fg + bg): requested items are "live"
                const sched = playbackParams.scheduleLoadTime;
                const fgH = playbackParams.foregroundFseqPrefetchTime;
                const bgH = playbackParams.backgroundFseqPrefetchTime;
                const frameGate = targetFrameRTC + playbackParams.foregroundFseqPrefetchTime;
                const prefetchFseq = (plays: ResolvedPlay[], tier: number) => {
                    for (const play of plays) {
                        let fsf = play.seq?.files?.fseq;
                        if (fsf && !path.isAbsolute(fsf)) fsf = path.join(showFolder!, fsf);
                        if (!fsf) continue;
                        // Always fetch the header.
                        fseqCache!.prefetchSeqMetadata({ fseqfile: fsf, needByTime: play.atTime, tier });
                        // A re-render under the same name must not keep serving stale frames.
                        fseqCache!.checkFileIdentity(fsf);
                        // Frames only for the imminent window.
                        if (play.atTime >= frameGate) continue;
                        let ourDur = frameGate - play.atTime;
                        if (play.durationMS !== undefined) ourDur = Math.min(ourDur, play.durationMS);
                        fseqCache!.prefetchSeqTimes({
                            fseqfile: fsf,
                            needByTime: play.atTime,
                            startTime: Math.max(0, contentTimeMS(play.seq, play.offsetMS)),
                            durationms: ourDur,
                            tier,
                        });
                    }
                };
                // Foreground happy path, then background, then speculative skip / down-stack of fg.
                prefetchFseq(
                    enumerateResolvedPlays(foregroundPlayerRunState, targetFrameRTC, fgH, sched),
                    PREFETCH_TIER.HAPPY,
                );
                prefetchFseq(
                    enumerateResolvedPlays(backgroundPlayerRunState, targetFrameRTC, bgH, sched),
                    PREFETCH_TIER.BACKGROUND,
                );
                const specH = Math.min(fgH, SPECULATIVE_HORIZON_MS);
                prefetchFseq(
                    enumerateResolvedPlays(foregroundPlayerRunState, targetFrameRTC, specH, sched, (s, at) =>
                        s.skipCurrentSequence(undefined, at),
                    ),
                    PREFETCH_TIER.SPECULATIVE,
                );
                prefetchFseq(
                    enumerateResolvedPlays(foregroundPlayerRunState, targetFrameRTC, specH, sched, (s, at) =>
                        s.stopImmediately(at),
                    ),
                    PREFETCH_TIER.SPECULATIVE,
                );
                fseqCache.dispatch();
            }

            //emitFrameDebug(`${iteration} - Fseq prefetched`);

            /** Send up to one chunk of silence starting at `startTime`; returns the ms it
             *  covers so the caller advances the audio clock by exactly that and loops for
             *  the rest. Silence must be as contiguous as music: the listener stream is one
             *  continuous opus encoding and restarts on any hole. */
            function sendSilence(startTime: number, ms: number): number {
                if (ms <= 0) return 0;
                if (ms > playbackParams.sendAudioChunkMs) {
                    ms = playbackParams.sendAudioChunkMs;
                }
                ms = Math.ceil(ms);
                const quiet = new Float32Array(ms * 48);
                // Silence carries no overlap: advance by its full length. Transitions to/from
                // music fade naturally against the music chunk's ramped edge.
                sendAudioChunk(quiet, startTime, curAudioSyncNum, 48000, 1, quiet.length);
                return ms;
            }

            // Send out audio in advance (at least sendAudioInAdvanceMs at all times)
            // Skip audio entirely while paused
            if (!isPaused)
                emitAudioDebug(
                    `Send audio time: ${audioPlayerRunTime} vs ${targetFrameRTC + playbackParams.sendAudioInAdvanceMs}`,
                );
            // Take one snapshot and advance it as audioPlayerRunTime progresses
            const audioSnapshot = !isPaused ? foregroundPlayerRunState?.snapshot() : undefined;
            let aiter = 0;
            while (
                !isPaused &&
                audioSnapshot &&
                audioPlayerRunTime <= targetFrameRTC + playbackParams.sendAudioInAdvanceMs
            ) {
                ++aiter;
                if (aiter > 100) {
                    emitError(`Way too many audio iterations!`);
                    break;
                }

                const startTime = Math.floor(audioPlayerRunTime + playbackParams.audioTimeAdjMs);

                audioSnapshot.runUntil(audioPlayerRunTime);
                const upcomingAudio = audioSnapshot.getUpcomingItems(
                    playbackParams.sendAudioInAdvanceMs,
                    playbackParams.scheduleLoadTime,
                );
                const audioAction: PlayAction | undefined = upcomingAudio?.curPLActions?.actions[0];
                if (audioAction?.end) {
                    const want = audioAction.atTime - audioPlayerRunTime;
                    const sent = sendSilence(startTime, want);
                    audioPlayerRunTime = sent >= want ? audioAction.atTime : audioPlayerRunTime + sent;
                    continue;
                }
                if (!audioAction?.seqId) {
                    // Idle: fill silence contiguously out to the same lead as music; a hole
                    // here restarts the listener stream.
                    if (audioPlayerRunTime < targetFrameRTC - 1000) {
                        audioPlayerRunTime = targetFrameRTC; // far behind (e.g. unpause): don't flood
                    }
                    const lead = targetFrameRTC + playbackParams.sendAudioInAdvanceMs;
                    const want = lead - audioPlayerRunTime;
                    if (want <= 0) break;
                    const sent = sendSilence(startTime, want);
                    audioPlayerRunTime = sent >= want ? lead : audioPlayerRunTime + sent;
                    continue;
                }
                if (Math.floor(audioAction.offsetMS ?? 0) === 0) {
                    curAudioSyncNum++;
                }

                const audioContentMS = contentTimeMS(audioAction.seq, Math.floor(audioAction.offsetMS ?? 0));
                if (audioContentMS < 0) {
                    // Positive lead pad: silence until the material starts
                    const padMs = Math.min(-audioContentMS, playbackParams.sendAudioChunkMs);
                    sendSilence(startTime, padMs);
                    audioPlayerRunTime += padMs;
                    continue;
                }

                let audioref: ReturnType<MP3PrefetchCache['getMp3']> | undefined = undefined;
                try {
                    const curAudioSeq = audioAction.seq;
                    let saf = curAudioSeq?.files?.audio;
                    if (saf && !path.isAbsolute(saf)) saf = path.join(showFolder!, saf);
                    if (saf) {
                        audioref = mp3Cache.getMp3(saf, !!curAudioSeq?.settings?.normalize);
                        if (audioref?.ref || audioref?.err) audioPendingLoggedAt.delete(saf);
                        if (!audioref) {
                            emitError(`Audio ${saf} not ready.`);
                            break;
                        } else {
                            if (audioref.err) {
                                emitError(`Audio error for ${saf}: ${audioref.err.message}.`);
                                break;
                            } else if (!audioref.ref) {
                                // Still decoding (or the decode is stuck — the decoder client
                                // times out and reports that as an audio error). Log at most
                                // once per file every few seconds; this branch runs every tick.
                                const lastAt = audioPendingLoggedAt.get(saf) ?? 0;
                                if (performance.now() - lastAt > AUDIO_PENDING_LOG_INTERVAL_MS) {
                                    audioPendingLoggedAt.set(saf, performance.now());
                                    emitWarning(
                                        `Audio still decoding ${saf}; playing lights without sound until it is ready.`,
                                    );
                                }
                                break;
                            }
                        }

                        const audio = audioref?.ref?.v?.decompAudio;
                        const channels = audio?.channelData?.length ?? 2;
                        const sampleRate = audio?.sampleRate ?? 48000;
                        if (audio) {
                            // Send audio (past-end offsets read as zeros — the trail pad)
                            const sampleOffset = Math.floor((audioContentMS * sampleRate) / 1000);
                            const msToSend = playbackParams.sendAudioChunkMs; // hop
                            const hopFrames = Math.round((msToSend * audio.sampleRate) / 1000);
                            const overlapFrames = Math.round(
                                (playbackParams.audioCrossfadeMs * audio.sampleRate) / 1000,
                            );
                            // Window = hop + overlap. The trailing overlap reads ahead into the
                            // next hop's audio (out-of-range past end reads as 0), and is ramped
                            // down so it crossfades with the next chunk's ramped-up head.
                            const windowFrames = hopFrames + overlapFrames;

                            // Per-song volume_adj is baked in; global volume is applied downstream.
                            const chunk = buildInterleavedAudioChunkFromSegments({
                                channelData: audio.channelData,
                                nSamplesInAudio: audio.nSamples,
                                sampleOffset,
                                nSamples: windowFrames,
                                volumeSF: songVolumeScale(curAudioSeq?.settings?.volume_adj),
                            });
                            applyCrossfadeRamp(chunk, channels, overlapFrames);

                            const playAtRealTime = Math.floor(
                                audioPlayerRunTime + (playbackParams?.audioTimeAdjMs ?? 0),
                            );

                            if (audioPlayerRunTime >= targetFrameRTC) {
                                sendAudioChunk(
                                    chunk,
                                    playAtRealTime,
                                    curAudioSyncNum,
                                    audio.sampleRate,
                                    channels,
                                    hopFrames * channels,
                                );
                            } else {
                                ++playbackStats.skippedAudioChunksCumulative;
                            }

                            audioPlayerRunTime += msToSend;
                        }
                    } else {
                        const msToSend = Math.min(
                            audioAction.durationMS ?? playbackParams.sendAudioInAdvanceMs,
                            playbackParams.sendAudioInAdvanceMs,
                        );
                        audioPlayerRunTime += msToSend;
                    }
                } finally {
                    audioref?.ref?.release();
                }
            }

            // Run to target PN, see if anything happened, then get a readout
            //emitFrameDebug(`${iteration} - get foreground player ready`);

            // Don't advance foreground schedule while paused — it will slip behind real time
            if (!isPaused) {
                // A song starting or ending on its own is a status event like a command
                // is: push it now rather than on the next one-second tick.
                let statusEvent = false;
                while (true) {
                    const plog: PlaybackLogDetail[] = [];
                    // Really want to run until time or something interesting
                    foregroundPlayerRunState.runUntil(targetFrameRTC, 1, plog);
                    let foundTime = plog.length === 0;
                    for (const l of plog) {
                        if (l.eventType === 'Sequence Ended') {
                            statusEvent = true;
                        } else if (l.eventType === 'Sequence Skipped') {
                            const t = l.sequenceId ? curSequences?.find((s) => s.id === l.sequenceId)?.work?.title : '';
                            emitInfo(`Playlist skipped "${t || l.sequenceId}": played recently`);
                        } else if (l.eventType === 'Sequence Started' || l.eventType === 'Sequence Resumed') {
                            targetFrameRTC = foregroundPlayerRunState.currentTime;
                            const verb = l.eventType === 'Sequence Started' ? 'start' : 'resume';
                            emitInfo(
                                `Sequence ${verb} ${l.sequenceId ?? '?'} in ${Math.round(targetFrameRTC - Date.now())} ms`,
                            );
                            statusEvent = true;
                            foundTime = true;
                            break;
                        }
                    }
                    if (foundTime) break;
                }
                if (statusEvent) sendPlayerStateUpdate();
            }

            //emitFrameDebug(`${iteration} - runUntil done`);

            // Get the background frame
            while (true) {
                backgroundPlayerRunState.runUntil(targetFrameRTC);
                break;
            }

            const upcomingForeground = foregroundPlayerRunState?.getUpcomingItems(
                playbackParams.foregroundFseqPrefetchTime,
                playbackParams.scheduleLoadTime,
            );
            // TODO change this check to look at all the things
            if (!upcomingForeground.curPLActions?.actions?.length) {
                emitFrameDebug(
                    `No foreground actions ${targetFrameRTC - Date.now()} ${foregroundPlayerRunState.currentTime - Date.now()}`,
                );
                multiSync.onIdle();
                const idleMs = idleFrameMs(pipeline);
                presentIdleBlack(pipeline, targetFrameRTC, idleMs);
                targetFrameRTC += idleMs;

                // One interval ahead, as a sequence is composed: further and a fast rate's frames pile up unsent.
                await sleepUntil(targetFrameRTC - Math.min(50, idleMs));
                continue;
            }
            const foregroundAction = upcomingForeground.curPLActions?.actions[0];
            // TODO: Something else here that accommodates background and other things
            if (isPaused || !foregroundAction?.seqId) {
                emitFrameDebug(isPaused ? `Paused - sending black` : `No foreground action seq`);
                multiSync.onIdle();
                const idleMs = idleFrameMs(pipeline);
                presentIdleBlack(pipeline, targetFrameRTC, idleMs);
                targetFrameRTC += idleMs;
                // One interval ahead, as a sequence is composed: further and a fast rate's frames pile up unsent.
                await sleepUntil(targetFrameRTC - Math.min(50, idleMs));
                continue;
            }

            const curForegroundSeq = foregroundAction.seq;
            let fsf = curForegroundSeq?.files?.fseq;
            if (fsf && !path.isAbsolute(fsf)) fsf = path.join(showFolder!, fsf);
            if (!fsf) {
                emitError(`Error: No FSEQ in scheduled item`);
                targetFrameRTC += playbackParams.idleSleepInterval;
                await sleepUntil(targetFrameRTC - 50);
                continue;
            }

            const frameTimeOffset = contentTimeMS(curForegroundSeq, foregroundAction.offsetMS ?? 0);
            const header = fseqCacheNow.getHeaderInfo({ fseqfile: fsf });
            if (!header?.ref) {
                emitError(`Sequence header for ${fsf} was not ready.`);
                ++playbackStats.missedHeadersCumulative;
                targetFrameRTC += playbackParams.idleSleepInterval;
                await sleepUntil(targetFrameRTC - 50);
                continue;
            }

            const frameInterval = header.ref.header.msperframe;
            const targetFrameNum = Math.floor(frameTimeOffset / frameInterval);

            const upcomingBackground = backgroundPlayerRunState?.getUpcomingItems(
                playbackParams.backgroundFseqPrefetchTime,
                playbackParams.scheduleLoadTime,
            );
            const backgroundAction = upcomingBackground.curPLActions?.actions[0];
            let bframeRef: FrameReference | undefined = undefined;
            let bframeNum = 0;
            if (backgroundAction?.seqId) {
                const curBackgroundSeq = backgroundAction.seq;
                let bsf = curBackgroundSeq?.files?.fseq;
                if (bsf && !path.isAbsolute(bsf)) bsf = path.join(showFolder!, bsf);
                if (!bsf) {
                    emitError(`Error: No FSEQ in scheduled background item`);
                } else {
                    const bframeTimeOffset = contentTimeMS(curBackgroundSeq, backgroundAction.offsetMS ?? 0);
                    const header = fseqCacheNow.getHeaderInfo({ fseqfile: bsf });
                    if (!header?.ref) {
                        emitError(`Sequence header for ${bsf} was not ready.`);
                        ++playbackStats.missedHeadersCumulative;
                    } else if (
                        bframeTimeOffset >= 0 &&
                        bframeTimeOffset < header.ref.header.frames * header.ref.header.msperframe
                    ) {
                        const bres = fseqCacheNow.getFrame(bsf, { time: bframeTimeOffset });
                        bframeRef = bres?.ref;
                        bframeNum = Math.floor(bframeTimeOffset / header.ref.header.msperframe);
                        if (!bres?.ref?.frame) {
                            ++playbackStats.missedBackgroundFramesCumulative;
                        }
                    }
                    // else: background is in its own lead/trail pad — contributes nothing
                }
            }

            if (targetFrameNum < 0 || targetFrameNum >= header.ref.header.frames) {
                // Lead/trail pad: the background still shows. No sequence frame to
                // sync, but the audio may still be inside the file (sync adjust).
                const padSync = syncFrameInfo(fsf, curForegroundSeq, frameTimeOffset, header.ref.header);
                if (bframeRef?.frame) {
                    targetFrameRTC += await presentFrame(pipeline, {
                        bg: bframeRef,
                        targetRTC: targetFrameRTC,
                        frameNumber: bframeNum,
                        frameInterval,
                        onFrameDue: () => multiSync.onFrame(padSync),
                    });
                } else {
                    bframeRef?.release();
                    targetFrameRTC += await presentFrame(pipeline, {
                        targetRTC: targetFrameRTC,
                        frameNumber: -1,
                        frameInterval,
                        onFrameDue: () => multiSync.onFrame(padSync),
                    });
                }
                continue;
            }

            // At this point, all housekeeping is done.
            // Let's see if we're in time to spit out a frame, or if we have to skip
            //emitFrameDebug(`${iteration} - play the frame?`);
            const frameRef = fseqCacheNow.getFrame(fsf, { num: targetFrameNum });
            if (!frameRef?.ref?.frame) ++playbackStats.missedFramesCumulative;
            // Sync packets describe the frame as it goes out, not as it is prepared:
            // presentFrame calls back at the frame's deadline.
            const syncInfo = syncFrameInfo(fsf, curForegroundSeq, frameTimeOffset, header.ref.header);
            targetFrameRTC += await presentFrame(pipeline, {
                fg: frameRef?.ref,
                bg: bframeRef,
                targetRTC: targetFrameRTC,
                frameNumber: targetFrameNum,
                frameInterval,
                onFrameDue: () => multiSync.onFrame(syncInfo),
            });
        }
    } finally {
        curPipeline = undefined;
        testTweak.attach(undefined);
        await pipeline.close();
    }
}

/**
 * Copy the output worker's counters into the reported statistics. The worker's
 * counters only grow; a stats reset moves the baseline they are reported against.
 */
let lastOutputSent = 0;
let lastOutputActiveMs = 0;
const outputBase = {
    framesSent: 0,
    cframesSkippedDirective: 0,
    cframesSkippedIncompletePrior: 0,
    packetsDroppedBySender: 0,
};
function resetOutputStatsBase() {
    const snap = curPipeline?.outputStats();
    outputBase.framesSent = snap?.counters.framesSent ?? 0;
    outputBase.cframesSkippedDirective = snap?.counters.cframesSkippedDirective ?? 0;
    outputBase.cframesSkippedIncompletePrior = snap?.counters.cframesSkippedIncompletePrior ?? 0;
    outputBase.packetsDroppedBySender = snap?.gauges.packetsDroppedBySender ?? 0;
}
function pullOutputStats(pipeline: PixelPipeline) {
    const { counters, gauges } = pipeline.outputStats();
    playbackStats.sentFramesCumulative = counters.framesSent - outputBase.framesSent;
    playbackStats.cframesSkippedDueToDirectiveCumulative =
        counters.cframesSkippedDirective - outputBase.cframesSkippedDirective;
    playbackStats.cframesSkippedDueToIncompletePriorCumulative =
        counters.cframesSkippedIncompletePrior - outputBase.cframesSkippedIncompletePrior;
    playbackStats.cpacketsDroppedBySenderCumulative = gauges.packetsDroppedBySender - outputBase.packetsDroppedBySender;
    playbackStats.maxSendTimeHistorical = Math.max(playbackStats.maxSendTimeHistorical, gauges.maxSendMs);
    const sent = counters.framesSent - lastOutputSent;
    const active = gauges.sendActiveMsTotal - lastOutputActiveMs;
    playbackStats.avgSendTime = sent > 0 ? active / sent : 0;
    playbackStats.sendTimePeriod = active;
    lastOutputSent = counters.framesSent;
    lastOutputActiveMs = gauges.sendActiveMsTotal;
}

/**
 * An app painting hundreds of submodels opens and closes its leases in a burst.
 * One line per burst and holder says what happened; a lone lease keeps its detail.
 */
interface OverlayBurst {
    verb: 'opened' | 'closed';
    who: string;
    mode: string;
    n: number;
    models: Set<string>;
    first: OverlayLeaseInfo;
    since: number;
    timer?: NodeJS.Timeout;
}
const OVERLAY_BURST_QUIET_MS = 1000;
const overlayBursts = new Map<string, OverlayBurst>();

function logOverlayLease(verb: 'opened' | 'closed', lease: OverlayLeaseInfo): void {
    const who = overlayHolderLabel(lease);
    const key = `${verb}|${who}|${lease.mode}`;
    let burst = overlayBursts.get(key);
    if (!burst) {
        burst = { verb, who, mode: lease.mode, n: 0, models: new Set(), first: lease, since: Date.now() };
        overlayBursts.set(key, burst);
    }
    const b = burst;
    b.n++;
    b.models.add(lease.model ?? '<display>');
    if (b.timer) clearTimeout(b.timer);
    b.timer = setTimeout(() => {
        overlayBursts.delete(key);
        if (b.n === 1) {
            const l = b.first;
            const where = `${l.model ?? '<display>'}${l.subModel ? '/' + l.subModel : ''}`;
            emitInfo(
                verb === 'opened'
                    ? `[overlay] lease ${l.id} (${l.mode}, ${who}) opened on ${where} ${l.width}x${l.height} ${l.format} ${l.blend}`
                    : `[overlay] lease ${l.id} (${who}) closed on ${where}`,
            );
            return;
        }
        const ms = Date.now() - b.since - OVERLAY_BURST_QUIET_MS;
        const models = `${b.models.size} model${b.models.size === 1 ? '' : 's'}`;
        emitInfo(`[overlay] ${who} ${verb} ${b.n} ${b.mode} leases on ${models} in ${ms} ms`);
    }, OVERLAY_BURST_QUIET_MS).unref();
}

/**
 * What an xLights group reaches on the display: its pixel models, then its submodel members
 * ("Model/Submodel") whose whole model is not itself a member, so no node is listed twice.
 */
function groupLeaseTargets(
    ov: {
        targets(): { model: string }[];
        catalog: { find(name: string): { model: string; subModel?: string } | undefined };
    },
    g: { models: string[]; subModels: string[] },
): { models: string[]; subModels: string[] } {
    const known = new Set(ov.targets().map((t) => t.model));
    const models = g.models.filter((m) => known.has(m));
    const have = new Set(models);
    const subModels = g.subModels.filter((s) => {
        const t = ov.catalog.find(s);
        return t?.subModel !== undefined && !have.has(t.model);
    });
    return { models, subModels };
}

/** Overlay lease operations from the HTTP API. */
function overlayCommand(cmd: OverlayCommand): OverlayResult {
    const p = curPipeline;
    if (!p) return { ok: false, error: 'player not running' };
    const ov = p.overlays;
    try {
        switch (cmd.op) {
            case 'targets': {
                // Per-node detail for a whole layout runs to tens of megabytes.
                if (cmd.detail === 'nodes' && !cmd.model) return { ok: false, error: 'detail=nodes needs model=NAME' };
                const { types, groups } = testTweak.showModels();
                const targets = ov
                    .targets({ model: cmd.model, detail: cmd.detail })
                    .map((t) => (!t.subModel && types.has(t.model) ? { ...t, type: types.get(t.model) } : t));
                const res: OverlayResult = { ok: true, targets, layoutVersion: p.layout.layoutVersion };
                if (cmd.groups) {
                    // A group that reaches no overlay target is left out.
                    res.groups = groups
                        .map((g) => ({ name: g.name, ...groupLeaseTargets(ov, g) }))
                        .filter((g) => g.models.length + g.subModels.length > 0);
                }
                return res;
            }
            case 'list':
                return { ok: true, leases: ov.list() };
            case 'open': {
                const request = { ...cmd.request };
                if (request.group !== undefined) {
                    // An xLights group names models and submodels; the lease takes them in group order.
                    const g = testTweak.showModels().groups.find((x) => x.name === request.group);
                    if (!g) return { ok: false, error: `no xLights model group named ${String(request.group)}` };
                    const { models, subModels } = groupLeaseTargets(ov, g);
                    request.models = [...models, ...subModels];
                    if (request.models.length === 0)
                        return { ok: false, error: `group ${g.name} reaches no pixel model` };
                }
                const lease = ov.open(request, Date.now());
                logOverlayLease('opened', lease);
                return { ok: true, lease, udpPort: p.overlayPort };
            }
            case 'close': {
                const info = ov.get(cmd.id);
                if (!info) return { ok: false, error: 'no such lease' };
                if (cmd.token !== undefined && cmd.token !== 0 && cmd.token !== info.token)
                    return { ok: false, error: 'bad token' };
                ov.close(cmd.id);
                logOverlayLease('closed', info);
                return { ok: true };
            }
            case 'keepalive': {
                const info = ov.get(cmd.id);
                if (!info || info.token !== cmd.token) return { ok: false, error: 'no such lease' };
                ov.touch(cmd.id, Date.now());
                return { ok: true };
            }
            case 'frame': {
                const info = ov.get(cmd.id);
                if (!info || info.token !== cmd.token) return { ok: false, error: 'no such lease' };
                // A pattern payload is JSON of any length up to the cap; pixel payloads are exact.
                if (
                    info.format === 'pattern'
                        ? cmd.data.length > PATTERN_PAYLOAD_MAX
                        : cmd.data.length !== info.frameBytes
                )
                    return {
                        ok: false,
                        error:
                            info.format === 'pattern'
                                ? `uniforms must be at most ${PATTERN_PAYLOAD_MAX} bytes`
                                : `payload must be ${info.frameBytes} bytes`,
                    };
                ov.write(cmd.id, cmd.token, cmd.seq, 0, cmd.data, true, Date.now());
                return { ok: true };
            }
        }
    } catch (e) {
        if (e instanceof OverlayConflictError)
            return { ok: false, error: e.message, code: 'conflict', heldBy: e.heldBy };
        return { ok: false, error: (e as Error).message };
    }
    return { ok: false, error: 'unknown op' };
}

/**
 * How long until the next frame with no sequence playing: slow for plain
 * black, the default frame rate setting while a test pattern or an overlay runs.
 */
function idleFrameMs(pipeline: PixelPipeline): number {
    const fps = Number(latestSettings?.defaultFps);
    const activeMs = 1000 / (Number.isFinite(fps) ? Math.min(60, Math.max(5, fps)) : 40);
    return pipeline.idleIntervalMs(playbackParams.idleSleepInterval, activeMs);
}

/** An idle black frame: previews see it, and the output worker sends it only when idle black is enabled. */
function presentIdleBlack(
    pipeline: PixelPipeline,
    targetRTC: number,
    frameIntervalMs = playbackParams.idleSleepInterval,
) {
    // Overlays and test patterns still light the display while idle, so the show brightness and tint apply.
    pipeline.compose({
        timeMs: targetRTC,
        frameIntervalMs,
        frameNumber: -1,
        idle: true,
        brightness: brightnessNow / 100,
        colorTemperature: colorTemperatureNow,
    });
}

/**
 * Compose the frame due on the wire at targetRTC, one lead ahead, and publish
 * it for the output worker. No sources means a black frame. Returns the ms of
 * frame advance (0 when the target is still far off and the loop should come back).
 */
async function presentFrame(
    pipeline: PixelPipeline,
    args: {
        fg?: FrameReference;
        bg?: FrameReference;
        targetRTC: number;
        frameNumber: number;
        frameInterval: number;
        /** Called at the frame's deadline, when it goes out (not when it is composed, one lead earlier);
         *  skipped and deferred frames never call it. */
        onFrameDue?: () => void;
    },
): Promise<number> {
    try {
        const lead = Math.min(args.frameInterval, playbackParams.composeLeadMs);
        const targetPN = rtcConverter.computePerfNow(args.targetRTC);
        const composeAtPN = targetPN - lead;
        const nowPN = performance.now();
        if (composeAtPN - nowPN > args.frameInterval * 2) {
            // Far ahead: keep the display black and come back around.
            playbackStatsAgg.totalIdleTime += args.frameInterval;
            await xbusySleep(nowPN + args.frameInterval, emitWarning);
            presentIdleBlack(pipeline, rtcConverter.computeTime(performance.now()));
            return 0;
        }
        if (nowPN - targetPN > playbackParams.skipFrameIfLateByMoreThan) {
            ++playbackStats.skippedFramesCumulative;
            return args.frameInterval;
        }
        const sleep = composeAtPN - nowPN;
        if (sleep > playbackParams.dontSleepIfDurationLessThan) {
            playbackStatsAgg.totalIdleTime += sleep;
            await xbusySleep(composeAtPN, emitWarning);
        }
        const t = performance.now();
        if (t < composeAtPN) {
            playbackStats.worstAdvanceHistorical = Math.max(playbackStats.worstAdvanceHistorical, composeAtPN - t);
        } else {
            playbackStats.worstLagHistorical = Math.max(playbackStats.worstLagHistorical, t - composeAtPN);
        }
        const ok = pipeline.compose({
            fg: args.fg?.frame,
            bg: args.bg?.frame,
            bgMode: blendModeFromSettings(latestSettings?.backgroundSequence === 'underlay' ? 'underlay' : 'max'),
            brightness: brightnessNow / 100,
            colorTemperature: colorTemperatureNow,
            timeMs: args.targetRTC,
            frameIntervalMs: args.frameInterval,
            frameNumber: args.frameNumber,
        });
        playbackStatsAgg.totalMixTime += performance.now() - t;
        if (!ok) ++playbackStats.framesSkippedDueToManyOutstandingFramesCumulative;
        if (args.onFrameDue) {
            const wait = targetPN - performance.now();
            if (wait <= 0.5) args.onFrameDue();
            else setTimeout(args.onFrameDue, wait);
        }
        return args.frameInterval;
    } finally {
        args.fg?.release();
        args.bg?.release();
    }
}

function installNewSchedule(): boolean {
    if (!pendingSchedule || pendingSchedule.type !== 'schedupdate') return false;
    showFolder = pendingSchedule.showFolder || showFolder;
    curSequences = pendingSchedule.seqs;
    curPlaylists = pendingSchedule.pls;
    curSchedule = pendingSchedule.sched;
    pendingSchedule = undefined;
    return true;
}
