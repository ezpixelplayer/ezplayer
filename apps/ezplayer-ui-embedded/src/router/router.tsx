import { Navigate, RouteObject } from 'react-router-dom';
import { useState } from 'react';
import { useSelector } from 'react-redux';
import {
    AppsSettings,
    APPS_SETTINGS_SECTION_KEY,
    DecorateTreeSettings,
    DECORATE_TREE_SETTINGS_SECTION_KEY,
    AudioSettings,
    BrightnessSettings,
    CloudPage,
    ControllersScreen,
    TestTweakScreen,
    DiagnosticsSettings,
    DIAGNOSTICS_SETTINGS_SECTION_KEY,
    JukeboxSettings,
    MediaFolderSettings,
    PlayerCloudRegistrationDialog,
    PlayerSettings,
    VirtualMatrixSettings,
    VIRTUAL_MATRIX_SETTINGS_SECTION_KEY,
    ContentSyncSettings,
    CONTENT_SYNC_SETTINGS_SECTION_KEY,
    ShowStatusScreen,
    SidebarLayout,
    Routes as ROUTES,
    JukeboxScreen,
    AddSongDialogBrowser,
    SongList,
    PlaylistList,
    PlayerScreen,
    Schedule,
    CreateEditPlaylist,
    SettingsDrawer,
    Preview3DPage,
    SoftwareUpdateSettings,
    UISettings,
    ViewerSettings,
    toRouteChildren,
    useShellSection,
    useSettingsLinkSections,
    useFilesSection,
} from '@ezplayer/player-ui-components';
import type { MenuRoute, RootState, SettingsSection } from '@ezplayer/player-ui-components';

import TableChartTwoToneIcon from '@mui/icons-material/TableChartTwoTone';
import AppsIcon from '@mui/icons-material/Apps';
import ParkIcon from '@mui/icons-material/Park';
import PlayArrow from '@mui/icons-material/PlayArrow';
import InfoRounded from '@mui/icons-material/InfoRounded';
import ListTwoToneIcon from '@mui/icons-material/ListTwoTone';
import MusicIcon from '@mui/icons-material/MusicNoteTwoTone';
import ViewInArIcon from '@mui/icons-material/ViewInAr';
import DisplaySettingsIcon from '@mui/icons-material/DisplaySettings';
import CloudIcon from '@mui/icons-material/Cloud';
import RouterIcon from '@mui/icons-material/Router';
import ScienceIcon from '@mui/icons-material/Science';
import ContrastIcon from '@mui/icons-material/Contrast';
import VisibilityIcon from '@mui/icons-material/Visibility';
import LibraryMusicIcon from '@mui/icons-material/LibraryMusic';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import Brightness6Icon from '@mui/icons-material/Brightness6';
import TuneIcon from '@mui/icons-material/Tune';
import GridOnIcon from '@mui/icons-material/GridOn';
import TroubleshootIcon from '@mui/icons-material/Troubleshoot';
import SyncAltIcon from '@mui/icons-material/SyncAlt';
import FolderIcon from '@mui/icons-material/Folder';
import SystemUpdateAltIcon from '@mui/icons-material/SystemUpdateAlt';

declare global {
    interface Window {
        /** Injected by the Electron kiosk server when serving this SPA. */
        __EZPLAYER_MODE__?: string;
    }
}

const isKiosk = window.__EZPLAYER_MODE__ === 'kiosk';

/** Routes excluded in kiosk mode. */
const KIOSK_HIDDEN_ROUTES = new Set<string>([
    ROUTES.SONGS,
    ROUTES.PLAYLIST,
    ROUTES.SCHEDULE,
    ROUTES.PLAYBACKSETTINGS,
    ROUTES.CLOUD,
    ROUTES.CONTROLLERS,
    ROUTES.TEST_TWEAK,
]);

const getStatusArea = () => [];

const EmbeddedSettingsPage = () => {
    const [cloudOpen, setCloudOpen] = useState(false);
    const { section: shellSection, dialog: shellDialog } = useShellSection();
    const { section: filesSection, dialog: filesDialog } = useFilesSection();
    const linkSections = useSettingsLinkSections();
    // Availability advertised by the player in the snapshot (like remoteAccess);
    // older players never push autoUpdateOps, so the tile stays hidden for them.
    // Boolean selector: progress pushes must not re-render the whole page.
    const canUpdate = useSelector((s: RootState) => s.autoUpdate.ops != null);
    // Embedded is a browser; show-folder selection isn't possible here.
    const sections: SettingsSection[] = [
        {
            key: 'mediaFolder',
            label: 'Media Folder',
            icon: <FolderIcon sx={{ fontSize: 56 }} />,
            title: 'Media Folder',
            content: <MediaFolderSettings />,
        },
        {
            key: 'ui',
            label: 'UI',
            icon: <ContrastIcon sx={{ fontSize: 56 }} />,
            content: <UISettings />,
        },
        {
            key: 'viewer',
            label: 'Viewer Control',
            icon: <VisibilityIcon sx={{ fontSize: 56 }} />,
            title: 'Viewer Control',
            content: <ViewerSettings />,
        },
        {
            key: 'jukebox',
            label: 'Jukebox',
            icon: <LibraryMusicIcon sx={{ fontSize: 56 }} />,
            content: <JukeboxSettings />,
        },
        {
            key: 'audio',
            label: 'Audio',
            icon: <VolumeUpIcon sx={{ fontSize: 56 }} />,
            content: <AudioSettings />,
        },
        {
            key: 'brightness',
            label: 'Brightness',
            icon: <Brightness6Icon sx={{ fontSize: 56 }} />,
            content: <BrightnessSettings />,
        },
        {
            key: 'cloud',
            label: 'Cloud',
            icon: <CloudIcon sx={{ fontSize: 56 }} />,
            onClick: () => setCloudOpen(true),
        },
        {
            key: 'player',
            label: 'Player',
            icon: <TuneIcon sx={{ fontSize: 56 }} />,
            title: 'Player Settings',
            content: <PlayerSettings />,
        },
        {
            key: VIRTUAL_MATRIX_SETTINGS_SECTION_KEY,
            label: 'Virtual Matrix',
            icon: <GridOnIcon sx={{ fontSize: 56 }} />,
            title: 'Virtual Matrix',
            content: <VirtualMatrixSettings />,
        },
        {
            key: CONTENT_SYNC_SETTINGS_SECTION_KEY,
            label: 'Content Sync',
            icon: <SyncAltIcon sx={{ fontSize: 56 }} />,
            title: 'Content Distribution & Sync',
            content: <ContentSyncSettings />,
        },
        {
            key: DIAGNOSTICS_SETTINGS_SECTION_KEY,
            label: 'Diagnostics',
            icon: <TroubleshootIcon sx={{ fontSize: 56 }} />,
            content: <DiagnosticsSettings />,
        },
        {
            key: 'softwareUpdate',
            label: 'Software Update',
            icon: <SystemUpdateAltIcon sx={{ fontSize: 56 }} />,
            title: 'Software Update',
            available: canUpdate,
            content: <SoftwareUpdateSettings />,
        },
        {
            key: APPS_SETTINGS_SECTION_KEY,
            label: 'Apps',
            icon: <AppsIcon sx={{ fontSize: 56 }} />,
            content: <AppsSettings />,
        },
        {
            key: DECORATE_TREE_SETTINGS_SECTION_KEY,
            label: 'Decorate Tree',
            icon: <ParkIcon sx={{ fontSize: 56 }} />,
            title: 'Decorate the Tree',
            content: <DecorateTreeSettings />,
        },
        // Present only when available.
        shellSection,
        filesSection,
        // Link tiles from --settings-link, after everything built in.
        ...linkSections,
    ];
    return (
        <>
            <SettingsDrawer title="Settings" statusArea={getStatusArea()} sections={sections} />
            <PlayerCloudRegistrationDialog open={cloudOpen} onClose={() => setCloudOpen(false)} />
            {shellDialog}
            {filesDialog}
        </>
    );
};

// Order mirrors the Electron app's sidebar (apps/ezplayer-ui-electron/src/router).
const allMenuRoutes: MenuRoute[] = [
    {
        path: ROUTES.PLAYER,
        element: (
            <PlayerScreen
                title="Player"
                statusArea={getStatusArea()}
                allowVolumeControl={!isKiosk}
                allowStopControls={!isKiosk}
            />
        ),
        sidebar: { icon: <TableChartTwoToneIcon />, label: 'Player' },
    },
    {
        path: ROUTES.SONGS,
        element: (
            <SongList
                title="Songs"
                AddSongDialog={AddSongDialogBrowser}
                statusArea={getStatusArea()}
                showEditAction={!isKiosk}
                showDeleteAction={!isKiosk}
                showAddSongButton={!isKiosk}
                showBulkImportButton={!isKiosk}
            />
        ),
        sidebar: { icon: <MusicIcon />, label: 'Songs' },
    },
    {
        path: ROUTES.PLAYLIST,
        element: <PlaylistList title="Playlists" statusArea={getStatusArea()} />,
        sidebar: { icon: <ListTwoToneIcon />, label: 'Playlists' },
    },
    {
        path: ROUTES.SCHEDULE,
        element: <Schedule title="Schedule" statusArea={getStatusArea()} />,
        sidebar: { icon: <TableChartTwoToneIcon />, label: 'Schedule' },
    },
    {
        path: ROUTES.JUKEBOXSCR,
        element: <JukeboxScreen title="Jukebox" statusArea={getStatusArea()} allowStopControls={!isKiosk} />,
        sidebar: { icon: <PlayArrow />, label: 'Jukebox' },
    },
    {
        path: ROUTES.SHOWSTATUS,
        element: <ShowStatusScreen title="Show Status" statusArea={getStatusArea()} allowTestControls={!isKiosk} />,
        sidebar: { icon: <InfoRounded />, label: 'Show Status' },
    },
    {
        path: ROUTES.PREVIEW_3D,
        element: <Preview3DPage title="Show View" statusArea={getStatusArea()} compressed />,
        sidebar: { icon: <ViewInArIcon />, label: 'Show View' },
    },
    {
        path: ROUTES.CLOUD,
        element: <CloudPage title="Cloud" statusArea={getStatusArea()} />,
        sidebar: { icon: <CloudIcon />, label: 'Cloud' },
    },
    {
        path: ROUTES.CONTROLLERS,
        element: <ControllersScreen title="Controllers" statusArea={getStatusArea()} />,
        sidebar: { icon: <RouterIcon />, label: 'Controllers' },
    },
    {
        path: ROUTES.TEST_TWEAK,
        element: <TestTweakScreen title="Test + Tweak" statusArea={getStatusArea()} compressed />,
        sidebar: { icon: <ScienceIcon />, label: 'Test + Tweak' },
    },
    {
        path: ROUTES.PLAYBACKSETTINGS,
        element: <EmbeddedSettingsPage />,
        sidebar: { icon: <DisplaySettingsIcon />, label: 'Settings' },
    },
    {
        path: `${ROUTES.CREATE_EDIT_PLAYLIST}/:id`,
        element: <CreateEditPlaylist title="unused" statusArea={getStatusArea()} />,
    },
];

const menuRoutes: MenuRoute[] = isKiosk ? allMenuRoutes.filter((r) => !KIOSK_HIDDEN_ROUTES.has(r.path)) : allMenuRoutes;

const routes: RouteObject[] = [
    {
        path: '',
        element: <SidebarLayout menuItems={menuRoutes} />,
        children: [
            {
                index: true,
                element: <Navigate to={ROUTES.PLAYER} replace />,
            },
            ...toRouteChildren(menuRoutes),
        ],
    },
];

export default routes;
