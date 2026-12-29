import { PageHeader, ToastMsgs } from '@ezplayer/shared-ui-components';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import StopIcon from '@mui/icons-material/Stop';
import QueueMusicIcon from '@mui/icons-material/QueueMusic';
import {
    Accordion,
    AccordionDetails,
    AccordionSummary,
    Autocomplete,
    Button,
    Card,
    CardContent,
    Chip,
    CircularProgress,
    Grid,
    TextField,
    Typography,
    useTheme,
} from '@mui/material';
import { Box } from '../box/Box';
import { format } from 'date-fns';
import React, { useState, useEffect, useMemo } from 'react';
import { usePlayerTimeZone } from '../../hooks/usePlayerTimeZone';
import { playerWallDate, playerZoneSuffix } from '../../util/playerZone';
import { v4 as uuidv4 } from 'uuid';
import type { SxProps, Theme } from '@mui/material';

import { useDispatch, useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import { CLOUD } from '../../constants/routes';

// Types
import { AppDispatch, RootState } from '../../store/Store';
import { StatsDialog } from './StatsDialog';
import { PlaybackDetailDialog } from '../player/PlaybackDetailDialog';
import type { ControllerStatus } from '@ezplayer/ezplayer-core';
import {
    type ControllerStatusSeverity,
    controllerStatusLabel,
    getControllerSeverity,
    getControllersSeverity,
    getControllerStats,
    severityToChipColor,
    severityToMainColor,
} from './ControllerHelpers';
import { QueueCard } from './QueueCard';
import { ViewerControlCard } from './ViewerControlCard';
import { VirtualMatrixCard } from './VirtualMatrixCard';
import { ContentDistributionCard } from './ContentDistributionCard';
import { EzrgbPromoCard, useShowEzrgbPromo } from '../cloud/EzrgbPromoCard';
import { hasContentDistribution } from '../content-dist/contentDistHelpers';
import { callImmediateCommand } from '../../store/slices/RuntimeStore';
import { normalizeTagList, songMatchesAnyTag } from '../../services/jukeboxFilter';
import type { EZPElectronAPI } from '@ezplayer/ezplayer-core';
import { isSequencePlayable, activeRequestFor } from '@ezplayer/ezplayer-core';

// Extend Window interface to include electronAPI
declare global {
    interface Window {
        electronAPI?: EZPElectronAPI;
    }
}

const getControllerStatusLabel = (controllers?: ControllerStatus[]) => {
    if (!controllers) return 'No data';
    const stat = getControllerStats(controllers);

    if (stat.total === stat.online) return 'All controllers online';
    if (stat.online === 0) return 'No controllers online';
    return `${stat.offline} controller(s) offline`;
};

/** Section chrome only (no full-area background); status is conveyed by left accent + border. */
function severityToSectionSurfaceSx(severity: ControllerStatusSeverity): SxProps<Theme> {
    return {
        border: '1px solid',
        borderColor: 'divider',
        borderLeftWidth: 4,
        borderLeftStyle: 'solid',
        borderLeftColor: severityToMainColor(severity),
        bgcolor: 'transparent',
        '&:before': { display: 'none' },
    };
}

/** A date and time on the player's clock. */
const formatTime = (timestamp?: number | string, timeZone?: string) => {
    if (!timestamp) return '—';
    const ts = typeof timestamp === 'string' ? Date.parse(timestamp) : timestamp;
    const date = playerWallDate(ts, timeZone);

    return format(date, 'dd-MMM-yyyy HH:mm:ss') + playerZoneSuffix(ts, timeZone);
};

export interface ShowStatusScreenProps {
    title: string;
    statusArea: React.ReactNode[];
    /** Hide the test-sequence play area (e.g., kiosk mode). */
    allowTestControls?: boolean;
}

export const ShowStatusScreen = ({ title, statusArea, allowTestControls = true }: ShowStatusScreenProps) => {
    const theme = useTheme();
    const timeZone = usePlayerTimeZone();
    const [statsDialogOpen, setStatsDialogOpen] = useState(false);
    const [detailOpen, setDetailOpen] = useState(false);
    /** Per-controller accordion: omitted index defaults to expanded (matches prior “always open” behavior). */
    const [controllerSectionExpanded, setControllerSectionExpanded] = useState<Record<number, boolean>>({});
    const [serverStatus, setServerStatus] = useState<{
        port: number;
        portSource: string;
        status: 'listening' | 'stopped' | 'error';
        kioskPort?: number;
        kioskPortSource?: string;
    } | null>(null);

    const dispatch = useDispatch<AppDispatch>();
    const navigate = useNavigate();
    const runtime = useSelector((s: RootState) => s.runtime);
    const testSequenceTags = useSelector((s: RootState) => s.playbackSettings.settings.testSequenceTags);
    const sequenceData = useSelector((s: RootState) => s.sequences.sequenceData);
    const contentDevices = useSelector((s: RootState) => s.controllerOps.devices);
    const contentDist = useSelector((s: RootState) => s.controllerOps.contentDist);
    const distributionMode = useSelector((s: RootState) => s.playbackSettings.settings.contentDistribution?.mode);
    const showContentDist = hasContentDistribution(contentDevices, distributionMode, contentDist);
    const showEzrgbPromo = useShowEzrgbPromo();
    const [testSongId, setTestSongId] = useState<string | null>(null);
    /** The test request we started, so Stop can target only our own. */
    const [testRequest, setTestRequest] = useState<{ songId: string; requestId: string } | null>(null);

    const testTags = useMemo(() => normalizeTagList(testSequenceTags, []), [testSequenceTags]);
    const testSequences = useMemo(
        () =>
            (sequenceData || [])
                .filter(isSequencePlayable)
                .filter((seq) => songMatchesAnyTag(seq.settings?.tags, testTags)),
        [sequenceData, testTags],
    );
    const selectedTestSequence = testSequences.find((seq) => seq.id === testSongId) ?? null;

    /** Our request is on (or about to be on) the player; used to detect that it has finished so it can loop. */
    const activeTestRequestId = useSelector((s: RootState) =>
        testRequest ? activeRequestFor(s.runtime.combined?.player, { songId: testRequest.songId }) : undefined,
    );
    /** True once the current test request has been seen playing (so "not playing" then means "finished"). */
    const testSeenActiveRef = React.useRef(false);
    /** True while a (re)start or a stop is in flight, so loops never overlap and Stop wins over a restart. */
    const testBusyRef = React.useRef(false);
    /** Every request id the current loop has issued, so Stop can remove all of them. */
    const testIssuedIdsRef = React.useRef<Set<string>>(new Set());
    const testStoppedRef = React.useRef(false);
    const mountedRef = React.useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const handlePlayTestSequence = async () => {
        if (!selectedTestSequence) return;
        if (testBusyRef.current) return;
        testBusyRef.current = true;
        testStoppedRef.current = false;
        const requestId = uuidv4();
        testIssuedIdsRef.current = new Set([requestId]);
        try {
            await dispatch(
                callImmediateCommand({
                    command: 'playsong',
                    songId: selectedTestSequence.id,
                    immediate: true,
                    priority: 5,
                    requestId,
                }),
            ).unwrap();
            testSeenActiveRef.current = false;
            if (mountedRef.current) setTestRequest({ songId: selectedTestSequence.id, requestId });
            ToastMsgs.showSuccessMessage(`Playing "${selectedTestSequence.work?.title || 'test sequence'}"`, {
                theme: 'colored',
                position: 'bottom-right',
                autoClose: 2000,
            });
        } catch (error) {
            console.error('Error starting test sequence:', error);
            ToastMsgs.showErrorMessage('Failed to start test sequence', {
                theme: 'colored',
                position: 'bottom-right',
                autoClose: 2000,
            });
        } finally {
            testBusyRef.current = false;
        }
    };

    /**
     * Loop: when the request we started has been playing and is no longer on the
     * player, it finished — start it again, until Stop clears `testRequest`.
     */
    useEffect(() => {
        if (!testRequest) {
            testSeenActiveRef.current = false;
            return;
        }
        if (activeTestRequestId === testRequest.requestId) {
            testSeenActiveRef.current = true;
            return;
        }
        if (!testSeenActiveRef.current || testBusyRef.current || testStoppedRef.current) return;

        testBusyRef.current = true;
        testSeenActiveRef.current = false;
        const requestId = uuidv4();
        const songId = testRequest.songId;
        testIssuedIdsRef.current.add(requestId);
        void dispatch(callImmediateCommand({ command: 'playsong', songId, immediate: true, priority: 5, requestId }))
            .unwrap()
            .then(() => {
                if (mountedRef.current && !testStoppedRef.current) setTestRequest({ songId, requestId });
                else if (testStoppedRef.current || !mountedRef.current) {
                    // Stopped/unmounted while restarting: don't leave the new request running.
                    void dispatch(callImmediateCommand({ command: 'deleterequest', requestId }));
                }
            })
            .catch((error) => {
                console.error('Error restarting test sequence:', error);
                if (mountedRef.current) setTestRequest(null);
            })
            .finally(() => {
                testBusyRef.current = false;
            });
    }, [activeTestRequestId, testRequest, dispatch]);

    /**
     * Stop the test sequence we started.
     */
    const handleStopTestSequence = async () => {
        if (!testRequest) return;
        // Set first so a status push between the delete and the state clear can't trigger a restart.
        testStoppedRef.current = true;
        try {
            // Remove every request the loop issued, not just the latest, so nothing keeps playing.
            const ids = new Set(testIssuedIdsRef.current);
            ids.add(testRequest.requestId);
            await Promise.all(
                [...ids].map((requestId) =>
                    dispatch(callImmediateCommand({ command: 'deleterequest', requestId })).unwrap(),
                ),
            );
            testIssuedIdsRef.current = new Set();
            setTestRequest(null);
            ToastMsgs.showSuccessMessage('Test sequence stopped', {
                theme: 'colored',
                position: 'bottom-right',
                autoClose: 2000,
            });
        } catch (error) {
            testStoppedRef.current = false;
            console.error('Error stopping test sequence:', error);
            ToastMsgs.showErrorMessage('Failed to stop test sequence', {
                theme: 'colored',
                position: 'bottom-right',
                autoClose: 2000,
            });
        }
    };

    useEffect(() => {
        const fetchServerStatus = async () => {
            if (window.electronAPI?.getServerStatus) {
                try {
                    const status = await window.electronAPI.getServerStatus();
                    setServerStatus(status);
                } catch (error) {
                    console.error('Failed to fetch server status:', error);
                }
            }
        };

        fetchServerStatus();
        const interval = setInterval(fetchServerStatus, 5000); // Update every 5 seconds
        return () => clearInterval(interval);
    }, []);

    if (!runtime.combined || runtime.loading) {
        return (
            <Box display="flex" justifyContent="center" alignItems="center" height="100%">
                <CircularProgress />
            </Box>
        );
    }

    const player = runtime.combined.player;
    const content = runtime.combined.content;
    const controller = runtime.combined.controller;
    const controllerStats = getControllerStats(controller?.controllers);
    const show = runtime.combined.show;
    const showName = show?.show_name || 'Unknown Show';

    return (
        <Box>
            <Box sx={{ padding: 2, flexShrink: 0 }}>
                <PageHeader heading={`${title} - ${showName}`} children={statusArea} />
            </Box>
            <Grid container spacing={2} sx={{ p: 2, pt: 0 }}>
                {/* Player Status */}
                {player && (
                    <Grid item xs={12}>
                        <Card>
                            <CardContent>
                                <Typography variant="h3" fontWeight="bold" color={theme.palette.secondary.main}>
                                    Player Status
                                </Typography>
                                <Typography variant="body1">Type: {player.ptype}</Typography>
                                <Typography variant="body1">
                                    Last Checkin: {formatTime(player.reported_time, timeZone)}
                                </Typography>
                                {player.ptype === 'EZP' && (
                                    <Box sx={{ my: 1 }}>
                                        <Button
                                            variant="outlined"
                                            size="small"
                                            startIcon={<QueueMusicIcon />}
                                            onClick={() => setDetailOpen(true)}
                                        >
                                            Playback details
                                        </Button>
                                        <PlaybackDetailDialog open={detailOpen} onClose={() => setDetailOpen(false)} />
                                    </Box>
                                )}
                                {
                                    <Typography variant="body1">
                                        Status:{' '}
                                        {player.status === 'Playing'
                                            ? '▶ Playing'
                                            : player.status === 'Stopping'
                                              ? '▶ Ending'
                                              : player.status === 'Paused'
                                                ? '⏸ Paused'
                                                : '⏸ Not Playing'}
                                    </Typography>
                                }
                                {player.now_playing && (
                                    <>
                                        <Typography variant="body2">Now Playing: {player.now_playing.title}</Typography>
                                        <Typography variant="body2">
                                            Until: {formatTime(player.now_playing.until, timeZone)}
                                        </Typography>
                                    </>
                                )}
                                {player.background_now_playing && (
                                    <>
                                        <Typography variant="body2">
                                            Background: {player.background_now_playing.title}
                                        </Typography>
                                        <Typography variant="body2">
                                            Until: {formatTime(player.background_now_playing.until, timeZone)}
                                        </Typography>
                                    </>
                                )}
                                {player.upcoming && (
                                    <>
                                        <Typography variant="body2" sx={{ fontWeight: 'bold', mb: 1 }}>
                                            Upcoming Songs ({player.upcoming.filter((s) => s.sequence_id).length}):
                                        </Typography>
                                        {player.upcoming
                                            .filter((s) => s.sequence_id)
                                            .map((seq, index) => (
                                                <Box
                                                    key={index}
                                                    sx={{
                                                        mb: 1,
                                                        pl: 1,
                                                        borderLeft: '2px solid',
                                                        borderColor: 'primary.main',
                                                    }}
                                                >
                                                    <Typography variant="body2" sx={{ fontWeight: 'medium' }}>
                                                        {seq.title}
                                                    </Typography>
                                                    <Typography variant="caption" color="text.secondary">
                                                        Starts: {formatTime(seq.at ?? 0, timeZone)}
                                                    </Typography>
                                                </Box>
                                            ))}
                                    </>
                                )}
                                {player.upcoming && (
                                    <>
                                        <Typography variant="body2" sx={{ fontWeight: 'bold', mb: 1 }}>
                                            Upcoming Shows (
                                            {player.upcoming.filter((s) => s.schedule_id && !s.sequence_id).length}):
                                        </Typography>
                                        {player.upcoming
                                            .filter((s) => s.schedule_id && !s.sequence_id)
                                            .map((show, index) => (
                                                <Box
                                                    key={index}
                                                    sx={{
                                                        mb: 1,
                                                        pl: 1,
                                                        borderLeft: '2px solid',
                                                        borderColor: 'primary.main',
                                                    }}
                                                >
                                                    <Typography variant="body2" sx={{ fontWeight: 'medium' }}>
                                                        {show.title}
                                                    </Typography>
                                                    <Typography variant="caption" color="text.secondary">
                                                        Starts: {formatTime(show.at ?? 0, timeZone)}
                                                    </Typography>
                                                </Box>
                                            ))}
                                    </>
                                )}
                                {player.queue && (
                                    <QueueCard
                                        queue={player.queue}
                                        onRemoveItem={async (i, index) => {
                                            console.log(`Remove ${index}`);
                                            await dispatch(
                                                callImmediateCommand({
                                                    command: 'deleterequest',
                                                    requestId: i.request_id ?? '',
                                                }),
                                            );
                                        }}
                                    ></QueueCard>
                                )}
                                {player.suspendedItems && player.suspendedItems.length > 0 && (
                                    <>
                                        <Typography variant="body2" sx={{ fontWeight: 'bold', mb: 1 }}>
                                            Suspended ({player.suspendedItems.length}):
                                        </Typography>
                                        {player.suspendedItems.map((item, index) => (
                                            <Box
                                                key={index}
                                                sx={{
                                                    mb: 1,
                                                    pl: 1,
                                                    borderLeft: '2px solid',
                                                    borderColor: 'primary.main',
                                                }}
                                            >
                                                <Typography variant="body2" sx={{ fontWeight: 'medium' }}>
                                                    {item.title}
                                                </Typography>
                                            </Box>
                                        ))}
                                    </>
                                )}
                                {player.preemptedItems && player.preemptedItems.length > 0 && (
                                    <>
                                        <Typography variant="body2" sx={{ fontWeight: 'bold', mb: 1 }}>
                                            Preempted ({player.preemptedItems.length}):
                                        </Typography>
                                        {player.preemptedItems.map((sched, index) => (
                                            <Box
                                                key={index}
                                                sx={{
                                                    mb: 1,
                                                    pl: 1,
                                                    borderLeft: '2px solid',
                                                    borderColor: 'primary.main',
                                                }}
                                            >
                                                <Typography variant="body2" sx={{ fontWeight: 'medium' }}>
                                                    {sched.title}
                                                </Typography>
                                            </Box>
                                        ))}
                                    </>
                                )}
                                {player.ptype === 'EZP' && (
                                    <Box sx={{ mt: 2 }}>
                                        <Button
                                            variant="outlined"
                                            color="primary"
                                            onClick={() => {
                                                setStatsDialogOpen(true);
                                            }}
                                            size="small"
                                        >
                                            Stats
                                        </Button>
                                    </Box>
                                )}
                            </CardContent>
                        </Card>
                    </Grid>
                )}

                {/* EZRGB registration promotion: unregistered players only, not in kiosk mode. */}
                {allowTestControls && showEzrgbPromo && (
                    <Grid item xs={12}>
                        <EzrgbPromoCard
                            variant="compact"
                            registerLabel="Register on Cloud page"
                            onRegister={() => navigate(CLOUD)}
                        />
                    </Grid>
                )}

                {/* Test Sequences */}
                {allowTestControls && testTags.length > 0 && (
                    <Grid item xs={12}>
                        <Card>
                            <CardContent>
                                <Typography variant="h3" fontWeight="bold" color={theme.palette.secondary.main}>
                                    Test Sequences
                                </Typography>
                                {testSequences.length === 0 ? (
                                    <Typography variant="body1" sx={{ mt: 1 }}>
                                        No sequences are tagged {testTags.map((t) => `"${t}"`).join(', ')}. Tag a
                                        sequence on the Songs page, or change the test tags in Settings &gt; Player.
                                    </Typography>
                                ) : (
                                    <Box
                                        sx={{
                                            display: 'flex',
                                            gap: 2,
                                            mt: 2,
                                            alignItems: 'center',
                                            flexWrap: 'wrap',
                                        }}
                                    >
                                        <Autocomplete
                                            size="small"
                                            sx={{ minWidth: 280 }}
                                            options={testSequences}
                                            value={selectedTestSequence}
                                            getOptionLabel={(seq) => seq.work?.title || seq.id}
                                            isOptionEqualToValue={(a, b) => a.id === b.id}
                                            onChange={(_, seq) => setTestSongId(seq?.id ?? null)}
                                            renderInput={(params) => <TextField {...params} label="Test Sequence" />}
                                        />
                                        <Button
                                            variant="contained"
                                            color="success"
                                            size="small"
                                            startIcon={<PlayArrowIcon />}
                                            disabled={!selectedTestSequence}
                                            onClick={handlePlayTestSequence}
                                        >
                                            Play Test Sequence
                                        </Button>
                                        <Button
                                            variant="outlined"
                                            color="warning"
                                            size="small"
                                            startIcon={<StopIcon />}
                                            disabled={!testRequest}
                                            onClick={handleStopTestSequence}
                                            title={
                                                testRequest
                                                    ? 'Stop the test sequence started here'
                                                    : 'No test sequence started from this screen'
                                            }
                                        >
                                            Stop
                                        </Button>
                                    </Box>
                                )}
                            </CardContent>
                        </Card>
                    </Grid>
                )}

                {/* Content Status */}
                {content && (
                    <Grid item xs={12}>
                        <Card>
                            <CardContent>
                                <Typography variant="h3" fontWeight="bold" color={theme.palette.secondary.main}>
                                    Content & Schedule
                                </Typography>
                                <Typography variant="body1">
                                    Sequence Sync: {formatTime(content.sequence_sync_time, timeZone)}
                                </Typography>
                                <Typography variant="body1">Sequences: {content.n_sequences ?? '—'}</Typography>
                                <Typography variant="body1">
                                    Need Download: {content.n_needing_download ?? '—'}
                                </Typography>
                                {(content.n_rights_unmet ?? 0) > 0 && (
                                    <Box
                                        sx={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: 1.5,
                                            flexWrap: 'wrap',
                                            my: 0.5,
                                        }}
                                    >
                                        <Chip
                                            color="warning"
                                            size="small"
                                            label={`Music proof needed: ${content.n_rights_unmet} sequence${content.n_rights_unmet === 1 ? '' : 's'}`}
                                        />
                                        <Button
                                            size="small"
                                            variant="outlined"
                                            color="warning"
                                            onClick={() => navigate(CLOUD)}
                                        >
                                            Fix on Cloud page
                                        </Button>
                                    </Box>
                                )}
                                <Typography variant="body1">
                                    Schedule Sync: {formatTime(content.schedule_sync_time, timeZone)}
                                </Typography>
                                <Typography variant="body1">Schedules: {content.n_schedules ?? '—'}</Typography>
                            </CardContent>
                        </Card>
                    </Grid>
                )}

                {/* Viewer Control */}
                <Grid item xs={12}>
                    <ViewerControlCard />
                </Grid>

                {/* Virtual matrix outputs; brings its own grid item when it has something to show. */}
                <VirtualMatrixCard />

                {/* Content Distribution & Sync — only where a player holds its own copy. */}
                {showContentDist && (
                    <Grid item xs={12}>
                        <ContentDistributionCard />
                    </Grid>
                )}

                {/* Controller Status */}
                {controller && (
                    <Grid item xs={12}>
                        <Card>
                            <CardContent>
                                <Typography variant="h3" fontWeight="bold" color={theme.palette.secondary.main}>
                                    Controller Status
                                </Typography>

                                {/* Summary Information */}
                                <Box sx={{ mb: 2 }}>
                                    <Typography variant="body1">Models: {controller.n_models ?? '—'}</Typography>
                                    <Typography variant="body1">Channels: {controller.n_channels ?? '—'}</Typography>
                                    <Typography variant="body1">
                                        Controllers in this show: {controllerStats.total}
                                        {controllerStats.outOfShow > 0 && ` (${controllerStats.outOfShow} not in it)`}
                                    </Typography>
                                    <Chip
                                        label={getControllerStatusLabel(controller.controllers)}
                                        color={severityToChipColor(getControllersSeverity(controller.controllers))}
                                        sx={{ mt: 1 }}
                                    />
                                </Box>

                                {/* Individual Controller Details */}
                                {controller.controllers && controller.controllers.length > 0 && (
                                    <Box
                                        sx={{
                                            display: 'flex',
                                            flexDirection: 'column',
                                            gap: 1.5,
                                            mt: 1,
                                        }}
                                    >
                                        <Box
                                            sx={{
                                                display: 'flex',
                                                justifyContent: 'space-between',
                                                alignItems: 'center',
                                                flexWrap: 'wrap',
                                                gap: 1,
                                                mb: 0.5,
                                            }}
                                        >
                                            <Typography variant="h6" sx={{ fontWeight: 'bold' }}>
                                                Controller Details
                                            </Typography>
                                            <Button
                                                size="small"
                                                variant="outlined"
                                                onClick={() => {
                                                    const controllers = controller.controllers ?? [];
                                                    const allCollapsed = controllers.every(
                                                        (_, idx) => controllerSectionExpanded[idx] === false,
                                                    );
                                                    setControllerSectionExpanded(
                                                        Object.fromEntries(
                                                            controllers.map((_, idx) => [idx, allCollapsed]),
                                                        ),
                                                    );
                                                }}
                                            >
                                                {(controller.controllers ?? []).every(
                                                    (_, idx) => controllerSectionExpanded[idx] === false,
                                                )
                                                    ? 'Expand All'
                                                    : 'Collapse All'}
                                            </Button>
                                        </Box>
                                        {controller.controllers.map((ctrl, index) => {
                                            const ctrlSeverity = getControllerSeverity(ctrl);
                                            const sectionExpanded = controllerSectionExpanded[index] !== false;
                                            return (
                                                <Accordion
                                                    key={index}
                                                    expanded={sectionExpanded}
                                                    onChange={(_, isExpanded) =>
                                                        setControllerSectionExpanded((prev) => ({
                                                            ...prev,
                                                            [index]: isExpanded,
                                                        }))
                                                    }
                                                    disableGutters
                                                    elevation={0}
                                                    sx={{
                                                        borderRadius: 1,
                                                        overflow: 'hidden',
                                                        ...severityToSectionSurfaceSx(ctrlSeverity),
                                                    }}
                                                >
                                                    <AccordionSummary
                                                        expandIcon={<ExpandMoreIcon aria-hidden />}
                                                        aria-controls={`controller-status-panel-${index}`}
                                                        id={`controller-status-header-${index}`}
                                                        sx={{
                                                            px: 2,
                                                            minHeight: 52,
                                                            bgcolor: 'background.paper',
                                                            color: 'text.primary',
                                                            borderBottom: '1px solid',
                                                            borderColor: 'divider',
                                                            '&.Mui-expanded': { minHeight: 52 },
                                                            '& .MuiAccordionSummary-expandIconWrapper': {
                                                                color: 'text.primary',
                                                            },
                                                        }}
                                                    >
                                                        <Box
                                                            sx={{
                                                                display: 'flex',
                                                                alignItems: 'center',
                                                                flexWrap: 'wrap',
                                                                gap: 1,
                                                                py: 0.5,
                                                                width: '100%',
                                                                pr: 1,
                                                            }}
                                                        >
                                                            <Typography variant="subtitle1" sx={{ fontWeight: 'bold' }}>
                                                                {ctrl.name || `Controller ${index + 1}`}
                                                            </Typography>
                                                            <Chip
                                                                label={controllerStatusLabel(ctrl)}
                                                                color={severityToChipColor(ctrlSeverity)}
                                                                variant={
                                                                    ctrlSeverity === 'disabled' ? 'outlined' : 'filled'
                                                                }
                                                                size="small"
                                                            />
                                                        </Box>
                                                    </AccordionSummary>
                                                    <AccordionDetails
                                                        id={`controller-status-panel-${index}`}
                                                        sx={{ px: 2, pt: 2, pb: 2 }}
                                                    >
                                                        <Grid container spacing={1}>
                                                            {ctrl.description && (
                                                                <Grid item xs={12}>
                                                                    <Typography variant="body2" color="text.secondary">
                                                                        Description: {ctrl.description}
                                                                    </Typography>
                                                                </Grid>
                                                            )}
                                                            {ctrl.type && (
                                                                <Grid item xs={6}>
                                                                    <Typography variant="body2">
                                                                        Type: {ctrl.type}
                                                                    </Typography>
                                                                </Grid>
                                                            )}
                                                            {ctrl.model && (
                                                                <Grid item xs={6}>
                                                                    <Typography variant="body2">
                                                                        Model: {ctrl.model}
                                                                    </Typography>
                                                                </Grid>
                                                            )}
                                                            {ctrl.address && (
                                                                <Grid item xs={6}>
                                                                    <Typography variant="body2">
                                                                        Address: {ctrl.address}
                                                                    </Typography>
                                                                </Grid>
                                                            )}
                                                            {ctrl.proto && (
                                                                <Grid item xs={6}>
                                                                    <Typography variant="body2">
                                                                        Protocol: {ctrl.proto}
                                                                    </Typography>
                                                                </Grid>
                                                            )}
                                                            {ctrl.state && (
                                                                <Grid item xs={6}>
                                                                    <Typography variant="body2">
                                                                        State: {ctrl.state}
                                                                    </Typography>
                                                                </Grid>
                                                            )}
                                                            {ctrl.connectivity && (
                                                                <Grid item xs={6}>
                                                                    <Typography variant="body2">
                                                                        Connectivity: {ctrl.connectivity}
                                                                    </Typography>
                                                                </Grid>
                                                            )}
                                                            {ctrl.pingSummary && (
                                                                <Grid item xs={6}>
                                                                    <Typography variant="body2">
                                                                        Ping: {ctrl.pingSummary}
                                                                    </Typography>
                                                                </Grid>
                                                            )}
                                                            {ctrl.startCh !== undefined &&
                                                                ctrl.nCh !== undefined &&
                                                                ctrl.nCh > 0 && (
                                                                    <Grid item xs={12}>
                                                                        <Typography variant="body2">
                                                                            Channels: {ctrl.startCh.toLocaleString()}–
                                                                            {(
                                                                                ctrl.startCh +
                                                                                ctrl.nCh -
                                                                                1
                                                                            ).toLocaleString()}{' '}
                                                                            ({ctrl.nCh.toLocaleString()})
                                                                        </Typography>
                                                                    </Grid>
                                                                )}
                                                            {ctrl.reported_time && (
                                                                <Grid item xs={12}>
                                                                    <Typography variant="body2" color="text.secondary">
                                                                        Last Reported:{' '}
                                                                        {formatTime(ctrl.reported_time, timeZone)}
                                                                    </Typography>
                                                                </Grid>
                                                            )}
                                                        </Grid>

                                                        {/* Notices */}
                                                        {ctrl.notices && ctrl.notices.length > 0 && (
                                                            <Box sx={{ mt: 1 }}>
                                                                <Typography
                                                                    variant="body2"
                                                                    sx={{ fontWeight: 'bold' }}
                                                                    color="text.primary"
                                                                >
                                                                    Notices:
                                                                </Typography>
                                                                {ctrl.notices.map((notice, noticeIndex) => (
                                                                    <Typography
                                                                        key={noticeIndex}
                                                                        variant="body2"
                                                                        display="block"
                                                                        color="text.secondary"
                                                                        sx={{ pl: 0.5 }}
                                                                    >
                                                                        • {notice}
                                                                    </Typography>
                                                                ))}
                                                            </Box>
                                                        )}

                                                        {/* Errors */}
                                                        {ctrl.errors && ctrl.errors.length > 0 && (
                                                            <Box
                                                                sx={{
                                                                    mt: 1,
                                                                    p: 1.5,
                                                                    borderRadius: 1,
                                                                    border: '1px solid',
                                                                    borderColor: 'divider',
                                                                    borderLeftWidth: 4,
                                                                    borderLeftStyle: 'solid',
                                                                    borderLeftColor: severityToMainColor(ctrlSeverity),
                                                                }}
                                                            >
                                                                <Typography
                                                                    variant="body2"
                                                                    sx={{
                                                                        fontWeight: 'bold',
                                                                    }}
                                                                    color="text.primary"
                                                                >
                                                                    Errors:
                                                                </Typography>
                                                                {ctrl.errors.map((error, errorIndex) => (
                                                                    <Typography
                                                                        key={errorIndex}
                                                                        variant="body2"
                                                                        display="block"
                                                                        color="text.primary"
                                                                        sx={{ fontWeight: 'medium', pl: 0.5 }}
                                                                    >
                                                                        • {error}
                                                                    </Typography>
                                                                ))}
                                                            </Box>
                                                        )}

                                                        {/* Protocol Details */}
                                                        {ctrl.protoDetails && (
                                                            <Box sx={{ mt: 1 }}>
                                                                <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
                                                                    Protocol Details:
                                                                </Typography>
                                                                <Typography
                                                                    variant="body2"
                                                                    display="block"
                                                                    color="text.secondary"
                                                                    sx={{ mt: 0.5 }}
                                                                >
                                                                    {ctrl.protoDetails}
                                                                </Typography>
                                                            </Box>
                                                        )}
                                                    </AccordionDetails>
                                                </Accordion>
                                            );
                                        })}
                                    </Box>
                                )}
                            </CardContent>
                        </Card>
                    </Grid>
                )}

                {/* HTTP Listener Status */}
                {serverStatus && (
                    <Grid item xs={12}>
                        <Card>
                            <CardContent>
                                <Typography variant="h3" fontWeight="bold" color={theme.palette.secondary.main}>
                                    HTTP Listener Status
                                </Typography>
                                <Typography variant="body1">Port: {serverStatus.port}</Typography>
                                <Typography variant="body1">Chosen by: {serverStatus.portSource}</Typography>
                                {serverStatus.kioskPort !== undefined && (
                                    <>
                                        <Typography variant="body1">Kiosk Port: {serverStatus.kioskPort}</Typography>
                                        <Typography variant="body1">
                                            Kiosk chosen by: {serverStatus.kioskPortSource}
                                        </Typography>
                                    </>
                                )}
                                <Box sx={{ mt: 1 }}>
                                    <Chip
                                        label={
                                            serverStatus.status === 'listening'
                                                ? 'Listening'
                                                : serverStatus.status === 'error'
                                                  ? 'Error'
                                                  : 'Stopped'
                                        }
                                        color={
                                            serverStatus.status === 'listening'
                                                ? 'success'
                                                : serverStatus.status === 'error'
                                                  ? 'error'
                                                  : 'default'
                                        }
                                        size="small"
                                    />
                                </Box>
                            </CardContent>
                        </Card>
                    </Grid>
                )}
            </Grid>

            {/* Stats Dialog */}
            <StatsDialog
                open={statsDialogOpen}
                onClose={() => setStatsDialogOpen(false)}
                stats={runtime.playbackStats}
            />
        </Box>
    );
};
