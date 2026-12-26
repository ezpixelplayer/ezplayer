import type {
    CloudPollScheduleEntry,
    ControllerRefreshMode,
    PortSettingsManagement,
    ViewerControlBackend,
    ViewerControlScheduleList,
    RepeatMatch,
} from '@ezplayer/ezplayer-core';
import { controllerRefreshSettingsFor, COLOR_TEMPERATURE_NEUTRAL_K } from '@ezplayer/ezplayer-core';
import { removeAudioBus, removeAudioListener, upsertAudioBus } from '@ezplayer/ezplayer-core';
import type { AudioBusConfig, AudioBusOutput } from '@ezplayer/ezplayer-core';
import { createAsyncThunk, createSlice, PayloadAction } from '@reduxjs/toolkit';
import {
    AudioOutputConfig,
    PlaybackSettings,
    ViewerControlScheduleEntry,
    VolumeControlState,
    VolumeScheduleEntry,
    BrightnessScheduleEntry,
    VirtualMatrixOutput,
    withViewerControlBackends,
} from '@ezplayer/ezplayer-core';
import { DataStorageAPI } from '../api/DataStorageAPI';
import { RootState } from '../Store';

function newAudioOutputId(): string {
    return `aout-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function newScheduleEntryId(): string {
    return Math.random().toString(36).slice(2, 11);
}

function defaultVolumeControl(): VolumeControlState {
    return { defaultVolume: 100, schedule: [] };
}

/** Replace the entry with the same id, keeping its place (and so its priority). */
function replaceEntry<T extends { id: string }>(list: T[] | undefined, entry: T): void {
    const i = (list ?? []).findIndex((e) => e.id === entry.id);
    if (list && i >= 0) list[i] = entry;
}

/** Move an entry by `delta` places; later entries take priority. */
function moveEntry<T extends { id: string }>(list: T[] | undefined, entryId: string, delta: number): void {
    if (!list) return;
    const from = list.findIndex((e) => e.id === entryId);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= list.length) return;
    const [entry] = list.splice(from, 1);
    list.splice(to, 0, entry);
}

function normalizeAudioOutputs(list: AudioOutputConfig[] | undefined): AudioOutputConfig[] | undefined {
    if (!list || list.length === 0) return undefined;
    return list.map((o) => ({
        id: o.id || newAudioOutputId(),
        deviceId: o.deviceId ?? '',
        label: o.label ?? '',
        groupId: o.groupId,
        volumeControl: {
            defaultVolume: o.volumeControl?.defaultVolume ?? 100,
            schedule: o.volumeControl?.schedule ?? [],
        },
    }));
}

/**
 * Playback settings slice — durable, user-editable settings (audio sync, jukebox
 * filters, viewer-control schedule, volume schedule). Carved out of the runtime
 * slice so the high-cadence status pushes there don't re-render components
 * watching settings.
 */
export interface PlaybackSettingsState {
    settings: PlaybackSettings;
    settingsSaving: boolean;
    error?: string;
}

const DEFAULT_JUKEBOX_EXCLUDED_TAGS = ['nojukebox'];
const DEFAULT_TEST_SEQUENCE_TAGS = ['test'];

function normalizeTagList(tags: unknown, fallback: string[] = []): string[] {
    if (!Array.isArray(tags)) return fallback;
    const normalized = tags.map((t) => (typeof t === 'string' ? t.trim().toLowerCase() : '')).filter(Boolean);
    return Array.from(new Set(normalized));
}

function normalizePlaybackSettings(input: PlaybackSettings): PlaybackSettings {
    const jukebox = input?.jukebox ?? {};
    const excludedNormalized = normalizeTagList(jukebox.excludedTags, []);
    const includedNormalized = normalizeTagList(jukebox.includedTags, []);
    // Deep-default sub-objects: a whole-object `??` only fires when the parent
    // is null/undefined, so `viewerControl: { enabled: true }` with `schedule`
    // missing slips through and crashes downstream `.schedule.length` reads.
    // Spread defaults first, then input, then explicitly re-default arrays.
    return {
        ...input,
        audioSyncAdjust: input.audioSyncAdjust ?? 0,
        backgroundSequence: input.backgroundSequence ?? 'overlay',
        viewerControl: {
            ...input.viewerControl,
            enabled: input.viewerControl?.enabled ?? false,
            type: input.viewerControl?.type ?? 'disabled',
            // Older files have only `type`; derive the backend set from it.
            backends:
                input.viewerControl?.backends ??
                (input.viewerControl?.type === 'remote-falcon' || input.viewerControl?.type === 'ezplayer'
                    ? [input.viewerControl.type]
                    : []),
            schedule: input.viewerControl?.schedule ?? [],
            remoteFalconSchedule: input.viewerControl?.remoteFalconSchedule ?? [],
        },
        volumeControl: {
            ...input.volumeControl,
            defaultVolume: input.volumeControl?.defaultVolume ?? 100,
            schedule: input.volumeControl?.schedule ?? [],
        },
        brightnessControl: {
            ...input.brightnessControl,
            defaultBrightness: input.brightnessControl?.defaultBrightness ?? 100,
            schedule: input.brightnessControl?.schedule ?? [],
        },
        jukebox: {
            excludedTags: Array.from(new Set([...DEFAULT_JUKEBOX_EXCLUDED_TAGS, ...excludedNormalized])),
            includedTags: includedNormalized,
        },
        testSequenceTags: normalizeTagList(input.testSequenceTags, DEFAULT_TEST_SEQUENCE_TAGS),
        audioOutputs: normalizeAudioOutputs(input.audioOutputs),
    };
}

export const initialPlaybackSettingsState: PlaybackSettingsState = {
    settingsSaving: false,
    error: undefined,
    settings: normalizePlaybackSettings({
        audioSyncAdjust: 0,
        backgroundSequence: 'overlay',
        viewerControl: {
            enabled: false,
            type: 'disabled',
            remoteFalconToken: undefined,
            schedule: [],
        },
        volumeControl: {
            defaultVolume: 100,
            schedule: [],
        },
        jukebox: {
            excludedTags: DEFAULT_JUKEBOX_EXCLUDED_TAGS,
            includedTags: [],
        },
        testSequenceTags: DEFAULT_TEST_SEQUENCE_TAGS,
    }),
};

export const savePlayerSettings = createAsyncThunk<void, void, { state: unknown; extra: DataStorageAPI }>(
    'playbackSettings/savePlayerSettings',
    async (_arg, { getState, extra }) => {
        const state = getState() as RootState;
        const settings: PlaybackSettings = state.playbackSettings.settings;
        await extra.setPlayerSettings(settings);
    },
);

const playbackSettingsSlice = createSlice({
    name: 'playbackSettings',
    initialState: initialPlaybackSettingsState,
    reducers: {
        hydratePlaybackSettings(state, action: PayloadAction<PlaybackSettings>) {
            state.settings = normalizePlaybackSettings(action.payload);
        },
        setAudioSyncAdjust(state, action: PayloadAction<number>) {
            state.settings.audioSyncAdjust = action.payload;
        },
        setBackgroundSequence(state, action: PayloadAction<'overlay' | 'underlay'>) {
            state.settings.backgroundSequence = action.payload;
        },

        // Jukebox management
        setJukeboxExcludedTags(state, action: PayloadAction<string[]>) {
            state.settings.jukebox = state.settings.jukebox ?? {};
            const next = normalizeTagList(action.payload, []);
            state.settings.jukebox.excludedTags = Array.from(new Set([...DEFAULT_JUKEBOX_EXCLUDED_TAGS, ...next]));
        },
        setJukeboxIncludedTags(state, action: PayloadAction<string[]>) {
            state.settings.jukebox = state.settings.jukebox ?? {};
            state.settings.jukebox.includedTags = normalizeTagList(action.payload, []);
        },

        setTestSequenceTags(state, action: PayloadAction<string[]>) {
            state.settings.testSequenceTags = normalizeTagList(action.payload, []);
        },

        // Viewer control
        setViewerControlEnabled(state, action: PayloadAction<boolean>) {
            state.settings.viewerControl.enabled = action.payload;
            if (!action.payload) {
                state.settings.viewerControl.type = 'disabled';
                state.settings.viewerControl.backends = [];
            }
        },
        /** Single-backend setter for callers that choose one type; `backends` follows. */
        setViewerControlType(state, action: PayloadAction<'disabled' | 'remote-falcon' | 'ezplayer'>) {
            state.settings.viewerControl = withViewerControlBackends(
                state.settings.viewerControl,
                action.payload === 'disabled' ? [] : [action.payload],
            );
        },
        /** The set of backends to run; `type` and `enabled` follow (built-in is primary). */
        setViewerControlBackends(state, action: PayloadAction<ViewerControlBackend[]>) {
            state.settings.viewerControl = withViewerControlBackends(state.settings.viewerControl, action.payload);
        },
        setRemoteFalconToken(state, action: PayloadAction<string>) {
            state.settings.viewerControl.remoteFalconToken = action.payload;
        },
        setMinSongsBetweenRepeats(state, action: PayloadAction<number>) {
            state.settings.viewerControl.minSongsBetweenRepeats = action.payload;
        },
        setRepeatForgetHours(state, action: PayloadAction<number>) {
            state.settings.viewerControl.repeatForgetHours = action.payload;
        },
        setRepeatMatch(state, action: PayloadAction<RepeatMatch>) {
            state.settings.viewerControl.repeatMatch = action.payload;
        },
        /** Turning it on with no Remote Falcon schedule yet starts from a copy of the main one. */
        setSeparateRemoteFalconSchedule(state, action: PayloadAction<boolean>) {
            const vc = state.settings.viewerControl;
            vc.separateRemoteFalconSchedule = action.payload;
            if (action.payload && !vc.remoteFalconSchedule?.length) {
                vc.remoteFalconSchedule = (vc.schedule ?? []).map((e) => ({ ...e, id: newScheduleEntryId() }));
            }
        },
        addViewerControlScheduleEntry(
            state,
            action: PayloadAction<{ list: ViewerControlScheduleList; entry: ViewerControlScheduleEntry }>,
        ) {
            (state.settings.viewerControl[action.payload.list] ??= []).push(action.payload.entry);
        },
        removeViewerControlScheduleEntry(
            state,
            action: PayloadAction<{ list: ViewerControlScheduleList; entryId: string }>,
        ) {
            const { list, entryId } = action.payload;
            state.settings.viewerControl[list] = (state.settings.viewerControl[list] ?? []).filter(
                (e) => e.id !== entryId,
            );
        },
        updateViewerControlScheduleEntry(
            state,
            action: PayloadAction<{ list: ViewerControlScheduleList; entry: ViewerControlScheduleEntry }>,
        ) {
            replaceEntry(state.settings.viewerControl[action.payload.list], action.payload.entry);
        },
        moveViewerControlScheduleEntry(
            state,
            action: PayloadAction<{ list: ViewerControlScheduleList; entryId: string; delta: number }>,
        ) {
            const { list, entryId, delta } = action.payload;
            moveEntry(state.settings.viewerControl[list], entryId, delta);
        },

        setSendIdleBlackFrames(state, action: PayloadAction<boolean>) {
            state.settings.sendIdleBlackFrames = action.payload;
        },
        setDefaultFps(state, action: PayloadAction<number>) {
            state.settings.defaultFps = action.payload;
        },

        // Virtual matrix outputs (machine-local)
        addVirtualMatrixOutput(state, action: PayloadAction<VirtualMatrixOutput>) {
            (state.settings.virtualMatrixOutputs ??= []).push(action.payload);
        },
        updateVirtualMatrixOutput(state, action: PayloadAction<{ id: string; patch: Partial<VirtualMatrixOutput> }>) {
            const o = (state.settings.virtualMatrixOutputs ?? []).find((x) => x.id === action.payload.id);
            if (o) Object.assign(o, action.payload.patch);
        },
        removeVirtualMatrixOutput(state, action: PayloadAction<string>) {
            const next = (state.settings.virtualMatrixOutputs ?? []).filter((o) => o.id !== action.payload);
            state.settings.virtualMatrixOutputs = next.length > 0 ? next : undefined;
        },

        setControllerRefresh(state, action: PayloadAction<ControllerRefreshMode>) {
            state.settings.controllerRefresh = controllerRefreshSettingsFor(action.payload);
        },

        setManagePortSettings(state, action: PayloadAction<PortSettingsManagement>) {
            if (action.payload === 'controller') delete state.settings.managePortSettings;
            else state.settings.managePortSettings = action.payload;
        },

        setNormalizeNewSongs(state, action: PayloadAction<boolean>) {
            state.settings.normalizeNewSongs = action.payload;
        },

        // Sync output (FPP MultiSync master; future timecode strategies join here)
        setMultisyncEnabled(state, action: PayloadAction<boolean>) {
            const sync = (state.settings.sync ??= {});
            (sync.multisync ??= { enabled: false, remotes: [] }).enabled = action.payload;
        },
        setMultisyncMode(state, action: PayloadAction<'auto' | 'on' | 'off'>) {
            const sync = (state.settings.sync ??= {});
            const ms = (sync.multisync ??= { enabled: false, remotes: [] });
            ms.mode = action.payload;
            // `enabled` is kept in step for anything still reading the old
            // flag; under `auto` the player works it out from who there is.
            ms.enabled = action.payload !== 'off';
        },
        setMultisyncRemotes(state, action: PayloadAction<string[]>) {
            const sync = (state.settings.sync ??= {});
            (sync.multisync ??= { enabled: false, remotes: [] }).remotes = action.payload;
        },
        setMultisyncPort(state, action: PayloadAction<number | undefined>) {
            const sync = (state.settings.sync ??= {});
            (sync.multisync ??= { enabled: false, remotes: [] }).port = action.payload;
        },
        setMultisyncMulticastAddress(state, action: PayloadAction<string | undefined>) {
            const sync = (state.settings.sync ??= {});
            (sync.multisync ??= { enabled: false, remotes: [] }).multicastAddress = action.payload || undefined;
        },
        setMultisyncMediaSync(state, action: PayloadAction<boolean>) {
            const sync = (state.settings.sync ??= {});
            (sync.multisync ??= { enabled: false, remotes: [] }).mediaSync = action.payload;
        },

        // Content distribution — whether and when the player sends this show's
        // sequences and media to the devices that hold their own copy.
        setContentDistributionMode(state, action: PayloadAction<'off' | 'scheduled' | 'always'>) {
            (state.settings.contentDistribution ??= {}).mode = action.payload;
        },
        setContentDistributionSchedule(state, action: PayloadAction<CloudPollScheduleEntry[]>) {
            (state.settings.contentDistribution ??= {}).schedule = action.payload;
        },
        setContentDistributionPollMinutes(state, action: PayloadAction<number | undefined>) {
            (state.settings.contentDistribution ??= {}).pollMinutes = action.payload;
        },
        setContentDistributionFollowSongAdds(state, action: PayloadAction<boolean>) {
            (state.settings.contentDistribution ??= {}).followSongAdds = action.payload;
        },
        setContentDistributionPlaylistName(state, action: PayloadAction<string | undefined>) {
            (state.settings.contentDistribution ??= {}).playlistName = action.payload;
        },

        // Advanced diagnostic overrides
        setAdvancedDdpPort(state, action: PayloadAction<number | undefined>) {
            (state.settings.advanced ??= {}).ddpPort = action.payload;
        },
        setAdvancedSendSlotFraction(state, action: PayloadAction<number | undefined>) {
            (state.settings.advanced ??= {}).sendSlotFraction = action.payload;
        },

        setMediaFolder(state, action: PayloadAction<string | undefined>) {
            const next = action.payload?.trim();
            state.settings.mediaFolder = next || undefined;
        },

        // Volume control
        setDefaultVolume(state, action: PayloadAction<number>) {
            state.settings.volumeControl.defaultVolume = action.payload;
        },
        addVolumeScheduleEntry(state, action: PayloadAction<VolumeScheduleEntry>) {
            (state.settings.volumeControl.schedule ??= []).push(action.payload);
        },
        removeVolumeScheduleEntry(state, action: PayloadAction<string>) {
            state.settings.volumeControl.schedule = (state.settings.volumeControl.schedule ?? []).filter(
                (e) => e.id !== action.payload,
            );
        },
        updateVolumeScheduleEntry(state, action: PayloadAction<VolumeScheduleEntry>) {
            replaceEntry(state.settings.volumeControl.schedule, action.payload);
        },
        moveVolumeScheduleEntry(state, action: PayloadAction<{ entryId: string; delta: number }>) {
            moveEntry(state.settings.volumeControl.schedule, action.payload.entryId, action.payload.delta);
        },

        // Brightness control (output brightness and color temperature)
        setDefaultBrightness(state, action: PayloadAction<number>) {
            (state.settings.brightnessControl ??= { defaultBrightness: 100, schedule: [] }).defaultBrightness =
                action.payload;
        },
        /** Kelvin; neutral (6500) is stored as absent. */
        setDefaultColorTemperature(state, action: PayloadAction<number>) {
            const control = (state.settings.brightnessControl ??= { defaultBrightness: 100, schedule: [] });
            if (action.payload === COLOR_TEMPERATURE_NEUTRAL_K) delete control.defaultColorTemperature;
            else control.defaultColorTemperature = action.payload;
        },
        addBrightnessScheduleEntry(state, action: PayloadAction<BrightnessScheduleEntry>) {
            const control = (state.settings.brightnessControl ??= { defaultBrightness: 100, schedule: [] });
            (control.schedule ??= []).push(action.payload);
        },
        removeBrightnessScheduleEntry(state, action: PayloadAction<string>) {
            const control = state.settings.brightnessControl;
            if (control) control.schedule = (control.schedule ?? []).filter((e) => e.id !== action.payload);
        },
        updateBrightnessScheduleEntry(state, action: PayloadAction<BrightnessScheduleEntry>) {
            replaceEntry(state.settings.brightnessControl?.schedule, action.payload);
        },
        moveBrightnessScheduleEntry(state, action: PayloadAction<{ entryId: string; delta: number }>) {
            moveEntry(state.settings.brightnessControl?.schedule, action.payload.entryId, action.payload.delta);
        },

        /** Desktop: true = system default output with `volumeControl`; false = `audioOutputs`. */
        setUseDefaultAudioOutput(state, action: PayloadAction<boolean>) {
            state.settings.useDefaultAudioOutput = action.payload ? undefined : false;
        },
        addAudioOutput(state, action: PayloadAction<Omit<AudioOutputConfig, 'id' | 'volumeControl'>>) {
            (state.settings.audioOutputs ??= []).push({
                ...action.payload,
                id: newAudioOutputId(),
                volumeControl: defaultVolumeControl(),
            });
        },
        removeAudioOutput(state, action: PayloadAction<string>) {
            const next = (state.settings.audioOutputs ?? []).filter((o) => o.id !== action.payload);
            state.settings.audioOutputs = next.length > 0 ? next : undefined;
        },
        /** Refresh stored identity after a re-match (deviceId changed, label edited). */
        setAudioOutputDevice(
            state,
            action: PayloadAction<{ id: string; deviceId: string; label: string; groupId?: string }>,
        ) {
            const entry = (state.settings.audioOutputs ?? []).find((o) => o.id === action.payload.id);
            if (!entry) return;
            entry.deviceId = action.payload.deviceId;
            entry.label = action.payload.label;
            entry.groupId = action.payload.groupId;
        },
        setAudioOutputVolume(state, action: PayloadAction<{ id: string; volume: number }>) {
            const entry = (state.settings.audioOutputs ?? []).find((o) => o.id === action.payload.id);
            if (entry) entry.volumeControl.defaultVolume = action.payload.volume;
        },
        addAudioOutputScheduleEntry(state, action: PayloadAction<{ id: string; entry: VolumeScheduleEntry }>) {
            const entry = (state.settings.audioOutputs ?? []).find((o) => o.id === action.payload.id);
            if (entry) (entry.volumeControl.schedule ??= []).push(action.payload.entry);
        },
        removeAudioOutputScheduleEntry(state, action: PayloadAction<{ id: string; entryId: string }>) {
            const entry = (state.settings.audioOutputs ?? []).find((o) => o.id === action.payload.id);
            if (!entry?.volumeControl.schedule) return;
            entry.volumeControl.schedule = entry.volumeControl.schedule.filter((e) => e.id !== action.payload.entryId);
        },
        updateAudioOutputScheduleEntry(state, action: PayloadAction<{ id: string; entry: VolumeScheduleEntry }>) {
            const output = (state.settings.audioOutputs ?? []).find((o) => o.id === action.payload.id);
            replaceEntry(output?.volumeControl.schedule, action.payload.entry);
        },
        moveAudioOutputScheduleEntry(state, action: PayloadAction<{ id: string; entryId: string; delta: number }>) {
            const output = (state.settings.audioOutputs ?? []).find((o) => o.id === action.payload.id);
            moveEntry(output?.volumeControl.schedule, action.payload.entryId, action.payload.delta);
        },

        /** Add an injected-audio bus, or change the fields given on an existing one. */
        upsertAudioBus(state, action: PayloadAction<AudioBusConfig>) {
            state.settings.audioBuses = upsertAudioBus(state.settings, action.payload).audioBuses;
        },
        /** Where a bus plays; an empty list sends it back to the show outputs. */
        setAudioBusOutputs(state, action: PayloadAction<{ name: string; outputs: AudioBusOutput[] }>) {
            const { name, outputs } = action.payload;
            if (!Array.isArray(state.settings.audioBuses)) state.settings.audioBuses = [];
            const list = state.settings.audioBuses;
            let bus = list.find((b) => b.name === name);
            if (!bus) list.push((bus = { name }));
            bus.outputs = outputs.length > 0 ? outputs : undefined;
        },
        removeAudioBus(state, action: PayloadAction<string>) {
            state.settings.audioBuses = removeAudioBus(state.settings, action.payload).audioBuses;
        },
        /** The listeners a bus is sent to, by name. */
        setAudioBusListeners(state, action: PayloadAction<{ name: string; listeners: string[] }>) {
            const { name, listeners } = action.payload;
            if (!Array.isArray(state.settings.audioBuses)) state.settings.audioBuses = [];
            const list = state.settings.audioBuses;
            let bus = list.find((b) => b.name === name);
            if (!bus) list.push((bus = { name }));
            bus.listeners = listeners.length > 0 ? listeners : undefined;
        },
        /** Forget a listener; it is listed again when it next connects. */
        removeAudioListener(state, action: PayloadAction<string>) {
            const next = removeAudioListener(state.settings, action.payload);
            state.settings.audioBuses = next.audioBuses;
            state.settings.audioListeners = next.audioListeners;
        },
    },
    extraReducers: (builder) => {
        builder
            .addCase(savePlayerSettings.pending, (state) => {
                state.settingsSaving = true;
            })
            .addCase(savePlayerSettings.fulfilled, (state) => {
                state.settingsSaving = false;
            })
            .addCase(savePlayerSettings.rejected, (state, action) => {
                state.settingsSaving = false;
                state.error = action.error.message;
            });
    },
});

export const {
    hydratePlaybackSettings,
    setAudioSyncAdjust,
    setBackgroundSequence,
    setJukeboxExcludedTags,
    setJukeboxIncludedTags,
    setTestSequenceTags,
    setViewerControlEnabled,
    setViewerControlType,
    setRemoteFalconToken,
    setMinSongsBetweenRepeats,
    setRepeatForgetHours,
    setRepeatMatch,
    setSeparateRemoteFalconSchedule,
    addViewerControlScheduleEntry,
    removeViewerControlScheduleEntry,
    updateViewerControlScheduleEntry,
    moveViewerControlScheduleEntry,
    setSendIdleBlackFrames,
    setDefaultFps,
    setControllerRefresh,
    setManagePortSettings,
    setNormalizeNewSongs,
    setMultisyncEnabled,
    setMultisyncMode,
    setMultisyncRemotes,
    setMultisyncPort,
    setMultisyncMulticastAddress,
    setMultisyncMediaSync,
    setContentDistributionMode,
    setContentDistributionSchedule,
    setContentDistributionPollMinutes,
    setContentDistributionFollowSongAdds,
    setContentDistributionPlaylistName,
    setAdvancedDdpPort,
    setAdvancedSendSlotFraction,
    setMediaFolder,
    setDefaultVolume,
    setDefaultBrightness,
    setDefaultColorTemperature,
    addBrightnessScheduleEntry,
    removeBrightnessScheduleEntry,
    updateBrightnessScheduleEntry,
    moveBrightnessScheduleEntry,
    addVolumeScheduleEntry,
    removeVolumeScheduleEntry,
    updateVolumeScheduleEntry,
    moveVolumeScheduleEntry,
    setUseDefaultAudioOutput,
    addAudioOutput,
    removeAudioOutput,
    setAudioOutputDevice,
    setAudioOutputVolume,
    addAudioOutputScheduleEntry,
    removeAudioOutputScheduleEntry,
    updateAudioOutputScheduleEntry,
    moveAudioOutputScheduleEntry,
} = playbackSettingsSlice.actions;

export const playbackSettingsActions = playbackSettingsSlice.actions;
export default playbackSettingsSlice.reducer;
