import * as Routes from './constants/routes';

export { Routes };

export { Box } from './components/box/Box';
export { Header } from './components/header/Header';
export { SidebarLayout } from './components/side-bar/SidebarLayout';
export { ConfigsButton } from './components/header/ConfigsButton';
export { Schedule } from './components/schedule/Schedule';
export { SchedulePreview } from './components/schedule-preview/SchedulePreview';
export { SchedulePreviewDialog } from './components/schedule-preview/SchedulePreviewDialog';
export { CreateEditPlaylist } from './components/playlist/CreateEditPlaylist';
export { PlaylistList } from './components/playlist/PlaylistList';
export { SongList } from './components/song/SongList';
export { AddSongDialogBrowser } from './components/song/AddSongDialogBrowser';
export { ServerFilePickerDialog } from './components/song/ServerFilePickerDialog';
export { EditSongDetailsDialog } from './components/song/EditSongDetailsDialog';
export { SongSaveProgress, describeSongSave, saveErrorMessage } from './components/song/SongSaveProgress';
export { DurationMismatchWarning } from './components/song/DurationMismatchWarning';
export { ChannelMismatchWarning } from './components/song/ChannelMismatchWarning';
export { DeleteSongDialog } from './components/song/DeleteSongDialog';
export { BulkUploadDialog } from './components/song/BulkUploadDialog';
export { UploadProgressDialog } from './components/song/UploadProgressDialog';
export { groupByBytes, uploadRequest } from './util/uploadRequest';
export { ControlButton } from './components/player/ControlButton';
export { PlaybackControls } from './components/player/PlaybackControls';
export { PlaybackDetailDialog } from './components/player/PlaybackDetailDialog';
export { PlayerScreen } from './components/player/PlayerScreen';
export { JukeboxArea, JukeboxFullScreen, JukeboxScreen } from './components/jukebox/JukeboxScreen';
export { ShowStatusScreen } from './components/status/ShowStatusScreen';
export { ViewerStatsScreen, ViewerStatsBody } from './components/viewer-stats/ViewerStatsScreen';
export { ViewerControlCard } from './components/status/ViewerControlCard';
export { ContentDistributionCard } from './components/status/ContentDistributionCard';
export { VirtualMatrixCard } from './components/status/VirtualMatrixCard';
export { ContentDistributionDialog } from './components/content-dist/ContentDistributionDialog';
export { StatsDialog } from './components/status/StatsDialog';
export { SettingsDrawer } from './components/playback-settings/SettingsDrawer';
export { useSettingsLinkSections } from './components/playback-settings/useSettingsLinkSections';
export type { SettingsSection } from './components/playback-settings/SettingsDrawer';
export { ShellDialog } from './components/shell/ShellDialog';
export { useShellSection } from './components/shell/useShellSection';
export { FileManagerDialog } from './components/files/FileManagerDialog';
export { useFilesSection } from './components/files/useFilesSection';
export { LegalFooter } from './components/playback-settings/LegalFooter';
export { TermsDialog } from './components/playback-settings/TermsDialog';
export { ShowFolderSettings } from './components/playback-settings/sections/ShowFolderSettings';
export { MediaFolderSettings } from './components/playback-settings/sections/MediaFolderSettings';
export { UISettings } from './components/playback-settings/sections/UISettings';
export { ViewerSettings } from './components/playback-settings/sections/ViewerSettings';
export {
    JukeboxSettings,
    JUKEBOX_SETTINGS_SECTION_KEY,
} from './components/playback-settings/sections/JukeboxSettings';
export { AudioSettings } from './components/playback-settings/sections/AudioSettings';
export { BrightnessSettings } from './components/playback-settings/sections/BrightnessSettings';
export { PlayerSettings } from './components/playback-settings/sections/PlayerSettings';
export {
    VirtualMatrixSettings,
    VIRTUAL_MATRIX_SETTINGS_SECTION_KEY,
} from './components/playback-settings/sections/VirtualMatrixSettings';
export {
    DiagnosticsSettings,
    DIAGNOSTICS_SETTINGS_SECTION_KEY,
} from './components/playback-settings/sections/DiagnosticsSettings';
export {
    ContentSyncSettings,
    CONTENT_SYNC_SETTINGS_SECTION_KEY,
} from './components/playback-settings/sections/ContentSyncSettings';
export {
    SoftwareUpdateSettings,
    canControlUpdates,
} from './components/playback-settings/sections/SoftwareUpdateSettings';
export {
    AppsSettings,
    APPS_DIALOG_PAPER_SX,
    APPS_SETTINGS_SECTION_KEY,
} from './components/playback-settings/sections/AppsSettings';
export { PlayerCloudRegistrationDialog } from './components/player-cloud-registration/PlayerCloudRegistrationDialog';
export { PlayerCloudRegistrationPanel } from './components/player-cloud-registration/PlayerCloudRegistrationPanel';
export { PlayerCloudWelcomePanel } from './components/player-cloud-registration/PlayerCloudWelcomePanel';
export { CloudPage } from './components/cloud/CloudPage';
export { ControllersScreen } from './components/controllers/ControllersScreen';
export { TestTweakScreen, TEST_TWEAK_PREVIEW_STORAGE_KEY } from './components/test-tweak/TestTweakScreen';
export type { TestTweakScreenProps } from './components/test-tweak/TestTweakScreen';
export { ColorPaletteDialog } from './components/theme/ColorPaletteDialog';
export { ConnectivityStatus } from './components/status/ConnectivityStatus';
export { BridgeStatusOverlay } from './components/status/BridgeStatusOverlay';
export { Preview3D } from './components/preview-3d/Preview3D';
export type { Preview3DProps, ViewMode, ViewPlane } from './components/preview-3d/Preview3D';
export { Preview3DPage, PREVIEW_3D_PAGE_STORAGE_KEY } from './components/preview-3d/Preview3DPage';
export type { Preview3DPageProps } from './components/preview-3d/Preview3DPage';
export { Viewer3D } from './components/preview-3d/Viewer3D';
export type { Viewer3DProps } from './components/preview-3d/Viewer3D';
export { SceneObjectsLayer } from './components/preview-3d/SceneObjectsLayer';
export type { SceneObjectsLayerProps } from './components/preview-3d/SceneObjectsLayer';
export { SceneObjectsStore, pollSceneObjects } from './services/sceneObjectsStore';
export { Viewer2D } from './components/preview-3d/Viewer2D';
export type { Viewer2DProps } from './components/preview-3d/Viewer2D';
export { RenderBridge } from './components/preview-3d/RenderBridge';
export type { PreviewRenderHandle } from './components/preview-3d/RenderBridge';
export { ModelList } from './components/preview-3d/ModelList';
export type { ModelListProps } from './components/preview-3d/ModelList';
export type {
    Model3DData,
    ModelMetadata,
    Point3D,
    Shape3D,
    SelectionState,
    LayoutSettings,
    ViewObject,
} from './types/model3d';
export type { MenuRoute } from './types/menuRoute';
export { toRouteChildren } from './types/menuRoute';
export { convertXmlCoordinatesToModel3D } from './services/model3dLoader';
export { useOrbitPreference, setOrbitPreference } from './util/orbitPreference';

export type { AuthState } from './store/slices/AuthStore';
export type { RuntimeState } from './store/slices/RuntimeStore';
export type { AutoUpdateState } from './store/slices/AutoUpdateStore';
export type { PlaybackSettingsState } from './store/slices/PlaybackSettingsStore';
export type { PlaylistState } from './store/slices/PlaylistStore';
export type { ScheduleState } from './store/slices/ScheduleStore';
export type { SequenceState } from './store/slices/SequenceStore';

export type {
    DataStorageAPI,
    UserLoginBody,
    UserRegisterBody,
    CloudLayoutFileUpload,
    CloudFileUploadResponse,
    DownloadFileResponse,
    CloudFileDownloadResponse,
    CloudFileUpload,
    DownloadFile,
} from './store/api/DataStorageAPI';
export { getOrInitializePlayerId, setOrGeneratePlayerIdToken } from './store/api/DataStorageAPI';
export { createAxiosInstance } from './store/api/cloud/axios-instance';
export { isPlayerRegisteredCall } from './store/api/cloud/CloudAuthAPI';
export { API_ENDPOINTS } from './store/api/ApiEndpoints';
export { createAppStore, playerReducers } from './store/Store';
export type { RootState, AppDispatch } from './store/Store';
export { playerSettingsAutoSaveMiddleware } from './store/slices/PlayerStatusMiddleware';
export { InitialDataProvider } from './store/InitialDataProvider';
export { RouteBaseProvider, useRouteBase } from './util/RouteBaseProvider';

export {
    autodetectShowSequence,
    batchImportShowSequences,
    batchUploadImportShowSequences,
    extractShowAudioMetadata,
    canUploadShowFiles,
    listShowFiles,
    fetchSequences,
    postSequenceData,
    setSequenceData,
    setSequenceTags,
    uploadShowFiles,
} from './store/slices/SequenceStore';

export { setPlaylists, fetchPlaylists, postPlaylistData, addTag } from './store/slices/PlaylistStore';

export { fetchScheduledPlaylists, postScheduledPlaylists, setScheduledPlaylists } from './store/slices/ScheduleStore';

export {
    callImmediateCommand,
    fetchPlayerStatus,
    setPlayerStatus,
    setCStatus,
    setNStatus,
    setPStatus,
    setPlaybackStatistics,
    setBridgeConnected,
    setPlayerConnected,
    runtimeActions,
} from './store/slices/RuntimeStore';

export {
    hydratePlaybackSettings,
    savePlayerSettings,
    playbackSettingsActions,
} from './store/slices/PlaybackSettingsStore';

export {
    authSliceActions,
    createAuthSlice,
    applyPlayerAuthExtraReducers,
    postSetCloudUrl,
    postSetPlayerIdToken,
    setShowDirectoryPath,
} from './store/slices/AuthStore';

export { cloudConfigActions } from './store/slices/CloudConfigStore';
export { cloudStatusActions, issueCloudCommand } from './store/slices/CloudStatusStore';
export { controllerOpsActions, issueControllerCommand } from './store/slices/ControllerOpsStore';
export { remoteAccessActions } from './store/slices/RemoteAccessStore';
export { settingsLinksActions } from './store/slices/SettingsLinksStore';
export type { SettingsLinksState } from './store/slices/SettingsLinksStore';
export { viewerStatsActions } from './store/slices/ViewerStatsStore';
export type { ViewerStatsSliceState } from './store/slices/ViewerStatsStore';
export { autoUpdateActions, sendUpdateCommand } from './store/slices/AutoUpdateStore';
export { audioDevicesActions } from './store/slices/AudioDevicesStore';
export type { AudioDevicesState } from './store/slices/AudioDevicesStore';
export { appSettingsActions, sendAppSettingsCommand } from './store/slices/AppSettingsStore';
export type { AppSettingsSliceState } from './store/slices/AppSettingsStore';

export { themeCreator, ezrgbThemeOptions, useThemeContext, ThemeProviderWrapper } from './theme/ThemeBase';

export { initI18N } from './i18n/i18n';

export { getImageUrl, useImageUrl } from './util/imageUtils';
export { ApiBaseProvider, useApiBase } from './util/ApiBaseProvider';
export { UiVersionProvider, useUiVersion } from './util/UiVersionProvider';
export { setUiErrorReporter, reportUiError } from './util/uiErrorReporter';

export { useFrameBuffer } from './hooks/useFrameBuffer';
export type { UseFrameBufferOptions, UseFrameBufferResult } from './hooks/useFrameBuffer';

export { useFrameServerUrl } from './hooks/useFrameServerUrl';
export {
    AudioListenSession,
    getAudioListenSession,
    useAudioListenSession,
    deriveAudioStreamOptions,
    RealTimeChunkPlayer,
    ChunkDecoder,
    createClockOffsetRef,
    estimateClockOffset,
    defaultTrimMsForDevice,
} from './audio';
export type {
    AudioListenDiagnostics,
    AudioListenOptions,
    AudioListenStatus,
    UseAudioListenSessionResult,
    ChunkPlaybackEvent,
    DecodedChunk,
    ClockOffsetRef,
    ClockOffsetSample,
} from './audio';
export type { UseFrameServerUrlOptions, UseFrameServerUrlResult } from './hooks/useFrameServerUrl';
