import React, { useEffect, useRef } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { startOfWeek, addDays, format, isSameDay } from 'date-fns';
import { usePlayerTimeZone } from '../../hooks/usePlayerTimeZone';
import { playerNowWallDate, scheduleDay } from '../../util/playerZone';
import { Typography, styled } from '@mui/material';
import { Box } from '../box/Box';
import { ScheduledPlaylist } from '@ezplayer/ezplayer-core';

interface WeeklyViewProps {
    currentDate: Date;
    onDateSelect: (date: Date, time: string) => void;
    scheduledPlaylists: ScheduledPlaylist[];
    renderScheduledPlaylist: (
        playlist: ScheduledPlaylist,
        index: number,
        array: ScheduledPlaylist[],
    ) => React.ReactNode;
    dayErrorKeys?: Record<string, boolean>;
}

// Shared column template for BOTH the header row and the body time grid so the
// day columns line up exactly. Keeping them as two independent flex rows let the
// header (which has cell padding the body lacks) drift right of the data below.
const GRID_COLUMNS = '80px repeat(7, minmax(120px, 1fr))';

const TimeSlot = styled(Box)(({ theme }) => ({
    height: 60,
    borderBottom: `1px solid ${theme.palette.divider}`,
    display: 'flex',
    position: 'relative',
    cursor: 'pointer',
    '&:hover': {
        backgroundColor: theme.palette.action.hover,
    },
}));

interface WeeklyDayColumnProps {
    day: Date;
    onDateSelect: (date: Date, time: string) => void;
    scheduledPlaylists: ScheduledPlaylist[];
    renderScheduledPlaylist: (
        playlist: ScheduledPlaylist,
        index: number,
        array: ScheduledPlaylist[],
    ) => React.ReactNode;
    processScheduledPlaylists: (playlists: ScheduledPlaylist[]) => Array<ScheduledPlaylist & { width?: string; left?: string }>;
    dayErrorKeys?: Record<string, boolean>;
}

const WeeklyDayColumn: React.FC<WeeklyDayColumnProps> = ({
    day,
    onDateSelect,
    scheduledPlaylists,
    renderScheduledPlaylist,
    processScheduledPlaylists,
    dayErrorKeys,
}) => {
    const timeZone = usePlayerTimeZone();
    const dateKey = format(day, 'yyyy-MM-dd');
    const hasError = Boolean(dayErrorKeys?.[dateKey]);

    const { setNodeRef, isOver } = useDroppable({
        id: dateKey,
    });

    return (
        <Box
            ref={setNodeRef}
            sx={{
                minWidth: 0,
                borderRight: 1,
                borderColor: hasError ? 'error.main' : 'divider',
                position: 'relative',
                bgcolor: hasError ? 'error.light' : isOver ? 'action.selected' : undefined,
                outline: isOver ? (theme) => `2px solid ${theme.palette.primary.main}` : undefined,
                outlineOffset: isOver ? -2 : undefined,
            }}
        >
            {/* Time slots */}
            <Box sx={{ position: 'relative' }}>
                {Array.from({ length: 24 }, (_, i) => (
                    <TimeSlot
                        key={`${day}-${i}`}
                        onClick={() => {
                            const timeString = `${i.toString().padStart(2, '0')}:00`;
                            onDateSelect(day, timeString);
                        }}
                    />
                ))}

                {/* Scheduled playlists */}
                {processScheduledPlaylists(
                    scheduledPlaylists
                        .filter((schedule: ScheduledPlaylist) => isSameDay(scheduleDay(schedule.date, timeZone), day))
                        .sort((a: ScheduledPlaylist, b: ScheduledPlaylist) => {
                            const [hourA, minutesA] = a.fromTime.split(':').map(Number);
                            const [hourB, minutesB] = b.fromTime.split(':').map(Number);
                            return hourA * 60 + minutesA - (hourB * 60 + minutesB);
                        }),
                ).map((playlist, index) => {
                    const [fromHour, fromMinutes] = playlist.fromTime.split(':').map(Number);
                    const [toHour, toMinutes] = playlist.toTime.split(':').map(Number);
                    const startTimeInMinutes = fromHour * 60 + fromMinutes;
                    const endTimeInMinutes = toHour * 60 + toMinutes;
                    const durationInMinutes = endTimeInMinutes - startTimeInMinutes;

                    // Define a minimum height for events to ensure text visibility
                    const MIN_EVENT_HEIGHT_PX = 50;

                    return (
                        <Box
                            key={index}
                            sx={{
                                position: 'absolute',
                                top: `${startTimeInMinutes}px`,
                                height: `${Math.max(durationInMinutes, MIN_EVENT_HEIGHT_PX)}px`,
                                left: (playlist as any).left,
                                width: (playlist as any).width,
                                zIndex: 1,
                                cursor: 'pointer',
                                '& > *': {
                                    height: '100%',
                                },
                            }}
                        >
                            {renderScheduledPlaylist(playlist, index, scheduledPlaylists)}
                        </Box>
                    );
                })}
            </Box>

            {hasError && (
                <Box
                    sx={{
                        position: 'absolute',
                        top: 6,
                        right: 8,
                        zIndex: 4,
                    }}
                >
                    <Typography
                        variant="caption"
                        sx={{
                            bgcolor: 'error.main',
                            color: 'error.contrastText',
                            borderRadius: 0.5,
                            px: 0.5,
                            fontWeight: 'bold',
                            fontSize: 10,
                        }}
                    >
                        ERR
                    </Typography>
                </Box>
            )}
        </Box>
    );
};

const WeeklyView: React.FC<WeeklyViewProps> = ({
    currentDate,
    onDateSelect,
    scheduledPlaylists,
    renderScheduledPlaylist,
    dayErrorKeys,
}: WeeklyViewProps) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const timeZone = usePlayerTimeZone();
    const today = playerNowWallDate(timeZone);
    const weekStart = startOfWeek(currentDate, { weekStartsOn: 0 }); // Sunday as start of week
    const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

    useEffect(() => {
        if (!containerRef.current) return;

        // Find the earliest event time
        let earliestHour = 12; // Default to noon
        let hasEvents = false;

        scheduledPlaylists.forEach((playlist: ScheduledPlaylist) => {
            try {
                const scheduleDate = scheduleDay(playlist.date, timeZone);
                if (days.some((day) => isSameDay(scheduleDate, day))) {
                    const [hour] = playlist.fromTime.split(':').map(Number);
                    if (!hasEvents || hour < earliestHour) {
                        earliestHour = hour;
                        hasEvents = true;
                    }
                }
            } catch (error) {
                console.error('Error processing schedule:', playlist, error);
            }
        });

        // Calculate scroll position (each hour slot is 60px high)
        const scrollPosition = earliestHour * 60;
        containerRef.current.scrollTo({
            top: scrollPosition,
            behavior: 'smooth',
        });
    }, [scheduledPlaylists, days, timeZone]);

    const getTimeLabel = (hour: number) => {
        return `${hour.toString().padStart(2, '0')}:00`;
    };

    const processScheduledPlaylists = (playlists: ScheduledPlaylist[]) => {
        // Group overlapping playlists
        const groups: ScheduledPlaylist[][] = [];

        playlists.forEach((playlist) => {
            const [startHour, startMin] = playlist.fromTime.split(':').map(Number);
            const [endHour, endMin] = playlist.toTime.split(':').map(Number);
            const startTime = startHour * 60 + startMin;
            const endTime = endHour * 60 + endMin;

            // Find a group where this playlist overlaps
            let foundGroup = false;
            for (const group of groups) {
                const overlaps = group.some((existingPlaylist) => {
                    const [existingStartHour, existingStartMin] = existingPlaylist.fromTime.split(':').map(Number);
                    const [existingEndHour, existingEndMin] = existingPlaylist.toTime.split(':').map(Number);
                    const existingStartTime = existingStartHour * 60 + existingStartMin;
                    const existingEndTime = existingEndHour * 60 + existingEndMin;

                    return !(startTime >= existingEndTime || endTime <= existingStartTime);
                });

                if (overlaps) {
                    group.push(playlist);
                    foundGroup = true;
                    break;
                }
            }

            if (!foundGroup) {
                groups.push([playlist]);
            }
        });

        // Flatten and add position information
        return groups.flatMap((group) =>
            group.map((playlist, indexInGroup) => ({
                ...playlist,
                width: `${100 / group.length}%`,
                left: `${(indexInGroup * 100) / group.length}%`,
            })),
        );
    };

    return (
        <Box ref={containerRef} sx={{ height: '100%', overflow: 'auto' }}>
            {/* Header row with weekdays */}
            <Box
                sx={{
                    display: 'grid',
                    gridTemplateColumns: GRID_COLUMNS,
                    borderBottom: 1,
                    borderColor: 'divider',
                    bgcolor: 'background.paper',
                    position: 'sticky',
                    top: 0,
                    zIndex: 2,
                }}
            >
                {/* Empty cell for time column */}
                <Box
                    sx={{
                        borderRight: 1,
                        borderColor: 'divider',
                    }}
                />

                {/* Day headers */}
                {days.map((day) => (
                    <Box
                        key={`header-${day}`}
                        sx={{
                            minWidth: 0,
                            p: 1,
                            textAlign: 'center',
                            borderRight: 1,
                            borderColor: 'divider',
                        }}
                    >
                        <Typography variant="subtitle2">{format(day, 'EEE')}</Typography>
                        <Box
                            sx={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                width: '24px',
                                height: '24px',
                                borderRadius: '50%',
                                margin: '0 auto',
                                backgroundColor: isSameDay(day, today) ? 'primary.main' : 'transparent',
                            }}
                        >
                            <Typography
                                variant="caption"
                                sx={{
                                    color: isSameDay(day, today) ? 'primary.contrastText' : 'text.secondary',
                                }}
                            >
                                {format(day, 'd')}
                            </Typography>
                        </Box>
                    </Box>
                ))}
            </Box>

            {/* Time grid — same column template as the header so columns align */}
            <Box sx={{ display: 'grid', gridTemplateColumns: GRID_COLUMNS }}>
                {/* Time column */}
                <Box
                    sx={{
                        borderRight: 1,
                        borderColor: 'divider',
                        bgcolor: 'background.paper',
                        position: 'sticky',
                        left: 0,
                        zIndex: 1,
                    }}
                >
                    {Array.from({ length: 24 }, (_, i) => (
                        <TimeSlot
                            key={`time-${i}`}
                            sx={{
                                px: 1,
                                justifyContent: 'flex-end',
                                borderRight: 1,
                                borderColor: 'divider',
                            }}
                        >
                            <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 500 }}>
                                {getTimeLabel(i)}
                            </Typography>
                        </TimeSlot>
                    ))}
                </Box>

                {/* Days columns */}
                {days.map((day) => (
                    <WeeklyDayColumn
                        key={day.toString()}
                        day={day}
                        onDateSelect={onDateSelect}
                        scheduledPlaylists={scheduledPlaylists}
                        renderScheduledPlaylist={renderScheduledPlaylist}
                        processScheduledPlaylists={processScheduledPlaylists}
                        dayErrorKeys={dayErrorKeys}
                    />
                ))}
            </Box>
        </Box>
    );
};

export default WeeklyView;
