import type { LayoutManifest } from '@ezplayer/epp';
import type { OverlayCommand, OverlayResult } from './overlaytypes';
import type { TestTweakCommand, TestTweakResult } from './testtweak';
import type { AudioCommand, AudioResult } from './audiotypes';
import {
    GetNodeResult,
    type ImageInfo,
    type LayoutGroupInfo,
    type ModelGroupInfo,
    type MhFixtureInfo,
    type ViewpointsResult,
} from 'xllayoutcalcs';
export type { ImageInfo, LayoutGroupInfo, MhFixtureInfo, ViewpointsResult };
import type { RPCRequest, RPCResponse } from './rpctypes';
import type {
    AudioChunk,
    SequenceRecord,
    PlaylistRecord,
    ScheduledPlaylist,
    PlaybackStatistics,
    PlayerPStatusContent,
    PlaybackItemOrder,
    PlayerCStatusContent,
    PlayerNStatusContent,
    EZPlayerCommand,
    ViewerControlResyncResult,
    VcDropReason,
    PlaybackSettings,
    KnownController,
} from '@ezplayer/ezplayer-core';

export interface PlaybackWorkerData {
    name: string;
    logFile: string;
}

// TODO CRAZ Replace with better interfaces
export interface QueueEntry {
    cmdseq: number;
    seqid: string;
    fseqpath: string;
    audiopath: string;
}

// Layout-level settings from the xLights <settings> element
export interface LayoutSettings {
    backgroundImage?: string; // Show-folder-relative path to background image
    backgroundBrightness?: number; // 0-100 brightness for the background image
    previewWidth?: number; // Layout preview canvas width in pixels
    previewHeight?: number; // Layout preview canvas height in pixels
    /** xLights "Fill": stretch the background to the preview. Off keeps the image aspect. */
    scaleImage?: boolean;
    /** xLights LayoutMode3D: true = 3D layout, false = 2D, absent = unspecified. */
    layoutMode3D?: boolean;
    layoutGroups?: LayoutGroupInfo[];
    /** Model groups as listed in the layout; a preview also shows the members of its groups. */
    modelGroups?: ModelGroupInfo[];
    viewpoints?: ViewpointsResult;
    /** The xLights Ruler view object, when the layout has one: what a world unit measures. */
    ruler?: LayoutRuler;
}

/** A ruler drawn in the layout: a known real length between two world points. */
export interface LayoutRuler {
    name: string;
    /** xLights unit code: 0 m, 1 cm, 2 mm, 3 yd, 4 ft, 5 in. */
    units: number;
    unitName: string;
    /** The ruler's real length, in its unit. */
    length: number;
    from: [number, number, number];
    to: [number, number, number];
    /** The same length in world units. */
    worldLength: number;
    /** What everyone wants from it. */
    unitsPerMeter: number;
}

// View objects (meshes like house models, images) from XML
export interface ViewObject {
    name: string;
    displayAs: string;
    objFile?: string; // Path to OBJ file (for DisplayAs="Mesh")
    imageFile?: string; // Path to image file (for DisplayAs="Image")
    transparency?: number; // 0-100, where 0=opaque, 100=fully transparent
    worldPosX: number;
    worldPosY: number;
    worldPosZ: number;
    scaleX: number;
    scaleY: number;
    scaleZ: number;
    rotateX: number;
    rotateY: number;
    rotateZ: number;
    brightness?: number;
    active?: boolean;
    // Channel mapping (used for live tinting of HouseMesh and Image-model planes)
    startChannel?: number;
    channelsPerNode?: number;
    nodeCount?: number;
    modelName?: string;

    /** Set when this view object is actually an Image *model* — drives the
     *  live-tinted shader path in ImagePlane (off-brightness floor, custom
     *  tint, white-as-alpha). */
    imageInfo?: ImageInfo;
    /** Column-major 4×4 world transform from xllayoutcalcs.  When present,
     *  ImagePlane applies this directly and ignores the worldPos / scale /
     *  rotate fields above. */
    worldMatrix?: number[];
}

// Should something be in the RPC API?
// Yes, if you want to await it (like fetch a value)
// Not necessarily, otherwise

export type PlayWorkerRPCAPI = {
    add: (args: { a: number; b: number }) => number;
    fail: (args: { msg: string }) => void;
    stopPlayback: (args: Record<string, never>) => Promise<boolean> | boolean;
    /** Re-push the Remote Falcon song list and report what Remote Falcon said. */
    resyncViewerControl: (args: Record<string, never>) => Promise<ViewerControlResyncResult>;
    getModelCoordinates: (args: Record<string, never>) => Promise<Record<string, GetNodeResult>>;
    getModelCoordinates2D: (args: Record<string, never>) => Promise<Record<string, GetNodeResult>>;
    getFrameExportBuffer: () => Promise<SharedArrayBuffer | undefined>;
    /** Overlay lease operations (see overlaytypes.ts). */
    overlay: (cmd: OverlayCommand) => Promise<OverlayResult>;
    /** Test + Tweak operations (see testtweak.ts). */
    testTweak: (cmd: TestTweakCommand) => Promise<TestTweakResult>;
    /** Audio bus operations (see audiotypes.ts). */
    audio: (cmd: AudioCommand) => Promise<AudioResult>;
    /** The baked song order of a loaded item, for the detailed playback view. */
    getPlaybackItemOrder: (args: { key: string }) => Promise<PlaybackItemOrder | undefined>;
};

export type MainRPCAPI = {
    add: (args: { a: number; b: number }) => number;
    fail: (args: { msg: string }) => void;
};

export type PlayerCommand =
    | {
          type: 'schedupdate';
          showFolder: string;
          seqs: SequenceRecord[];
          pls: PlaylistRecord[];
          sched: ScheduledPlaylist[];
          forceRestart?: boolean;
      }
    | { type: 'frontendcmd'; cmd: EZPlayerCommand }
    | { type: 'settings'; settings: PlaybackSettings }
    | { type: 'interfaceschanged' }
    | { type: 'rpc'; rpc: RPCRequest }
    | { type: 'rpc-response'; response: RPCResponse }
    // The player's cloud identity, pushed from the main process so the
    // playback worker can drive the EZPlayer viewer-control poller (which
    // authenticates with the player's cloud creds, not an in-settings token).
    | {
          type: 'cloudidentity';
          cloudUrl: string;
          playerIdToken: string;
          /** Home live-tier URL — when set, ezvc HTTP pushes target it
           *  instead of `cloudUrl`. */
          liveUrl?: string;
      }
    /** Cloud lost our viewer-control state (it restarted) — re-arm the ezvc
     *  poller for a full re-push. Forwarded from `cloudpollparent` on a
     *  `vcResync` out-of-band command. */
    | { type: 'vcResync' };

export type WorkerToMainMessage =
    | { type: 'ready' }
    | {
          type: 'audioChunk';
          chunk: AudioChunk;
          /** Gain for the web/cloud listener ring and the legacy single output. */
          volumeSF: number;
          /** Linear gain per output key (`DEFAULT_VOLUME_TARGET_ID` or
           *  `AudioOutputConfig.id`), mute applied. */
          outputGains?: Record<string, number>;
          /** Volume of the bus named by `chunk.bus`, 0-1, mute applied. */
          busGain?: number;
      }
    | { type: 'pixelbuffer'; buffer: SharedArrayBuffer | undefined }
    /** The canonical frame pool and the layout that explains it (see epp FramePool / Layout). */
    | { type: 'pixelpool'; buffer: SharedArrayBuffer | undefined; manifest: LayoutManifest | undefined }
    | { type: 'done' }
    | { type: 'error'; message: string }
    /** An uncaught exception or unhandled rejection the worker survived; main reports it. */
    | { type: 'uncaught'; what: 'uncaughtException' | 'unhandledRejection'; message: string; stack?: string }
    | { type: 'stats'; stats: PlaybackStatistics }
    | { type: 'cstatus'; status: PlayerCStatusContent }
    | { type: 'nstatus'; status: PlayerNStatusContent }
    | { type: 'viewerPick'; source: 'remote-falcon' | 'jukebox'; songId: string; title?: string }
    | {
          type: 'viewerPickDropped';
          source: 'remote-falcon' | 'viewer';
          songId: string;
          title?: string;
          reason: VcDropReason;
          /** `recent`: songs started since this one last did. */
          songsAgo?: number;
      }
    | { type: 'pstatus'; status: PlayerPStatusContent }
    | {
          type: 'modelCoordinates';
          coords3D: Record<string, GetNodeResult>;
          coords2D: Record<string, GetNodeResult>;
          viewObjects?: Array<ViewObject>;
          layoutSettings?: LayoutSettings;
          movingHeads?: Array<MhFixtureInfo>;
          /** xLights controllers parsed from the same layout load — the "known"
           *  side of the controller reconciliation grid. */
          controllers?: KnownController[];
      }
    /** The known controllers again, after a wiring override changed their upload intent. */
    | { type: 'knownControllers'; controllers: KnownController[] }
    | { type: 'audiobuffer'; buffer: SharedArrayBuffer }
    | { type: 'rpc'; rpc: RPCRequest }
    | { type: 'rpc-response'; response: RPCResponse };
