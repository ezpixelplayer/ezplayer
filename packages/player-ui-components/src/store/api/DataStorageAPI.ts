import type {
    SequenceRecord,
    PlaylistRecord,
    ScheduledPlaylist,
    CombinedPlayerStatus,
    CloudCommand,
    ControllerCommand,
    UpdateCommand,
    EZPlayerCommand,
    ViewerControlResyncResult,
    PlaybackSettings,
    BatchImportSummary,
    AppSettingsCommand,
    SongCheckRequest,
    SongCheckWarning,
} from '@ezplayer/ezplayer-core';

import { AppDispatch } from '../..';

import { v4 as uuidv4 } from 'uuid';

export interface UserLoginBody {
    username: string;
    password: string;
    returnToken: boolean;
}
export interface UserRegisterBody {
    firstName: string;
    lastName: string;
    nickName: string;
    email: string;
    password: string;
    status?: string;
    message?: string;
}
export interface CloudFileUpload {
    fileId: string;
    fileTime: string;
    post: {
        url: string;
        fields: Record<string, string>;
    };
}

export interface CloudFileDownload {
    file_id: string;
    file_time: string;
}

export interface DownloadFileResponse {
    sequences: DownloadFile[];
}

export interface DownloadFile {
    id: string;
    user_id: string;
    vseq_id: string;
    title: string;
    artist: string;
    duration_ms?: number; // ms
    fseq: CloudFileDownload;
    audio?: CloudFileDownload;
    xsqz?: CloudFileDownload;
    pvid?: CloudFileDownload;
    srcseq?: CloudFileDownload;
    srcseq_policy?: 'never' | 'always' | 'conditional';
    thumb?: string; // URL
}

export interface CloudFileUploadResponse {
    rec: { file_id: string; file_time: string };
}

export interface CloudLayoutFileUpload {
    rgb_file_id: string;
    rgb_file_time: string;
    net_file_id: string;
    net_file_time: string;
}

export interface CloudFileDownloadResponse {
    fileName: string;
    url: string;
}

export function getOrInitializePlayerId(): string {
    const cpid = localStorage.getItem('playerId');
    if (cpid && cpid.length > 1) return cpid;
    const pid = uuidv4();
    localStorage.setItem('playerId', pid);
    return pid;
}

export function setOrGeneratePlayerIdToken(token?: string | null) {
    const newtoken = token || uuidv4();
    localStorage.setItem('playerId', newtoken);
    return newtoken;
}

/**
 * Player-side surface for the cloud/local backing store: connectivity, registration,
 * sequence/playlist/schedule sync, status, and player commands.
 */
export interface DataStorageAPI {
    // Set up for data connectivity
    connect(dispatch: AppDispatch): Promise<void>;
    disconnect(): Promise<void>;

    /** This fetches the master cloud storage list */
    getCloudSequences: () => Promise<SequenceRecord[]>;

    /** This stores the master cloud storage list (if available) */
    postCloudSequences: (data: SequenceRecord[]) => Promise<SequenceRecord[]>;

    getCloudPlaylists: () => Promise<PlaylistRecord[]>;

    postCloudPlaylists: (data: PlaylistRecord[]) => Promise<PlaylistRecord[]>;

    getCloudSchedule: () => Promise<ScheduledPlaylist[]>;

    postCloudSchedule: (data: ScheduledPlaylist[]) => Promise<ScheduledPlaylist[]>;

    getCloudStatus(): Promise<CombinedPlayerStatus>;

    // There is such thing as posting cloud status, but not from the UI...

    /** Single umbrella for player-cloud-worker commands. New verbs add a `CloudCommand`
     *  union variant + a case in main's `dispatchCloudCommand`; no per-verb plumbing. */
    issueCloudCommand: (cmd: CloudCommand) => Promise<void>;

    /** Single umbrella for controller ops (discovery / status / action). Fire and
     *  forget: progress + results arrive via the pushed `controllerops` state. */
    issueControllerCommand: (command: ControllerCommand) => Promise<void>;

    /** Single umbrella for software-update verbs. Fire and forget: results and
     *  progress arrive via the pushed `autoUpdateOps` state. */
    issueUpdateCommand?: (cmd: UpdateCommand) => Promise<void>;

    /** App-global settings verbs (diagnostics consent, start at sign-in). Fire and
     *  forget: the new state arrives via the pushed `appSettings` state. */
    issueAppSettingsCommand?: (cmd: AppSettingsCommand) => Promise<void>;

    issuePlayerCommand: (req: EZPlayerCommand) => Promise<boolean>;

    /** Re-push the Remote Falcon song list and report what Remote Falcon said.
     *  Absent on backends with no direct line to the player worker — the
     *  caller falls back to the fire-and-forget command. */
    resyncViewerControl?: () => Promise<ViewerControlResyncResult>;
    setPlayerSettings: (req: PlaybackSettings) => Promise<boolean>;

    /** Upload a file's bytes into the player's show folder (web/LAN backends
     *  with the file-management API). Absent on backends where files are
     *  already local (Electron renderer uses native dialogs + paths). */
    uploadShowFile?: (
        fileName: string,
        data: Blob,
        onProgress?: (loaded: number, total: number) => void,
    ) => Promise<void>;

    /** List file names already in the player's show folder, by logical
     *  directory (sequences | music | images), or the read-only `media`
     *  listing of the media folder. Same availability as uploadShowFile. */
    listShowFiles?: (dir: string) => Promise<string[]>;

    /** Server-side audio/metadata autodetect for an fseq already in the show
     *  folder (matching audio file, tag title/artist, extracted cover art). */
    autodetectShowSequence?: (fseqName: string) => Promise<{
        audioFile?: string;
        imageFile?: string;
        detectedTitle?: string;
        detectedArtist?: string;
        durationSecs?: number;
    }>;

    /** Layout and duration warnings for a song: a saved one by id, with any
     *  newly chosen show-folder files overriding its own. */
    checkSongFiles?: (req: SongCheckRequest) => Promise<SongCheckWarning[]>;

    /** Tag metadata (title/artist/extracted cover art) for an audio file
     *  already in the show folder. */
    extractShowAudioMetadata?: (audioName: string) => Promise<{
        title?: string;
        artist?: string;
        imageFile?: string;
    }>;

    /** Bulk-import `.fseq` files already in the show folder (web/LAN).
     *  `companionAudioNames` = audio uploaded in the same selection (colocated
     *  equivalent). `allowExistingAudio: true` (existing-files import) instead
     *  lets any show-folder audio match — root or subdirectory, exact name. */
    batchImportShowSequences?: (
        fseqNames: string[],
        companionAudioNames?: string[],
        allowExistingAudio?: boolean,
    ) => Promise<BatchImportSummary>;

    /** LAN bulk import: upload companions + fseqs and import in one HTTP request.
     *  `importFseqNames`, when given, is the exact set of show-folder FSEQs to
     *  import afterwards; an empty list stores the files without adding songs.
     *  When omitted, every uploaded FSEQ is imported. */
    batchUploadImportShowSequences?: (
        files: Array<{ name: string; data: Blob }>,
        companionAudioNames?: string[],
        importFseqNames?: string[],
        onProgress?: (loaded: number, total: number) => void,
    ) => Promise<BatchImportSummary>;
}
