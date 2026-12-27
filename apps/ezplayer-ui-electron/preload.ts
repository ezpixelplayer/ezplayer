import type {
    AudioChunk,
    AudioDevice,
    AutoUpdateOpsState,
    UpdateCommand,
    AppSettingsCommand,
    AppSettingsState,
    CloudConfig,
    CloudStatus,
    EZPElectronAPI,
    FileSelectOptions,
    EZPlayerCommand,
    ViewerControlResyncResult,
    PlaybackSettings,
    CloudCommand,
    ControllerCommand,
    ControllerOpsState,
    RemoteAccessAvailability,
    ViewerStatsSummary,
} from '@ezplayer/ezplayer-core';

import type {
    CombinedPlayerStatus,
    PlaylistRecord,
    ScheduledPlaylist,
    SequenceRecord,
    PlaybackStatistics,
    PlayerCStatusContent,
    PlayerNStatusContent,
    PlayerPStatusContent,
} from '@ezplayer/ezplayer-core';

import type { BatchImportProgress } from '@ezplayer/ezplayer-core';
import type { IpcRendererEvent } from 'electron';

export interface M2RIPC<Payload> {
    reqid: number;
    req: Payload;
}

const { contextBridge, ipcRenderer } = require('electron');

const launchArgs: string[] = Array.isArray(process.argv) ? process.argv : [];
const shouldShowWelcomeOnLaunch = launchArgs.includes('--show-welcome=true');

// Main's hang check: a renderer whose main thread is stuck stops answering.
// The answer says whether the page is hidden (covered or minimised): a hidden
// page is throttled by the browser, so its silence is not a hang.
ipcRenderer.on('ezp:ping', (_event: IpcRendererEvent, seq: number) =>
    ipcRenderer.send('ezp:pong', seq, document.visibilityState),
);
document.addEventListener('visibilitychange', () => ipcRenderer.send('ezp:pong', -1, document.visibilityState));

contextBridge.exposeInMainWorld('electronAPI', {
    shouldShowWelcomeOnLaunch: () => shouldShowWelcomeOnLaunch,
    selectFiles: (options?: FileSelectOptions) => ipcRenderer.invoke('dialog:openFile', options),
    autoDetectSongFilesFromFseq: (fseqPath: string) => ipcRenderer.invoke('ipcAutoDetectSongFilesFromFseq', fseqPath),
    extractAudioTagMetadata: (audioPath: string) => ipcRenderer.invoke('ipcExtractAudioTagMetadata', audioPath),
    checkSongFiles: (req: { id?: string; fseq?: string; audio?: string }) =>
        ipcRenderer.invoke('ipcCheckSongFiles', req),
    batchImportSequences: (fseqPaths: string[]) => ipcRenderer.invoke('ipcBatchImportSequences', fseqPaths),
    batchImportSequencesFromFolder: (folderPath: string) =>
        ipcRenderer.invoke('ipcBatchImportSequencesFromFolder', folderPath),
    onBatchImportProgress: (callback: (p: BatchImportProgress) => void) => {
        ipcRenderer.on('update:batchImportProgress', (_event: IpcRendererEvent, p: BatchImportProgress) => {
            callback(p);
        });
    },

    selectDirectory: (options?: Omit<FileSelectOptions, 'types'>) =>
        ipcRenderer.invoke('dialog:openDirectory', options),

    requestChooseShowFolder: async (): Promise<string> => {
        return await ipcRenderer.invoke('ipcUIChooseShowFolder');
    },
    /** Cloud-managed-folder picker. Picks any writable folder, locks it, loads it.
     *  - Fresh folder: seeds `.ezplayer/cloud-config.json` with `layoutSource: 'cloud'`.
     *  - Already has `.ezplayer/cloud-config.json`: opens as-is (`existingInstall: true`),
     *    no reseed, layoutSource is whatever the existing config says.
     *  - Folder is empty `string` if the user cancelled. */
    requestChooseCloudShowFolder: async (): Promise<{ folder: string; existingInstall: boolean }> => {
        return await ipcRenderer.invoke('ipcUIChooseCloudShowFolder');
    },
    getWelcomeShowCloud: async (): Promise<boolean> => {
        return await ipcRenderer.invoke('ipcGetWelcomeShowCloud');
    },
    validateShowDirectory: async (
        showDirectory?: string,
    ): Promise<{ valid: boolean; missingFiles: string[]; inaccessibleFiles: string[]; error?: string }> => {
        return await ipcRenderer.invoke('ipcValidateShowDirectory', showDirectory);
    },

    openExternal: (url: string) => ipcRenderer.invoke('open-external-url', url),

    getVersions: () => ipcRenderer.invoke('getVersions'),

    writeFile: async (filename: string, content: string): Promise<string> => {
        return ipcRenderer.invoke('write-file', filename, content);
    },
    readFile: async (filename: string): Promise<string> => {
        return ipcRenderer.invoke('read-file', filename);
    },

    connect() {
        return ipcRenderer.invoke('ipcUIConnect');
    },
    disconnect() {
        return ipcRenderer.invoke('ipcUIDisconnect');
    },

    getSequences() {
        return ipcRenderer.invoke('ipcGetCloudSequences');
    },
    putSequences(recs: SequenceRecord[]) {
        return ipcRenderer.invoke('ipcPutCloudSequences', recs);
    },
    getPlaylists() {
        return ipcRenderer.invoke('ipcGetCloudPlaylists');
    },
    putPlaylists(recs: PlaylistRecord[]) {
        return ipcRenderer.invoke('ipcPutCloudPlaylists', recs);
    },
    getSchedule() {
        return ipcRenderer.invoke('ipcGetCloudSchedule');
    },
    putSchedule(recs: ScheduledPlaylist[]) {
        return ipcRenderer.invoke('ipcPutCloudSchedule', recs);
    },
    getCombinedStatus() {
        return ipcRenderer.invoke('ipcGetCloudStatus');
    },
    getServerStatus() {
        return ipcRenderer.invoke('ipcGetServerStatus');
    },
    immediatePlayerCommand(cmd: EZPlayerCommand): Promise<boolean> {
        return ipcRenderer.invoke('ipcImmediatePlayCommand', cmd);
    },
    resyncViewerControl(): Promise<ViewerControlResyncResult> {
        return ipcRenderer.invoke('ipcResyncViewerControl');
    },
    setPlaybackSettings(s: PlaybackSettings): Promise<boolean> {
        return ipcRenderer.invoke('ipcSetPlaybackSettings', s);
    },

    getCloudConfig(): Promise<CloudConfig> {
        return ipcRenderer.invoke('ipcGetCloudConfig');
    },
    cloudCommand(cmd: CloudCommand): Promise<void> {
        return ipcRenderer.invoke('ipcCloudCommand', cmd);
    },
    appSettingsCommand(cmd: AppSettingsCommand): Promise<void> {
        return ipcRenderer.invoke('ipcAppSettingsCommand', cmd);
    },
    onAppSettingsUpdated: (callback: (state: AppSettingsState) => void) => {
        ipcRenderer.on('update:appsettings', (_event: IpcRendererEvent, state: AppSettingsState) => {
            callback(state);
        });
    },
    reportRendererError(message: string, stack?: string): Promise<void> {
        return ipcRenderer.invoke('ipcReportRendererError', message, stack);
    },
    rendererReady(): void {
        ipcRenderer.send('ezp:renderer-ready');
    },
    setZoomFactor(factor: number): Promise<void> {
        return ipcRenderer.invoke('ipcSetZoomFactor', factor);
    },
    onCloudConfigUpdated: (callback: (data: CloudConfig) => void) => {
        ipcRenderer.on('update:cloudConfig', (_event: IpcRendererEvent, data: CloudConfig) => {
            callback(data);
        });
    },
    getCloudStatus(): Promise<CloudStatus> {
        return ipcRenderer.invoke('ipcGetCloudConnStatus');
    },
    onCloudStatusUpdated: (callback: (data: CloudStatus) => void) => {
        ipcRenderer.on('update:cloudStatus', (_event: IpcRendererEvent, data: CloudStatus) => {
            callback(data);
        });
    },
    controllerCommand(command: ControllerCommand): Promise<void> {
        return ipcRenderer.invoke('ipcControllerCommand', command);
    },
    onControllerOpsUpdated: (callback: (data: ControllerOpsState) => void) => {
        ipcRenderer.on('update:controllerops', (_event: IpcRendererEvent, data: ControllerOpsState) => {
            callback(data);
        });
    },
    onRemoteAccessUpdated: (callback: (state: RemoteAccessAvailability) => void) => {
        ipcRenderer.on('update:remoteaccess', (_event: IpcRendererEvent, state: RemoteAccessAvailability) => {
            callback(state);
        });
    },
    onViewerStatsUpdated: (callback: (summary: ViewerStatsSummary) => void) => {
        ipcRenderer.on('update:viewerStats', (_event: IpcRendererEvent, summary: ViewerStatsSummary) => {
            callback(summary);
        });
    },
    reportAudioOutputDevices: (devices: AudioDevice[]) => {
        ipcRenderer.send('ipcAudioOutputDevices', devices);
    },

    onShowFolderUpdated: (callback: (data: string) => void) => {
        ipcRenderer.on('update:showFolder', (_event: IpcRendererEvent, data: string) => {
            callback(data);
        });
    },
    onSequencesUpdated: (callback: (data: SequenceRecord[]) => void) => {
        ipcRenderer.on('update:sequences', (_event: IpcRendererEvent, data: SequenceRecord[]) => {
            callback(data);
        });
    },
    onPlaylistsUpdated: (callback: (data: PlaylistRecord[]) => void) => {
        ipcRenderer.on('update:playlist', (_event: IpcRendererEvent, data: PlaylistRecord[]) => {
            callback(data);
        });
    },
    onScheduleUpdated: (callback: (data: ScheduledPlaylist[]) => void) => {
        ipcRenderer.on('update:schedule', (_event: IpcRendererEvent, data: ScheduledPlaylist[]) => {
            callback(data);
        });
    },
    onStatusUpdated: (callback: (data: CombinedPlayerStatus) => void) => {
        ipcRenderer.on('update:combinedstatus', (_event: IpcRendererEvent, data: CombinedPlayerStatus) => {
            callback(data);
        });
    },
    onPlaybackSettingsUpdated: (callback: (data: PlaybackSettings) => void) => {
        ipcRenderer.on('update:playbacksettings', (_event: IpcRendererEvent, data: PlaybackSettings) => {
            callback(data);
        });
    },
    ipcRequestAudioDevices: (callback: () => Promise<AudioDevice[]>) => {
        ipcRenderer.on('audio:get-devices', async (_event: IpcRendererEvent, req: M2RIPC<void>) => {
            const devices = await callback();
            const respch = `audio:get-devices-response#${req.reqid}`;
            ipcRenderer.send(respch, devices);
        });
    },

    onAudioChunk: (callback: (data: AudioChunk) => void) => {
        ipcRenderer.on('audio:chunk', (_event: IpcRendererEvent, data: AudioChunk) => {
            callback(data);
        });
    },
    onStatsUpdated: (callback: (data: PlaybackStatistics) => void) => {
        ipcRenderer.on('playback:stats', (_event: IpcRendererEvent, data: PlaybackStatistics) => {
            callback(data);
        });
    },
    onCStatusUpdated: (callback: (data: PlayerCStatusContent) => void) => {
        ipcRenderer.on('playback:cstatus', (_event: IpcRendererEvent, data: PlayerCStatusContent) => {
            callback(data);
        });
    },
    onNStatusUpdated: (callback: (data: PlayerNStatusContent) => void) => {
        ipcRenderer.on('playback:nstatus', (_event: IpcRendererEvent, data: PlayerNStatusContent) => {
            callback(data);
        });
    },
    onPStatusUpdated: (callback: (data: PlayerPStatusContent) => void) => {
        ipcRenderer.on('playback:pstatus', (_event: IpcRendererEvent, data: PlayerPStatusContent) => {
            callback(data);
        });
    },

    // Auto-update
    updateCommand: (cmd: UpdateCommand) => ipcRenderer.invoke('autoupdate:command', cmd),
    getAutoUpdateOps: () => ipcRenderer.invoke('autoupdate:get-ops'),
    onAutoUpdateOpsUpdated: (callback: (state: AutoUpdateOpsState) => void) => {
        ipcRenderer.on('update:autoupdate-ops', (_event: IpcRendererEvent, state: AutoUpdateOpsState) => {
            callback(state);
        });
    },
} satisfies EZPElectronAPI);
