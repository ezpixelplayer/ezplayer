// @ts-check
// Explicit manual TOC. The structure here is the single source of truth for
// ordering and labels; per-directory _category_.json files are not required.

/** @type {import('@docusaurus/plugin-content-docs').SidebarsConfig} */
const sidebars = {
    manualSidebar: [
        {
            type: 'category',
            label: 'Introduction',
            collapsed: false,
            items: ['introduction/what-is-ezplayer', 'introduction/faq', 'introduction/privacy'],
        },
        {
            type: 'category',
            label: 'The Basics',
            collapsed: false,
            items: [
                'basics/getting-started-local',
                'basics/getting-started-cloud',
                'basics/songs',
                'basics/jukebox',
                'basics/playlists',
                'basics/simple-schedules',
                'basics/local-web-interface',
                'basics/player-screen',
                'basics/preview',
            ],
        },
        {
            type: 'category',
            label: 'How-To Guides',
            collapsed: false,
            items: ['guides/add-an-app', 'guides/apps-from-the-cloud'],
        },
        {
            type: 'category',
            label: 'Using The Cloud',
            collapsed: true,
            items: [
                'cloud/registering',
                'cloud/status-control-ui',
                'cloud/getting-sequences',
                'cloud/full-cloud-control',
                'cloud/viewer-page',
                'cloud/show-settings',
            ],
        },
        {
            type: 'category',
            label: 'Advanced Features',
            collapsed: true,
            items: [
                {
                    type: 'category',
                    label: 'Complex Schedules',
                    link: { type: 'doc', id: 'advanced/complex-schedules/overview' },
                    items: [
                        'advanced/complex-schedules/background-schedule',
                        'advanced/complex-schedules/schedule-options',
                        'advanced/complex-schedules/schedule-preview',
                    ],
                },
                {
                    type: 'category',
                    label: 'Show Status',
                    items: [
                        'advanced/show-status/details',
                        'advanced/show-status/controllers',
                        'advanced/show-status/statistics',
                    ],
                },
                {
                    type: 'category',
                    label: 'Controllers and Connections',
                    items: [
                        'advanced/controllers/overview',
                        'advanced/controllers/networkscan',
                        'advanced/controllers/controllerlist',
                        'advanced/controllers/controlleractions',
                        'advanced/controllers/portmap',
                        'advanced/controllers/contentdistribution',
                        'advanced/controllers/supportmatrix',
                    ],
                },
                'advanced/volume',
                'advanced/brightness',
                'advanced/viewer-control',
                'advanced/virtual-matrix',
                'advanced/apps',
            ],
        },
        {
            type: 'category',
            label: 'Additional Settings',
            collapsed: true,
            link: { type: 'doc', id: 'settings/overview' },
            items: [
                'settings/show-folder',
                'settings/ui',
                'settings/audio',
                {
                    type: 'category',
                    label: 'Apps',
                    link: { type: 'doc', id: 'settings/apps/overview' },
                    items: [
                        'settings/apps/instances',
                        'settings/apps/install',
                        'settings/apps/activity',
                        'settings/apps/options',
                    ],
                },
                'settings/player',
                'settings/content-sync',
                'settings/diagnostics',
                'settings/software-update',
                'settings/jukebox',
                'settings/cloud',
                'settings/shell',
                'settings/files',
            ],
        },
        {
            type: 'category',
            label: 'Programmer Reference',
            collapsed: true,
            items: [
                'reference/architecture',
                'reference/files',
                'reference/cli',
                'reference/env-variables',
                'reference/api',
                'reference/writing-an-app',
                'reference/fpp-compat',
            ],
        },
    ],
};

export default sidebars;
