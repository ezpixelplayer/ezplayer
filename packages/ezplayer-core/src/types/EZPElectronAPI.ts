import type {
    CloudConfig,
    CloudStatus,
    CombinedPlayerStatus,
    UIConnectSnapshot,
    PlaylistRecord,
    ScheduledPlaylist,
    SequenceRecord,
    PlaybackStatistics,
    PlayerPStatusContent,
    PlayerCStatusContent,
    PlayerNStatusContent,
    EZPlayerVersions,
    EZPlayerCommand,
    ViewerControlResyncResult,
    PlaybackSettings,
    CloudCommand,
    RemoteAccessAvailability,
    UpdateCommand,
    AutoUpdateOpsState,
    AppSettingsCommand,
    AppSettingsState,
} from './DataTypes';
import type { ViewerStatsSummary } from '../util/viewerStats';
import type { ControllerCommand, ControllerOpsState } from './ControllerOps';

export interface AudioDevice {
    deviceId: string;
    groupId: string;
    kind: string;
    label: string;
}

export interface AudioChunk {
    /** Audio bus the chunk belongs to; absent is the show audio. */
    bus?: string;
    /** Bus chunks: `playAtRealTime` on the player clock, without the local speaker trim. */
    clockTime?: number;
    playAtRealTime: number; // Sent in advance, adjustment already applied to compensate for display
    incarnation: number; // Increments if a break in the audio is convenient
    /** The player's RTC (the clock `playAtRealTime` is in — smoothed, follows the lights)
     *  minus its Date.now() at send time. Consumers add it to their own Date.now() so a
     *  wall-clock step on the player does not read as the audio moving. */
    rtcOffsetMs?: number;

    sampleRate: number;
    channels: number;
    buffer: ArrayBuffer;
    // Interleaved sample count by which the consumer should advance its playback
    // position (the "hop"). The buffer itself may contain MORE samples than this
    // (a trailing crossfade overlap) — those are still played, but the next chunk
    // begins `advanceSamples` later so adjacent chunks overlap and crossfade.
    // When 0/absent, consumers fall back to advancing by the full buffer length.
    advanceSamples?: number;
}

export interface FileSelectOptions {
    title?: string;
    defaultPath?: string;
    buttonLabel?: string;

    types?: {
        name: string;
        extensions: string[];
    }[];

    multi?: boolean;
}

export interface AutoDetectedSongFiles {
    audioFile?: string;
    imageFile?: string;
    imageGeneratedFromAudio?: boolean;
    detectedTitle?: string;
    detectedArtist?: string;
    durationSecs?: number;
    /** Highest channel the FSEQ covers per its header; undefined when unknown. */
    channelCount?: number;
    /** Length in seconds of the detected audio file; undefined when unknown. */
    audioDurationSecs?: number;
    /** True when the FSEQ header names an audio file that must be resolved. */
    audioRequired?: boolean;
    /** Basename of the audio file named in the FSEQ header, when present. */
    headerAudioName?: string;
}

export interface AudioTagMetadata {
    title?: string;
    artist?: string;
    imageFile?: string;
    imageGeneratedFromAudio?: boolean;
    /** Length in seconds of the audio file; undefined when unknown. */
    durationSecs?: number;
}

export interface BatchImportFailure {
    fseqPath: string;
    fseqName: string;
    reason: string;
}

export interface BatchImportSuccess {
    fseqPath: string;
    fseqName: string;
    title: string;
    artist: string;
    mediaFound: boolean;
}

/** An FSEQ left alone because a song entry for it already exists. */
export interface BatchImportSkipped {
    fseqPath: string;
    fseqName: string;
    /** Title of the existing song entry, when known. */
    existingTitle?: string;
}

export interface BatchImportSummary {
    /** Files written by a bulk upload, whether or not a song was added for them. */
    uploadedFiles?: string[];
    total: number;
    imported: number;
    failed: number;
    successes: BatchImportSuccess[];
    failures: BatchImportFailure[];
    /** FSEQs skipped because they already have song entries. */
    skipped?: BatchImportSkipped[];
}

export interface BatchImportProgress {
    /** Songs finished (imported, failed, or skipped) so far. */
    done: number;
    total: number;
    /** The fseq about to be imported. */
    fseqName?: string;
}

// Node/coord types, color profile, channel mapping, and `GetNodeResult` now live in
// xllayoutcalcs — this package re-exports `GetNodeResult` so consumers have a single source
// of truth and don't drift when the upstream shape evolves.
export type { GetNodeResult, ChannelRole, ChannelRoleKind, ImageInfo } from 'xllayoutcalcs';

export interface EZPElectronAPI {
    shouldShowWelcomeOnLaunch: () => boolean;

    // FS Utilities
    selectDirectory: (options?: Omit<FileSelectOptions, 'types'>) => Promise<string[]>;
    selectFiles: (options?: FileSelectOptions) => Promise<string[]>;
    autoDetectSongFilesFromFseq: (fseqPath: string) => Promise<AutoDetectedSongFiles>;
    extractAudioTagMetadata: (audioPath: string) => Promise<AudioTagMetadata>;
    /** Import many .fseq paths using the same autodetection as single-song add. */
    batchImportSequences: (fseqPaths: string[]) => Promise<BatchImportSummary>;
    /** Import every .fseq under a folder (recursive). */
    batchImportSequencesFromFolder: (folderPath: string) => Promise<BatchImportSummary>;
    /** Fired as each fseq of a bulk import starts, and once when all are done. */
    onBatchImportProgress: (callback: (p: BatchImportProgress) => void) => void;

    writeFile: (filename: string, content: string) => Promise<string>;
    readFile: (filename: string) => Promise<string>;

    // Open URL in system web browser
    openExternal: (url: string) => void;

    // Cloud config: persisted in show-folder JSON, mutated through main.
    getCloudConfig: () => Promise<CloudConfig>;
    onCloudConfigUpdated: (callback: (data: CloudConfig) => void) => void;
    /** Single umbrella for player-cloud-worker verbs. Modeled on `immediatePlayerCommand`
     *  (which uses an EZPlayerCommand discriminated union). New verbs add a variant
     *  to `CloudCommand` and a case in main's dispatcher — no per-verb IPC plumbing. */
    cloudCommand: (cmd: CloudCommand) => Promise<void>;

    /** App-global settings (diagnostics consent, start at sign-in). Initial state
     *  arrives in the connect() snapshot; updates push via onAppSettingsUpdated. */
    appSettingsCommand: (cmd: AppSettingsCommand) => Promise<void>;
    onAppSettingsUpdated: (callback: (state: AppSettingsState) => void) => void;
    /** Forward an uncaught renderer JS error (incl. exceptions thrown during
     *  React render) to main's diagnostics reporter, which applies the
     *  consent gate and upload throttle. */
    reportRendererError?: (message: string, stack?: string) => Promise<void>;
    /** The app has mounted; main's not-ready watchdog stands down. */
    rendererReady?: () => void;

    /** Set the BrowserWindow's zoom factor (1.0 = 100%). Native page zoom — handles
     *  canvas/WebGL correctly, unlike CSS `zoom`. Used for the UI scale slider. */
    setZoomFactor: (factor: number) => Promise<void>;

    // Cloud status: in-memory in main, polled by the cloud worker, pushed to renderer.
    getCloudStatus: () => Promise<CloudStatus>;
    onCloudStatusUpdated: (callback: (data: CloudStatus) => void) => void;

    /** Controller ops (discovery/status/action). Same command shape as the LAN
     *  HTTP/WS and cloud. Initial state arrives in the connect() snapshot; updates
     *  push via onControllerOpsUpdated. */
    controllerCommand: (command: ControllerCommand) => Promise<void>;
    onControllerOpsUpdated: (callback: (data: ControllerOpsState) => void) => void;

    /** Pushed whenever remote-access availability changes. */
    onRemoteAccessUpdated: (callback: (state: RemoteAccessAvailability) => void) => void;

    /** Pushed whenever the owner viewer-activity summary is recomputed. */
    onViewerStatsUpdated: (callback: (summary: ViewerStatsSummary) => void) => void;

    /** Renderer reports the machine's audio outputs (startup and devicechange) for LAN clients. */
    reportAudioOutputDevices: (devices: AudioDevice[]) => void;

    // Set up / remove callbacks
    connect: () => Promise<UIConnectSnapshot | undefined>;
    disconnect: () => Promise<void>;

    // Get versions
    getVersions: () => Promise<EZPlayerVersions>;

    // Send a command
    immediatePlayerCommand: (cmd: EZPlayerCommand) => Promise<boolean>;
    /** Re-push the Remote Falcon song list, answering with Remote Falcon's own
     *  message when it refuses (over its sequence cap, say).  Optional so older
     *  preloads stay type-compatible. */
    resyncViewerControl?: () => Promise<ViewerControlResyncResult>;
    setPlaybackSettings: (s: PlaybackSettings) => Promise<boolean>;

    // Get / save data  (Nobody is actually calling some of the getters; as they shouldn't... use selectors instead.)
    requestChooseShowFolder: () => Promise<string>;
    /** Cloud-managed-folder picker. Returns the chosen folder + whether the
     *  folder was an existing cloud install (so the caller can skip
     *  registration/layout-bootstrap). `folder === ''` means the user
     *  cancelled. */
    requestChooseCloudShowFolder: () => Promise<{ folder: string; existingInstall: boolean }>;
    /** Welcome-screen cloud-CTA flag (electron-store, set by --reset-cloud /
     *  --reset-nocloud). */
    getWelcomeShowCloud: () => Promise<boolean>;
    validateShowDirectory: (showDirectory?: string) => Promise<{
        valid: boolean;
        missingFiles: string[];
        inaccessibleFiles: string[];
        error?: string;
    }>;
    getSequences: () => Promise<SequenceRecord[]>;
    putSequences: (recs: SequenceRecord[]) => Promise<SequenceRecord[]>;
    getPlaylists: () => Promise<PlaylistRecord[]>;
    putPlaylists: (recs: PlaylistRecord[]) => Promise<PlaylistRecord[]>;
    getSchedule: () => Promise<ScheduledPlaylist[]>;
    putSchedule: (recs: ScheduledPlaylist[]) => Promise<ScheduledPlaylist[]>;

    getCombinedStatus: () => Promise<CombinedPlayerStatus>;
    getServerStatus: () => Promise<{
        port: number;
        portSource: string;
        status: 'listening' | 'stopped' | 'error';
    } | null>;

    // Data change callbacks:
    onShowFolderUpdated: (callback: (data: string) => void) => void;
    onSequencesUpdated: (callback: (data: SequenceRecord[]) => void) => void;
    onPlaylistsUpdated: (callback: (data: PlaylistRecord[]) => void) => void;
    onScheduleUpdated: (callback: (data: ScheduledPlaylist[]) => void) => void;

    onStatusUpdated: (callback: (data: CombinedPlayerStatus) => void) => void;
    onPlaybackSettingsUpdated: (callback: (data: PlaybackSettings) => void) => void;
    onCStatusUpdated: (callback: (data: PlayerCStatusContent) => void) => void;
    onNStatusUpdated: (callback: (data: PlayerNStatusContent) => void) => void;
    onPStatusUpdated: (callback: (data: PlayerPStatusContent) => void) => void;
    onStatsUpdated: (callback: (data: PlaybackStatistics) => void) => void;

    // Audio
    ipcRequestAudioDevices: (callback: () => Promise<AudioDevice[]>) => void;
    onAudioChunk: (callback: (data: AudioChunk) => void) => void;

    /** Auto-update. All interaction is in-UI. */
    updateCommand: (cmd: UpdateCommand) => Promise<void>;
    getAutoUpdateOps: () => Promise<AutoUpdateOpsState>;
    onAutoUpdateOpsUpdated: (callback: (state: AutoUpdateOpsState) => void) => void;
}
