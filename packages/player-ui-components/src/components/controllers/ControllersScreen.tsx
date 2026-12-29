import { usePlayerClock } from '../../hooks/usePlayerTimeZone';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
    Box as MuiBox,
    Button,
    Card,
    Checkbox,
    Chip,
    CircularProgress,
    Collapse,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    FormControlLabel,
    IconButton,
    LinearProgress,
    ListItemIcon,
    ListItemText,
    Menu,
    MenuItem,
    Popover,
    Stack,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
    TableSortLabel,
    TextField,
    ToggleButton,
    ToggleButtonGroup,
    Tooltip,
    Typography,
} from '@mui/material';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import KeyboardArrowRightIcon from '@mui/icons-material/KeyboardArrowRight';
import RefreshIcon from '@mui/icons-material/Refresh';
import RadarIcon from '@mui/icons-material/Radar';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import StopIcon from '@mui/icons-material/Stop';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import SyncProblemIcon from '@mui/icons-material/SyncProblem';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline';
import HourglassEmptyIcon from '@mui/icons-material/HourglassEmpty';
import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import FiberManualRecordOutlinedIcon from '@mui/icons-material/FiberManualRecordOutlined';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import SendIcon from '@mui/icons-material/Send';
import ListAltIcon from '@mui/icons-material/ListAlt';
import EditIcon from '@mui/icons-material/Edit';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import PublishIcon from '@mui/icons-material/Publish';
import PowerSettingsNewIcon from '@mui/icons-material/PowerSettingsNew';
import AddIcon from '@mui/icons-material/Add';
import CompareArrowsIcon from '@mui/icons-material/CompareArrows';
import AccountTreeIcon from '@mui/icons-material/AccountTree';
import EventNoteIcon from '@mui/icons-material/EventNote';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutline';
import { PageHeader } from '@ezplayer/shared-ui-components';
import { Box } from '../box/Box';
import { CompactDialog } from '../dialog/CompactDialog';
import { PortVisualizerDialog } from './PortVisualizerDialog';
import { RewireDialog } from '../test-tweak/WiringDialog';
import type { AppDispatch, RootState } from '../../store/Store';
import { issueControllerCommand } from '../../store/slices/ControllerOpsStore';
import { callImmediateCommand } from '../../store/slices/RuntimeStore';
import { useFrameServerUrl } from '../../hooks/useFrameServerUrl';
import {
    reconcileControllers,
    reconcilePorts,
    nodeCountLabel,
    reconcileSerialPorts,
    reconcilePanelMatrices,
    reconcileVirtualMatrices,
    hasPortDrift,
    hasExtraConfig,
    portDriftSeverity,
    reconcileInputs,
    contentRoleOf,
    contentFamilyOf,
    overlayHealth,
    findOffNetworkControllers,
    effectiveMaxFps,
    effectiveForceLocalIP,
    isPlaybackActive,
    isPlayerOnlyRecord,
    needsContentDelivery,
    portSettingsCheck,
    takesLiveData,
} from '@ezplayer/ezplayer-core';
import { ContentDistributionDialog } from '../content-dist/ContentDistributionDialog';
import { contentStatusLines, contentTargets } from '../content-dist/contentDistHelpers';
import type {
    CardScheduleMode,
    ControllerCommand,
    ControllerDetailNode,
    ControllerDeviceAction,
    ControllerGridRow,
    ControllerHealth,
    ControllerOp,
    ControllerRecordState,
    DiscoveredController,
    EzpControllerRecordPatch,
    ControllerActiveState,
    PortReconcile,
    PortDriftKind,
    PortDriftSeverity,
    PortSettingsManagement,
    PortSettingsOwner,
    PortSettingsValues,
    SerialPortReconcile,
    PanelMatrixReconcile,
    VirtualMatrixReconcile,
} from '@ezplayer/ezplayer-core';

type Depth = 'sweep' | 'identify' | 'full';
type SortKey = 'state' | 'enabled' | 'name' | 'ip' | 'type';

/** Sort order for the State column: what you're most likely acting on first. */
const STATE_RANK: Record<ControllerRecordState, number> = {
    present: 0,
    presumed: 1,
    unregistered: 2,
    absent: 3,
    unknown: 4,
};

const ipKey = (ip: string): number => ip.split('.').reduce((acc, o) => acc * 256 + (Number(o) || 0), 0);
const sourceRank = (d: DiscoveredController): number => (d.source.via === 'direct' ? 0 : 1);

function provenance(d: DiscoveredController): string {
    if (d.source.via === 'fpp-proxy') return `via ${d.source.proxy}`;
    if (d.source.via === 'ezp') return `via ezp ${d.source.host}`;
    return '';
}

/** Electron renderer — runs on the player, so it reaches controllers directly. */
const isDesktop = (): boolean => typeof window !== 'undefined' && !!window.electronAPI;

/** URL to the controller's own web UI. Desktop goes direct; web/cloud routes
 *  through the player's `/proxy/<ip>/` bridge; ezp-federated devices have no link. */
function controllerUrl(d: DiscoveredController, serverBase: string | undefined): string | undefined {
    if (isDesktop()) {
        if (d.source.via === 'direct') return `http://${d.ip}/`;
        if (d.source.via === 'fpp-proxy') return `http://${d.source.proxy}/proxy/${d.ip}/`;
        return undefined;
    }
    if (!serverBase) return undefined;
    const base = serverBase.replace(/\/$/, '');
    if (d.source.via === 'fpp-proxy') return `${base}/proxy/${d.source.proxy}/proxy/${d.ip}/`;
    if (d.source.via === 'ezp') return undefined;
    return `${base}/proxy/${d.ip}/`;
}

/** URL for a known record's address when no scanned device backs the row. */
function addressUrl(address: string, serverBase: string | undefined): string | undefined {
    if (!address) return undefined;
    if (isDesktop()) return `http://${address}/`;
    if (!serverBase) return undefined;
    return `${serverBase.replace(/\/$/, '')}/proxy/${address}/`;
}

function openUrl(url: string): void {
    if (window.electronAPI?.openExternal) window.electronAPI.openExternal(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
}

/** One row action, rendered as a kebab menu item. */
interface RowAction {
    key: string;
    label: string;
    icon: React.ReactNode;
    onClick: () => void;
    color?: 'warning' | 'error';
    disabled?: boolean;
    /** Hover text, for actions whose consequences aren't obvious. */
    title?: string;
}

/** Renders any driver's detail tree. */
const DetailTree: React.FC<{ nodes: ControllerDetailNode[]; depth?: number }> = ({ nodes, depth = 0 }) => (
    <MuiBox component="ul" sx={{ listStyle: 'none', pl: depth ? 2 : 0, m: 0 }}>
        {nodes.map((n, i) => (
            <MuiBox component="li" key={`${n.label}-${i}`} sx={{ py: 0.25 }}>
                <Typography variant="body2" component="span" sx={{ color: 'text.secondary' }}>
                    {n.label}
                </Typography>
                {n.value !== undefined && n.value !== '' && (
                    <Typography variant="body2" component="span" sx={{ ml: 1, fontFamily: 'monospace' }}>
                        {String(n.value)}
                    </Typography>
                )}
                {n.children?.length ? <DetailTree nodes={n.children} depth={depth + 1} /> : null}
            </MuiBox>
        ))}
    </MuiBox>
);

/** Canonical section order for the detail fold-out. */
const SECTION_ORDER = ['Basic', 'Losing data', 'Operational', 'Show stats', 'Models & Ports', 'Errors', 'Other'];

/** Label → section fallback for detail trees without `kind: 'section'`. */
const LABEL_SECTION: Record<string, string> = {
    Vendor: 'Basic',
    Model: 'Basic',
    Driver: 'Basic',
    Firmware: 'Basic',
    'Firmware available': 'Basic',
    Hostname: 'Basic',
    IP: 'Basic',
    Mode: 'Operational',
    Operation: 'Operational',
    'Uptime (s)': 'Operational',
    Uptime: 'Operational',
    CPU: 'Operational',
    Temperature: 'Operational',
    Voltage: 'Operational',
    Memory: 'Operational',
    Fans: 'Operational',
    Storage: 'Operational',
    Network: 'Show stats',
    Streaming: 'Show stats',
    Boards: 'Models & Ports',
    'Pixel Ports': 'Models & Ports',
    Models: 'Models & Ports',
    Errors: 'Errors',
};

/** Group a detail tree into canonically ordered top-level sections. */
function toSections(nodes: ControllerDetailNode[]): ControllerDetailNode[] {
    const out: ControllerDetailNode[] = [];
    const buckets = new Map<string, ControllerDetailNode>();
    for (const n of nodes) {
        if (n.kind === 'section') {
            out.push(n);
            continue;
        }
        const name = LABEL_SECTION[n.label] ?? 'Other';
        let sec = buckets.get(name);
        if (!sec) {
            sec = { label: name, icon: name === 'Errors' ? 'error' : 'group', kind: 'section', children: [] };
            buckets.set(name, sec);
            out.push(sec);
        }
        sec.children!.push(n);
    }
    const rank = (s: ControllerDetailNode) => {
        const i = SECTION_ORDER.indexOf(s.label);
        return i === -1 ? SECTION_ORDER.length : i;
    };
    return out.sort((a, b) => rank(a) - rank(b));
}

/** One collapsible detail section; Basic and Errors start open. */
const DetailSection: React.FC<{ node: ControllerDetailNode }> = ({ node }) => {
    const [open, setOpen] = useState(node.label === 'Basic' || node.icon === 'error');
    const count = node.children?.length ?? 0;
    return (
        <Box sx={{ mb: 0.25 }}>
            <Box
                onClick={() => setOpen((o) => !o)}
                sx={{ display: 'flex', alignItems: 'center', cursor: 'pointer', userSelect: 'none', py: 0.25 }}
            >
                {open ? <KeyboardArrowDownIcon fontSize="small" /> : <KeyboardArrowRightIcon fontSize="small" />}
                <Typography variant="subtitle2" sx={{ color: node.icon === 'error' ? 'error.main' : undefined }}>
                    {node.label}
                </Typography>
                {!open && (
                    <Typography variant="caption" sx={{ ml: 1, color: 'text.secondary' }}>
                        {node.value !== undefined && node.value !== ''
                            ? String(node.value)
                            : `${count} item${count === 1 ? '' : 's'}`}
                    </Typography>
                )}
            </Box>
            <Collapse in={open} timeout="auto" unmountOnExit>
                <Box sx={{ pl: 3 }}>
                    <DetailTree nodes={node.children ?? []} />
                </Box>
            </Collapse>
        </Box>
    );
};

const DetailSections: React.FC<{ nodes: ControllerDetailNode[] }> = ({ nodes }) => (
    <Box>
        {toSections(nodes).map((s, i) => (
            <DetailSection key={`${s.label}-${i}`} node={s} />
        ))}
    </Box>
);

const STATE_META: Record<
    ControllerRecordState,
    { label: string; color: 'success' | 'default' | 'warning'; title?: string }
> = {
    present: { label: 'Present', color: 'success' },
    presumed: {
        label: 'Presumed',
        color: 'success',
        title: 'Did not answer, but its record says to presume it is up',
    },
    absent: { label: 'Absent', color: 'default', title: 'Looked for and not found' },
    unknown: { label: 'Unknown', color: 'default', title: 'Not looked for yet' },
    unregistered: { label: 'Unregistered', color: 'warning' },
};

/** What the Enabled column says about one row, and how that column sorts. */
type EnableKind = 'enabled' | 'player' | 'remote' | 'xlightsOnly' | 'disabled';

const ENABLE_META: Record<
    EnableKind,
    { label: string; color: 'success' | 'default' | 'info' | 'primary'; title?: string }
> = {
    enabled: { label: 'enabled', color: 'success' },
    player: {
        label: 'player',
        color: 'primary',
        title: 'Plays the whole show from its own copy of the files',
    },
    remote: {
        label: 'remote',
        color: 'primary',
        title: 'Plays its own channels from its own copy and follows the player’s sync',
    },
    xlightsOnly: {
        label: 'xLights only',
        color: 'info',
        title: 'Defined for xLights’ own use; players don’t output to it',
    },
    disabled: { label: 'disabled', color: 'default' },
};

/**
 * The part a controller plays, in one word.
 *
 * "xLights Only" is not an answer an operator can act on — it is how xLights
 * records a controller the show must not send pixels to, which is to say a
 * player or a remote. So the pill names the part instead, and the record's own
 * role outranks the layout, because that is the order {@link contentRoleOf}
 * resolves them in.
 */
function enableKind(row: ControllerGridRow): EnableKind {
    const content = contentRoleOf(row);
    if (content !== 'none') return content;
    // `contentRoleOf` collapses both of these to "plays no copy of its own";
    // here they are still the record overriding what the layout said.
    if (row.role === 'enabled') return 'enabled';
    if (row.role === 'disabled') return 'disabled';
    return row.enableState ?? (row.active === false ? 'disabled' : 'enabled');
}

const ENABLE_RANK: Record<EnableKind, number> = {
    enabled: 0,
    player: 1,
    remote: 2,
    xlightsOnly: 3,
    disabled: 4,
};

/** Live connectivity → dot color (theme tokens). */
const CONN_COLOR: Record<NonNullable<ControllerHealth['connectivity']>, string> = {
    Up: 'success.main',
    Down: 'error.main',
    Pending: 'warning.main',
    'N/A': 'text.disabled',
};

/**
 * Reachability dot.  Filled means it answered a ping, a ring means only its web
 * service answered — which is all a controller behind an FPP proxy can do.
 */
function ConnectivityDot({ health }: { health?: ControllerHealth }) {
    const Icon = health?.reachedVia === 'web' ? FiberManualRecordOutlinedIcon : FiberManualRecordIcon;
    const how = health?.reachedVia === 'web' ? 'web' : 'ping';
    return (
        <Icon
            titleAccess={
                health?.connectivity
                    ? `${how} ${health.connectivity}${health.pingSummary ? ` — ${health.pingSummary}` : ''}`
                    : 'no ping data'
            }
            sx={{
                mr: 0.5,
                verticalAlign: 'middle',
                fontSize: 12,
                color: health?.connectivity ? CONN_COLOR[health.connectivity] : 'text.disabled',
            }}
        />
    );
}

const PORT_DRIFT_LABEL: Record<PortDriftKind, string> = {
    ok: 'in sync',
    missing: 'not on controller',
    unexpected: 'not in xLights',
    count: 'count differs',
    start: 'start channel differs',
    settings: 'settings differ',
};

/** A port's settings on one line, e.g. "GRB, 40%, gamma 2.2, 3 null px"; no nulls goes unsaid. */
const settingsLabel = (v: PortSettingsValues): string =>
    [
        v.colorOrder,
        v.brightness !== undefined && `${v.brightness}%`,
        v.gamma !== undefined && `gamma ${v.gamma}`,
        !!v.nullPixels && `${v.nullPixels} null px`,
        !!v.endNullPixels && `${v.endNullPixels} end null px`,
    ]
        .filter(Boolean)
        .join(', ');

const SETTABLE_SETTINGS = 'brightness, gamma, color order, start/end null pixels, grouping, zig-zag and direction';

/** What happens to the per-port settings a model leaves unset, and whose
 *  choice that is: the player setting, the record, or xLights' flag. */
function portSettingsNoteFor(
    setting: PortSettingsManagement | undefined,
    row: { fullxLightsControl?: boolean; portSettingsOverride?: PortSettingsOwner },
): string {
    const source =
        setting === 'all' || setting === 'none'
            ? 'the player’s Manage port settings setting'
            : row.portSettingsOverride
              ? 'this player’s record'
              : `xLights’ Full xLights Control, which is ${row.fullxLightsControl ? 'on' : 'off'} for this controller`;
    const check = portSettingsCheck(setting, row);
    if (check === 'all') {
        return `Settings a model leaves unset (${SETTABLE_SETTINGS}) are set to the controller’s defaults by Reconfigure, and every setting is compared with the controller: ${source}.`;
    }
    if (check === 'none') {
        return `Settings a model leaves unset (${SETTABLE_SETTINGS}) are left as they are on the controller, and its settings are not compared: ${source}.`;
    }
    return `Settings a model leaves unset (${SETTABLE_SETTINGS}) are left as they are on the controller; only the settings the layout sets are compared: ${source}.`;
}

/** How a row reads: a contradiction is amber and filled, config this show
 *  simply does not describe is quiet. */
const severityChip = (severity: PortDriftSeverity | undefined, drift: PortDriftKind) => {
    const s = severity ?? portDriftSeverity(drift);
    if (s === 'conflict') return { color: 'warning' as const, variant: 'filled' as const };
    if (s === 'extra') return { color: 'default' as const, variant: 'outlined' as const };
    return { color: 'success' as const, variant: 'outlined' as const };
};

const EXTRA_TITLE =
    'Configured on the controller but not used by this show — nothing is sent to it, so it changes nothing';

/** Title text for a row's status chip. */
const severityTitle = (severity: PortDriftSeverity | undefined, drift: PortDriftKind): string | undefined =>
    (severity ?? portDriftSeverity(drift)) === 'extra' ? EXTRA_TITLE : undefined;

/** One model name per line; names in `flagged` render amber. `labels` is the
 *  optional annotated display form parallel to `names` ("Tree [2/4]"). */
const PortModelList: React.FC<{ names: string[]; labels?: string[]; flagged?: string[]; flagTitle: string }> = ({
    names,
    labels,
    flagged,
    flagTitle,
}) => {
    const flaggedSet = new Set((flagged ?? []).map((m) => m.toLowerCase()));
    return (
        <>
            {names.map((name, i) => {
                const isFlagged = flaggedSet.has(name.toLowerCase());
                return (
                    <Typography
                        key={`${name}-${i}`}
                        variant="body2"
                        title={isFlagged ? flagTitle : undefined}
                        sx={{ lineHeight: 1.4, color: isFlagged ? 'warning.main' : undefined }}
                    >
                        {labels?.[i] ?? name}
                    </Typography>
                );
            })}
        </>
    );
};

/** Per-port xLights-intent vs. controller-actual. */
const PortReconcileTable: React.FC<{ rows: PortReconcile[] }> = ({ rows }) => (
    <Table size="small">
        <TableHead>
            <TableRow>
                <TableCell>Port</TableCell>
                <TableCell>xLights (intended)</TableCell>
                <TableCell>Controller (actual)</TableCell>
                <TableCell>Status</TableCell>
            </TableRow>
        </TableHead>
        <TableBody>
            {rows.map((r) => (
                <TableRow key={r.port}>
                    <TableCell
                        sx={{
                            borderLeft: '3px solid',
                            borderLeftColor: hasPortDrift([r]) ? 'warning.main' : 'transparent',
                        }}
                    >
                        {r.port}
                    </TableCell>
                    <TableCell>
                        {r.intendedModels.length ? (
                            <>
                                <PortModelList
                                    names={r.intendedModels}
                                    labels={r.intendedModelLabels}
                                    flagged={r.missingModels}
                                    flagTitle="not on controller"
                                />
                                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                                    {nodeCountLabel(r.intendedPixels ?? 0, r.intendedChannels)}
                                    {r.drift === 'start' && ` @ ch ${r.intendedStart}`}
                                </Typography>
                                {r.intendedSettings && (
                                    <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
                                        {settingsLabel(r.intendedSettings)}
                                    </Typography>
                                )}
                            </>
                        ) : (
                            '—'
                        )}
                    </TableCell>
                    <TableCell>
                        {r.actualPixels !== undefined ? (
                            <>
                                {(r.actualModels?.length ?? 0) > 0 && (
                                    <PortModelList
                                        names={r.actualModels!}
                                        flagged={r.extraModels}
                                        flagTitle="not in xLights"
                                    />
                                )}
                                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                                    {nodeCountLabel(r.actualPixels, r.actualChannels)}
                                    {r.drift === 'start' && ` @ ch ${r.actualStart}`}
                                </Typography>
                                {r.actualSettings && (
                                    <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
                                        {settingsLabel(r.actualSettings)}
                                    </Typography>
                                )}
                            </>
                        ) : (
                            '—'
                        )}
                    </TableCell>
                    <TableCell>
                        <Chip
                            size="small"
                            {...severityChip(r.severity, r.drift)}
                            title={r.settingsNotes?.join('; ') ?? severityTitle(r.severity, r.drift)}
                            label={PORT_DRIFT_LABEL[r.drift]}
                        />
                    </TableCell>
                </TableRow>
            ))}
        </TableBody>
    </Table>
);

/** Serial (DMX/…) ports: xLights-intent vs. controller-actual, in channels. */
const SerialReconcileTable: React.FC<{ rows: SerialPortReconcile[] }> = ({ rows }) => (
    <Table size="small">
        <TableHead>
            <TableRow>
                <TableCell>Serial port</TableCell>
                <TableCell>xLights (intended)</TableCell>
                <TableCell>Controller (actual)</TableCell>
                <TableCell>Status</TableCell>
            </TableRow>
        </TableHead>
        <TableBody>
            {rows.map((r) => (
                <TableRow key={r.port}>
                    <TableCell
                        sx={{
                            borderLeft: '3px solid',
                            borderLeftColor: hasPortDrift([r]) ? 'warning.main' : 'transparent',
                        }}
                    >
                        {r.port}
                    </TableCell>
                    <TableCell>
                        {r.intendedModels.length ? (
                            <>
                                <PortModelList names={r.intendedModels} flagTitle="" />
                                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                                    {[
                                        r.intendedProtocol?.toUpperCase(),
                                        `${r.intendedChannels ?? 0} ch`,
                                        r.drift === 'start' ? `@ ch ${r.intendedStart}` : undefined,
                                    ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                </Typography>
                            </>
                        ) : (
                            '—'
                        )}
                    </TableCell>
                    <TableCell>
                        {r.actualChannels !== undefined || r.actualProtocol !== undefined ? (
                            <>
                                {r.actualModel && <Typography variant="body2">{r.actualModel}</Typography>}
                                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                                    {[
                                        r.actualProtocol?.toUpperCase(),
                                        r.actualChannels !== undefined ? `${r.actualChannels} ch` : undefined,
                                        r.drift === 'start' ? `@ ch ${r.actualStart}` : undefined,
                                    ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                </Typography>
                            </>
                        ) : (
                            '—'
                        )}
                    </TableCell>
                    <TableCell>
                        <Chip
                            size="small"
                            {...severityChip(r.severity, r.drift)}
                            title={r.settingsNotes?.join('; ') ?? severityTitle(r.severity, r.drift)}
                            label={r.drift === 'count' ? 'channels short' : PORT_DRIFT_LABEL[r.drift]}
                        />
                    </TableCell>
                </TableRow>
            ))}
        </TableBody>
    </Table>
);

/** "192×32" when both are known. */
const sizeLabel = (w?: number, h?: number): string | undefined => (w && h ? `${w}×${h}` : undefined);

/** Status chip for a matrix row; the differences ride along as text. */
const MatrixStatus: React.FC<{ drift: PortDriftKind; severity?: PortDriftSeverity; notes: string[] }> = ({
    drift,
    severity,
    notes,
}) => (
    <>
        <Chip
            size="small"
            {...severityChip(severity, drift)}
            label={drift === 'count' ? 'differs' : PORT_DRIFT_LABEL[drift]}
        />
        {notes.map((n, i) => (
            <Typography key={i} variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.25 }}>
                {n}
            </Typography>
        ))}
    </>
);

const driftBorder = (drift: PortDriftKind, severity?: PortDriftSeverity) => ({
    borderLeft: '3px solid',
    borderLeftColor: hasPortDrift([{ drift, ...(severity ? { severity } : {}) }]) ? 'warning.main' : 'transparent',
});

/** LED panel matrices: xLights-intent vs. controller-actual, by matrix number. */
const PanelMatrixReconcileTable: React.FC<{ rows: PanelMatrixReconcile[] }> = ({ rows }) => (
    <Table size="small">
        <TableHead>
            <TableRow>
                <TableCell>Panel matrix</TableCell>
                <TableCell>xLights (intended)</TableCell>
                <TableCell>Controller (actual)</TableCell>
                <TableCell>Status</TableCell>
            </TableRow>
        </TableHead>
        <TableBody>
            {rows.map((r) => (
                <TableRow key={r.port}>
                    <TableCell sx={driftBorder(r.drift, r.severity)}>{r.port}</TableCell>
                    <TableCell>
                        {r.intendedModels.length ? (
                            <>
                                <PortModelList names={r.intendedModels} flagTitle="" />
                                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                                    {[
                                        r.intendedProtocol,
                                        sizeLabel(r.intendedWidth, r.intendedHeight),
                                        `ch ${r.intendedStartChannel} · ${r.intendedChannels} ch`,
                                    ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                </Typography>
                            </>
                        ) : (
                            '—'
                        )}
                    </TableCell>
                    <TableCell>
                        {r.actualStartChannel !== undefined ? (
                            <>
                                {r.actualName && <Typography variant="body2">{r.actualName}</Typography>}
                                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                                    {[
                                        r.actualDriver,
                                        sizeLabel(r.actualWidth, r.actualHeight),
                                        `ch ${r.actualStartChannel} · ${r.actualChannels} ch`,
                                        r.actualEnabled ? undefined : 'disabled',
                                    ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                </Typography>
                            </>
                        ) : (
                            '—'
                        )}
                    </TableCell>
                    <TableCell>
                        <MatrixStatus drift={r.drift} severity={r.severity} notes={r.notes} />
                    </TableCell>
                </TableRow>
            ))}
        </TableBody>
    </Table>
);

/** HDMI virtual matrices: xLights-intent vs. controller-actual, by model name. */
const VirtualMatrixReconcileTable: React.FC<{ rows: VirtualMatrixReconcile[] }> = ({ rows }) => (
    <Table size="small">
        <TableHead>
            <TableRow>
                <TableCell>Virtual matrix</TableCell>
                <TableCell>xLights (intended)</TableCell>
                <TableCell>Controller (actual)</TableCell>
                <TableCell>Status</TableCell>
            </TableRow>
        </TableHead>
        <TableBody>
            {rows.map((r) => (
                <TableRow key={r.name}>
                    <TableCell sx={driftBorder(r.drift, r.severity)}>{r.name}</TableCell>
                    <TableCell>
                        {r.intendedStartChannel !== undefined ? (
                            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                                {[
                                    r.port !== undefined ? `output ${r.port}` : undefined,
                                    sizeLabel(r.intendedWidth, r.intendedHeight),
                                    `ch ${r.intendedStartChannel} · ${r.intendedChannels} ch`,
                                ]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </Typography>
                        ) : (
                            '—'
                        )}
                    </TableCell>
                    <TableCell>
                        {r.actualStartChannel !== undefined ? (
                            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                                {[
                                    r.actualDevice,
                                    sizeLabel(r.actualWidth, r.actualHeight),
                                    `ch ${r.actualStartChannel} · ${r.actualChannels} ch`,
                                    r.actualEnabled ? undefined : 'disabled',
                                ]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </Typography>
                        ) : (
                            '—'
                        )}
                    </TableCell>
                    <TableCell>
                        <MatrixStatus drift={r.drift} severity={r.severity} notes={r.notes} />
                    </TableCell>
                </TableRow>
            ))}
        </TableBody>
    </Table>
);

/** "40" / "40*" (record override) / "—", with the provenance as hover text. */
const MaxFpsCell: React.FC<{ row: ControllerGridRow }> = ({ row }) => {
    const fps = effectiveMaxFps(row);
    if (fps === undefined) return <>—</>;
    const overridden = row.fpsOverride !== undefined;
    return (
        <span
            title={
                overridden
                    ? `EZPlayer record override (${row.fpsOverride} fps)${row.maxFps !== undefined ? ` — xLights says ${row.maxFps}` : ''}`
                    : 'from the xLights controller description ([MFT:ms] tag)'
            }
        >
            {fps}
            {overridden ? '*' : ''}
        </span>
    );
};

/** One grid row: a known record (present/absent) or a scan-only ghost (unregistered). */
const GridRow: React.FC<{
    row: ControllerGridRow;
    busy: boolean;
    /** The operation running, or queued to run, against this controller. */
    runningOp?: ControllerOp;
    /** This controller's most recent failed operation, until dismissed. */
    failedOp?: ControllerOp;
    onDismiss: (opId: string) => void;
    serverBase: string | undefined;
    /** This computer's own addresses, to judge a forced send-from address against. */
    hostAddresses: string[];
    onStatus: (id: string, address?: string) => void;
    onDistribute: (id: string, checkOnly: boolean) => void;
    /** Write what a card player plays and when, for the files already on it. */
    onSendSchedule: (id: string) => void;
    onAction: (id: string, action: ControllerDeviceAction) => void;
    onUpload: (id: string) => void;
    /** Write the show player's own send list (which controller gets which channels). */
    onUploadOutputs: (id: string) => void;
    onActivate: (name: string, active: boolean) => void;
    onEdit: (row: ControllerGridRow) => void;
    onPromote: (row: ControllerGridRow) => void;
    onDelete: (name: string) => void;
}> = ({
    row,
    busy,
    runningOp,
    failedOp,
    onDismiss,
    serverBase,
    hostAddresses,
    onStatus,
    onDistribute,
    onSendSchedule,
    onAction,
    onUpload,
    onUploadOutputs,
    onActivate,
    onEdit,
    onPromote,
    onDelete,
}) => {
    const clock = usePlayerClock();
    const [open, setOpen] = useState(false);
    const [errorAnchor, setErrorAnchor] = useState<HTMLElement | null>(null);
    const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
    const [portDialog, setPortDialog] = useState<'compare' | 'map' | null>(null);
    // undefined: closed. null: open with no model picked yet.
    const [rewiring, setRewiring] = useState<string | null | undefined>(undefined);
    const [uploadOpen, setUploadOpen] = useState(false);
    const managePortSettings = useSelector((s: RootState) => s.playbackSettings.settings.managePortSettings);
    const d = row.device;
    const meta = STATE_META[row.state];
    const ghost = row.state === 'unregistered';
    const known = !ghost && !!row.name;
    // Whose choice the unset per-port settings are decides what is compared.
    const portSettingsNote = known ? portSettingsNoteFor(managePortSettings, row) : undefined;
    const hasDetail = !!d?.detail?.length;
    // Drift is only meaningful once the device's port config has actually been
    // read (depth=full); before that every intended port would read "missing".
    const portsRead = d?.pixelPorts !== undefined;
    // The driver matters: on a controller that maps channels by each output's
    // own range, an output we did not configure moves the ones we did.
    const portRows = reconcilePorts(row.intent ?? [], d?.pixelPorts ?? [], row.startChannel, d?.driverType, {
        check: portSettingsCheck(managePortSettings, row),
        defaultBrightness: row.defaultBrightness,
        defaultGamma: row.defaultGamma,
        gammaSteps: d?.gammaSteps,
    });
    // Serial (DMX/…) ports are compared in channels, apart from the pixels.
    const serialRead = d?.serialPorts !== undefined;
    const serialRows = reconcileSerialPorts(row.serialIntent, d?.serialPorts, row.startChannel);
    // Matrices are compared by matrix number (panels) or model name (HDMI).
    const panelsRead = d?.panelMatrices !== undefined;
    const panelRows = reconcilePanelMatrices(row.panelMatrixIntent, d?.panelMatrices);
    const virtualsRead = d?.virtualMatrices !== undefined;
    const virtualRows = reconcileVirtualMatrices(row.virtualMatrixIntent, d?.virtualMatrices);
    const portDrift =
        (portsRead && hasPortDrift(portRows)) ||
        (serialRead && hasPortDrift(serialRows)) ||
        (panelsRead && hasPortDrift(panelRows)) ||
        (virtualsRead && hasPortDrift(virtualRows));
    // Config this show does not describe. Worth saying, but it needs no action,
    // so it never takes the warning slot -- a Falcon carrying last year's
    // strings and a HinksPix with a spare DMX port are both in sync for
    // everything this show actually uses.
    const extraConfig =
        (portsRead && hasExtraConfig(portRows)) ||
        (serialRead && hasExtraConfig(serialRows)) ||
        (panelsRead && hasExtraConfig(panelRows)) ||
        (virtualsRead && hasExtraConfig(virtualRows));
    const anyPortRows = portRows.length > 0 || serialRows.length > 0 || panelRows.length > 0 || virtualRows.length > 0;
    const anyPortsRead = portsRead || serialRead || panelsRead || virtualsRead;
    // Same gating for the data-input side (protocol / universe map / DDP window).
    const inputsRead = d?.inputs !== undefined;
    // A board in player or remote mode plays from its own card and takes no
    // live data, so there is no input config to read.
    const playingOwnCopy = d?.mode ? !takesLiveData(d.mode, d.driverType) : false;
    const inputRec = reconcileInputs(row.outputs, d?.inputs);
    const inputDrift = inputsRead && inputRec.drift;
    const anyDrift = portDrift || inputDrift;
    const anyExtra = extraConfig || (inputsRead && inputRec.extraNotes.length > 0);
    // Port knowledge on either side is enough for the port-map visualizer.
    // An empty map is still a map: a device whose ports were read (even if
    // none is configured) or whose port count is known gets the visualizer.
    const hasPortData =
        anyPortRows ||
        (row.modelIntents?.length ?? 0) > 0 ||
        anyPortsRead ||
        (row.pixelPortCount ?? d?.pixelPortCount ?? 0) > 0 ||
        (row.serialPortCount ?? d?.serialPortCount ?? 0) > 0;
    const hasInputData = (row.outputs?.length ?? 0) > 0 || inputsRead;
    const health = row.health;
    const hasHealthDetail = !!(
        health &&
        (health.pingSummary || health.errors?.length || health.notices?.length || health.status || health.senderStats)
    );
    // The address the show's data leaves this computer from, when the layout or
    // our record forces one. One this computer does not have is ignored, as
    // xLights ignores it: the show goes out the default interface. Worth a
    // word, since the setting is still there, but it asks nothing of anyone.
    const sendFrom = known ? effectiveForceLocalIP(row) : undefined;
    const sendFromMissing = !!sendFrom && hostAddresses.length > 0 && !hostAddresses.includes(sendFrom);
    const sendFromSetting =
        row.forceLocalIPOverride !== undefined
            ? 'It is set on this player’s record.'
            : 'It is the controller’s Force Local IP in xLights (or the Controllers tab’s Global Force Local IP).';
    const sendFromNote = sendFromMissing
        ? `Force Local IP ${sendFrom} is not assigned to any network interface on this computer; the show is sent from the default interface instead, as xLights would. ${sendFromSetting}`
        : `Sends from ${sendFrom}. ${sendFromSetting}`;
    const expandable = hasDetail || hasPortData || hasInputData || hasHealthDetail || !!sendFrom;
    // Fall back to the record's address so an unscanned row still gets Open.
    const url = (d ? controllerUrl(d, serverBase) : undefined) ?? addressUrl(row.address ?? '', serverBase);
    const canReboot = !!d?.driverType && d.driverType !== 'EZPlayer';
    const ip = d?.ip ?? row.address;
    const typeLabel = [d?.vendor ?? row.vendor, d?.model ?? row.model].filter(Boolean).join(' ') || d?.driverType;
    const via = d ? provenance(d) : '';

    // Ordered most- to least-reached-for; the kebab menu and the expansion's
    // button row share this list.
    const actions: RowAction[] = [];
    if (hasPortData)
        actions.push({
            key: 'portmap',
            label: 'Port map',
            icon: <AccountTreeIcon fontSize="small" />,
            onClick: () => setPortDialog('map'),
        });
    // Status reads target a device id, or "<addr>|direct" for unscanned records.
    const statusId = d?.id ?? (row.address ? `${row.address}|direct` : undefined);
    if (statusId)
        actions.push({
            key: 'refresh',
            label: 'Refresh Details',
            icon: <RefreshIcon fontSize="small" />,
            onClick: () => onStatus(statusId, d ? undefined : row.address),
            disabled: busy,
        });
    // Devices that keep their own copy of the show can be sent it -- an FPP
    // from its file store, a Falcon, Genius or HinksPix from its own card.
    const holdsContent = contentFamilyOf(d?.driverType) !== undefined && !d?.unreachable;
    if (holdsContent && d) {
        const behind = needsContentDelivery(d.contentStatus);
        actions.push({
            key: 'distribute',
            label: behind ? 'Send content' : 'Distribute content',
            icon: <SendIcon fontSize="small" />,
            onClick: () => onDistribute(d.id, false),
            disabled: busy,
            title: 'Send this show’s sequences and their audio to this device',
        });
        actions.push({
            key: 'content-check',
            label: 'Check content',
            icon: <UploadFileIcon fontSize="small" />,
            onClick: () => onDistribute(d.id, true),
            disabled: busy,
            title: 'Read this device’s own file list and report what a send would transfer',
        });
        // A HinksPix playing the show from its card is told what to play by
        // the week; this rewrites that without moving any files.
        if (isCardPlayer(row) && contentRoleOf(row) === 'player') {
            actions.push({
                key: 'schedule',
                label: 'Send schedule',
                icon: <EventNoteIcon fontSize="small" />,
                onClick: () => onSendSchedule(d.id),
                disabled: busy,
                title: 'Write the playlists and weekly schedule this card plays from, for the files already on it',
            });
        }
    }
    if (url)
        actions.push({
            key: 'open',
            label: 'Open',
            icon: <OpenInNewIcon fontSize="small" />,
            onClick: () => openUrl(url),
        });
    // Driver-enumerated actions, or reboot-only fallback when no deep read has run.
    const deviceActions: ControllerDeviceAction[] =
        d?.actions ?? (canReboot && d ? [{ id: 'reboot', label: 'Reboot', dangerous: true }] : []);
    if (d)
        for (const da of deviceActions)
            actions.push({
                key: `act-${da.id}`,
                label: da.label,
                icon: <RestartAltIcon fontSize="small" />,
                color: da.dangerous ? 'warning' : undefined,
                onClick: () => onAction(d.id, da),
                disabled: busy,
            });
    // Reconfigure needs a live identified device with xLights intent. An
    // xLights "Player Only" record has no ports or input universes, so a full
    // upload has nothing to write; it gets the send-list action below instead
    // (a cape-based FPP player gets both).
    const playerOnly = isPlayerOnlyRecord(row);
    const sendsTheShow = contentRoleOf(row) === 'player' && d?.driverType === 'FPP' && !d.unreachable;
    if (
        known &&
        d?.driverType &&
        d.driverType !== 'EZPlayer' &&
        !d.unreachable &&
        !playerOnly &&
        (row.source === 'xlights' ||
            row.source === 'both' ||
            (row.intent?.length ?? 0) > 0 ||
            (row.serialIntent?.length ?? 0) > 0 ||
            (row.panelMatrixIntent?.length ?? 0) > 0 ||
            (row.virtualMatrixIntent?.length ?? 0) > 0)
    ) {
        actions.push({
            key: 'upload',
            label: 'Reconfigure…',
            icon: <PublishIcon fontSize="small" />,
            color: 'warning',
            onClick: () => setUploadOpen(true),
            disabled: busy,
            title: 'Send this show’s port and input configuration to the controller',
        });
    }
    // The show's player holds the send list (which controller gets which
    // channels), built from every controller in the layout. FPP only.
    if (known && sendsTheShow && d) {
        actions.push({
            key: 'player-outputs',
            label: 'Send output universes…',
            icon: <PublishIcon fontSize="small" />,
            color: 'warning',
            onClick: () => {
                if (
                    window.confirm(
                        `Write ${row.name}’s send list — which controller gets which channels — from ` +
                            'this show’s layout? It replaces the list the player is using now.',
                    )
                ) {
                    onUploadOutputs(d.id);
                }
            },
            disabled: busy,
            title: 'Which controller this player sends which channels to, from the xLights layout',
        });
    }
    if (known) {
        const enable = row.active === false;
        actions.push({
            key: 'active',
            label: enable ? 'Enable' : 'Disable',
            icon: <PowerSettingsNewIcon fontSize="small" />,
            onClick: () => onActivate(row.name!, enable),
        });
        actions.push({
            key: 'edit',
            label: 'Edit record',
            icon: <EditIcon fontSize="small" />,
            onClick: () => onEdit(row),
        });
        actions.push({
            key: 'delete',
            label: 'Delete record',
            icon: <DeleteOutlineIcon fontSize="small" />,
            color: 'error',
            onClick: () => onDelete(row.name!),
        });
    }
    if (ghost)
        actions.push({
            key: 'promote',
            label: 'Promote…',
            icon: <PublishIcon fontSize="small" />,
            onClick: () => onPromote(row),
        });

    const runAction = (a: RowAction) => {
        setMenuAnchor(null);
        a.onClick();
    };

    return (
        <>
            <TableRow hover sx={{ '& > *': { borderBottom: 'unset' } }}>
                {/* Left accent bar marks unregistered ghosts. */}
                <TableCell
                    sx={{ width: 32, borderLeft: '3px solid', borderLeftColor: ghost ? 'warning.main' : 'transparent' }}
                >
                    {expandable && (
                        <IconButton size="small" onClick={() => setOpen((o) => !o)}>
                            {open ? <KeyboardArrowDownIcon /> : <KeyboardArrowRightIcon />}
                        </IconButton>
                    )}
                </TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                    {/* Always rendered, for column alignment; gray = no data. */}
                    <ConnectivityDot health={health} />
                    <Chip
                        size="small"
                        color={meta.color}
                        label={meta.label}
                        variant={ghost ? 'filled' : 'outlined'}
                        title={
                            d?.unreachable
                                ? `${d.error ?? 'not responding'} — last answered ${clock.dateTime(d.seenAt)}`
                                : meta.title
                        }
                    />
                    {/* One status slot: work in progress, a failure, drift, then unread. */}
                    {runningOp?.status === 'queued' ? (
                        <MuiBox
                            component="span"
                            title={`Waiting to start: ${runningOp.label}`}
                            sx={{ display: 'inline-flex', ml: 0.5, verticalAlign: 'middle' }}
                        >
                            <HourglassEmptyIcon color="action" fontSize="small" />
                        </MuiBox>
                    ) : runningOp ? (
                        <MuiBox
                            component="span"
                            title={`${runningOp.label}…`}
                            sx={{ display: 'inline-flex', ml: 0.75, verticalAlign: 'middle' }}
                        >
                            <CircularProgress size={16} />
                        </MuiBox>
                    ) : failedOp ? (
                        <>
                            <IconButton
                                size="small"
                                onClick={(e) => setErrorAnchor(e.currentTarget)}
                                title={`${failedOp.label} failed (click for details)`}
                                sx={{ ml: 0.25, p: 0.25, verticalAlign: 'middle' }}
                            >
                                <ErrorOutlineIcon color="error" fontSize="small" />
                            </IconButton>
                            <Popover
                                open={!!errorAnchor}
                                anchorEl={errorAnchor}
                                onClose={() => setErrorAnchor(null)}
                                anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
                            >
                                <Box sx={{ p: 2, maxWidth: 420 }}>
                                    <Typography variant="subtitle2">{failedOp.label} failed</Typography>
                                    {failedOp.error && (
                                        <Typography variant="body2" sx={{ mt: 0.5 }}>
                                            {failedOp.error}
                                        </Typography>
                                    )}
                                    {failedOp.finishedAt && (
                                        <Typography
                                            variant="caption"
                                            sx={{ display: 'block', color: 'text.secondary', mt: 0.5 }}
                                        >
                                            {clock.dateTime(failedOp.finishedAt)}
                                        </Typography>
                                    )}
                                    <Box sx={{ display: 'flex', justifyContent: 'flex-end', mt: 1 }}>
                                        <Button
                                            size="small"
                                            onClick={() => {
                                                setErrorAnchor(null);
                                                onDismiss(failedOp.id);
                                            }}
                                        >
                                            Dismiss
                                        </Button>
                                    </Box>
                                </Box>
                            </Popover>
                        </>
                    ) : anyDrift ? (
                        <IconButton
                            size="small"
                            onClick={() => setPortDialog('compare')}
                            title={`${[portDrift && 'ports', inputDrift && 'input config'].filter(Boolean).join(' and ')} differ from xLights — reconfiguration needed (click to compare)`}
                            sx={{ ml: 0.25, p: 0.25, verticalAlign: 'middle' }}
                        >
                            <SyncProblemIcon color="warning" fontSize="small" />
                        </IconButton>
                    ) : anyExtra ? (
                        <IconButton
                            size="small"
                            onClick={() => setPortDialog('compare')}
                            title="Everything this show uses is in sync. The controller also carries config this show does not describe — nothing is sent to it (click to compare)"
                            sx={{ ml: 0.25, p: 0.25, verticalAlign: 'middle' }}
                        >
                            <InfoOutlinedIcon color="disabled" fontSize="small" />
                        </IconButton>
                    ) : (
                        known &&
                        !hasDetail && (
                            <MuiBox
                                component="span"
                                title="Details not read yet — refresh to see ports, firmware and drift"
                                sx={{ display: 'inline-flex', ml: 0.25, verticalAlign: 'middle' }}
                            >
                                <HelpOutlineIcon color="info" fontSize="small" />
                            </MuiBox>
                        )
                    )}
                    {/* The board is in player or remote mode while the show wants to
                        send it live data, or the reverse: every port can read as
                        correct while it sits dark. Reconfigure sets the mode back. */}
                    {d?.modeDrift && (
                        <IconButton
                            size="small"
                            onClick={() => setPortDialog('compare')}
                            title={`${d.modeDrift} — Reconfigure to set it back (click to compare)`}
                            sx={{ ml: 0.25, p: 0.25, verticalAlign: 'middle' }}
                        >
                            <SyncProblemIcon color="warning" fontSize="small" />
                        </IconButton>
                    )}
                    {/* The player's send list differs from the layout; no controller
                        can report this, since only the player holds the list. */}
                    {d?.sendListDrift && (
                        <IconButton
                            size="small"
                            onClick={() => setPortDialog('compare')}
                            title={`This player’s send list differs from the layout: ${d.sendListDrift} — Send output universes to rewrite it (click to compare)`}
                            sx={{ ml: 0.25, p: 0.25, verticalAlign: 'middle' }}
                        >
                            <SyncProblemIcon color="warning" fontSize="small" />
                        </IconButton>
                    )}
                    {/* A forced send-from address this computer does not have.
                        Informational: it is ignored, as xLights ignores it. */}
                    {sendFromMissing && (
                        <MuiBox
                            component="span"
                            title={sendFromNote}
                            sx={{ display: 'inline-flex', ml: 0.25, verticalAlign: 'middle' }}
                        >
                            <InfoOutlinedIcon color="disabled" fontSize="small" />
                        </MuiBox>
                    )}
                    {/* Content is a separate axis from configuration drift: a device
                        can be configured correctly and still be missing the show,
                        so this badge stands outside the status slot above. */}
                    {needsContentDelivery(d?.contentStatus) && (
                        <MuiBox
                            component="span"
                            title={`Content delivery needed — ${contentStatusLines(d!.contentStatus!).join(', ')}`}
                            sx={{ display: 'inline-flex', ml: 0.25, verticalAlign: 'middle' }}
                        >
                            <UploadFileIcon color="warning" fontSize="small" />
                        </MuiBox>
                    )}
                </TableCell>
                {/* Enabled / disabled / xLights-only, in its own column so the pill can
                    size to its label and names still line up. Ghosts have no record, so
                    nothing to show. */}
                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                    {known &&
                        (() => {
                            const kind = enableKind(row);
                            const m = ENABLE_META[kind];
                            // The layout's own word is not lost by naming the
                            // part: it is the reason for the answer, so it
                            // belongs in the explanation.
                            const from =
                                row.role && kind !== row.enableState
                                    ? 'set on this player’s record'
                                    : row.enableState === 'xlightsOnly' && kind !== 'xlightsOnly'
                                      ? 'xLights has it as “xLights Only”'
                                      : undefined;
                            return (
                                <Chip
                                    size="small"
                                    variant="outlined"
                                    color={m.color}
                                    label={m.label}
                                    title={[m.title, from].filter(Boolean).join(' — ') || undefined}
                                    sx={{ opacity: kind === 'enabled' ? 0.8 : 1 }}
                                />
                            );
                        })()}
                </TableCell>
                {/* Names grow sideways (the grid scrolls) rather than wrapping into tall rows. */}
                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                    {row.name ? (
                        row.name
                    ) : (
                        <Typography
                            component="span"
                            variant="body2"
                            sx={{ fontStyle: 'italic', color: 'text.secondary' }}
                        >
                            {d?.hostname ?? 'unregistered'}
                        </Typography>
                    )}
                </TableCell>
                <TableCell sx={{ fontFamily: 'monospace', whiteSpace: 'nowrap' }}>
                    {ip ?? '—'}
                    {via && (
                        <Typography
                            variant="caption"
                            sx={{ display: 'block', color: 'text.secondary', fontFamily: 'inherit' }}
                        >
                            {via}
                        </Typography>
                    )}
                </TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                    {typeLabel ?? '—'}
                    {d?.error && !d.unreachable && (
                        <WarningAmberIcon
                            color="warning"
                            fontSize="small"
                            titleAccess={d.error}
                            sx={{ ml: 0.5, verticalAlign: 'middle' }}
                        />
                    )}
                </TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                    {known ? <MaxFpsCell row={row} /> : ''}
                </TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                    {actions.length > 0 && (
                        <>
                            <IconButton
                                size="small"
                                aria-label="actions"
                                onClick={(e) => setMenuAnchor(e.currentTarget)}
                            >
                                <MoreVertIcon fontSize="small" />
                            </IconButton>
                            <Menu
                                anchorEl={menuAnchor}
                                open={!!menuAnchor}
                                onClose={() => setMenuAnchor(null)}
                                // Right-anchored: the kebab sits in the right-most column.
                                anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                                transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                            >
                                {actions.map((a) => (
                                    <MenuItem
                                        key={a.key}
                                        onClick={() => runAction(a)}
                                        disabled={a.disabled}
                                        title={a.title}
                                    >
                                        <ListItemIcon sx={{ color: a.color ? `${a.color}.main` : undefined }}>
                                            {a.icon}
                                        </ListItemIcon>
                                        <ListItemText>{a.label}</ListItemText>
                                    </MenuItem>
                                ))}
                            </Menu>
                        </>
                    )}
                </TableCell>
            </TableRow>
            {expandable && (
                <TableRow>
                    <TableCell colSpan={8} sx={{ p: 0, border: 0 }}>
                        <Collapse in={open} timeout="auto" unmountOnExit>
                            <Box sx={{ p: 2, pl: 6, borderBottom: '1px solid', borderColor: 'divider' }}>
                                {sendFrom && (
                                    <Typography
                                        variant="body2"
                                        sx={{ mb: hasHealthDetail ? 1 : 2, color: 'text.secondary' }}
                                    >
                                        {sendFromNote}
                                    </Typography>
                                )}
                                {portSettingsNote && (
                                    <Typography
                                        variant="body2"
                                        sx={{ mb: hasHealthDetail ? 1 : 2, color: 'text.secondary' }}
                                    >
                                        {portSettingsNote}
                                    </Typography>
                                )}
                                {hasHealthDetail && health && (
                                    <Box sx={{ mb: 2 }}>
                                        <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                                            Health
                                        </Typography>
                                        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                                            {[
                                                health.status,
                                                health.connectivity &&
                                                    `${health.reachedVia === 'web' ? 'web' : 'ping'} ${health.connectivity}`,
                                                health.pingSummary,
                                            ]
                                                .filter(Boolean)
                                                .join(' · ')}
                                        </Typography>
                                        {health.senderStats && (
                                            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                                                {[
                                                    `sender ${health.senderStats.connected ? 'connected' : 'closed'}`,
                                                    health.senderStats.local && `from ${health.senderStats.local}`,
                                                    `${health.senderStats.sent.toLocaleString()} packets sent`,
                                                    health.senderStats.skipped > 0 &&
                                                        `${health.senderStats.skipped.toLocaleString()} skipped`,
                                                    health.senderStats.errors > 0 &&
                                                        `${health.senderStats.errors.toLocaleString()} send errors`,
                                                ]
                                                    .filter(Boolean)
                                                    .join(' · ')}
                                            </Typography>
                                        )}
                                        {health.senderStats?.lastError && (
                                            <Typography
                                                variant="caption"
                                                sx={{ display: 'block', color: 'warning.main' }}
                                            >
                                                last send error: {health.senderStats.lastError}
                                            </Typography>
                                        )}
                                        {health.errors?.map((e, i) => (
                                            <Typography key={`e${i}`} variant="body2" sx={{ color: 'error.main' }}>
                                                {e}
                                            </Typography>
                                        ))}
                                        {health.notices?.map((n, i) => (
                                            <Typography
                                                key={`n${i}`}
                                                variant="caption"
                                                sx={{ display: 'block', color: 'text.secondary' }}
                                            >
                                                {n}
                                            </Typography>
                                        ))}
                                    </Box>
                                )}
                                {hasPortData && (
                                    <Stack
                                        direction="row"
                                        spacing={1}
                                        alignItems="center"
                                        sx={{ mb: hasInputData ? 1 : hasDetail ? 2 : 0, flexWrap: 'wrap' }}
                                    >
                                        <Typography variant="subtitle2">Ports</Typography>
                                        {anyPortRows &&
                                            (!anyPortsRead ? (
                                                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                                                    device config not read yet
                                                </Typography>
                                            ) : portDrift ? (
                                                <SyncProblemIcon
                                                    color="warning"
                                                    fontSize="small"
                                                    titleAccess="ports differ from xLights — reconfiguration needed"
                                                />
                                            ) : (
                                                <CheckCircleOutlineIcon
                                                    color="success"
                                                    fontSize="small"
                                                    titleAccess={
                                                        extraConfig
                                                            ? 'every port this show uses matches xLights; the controller also carries config this show does not describe'
                                                            : 'ports match xLights'
                                                    }
                                                />
                                            ))}
                                        {anyPortRows && (
                                            <Button
                                                size="small"
                                                startIcon={<CompareArrowsIcon />}
                                                onClick={() => setPortDialog('compare')}
                                            >
                                                Compare
                                            </Button>
                                        )}
                                    </Stack>
                                )}
                                {hasInputData && (
                                    <Stack
                                        direction="row"
                                        spacing={1}
                                        alignItems="center"
                                        sx={{ mb: hasDetail ? 2 : 0, flexWrap: 'wrap' }}
                                    >
                                        <Typography variant="subtitle2">Input</Typography>
                                        {!inputsRead ? (
                                            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                                                device config not read yet
                                            </Typography>
                                        ) : inputDrift ? (
                                            <SyncProblemIcon
                                                color="warning"
                                                fontSize="small"
                                                titleAccess={inputRec.notes.join('; ')}
                                            />
                                        ) : (
                                            <CheckCircleOutlineIcon
                                                color="success"
                                                fontSize="small"
                                                titleAccess={
                                                    inputRec.extraNotes.length
                                                        ? `input config matches xLights; ${inputRec.extraNotes.join('; ')}`
                                                        : 'input config matches xLights'
                                                }
                                            />
                                        )}
                                        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                                            {inputsRead && inputRec.actualSummary
                                                ? inputRec.actualSummary
                                                : inputRec.intentSummary}
                                        </Typography>
                                    </Stack>
                                )}
                                {d?.contentStatus && (
                                    <Stack
                                        direction="row"
                                        spacing={1}
                                        alignItems="center"
                                        sx={{ mb: hasDetail ? 2 : 0, flexWrap: 'wrap' }}
                                    >
                                        <Typography variant="subtitle2">Content</Typography>
                                        {needsContentDelivery(d.contentStatus) ? (
                                            <SyncProblemIcon
                                                color="warning"
                                                fontSize="small"
                                                titleAccess="this device does not hold the show as it is now"
                                            />
                                        ) : (
                                            <CheckCircleOutlineIcon
                                                color="success"
                                                fontSize="small"
                                                titleAccess="this device holds the show"
                                            />
                                        )}
                                        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                                            {contentStatusLines(d.contentStatus).join(' · ')} ·{' '}
                                            {clock.dateTime(d.contentStatus.checkedAt)}
                                        </Typography>
                                        <Button
                                            size="small"
                                            startIcon={<SendIcon />}
                                            onClick={() => onDistribute(d.id, false)}
                                            disabled={busy}
                                        >
                                            Send
                                        </Button>
                                    </Stack>
                                )}
                                {hasDetail && <DetailSections nodes={d!.detail!} />}
                            </Box>
                        </Collapse>
                    </TableCell>
                </TableRow>
            )}
            {portDialog === 'compare' && (
                <CompactDialog
                    title={`xLights vs controller${row.name ? ` · ${row.name}` : ''}`}
                    onClose={() => setPortDialog(null)}
                    fullScreen
                >
                    {portRows.length > 0 && <PortReconcileTable rows={portRows} />}
                    {serialRows.length > 0 && (
                        <Box sx={{ mt: portRows.length > 0 ? 2 : 0 }}>
                            <SerialReconcileTable rows={serialRows} />
                        </Box>
                    )}
                    {panelRows.length > 0 && (
                        <Box sx={{ mt: portRows.length > 0 || serialRows.length > 0 ? 2 : 0 }}>
                            <PanelMatrixReconcileTable rows={panelRows} />
                        </Box>
                    )}
                    {virtualRows.length > 0 && (
                        <Box sx={{ mt: portRows.length > 0 || serialRows.length > 0 || panelRows.length > 0 ? 2 : 0 }}>
                            <VirtualMatrixReconcileTable rows={virtualRows} />
                        </Box>
                    )}
                    {hasInputData && (
                        <Box sx={{ mt: 2 }}>
                            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                                Input config
                            </Typography>
                            <Typography variant="body2">xLights: {inputRec.intentSummary}</Typography>
                            <Typography variant="body2">
                                Controller:{' '}
                                {inputsRead
                                    ? inputRec.actualSummary || '—'
                                    : playingOwnCopy
                                      ? `none — the board is in ${d?.mode} mode and plays its own copy`
                                      : 'not read yet'}
                            </Typography>
                            {inputRec.notes.map((n, i) => (
                                <Typography key={i} variant="body2" sx={{ color: 'warning.main' }}>
                                    {n}
                                </Typography>
                            ))}
                            {/* A device listening wider than this show needs is
                                not a misconfiguration; nobody sends to it. */}
                            {inputRec.extraNotes.map((n, i) => (
                                <Typography key={`x${i}`} variant="body2" sx={{ color: 'text.secondary' }}>
                                    {n} <span title={EXTRA_TITLE}>(unused by this show)</span>
                                </Typography>
                            ))}
                            {inputsRead && !inputDrift && (
                                <Typography variant="caption" sx={{ color: 'success.main' }}>
                                    in sync
                                </Typography>
                            )}
                        </Box>
                    )}
                    {d?.modeDrift && (
                        <Box sx={{ mt: 2 }}>
                            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                                Mode
                            </Typography>
                            <Typography variant="body2" sx={{ color: 'warning.main' }}>
                                {d.modeDrift} — Reconfigure to set it back
                            </Typography>
                        </Box>
                    )}
                    {d?.sendListDrift && (
                        <Box sx={{ mt: 2 }}>
                            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                                Send list
                            </Typography>
                            <Typography variant="body2" sx={{ color: 'warning.main' }}>
                                {d.sendListDrift} — Send output universes to rewrite it
                            </Typography>
                        </Box>
                    )}
                </CompactDialog>
            )}
            {portDialog === 'map' && (
                <PortVisualizerDialog
                    title={row.name ?? d?.hostname ?? ip ?? ''}
                    modelIntents={row.modelIntents}
                    intent={row.intent}
                    actual={d?.pixelPorts}
                    pixelPortCount={row.pixelPortCount ?? d?.pixelPortCount}
                    serialPortCount={row.serialPortCount ?? d?.serialPortCount}
                    serialIntent={row.serialIntent}
                    serialActual={d?.serialPorts}
                    panelIntent={row.panelMatrixIntent}
                    panelActual={d?.panelMatrices}
                    virtualIntent={row.virtualMatrixIntent}
                    virtualActual={d?.virtualMatrices}
                    onEditWiring={(model) => setRewiring(model ?? null)}
                    onClose={() => setPortDialog(null)}
                />
            )}
            {rewiring !== undefined && <RewireDialog model={rewiring} onClose={() => setRewiring(undefined)} />}
            {uploadOpen && d && (
                <UploadDialog
                    name={row.name ?? d.hostname ?? ip ?? 'this controller'}
                    note={portSettingsNote ?? ''}
                    onClose={() => setUploadOpen(false)}
                    onSubmit={() => {
                        setUploadOpen(false);
                        onUpload(d.id);
                    }}
                />
            )}
        </>
    );
};

/** One running op's progress line; `onCancel` adds a Stop button. */
const OpProgress: React.FC<{ op: ControllerOp; onCancel?: (opId: string) => void }> = ({ op, onCancel }) => {
    const p = op.progress;
    const value = p && p.total > 0 ? Math.min(100, (p.scanned / p.total) * 100) : undefined;
    return (
        <Box sx={{ mb: 1 }}>
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', mb: 0.5 }}>
                <Typography variant="body2">{op.label}</Typography>
                {p && (
                    <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                        {p.phase} · {p.scanned}/{p.total} scanned · {p.alive} alive · {p.identified} identified
                    </Typography>
                )}
                <Box sx={{ flexGrow: 1 }} />
                {onCancel && (
                    <Button
                        size="small"
                        startIcon={<StopIcon />}
                        onClick={() => onCancel(op.id)}
                        sx={{ flexShrink: 0 }}
                    >
                        Stop
                    </Button>
                )}
            </Box>
            <LinearProgress variant={value === undefined ? 'indeterminate' : 'determinate'} value={value} />
        </Box>
    );
};

/** Per-string settings stamped to a default when "set all settings" is on;
 *  otherwise the controller keeps whatever it already has for these. */
/** Reconfigure confirmation; `note` says what becomes of the settings a model leaves unset. */
const UploadDialog: React.FC<{
    name: string;
    note: string;
    onClose: () => void;
    onSubmit: () => void;
}> = ({ name, note, onClose, onSubmit }) => (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
        <DialogTitle>Reconfigure {name}?</DialogTitle>
        <DialogContent>
            <Typography variant="body2" sx={{ mb: 2 }}>
                Sends this show&rsquo;s xLights port configuration to the controller. The controller stops outputting
                for a moment while it applies the change.
            </Typography>
            {note && (
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                    {note}
                </Typography>
            )}
        </DialogContent>
        <DialogActions>
            <Button onClick={onClose}>Cancel</Button>
            <Button color="warning" variant="contained" onClick={onSubmit}>
                Reconfigure
            </Button>
        </DialogActions>
    </Dialog>
);

type DialogMode = 'edit' | 'promote' | 'new';
const DIALOG_TITLE: Record<DialogMode, string> = {
    edit: 'Edit controller record',
    promote: 'Promote to a named record',
    new: 'New controller record',
};

/** A controller that plays the show from its own SD card, which we schedule. */
function isCardPlayer(row: ControllerGridRow): boolean {
    return row.device?.driverType === 'HinksPix' || (row.vendor ?? '').toLowerCase().includes('hinks');
}

/** Create/edit/promote dialog. The name is the record key, so it's read-only
 *  when editing an existing record. */
const RecordDialog: React.FC<{
    mode: DialogMode;
    initialName: string;
    initialAddress: string;
    initialVendor?: string;
    initialModel?: string;
    initialVariant?: string;
    /** Current record override, if any. */
    initialFpsOverride?: number;
    /** What xLights declares, shown as the fallback when no override is set. */
    xlightsMaxFps?: number;
    /** The record's own role, or undefined when it defers to the layout. */
    initialRole?: ControllerActiveState;
    initialPresumeUp?: boolean;
    /** The record's send-from address, if any. */
    initialForceLocalIP?: string;
    /** xLights' Force Local IP, the fallback when the record says nothing. */
    xlightsForceLocalIP?: string;
    /** The record's choice for the per-port settings a model leaves unset, if any. */
    initialPortSettings?: PortSettingsOwner;
    /** xLights' Full xLights Control flag, the fallback when the record says nothing. */
    xlightsFullControl?: boolean;
    /** The player setting, which outranks the record when it is not per-controller. */
    managePortSettings?: PortSettingsManagement;
    /** This computer's addresses, offered as choices. */
    hostAddresses?: string[];
    /** Offer the card schedule choice: the controller plays the show from its own card. */
    cardPlayer?: boolean;
    /** The record's choice of what that card plays by, if any. */
    initialCardSchedule?: CardScheduleMode;
    /** The folder the record's card is written in, if it is written in a reader. */
    initialCardFolder?: string;
    onClose: () => void;
    onSubmit: (name: string, patch: EzpControllerRecordPatch) => void;
}> = ({
    mode,
    initialName,
    initialAddress,
    initialVendor,
    initialModel,
    initialVariant,
    initialFpsOverride,
    xlightsMaxFps,
    initialRole,
    initialPresumeUp,
    initialForceLocalIP,
    xlightsForceLocalIP,
    initialPortSettings,
    xlightsFullControl,
    managePortSettings,
    hostAddresses,
    cardPlayer,
    initialCardSchedule,
    initialCardFolder,
    onClose,
    onSubmit,
}) => {
    const [name, setName] = useState(initialName);
    const [address, setAddress] = useState(initialAddress);
    const [vendor, setVendor] = useState(initialVendor ?? '');
    const [model, setModel] = useState(initialModel ?? '');
    const [variant, setVariant] = useState(initialVariant ?? '');
    const [fps, setFps] = useState(initialFpsOverride !== undefined ? String(initialFpsOverride) : '');
    // '' is "no opinion": the layout decides, which is not the same choice as
    // Enabled and must stay distinguishable from it.
    const [role, setRole] = useState<ControllerActiveState | ''>(initialRole ?? '');
    const [presumeUp, setPresumeUp] = useState(!!initialPresumeUp);
    const [sendFrom, setSendFrom] = useState(initialForceLocalIP ?? '');
    // '' leaves the choice to the layout.
    const [portSettings, setPortSettings] = useState<PortSettingsOwner | ''>(initialPortSettings ?? '');
    // '' is the show's schedule, which is also what an unset record gets.
    const [cardSchedule, setCardSchedule] = useState<CardScheduleMode | ''>(initialCardSchedule ?? '');
    const [cardFolder, setCardFolder] = useState(initialCardFolder ?? '');
    const canBrowse = typeof window !== 'undefined' && typeof window.electronAPI?.selectDirectory === 'function';
    const nameLocked = mode === 'edit';
    const fpsNum = fps.trim() === '' ? undefined : Number(fps);
    const fpsValid = fpsNum === undefined || (Number.isFinite(fpsNum) && fpsNum > 0 && fpsNum <= 1000);
    const sendFromValid = sendFrom.trim() === '' || /^\d{1,3}(\.\d{1,3}){3}$/.test(sendFrom.trim());
    const canSave = name.trim().length > 0 && fpsValid && sendFromValid;
    const submit = () => {
        const patch: EzpControllerRecordPatch = { address: address.trim() || undefined };
        patch.vendor = vendor.trim() || undefined;
        patch.model = model.trim() || undefined;
        patch.variant = variant.trim() || undefined;
        // A record patch is merged, so an absent key keeps the old value; 0
        // is the explicit "no override" (the store drops it).
        patch.fpsOverride = fpsNum ?? 0;
        patch.forceLocalIP = sendFrom.trim();
        patch.portSettings = portSettings;
        if (cardPlayer) {
            patch.cardSchedule = cardSchedule;
            patch.cardFolder = cardFolder.trim();
        }
        patch.active = role === '' ? undefined : role;
        patch.presumeUp = presumeUp;
        onSubmit(name.trim(), patch);
    };
    return (
        <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
            <DialogTitle>{DIALOG_TITLE[mode]}</DialogTitle>
            <DialogContent>
                <Stack spacing={2} sx={{ mt: 1 }}>
                    <TextField
                        label="Name"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        disabled={nameLocked}
                        autoFocus={!nameLocked}
                        fullWidth
                        size="small"
                        helperText={
                            nameLocked
                                ? 'The name is the record key and is fixed here.'
                                : 'Must match the xLights controller name to bind to it.'
                        }
                    />
                    <TextField
                        select
                        label="Part in the show"
                        value={role}
                        onChange={(e) => setRole(e.target.value as ControllerActiveState | '')}
                        fullWidth
                        size="small"
                        SelectProps={{ native: true }}
                        InputLabelProps={{ shrink: true }}
                        helperText="Player and Remote are the parts that play from the controller's own copy of the show; the others are sent the show's live data."
                    >
                        <option value="">Whatever the xLights layout says</option>
                        <option value="enabled">Enabled — takes the show's live data</option>
                        <option value="disabled">Disabled</option>
                        <option value="player">Player — plays the whole show itself</option>
                        <option value="remote">Remote — plays its own channels, follows sync</option>
                    </TextField>
                    {cardPlayer && (
                        <TextField
                            select
                            label="What the card plays by"
                            value={cardSchedule}
                            onChange={(e) => setCardSchedule(e.target.value as CardScheduleMode | '')}
                            fullWidth
                            size="small"
                            SelectProps={{ native: true }}
                            InputLabelProps={{ shrink: true }}
                            helperText="For a Player that runs from its own SD card. Written by Distribute content and by Send schedule."
                        >
                            <option value="">The show’s schedule, as a week of windows on the card</option>
                            <option value="always">Every sequence in the show, all day, every day</option>
                        </TextField>
                    )}
                    {cardPlayer && (
                        <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
                            <TextField
                                label="Card folder"
                                value={cardFolder}
                                onChange={(e) => setCardFolder(e.target.value)}
                                fullWidth
                                size="small"
                                InputLabelProps={{ shrink: true }}
                                placeholder={canBrowse ? 'Browse, or type a path' : 'A path on the player computer'}
                                helperText="Write this controller's content to its card in a card reader instead of over the network. Leave empty to send over the network."
                            />
                            {canBrowse && (
                                <Button
                                    variant="outlined"
                                    sx={{ mt: 0.25, whiteSpace: 'nowrap' }}
                                    onClick={async () => {
                                        const picked = await window.electronAPI!.selectDirectory({
                                            title: "Pick the card's folder",
                                        });
                                        if (picked?.[0]) setCardFolder(picked[0]);
                                    }}
                                >
                                    Browse
                                </Button>
                            )}
                        </Box>
                    )}
                    <FormControlLabel
                        control={<Checkbox checked={presumeUp} onChange={(e) => setPresumeUp(e.target.checked)} />}
                        label="Presume up"
                    />
                    <Typography variant="caption" color="text.secondary" sx={{ mt: -1.5 }}>
                        For a controller that serves normally but will not answer a ping. Without this it reads as
                        absent and content distribution skips it.
                    </Typography>
                    <TextField
                        label="IP / hostname"
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        autoFocus={nameLocked}
                        fullWidth
                        size="small"
                        placeholder="192.168.1.50"
                    />
                    <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                        Identity override (optional) — corrects the vendor/model/variant used for capability lookup when
                        xLights/detection has it wrong or incomplete.
                    </Typography>
                    <Stack direction="row" spacing={1}>
                        <TextField
                            label="Vendor"
                            value={vendor}
                            onChange={(e) => setVendor(e.target.value)}
                            size="small"
                        />
                        <TextField
                            label="Model"
                            value={model}
                            onChange={(e) => setModel(e.target.value)}
                            size="small"
                        />
                        <TextField
                            label="Variant"
                            value={variant}
                            onChange={(e) => setVariant(e.target.value)}
                            size="small"
                        />
                    </Stack>
                    <TextField
                        label="Max FPS override"
                        value={fps}
                        onChange={(e) => setFps(e.target.value)}
                        size="small"
                        type="number"
                        inputProps={{ min: 1, max: 1000, step: 1 }}
                        error={!fpsValid}
                        placeholder={xlightsMaxFps !== undefined ? String(xlightsMaxFps) : 'no limit'}
                        helperText={
                            !fpsValid
                                ? 'Enter a frame rate between 1 and 1000, or leave blank.'
                                : xlightsMaxFps !== undefined
                                  ? `Caps the frame rate sent to this controller. Blank keeps the xLights description's ${xlightsMaxFps} fps ([MFT] tag).`
                                  : 'Caps the frame rate sent to this controller. Blank means no cap (the show rate).'
                        }
                    />
                    <TextField
                        label="Send from (this computer’s address)"
                        value={sendFrom}
                        onChange={(e) => setSendFrom(e.target.value)}
                        size="small"
                        error={!sendFromValid}
                        placeholder={xlightsForceLocalIP ?? 'the route decides'}
                        inputProps={{ list: 'ezp-host-addresses' }}
                        helperText={
                            !sendFromValid
                                ? 'Enter one of this computer’s IPv4 addresses, or leave blank.'
                                : xlightsForceLocalIP
                                  ? `The interface this controller’s data leaves from. Blank keeps xLights’ Force Local IP, ${xlightsForceLocalIP}.`
                                  : 'The interface this controller’s data leaves from. Blank lets the route to the controller decide.'
                        }
                    />
                    <datalist id="ezp-host-addresses">
                        {(hostAddresses ?? []).map((a) => (
                            <option key={a} value={a} />
                        ))}
                    </datalist>
                    <TextField
                        select
                        label="Port settings a model leaves unset"
                        value={portSettings}
                        onChange={(e) => setPortSettings(e.target.value as PortSettingsOwner | '')}
                        fullWidth
                        size="small"
                        SelectProps={{ native: true }}
                        InputLabelProps={{ shrink: true }}
                        helperText={
                            managePortSettings === 'all' || managePortSettings === 'none'
                                ? `Brightness, gamma, color order and the like. The player’s Manage port settings setting covers ${managePortSettings === 'all' ? 'every' : 'no'} controller, which outranks this choice.`
                                : `Brightness, gamma, color order and the like. xLights’ Full xLights Control is ${xlightsFullControl ? 'on' : 'off'} for this controller.`
                        }
                    >
                        <option value="">Whatever the xLights layout says</option>
                        <option value="managed">
                            Managed — set to the controller’s defaults by Reconfigure, all compared
                        </option>
                        <option value="controller">Left to the controller — not set, and not compared</option>
                    </TextField>
                </Stack>
            </DialogContent>
            <DialogActions>
                <Button onClick={onClose}>Cancel</Button>
                <Button variant="contained" disabled={!canSave} onClick={submit}>
                    Save
                </Button>
            </DialogActions>
        </Dialog>
    );
};

interface ControllersScreenProps {
    title: string;
    statusArea?: React.ReactNode[];
}

export const ControllersScreen: React.FC<ControllersScreenProps> = ({ title, statusArea }) => {
    const dispatch = useDispatch<AppDispatch>();
    const { interfaces, devices, operations, known, networkPolicies, contentDist } = useSelector(
        (s: RootState) => s.controllerOps,
    );
    const [contentDialogOpen, setContentDialogOpen] = useState(false);
    // Stamp of the report on screen when a send or check was asked for here,
    // so a new report (one with a note) can be told from it.
    const askedFrom = useRef<string | null>(null);
    // Devices that hold their own copy of the show, and how many are behind it.
    const contentTargetCount = useMemo(() => contentTargets(devices).length, [devices]);
    const contentBehindCount = useMemo(
        () => contentTargets(devices).filter((d) => needsContentDelivery(d.contentStatus)).length,
        [devices],
    );
    const contentRun = contentDist?.run;
    // Live per-controller health, overlaid onto the grid rows.
    const statusesRaw = useSelector((s: RootState) => s.runtime?.combined?.controller?.controllers);
    const managePortSettings = useSelector((s: RootState) => s.playbackSettings.settings.managePortSettings);
    // Base URL for the player's /proxy bridge (see controllerUrl).
    const { url: serverBase } = useFrameServerUrl();

    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [depth, setDepth] = useState<Depth>('full');
    const [fppProxy, setFppProxy] = useState(false);
    const [sortKey, setSortKey] = useState<SortKey>('name');
    const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
    const [showUnidentified, setShowUnidentified] = useState(true);
    const [dialog, setDialog] = useState<{
        mode: DialogMode;
        name: string;
        address: string;
        vendor?: string;
        model?: string;
        variant?: string;
        fpsOverride?: number;
        maxFps?: number;
        role?: ControllerActiveState;
        presumeUp?: boolean;
        forceLocalIP?: string;
        xlightsForceLocalIP?: string;
        portSettings?: PortSettingsOwner;
        xlightsFullControl?: boolean;
        cardPlayer?: boolean;
        cardSchedule?: CardScheduleMode;
        cardFolder?: string;
    } | null>(null);

    const policyFor = (cidr: string) => (networkPolicies ?? []).find((p) => p.cidr === cidr);

    // Seed the scan selection once, when networks first arrive; after that it
    // is the user's — including "none checked", which simply disables Scan.
    const seeded = useRef(false);
    useEffect(() => {
        if (!seeded.current && interfaces.length > 0) {
            seeded.current = true;
            const expected = interfaces.filter((i) => policyFor(i.network)?.expectControllers);
            const pool = expected.length > 0 ? expected : interfaces;
            setSelected(new Set(pool.map((i) => i.network)));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [interfaces, networkPolicies]);

    const isChecked = (cidr: string) => selected.has(cidr);
    const toggle = (cidr: string) =>
        setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(cidr)) next.delete(cidr);
            else next.add(cidr);
            return next;
        });
    const effective = [...selected];
    const setNetworkPolicy = (cidr: string, patch: { allow?: boolean; expectControllers?: boolean }) =>
        dispatch(issueControllerCommand({ cmd: 'network', cidr, patch }));

    const ops = Object.values(operations);
    // Queued ops are waiting for a slot on the player; for the UI they are work in progress.
    const running = ops.filter((o) => o.status === 'running' || o.status === 'queued');
    const scanning = running.some((o) => o.kind === 'scan');
    // Failed ops stay until someone dismisses them, which removes them on the
    // player for every client.
    // Automatic reads are left out: a controller that refused one stays marked
    // unread, which says the same thing without looking like a fault.
    const failed = ops
        .filter((o) => o.status === 'error' && o.origin !== 'auto')
        .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''));
    const dismissError = (opId: string) => dispatch(issueControllerCommand({ cmd: 'dismiss', opId }));
    const deviceList = Object.values(devices).sort(
        (a, b) => ipKey(a.ip) - ipKey(b.ip) || sourceRank(a) - sourceRank(b),
    );

    const rows = overlayHealth(reconcileControllers(known ?? [], deviceList), statusesRaw ?? []);
    // Operations against one controller show on its row (spinner or error
    // icon); the Operations card keeps scans and anything no row claims.
    const rowTarget = (row: ControllerGridRow): string => row.device?.id ?? `${row.address ?? ''}|direct`;
    const rowTargets = new Set(rows.map(rowTarget));
    const runningByTarget = new Map<string, ControllerOp>();
    for (const o of running) if (rowTargets.has(o.target)) runningByTarget.set(o.target, o);
    const failedByTarget = new Map<string, ControllerOp>();
    for (const o of failed)
        if (rowTargets.has(o.target) && !failedByTarget.has(o.target)) failedByTarget.set(o.target, o);
    const cardRunning = running.filter((o) => !rowTargets.has(o.target));
    const errored = failed.filter((o) => !rowTargets.has(o.target)).slice(0, 5);

    // Reload Show: the same button as on the Player page, which also
    // clears what was learned from the network. Not while the show runs or a
    // controller operation is still going.
    const playerStatus = useSelector((s: RootState) => s.runtime?.combined?.player?.status);
    const showActive = isPlaybackActive(playerStatus);
    const reloadBlocked = showActive
        ? 'Stop the show to reload'
        : running.length > 0
          ? 'Wait for the running controller operation to finish'
          : undefined;
    const reloadAll = () => void dispatch(callImmediateCommand({ command: 'resetplayback' }));
    // Enabled-but-unreachable controllers on networks this player has no interface on.
    const offNetwork = findOffNetworkControllers(rows, interfaces);
    const hostNetworkList = interfaces.map((i) => i.network).join(', ');
    const hostAddresses = interfaces.map((i) => i.address);
    const sortVal = (r: ControllerGridRow): string | number => {
        switch (sortKey) {
            case 'state':
                return STATE_RANK[r.state];
            case 'enabled':
                // The order the pills read in, so the column sorts by what it
                // shows; ghosts have no pill and go last.
                return r.name ? ENABLE_RANK[enableKind(r)] : 5;
            case 'ip':
                return ipKey(r.device?.ip ?? r.address ?? '');
            case 'type':
                return (r.device?.driverType ?? r.model ?? r.vendor ?? '').toLowerCase();
            case 'name':
            default:
                // Unnamed ghosts sort after named records (the '~' prefix).
                return (r.name ?? `~${r.device?.hostname ?? r.device?.ip ?? ''}`).toLowerCase();
        }
    };
    const sortedRows = [...rows].sort((a, b) => {
        const av = sortVal(a);
        const bv = sortVal(b);
        const cmp = av < bv ? -1 : av > bv ? 1 : 0;
        return sortDir === 'asc' ? cmp : -cmp;
    });
    // A ghost with a driver is a real controller find and always shows.
    const visibleRows = sortedRows.filter(
        (r) => showUnidentified || r.state !== 'unregistered' || !!r.device?.driverType,
    );
    const hiddenCount = sortedRows.length - visibleRows.length;
    const count = (s: ControllerRecordState) => rows.filter((r) => r.state === s).length;
    const toggleSort = (key: SortKey) => {
        if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
        else {
            setSortKey(key);
            setSortDir('asc');
        }
    };

    const cancelOp = (opId: string) => dispatch(issueControllerCommand({ cmd: 'cancel', opId }));

    const runScan = () => {
        // A sweep only pings, so show everything; identify/full hide bare hosts.
        setShowUnidentified(depth === 'sweep');
        const command: ControllerCommand = {
            cmd: 'scan',
            networks: effective.map((cidr) => ({ cidr })),
            depth,
            recurseFppProxies: fppProxy,
        };
        dispatch(issueControllerCommand(command));
    };
    const refresh = () => dispatch(issueControllerCommand({ cmd: 'refreshInterfaces' }));

    const busyTargets = new Set(running.map((o) => o.target));
    const loadDetail = (id: string, address?: string) =>
        dispatch(issueControllerCommand({ cmd: 'status', id, address, depth: 'full' }));
    /** Send (or price) this show's content, to one device or to all of them. */
    const distribute = (ids: string[] | undefined, checkOnly: boolean, scheduleOnly = false) => {
        askedFrom.current = contentDist?.lastReport?.finishedAt ?? '';
        return dispatch(
            issueControllerCommand({
                cmd: 'distribute',
                ...(ids?.length ? { ids } : {}),
                ...(checkOnly ? { checkOnly: true } : {}),
                ...(scheduleOnly ? { scheduleOnly: true } : {}),
            }),
        );
    };
    // Only a run that did nothing, for the show or for one of its devices,
    // opens the dialog by itself; a real run shows its progress on the card
    // and the rows.
    useEffect(() => {
        const report = contentDist?.lastReport;
        if (askedFrom.current === null || !report || report.finishedAt === askedFrom.current) return;
        askedFrom.current = null;
        if (report.note || report.targets.some((t) => t.note)) setContentDialogOpen(true);
    }, [contentDist?.lastReport]);

    const runDeviceAction = (id: string, a: ControllerDeviceAction) => {
        const blurb = a.description ? ` ${a.description}.` : '';
        if (!a.dangerous || window.confirm(`${a.label} now?${blurb}`)) {
            dispatch(issueControllerCommand({ cmd: 'action', id, action: a.id }));
        }
    };
    // Confirmation lives in the row's UploadDialog.
    const upload = (id: string) => {
        dispatch(issueControllerCommand({ cmd: 'upload', id, scope: 'full' }));
    };
    // The player's send list: every controller's channels, not this one row's.
    const uploadOutputs = (id: string) => {
        dispatch(issueControllerCommand({ cmd: 'upload', id, scope: 'outputs' }));
    };

    // Bulk actions — fan the per-row commands out over reachable known rows.
    const [bulkBusy, setBulkBusy] = useState<'upload' | 'reboot' | 'refresh' | null>(null);
    // Bulk actions skip disabled controllers and ones not currently answering:
    // a row counts when it is present (a scan found it, or its ping is up) and
    // its ping is not down.
    const enabledRow = (r: ControllerGridRow): boolean =>
        r.enableState ? r.enableState !== 'disabled' : r.active !== false;
    const answering = (r: ControllerGridRow): boolean => r.state === 'present' && r.health?.connectivity !== 'Down';
    // Eligible for upload and reboot: also scan-backed, so there is a device to address.
    const bulkRows = rows.filter((r) => enabledRow(r) && answering(r) && !!r.device);
    // Refresh all: a status read works from a bare known address (the backend
    // materializes the device from the probe), so it needs no prior scan; a
    // pinging record counts even before one has matched it.
    const refreshAllRows = rows.filter((r) => enabledRow(r) && answering(r) && (r.device?.id ?? r.address));
    // Same gate as the per-row Reconfigure: identified device, xLights intent,
    // and not an xLights "Player Only" record (nothing to write).
    const uploadAllRows = bulkRows.filter(
        (r) =>
            !!r.name &&
            !!r.device!.driverType &&
            r.device!.driverType !== 'EZPlayer' &&
            !isPlayerOnlyRecord(r) &&
            (r.source === 'xlights' ||
                r.source === 'both' ||
                (r.intent?.length ?? 0) > 0 ||
                (r.serialIntent?.length ?? 0) > 0 ||
                (r.panelMatrixIntent?.length ?? 0) > 0 ||
                (r.virtualMatrixIntent?.length ?? 0) > 0),
    );
    // The player goes in the same run with its own upload, the send list.
    // A cape-based FPP player is in both lists. FPP only.
    const playerSendListRows = bulkRows.filter(
        (r) => !!r.name && contentRoleOf(r) === 'player' && r.device!.driverType === 'FPP',
    );
    // Count controllers, not uploads: a cape-based FPP player is in both lists.
    const reconfigureAllCount = new Set([...uploadAllRows, ...playerSendListRows].map((r) => r.key)).size;
    // Mirror the per-row reboot gate: the actions list (when present) must offer reboot/restart.
    const rebootAllRows = bulkRows.filter((r) => {
        const d = r.device!;
        if (!d.driverType || d.driverType === 'EZPlayer') return false;
        return d.actions ? d.actions.some((a) => a.id === 'reboot' || a.id === 'restart') : true;
    });
    const rebootActionId = (d: DiscoveredController): string =>
        d.actions?.find((a) => a.id === 'reboot')?.id ?? d.actions?.find((a) => a.id === 'restart')?.id ?? 'reboot';

    interface BulkTask {
        command: ControllerCommand;
    }
    /**
     * Issue every command of a bulk run at once. The player runs a few of each
     * kind at a time and queues the rest, so all of them show as queued or
     * running straight away, in every client.
     */
    const runBulk = async (which: 'upload' | 'reboot' | 'refresh', tasks: BulkTask[]): Promise<void> => {
        setBulkBusy(which);
        try {
            // Per-device failures surface on their rows; one rejection must not stop the rest.
            await Promise.allSettled(tasks.map((t) => dispatch(issueControllerCommand(t.command)).unwrap()));
        } finally {
            setBulkBusy(null);
        }
    };
    const refreshAll = () =>
        void runBulk(
            'refresh',
            refreshAllRows.map((r) => {
                // Same addressing as the row's own Refresh Details.
                const id = r.device?.id ?? `${r.address}|direct`;
                return { command: { cmd: 'status', id, address: r.device ? undefined : r.address, depth: 'full' } };
            }),
        );
    const uploadAll = () => {
        const players = playerSendListRows.length
            ? ` Also writes the send list of ${playerSendListRows.map((r) => r.name).join(', ')}.`
            : '';
        if (
            window.confirm(
                `Send the xLights configuration (universes + string outputs) to ${uploadAllRows.length} ` +
                    `reachable controller(s)? This rewrites their port config. Settings a model leaves unset ` +
                    `follow each controller’s port-settings choice.${players}`,
            )
        ) {
            void runBulk('upload', [
                ...uploadAllRows.map((r) => ({
                    command: { cmd: 'upload', id: r.device!.id, scope: 'full' } as ControllerCommand,
                })),
                ...playerSendListRows.map((r) => ({
                    command: { cmd: 'upload', id: r.device!.id, scope: 'outputs' } as ControllerCommand,
                })),
            ]);
        }
    };
    const rebootAll = () => {
        if (
            window.confirm(
                `Reboot ${rebootAllRows.length} reachable controller(s) now? ` +
                    'They all go dark until they finish booting.',
            )
        ) {
            void runBulk(
                'reboot',
                rebootAllRows.map((r) => ({
                    command: { cmd: 'action', id: r.device!.id, action: rebootActionId(r.device!) },
                })),
            );
        }
    };

    // Record actions — write name-keyed overrides in the show folder.
    const setRecord = (name: string, patch: EzpControllerRecordPatch) =>
        dispatch(issueControllerCommand({ cmd: 'record', name, patch }));
    // Re-enabling clears the override rather than writing 'enabled': this
    // toggle means "in the show or not", while 'enabled' is the stronger claim
    // that this is an ordinary controller -- which would quietly stop an
    // "xLights Only" remote being a remote. That choice belongs in the dialog,
    // where it is made deliberately.
    const setActive = (name: string, active: boolean) => setRecord(name, { active: active ? undefined : 'disabled' });
    const deleteRecord = (name: string) => {
        if (
            window.confirm(
                `Remove the EZPlayer record for "${name}"? The controller stays in xLights; this only drops our entry/override.`,
            )
        )
            setRecord(name, { deleted: true });
    };
    const openEdit = (row: ControllerGridRow) =>
        setDialog({
            mode: 'edit',
            name: row.name ?? '',
            address: row.address ?? '',
            vendor: row.vendor,
            model: row.model,
            fpsOverride: row.fpsOverride,
            maxFps: row.maxFps,
            role: row.role,
            presumeUp: row.presumeUp,
            forceLocalIP: row.forceLocalIPOverride,
            xlightsForceLocalIP: row.forceLocalIP,
            portSettings: row.portSettingsOverride,
            xlightsFullControl: row.fullxLightsControl,
            cardPlayer: isCardPlayer(row),
            cardSchedule: row.cardSchedule,
            cardFolder: row.cardFolder,
        });
    const openPromote = (row: ControllerGridRow) =>
        setDialog({ mode: 'promote', name: row.device?.hostname ?? '', address: row.device?.ip ?? '' });
    const openNew = () => setDialog({ mode: 'new', name: '', address: '' });
    const submitDialog = (name: string, patch: EzpControllerRecordPatch) => {
        if (dialog && dialog.mode !== 'edit') patch.own = true;
        setRecord(name, patch);
        setDialog(null);
    };

    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
            <Box sx={{ flexShrink: 0, padding: 2, paddingBottom: 0 }}>
                <PageHeader heading={title} children={statusArea} />
            </Box>
            {/* Gap lives inside the scroll box so the first card's top edge isn't clipped. */}
            <Box sx={{ padding: 2, overflowY: 'auto', flexGrow: 1 }}>
                {/* Running operations, undismissed failures, and off-network controllers */}
                {(cardRunning.length > 0 || errored.length > 0 || offNetwork.length > 0) && (
                    <Card sx={{ p: 3, mb: 3, maxWidth: 820 }}>
                        <Typography variant="subtitle1" sx={{ mb: 2 }}>
                            {cardRunning.length > 0 || errored.length > 0 ? 'Operations' : 'Network'}
                        </Typography>
                        {cardRunning.map((op) => (
                            <OpProgress key={op.id} op={op} onCancel={op.kind === 'scan' ? cancelOp : undefined} />
                        ))}
                        {errored.map((op) => (
                            <Box key={op.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
                                <WarningAmberIcon color="error" fontSize="small" />
                                <Typography variant="body2" sx={{ flexGrow: 1 }}>
                                    {op.label} failed{op.error ? `: ${op.error}` : ''}
                                </Typography>
                                <Button size="small" onClick={() => dismissError(op.id)}>
                                    Dismiss
                                </Button>
                            </Box>
                        ))}
                        {/* One row per missing network, citing one controller; clears itself
                            once the controller answers or its address changes. */}
                        {offNetwork.map((g) => (
                            <Box key={g.network} sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
                                <WarningAmberIcon color="warning" fontSize="small" />
                                <Typography variant="body2" sx={{ flexGrow: 1 }}>
                                    {`${g.example.name} (${g.example.address}) ${
                                        g.others > 0
                                            ? `and ${g.others} other controller${g.others > 1 ? 's' : ''} are`
                                            : 'is'
                                    } not on any network this player is connected to (${hostNetworkList}). Check the controller's IP or this player's networks.`}
                                </Typography>
                            </Box>
                        ))}
                    </Card>
                )}

                {/* Reconciliation grid */}
                <Card sx={{ p: { xs: 1, sm: 3 }, mb: 3 }}>
                    {/* Title row: what's here (summary) and the everyday commands. */}
                    <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
                        <Typography variant="subtitle1" sx={{ mr: 1 }}>
                            Controllers
                        </Typography>
                        <Chip size="small" color="success" variant="outlined" label={`${count('present')} present`} />
                        {/* Presumed and unknown are shown only when there are
                            any, so the usual case keeps a short header -- but
                            without them the counts would not add up to the
                            rows on screen. */}
                        {count('presumed') > 0 && (
                            <Tooltip title={STATE_META.presumed.title ?? ''}>
                                <Chip
                                    size="small"
                                    color="success"
                                    variant="outlined"
                                    label={`${count('presumed')} presumed`}
                                />
                            </Tooltip>
                        )}
                        <Chip size="small" label={`${count('absent')} absent`} />
                        {count('unknown') > 0 && (
                            <Tooltip title={STATE_META.unknown.title ?? ''}>
                                <Chip size="small" label={`${count('unknown')} unknown`} />
                            </Tooltip>
                        )}
                        <Chip
                            size="small"
                            color="warning"
                            variant="outlined"
                            label={`${count('unregistered')} unregistered`}
                        />
                        <Box sx={{ flexGrow: 1 }} />
                        <Tooltip
                            title={
                                reloadBlocked ??
                                'Rereads the show folder, reopens all controllers, and restarts the schedule. Only needed after changing files on disk or if something has gone wrong.'
                            }
                        >
                            <span>
                                <Button
                                    size="small"
                                    startIcon={<RestartAltIcon />}
                                    onClick={reloadAll}
                                    disabled={!!reloadBlocked}
                                >
                                    Reload Show
                                </Button>
                            </span>
                        </Tooltip>
                        <Button
                            size="small"
                            variant="outlined"
                            startIcon={<RefreshIcon />}
                            onClick={refreshAll}
                            disabled={bulkBusy !== null || refreshAllRows.length === 0}
                            title="Re-read the details of every present controller (no network scan)"
                        >
                            {bulkBusy === 'refresh' ? 'Refreshing…' : `Refresh all (${refreshAllRows.length})`}
                        </Button>
                        <Button size="small" startIcon={<AddIcon />} onClick={openNew}>
                            New record
                        </Button>
                    </Box>
                    {/* Toolbar: view options on the left, bulk device actions on the right. */}
                    <Box
                        sx={{
                            display: 'flex',
                            alignItems: 'center',
                            flexWrap: 'wrap',
                            gap: 1,
                            mt: 1,
                            mb: 2,
                            py: 0.5,
                            borderTop: '1px solid',
                            borderBottom: '1px solid',
                            borderColor: 'divider',
                        }}
                    >
                        <FormControlLabel
                            sx={{ ml: 0 }}
                            control={
                                <Checkbox
                                    size="small"
                                    checked={showUnidentified}
                                    onChange={(e) => setShowUnidentified(e.target.checked)}
                                />
                            }
                            label={
                                <Typography variant="body2">
                                    Show unidentified{hiddenCount > 0 ? ` (${hiddenCount} hidden)` : ''}
                                </Typography>
                            }
                        />
                        <Box sx={{ flexGrow: 1 }} />
                        <Typography variant="caption" sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>
                            All present controllers:
                        </Typography>
                        <Button
                            size="small"
                            color="warning"
                            startIcon={<PublishIcon />}
                            onClick={uploadAll}
                            disabled={bulkBusy !== null || reconfigureAllCount === 0}
                            title="Send the xLights configuration to every reachable controller with intent, and the show player its send list"
                        >
                            {bulkBusy === 'upload' ? 'Reconfiguring…' : `Reconfigure all (${reconfigureAllCount})`}
                        </Button>
                        <Button
                            size="small"
                            color="warning"
                            startIcon={<RestartAltIcon />}
                            onClick={rebootAll}
                            disabled={bulkBusy !== null || rebootAllRows.length === 0}
                            title="Reboot every reachable identified controller"
                        >
                            {bulkBusy === 'reboot' ? 'Rebooting…' : `Reboot all (${rebootAllRows.length})`}
                        </Button>
                        {contentTargetCount > 0 && (
                            <>
                                <Button
                                    size="small"
                                    startIcon={<SendIcon />}
                                    onClick={() => distribute(undefined, false)}
                                    disabled={!!contentRun}
                                    title="Send this show’s sequences and their audio to every device that holds its own copy"
                                >
                                    {contentRun ? 'Distributing…' : `Distribute content (${contentTargetCount})`}
                                </Button>
                                <Button
                                    size="small"
                                    startIcon={<ListAltIcon />}
                                    onClick={() => setContentDialogOpen(true)}
                                    title="What each device holds, and what the last run did"
                                >
                                    Content status
                                    {contentBehindCount > 0 ? ` (${contentBehindCount} behind)` : ''}
                                </Button>
                            </>
                        )}
                    </Box>
                    {rows.length === 0 ? (
                        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                            No controllers known or discovered yet. Load a show layout, or pick networks and run a scan.
                        </Typography>
                    ) : (
                        // The Card clips overflow, which hid the Actions column on small displays.
                        <Box sx={{ overflowX: 'auto' }}>
                            <Table size="small">
                                <TableHead>
                                    <TableRow>
                                        <TableCell sx={{ width: 32 }} />
                                        {(
                                            [
                                                ['state', 'State'],
                                                ['enabled', 'Enabled'],
                                                ['name', 'Name'],
                                                ['ip', 'IP'],
                                                ['type', 'Type'],
                                            ] as [SortKey, string][]
                                        ).map(([key, label]) => (
                                            <TableCell key={key} sortDirection={sortKey === key ? sortDir : false}>
                                                <TableSortLabel
                                                    active={sortKey === key}
                                                    direction={sortKey === key ? sortDir : 'asc'}
                                                    onClick={() => toggleSort(key)}
                                                >
                                                    {label}
                                                </TableSortLabel>
                                            </TableCell>
                                        ))}
                                        <TableCell
                                            sx={{ textAlign: 'right', whiteSpace: 'nowrap' }}
                                            title="Frame-rate cap for this controller: the xLights description's [MFT] tag, or the record override (*). Edit record to change."
                                        >
                                            Max FPS
                                        </TableCell>
                                        <TableCell sx={{ textAlign: 'right' }}>Actions</TableCell>
                                    </TableRow>
                                </TableHead>
                                <TableBody>
                                    {visibleRows.map((row) => (
                                        <GridRow
                                            key={row.key}
                                            row={row}
                                            busy={busyTargets.has(rowTarget(row))}
                                            runningOp={runningByTarget.get(rowTarget(row))}
                                            failedOp={failedByTarget.get(rowTarget(row))}
                                            onDismiss={dismissError}
                                            serverBase={serverBase}
                                            hostAddresses={hostAddresses}
                                            onStatus={loadDetail}
                                            onDistribute={(id, checkOnly) => distribute([id], checkOnly)}
                                            onSendSchedule={(id) => distribute([id], false, true)}
                                            onAction={runDeviceAction}
                                            onUpload={upload}
                                            onUploadOutputs={uploadOutputs}
                                            onActivate={setActive}
                                            onEdit={openEdit}
                                            onPromote={openPromote}
                                            onDelete={deleteRecord}
                                        />
                                    ))}
                                </TableBody>
                            </Table>
                        </Box>
                    )}
                </Card>

                <ContentDistributionDialog open={contentDialogOpen} onClose={() => setContentDialogOpen(false)} />

                {/* Networks + scan — below the grid: finding controllers is the
                     occasional task, reading the grid is the frequent one. */}
                <Card sx={{ p: 3, mb: 3, maxWidth: 820 }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
                        <Typography variant="subtitle1" sx={{ flexGrow: 1 }}>
                            Networks
                        </Typography>
                        <Button size="small" startIcon={<RefreshIcon />} onClick={refresh}>
                            Refresh
                        </Button>
                    </Box>

                    {interfaces.length > 0 && (
                        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2 }}>
                            Check <b>Controllers on this network</b> for the networks where you expect to find your
                            controllers. Your choice is saved, and those networks are pre-selected for scanning
                            whenever this screen opens.
                        </Typography>
                    )}

                    {interfaces.length === 0 ? (
                        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2 }}>
                            No external networks found on this host.
                        </Typography>
                    ) : (
                        // The Card clips overflow, which hid the right-hand columns on small displays.
                        <Box sx={{ overflowX: 'auto', mb: 2 }}>
                            <Table size="small">
                                <TableHead>
                                    <TableRow>
                                        <TableCell sx={{ width: 48 }}>Scan</TableCell>
                                        <TableCell>Network</TableCell>
                                        <TableCell>Interface</TableCell>
                                        <TableCell sx={{ whiteSpace: 'nowrap' }}>
                                            <Tooltip title="Check the networks where you expect to find your controllers. Your choice is saved, and those networks are pre-selected for scanning the next time this screen opens.">
                                                <span>Controllers on this network</span>
                                            </Tooltip>
                                        </TableCell>
                                        <TableCell sx={{ whiteSpace: 'nowrap' }}>
                                            <Tooltip title="Let a browser or the cloud UI reach this network's devices through this player. Scanning is unaffected.">
                                                <span>Proxy Allowed</span>
                                            </Tooltip>
                                        </TableCell>
                                    </TableRow>
                                </TableHead>
                                <TableBody>
                                    {interfaces.map((n) => {
                                        const pol = policyFor(n.network);
                                        // Proxy policy governs who may reach in from outside; it says
                                        // nothing about whether we scan this network or expect
                                        // controllers on it, so it leaves the rest of the row alone.
                                        const proxyAllowed = pol?.allow !== false;
                                        return (
                                            <TableRow key={n.network}>
                                                <TableCell padding="checkbox">
                                                    <Checkbox
                                                        size="small"
                                                        checked={isChecked(n.network)}
                                                        onChange={() => toggle(n.network)}
                                                    />
                                                </TableCell>
                                                <TableCell sx={{ fontFamily: 'monospace', whiteSpace: 'nowrap' }}>
                                                    {n.network}
                                                </TableCell>
                                                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                                                    {n.name}
                                                    <Typography
                                                        variant="caption"
                                                        sx={{
                                                            display: 'block',
                                                            color: 'text.secondary',
                                                            fontFamily: 'monospace',
                                                        }}
                                                    >
                                                        {n.address}
                                                    </Typography>
                                                </TableCell>
                                                <TableCell>
                                                    <Checkbox
                                                        size="small"
                                                        checked={!!pol?.expectControllers}
                                                        onChange={(e) =>
                                                            setNetworkPolicy(n.network, {
                                                                expectControllers: e.target.checked,
                                                            })
                                                        }
                                                        inputProps={{
                                                            'aria-label': 'I expect to find controllers on this network; pre-select it for scanning',
                                                        }}
                                                    />
                                                </TableCell>
                                                <TableCell>
                                                    <Checkbox
                                                        size="small"
                                                        checked={proxyAllowed}
                                                        onChange={(e) =>
                                                            setNetworkPolicy(n.network, { allow: e.target.checked })
                                                        }
                                                        inputProps={{
                                                            'aria-label':
                                                                'let remote clients reach this network through this player',
                                                        }}
                                                    />
                                                </TableCell>
                                            </TableRow>
                                        );
                                    })}
                                </TableBody>
                            </Table>
                        </Box>
                    )}

                    <Stack direction="row" spacing={2} alignItems="center" sx={{ flexWrap: 'wrap', gap: 1 }}>
                        <ToggleButtonGroup
                            size="small"
                            exclusive
                            value={depth}
                            onChange={(_e, v: Depth | null) => v && setDepth(v)}
                        >
                            <ToggleButton value="sweep">Sweep</ToggleButton>
                            <ToggleButton value="identify">Identify</ToggleButton>
                            <ToggleButton value="full">Full</ToggleButton>
                        </ToggleButtonGroup>

                        <FormControlLabel
                            control={<Checkbox checked={fppProxy} onChange={(e) => setFppProxy(e.target.checked)} />}
                            label="Follow FPP proxies"
                        />

                        <Box sx={{ flexGrow: 1 }} />

                        <Button
                            variant="contained"
                            startIcon={<RadarIcon />}
                            onClick={runScan}
                            disabled={scanning || effective.length === 0}
                        >
                            {scanning ? 'Scanning…' : 'Scan'}
                        </Button>
                    </Stack>
                </Card>
            </Box>
            {dialog && (
                <RecordDialog
                    mode={dialog.mode}
                    initialName={dialog.name}
                    initialAddress={dialog.address}
                    initialVendor={dialog.vendor}
                    initialModel={dialog.model}
                    initialVariant={dialog.variant}
                    initialFpsOverride={dialog.fpsOverride}
                    xlightsMaxFps={dialog.maxFps}
                    initialRole={dialog.role}
                    initialPresumeUp={dialog.presumeUp}
                    initialForceLocalIP={dialog.forceLocalIP}
                    xlightsForceLocalIP={dialog.xlightsForceLocalIP}
                    initialPortSettings={dialog.portSettings}
                    xlightsFullControl={dialog.xlightsFullControl}
                    managePortSettings={managePortSettings}
                    hostAddresses={hostAddresses}
                    cardPlayer={dialog.cardPlayer}
                    initialCardSchedule={dialog.cardSchedule}
                    initialCardFolder={dialog.cardFolder}
                    onClose={() => setDialog(null)}
                    onSubmit={submitDialog}
                />
            )}
        </Box>
    );
};
