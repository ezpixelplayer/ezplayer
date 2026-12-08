import { Checkbox, Divider, FormControl, FormControlLabel, Switch, TextField, Typography } from '@mui/material';
import React from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Select } from '@ezplayer/shared-ui-components';
import type {
    AppSettingsCommand,
    ControllerRefreshMode,
    PortSettingsManagement,
    PreventSleepMode,
} from '@ezplayer/ezplayer-core';
import { controllerRefreshMode } from '@ezplayer/ezplayer-core';
import { Box } from '../../box/Box';
import { TagListInput } from '../../tag-list-input/TagListInput';
import { playbackSettingsActions } from '../../../store/slices/PlaybackSettingsStore';
import { sendAppSettingsCommand } from '../../../store/slices/AppSettingsStore';
import type { AppDispatch, RootState } from '../../../store/Store';

/** Number field that commits on blur; empty commits `undefined` (use default). */
const PortField: React.FC<{
    label: string;
    value: number | undefined;
    placeholder: string;
    onCommit: (value: number | undefined) => void;
    helperText?: string;
    disabled?: boolean;
}> = ({ label, value, placeholder, onCommit, helperText, disabled }) => {
    const [local, setLocal] = React.useState(value === undefined ? '' : String(value));
    React.useEffect(() => setLocal(value === undefined ? '' : String(value)), [value]);
    return (
        <TextField
            size="small"
            label={label}
            value={local}
            placeholder={placeholder}
            helperText={helperText}
            disabled={disabled}
            InputLabelProps={{ shrink: true }}
            inputProps={{ inputMode: 'numeric' }}
            onChange={(e) => setLocal(e.target.value.replace(/[^0-9]/g, ''))}
            onBlur={() => {
                const n = Number(local);
                onCommit(local !== '' && Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined);
            }}
        />
    );
};

/** Decimal field for a share from 0 to `max`; commits on blur, empty commits `undefined` (use default). */
const FractionField: React.FC<{
    label: string;
    value: number | undefined;
    placeholder: string;
    max: number;
    onCommit: (value: number | undefined) => void;
    helperText?: string;
}> = ({ label, value, placeholder, max, onCommit, helperText }) => {
    const [local, setLocal] = React.useState(value === undefined ? '' : String(value));
    React.useEffect(() => setLocal(value === undefined ? '' : String(value)), [value]);
    return (
        <TextField
            size="small"
            label={label}
            value={local}
            placeholder={placeholder}
            helperText={helperText}
            InputLabelProps={{ shrink: true }}
            inputProps={{ inputMode: 'decimal' }}
            onChange={(e) => setLocal(e.target.value.replace(/[^0-9.]/g, ''))}
            onBlur={() => {
                const n = Number(local);
                onCommit(local !== '' && Number.isFinite(n) && n >= 0 && n <= max ? n : undefined);
            }}
        />
    );
};

export const PlayerSettings: React.FC = () => {
    const dispatch = useDispatch<AppDispatch>();
    const settings = useSelector((s: RootState) => s.playbackSettings.settings);

    // App-global settings (start at sign-in) are pushed by the player like any
    // other state; null until the first snapshot arrives.
    const appSettings = useSelector((s: RootState) => s.appSettings.state);
    const sendAppSettings = (cmd: AppSettingsCommand) => void dispatch(sendAppSettingsCommand(cmd));

    const loginItem = appSettings?.loginItem;
    const startupInteractive = loginItem?.availability === 'ok';
    const startupHelp = !loginItem
        ? 'Start at sign-in is available in the EZPlayer desktop app on Windows and macOS.'
        : loginItem.availability === 'dev-mode'
          ? 'Start at sign-in is available in the installed EZPlayer app, not while running from development mode.'
          : loginItem.availability === 'unsupported-platform'
            ? 'Start at sign-in is available on Windows and macOS.'
            : 'Launch EZPlayer automatically at sign-in on the player computer.';

    return (
        <Box>
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                Startup
            </Typography>
            <Box sx={{ mb: 2 }}>
                <FormControlLabel
                    control={
                        <Checkbox
                            checked={loginItem?.openAtLogin ?? false}
                            disabled={!startupInteractive}
                            onChange={(_e, checked) =>
                                sendAppSettings({ type: 'setOpenAtLogin', openAtLogin: checked })
                            }
                        />
                    }
                    label="Start EZPlayer at sign-in"
                />
                <Typography variant="body2" color="text.secondary">
                    {startupHelp}
                </Typography>
            </Box>
            <FormControl fullWidth size="small" sx={{ mb: 2 }}>
                <Select
                    options={[
                        { id: 'always', name: 'Always, while EZPlayer is running (recommended)' },
                        { id: 'playing', name: 'Only while playing' },
                        { id: 'never', name: 'Never' },
                    ]}
                    itemText="name"
                    itemValue="id"
                    disabled={!appSettings}
                    onChange={(e) =>
                        sendAppSettings({
                            type: 'setPreventSleep',
                            mode: (e.target as HTMLSelectElement).value as PreventSleepMode,
                        })
                    }
                    label="Prevent the computer from sleeping"
                    value={appSettings?.preventSleep ?? 'always'}
                />
            </FormControl>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                {appSettings
                    ? 'If the computer is asleep, it cannot play shows and is not accessible via the cloud.  Turn this on to prevent sleeping while EZPlayer is running.'
                    : 'Prevent sleeping is set in the EZPlayer desktop app.'}
            </Typography>
            <Divider sx={{ my: 3 }} />

            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                Playback behavior
            </Typography>
            <FormControl fullWidth size="small" sx={{ mt: 1 }}>
                <Select
                    options={[
                        { id: 'overlay', name: 'Overlay' },
                        { id: 'underlay', name: 'Underlay' },
                    ]}
                    itemText="name"
                    itemValue="id"
                    onChange={(e) =>
                        dispatch(
                            playbackSettingsActions.setBackgroundSequence(
                                (e.target as HTMLSelectElement).value as 'overlay' | 'underlay',
                            ),
                        )
                    }
                    label="Background Sequence"
                    value={settings.backgroundSequence}
                />
            </FormControl>
            <Box sx={{ mt: 1 }}>
                <FormControlLabel
                    control={
                        <Switch
                            checked={settings.sendIdleBlackFrames !== false}
                            onChange={(e) => dispatch(playbackSettingsActions.setSendIdleBlackFrames(e.target.checked))}
                        />
                    }
                    label="Blackout when idle"
                />
                <Typography variant="body2" color="text.secondary">
                    Send black frames while nothing is playing so lights are consistently dark.
                </Typography>
            </Box>
            <FormControl fullWidth size="small" sx={{ mt: 2 }}>
                <Select
                    options={[20, 25, 30, 40, 50, 60].map((fps) => ({
                        id: String(fps),
                        name: `${fps} frames per second${fps === 40 ? ' (recommended)' : ''}`,
                    }))}
                    itemText="name"
                    itemValue="id"
                    onChange={(e) =>
                        dispatch(playbackSettingsActions.setDefaultFps(Number((e.target as HTMLSelectElement).value)))
                    }
                    label="Default frame rate"
                    value={String(settings.defaultFps ?? 40)}
                />
            </FormControl>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                Used for test patterns and overlays while no sequence is playing. A sequence plays at its own rate.
            </Typography>

            <Divider sx={{ my: 3 }} />
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                Controllers
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                EZPlayer can read each controller's status and check for correct configuration.
                Because this takes time and may disrupt the show, this is normally only done
                when EZPlayer is idle.
            </Typography>
            <FormControl fullWidth size="small">
                <Select
                    options={[
                        { id: 'idle', name: 'When nothing is playing (recommended)' },
                        { id: 'recovery', name: 'Also when a controller comes back mid-show' },
                        { id: 'off', name: 'Never' },
                    ]}
                    itemText="name"
                    itemValue="id"
                    onChange={(e) =>
                        dispatch(
                            playbackSettingsActions.setControllerRefresh(
                                (e.target as HTMLSelectElement).value as ControllerRefreshMode,
                            ),
                        )
                    }
                    label="Read controller details automatically"
                    value={controllerRefreshMode(settings.controllerRefresh)}
                />
            </FormControl>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                Allowing a read mid-show keeps a controller that just came back up to date; it joins the show once the
                status read finishes.
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 2, mb: 1 }}>
                <strong> Manage port settings</strong> determines whether EZPlayer's "Reconfigure" action sets brightness, gamma, and color
                order on the controller ports.  If unset, EZPlayer does not control or verify these settings.
            </Typography>
            <FormControl fullWidth size="small">
                <Select
                    options={[
                        {
                            id: 'controller',
                            name: 'Per controller: xLights’ Full xLights Control, or the EZPlayer record (recommended)',
                        },
                        { id: 'all', name: 'All controllers' },
                        { id: 'none', name: 'No controllers' },
                    ]}
                    itemText="name"
                    itemValue="id"
                    onChange={(e) =>
                        dispatch(
                            playbackSettingsActions.setManagePortSettings(
                                (e.target as HTMLSelectElement).value as PortSettingsManagement,
                            ),
                        )
                    }
                    label="Manage port settings"
                    value={settings.managePortSettings ?? 'controller'}
                />
            </FormControl>

            <Divider sx={{ my: 3 }} />
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                Test Sequences
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Sequences carrying any of these tags are offered in the Show Status test area. Clear the list to hide
                the test area.
            </Typography>
            <TagListInput
                label="Test Sequence Tags"
                value={settings.testSequenceTags ?? []}
                onChange={(next) => dispatch(playbackSettingsActions.setTestSequenceTags(next))}
                placeholder='Type a tag and press Enter (e.g., "test")'
            />

            <Divider sx={{ my: 3 }} />
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                Advanced
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Overrides for testing and unusual networks. Leave blank for standard behavior.
            </Typography>
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <PortField
                    label="DDP output port"
                    value={settings.advanced?.ddpPort}
                    placeholder="4048"
                    helperText="Takes effect when the show folder reloads or the player restarts."
                    onCommit={(v) => dispatch(playbackSettingsActions.setAdvancedDdpPort(v))}
                />
                <FractionField
                    label="Packet spread"
                    value={settings.advanced?.sendSlotFraction}
                    placeholder="0.5"
                    max={0.95}
                    helperText="Share of each frame interval a frame's packets are spread over, 0 to 0.95. 0 sends each frame as one burst."
                    onCommit={(v) => dispatch(playbackSettingsActions.setAdvancedSendSlotFraction(v))}
                />
            </Box>
        </Box>
    );
};
