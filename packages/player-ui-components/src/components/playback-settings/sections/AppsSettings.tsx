import { usePlayerClock } from '../../../hooks/usePlayerTimeZone';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    Alert,
    Autocomplete,
    Button,
    Chip,
    CircularProgress,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    Divider,
    FormControl,
    FormControlLabel,
    IconButton,
    InputAdornment,
    InputLabel,
    MenuItem,
    Paper,
    Radio,
    RadioGroup,
    Select,
    Stack,
    Switch,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
    TextField,
    Tooltip,
    Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import CloseIcon from '@mui/icons-material/Close';
import DeleteIcon from '@mui/icons-material/Delete';
import DownloadIcon from '@mui/icons-material/Download';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import InsightsIcon from '@mui/icons-material/Insights';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import RefreshIcon from '@mui/icons-material/Refresh';
import SearchIcon from '@mui/icons-material/Search';
import SettingsIcon from '@mui/icons-material/Settings';
import StopIcon from '@mui/icons-material/Stop';
import TuneIcon from '@mui/icons-material/Tune';
import UpdateIcon from '@mui/icons-material/Update';
import VisibilityIcon from '@mui/icons-material/Visibility';
import type {
    AppDefaults,
    AppExposure,
    AppInputDecl,
    AppInputMapping,
    AppInputSender,
    AppRecentInput,
    AppInstallSource,
    AppInstanceStatus,
    AppsCommand,
    AppsState,
    AppUsage,
    CloudPollScheduleEntry,
    InstalledApp,
} from '@ezplayer/ezplayer-core';
import { APP_DEFAULTS, inputAccepts } from '@ezplayer/ezplayer-core';
import { Box } from '../../box/Box';
import { useFrameServerUrl } from '../../../hooks/useFrameServerUrl';
import { WindowListEditor } from './WindowListEditor';

export const APPS_SETTINGS_SECTION_KEY = 'apps';

/** The instance list, Install, Activity and Options dialogs share this one size so they don't jump around. */
export const APPS_DIALOG_PAPER_SX = { height: '80vh', maxHeight: '90vh' } as const;

/** Same X as the section frame around us, so every dialog here closes the same way. */
const DialogTitleWithClose: React.FC<{ onClose: () => void; children: React.ReactNode }> = ({ onClose, children }) => (
    <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>{children}</Box>
        <Tooltip title="Close">
            <IconButton onClick={onClose} size="small" aria-label="close">
                <CloseIcon />
            </IconButton>
        </Tooltip>
    </DialogTitle>
);

const EMPTY: AppsState = { apps: [], instances: [], defaultSchedule: [], defaults: APP_DEFAULTS, inputMappings: [] };
const POLL_MS = 3000;
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** "Front Tree" becomes `front-tree`, the same way the player does it. */
function slugify(title: string): string {
    return title
        .normalize('NFKD')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40);
}

type Command = (cmd: AppsCommand, label?: string) => Promise<void>;

type ChipColor = 'default' | 'success' | 'warning' | 'error' | 'info';

/** The one line that says what an instance is doing and why. */
function describeState(
    inst: AppInstanceStatus,
    defaultSchedule: CloudPollScheduleEntry[],
): { label: string; color: ChipColor } {
    if (inst.state === 'missing') return { label: 'App not installed', color: 'error' };
    const scheduled = (inst.schedule ?? defaultSchedule).length > 0;
    const up = inst.state === 'running' || inst.state === 'starting';
    if (inst.state === 'failed') return { label: 'Failed', color: 'error' };
    if (inst.override === 'start') {
        return up
            ? { label: 'Running temporarily', color: 'success' }
            : { label: 'Starting temporarily', color: 'info' };
    }
    if (inst.override === 'stop') return { label: 'Stopped temporarily', color: 'warning' };
    if (!inst.enabled) return { label: 'Disabled', color: 'default' };
    if (inst.state === 'starting') return { label: 'Starting', color: 'info' };
    if (up) return { label: scheduled ? 'Running as scheduled' : 'Running', color: 'success' };
    if (!inst.available) return { label: 'Stopped as scheduled', color: 'default' };
    return { label: 'Stopped', color: 'default' };
}

const EXPOSURE: Record<AppExposure, { label: string; help: string; color: ChipColor }> = {
    public: { label: 'Public', help: 'Listed on the show page and open through the cloud.', color: 'default' },
    unlisted: {
        label: 'Unlisted',
        help: 'Open through the cloud to anyone who has the link, but not listed on the show page.',
        color: 'info',
    },
    local: {
        label: 'Local only',
        help: 'Only on the home network; the cloud does not pass it through.',
        color: 'warning',
    },
};

const appLabel = (m: { icon?: string; name: string } | undefined, fallback: string) =>
    m ? `${m.icon ? `${m.icon} ` : ''}${m.name}` : fallback;

type DialogState =
    | { kind: 'add'; appId?: string }
    | { kind: 'activity' }
    | { kind: 'options' }
    | { kind: 'settings'; name: string }
    | { kind: 'remove'; name: string }
    | { kind: 'removeAll' }
    | { kind: 'uninstallAll' }
    | null;

/**
 * The Apps tile: the list of instances, and dialogs for everything else. State comes from
 * `GET /api/ezp/apps` and changes go through `POST /api/ezp/apps/command`, so the same card works
 * in the desktop app, on the LAN page and through the cloud.
 */
export const AppsSettings: React.FC = () => {
    const { url } = useFrameServerUrl();
    const [state, setState] = useState<AppsState>(EMPTY);
    const [loaded, setLoaded] = useState(false);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [dialog, setDialog] = useState<DialogState>(null);
    // The install dialog stacks over Add instance, so it has its own flag.
    const [installOpen, setInstallOpen] = useState(false);

    const refresh = useCallback(async () => {
        if (!url) return;
        try {
            const res = await fetch(`${url}/api/ezp/apps`, { cache: 'no-store' });
            if (res.ok) {
                setState((await res.json()) as AppsState);
                setLoaded(true);
            }
        } catch {
            /* the player is away; the next poll will say so */
        }
    }, [url]);

    useEffect(() => {
        void refresh();
        const t = setInterval(() => void refresh(), POLL_MS);
        return () => clearInterval(t);
    }, [refresh]);

    const command = useCallback<Command>(
        async (cmd, label: string = cmd.op) => {
            if (!url) return;
            setBusy(label);
            setError(null);
            try {
                const res = await fetch(`${url}/api/ezp/apps/command`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify(cmd),
                });
                if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
                const next = (await res.json()) as AppsState;
                setState(next);
                if (next.lastError) setError(next.lastError);
            } catch (err) {
                setError((err as Error).message);
            } finally {
                setBusy(null);
            }
        },
        [url],
    );

    const appsById = useMemo(() => new Map(state.apps.map((a) => [a.id, a])), [state.apps]);
    const playerUrl = url ?? '';
    const selected = dialog && 'name' in dialog ? state.instances.find((i) => i.name === dialog.name) : undefined;

    if (!loaded) {
        return (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, p: 2 }}>
                <CircularProgress size={20} />
                <Typography>Reading the player's apps…</Typography>
            </Box>
        );
    }

    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            {error && (
                <Alert severity="error" onClose={() => setError(null)}>
                    {error}
                </Alert>
            )}

            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                <Button
                    variant="contained"
                    size="small"
                    startIcon={<AddIcon />}
                    disabled={busy !== null}
                    onClick={() => setDialog({ kind: 'add' })}
                >
                    Add instance
                </Button>
                <Button
                    variant="outlined"
                    size="small"
                    startIcon={<DownloadIcon />}
                    disabled={busy !== null}
                    onClick={() => setInstallOpen(true)}
                >
                    Install or update apps
                </Button>
                <Button
                    variant="outlined"
                    size="small"
                    startIcon={<InsightsIcon />}
                    onClick={() => setDialog({ kind: 'activity' })}
                >
                    Activity
                </Button>
                <Button
                    variant="outlined"
                    size="small"
                    startIcon={<SettingsIcon />}
                    onClick={() => setDialog({ kind: 'options' })}
                >
                    Options
                </Button>
            </Box>

            {state.instances.length === 0 && (
                <Typography color="text.secondary">
                    An instance is one configured copy of an app, with its own name, page and data. Add one to start;
                    apps that are not installed yet can be installed from there.
                </Typography>
            )}
            {state.instances.map((inst) => (
                <InstanceRow
                    key={inst.name}
                    inst={inst}
                    app={appsById.get(inst.appId)}
                    defaultSchedule={state.defaultSchedule}
                    usage={state.usage?.[inst.name]}
                    busy={busy}
                    playerUrl={playerUrl}
                    command={command}
                    onOpen={(kind) => setDialog({ kind, name: inst.name })}
                />
            ))}

            <AddInstanceDialog
                open={dialog?.kind === 'add'}
                preset={dialog?.kind === 'add' ? dialog.appId : undefined}
                state={state}
                busy={busy}
                command={command}
                onClose={() => setDialog(null)}
                onInstall={() => setInstallOpen(true)}
                onAdded={(name) => setDialog({ kind: 'settings', name })}
            />
            <InstallDialog
                open={installOpen}
                state={state}
                busy={busy}
                command={command}
                onClose={() => setInstallOpen(false)}
                onAddInstance={(appId) => {
                    setInstallOpen(false);
                    setDialog({ kind: 'add', appId });
                }}
                onRemoveAll={() => setDialog({ kind: 'removeAll' })}
                onUninstallAll={() => setDialog({ kind: 'uninstallAll' })}
            />
            <Dialog
                open={dialog?.kind === 'activity'}
                onClose={() => setDialog(null)}
                fullWidth
                maxWidth="md"
                PaperProps={{ sx: APPS_DIALOG_PAPER_SX }}
            >
                <DialogTitleWithClose onClose={() => setDialog(null)}>App activity</DialogTitleWithClose>
                <DialogContent>
                    <UsageSection state={state} appsById={appsById} busy={busy} command={command} />
                </DialogContent>
            </Dialog>
            <OptionsDialog
                open={dialog?.kind === 'options'}
                state={state}
                busy={busy}
                playerUrl={playerUrl}
                command={command}
                onClose={() => setDialog(null)}
            />
            {selected && dialog?.kind === 'settings' && (
                <InstanceSettingsDialog
                    inst={selected}
                    app={appsById.get(selected.appId)}
                    state={state}
                    busy={busy}
                    playerUrl={playerUrl}
                    command={command}
                    onClose={() => setDialog(null)}
                    onRemove={() => setDialog({ kind: 'remove', name: selected.name })}
                />
            )}
            {selected && dialog?.kind === 'remove' && (
                <RemoveDialog inst={selected} command={command} onClose={() => setDialog(null)} />
            )}
            {dialog?.kind === 'removeAll' && (
                <RemoveDialog count={state.instances.length} command={command} onClose={() => setDialog(null)} />
            )}
            {dialog?.kind === 'uninstallAll' && (
                <Dialog open onClose={() => setDialog(null)}>
                    <DialogTitle>Uninstall {plural(state.apps.length, 'app')}?</DialogTitle>
                    <DialogContent>
                        <Typography>
                            Every app package is deleted from the show folder. Instances stay listed, marked not
                            installed, and keep their settings and data, so installing the apps again brings them back.
                        </Typography>
                    </DialogContent>
                    <DialogActions>
                        <Button onClick={() => setDialog(null)}>Cancel</Button>
                        <Button
                            color="error"
                            variant="contained"
                            onClick={async () => {
                                await command({ op: 'uninstallAll' });
                                setDialog(null);
                            }}
                        >
                            Uninstall all
                        </Button>
                    </DialogActions>
                </Dialog>
            )}
        </Box>
    );
};

// -- instances ---------------------------------------------------------------------

const InstanceRow: React.FC<{
    inst: AppInstanceStatus;
    app: InstalledApp | undefined;
    defaultSchedule: CloudPollScheduleEntry[];
    usage: AppUsage | undefined;
    busy: string | null;
    playerUrl: string;
    command: Command;
    onOpen: (kind: 'settings' | 'remove') => void;
}> = ({ inst, app, defaultSchedule, usage, busy, playerUrl, command, onOpen }) => {
    const manifest = app?.manifest;
    const status = describeState(inst, defaultSchedule);
    const exposure = EXPOSURE[inst.exposure ?? 'public'];

    return (
        <Paper variant="outlined" sx={{ px: 1.5, py: 1 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}>
                <Typography sx={{ fontWeight: 600, flex: 1, minWidth: 140, mr: 1 }}>
                    {manifest?.icon ? `${manifest.icon} ` : ''}
                    {inst.title ?? manifest?.name ?? inst.appId}
                </Typography>
                <InstanceActions
                    inst={inst}
                    manifest={manifest}
                    busy={busy}
                    playerUrl={playerUrl}
                    command={command}
                    onSettings={() => onOpen('settings')}
                    onRemove={() => onOpen('remove')}
                />
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', mt: 0.5 }}>
                <Chip size="small" label={status.label} color={status.color} />
                <Tooltip title={exposure.help}>
                    <Chip size="small" variant="outlined" label={exposure.label} color={exposure.color} />
                </Tooltip>
                {inst.restarts > 0 && <Chip size="small" variant="outlined" label={`${inst.restarts} restarts`} />}
                {usage?.lastActiveAt !== undefined && (
                    <Typography variant="caption" color="text.secondary" sx={{ ml: 0.5 }}>
                        last active {fmtAgo(usage.lastActiveAt)}
                    </Typography>
                )}
            </Box>
        </Paper>
    );
};

/** The enabled switch and the buttons of one instance: on its row, and again at the top of its dialog. */
const InstanceActions: React.FC<{
    inst: AppInstanceStatus;
    manifest: InstalledApp['manifest'];
    busy: string | null;
    playerUrl: string;
    command: Command;
    onSettings?: () => void;
    onRemove: () => void;
}> = ({ inst, manifest, busy, playerUrl, command, onSettings, onRemove }) => {
    const up = inst.state === 'running' || inst.state === 'starting';
    const base = `${playerUrl}/apps/${encodeURIComponent(inst.name)}/`;
    const intent = inst.enabled && inst.available;
    return (
        <>
            <Tooltip title="Enabled: run whenever the schedule allows">
                <Switch
                    size="small"
                    checked={inst.enabled}
                    disabled={busy !== null || !manifest}
                    onChange={(e) =>
                        void command({ op: 'setInstance', name: inst.name, patch: { enabled: e.target.checked } })
                    }
                />
            </Tooltip>
            {up ? (
                <Tooltip title={intent ? 'Stop for now; the schedule starts it again next time' : 'Stop'}>
                    <IconButton
                        size="small"
                        disabled={busy !== null}
                        onClick={() => void command({ op: 'stop', name: inst.name })}
                    >
                        <StopIcon />
                    </IconButton>
                </Tooltip>
            ) : (
                <Tooltip title={intent ? 'Start' : 'Start for now, without enabling it'}>
                    <span>
                        <IconButton
                            size="small"
                            disabled={busy !== null || !manifest}
                            onClick={() => void command({ op: 'start', name: inst.name })}
                        >
                            <PlayArrowIcon />
                        </IconButton>
                    </span>
                </Tooltip>
            )}
            {onSettings && (
                <Tooltip title="Settings and log of this instance">
                    <IconButton size="small" onClick={onSettings}>
                        <SettingsIcon />
                    </IconButton>
                </Tooltip>
            )}
            {manifest?.config !== undefined && (
                <Tooltip title="The app's own settings page">
                    <IconButton size="small" component="a" href={`${base}config/`} target="_blank" rel="noopener">
                        <TuneIcon />
                    </IconButton>
                </Tooltip>
            )}
            {manifest?.page !== undefined && (
                <Tooltip title={up ? "The visitors' page" : 'The visitors\u2019 page, once the app is running'}>
                    <span>
                        <IconButton
                            size="small"
                            component="a"
                            href={base}
                            target="_blank"
                            rel="noopener"
                            disabled={!up}
                        >
                            <VisibilityIcon />
                        </IconButton>
                    </span>
                </Tooltip>
            )}
            <Tooltip title="Remove this instance">
                <IconButton size="small" disabled={busy !== null} onClick={onRemove}>
                    <DeleteIcon />
                </IconButton>
            </Tooltip>
        </>
    );
};

/** Everything about one instance that is not on its row. Changes are saved as each field is left. */
const InstanceSettingsDialog: React.FC<{
    inst: AppInstanceStatus;
    app: InstalledApp | undefined;
    state: AppsState;
    busy: string | null;
    playerUrl: string;
    command: Command;
    onClose: () => void;
    onRemove: () => void;
}> = ({ inst, app, state, busy, playerUrl, command, onClose, onRemove }) => {
    const manifest = app?.manifest;
    const exposure = inst.exposure ?? 'public';
    return (
        <Dialog open onClose={onClose} fullWidth maxWidth="sm">
            <DialogTitleWithClose onClose={onClose}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}>
                    <Box sx={{ flex: 1, minWidth: 140, mr: 1 }}>{inst.title ?? appLabel(manifest, inst.name)}</Box>
                    <InstanceActions
                        inst={inst}
                        manifest={manifest}
                        busy={busy}
                        playerUrl={playerUrl}
                        command={command}
                        onRemove={onRemove}
                    />
                </Box>
                <Typography variant="body2" color="text.secondary">
                    {appLabel(manifest, inst.appId)}
                    {manifest ? ` v${manifest.version} · ${manifest.runtime}` : ''} · /apps/{inst.name}/
                </Typography>
            </DialogTitleWithClose>
            <DialogContent>
                {/* The title's rule zeroes the content's top padding, so the padding sits on an inner box or the labels clip. */}
                <Stack spacing={2} sx={{ pt: 1 }}>
                    {!manifest && (
                        <Alert severity="error">
                            The app <code>{inst.appId}</code> is not installed{app?.error ? `: ${app.error}` : ''}.
                        </Alert>
                    )}
                    <TextField
                        size="small"
                        label="Name shown to visitors"
                        defaultValue={inst.title ?? ''}
                        placeholder={manifest?.name}
                        onBlur={(e) => {
                            if ((e.target.value || '') !== (inst.title ?? '')) {
                                void command({ op: 'setInstance', name: inst.name, patch: { title: e.target.value } });
                            }
                        }}
                    />
                    <TextField
                        size="small"
                        multiline
                        minRows={2}
                        label="Description shown to visitors"
                        defaultValue={inst.description ?? ''}
                        placeholder={manifest?.description}
                        helperText="Say where to go to play, like “Tetris on the big tree by the nutcracker”. If left blank, the app's default will be used."
                        inputProps={{ maxLength: 300 }}
                        onBlur={(e) => {
                            if ((e.target.value || '') !== (inst.description ?? '')) {
                                void command({
                                    op: 'setInstance',
                                    name: inst.name,
                                    patch: { description: e.target.value },
                                });
                            }
                        }}
                    />
                    <Box>
                        <Typography variant="subtitle2">Who can reach it</Typography>
                        <RadioGroup
                            value={exposure}
                            onChange={(e) =>
                                void command({
                                    op: 'setInstance',
                                    name: inst.name,
                                    patch: { exposure: e.target.value as AppExposure },
                                })
                            }
                        >
                            {(Object.keys(EXPOSURE) as AppExposure[]).map((k) => (
                                <FormControlLabel
                                    key={k}
                                    value={k}
                                    control={<Radio size="small" />}
                                    disabled={busy !== null}
                                    label={
                                        <span>
                                            {EXPOSURE[k].label}{' '}
                                            <Typography component="span" variant="body2" color="text.secondary">
                                                {EXPOSURE[k].help}
                                            </Typography>
                                        </span>
                                    }
                                />
                            ))}
                        </RadioGroup>
                    </Box>
                    <InstanceAvailability inst={inst} busy={busy} command={command} />
                    <Box>
                        <Typography variant="subtitle2">Event rate limit</Typography>
                        <TextField
                            size="small"
                            type="number"
                            label="Events per minute accepted"
                            defaultValue={inst.eventsPerMinute ?? manifest?.events?.perMinute ?? 600}
                            inputProps={{ min: 1, max: 6000 }}
                            helperText="Event rate limiting may help protect your app from overload. When setting the event limit, consider actions taken by all users simultaneously, not just one."
                            onBlur={(e) => {
                                const n = Number(e.target.value);
                                if (n !== (inst.eventsPerMinute ?? manifest?.events?.perMinute ?? 600)) {
                                    void command({ op: 'setInstance', name: inst.name, patch: { eventsPerMinute: n } });
                                }
                            }}
                            sx={{ mt: 1, maxWidth: 260 }}
                        />
                    </Box>
                    {manifest?.inputs && manifest.inputs.length > 0 && (
                        <InstanceInputs
                            inst={inst}
                            inputs={manifest.inputs}
                            state={state}
                            playerUrl={playerUrl}
                            busy={busy}
                            command={command}
                        />
                    )}
                    <Divider />
                    <UsageLine usage={state.usage?.[inst.name]} />
                    <Report inst={inst} />
                </Stack>
            </DialogContent>
        </Dialog>
    );
};

/** Remove one instance, or with `count` instead of `inst`, every instance. */
const RemoveDialog: React.FC<{
    inst?: AppInstanceStatus;
    count?: number;
    command: Command;
    onClose: () => void;
}> = ({ inst, count = 0, command, onClose }) => {
    const remove = async (keepData: boolean) => {
        await command(
            inst ? { op: 'removeInstance', name: inst.name, keepData } : { op: 'removeAllInstances', keepData },
        );
        onClose();
    };
    return (
        <Dialog open onClose={onClose}>
            <DialogTitle>Remove {inst ? (inst.title ?? inst.name) : plural(count, 'instance')}?</DialogTitle>
            <DialogContent>
                <Typography>
                    {inst
                        ? 'The instance stops and its settings are forgotten.'
                        : 'They stop and their settings are forgotten.'}{' '}
                    Stored data (scores, uploads) is deleted too unless you keep it.
                </Typography>
            </DialogContent>
            <DialogActions>
                <Button onClick={onClose}>Cancel</Button>
                <Button onClick={() => void remove(true)}>Remove, keep data</Button>
                <Button color="error" variant="contained" onClick={() => void remove(false)}>
                    Remove
                </Button>
            </DialogActions>
        </Dialog>
    );
};

const Report: React.FC<{ inst: AppInstanceStatus }> = ({ inst }) => {
    const r = inst.report;
    const clock = usePlayerClock();
    const when = (t?: number) => (t ? clock.time(t) : '—');
    return (
        <Box>
            <Typography variant="subtitle2">Startup report</Typography>
            <Typography variant="body2" color="text.secondary" component="div">
                Runtime: {r.runtime ?? '—'}
                {r.runtimeVersion ? ` (${r.runtimeVersion})` : ''}
                <br />
                Port: {r.port ?? '—'} · Started: {when(r.startedAt)} · First status: {when(r.firstStatusAt)}
                {inst.pid ? ` · pid ${inst.pid}` : ''}
                {inst.restarts > 0 ? ` · ${inst.restarts} restarts` : ''}
                {r.lastExit ? <br /> : null}
                {r.lastExit ? `Last exit: ${r.lastExit}` : ''}
            </Typography>
            {r.logTail.length > 0 && (
                <Typography
                    component="pre"
                    variant="body2"
                    sx={{
                        mt: 1,
                        p: 1,
                        maxHeight: 320,
                        overflow: 'auto',
                        fontSize: 12,
                        fontFamily: 'monospace',
                        color: 'text.primary',
                        bgcolor: 'background.default',
                        border: 1,
                        borderColor: 'divider',
                        borderRadius: 1,
                        whiteSpace: 'pre-wrap',
                    }}
                >
                    {r.logTail.join('\n')}
                </Typography>
            )}
        </Box>
    );
};

// -- add an instance ------------------------------------------------------------------

/** An app the picker offers: installed, or known from a catalog and installable right here. */
interface AppChoice {
    id: string;
    label: string;
    version: string;
    description?: string;
    installed: boolean;
    /** Where it comes from; set for candidates only. */
    source?: AppInstallSource;
    origin: string;
}

const originOf = (s: AppInstallSource | undefined): string => {
    switch (s?.kind) {
        case 'contrib':
            return s.branch ? `contributed app (${s.branch})` : 'contributed app';
        case 'examples':
            return 'bundled example';
        case 'url':
            return `from ${s.url}`;
        case 'folder':
            return `from ${s.path}`;
        default:
            return 'installed by hand';
    }
};

/** Installed apps first, then whatever the catalogs offer that is not installed yet. */
function appChoices(state: AppsState): AppChoice[] {
    const out: AppChoice[] = [];
    for (const a of state.apps) {
        if (!a.manifest) continue;
        out.push({
            id: a.id,
            label: appLabel(a.manifest, a.id),
            version: a.manifest.version,
            description: a.manifest.description,
            installed: true,
            origin: originOf(a.source),
        });
    }
    const seen = new Set(out.map((c) => c.id));
    for (const c of state.catalog ?? []) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        out.push({
            id: c.id,
            label: appLabel(c, c.id),
            version: c.version,
            description: c.description,
            installed: false,
            source: c.source,
            origin: originOf(c.source),
        });
    }
    return out.sort((a, b) => Number(b.installed) - Number(a.installed) || byName(a.label, b.label));
}

/** Ask the player for the contrib list once per card, the first time a dialog needs it. */
function useContribCatalog(open: boolean, state: AppsState, command: Command): void {
    const asked = useRef(false);
    const have = (state.catalog ?? []).some((c) => c.source.kind === 'contrib');
    useEffect(() => {
        if (!open || have || asked.current) return;
        asked.current = true;
        void command({ op: 'catalog', source: { kind: 'contrib' } }, 'catalog');
    }, [open, have, command]);
}

const AddInstanceDialog: React.FC<{
    open: boolean;
    /** The app to start with, when opened from the install list. */
    preset?: string;
    state: AppsState;
    busy: string | null;
    command: Command;
    onClose: () => void;
    onInstall: () => void;
    onAdded: (name: string) => void;
}> = ({ open, preset, state, busy, command, onClose, onInstall, onAdded }) => {
    const [title, setTitle] = useState('');
    const [appId, setAppId] = useState<string | null>(null);
    useContribCatalog(open, state, command);
    const choices = useMemo(() => appChoices(state), [state]);
    const choice = choices.find((c) => c.id === appId) ?? null;
    const slug = slugify(title);
    const taken = state.instances.some((i) => i.name === slug);

    useEffect(() => {
        if (!open) return;
        setTitle('');
        const installed = choices.filter((c) => c.installed);
        setAppId(preset ?? (installed.length === 1 ? installed[0].id : null));
        // Only when the dialog opens; the list changing later must not reset a pick.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, preset]);

    return (
        <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
            <DialogTitle>Add an instance</DialogTitle>
            <DialogContent>
                {/* The title's rule zeroes the content's top padding, so the padding sits on an inner box or the labels clip. */}
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 1 }}>
                    <Autocomplete
                        size="small"
                        options={choices}
                        value={choice}
                        onChange={(_, v) => setAppId(v?.id ?? null)}
                        groupBy={(c) => (c.installed ? 'Installed' : 'Not installed')}
                        getOptionLabel={(c) => c.label}
                        isOptionEqualToValue={(a, b) => a.id === b.id}
                        filterOptions={(opts, { inputValue }) => {
                            const q = inputValue.trim().toLowerCase();
                            if (!q) return opts;
                            return opts.filter((c) =>
                                `${c.label} ${c.id} ${c.description ?? ''} ${c.origin}`.toLowerCase().includes(q),
                            );
                        }}
                        renderOption={(props, c) => (
                            <li {...props} key={c.id}>
                                <Box sx={{ display: 'flex', flexDirection: 'column' }}>
                                    <span>
                                        {c.label}{' '}
                                        <Typography component="span" variant="caption" color="text.secondary">
                                            v{c.version} · {c.origin}
                                        </Typography>
                                    </span>
                                    {c.description && (
                                        <Typography variant="caption" color="text.secondary">
                                            {c.description}
                                        </Typography>
                                    )}
                                </Box>
                            </li>
                        )}
                        renderInput={(params) => (
                            <TextField
                                {...params}
                                label="App"
                                placeholder="Search installed apps, examples and contributed apps"
                                autoFocus
                            />
                        )}
                    />
                    {busy === 'catalog' && (
                        <Typography variant="caption" color="text.secondary">
                            Fetching the list of contributed apps…
                        </Typography>
                    )}
                    {choice && !choice.installed && (
                        <Alert
                            severity="info"
                            action={
                                <Button
                                    size="small"
                                    disabled={busy !== null}
                                    startIcon={
                                        busy === `install:${choice.id}` ? (
                                            <CircularProgress size={14} />
                                        ) : (
                                            <DownloadIcon />
                                        )
                                    }
                                    onClick={() =>
                                        void command(
                                            { op: 'install', source: choice.source!, only: [choice.id] },
                                            `install:${choice.id}`,
                                        )
                                    }
                                >
                                    Install
                                </Button>
                            }
                        >
                            {choice.label} is not installed yet.
                        </Alert>
                    )}
                    <TextField
                        size="small"
                        label="Name"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="Front Tree"
                        helperText={
                            slug
                                ? taken
                                    ? `There is already an instance at /apps/${slug}/`
                                    : `Visitors see this name. Its page will be /apps/${slug}/`
                                : 'Visitors see this name; the page address is made from it.'
                        }
                        error={taken}
                    />
                </Box>
            </DialogContent>
            <DialogActions>
                <Button startIcon={<DownloadIcon />} onClick={onInstall} sx={{ mr: 'auto' }}>
                    Install or update apps
                </Button>
                <Button onClick={onClose}>Cancel</Button>
                <Button
                    variant="contained"
                    disabled={!choice?.installed || !NAME_RE.test(slug) || taken || busy !== null}
                    onClick={async () => {
                        await command({ op: 'createInstance', name: slug, appId: choice!.id, title: title.trim() });
                        onAdded(slug);
                    }}
                >
                    Add
                </Button>
            </DialogActions>
        </Dialog>
    );
};

// -- install or update apps ----------------------------------------------------------

/** One app in the install list: a package on this player, or one a source offers. */
const AppCard: React.FC<{
    title: string;
    meta: string;
    description?: string;
    error?: string;
    children: React.ReactNode;
}> = ({ title, meta, description, error, children }) => (
    <Paper variant="outlined" sx={{ px: 1.5, py: 1, display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <Box sx={{ flex: 1, minWidth: 200 }}>
            <Typography sx={{ fontWeight: 600 }}>{title}</Typography>
            {description && (
                <Typography variant="body2" color="text.secondary">
                    {description}
                </Typography>
            )}
            <Typography variant="caption" color="text.secondary">
                {meta}
            </Typography>
            {error && (
                <Typography variant="body2" color="error">
                    {error}
                </Typography>
            )}
        </Box>
        {children}
    </Paper>
);

/** A labeled way to install, with its controls to the right. */
const SourceRow: React.FC<{ title: string; text: React.ReactNode; children: React.ReactNode }> = ({
    title,
    text,
    children,
}) => (
    <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
        <Box sx={{ flex: 1, minWidth: 220 }}>
            <Typography sx={{ fontWeight: 600 }}>{title}</Typography>
            <Typography variant="body2" color="text.secondary">
                {text}
            </Typography>
        </Box>
        {children}
    </Box>
);

const InstallDialog: React.FC<{
    open: boolean;
    state: AppsState;
    busy: string | null;
    command: Command;
    onClose: () => void;
    onAddInstance: (appId: string) => void;
    onRemoveAll: () => void;
    onUninstallAll: () => void;
}> = ({ open, state, busy, command, onClose, onAddInstance, onRemoveAll, onUninstallAll }) => {
    const [query, setQuery] = useState('');
    const [branch, setBranch] = useState('');
    const [folder, setFolder] = useState('');
    const [url, setUrl] = useState('');
    useContribCatalog(open, state, command);
    const canBrowse = typeof window !== 'undefined' && typeof window.electronAPI?.selectDirectory === 'function';
    const install = (source: AppInstallSource, label: string, only?: string[]) =>
        void command({ op: 'install', source, only }, label);
    const spin = (label: string, icon: React.ReactNode) => (busy === label ? <CircularProgress size={14} /> : icon);
    const urlOk = /^https:\/\/\S+/i.test(url.trim());
    const contrib: AppInstallSource = { kind: 'contrib', branch: branch.trim() || undefined };
    const catalog = state.catalog ?? [];
    const newer = (id: string, version: string) => catalog.find((c) => c.id === id && c.version !== version);

    const q = query.trim().toLowerCase();
    const fits = (text: string) => !q || text.toLowerCase().includes(q);
    const installed = state.apps.filter((a) =>
        fits(`${appLabel(a.manifest, a.id)} ${a.id} ${a.manifest?.description ?? ''}`),
    );
    const seen = new Set(state.apps.map((a) => a.id));
    const candidates = catalog
        .filter((c) => !seen.has(c.id) && fits(`${appLabel(c, c.id)} ${c.id} ${c.description ?? ''}`))
        .sort((a, b) => byName(a.name, b.name));

    return (
        <Dialog open={open} onClose={onClose} fullWidth maxWidth="md" PaperProps={{ sx: APPS_DIALOG_PAPER_SX }}>
            <DialogTitleWithClose onClose={onClose}>Install or update apps</DialogTitleWithClose>
            <DialogContent>
                <Stack spacing={1.5} sx={{ pt: 1 }}>
                    <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
                        <TextField
                            size="small"
                            fullWidth
                            placeholder="Search apps"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            InputProps={{
                                startAdornment: (
                                    <InputAdornment position="start">
                                        <SearchIcon fontSize="small" />
                                    </InputAdornment>
                                ),
                            }}
                        />
                        <Tooltip title="Re-read the apps folder and fetch the contributed list again">
                            <span>
                                <IconButton
                                    size="small"
                                    disabled={busy !== null}
                                    onClick={async () => {
                                        await command({ op: 'rescan' });
                                        await command({ op: 'catalog', source: contrib }, 'catalog');
                                    }}
                                >
                                    <RefreshIcon />
                                </IconButton>
                            </span>
                        </Tooltip>
                    </Box>
                    {busy === 'catalog' && (
                        <Typography variant="caption" color="text.secondary">
                            Fetching the list of contributed apps…
                        </Typography>
                    )}

                    {installed.length === 0 && candidates.length === 0 && (
                        <Typography color="text.secondary" variant="body2">
                            {q
                                ? 'Nothing matches.'
                                : 'No apps yet. Apps are small programs that run next to the player: games on a matrix, messages from visitors’ phones, props they can light up.'}
                        </Typography>
                    )}
                    {installed.map((a) => {
                        const avail = a.manifest && newer(a.id, a.manifest.version);
                        return (
                            <AppCard
                                key={a.id}
                                title={appLabel(a.manifest, a.id)}
                                description={a.manifest?.description}
                                meta={`Installed${a.manifest ? ` v${a.manifest.version} · ${a.manifest.runtime}` : ''} · ${originOf(a.source)}${avail ? ` · v${avail.version} available` : ''}`}
                                error={a.error}
                            >
                                {a.manifest && (
                                    <Button
                                        size="small"
                                        startIcon={<AddIcon />}
                                        disabled={busy !== null}
                                        onClick={() => onAddInstance(a.id)}
                                    >
                                        Add instance
                                    </Button>
                                )}
                                {a.source && (
                                    <Tooltip title="Stop its instances, fetch the package again from where it came, start them again">
                                        <span>
                                            <Button
                                                size="small"
                                                startIcon={spin(`update:${a.id}`, <UpdateIcon />)}
                                                disabled={busy !== null}
                                                onClick={() =>
                                                    void command({ op: 'update', appId: a.id }, `update:${a.id}`)
                                                }
                                            >
                                                Update
                                            </Button>
                                        </span>
                                    </Tooltip>
                                )}
                                <Tooltip title="Uninstall the package. Its instances stay listed until you remove them.">
                                    <span>
                                        <IconButton
                                            size="small"
                                            disabled={busy !== null}
                                            onClick={() => void command({ op: 'uninstall', appId: a.id })}
                                        >
                                            <DeleteIcon />
                                        </IconButton>
                                    </span>
                                </Tooltip>
                            </AppCard>
                        );
                    })}
                    {candidates.map((c) => (
                        <AppCard
                            key={c.id}
                            title={appLabel(c, c.id)}
                            description={c.description}
                            meta={`Not installed · v${c.version} · ${c.runtime} · ${originOf(c.source)}`}
                        >
                            <Button
                                size="small"
                                startIcon={spin(`install:${c.id}`, <DownloadIcon />)}
                                disabled={busy !== null}
                                onClick={() => install(c.source, `install:${c.id}`, [c.id])}
                            >
                                Install
                            </Button>
                        </AppCard>
                    ))}

                    <Divider sx={{ pt: 0.5 }}>Sources</Divider>
                    <Typography variant="body2" color="text.secondary">
                        Installing an app that is already installed replaces it: its instances are stopped, the package
                        is swapped, and they start again. Apps run with the player's own permissions, so install only
                        what you trust.
                    </Typography>
                    <SourceRow
                        title="Example apps"
                        text={
                            state.hasExamples
                                ? 'The samples that ship with the player: games and small demos of the overlay, scene, audio and input APIs.'
                                : 'This player has no bundled examples.'
                        }
                    >
                        <Button
                            variant="outlined"
                            size="small"
                            startIcon={spin('install:examples', <DownloadIcon />)}
                            disabled={busy !== null || !state.hasExamples}
                            onClick={() => install({ kind: 'examples' }, 'install:examples')}
                        >
                            Install or update all
                        </Button>
                    </SourceRow>
                    <SourceRow
                        title="Contributed apps"
                        text={
                            <>
                                Apps shared by other show owners, fetched from the{' '}
                                <a
                                    href="https://github.com/ezpixelplayer/ezplayer-contrib"
                                    target="_blank"
                                    rel="noopener"
                                >
                                    ezplayer-contrib
                                </a>{' '}
                                repository. Leave the branch blank for the released ones.
                            </>
                        }
                    >
                        <TextField
                            size="small"
                            label="Branch"
                            placeholder="main"
                            value={branch}
                            onChange={(e) => setBranch(e.target.value)}
                            sx={{ width: 140 }}
                        />
                        <Button
                            variant="outlined"
                            size="small"
                            startIcon={spin('install:contrib', <DownloadIcon />)}
                            disabled={busy !== null}
                            onClick={() => install(contrib, 'install:contrib')}
                        >
                            Install or update all
                        </Button>
                    </SourceRow>
                    <SourceRow
                        title="A folder on the player computer"
                        text={
                            <>
                                A folder holding an <code>ezapp.json</code>. The player copies it into the show folder.
                            </>
                        }
                    >
                        <TextField
                            size="small"
                            sx={{ flex: 1, minWidth: 200 }}
                            label="Folder"
                            value={folder}
                            onChange={(e) => setFolder(e.target.value)}
                            placeholder={canBrowse ? 'Browse, or type a path' : 'A path on the player computer'}
                        />
                        {canBrowse && (
                            <IconButton
                                size="small"
                                disabled={busy !== null}
                                aria-label="browse"
                                onClick={async () => {
                                    const picked = await window.electronAPI!.selectDirectory({
                                        title: 'Pick the app folder',
                                    });
                                    if (picked?.[0]) setFolder(picked[0]);
                                }}
                            >
                                <FolderOpenIcon />
                            </IconButton>
                        )}
                        <Button
                            variant="outlined"
                            size="small"
                            startIcon={spin('install:folder', <DownloadIcon />)}
                            disabled={busy !== null || folder.trim() === ''}
                            onClick={() => install({ kind: 'folder', path: folder.trim() }, 'install:folder')}
                        >
                            Install
                        </Button>
                    </SourceRow>
                    <SourceRow
                        title="A GitHub repository or .tar.gz link"
                        text={
                            <>
                                A repository address (a <code>/tree/branch</code> link picks that branch) or a direct
                                archive link. Every app found in it is installed.
                            </>
                        }
                    >
                        <TextField
                            size="small"
                            sx={{ flex: 1, minWidth: 200 }}
                            label="https://github.com/owner/repo"
                            value={url}
                            onChange={(e) => setUrl(e.target.value)}
                            error={url.trim() !== '' && !urlOk}
                        />
                        <Button
                            variant="outlined"
                            size="small"
                            startIcon={spin('install:url', <DownloadIcon />)}
                            disabled={busy !== null || !urlOk}
                            onClick={() => install({ kind: 'url', url: url.trim() }, 'install:url')}
                        >
                            Install
                        </Button>
                    </SourceRow>

                    <Divider sx={{ pt: 0.5 }}>Clean up</Divider>
                    <SourceRow
                        title="Start over"
                        text="Remove every instance, or delete every app package. Each asks first."
                    >
                        <Button
                            size="small"
                            color="error"
                            disabled={busy !== null || state.instances.length === 0}
                            onClick={onRemoveAll}
                        >
                            Remove all instances
                        </Button>
                        <Button
                            size="small"
                            color="error"
                            disabled={busy !== null || state.apps.length === 0}
                            onClick={onUninstallAll}
                        >
                            Uninstall all apps
                        </Button>
                    </SourceRow>
                </Stack>
            </DialogContent>
        </Dialog>
    );
};

// -- options ------------------------------------------------------------------------

const OptionsDialog: React.FC<{
    open: boolean;
    state: AppsState;
    busy: string | null;
    playerUrl: string;
    command: Command;
    onClose: () => void;
}> = ({ open, state, busy, playerUrl, command, onClose }) => (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="md" PaperProps={{ sx: APPS_DIALOG_PAPER_SX }}>
        <DialogTitleWithClose onClose={onClose}>App options</DialogTitleWithClose>
        <DialogContent>
            <Stack spacing={1.5} sx={{ pt: 1 }}>
                <SectionCard title="Defaults for apps">
                    <DefaultsSection state={state} busy={busy} command={command} />
                </SectionCard>
                <SectionCard title="Availability schedule">
                    <AvailabilitySection state={state} busy={busy} command={command} />
                </SectionCard>
                <SectionCard title="Inputs">
                    <InputsSection state={state} busy={busy} playerUrl={playerUrl} command={command} />
                </SectionCard>
                <SectionCard title="Runtimes">
                    <RuntimeSection state={state} busy={busy} command={command} />
                </SectionCard>
            </Stack>
        </DialogContent>
    </Dialog>
);

/** What every app assumes unless its own settings say otherwise; apps read these from the player. */
const DefaultsSection: React.FC<{ state: AppsState; busy: string | null; command: Command }> = ({
    state,
    busy,
    command,
}) => {
    const d = state.defaults;
    const set = (patch: Partial<AppDefaults>) => void command({ op: 'setDefaults', defaults: patch });
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            <Typography color="text.secondary" variant="body2">
                Apps read these from the player instead of asking for them one app at a time.
            </Typography>
            <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
                <FormControl size="small" sx={{ minWidth: 180 }}>
                    <InputLabel id="apps-fps">Frame rate</InputLabel>
                    <Select
                        labelId="apps-fps"
                        label="Frame rate"
                        value={APP_FPS_CHOICES.includes(d.fps) ? d.fps : 'other'}
                        disabled={busy !== null}
                        onChange={(e) => {
                            if (e.target.value !== 'other') set({ fps: Number(e.target.value) });
                        }}
                    >
                        {APP_FPS_CHOICES.map((n) => (
                            <MenuItem key={n} value={n}>
                                {n} fps
                            </MenuItem>
                        ))}
                        {!APP_FPS_CHOICES.includes(d.fps) && <MenuItem value="other">{d.fps} fps</MenuItem>}
                    </Select>
                </FormControl>
                <TextField
                    size="small"
                    type="number"
                    label="Idle minutes"
                    defaultValue={d.idleMinutes}
                    inputProps={{ min: 0, max: 1440 }}
                    disabled={busy !== null}
                    helperText="Give the display back after this long without visitors; 0 keeps it."
                    onBlur={(e) => {
                        const n = Number(e.target.value);
                        if (Number.isFinite(n) && n !== d.idleMinutes) set({ idleMinutes: n });
                    }}
                    sx={{ width: 200 }}
                />
            </Box>
            <Typography color="text.secondary" variant="caption">
                20 and 40 fps line up with most sequences. Apps get these as EZP_FPS and EZP_IDLE_MINUTES when they
                start, and the live values from /api/ezp/apps/defaults.
            </Typography>
        </Box>
    );
};

const APP_FPS_CHOICES = [10, 20, 25, 30, 40, 50, 60];

const SectionCard: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
    <Paper variant="outlined" sx={{ p: 1.5 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 600, mb: 1 }}>
            {title}
        </Typography>
        {children}
    </Paper>
);

// -- availability -------------------------------------------------------------------

/** The default time windows every instance follows unless it has its own. */
const AvailabilitySection: React.FC<{ state: AppsState; busy: string | null; command: Command }> = ({
    state,
    busy,
    command,
}) => (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Typography color="text.secondary" variant="body2">
            When enabled instances run. Outside these time windows an instance is stopped and the show page does not
            list it. Each instance follows this schedule unless it has its own, set in its settings.
        </Typography>
        <WindowListEditor
            schedule={state.defaultSchedule}
            noun="time window"
            emptyText="Always, whenever the instance is enabled. Add a time window to limit that."
            disabled={busy !== null}
            onChange={(schedule) => void command({ op: 'setDefaultSchedule', schedule })}
        />
    </Box>
);

/** One instance's choice: the default time windows, or its own (none means always). */
const InstanceAvailability: React.FC<{ inst: AppInstanceStatus; busy: string | null; command: Command }> = ({
    inst,
    busy,
    command,
}) => {
    const own = inst.schedule !== undefined;
    const set = (schedule: CloudPollScheduleEntry[] | null) =>
        void command({ op: 'setInstance', name: inst.name, patch: { schedule } });
    return (
        <Box>
            <Typography variant="subtitle2">Availability schedule</Typography>
            <RadioGroup row value={own ? 'own' : 'default'} onChange={(e) => set(e.target.value === 'own' ? [] : null)}>
                <FormControlLabel
                    value="default"
                    control={<Radio size="small" />}
                    label="The default schedule (under Options)"
                    disabled={busy !== null}
                />
                <FormControlLabel
                    value="own"
                    control={<Radio size="small" />}
                    label="Its own time windows"
                    disabled={busy !== null}
                />
            </RadioGroup>
            {own && (
                <WindowListEditor
                    schedule={inst.schedule ?? []}
                    noun="time window"
                    emptyText="Always, whenever enabled. Add a time window to limit that."
                    disabled={busy !== null}
                    onChange={set}
                />
            )}
        </Box>
    );
};

// -- usage --------------------------------------------------------------------------

/** "20 s", "48 min", "3 h 12 min", "2.5 days". */
function fmtDuration(ms: number): string {
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s} s`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60);
    if (h < 48) return `${h} h ${m % 60} min`;
    return `${(h / 24).toFixed(1)} days`;
}

function fmtAgo(at: number): string {
    const s = Math.max(0, Math.round((Date.now() - at) / 1000));
    if (s < 60) return 'just now';
    const m = Math.round(s / 60);
    if (m < 90) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 48) return `${h} h ago`;
    return `${Math.round(h / 24)} days ago`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** One line of what the player counted for an instance; nothing until it has run or been visited. */
const UsageLine: React.FC<{ usage: AppUsage | undefined }> = ({ usage }) => {
    if (!usage || (usage.runs === 0 && usage.requests === 0 && usage.sent === 0)) return null;
    const share = usage.runMs > 0 ? Math.round((100 * usage.activeMs) / usage.runMs) : 0;
    return (
        <Typography variant="body2" color="text.secondary">
            Ran {fmtDuration(usage.runMs)} over {plural(usage.runs, 'start')} · active {fmtDuration(usage.activeMs)} (
            {share}%) · {plural(usage.requests, 'visitor request')}, {plural(usage.events, 'event')} received
            {usage.sent > 0 ? `, ${plural(usage.sent, 'input')} sent` : ''}
            {usage.lastActiveAt ? ` · last active ${fmtAgo(usage.lastActiveAt)}` : ''}
        </Typography>
    );
};

interface UsageRow extends AppUsage {
    instance: string;
    /** The instance's title, or its name once it is removed. */
    name: string;
    app: string;
    removed: boolean;
}

/** Every instance's counts, removed ones included, most active first. */
const UsageSection: React.FC<{
    state: AppsState;
    appsById: Map<string, InstalledApp>;
    busy: string | null;
    command: Command;
}> = ({ state, appsById, busy, command }) => {
    const [confirm, setConfirm] = useState(false);
    const rows = useMemo(() => {
        const out: UsageRow[] = [];
        for (const [instance, u] of Object.entries(state.usage ?? {})) {
            const inst = state.instances.find((i) => i.name === instance);
            out.push({
                ...u,
                instance,
                name: inst?.title ?? instance,
                app: appLabel(appsById.get(u.appId)?.manifest, u.appId),
                removed: !inst,
            });
        }
        return out.sort(
            (a, b) => b.activeMs - a.activeMs || b.requests + b.sent - (a.requests + a.sent) || b.runMs - a.runMs,
        );
    }, [state.usage, state.instances, appsById]);

    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                <Typography color="text.secondary" variant="body2">
                    Counted by the player for every instance, removed ones included.
                </Typography>
                {rows.length > 0 &&
                    (confirm ? (
                        <Box sx={{ display: 'flex', gap: 1 }}>
                            <Button size="small" onClick={() => setConfirm(false)}>
                                Keep
                            </Button>
                            <Button
                                size="small"
                                color="error"
                                variant="contained"
                                disabled={busy !== null}
                                onClick={() => {
                                    setConfirm(false);
                                    void command({ op: 'resetUsage' });
                                }}
                            >
                                Reset every count
                            </Button>
                        </Box>
                    ) : (
                        <Button size="small" disabled={busy !== null} onClick={() => setConfirm(true)}>
                            Reset
                        </Button>
                    ))}
            </Box>
            {rows.length === 0 ? (
                <Typography color="text.secondary" variant="body2">
                    Nothing has run yet.
                </Typography>
            ) : (
                <Table size="small">
                    <TableHead>
                        <TableRow>
                            <TableCell>Instance</TableCell>
                            <TableCell align="right">Active</TableCell>
                            <TableCell align="right">Ran</TableCell>
                            <TableCell align="right">Starts</TableCell>
                            <TableCell align="right">Visitor requests</TableCell>
                            <TableCell align="right">Events received</TableCell>
                            <TableCell align="right">Inputs sent</TableCell>
                        </TableRow>
                    </TableHead>
                    <TableBody>
                        {rows.map((r) => (
                            <TableRow key={r.instance}>
                                <TableCell>
                                    {r.name}
                                    {r.removed ? ' (removed)' : ''}{' '}
                                    <Typography component="span" variant="caption" color="text.secondary">
                                        {r.app}
                                    </Typography>
                                </TableCell>
                                <TableCell align="right">{fmtDuration(r.activeMs)}</TableCell>
                                <TableCell align="right">{fmtDuration(r.runMs)}</TableCell>
                                <TableCell align="right">{r.runs.toLocaleString()}</TableCell>
                                <TableCell align="right">{r.requests.toLocaleString()}</TableCell>
                                <TableCell align="right">{r.events.toLocaleString()}</TableCell>
                                <TableCell align="right">{r.sent.toLocaleString()}</TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            )}
        </Box>
    );
};

// -- inputs -------------------------------------------------------------------------

/** "just now", "40 s ago", "3 min ago". */
function ago(ms: number): string {
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 5) return 'just now';
    if (s < 90) return `${s} s ago`;
    const m = Math.round(s / 60);
    if (m < 90) return `${m} min ago`;
    return `${Math.round(m / 60)} h ago`;
}

const FEED_RE = /^[a-z0-9][a-z0-9-]{0,39}\/[a-z0-9][a-z0-9-]{0,39}$/;
const feedKey = (m: { source: string; name: string }) => `${m.source}/${m.name}`;
/** Where senders post, spelled out with this player's address. */
const inputsUrl = (playerUrl: string) => `${playerUrl}/api/ezp/inputs/<source>/<name>`;

/** Pick lists read best in name order, "Arch 2" before "Arch 10". */
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** What a sender sends, in words. */
const SHAPE_WORDS: Record<AppRecentInput['shape'], string> = {
    none: 'no value',
    boolean: 'on/off',
    number: 'a number',
    text: 'text',
    object: 'an object',
};
/** What an input takes, in words. */
const KIND_WORDS: Record<AppInputDecl['kind'], string> = {
    event: 'a press',
    value: 'a level',
    text: 'text',
    object: 'an object',
};

/** A heard feed that sends what the input takes, as the picker offers it. */
interface FeedOption {
    key: string;
}

/** In an instance's settings: what drives each input the app declares, with a picker for one more feed. */
const InstanceInputs: React.FC<{
    inst: AppInstanceStatus;
    inputs: AppInputDecl[];
    state: AppsState;
    playerUrl: string;
    busy: string | null;
    command: Command;
}> = ({ inst, inputs, state, playerUrl, busy, command }) => {
    const mappings = state.inputMappings;
    const heard = state.recentInputs ?? [];
    const save = (next: AppInputMapping[]) => void command({ op: 'setInputMappings', mappings: next });
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <Typography variant="subtitle2">Inputs</Typography>
            <Typography color="text.secondary" variant="body2">
                Some apps allow inputs from other apps or external sources (sent to <code>{inputsUrl(playerUrl)}</code>
                ). This app accepts the following events:
            </Typography>
            {inputs.map((inp) => {
                const feeds = mappings.filter((m) => m.instance === inst.name && m.input === inp.name);
                const have = new Set(feeds.map(feedKey));
                // Only feeds that send what this input takes are offered.
                const options = heard
                    .filter((r) => !have.has(feedKey(r)) && inputAccepts(inp.kind, r.shape, r.lastValue))
                    .map((r) => ({ key: feedKey(r) }));
                return (
                    <Box key={inp.name} sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                        <Typography variant="body2" sx={{ minWidth: 110 }}>
                            <code>{inp.name}</code>{' '}
                            <Typography component="span" variant="caption" color="text.secondary">
                                {inp.kind}
                            </Typography>
                        </Typography>
                        <FeedPicker
                            options={options}
                            disabled={busy !== null}
                            onPick={(k) => {
                                const [source, name] = k.split('/');
                                save([...mappings, { source, name, instance: inst.name, input: inp.name }]);
                            }}
                        />
                        {feeds.map((m) => (
                            <Chip
                                key={feedKey(m)}
                                size="small"
                                label={feedKey(m)}
                                disabled={busy !== null}
                                onDelete={() => save(mappings.filter((x) => x !== m))}
                            />
                        ))}
                        {feeds.length === 0 && <Chip size="small" variant="outlined" label="not wired" />}
                    </Box>
                );
            })}
        </Box>
    );
};

/** A `source/name` box with the fitting feeds the player has heard as suggestions; Enter or a pick adds the feed. */
const FeedPicker: React.FC<{ options: FeedOption[]; disabled: boolean; onPick: (key: string) => void }> = ({
    options,
    disabled,
    onPick,
}) => {
    const [text, setText] = useState('');
    const valid = FEED_RE.test(text);
    const sorted = [...options].sort((a, b) => byName(a.key, b.key));
    const pick = (key: string) => {
        if (!FEED_RE.test(key)) return;
        onPick(key);
        setText('');
    };
    return (
        <Autocomplete
            freeSolo
            size="small"
            disabled={disabled}
            options={sorted}
            getOptionLabel={(o) => (typeof o === 'string' ? o : o.key)}
            value={null}
            inputValue={text}
            onInputChange={(_, v) => setText((v ?? '').toLowerCase())}
            onChange={(_, v) => {
                if (typeof v === 'string') pick(v);
                else if (v) pick(v.key);
            }}
            renderOption={(props, o) => (
                <li {...props} key={o.key}>
                    <code>{o.key}</code>
                </li>
            )}
            sx={{ width: 230 }}
            renderInput={(params) => (
                <TextField {...params} label="Add a feed" placeholder="source/name" error={text !== '' && !valid} />
            )}
        />
    );
};

/** The other end: what has posted to this player lately and where each one goes. */
const InputsSection: React.FC<{ state: AppsState; busy: string | null; playerUrl: string; command: Command }> = ({
    state,
    busy,
    playerUrl,
    command,
}) => {
    const recent = state.recentInputs ?? [];
    const appsById = useMemo(() => new Map(state.apps.map((a) => [a.id, a])), [state.apps]);
    const titleOf = (instance: string) => state.instances.find((i) => i.name === instance)?.title ?? instance;
    // An app that posted with its token is named; anything else is known by its address.
    const sentBy = (s: AppInputSender | undefined) =>
        s?.instance ? `, sent by ${titleOf(s.instance)}` : s?.address ? `, from ${s.address}` : '';
    // Every input every instance declares, so a heard post can be wired from here too.
    const targets = state.instances
        .flatMap((i) =>
            (appsById.get(i.appId)?.manifest?.inputs ?? []).map((inp) => ({
                instance: i.name,
                title: i.title ?? i.name,
                input: inp.name,
                kind: inp.kind,
            })),
        )
        .sort((a, b) => byName(a.title, b.title) || byName(a.input, b.input));
    const save = (next: AppInputMapping[]) => void command({ op: 'setInputMappings', mappings: next });

    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            <Typography color="text.secondary" variant="body2">
                Recent input events received (posted to <code>{inputsUrl(playerUrl)}</code>) are listed below. This
                should help in diagnosing whether EZPlayer is receiving your input events. Once input events have been
                received, you can map them to one or more target apps. (You can also wire inputs in each instance's
                settings.)
            </Typography>
            {recent.length === 0 && (
                <Typography color="text.secondary" variant="body2">
                    No input events have been received since the player started.
                </Typography>
            )}
            {recent.slice(0, 12).map((r) => {
                const key = feedKey(r);
                const to = state.inputMappings.filter((m) => m.source === r.source && m.name === r.name);
                const wired = new Set(to.map((m) => `${m.instance}/${m.input}`));
                const open = targets.filter((t) => !wired.has(`${t.instance}/${t.input}`));
                return (
                    <Box key={key} sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                        <Typography variant="body2">
                            <code>{key}</code> · {r.count} {r.count === 1 ? 'post' : 'posts'}, last {ago(r.lastAt)}
                            {sentBy(r.sender)}
                            {r.lastValue !== undefined && (
                                <Typography component="span" variant="caption" color="text.secondary">
                                    {' '}
                                    {r.lastValue}
                                </Typography>
                            )}
                        </Typography>
                        {to.map((m) => (
                            <Chip
                                key={`${m.instance}/${m.input}`}
                                size="small"
                                label={`→ ${titleOf(m.instance)} · ${m.input}`}
                                disabled={busy !== null}
                                onDelete={() => save(state.inputMappings.filter((x) => x !== m))}
                            />
                        ))}
                        {to.length === 0 && (
                            <Chip size="small" variant="outlined" color="warning" label="nothing listens" />
                        )}
                        {open.length > 0 && !open.some((t) => inputAccepts(t.kind, r.shape, r.lastValue)) && (
                            <Chip
                                size="small"
                                variant="outlined"
                                label={`sends ${SHAPE_WORDS[r.shape] ?? r.shape}; no input takes that`}
                            />
                        )}
                        {open.length > 0 && (
                            <FormControl size="small" sx={{ minWidth: 200 }} disabled={busy !== null}>
                                <InputLabel id={`apps-wire-${key}`}>
                                    {to.length ? 'Also send to…' : 'Send to…'}
                                </InputLabel>
                                <Select
                                    labelId={`apps-wire-${key}`}
                                    label={to.length ? 'Also send to…' : 'Send to…'}
                                    value=""
                                    onChange={(e) => {
                                        const t = open.find((x) => `${x.instance}/${x.input}` === e.target.value);
                                        if (t) {
                                            save([
                                                ...state.inputMappings,
                                                {
                                                    source: r.source,
                                                    name: r.name,
                                                    instance: t.instance,
                                                    input: t.input,
                                                },
                                            ]);
                                        }
                                    }}
                                >
                                    {open.map((t) => {
                                        const fits = inputAccepts(t.kind, r.shape, r.lastValue);
                                        return (
                                            <MenuItem
                                                key={`${t.instance}/${t.input}`}
                                                value={`${t.instance}/${t.input}`}
                                                disabled={!fits}
                                            >
                                                {t.title} · {t.input} ({KIND_WORDS[t.kind] ?? t.kind}
                                                {fits ? '' : `; sends ${SHAPE_WORDS[r.shape] ?? r.shape}`})
                                            </MenuItem>
                                        );
                                    })}
                                </Select>
                            </FormControl>
                        )}
                    </Box>
                );
            })}
        </Box>
    );
};

// -- runtime ------------------------------------------------------------------------

const RuntimeSection: React.FC<{ state: AppsState; busy: string | null; command: Command }> = ({
    state,
    busy,
    command,
}) => {
    const [typed, setTyped] = useState<string | null>(null);
    const value = typed ?? state.pythonPath ?? '';
    const candidates = state.pythonCandidates ?? [];
    const canBrowse = typeof window !== 'undefined' && typeof window.electronAPI?.selectFiles === 'function';
    const save = (p: string) => {
        setTyped(null);
        void command({ op: 'setPythonPath', path: p }, 'python');
    };
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <Typography color="text.secondary" variant="body2">
                JavaScript apps run with the player's own Node. Python apps need Python 3 on this computer; the player
                finds one on the PATH unless you point it at a particular one. A path is saved only after it answers as
                a Python 3.
            </Typography>
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                <TextField
                    size="small"
                    label="Python 3 executable"
                    value={value}
                    placeholder="python3 on the PATH"
                    disabled={busy !== null}
                    onChange={(e) => setTyped(e.target.value)}
                    sx={{ flex: 1, minWidth: 280 }}
                />
                {canBrowse && (
                    <Button
                        variant="outlined"
                        startIcon={<FolderOpenIcon />}
                        disabled={busy !== null}
                        onClick={async () => {
                            const picked = await window.electronAPI!.selectFiles({
                                title: 'Pick the Python executable',
                            });
                            if (picked?.[0]) save(picked[0]);
                        }}
                    >
                        Browse
                    </Button>
                )}
                <Button
                    variant="outlined"
                    disabled={busy !== null}
                    onClick={() => void command({ op: 'findPython' }, 'findPython')}
                >
                    {busy === 'findPython' ? <CircularProgress size={18} /> : 'Find Pythons'}
                </Button>
                <Button variant="contained" disabled={busy !== null || typed === null} onClick={() => save(value)}>
                    {busy === 'python' ? <CircularProgress size={18} /> : 'Save'}
                </Button>
            </Box>
            {state.pythonCandidates && (
                <Box>
                    {candidates.length === 0 ? (
                        <Typography variant="body2" color="text.secondary">
                            No Python 3 was found. Install it from python.org (on Windows, tick "Add python.exe to
                            PATH").
                        </Typography>
                    ) : (
                        <Stack spacing={0.5}>
                            {candidates.map((c) => (
                                <Box key={c.path} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                    <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
                                        {c.path}
                                    </Typography>
                                    <Typography variant="body2" color="text.secondary">
                                        {c.version}
                                    </Typography>
                                    <Button
                                        size="small"
                                        disabled={busy !== null || state.pythonPath === c.path}
                                        onClick={() => save(c.path)}
                                    >
                                        {state.pythonPath === c.path ? 'In use' : 'Use this one'}
                                    </Button>
                                </Box>
                            ))}
                        </Stack>
                    )}
                </Box>
            )}
        </Box>
    );
};
