import type {
    ControllerOpsState,
    ControllerCommand,
    ControllerSenderStats,
    PortSettingsManagement,
} from './ControllerOps';
import type { ViewerStatsSummary } from '../util/viewerStats';
import type { AudioDevice } from './EZPElectronAPI';

export interface EZPlayerVersions {
    name: string;
    version: string;
    arch: string;
    builtAtIso: string;
    git: { [key: string]: string };
    packages: { [pkg: string]: string };
    processes: { [proc: string]: string | undefined };
    system?: { totalMemBytes: number };
}

export interface SongDetails {
    title: string;
    artist: string;
    length: number;
    description?: string;
    tags?: string[];
    genre?: string;
    artwork?: string;
    music_url?: string;
    video_url?: string;
}

export interface SequenceDetails {
    vendor: string;
    variant?: string;
    sku?: string;
    vendor_url?: string;
    preview_url?: string;
}

export interface SequenceSettings {
    volume_adj?: number;
    /** Bake EBU R128 loudness normalization into the playable (cached) audio. */
    normalize?: boolean;
    lead_time?: number;
    trail_time?: number;
    tags?: string[];
}

export interface SequenceFiles {
    audio?: string;
    fseq?: string;
    video?: string;
    thumb?: string;
}

/** Identifiers for a cloud-sourced file currently installed in the show folder.
 *  Used by the cloud content sync to detect when a sequence's bytes have gone
 *  stale relative to the manifest. */
export interface CloudFileIdent {
    file_id: string;
    file_time: number;
}

export interface CloudSequenceMeta {
    fseq?: CloudFileIdent;
    audio?: CloudFileIdent;
    thumb?: CloudFileIdent;
}

export interface SequenceRecord {
    instanceId: string;
    id: string;
    work: SongDetails;
    sequence?: SequenceDetails;
    settings?: SequenceSettings;
    files?: SequenceFiles;
    updatedAt?: number;
    deleted?: boolean;
    /** Set on sequences installed by the cloud content worker. */
    cloud?: CloudSequenceMeta;
    /** Lineage to the upstream source. Lets the materializer detect
     *  "I already have a record for this grant" and the sync layer overlay
     *  render-state from `user_seq_render`. `'manual'` records (no upstream)
     *  carry no `source_id`. */
    source_kind?: 'vendor' | 'user_upload' | 'manual';
    /** ID within the source — `vsequence_id` for vendor grants, file id for
     *  user uploads, undefined for manual records. */
    source_id?: string;
    /** Computed at sync time from `user_seq_render.enabled`. `false` means
     *  the user has suspended the sequence — clients hide it from playlists,
     *  jukebox, etc. (same handling as `deleted`, but user-reversible). Not
     *  persisted on the show-builder side; the source of truth is the
     *  `user_seq_render` row. */
    render_enabled?: boolean;
}

export interface PlaylistItem {
    id: string; // Sequence ID
    sequence: number;
}

export interface PlaylistRecord {
    duration?: string;
    id: string; // Playlist ID
    title: string;
    tags: string[];
    items: PlaylistItem[];
    createdAt: number;
    updatedAt?: number;
    deleted?: boolean;
    /** Suspend without delete (same Halloween-vs-Christmas pattern as
     *  `SequenceRecord.render_enabled`). Persisted directly on the record.
     *  `undefined` means enabled; clients hide entries with `enabled===false`
     *  but are responsible for graceful handling if the suspended item is
     *  currently in-flight. */
    enabled?: boolean;
}

export type ScheduleEndPolicy = 'seqboundearly' | 'seqboundlate' | 'seqboundnearest' | 'hardcut';

export interface ScheduledPlaylist {
    scheduleType?: 'main' | 'background';
    baseScheduleId?: string;
    recurrenceRule?: RecurrenceRule;
    id: string;
    playlistId: string;
    prePlaylistId?: string;
    postPlaylistId?: string;
    /** A single sequence as the intro / outro; used when the matching playlist id is unset. */
    preSequenceId?: string;
    postSequenceId?: string;
    /** Played between songs of the main playlist: a playlist, or else a single sequence. */
    interstitialPlaylistId?: string;
    interstitialSequenceId?: string;
    /** Songs between interstitials; the interstitial is off unless this is at least 1. */
    interstitialEvery?: number;
    /** Songs played before the first interstitial; absent = `interstitialEvery`. */
    interstitialFirstAfter?: number;
    /**
     * Start the playlist (intro and outro included) at this spacing, counted from the
     * schedule start, instead of looping back to back. A start that comes due while the
     * previous pass is still running is skipped. Set together with `loop`.
     */
    startEveryMinutes?: number;
    title: string;
    /** Deprecated: Midnight of the starting the day in TZ of save, as epoch ms. `day` replaces this. */
    date: number;
    /** The calendar day on the player's clock, "YYYY-MM-DD". Absent in older data, which populated `date`. */
    day?: string;
    fromTime: string;
    toTime: string;
    playlistTitle: string; // Materialized join?
    duration: number;
    recurrence?: string; // TODO CRAZ we have exceptions to this... 'daily' | 'weekly' | 'monthly' | 'custom';
    width?: string;
    left?: string;
    repeatDays?: string[];
    updatedAt?: number;
    deleted?: boolean;
    shuffle?: boolean;
    loop?: boolean;
    hardCutIn?: boolean; // Set to cause a sequence to preempt others immediately rather than gracefully
    preferHardCutIn?: boolean; // Set on, say, static, to allow others to preempt immediately
    endPolicy?: ScheduleEndPolicy; // For schedules over alotted time, how to end?
    keepToScheduleWhenPreempted?: boolean; // Keep "running" when overriden
    priority?: 'high' | 'normal' | 'low';
    /** Suspend without delete; same semantics as `PlaylistRecord.enabled`. */
    enabled?: boolean;
    /** Calendar/timeline chip color (CSS). Playback ignores this. Omitted → UI auto-color. */
    color?: string;
}

interface RecurrenceRule {
    frequency: 'daily' | 'weekly';
    byWeekDay?: string[];
    startDate: number;
    endDate: number;
    /** "YYYY-MM-DD" forms of the two above, read the same way as `day`. */
    startDay?: string;
    endDay?: string;
}

export type PlaylistTags = string[];

export interface PlayingItem {
    type: 'Scheduled' | 'Immediate' | 'Queued';
    item: 'Song' | 'Playlist' | 'Schedule';
    title: string;
    at?: number;
    until?: number;
    priority?: number;
    request_id?: string;
    sequence_id?: string;
    playlist_id?: string;
    schedule_id?: string;
}

/** One item on the playback stack: what is on, or what it interrupted and will
 *  resume when it ends. Mirrors the engine's own structure, which is what the
 *  detailed playback view shows. */
export interface PlaybackStackEntry {
    /** Identifies the item to commands (`stopitem`) and to the song-order fetch. */
    key: string;
    origin: 'Scheduled' | 'Immediate' | 'Queued';
    /** Only the top entry plays, pauses or ends; everything under it is suspended. */
    state: 'playing' | 'paused' | 'ending' | 'suspended';
    /** Show, playlist or song name, whichever the item is. */
    title: string;
    schedule_id?: string;
    playlist_id?: string;
    request_id?: string;
    /** Which part of the item the cursor is in; absent before it starts or after it ends. */
    section?: 'intro' | 'main' | 'outro';
    /** The cursor within the section: 0-based `index` of `count`. A looping main
     *  section starts over at 0 when it wraps. */
    position?: { index: number; count: number; loop: boolean };
    /** The song at the cursor. For a suspended entry, where it resumes. */
    song?: {
        sequence_id: string;
        title: string;
        /** How far into the song the cursor is, and when it got there (player clock). */
        offset_ms: number;
        at: number;
        duration_ms: number;
    };
    /** When the item is due to end, for scheduled items. */
    ends_at?: number;
    /** Changes whenever the item's song order is baked; the order is fetched by it. */
    order_key: string;
}

/** Something that will play when its turn comes but is not on the stack. */
export interface PlaybackPendingEntry extends PlayingItem {
    /** `waiting`: a request in line. `deferred`: a show whose time has come but
     *  which something of higher standing is keeping off the stage. */
    why: 'waiting' | 'deferred';
}

/** The engine's structure, for the detailed playback view. */
export interface PlaybackView {
    /** Top first; `[0]` is what is on. */
    stack: PlaybackStackEntry[];
    pending: PlaybackPendingEntry[];
    /** Songs to come, as the engine will choose them, then shows due to start. */
    upcoming: PlayingItem[];
}

export interface PlaybackOrderEntry {
    sequence_id: string;
    title: string;
    duration_ms: number;
}

/** The baked song order of one playback item, fetched on demand by its `order_key`
 *  (a shuffled show's order exists only here). */
export interface PlaybackItemOrder {
    key: string;
    order_key: string;
    intro: PlaybackOrderEntry[];
    main: PlaybackOrderEntry[];
    outro: PlaybackOrderEntry[];
}

export interface PlayerPStatusContent {
    // P - Player
    ptype: 'EZP' | 'FPP'; // FPP or EZP
    status:
        | 'Playing' // EZP: Playing
        | 'Stopping' // EZP: Graceful stop happening
        | 'Stopped' // EZP: Stopped due to stop request
        | 'Paused' // EZP: Paused - time is not advancing
        | 'Suppressed' // EZP: Time advancing, but not emitting the sound/light
        | 'Up' // FPP: online heartbeat (no playback semantics)
        | 'Down'; // FPP: offline / unreachable

    reported_time: number;
    engine_time?: number;
    now_playing?: PlayingItem;
    /** Where `now_playing` is. `content_ms` is the position within the sequence that
     *  the lights show at `sampled_at` (player epoch ms on the engine clock: the time
     *  of the frame being output). `audio_ms` is the position within the audio file as
     *  heard on the player, with the audio sync adjust applied; absent when the song
     *  has no audio. Frozen while paused. Pushed on every playback event as well as
     *  the periodic tick. */
    position?: { content_ms: number; audio_ms?: number; sampled_at: number };
    background_now_playing?: PlayingItem;
    upcoming?: PlayingItem[];
    immediate?: PlayingItem;
    queue?: PlayingItem[];
    suspendedItems?: PlayingItem[];
    preemptedItems?: PlayingItem[];
    /** The engine's structure for the detailed playback view; the lists above are
     *  flattened views of the same state and remain for older readers. */
    view?: PlaybackView;

    volume?: {
        /** 0-100. The default output's level, or in `outputs` mode the loudest
         *  named output (0 when none are selected). */
        level: number;
        muted?: boolean;
        /** `default`: the system default output follows `volumeControl`.
         *  `outputs`: each named output follows its own `AudioOutputConfig`. */
        mode?: 'default' | 'outputs';
        /** Live per-output levels in `outputs` mode; empty when none selected. */
        outputs?: Array<{ id: string; label: string; level: number; deviceId?: string; groupId?: string }>;
    };

    /** Live output brightness, after slewing toward `brightnessControl`. */
    brightness?: {
        /** 0-100, applied to every pixel on the way out. */
        level: number;
        /** Kelvin; 6500 is neutral. Warmer dims blue and green, cooler dims red. */
        colorTemperature: number;
        /** True while a schedule window, not the default, sets the targets. */
        scheduled?: boolean;
    };

    /** Files pinned by currently-loaded playback (foreground + background), as stored
     *  on the sequence records (may be show-relative). The main process unions this
     *  with the current records to decide which cloud files are safe to GC. */
    referencedFiles?: string[];

    // TODO: system status, storage, memory, temp, etc?

    // Statistics currently sent separately - PlaybackStatistics
    //   TODO figure out how to make sure that gets reflected...
}

/** One music-ownership requirement of a cloud sequence, redacted: what to
 *  go get (title/artist/buy link) and whether the user has proven it. The
 *  cloud never sends the identifiers it matches against. */
export interface CloudRightsRequirement {
    /** Stable handle the cloud keys claims and overrides by. */
    key: string;
    title?: string;
    artist?: string;
    sourceURL?: string;
    satisfied: boolean;
}

/** Redacted music-rights projection for one sequence. */
export interface CloudRightsStatus {
    free?: boolean;
    requirements?: CloudRightsRequirement[];
}

/** Manifest entry returned by the cloud's per-player sequence list endpoint
 *  (currently /fppapi/player/getseqforplayer/:token). One per sequence the
 *  player is entitled to. The sub-records identify each downloadable file
 *  by an opaque file_id and a file_time used for staleness checks. */
export interface CloudSeqManifestEntry {
    id: string;
    user_id: string;
    vseq_id: string;
    title: string;
    artist: string;
    /** Vendor display string. Optional; cloud may not always provide it. */
    vendor?: string;
    duration_ms?: number;
    fseq?: { file_id: string; file_time: number };
    audio?: { file_id: string; file_time: number };
    xsqz?: { file_id: string; file_time: number };
    pvid?: { file_id: string; file_time: number };
    /** Direct (presigned) thumbnail URL when available. */
    thumb?: string;
    /** Cloud-side lifecycle marker:
     *  - `active` (default): sync normally.
     *  - `disabled`: cloud no longer wants this sequence on the player —
     *    grant flipped, user toggled `user_seq_render.enabled` off, or (later)
     *    vendor retracted. File refs MAY be omitted for disabled entries; the
     *    player should not download them, should mark the local entry
     *    unavailable so the playback engine drops it at bake time, and lets
     *    its file-sweep reclaim the on-disk files once no baked state
     *    references them.
     *  - `pending`: grant is live but the render hasn't produced a playable
     *    file yet (still in the render queue). Identity-only payload (no file
     *    refs). Player surfaces it on the cloud panel as "rendering" for
     *    visibility but treats it like `disabled` for playback gating, so
     *    the jukebox never offers a song that can't play.
     *  Absent value treated as `active` for back-compat. */
    status?: 'active' | 'disabled' | 'pending';
    /** Present only when the cloud would refuse the audio download: the
     *  user still has to prove ownership of some of the music. */
    rights?: CloudRightsStatus;
}

/** Per-sequence projection of the in-flight cloud sync. The UI rolls up status
 *  from the per-file entries; this struct is just identity + which files belong. */
export interface CloudSequenceProgress {
    vseq_id: string;
    title: string;
    artist: string;
    vendor?: string;
    /** file_ids of every file the manifest lists for this sequence (fseq/audio/thumb). */
    fileIds: string[];
    /** Cloud said disabled — no files; GC sweep reclaims on next pass. */
    disabled?: boolean;
    /** Cloud said render hasn't produced a playable file yet (no fseq). UI
     *  surfaces this as "rendering" so the operator can see why a granted
     *  sequence isn't in the jukebox yet. */
    pending?: boolean;
    /** Music requirements the user has not proven yet; the cloud withholds
     *  the audio (and the player skips the sequence) until they are. */
    rightsUnmet?: CloudRightsRequirement[];
}

/** Per-file status used by the cloud content sync. */
export type CloudFileKind = 'fseq' | 'audio' | 'thumb';
export type CloudFileStatus =
    | 'known' // listed in manifest, nothing started yet
    | 'downloading' // fetch in progress
    | 'staged' // bytes on disk under .ezplayer/cloud, not yet promoted
    | 'installed' // active in show folder root, sequence record updated
    | 'rights' // cloud withholds the file until music ownership is proven
    | 'error'; // last attempt failed

export interface CloudFileEntry {
    vseq_id: string;
    kind: CloudFileKind;
    file_id: string;
    file_time?: number;
    filename?: string;
    status: CloudFileStatus;
    bytes?: number;
    totalBytes?: number;
    error?: string;
}

export interface PlayerCStatusContent {
    // C - Content
    n_sequences?: number;
    n_needing_download?: number;
    sequence_sync_time?: number;
    n_playlists?: number;
    n_schedules?: number;
    schedule_sync_time?: number;

    // Cloud content sync (worker-driven)
    files?: Record<string, CloudFileEntry>; // keyed by file_id
    sequences?: Record<string, CloudSequenceProgress>; // keyed by vseq_id
    layout?: CloudLayoutInfo;
    lastManifestAt?: number;
    lastError?: string;
    /** True when the circuit breaker has tripped after consecutive download failures. */
    halted?: boolean;
    /** Sequences whose audio the cloud withholds pending music proof. */
    n_rights_unmet?: number;
    /** Progress of the local media scan that submits proof of ownership. */
    rightsScan?: CloudRightsScanInfo;
}

export interface CloudRightsScanInfo {
    status: 'idle' | 'scanning' | 'submitting' | 'done' | 'error';
    /** Audio files examined so far / total found. */
    scanned?: number;
    total?: number;
    /** New identifiers the cloud accepted on the last run. */
    added?: number;
    /** Granted sequences still missing music proof after the last run. */
    unmet?: number;
    lastRunAt?: number;
    error?: string;
}

export type CloudLayoutStatus =
    | 'idle'
    | 'fetching' // downloading zip and/or xml files
    | 'unpacking' // extracting zip
    | 'uploading' // packing + sending zip to cloud
    | 'done'
    | 'noLayout' // cloud reported no layout available
    | 'error';

export interface CloudLayoutInfo {
    status: CloudLayoutStatus;
    /** Whether the most recent activity was a download or upload — disambiguates
     *  the shared `done` / `error` states for the UI. */
    direction?: 'download' | 'upload';
    /** Bytes transferred this fetch/upload. */
    bytes?: number;
    /** Total bytes for the current transfer, when known. */
    totalBytes?: number;
    /** Epoch ms of last successful download. */
    lastFetchedAt?: number;
    /** Epoch ms of last successful upload. */
    lastUploadedAt?: number;
    error?: string;
}

export interface ControllerStatus {
    name?: string;
    description?: string;
    type?: string;
    proto?: string;
    protoDetails?: string;
    model?: string;
    address?: string;
    state?: 'Active' | 'Inactive' | 'xLights Only' | 'Unknown';
    status?: 'open' | 'skipped' | 'error' | 'unusable';
    notices?: string[];
    errors?: string[];
    connectivity?: 'Up' | 'Down' | 'Pending' | 'N/A';
    pingSummary?: string;
    /** How the controller last answered; absent when nothing answered. */
    reachedVia?: 'ping' | 'web';
    /** What the controller's data sender reports having sent. */
    senderStats?: ControllerSenderStats;
    reported_time?: number;
    startCh?: number; // 1-based start channel within the fseq channel array
    nCh?: number; // Channel count owned by this controller
}

export interface PlayerNStatusContent {
    // N - Network / coNtroller
    controllers?: ControllerStatus[];
    n_models?: number;
    n_channels?: number;
}

export type PlaySongSource = 'ui' | 'jukebox' | 'remote-falcon' | 'viewer';

export interface CombinedPlayerStatus {
    player_token?: string;
    player_updated?: number;
    player?: PlayerPStatusContent;
    content_updated?: number;
    content?: PlayerCStatusContent;
    controller_updated?: number;
    controller?: PlayerNStatusContent;

    show?: {
        show_name?: string;
        viewer_control_enabled?: boolean;
        viewer_control_mode?: 'disabled' | 'remote-falcon' | 'ezplayer';
        /** All backends on (newer players); `viewer_control_mode` is the primary one. */
        viewer_control_backends?: ViewerControlBackend[];
    };
}

export interface PrefetchCacheStats {
    totalItems: number;
    referencedItems: number;
    readyItems: number;
    pendingItems: number;
    errorItems: number;
    inProgressItems: number;

    budget: number;
    used: number;

    refHitsCumulative: number;
    refMissesCumulative: number;
    expiredItemsCumulative: number;
    evictedItemsCumulative: number;

    completedRequestsCumulative: number;
    erroredRequestsCumulative: number;
}

export interface PlaybackStatistics {
    iteration: number;

    // Errors (TODO Improve)
    lastError: string | undefined;

    // Timing Distribution
    measurementPeriod: number;
    idleTimePeriod: number;
    sendTimePeriod: number;
    // Presumably, the rest is other things...

    // Timing Stability
    worstLagHistorical: number;
    worstAdvanceHistorical: number;
    /** Playback-thread event-loop delay over the measurement period (ms). High
     *  values mean synchronous work (e.g. packet sends) is hogging the loop,
     *  which inflates the read/decode times below and can starve the caches. */
    loopDelay?: { p50: number; p99: number; max: number };

    // Frame Timings
    avgSendTime: number;
    maxSendTimeHistorical: number;

    // Frame delivery
    missedFramesCumulative: number;
    missedHeadersCumulative: number;
    missedBackgroundFramesCumulative: number;
    sentFramesCumulative: number;
    skippedFramesCumulative: number;
    framesSkippedDueToManyOutstandingFramesCumulative: number;

    // Skipped controller frames
    cframesSkippedDueToDirectiveCumulative: number;
    cframesSkippedDueToIncompletePriorCumulative: number;
    /**
     * Packets discarded by a sender after their protocol sequence number was
     * assigned.
     */
    cpacketsDroppedBySenderCumulative: number;

    // Audio delivery
    sentAudioChunksCumulative: number;
    skippedAudioChunksCumulative: number;

    // Audio Decode
    audioDecode?: {
        fileReadTimeCumulative: number;
        decodeTimeCumulative: number;
    };

    // Sequence Decompress
    sequenceDecompress?: {
        fileReadTimeCumulative: number;
        decompressTimeCumulative: number;
    };

    // Effects Processing
    effectsProcessing?: {
        backgroundBlendTimePeriod: number;
    };

    // FSEQ Cache
    fseqPrefetch?: {
        totalMem: number;
        headerCache: PrefetchCacheStats;
        chunkCache: PrefetchCacheStats;
    };

    // Audio decode cache
    audioPrefetch?: {
        decodeCache: PrefetchCacheStats;
    };
}

export type EZPlayerCommand =
    | {
          command: 'reloadcontrollers'; // Reset playback from current show folder, reloading network, and reopening controllers
      }
    | {
          command: 'resetplayback'; // Reread and reset playback from current schedule items
      }
    | {
          command: 'resetstats'; // Reset cumulative stats counters
      }
    | {
          command: 'resyncviewercontrol'; // Re-send the song list and state to Remote Falcon
      }
    | {
          command: 'stopnow'; // Stop all playing
      }
    | {
          command: 'stopgraceful'; // Stop all playing, at convenient spot
      }
    | {
          command: 'pause'; // Pause all playback
      }
    | {
          command: 'resume'; // Resume playback
      }
    | {
          command: 'suppressoutput'; // Playback continues, but not audio / video not sent out
      }
    | {
          /**
           * Stop sending to one controller so it can answer a read or accept an
           * upload.  The hold releases itself after `leaseMs` even if the
           * release never arrives, so a controller cannot be left dark; a
           * longer operation renews it.
           */
          command: 'holdcontrollerdata';
          address: string;
          leaseMs: number;
      }
    | {
          command: 'releasecontrollerdata'; // Resume sending to one controller
          address: string;
      }
    | {
          command: 'activateoutput'; // Playback continues, but not audio / video not sent out
      }
    | {
          command: 'playsong'; // Play or enqueue a song
          songId: string;
          immediate: boolean; // If false, enqueue
          priority: number; // Allows precedence over RF, lower is higher priority
          requestId: string; // To identify, for canceling
          /** Who asked for it; Remote Falcon and jukebox picks are tallied on the owner's
           *  Viewer Activity view (viewer-page picks are counted by the cloud). */
          source?: PlaySongSource;
      }
    | {
          command: 'endsong'; // End song (skip to next)
          songId?: string;
      }
    | {
          command: 'playplaylist'; // Play or enqueue a playlist
          playlistId: string;
          immediate: boolean;
          priority: number; // Allows precedence over RF, lower is higher priority
          requestId: string; // To identify, for canceling
          loop?: boolean; // Repeat the playlist until stopped
      }
    | {
          command: 'deleterequest';
          requestId: string; // Identity, for canceling, of a song or a
      }
    | {
          command: 'stopitem'; // Stop one playback item by its stack/pending key, leaving the rest alone
          key: string;
          graceful?: boolean; // Only meaningful for the item that is on; others are simply removed
      }
    | {
          command: 'clearrequests'; // Clear all requests
      }
    | {
          command: 'setvolume';
          /** Sets the default volume (persisted; the player ramps to it). Not a
           *  live override: a scheduled window in effect keeps its own level. */
          volume?: number;
          /** Live mute. */
          mute?: boolean;
      }
    | {
          command: 'setbrightness';
          /** Sets the default brightness 0-100 (persisted; the player ramps to
           *  it). Like volume, not a live override of a scheduled window. */
          brightness?: number;
          /** Sets the default color temperature in kelvin (persisted). */
          colorTemperature?: number;
      };

/** Initial state returned by ipcUIConnect. The connect invoke RETURNS the
 *  snapshot so first load cannot depend on push timing (update:* sends to a
 *  page whose listeners aren't ready yet are silently dropped). */
export interface UIConnectSnapshot {
    showFolder?: string;
    sequences: SequenceRecord[];
    playlists: PlaylistRecord[];
    schedule: ScheduledPlaylist[];
    combinedStatus: CombinedPlayerStatus;
    playbackSettings?: PlaybackSettings;
    cloudConfig?: CloudConfig;
    cloudStatus?: CloudStatus;
    controllerops?: ControllerOpsState;
    /** Which remote-access tiles to offer. */
    remoteAccess?: RemoteAccessAvailability;
    appSettings?: AppSettingsState;
    viewerStats?: ViewerStatsSummary;
    /** Extra link tiles for the Settings screen (--settings-link). */
    settingsLinks?: SettingsLink[];
}

export type ScheduleDays =
    | 'all'
    | 'weekend-fri-sat'
    | 'weekend-sat-sun'
    | 'weekday-mon-fri'
    | 'weekday-sun-thu'
    | 'monday'
    | 'tuesday'
    | 'wednesday'
    | 'thursday'
    | 'friday'
    | 'saturday'
    | 'sunday';

export interface ViewerControlScheduleEntry {
    id: string;
    days: ScheduleDays;
    startTime: string; // HH:MM format
    endTime: string; // HH:MM format (can exceed 24:00)
    playlist: string;
}

export interface VolumeScheduleEntry {
    id: string;
    days: ScheduleDays;
    startTime: string; // HH:MM format
    endTime: string; // HH:MM format (can exceed 24:00)
    volumeLevel: number; // 0-100
}

export interface BrightnessScheduleEntry {
    id: string;
    days: ScheduleDays;
    startTime: string; // HH:MM format
    endTime: string; // HH:MM format (can exceed 24:00)
    brightness: number; // 0-100
    /** Kelvin for this window; omitted keeps the default color temperature. */
    colorTemperature?: number;
}

/** A single allowed-window for cloud content polling. Same shape as the other
 *  schedule entries but no per-window payload — being inside the window IS the
 *  payload (= "polling allowed"). */
export interface CloudPollScheduleEntry {
    id: string;
    days: ScheduleDays;
    startTime: string; // HH:MM
    endTime: string; // HH:MM
}

export type ViewerControlBackend = 'remote-falcon' | 'ezplayer';

/** Outcome of an operator-requested Remote Falcon song-list push.  `message`
 *  carries Remote Falcon's own words when it refuses the list — it answers
 *  HTTP 200 either way, so that text is the only sign of a refusal. */
export interface ViewerControlResyncResult {
    ok: boolean;
    message?: string;
}

export interface ViewerControlState {
    enabled: boolean;
    /** `'ezplayer'` = the built-in EZPlayer viewer control. Unlike
     *  `'remote-falcon'` it needs no token here — it uses the player's
     *  existing cloud identity — and reuses `schedule` for the live window. */
    type: 'disabled' | 'remote-falcon' | 'ezplayer';
    /** Backends running at once — both may be on; built-in requests take precedence
     *  over Remote Falcon. Newer players write this and keep `type` as the primary
     *  backend for older readers. Absent → derived from `type`
     *  (`viewerControlBackends()`). */
    backends?: ViewerControlBackend[];
    remoteFalconToken?: string;
    /** Other songs that must start before the same song plays again. The player
     *  drops viewer picks (Remote Falcon or the viewer page) of a song playing,
     *  next up, already queued, or among this many recent starts, whatever the
     *  backend allowed; scheduled playlists pass over such a song too, with the
     *  spacing capped per playlist (`RepeatGuard`). 0 / absent = off. */
    minSongsBetweenRepeats?: number;
    /** Hours after which a start no longer counts for that spacing, however few
     *  songs have started since, so last night's closing songs are not "recent"
     *  when tonight's show opens. 0 / absent = `RepeatGuard.DEFAULT_MAX_AGE_MS` (6 hours). */
    repeatForgetHours?: number;
    /** What counts as the same song for that spacing: the one sequence, any
     *  take on the title by the artist (absent = this), or any take on the title. */
    repeatMatch?: 'exact' | 'title-artist' | 'title';
    /** Optional in the type because legacy persisted shapes can lack it.
     *  Always treat absence as empty. `normalizePlaybackSettings` and helpers
     *  in `SettingsScheduleUtils.ts` default to `[]`. */
    schedule?: ViewerControlScheduleEntry[];
    /** When set, Remote Falcon runs on `remoteFalconSchedule` instead of
     *  `schedule`, so its windows and playlists can differ from the viewer
     *  page's. Older readers ignore this and use `schedule` for both. */
    separateRemoteFalconSchedule?: boolean;
    /** Remote Falcon's own schedule; used only while `separateRemoteFalconSchedule` is set. */
    remoteFalconSchedule?: ViewerControlScheduleEntry[];
}

/** The two viewer-control schedule lists in `ViewerControlState`. */
export type ViewerControlScheduleList = 'schedule' | 'remoteFalconSchedule';

export interface VolumeControlState {
    defaultVolume: number;
    /** Optional for the same reason as `ViewerControlState.schedule`. */
    schedule?: VolumeScheduleEntry[];
}

/** Output brightness and color temperature: a default, and schedule windows on
 *  top of it, the same shape as volume. Color temperature only ever dims
 *  channels (warm dims blue, cool dims red), so 100% stays 100%. */
export interface BrightnessControlState {
    /** 0-100. */
    defaultBrightness: number;
    /** Kelvin; undefined or `COLOR_TEMPERATURE_NEUTRAL_K` leaves colors alone. */
    defaultColorTemperature?: number;
    schedule?: BrightnessScheduleEntry[];
}

/** One named local output for the desktop player when the system default
 *  output is not used. Identity is deviceId, re-matched by label/groupId if
 *  the id changes. Each entry has its own volume and schedule. */
export interface AudioOutputConfig {
    id: string;
    /** Chromium `MediaDeviceInfo.deviceId` for an `audiooutput` sink. */
    deviceId: string;
    /** Device label at the time it was selected; shown while disconnected. */
    label: string;
    groupId?: string;
    volumeControl: VolumeControlState;
}

/** A device an audio bus plays on; matched like `AudioOutputConfig`. */
export interface AudioBusOutput {
    deviceId: string;
    label: string;
    groupId?: string;
}

/** A named destination for injected audio. `main` (the show audio) and
 *  `immediate` always exist; an entry named `immediate` adjusts it. */
export interface AudioBusConfig {
    name: string;
    /** How far ahead of its play time audio is handed to the outputs, ms. */
    leadMs?: number;
    /** Length of the pieces the bus is cut into, ms. */
    chunkMs?: number;
    /** 0-100; absent is 100. */
    volume?: number;
    /** Devices it plays on; absent or empty plays on the show's outputs. */
    outputs?: AudioBusOutput[];
    /** False keeps it off this computer's speakers; subscribers still receive it. */
    playLocally?: boolean;
    /** Names of the listeners it is sent to. */
    listeners?: string[];
}

/** A program on another computer that plays the buses sent to it; it gives its name when it connects. */
export interface AudioListenerConfig {
    name: string;
}

export interface JukeboxSettings {
    /**
     * Tags that always exclude a song from the jukebox.
     * Matching is intended to be case-insensitive on the client.
     */
    excludedTags?: string[];
    /**
     * If empty/undefined: no "include" filtering is applied (all songs allowed except excluded ones).
     * If present: only songs matching at least one tag are allowed (after excluded-tags filtering).
     */
    includedTags?: string[];
}

/**
 * When the player may read a controller's configuration on its own.  A read
 * pauses data to that controller while it runs — several models will not answer
 * while they are streamed to — and can take tens of seconds on a HinksPix.
 */
/**
 * The automatic-read choices offered as one setting.  `whenIdle: false` with
 * `onRecovery: true` is not among them: a controller is only read on recovery
 * if automatic reads are on at all.
 */
export type ControllerRefreshMode = 'off' | 'idle' | 'recovery';

/** The stored flags for a choice. */
export function controllerRefreshSettingsFor(mode: ControllerRefreshMode): ControllerRefreshSettings {
    return { whenIdle: mode !== 'off', onRecovery: mode === 'recovery' };
}

/** The choice the stored flags amount to; unset means reads when idle. */
export function controllerRefreshMode(s?: ControllerRefreshSettings): ControllerRefreshMode {
    if (s?.whenIdle === false) return 'off';
    return s?.onRecovery ? 'recovery' : 'idle';
}

export interface ControllerRefreshSettings {
    /** Read controllers as they are first seen alive, while playback is stopped. */
    whenIdle?: boolean;
    /**
     * Read a controller that comes back during a show before sending to it.
     * Off by default: lighting it immediately beats fresh details, since it
     * only joins the show once the read finishes.
     */
    onRecovery?: boolean;
}

export interface PlaybackSettings {
    audioSyncAdjust?: number;
    /** Default for `settings.normalize` on songs added locally; cloud songs arrive normalized. */
    normalizeNewSongs?: boolean;
    backgroundSequence?: 'overlay' | 'underlay';
    viewerControl: ViewerControlState;
    volumeControl: VolumeControlState;
    /** Output brightness and color temperature; absent means full, neutral. */
    brightnessControl?: BrightnessControlState;
    jukebox?: JukeboxSettings;
    /** Tags identifying test sequences, for display in test area. */
    testSequenceTags?: string[];
    /** Send black frames while idle/paused/stopped so lights go dark
     *  (default). Disable when another player drives the same controllers —
     *  the wire is then left untouched outside active playback, and lights
     *  hold their last frame on stop. */
    sendIdleBlackFrames?: boolean;
    /** Frames per second for what the player makes itself with no sequence
     *  playing: test patterns and overlays (default 40).  A sequence plays at
     *  its own rate, and plain idle black stays slow. */
    defaultFps?: number;
    /** Outbound sync strategies for followers of this player. */
    sync?: SyncOutputSettings;
    /** Whether and when the player sends show content to the devices that play it. */
    contentDistribution?: ContentDistributionSettings;
    /** When the player may read controller configuration by itself. */
    controllerRefresh?: ControllerRefreshSettings;
    /** Whether the player manages the per-port settings a model leaves unset
     *  (brightness, gamma, color order and the like); absent = `controller`. */
    managePortSettings?: PortSettingsManagement;
    /** Diagnostic/testing overrides; leave unset for normal operation. */
    advanced?: AdvancedPlaybackSettings;
    /**
     * Optional folder searched for companion MP3/media after the default
     * co-located lookup fails (sequence import / autodetection).
     */
    mediaFolder?: string;
    /** Desktop player: true/undefined plays to the system default output using
     *  `volumeControl`; false plays only to `audioOutputs`. Machine-local. */
    useDefaultAudioOutput?: boolean;
    /** Named outputs used when `useDefaultAudioOutput` is false. Machine-local,
     *  not part of cloud-managed settings groups. */
    audioOutputs?: AudioOutputConfig[];
    /** Buses for injected audio beyond the built-in ones. Machine-local. */
    audioBuses?: AudioBusConfig[];
    /** Listeners that have connected, so buses can be sent to them. Machine-local. */
    audioListeners?: AudioListenerConfig[];
    /** Models shown as pictures: on a display, in a window, or by URL. Machine-local. */
    virtualMatrixOutputs?: VirtualMatrixOutput[];
}

/** Where a virtual matrix output shows: a whole display, a floating window, or nowhere on this computer. */
export type VirtualMatrixMode = 'fullscreen' | 'window' | 'url';

/** One virtual matrix output: a model's pixels shown as a picture. */
export interface VirtualMatrixOutput {
    id: string;
    /** Pixel model to show; grid models (matrices, trees) look like an image, others like a strip. */
    model: string;
    /** Default 'fullscreen'. 'url' opens nothing; the picture is only served at /matrix. */
    mode?: VirtualMatrixMode;
    /** Full screen: index into the player computer's displays (0 = first). */
    display?: number;
    /** Full screen: the display's OS id, preferred over the index while that display exists. */
    displayId?: number;
    /** Full screen: keep the model's proportions (default) or stretch to fill the display. */
    fit?: 'contain' | 'fill';
    /** Floating window: left and top on the desktop, saved as the window is dragged. */
    windowX?: number;
    windowY?: number;
    /** Floating window: size in screen pixels. Absent means one screen pixel per model pixel. */
    windowWidth?: number;
    windowHeight?: number;
    /** Smooth scaling instead of crisp pixels. */
    smooth?: boolean;
    /** No longer used: the picture follows the sequence's own frame rate. */
    fps?: number;
    /** Open the display or window. Has no meaning for 'url'. */
    enabled: boolean;
}

/** One reader of a model's pixels, as GET /api/ezp/matrix/status reports it. */
export interface VirtualMatrixReader {
    model: string;
    /** The configured output this reader is, when it is one of the player's own windows. */
    output?: string;
    /** Where the reader is: 'local' for this computer, else its address. */
    address: string;
    /** Milliseconds since it last asked for a frame. */
    idleMs: number;
    /** Frames per second the player made, sent, and the reader says it painted. */
    sourceFps: number;
    servedFps: number;
    paintedFps?: number;
}

export interface VirtualMatrixStatus {
    readers: VirtualMatrixReader[];
    /** Base URLs other computers on the network can reach this player at. */
    lanUrls: string[];
}

/** Each strategy is independent and gets its own sub-object; Art-Net, OSC,
 *  and MIDI timecode are expected to join `multisync` here. */
export interface SyncOutputSettings {
    multisync?: MultisyncSettings;
}

/** FPP MultiSync master: send sequence open/start/frame/stop packets so FPP
 *  or xSchedule remotes follow playback. */
export interface MultisyncSettings {
    /**
     * Whether to send sync at all.
     *  - `auto`  send when there is anyone to send to: a remote in the layout,
     *            or an address in `remotes`. The default, because a layout with
     *            remotes and sync switched off is a show that plays with part
     *            of the display sitting idle.
     *  - `on`    always send
     *  - `off`   never send
     *
     * Absent reads as `auto`, except that `enabled: true` from an older build
     * reads as `on`.
     */
    mode?: 'auto' | 'on' | 'off';
    enabled: boolean;
    /** Unicast remotes as host[:port]; an empty list means multicast. */
    remotes: string[];
    /** Port for multicast and for remotes without an explicit :port (default 32320). */
    port?: number;
    /** Multicast group override (default 239.70.80.80). */
    multicastAddress?: string;
    /** Also send media (audio) sync packets carrying the audio file and its playback
     *  position, as FPP and xSchedule masters do. Default on; turn off when remotes
     *  hold copies of the audio and must stay silent. */
    mediaSync?: boolean;
}

/**
 * Show-content distribution: putting this show's sequences and media onto the
 * players that need their own copy (FPP, today). `mode` follows the shape cloud
 * polling already uses, so "scheduled" means the same thing in both places.
 */
export interface ContentDistributionSettings {
    /**
     *  - `off`        only ever when asked, by the button
     *  - `scheduled`  automatically inside any window in `schedule`
     *  - `always`     automatically whenever there is something to send
     */
    mode?: 'off' | 'scheduled' | 'always';
    /** Windows automatic distribution may act in, under `'scheduled'`. */
    schedule?: CloudPollScheduleEntry[];
    /** How often to look for work while automatic distribution is allowed
     *  (default 60). A run with nothing to send costs a few metadata reads. */
    pollMinutes?: number;
    /** Also send content a song add queues, without waiting for the next poll.
     *  Default on: a song added during the window is the common case. */
    followSongAdds?: boolean;
    /** Inventory playlist created on each target, an "everything we put here"
     *  list rather than a schedule (default "EZPlayer Content"). Empty to skip. */
    playlistName?: string;
}

export interface AdvancedPlaybackSettings {
    /** DDP output port override (default 4048). Takes effect when controllers
     *  reopen (show folder reload or player restart). */
    ddpPort?: number;
    /** Share of each frame interval a frame's packets are spread over, 0 to
     *  0.95 (default 0.5); 0 sends each frame as one burst. */
    sendSlotFraction?: number;
    /** UDP port for overlay lease payloads (default 4049). Takes effect when the
     *  pipeline restarts (show folder reload or player restart). */
    overlayPort?: number;
    /** UDP port for audio stream packets (default 4050); 0 turns the receiver off. */
    audioPort?: number;
}

/** The "playback" cloud-managed settings group — the part of PlaybackSettings
 *  that isn't its own group (volume / viewer control). */
export type PlaybackGroupSettings = Pick<PlaybackSettings, 'audioSyncAdjust' | 'backgroundSequence' | 'jukebox'>;

/** Cloud-managed player settings as served by `getsettingsforplayer`: three
 *  groups, each paired with an epoch-ms `*_updated` stamp. A group/stamp pair
 *  is `undefined` when never set in the cloud. One-way (show-builder → player);
 *  the player adopts each group by per-group last-write-wins against a locally
 *  persisted stamp. */
export interface CloudPlayerSettings {
    playback_settings?: PlaybackGroupSettings;
    playback_settings_updated?: number;
    volume_control?: VolumeControlState;
    volume_control_updated?: number;
    viewer_control_state?: ViewerControlState;
    viewer_control_state_updated?: number;
    /** Show display name from `user_show_settings.show_name`. Surfaced in the
     *  player's status pane and as the title of the cloud-served Show Status. */
    show_name?: string;
}

/** Per-file identity for the layout files we have on disk. Lets the worker decide
 *  whether the cloud's manifest entry is newer than what we have, by both id and time. */
export interface LayoutFileMeta {
    file_id: string;
    file_time: number;
}

/** When the player streams live audio up to the cloud for browser listeners.
 *  `'auto'` streams only while the relay reports someone listening, `'always'`
 *  streams whenever the bridge is up (a diagnostic / experiment setting),
 *  `'never'` leaves the audio bridge closed. */
export type CloudAudioMode = 'auto' | 'always' | 'never';

/** Persisted-in-show-folder cloud configuration. Empty strings mean "not configured / cleared". */
export interface CloudConfig {
    cloudServiceUrl: string;
    playerIdToken: string;
    /**
     * Who owns this show folder's layout. `'xlights'` (or absent) = the user manages
     * `xlights_rgbeffects.xml` / `xlights_networks.xml` themselves; the cloud worker
     * does not touch them. `'cloud'` = the worker downloads layout from the cloud and
     * writes those files into the folder root.
     */
    layoutSource?: 'xlights' | 'cloud';
    /** Whether the cloud worker should be active. Default true. False keeps the
     *  configured URL/token but suspends polling and downloads — the user can
     *  flip back without re-entering anything. */
    cloudEnabled?: boolean;
    /** Whether the player accepts remote control from the cloud. Default true.
     *  Sync, registration, and status reporting are unaffected. */
    cloudRemoteControlEnabled?: boolean;
    /** Live-audio streaming policy for the cloud bridge. Absent defaults to `'auto'`. */
    cloudAudioMode?: CloudAudioMode;
    /** When the worker is enabled, how aggressively it polls content. `'always'`
     *  polls on the configured cadence. `'scheduled'` polls only when current
     *  local time is inside any window in `cloudPollSchedule`. Registration
     *  heartbeat polling is unaffected — it always runs when enabled. Absent
     *  defaults to `'always'`. */
    cloudPollMode?: 'always' | 'scheduled';
    /** Whitelist windows for content polling under `'scheduled'` mode.
     *  Overlapping windows just merge into a longer "on" period. */
    cloudPollSchedule?: CloudPollScheduleEntry[];
    /** Per-folder polling cadence overrides. Absent fields fall back to worker
     *  defaults (which are demo-aggressive — production should set these). */
    cloudPollIntervals?: {
        registrationMs?: number;
        manifestMs?: number;
    };
    /** Last-known cloud file_id/file_time for each layout file we've successfully
     *  downloaded. Drives staleness checks so we skip redundant downloads. */
    layoutMeta?: {
        zip?: LayoutFileMeta;
        rgbeffects?: LayoutFileMeta;
        networks?: LayoutFileMeta;
        lastFetchedAt?: number;
    };
}

/** In-memory cloud connectivity status owned by node main. Pushed; never persisted. */
export interface CloudStatus {
    /** True if the cloud confirms this player ID is registered to a user. */
    playerIdIsRegistered: boolean;
    /** Reported by the cloud during the registration check. */
    cloudVersion?: string;
    /** Epoch ms of the last poll reply (success or graceful error). */
    lastCheckedAt?: number;
    /** Last error string from the polling loop. Cleared on the next success. */
    lastError?: string;
    /** Base URL of the elected home player server, when one is bound this
     *  session. UIs building the cloud control URL should prefer this and
     *  fall back to the configured cloud service URL. */
    homeServerUrl?: string;
    /** Why no home server is bound while registered, worded for the user. */
    homeServerIssue?: string;
}

/// Auto-update (software update) types — shared by Electron IPC, LAN WS, and cloud.

export type AutoUpdateStatus =
    | { state: 'checking' }
    | { state: 'available'; version: string; releaseDate: string; releaseNotes?: string }
    | { state: 'not-available'; version: string }
    | { state: 'downloading'; percent: number; bytesPerSecond: number; transferred: number; total: number }
    | { state: 'downloaded'; version: string }
    | { state: 'error'; message: string };

/** 'auto-check': check at startup + idle pre-download, renderer shows a reminder.
 *  'manual': no unsolicited checks; everything goes through the settings UI. */
export type AutoUpdateMode = 'auto-check' | 'manual';

/** Persisted auto-update settings plus the running app version (electron-store, machine-wide). */
export interface AutoUpdateSettings {
    mode: AutoUpdateMode;
    currentVersion: string;
    skippedVersions: string[];
}

/** One GitHub release, as shown in the manual-mode version picker. */
export interface ReleaseInfo {
    /** Semver without the leading 'v', e.g. '0.6.5'. */
    version: string;
    /** Git tag, e.g. 'v0.6.5' — the handle passed in an updateToVersion command. */
    tag: string;
    publishedAt: string;
    prerelease: boolean;
    releaseNotes?: string;
}

/** Verbs any update UI can send the player. Modeled on `ControllerCommand`: fire
 *  and forget over every transport; results and progress come back through the
 *  pushed `AutoUpdateOpsState`. New verbs add a variant here plus a case in
 *  main's `dispatchUpdateCommand`. */
export type UpdateCommand =
    | { type: 'setUpdateMode'; mode: AutoUpdateMode }
    | { type: 'skipVersion'; version: string }
    | { type: 'clearSkippedVersions' }
    | { type: 'checkNow' }
    | { type: 'downloadNow' }
    // Without `force`, main defers to install-on-quit when a schedule is active
    // (the deferral shows up as `installArmedOnQuit` in the pushed state). The
    // UI confirms with the user before re-sending with `force: true`.
    | { type: 'installNow'; force?: boolean }
    | { type: 'installOnQuit' }
    // Populates `releases` in the pushed state (manual-mode version picker).
    | { type: 'listReleases' }
    // Download a specific release — downgrades and prereleases included.
    // Manual mode only; an explicit pick bypasses the skip list.
    | { type: 'updateToVersion'; tag: string };

/** One atomic auto-update snapshot, pushed to all UIs (Electron push channel,
 *  LAN WS broadcast, cloud bridge) whenever anything changes. */
export interface AutoUpdateOpsState {
    settings: AutoUpdateSettings;
    status: AutoUpdateStatus | null;
    /** Set after a listReleases command; newest first. */
    releases?: ReleaseInfo[];
    /** Last listReleases failure; cleared on the next success. */
    releasesError?: string;
    /** True once the user chose install-on-quit, or an unforced installNow was
     *  deferred by an active schedule. */
    installArmedOnQuit: boolean;
}

/// Player full state & websocket sync
export type FullPlayerState = {
    showFolder?: string;
    sequences?: SequenceRecord[];
    playlists?: PlaylistRecord[];
    schedule?: ScheduledPlaylist[];
    cStatus?: PlayerCStatusContent;
    pStatus?: PlayerPStatusContent;
    nStatus?: PlayerNStatusContent;
    playbackSettings?: PlaybackSettings;
    playbackStatistics?: PlaybackStatistics;
    versions?: EZPlayerVersions;
    cloudConfig?: CloudConfig;
    cloudStatus?: CloudStatus;
    /** Shared network-controller discovery/status/action operations + known
     *  controllers. One atomic snapshot so late-joining clients get it all. */
    controllerops?: ControllerOpsState;
    /** Which password-gated remote-access tiles this player offers. */
    remoteAccess?: RemoteAccessAvailability;
    /** Software-update settings/status/releases. One atomic snapshot. */
    autoUpdateOps?: AutoUpdateOpsState;
    /** Physical audio outputs on the player machine, as seen by its desktop renderer. */
    audioOutputDevices?: AudioDevice[];
    /** App-global (machine-wide) settings: diagnostics consent, start at sign-in. */
    appSettings?: AppSettingsState;
    /** Owner viewer-activity summary (requests / votes / audience), computed by
     *  the player from events pulled off its player_server. */
    viewerStats?: ViewerStatsSummary;
    /** Extra link tiles for the Settings screen (--settings-link). */
    settingsLinks?: SettingsLink[];
    /** Installed player apps and their instances, with supervisor state. */
    apps?: AppsState;
    /** The latest status snapshot each app instance published. */
    appStatuses?: AppStatuses;
};

// -- player apps ---------------------------------------------------------------
// Third-party programs that run next to the player: the player installs them into
// the show folder, starts them, serves their pages, stores their data and routes
// events to them. See doc/design/player-apps.md in the private repo.

export type AppRuntime = 'node' | 'python3' | 'binary';

/** An input an app instance accepts from the show (buttons, sensors), declared in its manifest. */
export interface AppInputDecl {
    name: string;
    /** `event` is a press; `value` is a level or open/closed; `text` is a string; `object` is structured value. */
    kind: 'event' | 'value' | 'text' | 'object';
    min?: number;
    max?: number;
}

/** A static directory inside the package, or the instance's own HTTP server on its assigned port. */
export type AppPageSource = string | { proxy: true };

/** `ezapp.json` at the root of an app package. */
export interface AppManifest {
    /** Lower-case id, also the package directory name. */
    id: string;
    name: string;
    version: string;
    description?: string;
    /** An emoji or a short string shown with the name. */
    icon?: string;
    runtime: AppRuntime;
    /** Arguments after the runtime; for `binary`, the first is the executable. */
    start: string[];
    /** The page visitors open. */
    page?: AppPageSource;
    /** The show owner's settings page. */
    config?: AppPageSource;
    inputs?: AppInputDecl[];
    /** process.platform values; absent means all. */
    platforms?: string[];
    /** The event rate the app needs; the player's defaults otherwise. The owner can still override per instance. */
    events?: AppEventRate;
}

/** Event rate limits, as an app asks for them or an owner sets them. */
export interface AppEventRate {
    /** Events per minute across every sender (default 600, at most 6000). */
    perMinute?: number;
    /** Sustained events per second from one phone (default 10, at most 60). */
    perClientPerSecond?: number;
}

export interface InstalledApp {
    id: string;
    /** Absolute package directory. */
    dir: string;
    manifest?: AppManifest;
    /** Why the manifest could not be used, when it could not. */
    error?: string;
    /** Where it came from, when the installer recorded it; `update` fetches from here again. */
    source?: AppInstallSource;
    installedAt?: number;
}

/**
 * Who can reach an instance while it runs. `public` is listed on the show page and served through the
 * cloud; `unlisted` is served through the cloud but not listed; `local` is the home network only.
 */
export type AppExposure = 'public' | 'unlisted' | 'local';

/** One configured instance of an app, as stored in `.ezplayer/apps.json`. */
export interface AppInstanceRecord {
    name: string;
    appId: string;
    /** The owner's intent: run whenever the schedule allows. A temporary start or stop does not change it. */
    enabled: boolean;
    /** Default `public`. */
    exposure?: AppExposure;
    /** Overrides the apps default schedule when present; empty means always available. */
    schedule?: CloudPollScheduleEntry[];
    /** Shown to visitors; defaults to the app's name. */
    title?: string;
    /** Shown to visitors under the title, typically where to go to play; defaults to the app's own. */
    description?: string;
    /** Events per minute this instance accepts in total (default 600). */
    eventsPerMinute?: number;
}

export type AppInstanceState = 'disabled' | 'unavailable' | 'starting' | 'running' | 'stopped' | 'failed' | 'missing';

export interface AppStartupReport {
    /** The runtime executable that was used, when one was found. */
    runtime?: string;
    runtimeVersion?: string;
    port?: number;
    startedAt?: number;
    firstStatusAt?: number;
    lastExit?: string;
    /** The most recent lines the process wrote. */
    logTail: string[];
}

export interface AppInstanceStatus extends AppInstanceRecord {
    state: AppInstanceState;
    /** Whether the schedule allows it right now. */
    available: boolean;
    /**
     * A temporary start or stop against what `enabled` and the schedule say. Not saved: it ends when
     * the player restarts or when the schedule next changes what the instance should be doing.
     */
    override?: 'start' | 'stop';
    pid?: number;
    restarts: number;
    report: AppStartupReport;
}

/**
 * How much an instance has been used, as the player counts it; apps report nothing. Kept per show
 * in `.ezplayer/apps-usage.json`, and kept for instances that were removed, so an app's total stands.
 */
export interface AppUsage {
    /** Inputs it posted to other apps. */
    sent: number;
    appId: string;
    /** Times the process was started, by the player or again after it died. */
    runs: number;
    /** Time the process was up, ms. */
    runMs: number;
    /** Time it held an overlay or audio lease, ms: when it was putting something into the show. */
    activeMs: number;
    /** Requests visitors made for its pages, plus the events they sent. */
    requests: number;
    /** Events visitors sent that the player accepted; counted within `requests` too. */
    events: number;
    firstRunAt?: number;
    lastRunAt?: number;
    lastActiveAt?: number;
}

/** Visitor requests the web server counted for an instance since it last reported them. */
export interface AppTraffic {
    /** Inputs the instance itself posted to `/api/ezp/inputs`. */
    sent: number;
    requests: number;
    events: number;
}

/** Routes a named show input to an instance input. */
export interface AppInputMapping {
    source: string;
    name: string;
    instance: string;
    input: string;
}

/** A show input the player has heard recently, mapped or not, for the Apps card to offer. */
/** What a show input post carried: nothing, an on/off, a number, a string or a structured value. */
export type AppInputShape = 'none' | 'boolean' | 'number' | 'text' | 'object';

/** Who posted an input: a running instance, known by its app token, or else the address it came from. */
export interface AppInputSender {
    instance?: string;
    title?: string;
    address?: string;
}

export interface AppRecentInput {
    source: string;
    name: string;
    count: number;
    /** Epoch ms of the last post. */
    lastAt: number;
    /** How many instances the last post reached; 0 means no mapping row matched it. */
    delivered: number;
    /** What the last post carried, so the Apps card offers it only to inputs that take that. */
    shape: AppInputShape;
    /** A short rendering of the last value, for the owner to recognize the sender. */
    lastValue?: string;
    sender?: AppInputSender;
}

/** What the owner wants every app to assume unless its own settings say otherwise. */
export interface AppDefaults {
    /** Frames per second for overlays; 20 and 40 line up with most sequences. */
    fps: number;
    /** Minutes without visitor activity before an app gives the display back; 0 means never. */
    idleMinutes: number;
}

export const APP_DEFAULTS: AppDefaults = { fps: 20, idleMinutes: 15 };

export interface AppsState {
    apps: InstalledApp[];
    instances: AppInstanceStatus[];
    /** Empty means always available. */
    defaultSchedule: CloudPollScheduleEntry[];
    defaults: AppDefaults;
    /** Where python3 was found, or what the owner set. */
    pythonPath?: string;
    /** Pythons found on this computer by `findPython`, for the owner to pick from. */
    pythonCandidates?: { path: string; version: string }[];
    inputMappings: AppInputMapping[];
    /** Inputs posted lately, newest first; only the server answering `GET /api/ezp/apps` fills it. */
    recentInputs?: AppRecentInput[];
    /** Usage counted by the player, by instance name. */
    usage?: Record<string, AppUsage>;
    /** The last install or command error, for the Apps card. */
    lastError?: string;
    /** Whether bundled example apps are available to install. */
    hasExamples?: boolean;
    /** Apps that could be installed, as last listed by `catalog`; the examples are always known. */
    catalog?: AppCatalogEntry[];
}

/** An app a source offers, before it is installed. */
export interface AppCatalogEntry {
    id: string;
    name: string;
    version: string;
    description?: string;
    icon?: string;
    runtime: AppRuntime;
    /** What to pass to `install` with `only: [id]` to get it. */
    source: AppInstallSource;
}

export interface AppStatusSnapshot {
    seq: number;
    at: number;
    state: unknown;
}

export type AppStatuses = Record<string, AppStatusSnapshot>;

/** One event delivered to an app instance. */
export interface AppEvent {
    id: number;
    ts: number;
    /** `cloud`, `lan`, `card`, `input:<source>`, or `player` for presence events the player adds. */
    source: string;
    /** Who sent it: the page's client id, or the caller's address. */
    client: string;
    data: unknown;
}

/** A visitor page the player has heard from lately, as `GET /api/ezp/apps/:name/clients` lists them. */
export interface AppClientPresence {
    client: string;
    /** `lan` or `cloud`: where the page reaches the player from. */
    source: string;
    firstSeen: number;
    lastSeen: number;
}

/**
 * `url` is a `.tar.gz` link or a GitHub repository page; `contrib` is the contrib repository, its
 * `main` branch unless another is named; `examples` are the apps bundled with the player.
 */
export type AppInstallSource =
    | { kind: 'folder'; path: string }
    | { kind: 'url'; url: string }
    | { kind: 'contrib'; branch?: string }
    | { kind: 'examples' };

/** Verbs the Apps settings card sends. */
export type AppsCommand =
    | { op: 'rescan' }
    /** Install every app the source holds, or with `only` just those ids. Running instances are stopped first. */
    | { op: 'install'; source: AppInstallSource; only?: string[] }
    /** List what a source offers without installing; the answer lands in the state's `catalog`. */
    | { op: 'catalog'; source: AppInstallSource }
    /** Stop its instances, fetch the package again from its recorded source, start them again. */
    | { op: 'update'; appId: string }
    | { op: 'uninstall'; appId: string }
    /** Uninstall every package. Instances stay listed, marked missing. */
    | { op: 'uninstallAll' }
    /** `name` is the URL-safe instance name; `title` is what people see and may have caps and spaces. */
    | { op: 'createInstance'; name: string; appId: string; title?: string }
    | { op: 'findPython' }
    | { op: 'removeInstance'; name: string; keepData?: boolean }
    | { op: 'removeAllInstances'; keepData?: boolean }
    /** `schedule: null` goes back to the apps default; `[]` means always. */
    | {
          op: 'setInstance';
          name: string;
          patch: Partial<Omit<AppInstanceRecord, 'name' | 'appId' | 'schedule'>> & {
              schedule?: CloudPollScheduleEntry[] | null;
          };
      }
    /** Run now, or stop now, without changing `enabled`: a temporary override until the schedule next changes things. */
    | { op: 'start'; name: string }
    | { op: 'stop'; name: string }
    | { op: 'restart'; name: string }
    | { op: 'setDefaultSchedule'; schedule: CloudPollScheduleEntry[] }
    | { op: 'setDefaults'; defaults: Partial<AppDefaults> }
    | { op: 'setPythonPath'; path: string }
    | { op: 'setInputMappings'; mappings: AppInputMapping[] }
    /** Forget every usage count. */
    | { op: 'resetUsage' };

/**
 * Whether the player is offering each password-gated remote-access feature.
 */
export interface RemoteAccessAvailability {
    /** Remote terminal. */
    shell: boolean;
    /** Show-folder files. */
    files: boolean;
}

/** A link tile on the Settings screen, from a --settings-link launch flag. */
export interface SettingsLink {
    label: string;
    /** Absolute http(s) URL, or a path resolved against the page the UI was loaded from. */
    url: string;
    /** Icon name; the UI falls back to a generic link icon for names it does not know. */
    icon: string;
}

/** What a support bundle holds; each level adds to the one before. */
export const SUPPORT_BUNDLE_LEVELS = ['logs', 'setup', 'layout'] as const;
export type SupportBundleLevel = (typeof SUPPORT_BUNDLE_LEVELS)[number];

export function isSupportBundleLevel(v: unknown): v is SupportBundleLevel {
    return (SUPPORT_BUNDLE_LEVELS as readonly unknown[]).includes(v);
}

/** Machine-wide diagnostics/crash-report consent. `uploadEnabled` defaults
 *  on (opt-out); `includePlayerId` defaults off (opt-in) since it ties a
 *  report to a specific installation. */
export interface DiagnosticsConsent {
    uploadEnabled: boolean;
    includePlayerId: boolean;
}

/** OS login item ("start EZPlayer at sign-in") on the player machine. */
export interface LoginItemState {
    /** 'ok' when configurable; otherwise why not. */
    availability: 'ok' | 'unsupported-platform' | 'dev-mode';
    openAtLogin: boolean;
}

/** When the desktop player keeps the machine from sleeping. 'always' (the
 *  default) holds it the whole time the app runs, so later shows and remote
 *  requests still find it awake; 'playing' only during playback. Display sleep
 *  is never blocked. */
export type PreventSleepMode = 'always' | 'playing' | 'never';

/** App-global settings that live outside the show folder (electron-store / OS).
 *  Pushed to every UI as one snapshot; changed via `AppSettingsCommand`. */
export interface AppSettingsState {
    diagnostics: DiagnosticsConsent;
    loginItem: LoginItemState;
    preventSleep: PreventSleepMode;
}

export type AppSettingsCommand =
    | { type: 'setDiagnosticsConsent'; patch: Partial<DiagnosticsConsent> }
    | { type: 'setOpenAtLogin'; openAtLogin: boolean }
    | { type: 'setPreventSleep'; mode: PreventSleepMode };

export type PlayerWebSocketSnapshot = {
    type: 'snapshot';
    v: { [K in keyof FullPlayerState]: number };
    data: Partial<FullPlayerState>;
};

export type PlayerWebSocketPing = {
    type: 'ping';
    now: number;
};

export type PlayerWebSocketKick = {
    type: 'kick';
    reason: string;
};

/** Emitted by the cloud bridge (never by the player itself) to tell viewers
 *  whether the player↔cloud bridge socket is currently up. Cloud sends one
 *  on viewer connect with the current state, and one to all viewers each
 *  time the player WS connects or disconnects at the bridge. */
export type PlayerWebSocketBridgeStatus = {
    type: 'bridgeStatus';
    playerConnected: boolean;
};

export type PlayerWebSocketMessage =
    PlayerWebSocketSnapshot | PlayerWebSocketPing | PlayerWebSocketKick | PlayerWebSocketBridgeStatus;

/** HTTP-over-WS proxy: lazy fetch of binary/large artifacts (thumbnails,
 *  3D meshes, layout XML caches) over a dedicated WS that's separate from
 *  the status WS so big payloads don't head-of-line block snapshots/pings.
 *
 *  Cloud-endpoint authenticates the upgrade then is a near-transparent
 *  pipe — it reads `reqId` to route player→viewer responses, but doesn't
 *  inspect status/headers/body. v1 sends the full body in one envelope;
 *  chunked variants (`httpProxyChunk` + `httpProxyEnd`) can be added later
 *  without breaking this shape since they're a separate `type`. */
export type HttpProxyRequest = {
    type: 'httpProxyRequest';
    reqId: string;
    method: 'GET';
    /** Path on the player's local Koa, e.g. `/api/getimage/:id`. */
    path: string;
    query?: Record<string, string>;
};

export type HttpProxyResponse = {
    type: 'httpProxyResponse';
    reqId: string;
    status: number;
    headers?: Record<string, string>;
    /** Base64-encoded body. permessage-deflate on the proxy WS recovers
     *  most of the 33% base64 overhead for text/JSON; PNG/JPG stays as-is.
     *  Empty string / omitted for status-only responses (204, redirects)
     *  *and* for chunked responses — body data then arrives via subsequent
     *  `httpProxyChunk` messages. */
    bodyBase64?: string;
    /** When true, body data follows in `httpProxyChunk` messages with the
     *  same `reqId`, terminated by one with `end: true`. Used when a single
     *  WS frame would be too large (multi-MB OBJ files, big XML caches). */
    chunked?: boolean;
};

export type HttpProxyChunk = {
    type: 'httpProxyChunk';
    reqId: string;
    /** 0-based sequence within this reqId's chunk stream. */
    seq: number;
    /** Base64-encoded chunk body. */
    bodyBase64: string;
    /** When true, this is the final chunk; no more arrive for this reqId. */
    end?: boolean;
};

/** Verbs the renderer can ask the player's cloud worker (or the cloud app's local
 *  cloud-state manager) to perform. Modeled on `EZPlayerCommand`: a discriminated
 *  union dispatched through one umbrella API (`issueCloudCommand`) instead of a
 *  separate IPC/RPC/WS plumb per verb. New commands add a variant here plus a case
 *  in main's `dispatchCloudCommand` (and, on cloud-app surfaces, a case in
 *  `CloudDataStorageAPI.issueCloudCommand`). */
export type CloudCommand =
    | { type: 'syncNow' } // immediate manifest + content sync
    | { type: 'fetchLayoutNow' } // immediate layout download
    | { type: 'uploadLayoutNow' } // immediate layout upload
    | { type: 'pollNow' } // immediate registration heartbeat
    | { type: 'setPlayerIdToken'; token: string } // persist + reconfigure
    | { type: 'rotatePlayerToken' } // mint new token, move cloud registration, adopt locally
    | { type: 'setCloudServiceUrl'; url: string } // persist + reconfigure
    | { type: 'setLayoutSource'; mode: 'xlights' | 'cloud' } // persist mode flip
    | { type: 'setCloudEnabled'; enabled: boolean } // pause/resume cloud activity
    | { type: 'setCloudRemoteControlEnabled'; enabled: boolean } // allow/refuse cloud remote control
    | { type: 'setCloudAudioMode'; mode: CloudAudioMode } // when to stream live audio to the cloud
    | { type: 'scanMediaRights' } // fingerprint local media (media folder + show folder) and submit proof of ownership
    | {
          /** Update polling configuration. Any field that's omitted is preserved (so
           *  callers can change one knob without re-sending the others). To clear the
           *  schedule explicitly, pass an empty array — `undefined` preserves it. */
          type: 'setCloudPolling';
          mode?: 'always' | 'scheduled';
          schedule?: CloudPollScheduleEntry[];
          intervals?: { registrationMs?: number; manifestMs?: number };
      }
    // Cloud-initiated controller op (discovery/status/action). Same command
    // shape as LAN, so a cloud viewer can trigger a scan on the player's networks.
    | { type: 'controllerCommand'; command: ControllerCommand };

// `playerCommand` / `settings` / `updatePlaylists` / `updateSchedule` mirror
// the LAN-side HTTP endpoints over the WS so cloud viewers (no HTTP route
// to the player) can drive playback and edits too.
export type PlayerClientWebSocketMessage =
    | { type: 'pong'; now: number }
    | { type: 'subscribe'; keys: (keyof FullPlayerState)[] }
    | { type: 'cloudCommand'; cmd: CloudCommand }
    | { type: 'playerCommand'; cmd: EZPlayerCommand }
    | { type: 'settings'; settings: PlaybackSettings }
    | { type: 'updatePlaylists'; data: PlaylistRecord[] }
    | { type: 'updateSchedule'; data: ScheduledPlaylist[] }
    // Drive controller discovery/status/actions over the LAN WS (same shape the
    // HTTP /api/ezp endpoints and cloud commands use — one command, any transport).
    | { type: 'controllerCommand'; command: ControllerCommand }
    // Software-update verbs. Fire and forget; results flow back via the
    // broadcast `autoUpdateOps` state.
    | { type: 'updateCommand'; cmd: UpdateCommand }
    // App-global settings verbs. Fire and forget; results flow back via the
    // broadcast `appSettings` state.
    | { type: 'appSettingsCommand'; cmd: AppSettingsCommand };

/// Cloud check-in (lightweight heartbeat + command pickup)

/** Bridge-lifecycle commands the cloud emits in the checkin response.
 *  Distinct from `CloudCommand` (those ride the WS once a bridge exists). */
export type OutOfBandCommand =
    | {
          type: 'openCloudWS';
          /** Optional override URL. Omitted in v1; player synthesizes from
           *  its own cloudUrl since cloud-side host detection is unreliable
           *  behind ingress. Reserved for future shard routing. */
          wsUrl?: string;
          /** Parallel WS for HTTP-over-WS proxy traffic (lazy fetches of
           *  thumbnails, layout XML, 3D files). Same auth boundary as wsUrl;
           *  player synthesizes alongside wsUrl for the same reason. */
          proxyWsUrl?: string;
          /** Parallel WS for live-audio push (player→cloud→listener). Lets
           *  the player push each chunk the moment it's produced instead of
           *  waiting for a poll, and keeps audio frames off the status WS
           *  where they'd head-of-line block snapshots. */
          audioWsUrl?: string;
          sessionId: string;
          ttlSeconds: number;
      }
    | {
          type: 'closeCloudWS';
          /** Absent → close any current bridge. */
          sessionId?: string;
      }
    | {
          /** The cloud has no live viewer-control state for this player's
           *  show (e.g. it restarted). Tells the player to forget its vc/*
           *  dedup and re-push a full snapshot so the viewer page recovers
           *  without waiting for the next song/schedule change. */
          type: 'vcResync';
      };

/** POST /api/player/checkin/:token body — all fields optional (empty body is
 *  a valid command-poll). Present fields update last_* timestamps and feed
 *  the show-builder Players pane. */
export interface PlayerCheckinRequest {
    now?: number;
    currentlyPlaying?: string;
    lastLayoutSync?: number;
    lastContentSync?: number;
    contentSummary?: {
        n_sequences?: number;
        n_playlists?: number;
        n_schedules?: number;
    };
    halted?: boolean;
    lastError?: string;
    /** The player's current registration-poll interval (ms). The Players pane
     *  uses ~2× this as the "live" cutoff — beyond that it shows "unknown".
     *  Optional; consumers fall back to a 60s default. */
    pollIntervalMs?: number;
    /** Player app version, e.g. "0.7.0-dev.6". */
    appVersion?: string;
    /** Player platform and CPU, e.g. "win32 x64". */
    appArch?: string;
}

export interface PlayerCheckinResponse {
    registered: boolean;
    commands?: OutOfBandCommand[];
}

/** One candidate the cloud presents to a player at startup-time home-server
 *  election. The player measures RTT to each candidate's `/healthz`, then
 *  picks one and reports it back via `electHomeServer`. */
export interface CandidateServerSummary {
    /** Stable opaque key — what the player reports back when electing. */
    key: string;
    /** Public URL to use for `/healthz` probes and (once elected) for
     *  cloud-bridge WS connections. No trailing slash. */
    url: string;
    /** Coarse region tag. The cloud may pre-filter the list down to one
     *  region if the user has a preferred region pinned. */
    region: string;
    /** 0..1 load score. Higher = busier. Selectors should avoid >= 0.95
     *  servers unless every candidate is over that threshold. */
    load_hint: number;
    /** How long since the cloud last heard from this server, in seconds.
     *  Lower = fresher. The cloud only returns servers within its registry
     *  prune window, so this is bounded. */
    last_seen_ago_secs: number;
}

/** Response shape for `GET /api/player/candidateServers/:player_token`. */
export interface CandidateServersResponse {
    /** Currently bound key on this player's row, if any. If this is still
     *  in `candidates`, the player should keep it unless it's drained or
     *  the player has just become unreachable from it. */
    current_key?: string;
    candidates: CandidateServerSummary[];
}

/** POST body for `/api/player/electHomeServer/:player_token`. */
export interface ElectHomeServerRequest {
    /** A `key` from a recent `candidateServers` response. */
    key: string;
}

/** Response shape for `POST /api/player/electHomeServer/:player_token`. */
export interface ElectHomeServerResponse {
    ok: true;
    /** The public URL the cloud has on file for the chosen key — same one
     *  the player just probed, returned for confirmation. */
    url: string;
}

/// Layout Edit

export interface JSONEditChoice {
    title: string;
    value?: string;
    choices?: JSONEditChoice[];
}

export interface JSONEditProp {
    value: string;
    choices: JSONEditChoice[];
}

export interface JSONEditHeader {
    title: string;
    key: string;
    fieldActiveWhenAllOf?: {
        anyOf: {
            key: string;
            equals?: string;
            notEquals?: string;
        }[];
    }[];

    fieldType: 'choice' | 'checkbox' | 'text' | undefined;

    allowsNone: boolean;
}

export interface JSONEditItem {
    name: string;
    values: {
        [key: string]: {
            defvalue: string;
            required: boolean;
            choiceid?: string;
        };
    };
}

export type JSONEditState = {
    [name: string]: { enabled: boolean; values: { [key: string]: string } };
};

export interface JSONEditSheet {
    headers: JSONEditHeader[];
    items: JSONEditItem[];
    choices: { [choiceid: string]: JSONEditChoice[] };
    selections: JSONEditState;
}
