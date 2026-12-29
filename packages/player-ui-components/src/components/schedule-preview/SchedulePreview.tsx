import React, { useState, useCallback, useMemo, useRef } from 'react';
import { CircularProgress, Alert, Stack, Typography } from '@mui/material';
import { Box } from '../box/Box';
import { useSelector } from 'react-redux';
import { RootState } from '../../store/Store';
import SchedulePreviewSettings from './SchedulePreviewSettings';
import { generateSchedulePreview } from '../../util/schedulePreviewUtils';
import { SchedulePreviewSettings as SettingsType, ParallelSchedulePreviewData } from '../../types/SchedulePreviewTypes';
import { defaultSchedulePreviewSettings } from '../../constants/schedulePreviewConstants';
import ScheduledPlaylistsList, {
    ScheduleData,
    ScheduledPlaylistsListRef,
} from './ScheduledPlaylistsList/ScheduledPlaylistsList';
import GraphForSchedule from './GraphForSchedule';
import { getScheduleTimes, priorityToNumber, type ScheduledPlaylist } from '@ezplayer/ezplayer-core';
import { usePlayerTimeZone } from '../../hooks/usePlayerTimeZone';
import { combineDateAndTime } from '../../util/playerZone';

interface SchedulePreviewProps {
    className?: string;
}

function filterSchedulesBySettings(
    schedules: ScheduledPlaylist[],
    previewSettings: SettingsType,
    timeZone?: string,
): ScheduledPlaylist[] {
    const start = combineDateAndTime(previewSettings.startDate, previewSettings.startTime, timeZone);
    const end = combineDateAndTime(previewSettings.endDate, previewSettings.endTime, timeZone);
    return schedules.filter((sch) => {
        const schStart = getScheduleTimes(sch, timeZone).startTimeMS;
        const timeMatches = schStart >= start && schStart <= end;

        let typeMatches = true;
        if (previewSettings.scheduleTypeFilter === 'main') {
            typeMatches = sch.scheduleType !== 'background';
        } else if (previewSettings.scheduleTypeFilter === 'background') {
            typeMatches = sch.scheduleType === 'background';
        }

        return timeMatches && typeMatches;
    });
}

function splitAndSortSchedulesByType(filteredSchedules: ScheduledPlaylist[], timeZone?: string) {
    const background = filteredSchedules.filter((sch) => sch.scheduleType === 'background');
    const main = filteredSchedules.filter((sch) => sch.scheduleType !== 'background');

    const sortByPriorityAndTime = (scheduleList: ScheduledPlaylist[]) => {
        return [...scheduleList].sort((a, b) => {
            const priorityA = a.priority || 'normal';
            const priorityB = b.priority || 'normal';

            const priorityValueA = priorityToNumber[priorityA] || priorityToNumber.normal;
            const priorityValueB = priorityToNumber[priorityB] || priorityToNumber.normal;

            if (priorityValueA !== priorityValueB) {
                return priorityValueB - priorityValueA;
            }

            return getScheduleTimes(a, timeZone).startTimeMS - getScheduleTimes(b, timeZone).startTimeMS;
        });
    };

    return {
        backgroundSchedules: sortByPriorityAndTime(background),
        mainSchedules: sortByPriorityAndTime(main),
    };
}

export const SchedulePreview: React.FC<SchedulePreviewProps> = ({ className = '' }) => {
    const timeZone = usePlayerTimeZone();
    const [settings, setSettings] = useState<SettingsType>(() => defaultSchedulePreviewSettings(timeZone));
    const [previewData, setPreviewData] = useState<ParallelSchedulePreviewData | null>(null);
    const [isGenerating, setIsGenerating] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [warnings, setWarnings] = useState<string[]>([]);

    // Ref for the accordion section to enable scrolling
    const accordionRef = useRef<HTMLDivElement>(null);
    // Ref for the ScheduledPlaylistsList component
    const scheduledPlaylistsRef = useRef<ScheduledPlaylistsListRef>(null);

    // Get data from Redux store
    const sequences = useSelector((state: RootState) => state.sequences.sequenceData || []);
    const playlists = useSelector((state: RootState) => state.playlists.playlists || []);
    const schedules = useSelector((state: RootState) => state.schedule.scheduledPlaylists || []);

    // Memoize data availability
    const hasData = useMemo(() => {
        return sequences.length > 0 && playlists.length > 0 && schedules.length > 0;
    }, [sequences.length, playlists.length, schedules.length]);

    const handleGeneratePreview = useCallback(
        async (newSettings: SettingsType) => {
            if (!hasData) {
                setError(
                    'No schedule data available. Please ensure you have sequences, playlists, and schedules configured.',
                );
                return;
            }

            setSettings(newSettings);
            setIsGenerating(true);
            setError(null);
            setWarnings([]);
            setPreviewData(null);

            try {
                setTimeout(() => {
                    try {
                        const filteredSchedules = filterSchedulesBySettings(schedules, newSettings, timeZone);
                        const { backgroundSchedules, mainSchedules } = splitAndSortSchedulesByType(
                            filteredSchedules,
                            timeZone,
                        );

                        if (backgroundSchedules.length === 0 && mainSchedules.length === 0) {
                            setError(
                                'No schedules found in the selected time range. Please check your schedule configuration or try a different date range.',
                            );
                            setIsGenerating(false);
                            return;
                        }

                        const backgroundData = generateSchedulePreview(
                            sequences,
                            playlists,
                            backgroundSchedules,
                            newSettings,
                            timeZone,
                        );

                        const mainData = generateSchedulePreview(
                            sequences,
                            playlists,
                            mainSchedules,
                            newSettings,
                            timeZone,
                        );

                        // Combine the results into a parallel schedule preview
                        const combinedData: ParallelSchedulePreviewData = {
                            background: backgroundData,
                            main: mainData,
                            startTime: Math.min(backgroundData.startTime, mainData.startTime),
                            endTime: Math.max(backgroundData.endTime, mainData.endTime),
                            errors: [...(backgroundData.errors || []), ...(mainData.errors || [])],
                            warnings: [],
                        };

                        // Handle any errors or warnings from the preview generation
                        if (combinedData.errors && combinedData.errors.length > 0) {
                            setWarnings(combinedData.errors);
                        }

                        // Check if either preview was truncated
                        if (backgroundData.logs.length >= newSettings.maxEvents) {
                            combinedData.warnings?.push(
                                `Background schedule preview was truncated after ${newSettings.maxEvents} events.`,
                            );
                        }
                        if (mainData.logs.length >= newSettings.maxEvents) {
                            combinedData.warnings?.push(
                                `Main schedule preview was truncated after ${newSettings.maxEvents} events.`,
                            );
                        }

                        if (combinedData.warnings && combinedData.warnings.length > 0) {
                            setWarnings((prev) => [...prev, ...combinedData.warnings!]);
                        }

                        setPreviewData(combinedData);
                    } catch (err) {
                        const errorMessage = err instanceof Error ? err.message : 'Failed to generate schedule preview';
                        console.error('Schedule preview generation error:', err);
                        setError(
                            `${errorMessage}. Try reducing the preview time window or simplifying the schedule configuration.`,
                        );
                    } finally {
                        setIsGenerating(false);
                    }
                }, 100);
            } catch (err) {
                const errorMessage = err instanceof Error ? err.message : 'Failed to generate schedule preview';
                setError(errorMessage);
                setIsGenerating(false);
            }
        },
        [sequences, playlists, schedules, hasData, timeZone],
    );

    // Handle timeline item click to scroll to specific schedule accordion
    const handleTimelineItemClick = useCallback((scheduleId?: string, _playlistId?: string) => {
        if (scheduleId && scheduledPlaylistsRef.current) {
            // Scroll directly to the specific schedule accordion
            scheduledPlaylistsRef.current.scrollToSchedule(scheduleId);
        } else if (accordionRef.current) {
            // Fallback to general accordion scroll if no scheduleId
            accordionRef.current.scrollIntoView({
                behavior: 'smooth',
                block: 'start',
            });
        }
    }, []);

    // Create combined data for the ScheduledPlaylistsList
    const combinedPreviewData = useMemo(() => {
        if (!previewData) return null;

        // Merge logs from both background and main schedules
        const allLogs = [...previewData.background.logs, ...previewData.main.logs];

        // Sort by event time
        allLogs.sort((a, b) => a.eventTime - b.eventTime);

        // Ensure we have valid data
        if (allLogs.length === 0) {
            return null;
        }

        return {
            currentState: [...previewData.background.currentState, ...previewData.main.currentState],
            logs: allLogs,
            startTime: previewData.startTime,
            endTime: previewData.endTime,
            errors: previewData.errors,
        };
    }, [previewData]);

    return (
        <>
            <Box
                className={`schedule-preview ${className}`}
                sx={{
                    height: '100%',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                }}
            >
                {/* Settings Panel */}
                <Box sx={{ padding: 2, flexShrink: 0 }}>
                    <SchedulePreviewSettings
                        settings={settings}
                        onGeneratePreview={handleGeneratePreview}
                        isGenerating={isGenerating}
                        hasData={hasData}
                    />
                </Box>

                {/* Loading Indicator */}
                {isGenerating && (
                    <Box
                        sx={{
                            display: 'flex',
                            justifyContent: 'center',
                            alignItems: 'center',
                            padding: 4,
                            flexShrink: 0,
                        }}
                    >
                        <CircularProgress size={40} />
                        <Box sx={{ ml: 2 }}>Generating schedule preview...</Box>
                    </Box>
                )}

                {/* Scrollable content: errors, warnings, and timeline */}
                <Box
                    sx={{
                        flex: 1,
                        overflow: 'auto',
                        padding: 2,
                    }}
                >
                    {(error || warnings.length > 0) && (
                        <Stack spacing={1} sx={{ mb: 2 }}>
                            {error && (
                                <Alert severity="error" onClose={() => setError(null)}>
                                    {error}
                                </Alert>
                            )}
                            {warnings.map((warning, index) => (
                                <Alert
                                    key={index}
                                    severity="warning"
                                    onClose={() => setWarnings((prev) => prev.filter((_, i) => i !== index))}
                                >
                                    {warning}
                                </Alert>
                            ))}
                        </Stack>
                    )}

                    {/* Timeline Display */}
                    {previewData && !isGenerating && (
                        <>
                            {/*
                    <Typography variant="h6">
                    Errors: {previewData.errors?.join('\n')+'\n'}
                    </Typography>
                    <Typography variant="h6">
                    Details: {`${previewData.logs.length}\n`}
                    </Typography>
                    <Box>
                    {
                        (previewData.logs.map(
                            (e, index)=> {
                                // Find the corresponding schedule, playlist, and sequence with null checks
                                const schedule = schedules.find((s) => s.id === e.scheduleId);
                                const playlist = e.playlistId ? playlists.find((p) => p.id === e.playlistId) : null;
                                const sequence = e.sequenceId ? sequences.find((s) => s.id === e.sequenceId) : null;
                                
                                return (
                                    <Typography key={index} variant="h6">
                                        {`${e.eventType}: ${e.stackDepth} @${new Date(e.eventTime).toISOString()} (${e.entryIntoPlaylist ? e.entryIntoPlaylist.map((entry) => entry.toString()).join(',') : '?'}.${e.timeIntoSeqMS ? e.timeIntoSeqMS.toString() : ''}) : ${schedule?.title || '<unknown>'}.${playlist?.title || 'N/A'}.${sequence?.work?.title || 'N/A'}`}
                                    </Typography>
                                );
                            }
                        ))
                    }
                    </Box>
                    */}
                            <GraphForSchedule
                                data={previewData}
                                onItemClick={handleTimelineItemClick}
                                selectedStartTime={combineDateAndTime(settings.startDate, settings.startTime, timeZone)}
                                selectedEndTime={combineDateAndTime(settings.endDate, settings.endTime, timeZone)}
                            />
                            {/* Show filtered scheduled playlists below the timeline */}
                            {combinedPreviewData && (
                                <Box ref={accordionRef} sx={{ mt: 3 }}>
                                    <ScheduledPlaylistsList
                                        ref={scheduledPlaylistsRef}
                                        data={combinedPreviewData as ScheduleData}
                                    />
                                </Box>
                            )}

                            {/* Show message if no combined data */}
                            {!combinedPreviewData && (
                                <Box sx={{ mt: 3, p: 2, textAlign: 'center' }}>
                                    <Typography variant="body2" color="text.secondary">
                                        No schedule events found in the selected time range.
                                    </Typography>
                                </Box>
                            )}
                        </>
                    )}

                    {/* No Data Message */}
                    {!hasData && !isGenerating && (
                        <Box
                            sx={{
                                display: 'flex',
                                justifyContent: 'center',
                                alignItems: 'center',
                                padding: 4,
                            }}
                        >
                            <Alert severity="info">
                                No schedule data available. Please configure sequences, playlists, and schedules first.
                            </Alert>
                        </Box>
                    )}
                </Box>
            </Box>
        </>
    );
};
