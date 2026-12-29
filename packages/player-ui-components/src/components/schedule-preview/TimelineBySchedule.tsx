import React, { useMemo, useRef, useEffect, useState, useCallback } from 'react';
import * as visTimeline from 'vis-timeline/standalone';
import { Timeline, type MomentConstructor1 } from 'vis-timeline/standalone';
import { DataSet } from 'vis-data';
import { format } from 'date-fns';
import { useSelector } from 'react-redux';
import { RootState } from '../../store/Store';
import {
    getScheduleTimes,
    getStartEveryMS,
    priorityToNumber,
    startOfDayIn,
    zoneOffsetMinutes,
    type PlaybackLogDetail,
    type ScheduledPlaylist,
} from '@ezplayer/ezplayer-core';
import { formatDateStandard } from '../../util/dateUtils';
import { usePlayerTimeZone } from '../../hooks/usePlayerTimeZone';
import { playerWallDate } from '../../util/playerZone';
import { formatTimeZoneShortName } from '../../util/systemTimeUtils';
import { Card, CardContent, Typography, Chip, Stack, Tooltip, IconButton, useTheme, Theme } from '@mui/material';
import { Box } from '../box/Box';
import { ZoomIn, ZoomOut, FitScreen, Refresh, Preview as PreviewIcon } from '@mui/icons-material';
import { alpha } from '@mui/material/styles';
import {
    buildScheduleColorIndexByType,
    getScheduleColorSeriesKey,
    getScheduleColorSwatch,
    resolveScheduleDisplaySwatch,
} from '../../util/scheduleDisplayColor';
import type { PaletteColor } from '@mui/material/styles';

// The standalone build's own moment; its typings omit the export under bundler resolution.
const moment = (visTimeline as unknown as { moment: MomentConstructor1 }).moment;

interface TimelineByScheduleProps {
    data: PlaybackLogDetail[];
    className?: string;
    onItemClick?: (scheduleId?: string, playlistId?: string) => void;
    simulationStartTime?: number;
    simulationEndTime?: number;
    /** Window shown on first load and by Fit to Screen. Defaults to the simulation range. */
    viewStartTime?: number;
    viewEndTime?: number;
    // Horizontal scroll limits
    minScrollTime?: Date | number;
    maxScrollTime?: Date | number;
    /** When false, hides the grey scheduled-time comparison strips behind bars. Default true. */
    showScheduledMarkers?: boolean;
    /** When set, the header shows a button that opens the full schedule preview. */
    onOpenPreview?: () => void;
}

interface TimelineItem {
    id: string;
    content: string;
    start: Date;
    end: Date;
    group: string;
    className: string;
    title: string;
    type: 'range';
    /** Inline CSS applied by vis to the item box (priority color for main schedules) */
    style?: string;
    eventType: string;
    scheduleId: string;
    playlistId?: string;
    sequenceId?: string;
    stackDepth: number;
    // Schedule vs actual comparison
    scheduledStart?: Date;
    scheduledEnd?: Date;
    actualStart?: Date;
    actualEnd?: Date;
    isDelayed?: boolean;
    isMissed?: boolean;
    delayMinutes?: number;
}

interface TimelineGroup {
    id: string;
    /** Schedule title (rendered via groupTemplate, so it is never interpreted as HTML) */
    content: string;
    className: string;
    typeLabel: string;
    typeClass: string;
    priorityLabel: string;
    priorityClass: string;
}

type Priority = 'high' | 'normal' | 'low';

interface TimelineScheduleColors {
    main: PaletteColor;
    background: PaletteColor;
}

const SCHEDULE_EVENT_TYPES = new Set<string>([
    'Schedule Started',
    'Schedule Ended',
    'Schedule Stopped',
    'Schedule Suspended',
    'Schedule Resumed',
    'Schedule Deferred',
    'Schedule Prevented',
]);

const PRIORITY_LABEL: Record<Priority, string> = {
    high: 'High Priority',
    normal: 'Normal Priority',
    low: 'Low Priority',
};

const toPriority = (p: string | undefined): Priority => (p === 'high' || p === 'low' ? p : 'normal');

/** Tooltip lines comparing a scheduled start with what actually happened. */
function timingLines(scheduledStart: Date | undefined, actualStart: Date, clock: (d: Date) => string): string {
    if (!scheduledStart) return '';
    const delayMinutes = Math.round((actualStart.getTime() - scheduledStart.getTime()) / 60000);
    let text = `\nScheduled: ${clock(scheduledStart)}`;
    text += `\nActual: ${clock(actualStart)}`;
    if (delayMinutes > 0) text += `\nDelay: ${delayMinutes} minutes`;
    else if (delayMinutes < 0) text += `\nEarly: ${Math.abs(delayMinutes)} minutes`;
    else text += `\nOn Time`;
    return text;
}

/**
 * Turn the simulation log into vis-timeline items (one row per schedule; repeats share a row).
 * Pure so it can be memoized on its inputs. Bars sit at instants; the times in their
 * tooltips are read on the player's clock (`timeZone`, when it is not the browser's).
 */
function buildTimelineData(
    data: PlaybackLogDetail[],
    schedules: ScheduledPlaylist[],
    scheduleColors: TimelineScheduleColors,
    simulationEndTime?: number,
    showScheduledMarkers: boolean = true,
    timeZone?: string,
): { items: TimelineItem[]; groups: TimelineGroup[] } {
    const clock = (d: Date) => format(playerWallDate(d.getTime(), timeZone), 'HH:mm:ss');
    const dayText = (d: Date) => formatDateStandard(playerWallDate(d.getTime(), timeZone));
    const items: TimelineItem[] = [];
    const groups: TimelineGroup[] = [];

    const scheduleEvents = data.filter((event) => event.scheduleId && SCHEDULE_EVENT_TYPES.has(event.eventType));
    if (!scheduleEvents.length) return { items, groups };

    const scheduleById = new Map(schedules.map((s) => [s.id, s]));
    const nameOf = (id: string) => scheduleById.get(id)?.title || `Schedule ${id.slice(0, 8)}`;
    const priorityOf = (id: string) => toPriority(scheduleById.get(id)?.priority);
    const isBackground = (id: string) => scheduleById.get(id)?.scheduleType === 'background';
    // Earliest series of each type gets index 0 (exact theme color); later series get stronger variants.
    // Indexed per type so the timeline matches the calendar, which only ever shows one type at a time.
    const colorIndexById = buildScheduleColorIndexByType(schedules);
    const swatchOf = (id: string) => {
        const schedule = scheduleById.get(id);
        const base = isBackground(id) ? scheduleColors.background : scheduleColors.main;
        // A saved custom color wins; unparseable values fall back to the auto swatch instead of throwing.
        return resolveScheduleDisplaySwatch(schedule?.color, getScheduleColorSwatch(base, colorIndexById.get(id) ?? 0));
    };
    // Repeats of one schedule share a row. The row label shows name, type and priority, so an
    // occurrence edited to differ in any of those gets its own row rather than a wrong label.
    const rowIdOf = (id: string) => {
        const schedule = scheduleById.get(id);
        if (!schedule) return id;
        return JSON.stringify([getScheduleColorSeriesKey(schedule), isBackground(id), priorityOf(id), nameOf(id)]);
    };
    const scheduledTimesOf = (id: string) => {
        const schedule = scheduleById.get(id);
        if (!schedule) return { scheduledStart: undefined, scheduledEnd: undefined };
        const times = getScheduleTimes(schedule, timeZone);
        return { scheduledStart: new Date(times.startTimeMS), scheduledEnd: new Date(times.endTimeMS) };
    };

    // Group events by schedule to track each schedule's lifecycle
    const scheduleEventMap = new Map<string, PlaybackLogDetail[]>();
    scheduleEvents.forEach((event) => {
        const list = scheduleEventMap.get(event.scheduleId!) ?? [];
        list.push(event);
        scheduleEventMap.set(event.scheduleId!, list);
    });

    scheduleEventMap.forEach((events, scheduleId) => {
        events.sort((a, b) => a.eventTime - b.eventTime);

        const scheduleName = nameOf(scheduleId);
        const rowId = rowIdOf(scheduleId);
        const background = isBackground(scheduleId);
        const swatch = swatchOf(scheduleId);
        const { scheduledStart: scheduleStart, scheduledEnd } = scheduledTimesOf(scheduleId);
        const startEverySchedule = scheduleById.get(scheduleId);
        const startEveryMS = startEverySchedule ? getStartEveryMS(startEverySchedule) : 0;
        // A "start every" schedule is due at its latest start, not only at its first.
        const dueAt = (start: Date) => {
            if (!scheduleStart || !startEveryMS || start <= scheduleStart) return scheduleStart;
            const passes = Math.floor((start.getTime() - scheduleStart.getTime()) / startEveryMS);
            return new Date(scheduleStart.getTime() + passes * startEveryMS);
        };
        // Per-item colors (including variants) so multiple schedules stay distinguishable;
        // text color follows the fill so light variants stay readable.
        const barStyle =
            `background-color: ${swatch.main}; ` +
            `border-color: ${background ? swatch.dark : swatch.main}; ` +
            `color: ${swatch.contrastText};`;

        let currentSegmentStart: Date | null = null;
        let lastSuspendTime: Date | null = null;
        let segmentCounter = 0;

        const pushSegment = (
            start: Date,
            end: Date,
            status: 'Completed' | 'Suspended' | 'Running',
            event?: PlaybackLogDetail,
        ) => {
            const suspended = status === 'Suspended';
            const scheduledStart = dueAt(start);
            const cutOff = status === 'Running' && !!simulationEndTime && end.getTime() === simulationEndTime;
            let title = `${scheduleName}`;
            title += `\n${clock(start)} - ${status === 'Running' && !cutOff ? '(ongoing)' : clock(end)}`;
            title += `\nDate: ${dayText(start)}`;
            title += suspended ? `\nStatus: Suspended (interrupted by higher priority)` : `\nStatus: ${status}`;
            if (cutOff) title += `\nCut off by simulation end time`;
            title += timingLines(scheduledStart, start, clock);

            let className = background ? 'schedule-background' : 'schedule-started';
            // Background schedules keep solid borders even when suspended
            if (suspended && !background) className += ' schedule-suspended';

            const delayMinutes = scheduledStart ? Math.round((start.getTime() - scheduledStart.getTime()) / 60000) : 0;
            items.push({
                id: `${scheduleId}-segment-${segmentCounter++}`,
                content: scheduleName,
                start,
                end,
                group: rowId,
                className,
                title,
                type: 'range',
                style: barStyle,
                eventType: suspended ? 'Schedule Suspended' : 'Schedule Started',
                scheduleId,
                playlistId: event?.playlistId ?? '',
                sequenceId: event?.sequenceId ?? '',
                stackDepth: event?.stackDepth ?? 0,
                scheduledStart,
                scheduledEnd,
                actualStart: start,
                actualEnd: end,
                isDelayed: scheduledStart ? start > scheduledStart : false,
                delayMinutes,
            });
        };

        events.forEach((event) => {
            const eventTime = new Date(event.eventTime);

            if (event.eventType === 'Schedule Started') {
                currentSegmentStart = eventTime;
            } else if (event.eventType === 'Schedule Resumed') {
                if (lastSuspendTime) {
                    // Show the gap while a higher-priority schedule ran
                    let title = `${scheduleName} - Interruption Period`;
                    title += `\n${clock(lastSuspendTime)} - ${clock(eventTime)}`;
                    title += `\nDate: ${dayText(eventTime)}`;
                    title += `\nStatus: Interrupted by higher priority schedule`;
                    items.push({
                        id: `${scheduleId}-interruption-${segmentCounter++}`,
                        content: 'Interruption',
                        start: lastSuspendTime,
                        end: eventTime,
                        group: rowId,
                        className: 'schedule-interruption',
                        title,
                        type: 'range',
                        eventType: 'Schedule Interruption',
                        scheduleId,
                        playlistId: event.playlistId,
                        sequenceId: event.sequenceId,
                        stackDepth: event.stackDepth,
                    });
                }
                currentSegmentStart = eventTime;
                lastSuspendTime = null;
            } else if (
                (event.eventType === 'Schedule Ended' ||
                    event.eventType === 'Schedule Stopped' ||
                    event.eventType === 'Schedule Suspended') &&
                currentSegmentStart
            ) {
                const suspended = event.eventType === 'Schedule Suspended';
                pushSegment(currentSegmentStart, eventTime, suspended ? 'Suspended' : 'Completed', event);
                if (suspended) {
                    lastSuspendTime = eventTime;
                } else {
                    currentSegmentStart = null;
                    lastSuspendTime = null;
                }
            }
        });

        // Started but never ended within the log: runs to the simulation end (or 1h fallback)
        if (currentSegmentStart) {
            const startTime: Date = currentSegmentStart;
            const end = simulationEndTime ? new Date(simulationEndTime) : new Date(startTime.getTime() + 3600000);
            pushSegment(startTime, end, 'Running');
        }

        // Scheduled-time marker for comparison against what actually ran
        if (showScheduledMarkers && scheduleStart && scheduledEnd) {
            const ran = items.some((item) => item.scheduleId === scheduleId && item.actualStart && item.actualEnd);
            let title = `${scheduleName} - ${ran ? 'Scheduled Time' : 'Scheduled Only'}`;
            title += `\nScheduled: ${clock(scheduleStart)} - ${clock(scheduledEnd)}`;
            title += `\nDate: ${dayText(scheduleStart)}`;
            if (!ran) title += `\nStatus: Never Executed`;
            items.push({
                id: `${scheduleId}-${ran ? 'scheduled-marker' : 'scheduled-only'}`,
                content: `${scheduleName} (Scheduled)`,
                start: scheduleStart,
                end: scheduledEnd,
                group: rowId,
                className: ran ? 'schedule-scheduled-marker' : 'schedule-scheduled-only',
                title,
                type: 'range',
                eventType: 'Schedule Scheduled',
                scheduleId,
                playlistId: '',
                sequenceId: '',
                stackDepth: 0,
                scheduledStart: scheduleStart,
                scheduledEnd,
                isDelayed: false,
                isMissed: !ran,
                delayMinutes: 0,
            });
        }
    });

    // One row per schedule series that produced something to draw. (A schedule that only
    // appears in Deferred/Prevented events with no known scheduled time has no bar,
    // and an empty row would just be confusing.) Every schedule in a row has the same
    // name, type and priority, so any one of them can stand in for the row.
    const scheduleIdByRow = new Map<string, string>();
    items.forEach((item) => {
        if (!scheduleIdByRow.has(item.group)) scheduleIdByRow.set(item.group, item.scheduleId);
    });
    const rows = Array.from(scheduleIdByRow, ([rowId, scheduleId]) => ({ rowId, scheduleId }));

    // Background schedules first, then by priority (high first), then by name
    rows.sort(({ scheduleId: a }, { scheduleId: b }) => {
        const bgA = isBackground(a);
        const bgB = isBackground(b);
        if (bgA !== bgB) return bgA ? -1 : 1;
        const pA = priorityToNumber[priorityOf(a)] ?? priorityToNumber.normal;
        const pB = priorityToNumber[priorityOf(b)] ?? priorityToNumber.normal;
        if (pA !== pB) return pB - pA;
        return nameOf(a).localeCompare(nameOf(b));
    });

    rows.forEach(({ rowId, scheduleId }) => {
        const background = isBackground(scheduleId);
        const priority = priorityOf(scheduleId);
        groups.push({
            id: rowId,
            content: nameOf(scheduleId),
            className: background ? 'schedule-background-group' : `schedule-main-${priority}-priority`,
            typeLabel: background ? 'Background' : 'Main',
            typeClass: background ? 'type-bg' : 'type-main',
            priorityLabel: PRIORITY_LABEL[priority],
            priorityClass: `priority-${priority}`,
        });
    });

    return { items, groups };
}

/** Group label: name + type badge + priority badge, built as DOM so titles are never parsed as HTML. */
function groupTemplate(group?: TimelineGroup): HTMLElement | string {
    const root = document.createElement('div');
    root.className = 'schedule-group-label';
    if (!group) return root;

    const name = document.createElement('span');
    name.className = 'schedule-name';
    name.textContent = group.content;
    root.appendChild(name);

    const typeBadge = document.createElement('span');
    typeBadge.className = `type-badge ${group.typeClass}`;
    typeBadge.textContent = group.typeLabel;
    root.appendChild(typeBadge);

    const priorityBadge = document.createElement('span');
    priorityBadge.className = `priority-badge ${group.priorityClass}`;
    priorityBadge.textContent = group.priorityLabel;
    root.appendChild(priorityBadge);

    return root;
}

function itemTemplate(item?: TimelineItem): HTMLElement | string {
    const el = document.createElement('span');
    el.className = 'schedule-item-label';
    el.textContent = item?.content ?? '';
    return el;
}

/** The player's today. */
const dayWindow = (timeZone?: string): { start: Date; end: Date } => {
    const now = Date.now();
    return { start: new Date(startOfDayIn(now, timeZone)), end: new Date(startOfDayIn(now, timeZone, 1) - 1) };
};

const TimelineBySchedule: React.FC<TimelineByScheduleProps> = ({
    data,
    className = '',
    onItemClick,
    simulationStartTime,
    simulationEndTime,
    viewStartTime,
    viewEndTime,
    minScrollTime,
    maxScrollTime,
    showScheduledMarkers = true,
    onOpenPreview,
}) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const timelineRef = useRef<Timeline | null>(null);
    const datasetsRef = useRef<{ items: DataSet<TimelineItem>; groups: DataSet<TimelineGroup> } | null>(null);
    if (!datasetsRef.current) {
        datasetsRef.current = { items: new DataSet<TimelineItem>(), groups: new DataSet<TimelineGroup>() };
    }
    // Latest click handler without making it a reason to rebuild the timeline
    const onItemClickRef = useRef(onItemClick);
    onItemClickRef.current = onItemClick;

    const [zoomLevel, setZoomLevel] = useState(1);
    const [error, setError] = useState<string | null>(null);

    const theme = useTheme();
    // The axis and tooltips read on the player's clock; read through a ref so the
    // timeline, built once, follows the zone when the player reports it.
    const timeZone = usePlayerTimeZone();
    const timeZoneRef = useRef(timeZone);
    timeZoneRef.current = timeZone;
    const schedules = useSelector((state: RootState) => state.schedule.scheduledPlaylists || []);

    const scheduleColors = useMemo<TimelineScheduleColors>(
        () => ({
            main: theme.palette.primary,
            background: theme.palette.secondary,
        }),
        [theme],
    );

    const timelineData = useMemo(
        () => buildTimelineData(data, schedules, scheduleColors, simulationEndTime, showScheduledMarkers, timeZone),
        [data, schedules, scheduleColors, simulationEndTime, showScheduledMarkers, timeZone],
    );

    const hasData = data.length > 0;

    // The window the user asked to look at
    const displayRange = useMemo(() => {
        if (viewStartTime && viewEndTime) {
            return { start: new Date(viewStartTime), end: new Date(viewEndTime) };
        }
        if (simulationStartTime && simulationEndTime) {
            return { start: new Date(simulationStartTime), end: new Date(simulationEndTime) };
        }
        return dayWindow(timeZone);
    }, [viewStartTime, viewEndTime, simulationStartTime, simulationEndTime, timeZone]);

    // How far the user may scroll
    const scrollBoundaries = useMemo(() => {
        if (minScrollTime && maxScrollTime) {
            return { minTime: new Date(minScrollTime), maxTime: new Date(maxScrollTime) };
        }
        if (simulationStartTime && simulationEndTime) {
            return { minTime: new Date(simulationStartTime), maxTime: new Date(simulationEndTime) };
        }
        if (data.length > 0) {
            const times = data.map((event) => event.eventTime);
            return {
                minTime: new Date(Math.min(...times) - 3600000),
                maxTime: new Date(Math.max(...times) + 3600000),
            };
        }
        const { start, end } = dayWindow(timeZone);
        return { minTime: start, maxTime: end };
    }, [minScrollTime, maxScrollTime, simulationStartTime, simulationEndTime, data, timeZone]);

    const displayRangeRef = useRef(displayRange);
    const scrollBoundariesRef = useRef(scrollBoundaries);
    displayRangeRef.current = displayRange;
    scrollBoundariesRef.current = scrollBoundaries;

    // Create the timeline once the container exists; updates below are applied in place
    useEffect(() => {
        const container = containerRef.current;
        const datasets = datasetsRef.current;
        if (!container || !datasets) return;

        try {
            const timeline = new Timeline(container, datasets.items, datasets.groups, {
                stack: false,
                stackSubgroups: false,
                // Size each row from all of its bars, not just the ones in view, so rows
                // don't shrink when the user scrolls the bars off screen.
                groupHeightMode: 'fixed',
                orientation: 'top',
                maxHeight: 600,
                minHeight: 120,
                zoomable: false,
                moveable: true,
                selectable: true,
                multiselect: false,
                showMajorLabels: true,
                showMinorLabels: true,
                showCurrentTime: true,
                showTooltips: true,
                tooltip: { followMouse: true, overflowMethod: 'flip' as const },
                // Zero vertical margins. vis places the first row's items at margin.axis and
                // every other row's at half margin.item.vertical, then shifts tops by the
                // difference after a restack; with bars partly scrolled out of view that left
                // rows flipping by a couple of pixels. With both at zero there is nothing to
                // shift; the bars get their vertical offset from CSS instead.
                margin: { axis: 0, item: { horizontal: 1, vertical: 0 } },
                verticalScroll: true,
                horizontalScroll: true,
                editable: false,
                itemsAlwaysDraggable: false,
                template: itemTemplate,
                groupTemplate,
                // Axis labels on the player's wall clock rather than the browser's.
                moment: (date?: unknown) => {
                    const m = date === undefined ? moment() : moment(date as Date);
                    return m.utcOffset(zoneOffsetMinutes(m.valueOf(), timeZoneRef.current));
                },
                format: {
                    minorLabels: {
                        millisecond: 'HH:mm:ss.SSS',
                        second: 'HH:mm:ss',
                        minute: 'HH:mm',
                        hour: 'HH:mm',
                        weekday: 'ddd D',
                        week: 'w',
                        day: 'D',
                        month: 'MMM',
                        year: 'YYYY',
                    },
                    majorLabels: {
                        millisecond: 'HH:mm:ss.SSS',
                        second: 'HH:mm:ss',
                        minute: 'ddd D MMMM',
                        hour: 'ddd D MMMM',
                        weekday: 'MMMM YYYY',
                        week: 'MMMM YYYY',
                        day: 'MMMM YYYY',
                        month: 'YYYY',
                        year: '',
                    },
                },
            });

            let placedMarker = false;
            const placeCurrentTimeMarker = () => {
                if (placedMarker) return;
                placedMarker = true;
                requestAnimationFrame(() => {
                    if (timelineRef.current !== timeline) return;
                    const range = displayRangeRef.current;
                    const bounds = scrollBoundariesRef.current;
                    timeline.setOptions({ min: bounds.minTime, max: bounds.maxTime });
                    timeline.setWindow(range.start, range.end, { animation: false });
                    timeline.redraw();
                });
            };
            timeline.on('changed', placeCurrentTimeMarker);

            timeline.on('select', (properties: { items: (string | number)[] }) => {
                if (properties.items.length > 0) {
                    const selected = datasets.items.get(properties.items[0]) as TimelineItem | null;
                    if (selected) onItemClickRef.current?.(selected.scheduleId, selected.playlistId);
                    // Clear selection immediately to prevent visual selection state
                    timeline.setSelection([]);
                }
            });

            timelineRef.current = timeline;
            setError(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to initialize timeline');
        }

        return () => {
            timelineRef.current?.destroy();
            timelineRef.current = null;
        };
    }, [hasData]);

    // Push new rows/bars into the existing timeline
    useEffect(() => {
        const datasets = datasetsRef.current;
        if (!timelineRef.current || !datasets) return;
        datasets.groups.clear();
        datasets.groups.add(timelineData.groups);
        datasets.items.clear();
        datasets.items.add(timelineData.items);
    }, [timelineData, hasData]);

    // Redraw the axis when the player's zone becomes known
    useEffect(() => {
        timelineRef.current?.redraw();
    }, [timeZone, hasData]);

    // Apply the visible window and scroll limits
    useEffect(() => {
        const timeline = timelineRef.current;
        if (!timeline) return;
        timeline.setOptions({ min: scrollBoundaries.minTime, max: scrollBoundaries.maxTime });
        timeline.setWindow(displayRange.start, displayRange.end, { animation: false });
    }, [displayRange, scrollBoundaries, hasData]);

    const setFullRangeView = useCallback(
        (animate: boolean = false) => {
            timelineRef.current?.setWindow(displayRange.start, displayRange.end, { animation: animate });
        },
        [displayRange],
    );

    const handleZoomIn = useCallback(() => {
        if (timelineRef.current) {
            timelineRef.current.moveTo(new Date());
            timelineRef.current.zoomIn(0.5);
            setZoomLevel((prev) => Math.min(prev + 0.5, 3));
        }
    }, []);

    const handleZoomOut = useCallback(() => {
        if (timelineRef.current) {
            timelineRef.current.zoomOut(0.5);
            setZoomLevel((prev) => Math.max(prev - 0.5, 0.1));
        }
    }, []);

    const handleFitScreen = useCallback(() => {
        setFullRangeView(true);
        setZoomLevel(1);
    }, [setFullRangeView]);

    if (!hasData) {
        return (
            <Card className={className} sx={{ mb: 1 }}>
                <CardContent sx={{ py: 2, '&:last-child': { pb: 0 } }}>
                    <Typography variant="body2" color="text.secondary">
                        No timeline data available for the selected date range.
                    </Typography>
                </CardContent>
            </Card>
        );
    }

    return (
        <>
            <Card
                className={className}
                sx={{ mb: 0, backgroundColor: 'background.paper', boxShadow: (theme: Theme) => theme.shadows[2] }}
            >
                <CardContent sx={{ py: 2, '&:last-child': { pb: 1 } }}>
                    <Box
                        sx={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            mb: 2,
                            flexWrap: 'wrap',
                            gap: 1.5,
                        }}
                    >
                        <Typography variant="h5" sx={{ fontWeight: 'bold', color: 'text.primary' }}>
                            Schedule Timeline
                            {timeZone && (
                                <Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 1 }}>
                                    player time ({formatTimeZoneShortName(new Date(), timeZone)})
                                </Typography>
                            )}
                        </Typography>
                        <Stack direction="row" spacing={0.5} alignItems="center">
                            {onOpenPreview && (
                                <Tooltip title="Open schedule preview" arrow>
                                    <IconButton
                                        onClick={onOpenPreview}
                                        size="small"
                                        color="primary"
                                        aria-label="open schedule preview"
                                    >
                                        <PreviewIcon />
                                    </IconButton>
                                </Tooltip>
                            )}
                            <Tooltip title="Zoom In" arrow>
                                <IconButton onClick={handleZoomIn} size="small" color="primary">
                                    <ZoomIn />
                                </IconButton>
                            </Tooltip>
                            <Tooltip title="Zoom Out" arrow>
                                <IconButton onClick={handleZoomOut} size="small" color="primary">
                                    <ZoomOut />
                                </IconButton>
                            </Tooltip>
                            <Tooltip title="Fit to Screen" arrow>
                                <IconButton onClick={handleFitScreen} size="small" color="primary">
                                    <FitScreen />
                                </IconButton>
                            </Tooltip>
                            <Tooltip title="Refresh Timeline" arrow>
                                <IconButton onClick={handleFitScreen} size="small" color="primary">
                                    <Refresh />
                                </IconButton>
                            </Tooltip>
                            <Chip
                                label={`Zoom: ${Math.round(zoomLevel * 100)}%`}
                                size="small"
                                color="secondary"
                                variant="outlined"
                                sx={{ height: '32px', alignSelf: 'center' }}
                            />
                        </Stack>
                    </Box>

                    {error && (
                        <Box
                            sx={{
                                mb: 1.5,
                                p: 1.5,
                                backgroundColor: 'error.light',
                                color: 'error.contrastText',
                                borderRadius: 1,
                                border: '1px solid',
                                borderColor: 'error.main',
                            }}
                        >
                            <Typography variant="body2" color="error">
                                {error}
                            </Typography>
                        </Box>
                    )}

                    <Box
                        sx={{
                            position: 'relative',
                            border: '1px solid',
                            borderColor: 'divider',
                            borderRadius: 1,
                            overflow: 'hidden',
                        }}
                    >
                        <div
                            ref={containerRef}
                            style={{ width: '100%', textAlign: 'left' }}
                            role="region"
                            aria-label="Schedule Timeline"
                        />
                    </Box>
                </CardContent>
            </Card>

            <style
                dangerouslySetInnerHTML={{
                    __html: `
          .vis-timeline {
            border: none !important;
            background-color: ${theme.palette.background.paper} !important;
            font-family: ${theme.typography.fontFamily} !important;
          }

          .vis-panel.vis-background,
          .vis-panel.vis-center {
            background-color: ${theme.palette.background.paper} !important;
          }

          .vis-panel.vis-left {
            background-color: ${theme.palette.background.default} !important;
            border-right: 1px solid ${theme.palette.divider} !important;
          }

          /* ---- Row labels ---- */
          .vis-labelset .vis-label {
            color: ${theme.palette.text.primary} !important;
            background-color: ${theme.palette.background.default} !important;
            border-bottom: 1px solid ${theme.palette.divider} !important;
            display: flex !important;
            align-items: center !important;
          }

          .vis-labelset .vis-label .vis-inner {
            width: 100%;
            padding: 4px 8px !important;
          }

          /* Fixed label height, taller than any bar, so vis sizes every row from the label
             and rows stay put as bars scroll in and out of view. */
          .schedule-group-label {
            display: flex;
            align-items: center;
            gap: 6px;
            min-width: 0;
            height: 30px;
            box-sizing: border-box;
            font-size: 14px;
            font-weight: 700;
            letter-spacing: 0.3px;
          }

          .schedule-group-label .schedule-name {
            flex: 1;
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          }

          .vis-label.schedule-background-group .schedule-name,
          .vis-label.schedule-main-low-priority .schedule-name {
            color: ${theme.palette.info.dark};
          }

          .vis-label.schedule-main-high-priority .schedule-name {
            color: ${theme.palette.error.dark};
          }

          .vis-label.schedule-main-normal-priority .schedule-name {
            color: ${theme.palette.primary.dark};
          }

          .type-badge,
          .priority-badge {
            flex-shrink: 0;
            display: inline-block;
            font-family: ${theme.typography.fontFamily};
            font-weight: 700;
            line-height: 1.2;
            white-space: nowrap;
            text-align: center;
            border-radius: 12px;
            box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
          }

          .type-badge {
            font-size: 9px;
            padding: 2px 6px;
            opacity: 0.85;
          }

          .priority-badge {
            font-size: 10px;
            padding: 3px 8px;
            opacity: 0.9;
          }

          .type-main {
            background-color: ${theme.palette.primary.light};
            color: ${theme.palette.primary.dark};
            border: 1px solid ${theme.palette.primary.main};
          }

          .type-bg {
            background-color: ${theme.palette.info.light};
            color: ${theme.palette.info.dark};
            border: 1px solid ${theme.palette.info.main};
          }

          .priority-high {
            background-color: ${theme.palette.error.main};
            color: ${theme.palette.error.contrastText};
            border: 1px solid ${theme.palette.error.dark};
          }

          .priority-normal {
            background-color: ${theme.palette.primary.main};
            color: ${theme.palette.primary.contrastText};
            border: 1px solid ${theme.palette.primary.dark};
          }

          .priority-low {
            background-color: ${theme.palette.info.main};
            color: ${theme.palette.info.contrastText};
            border: 1px solid ${theme.palette.info.dark};
          }

          /* ---- Bars ---- */
          .vis-item.vis-range {
            border-width: 2px;
            border-radius: 6px;
            cursor: pointer;
            font-size: 13px;
            font-weight: 600;
          }

          .vis-item .vis-item-content {
            padding: 4px 8px;
            text-align: left;
          }

          .vis-item:hover {
            filter: brightness(1.1);
          }

          .vis-item.vis-selected {
            border-color: ${theme.palette.primary.main} !important;
            box-shadow: 0 0 0 2px ${alpha(theme.palette.primary.main, 0.3)};
          }

          /* Vertical placement is done here rather than by vis (see margin option above) */
          .vis-item.schedule-started,
          .vis-item.schedule-background,
          .vis-item.schedule-scheduled-only {
            top: 4px !important;
          }

          /* Main and background schedules: fill, border and text color are set per item */
          .vis-item.schedule-suspended {
            border-style: dashed !important;
            opacity: 0.8;
          }

          .vis-item.schedule-background {
            border-width: 3px !important;
            border-style: solid !important;
            font-style: italic;
            opacity: 0.95;
          }

          /* Thin bars: interruption gap and scheduled-time reference */
          .vis-item.schedule-interruption,
          .vis-item.schedule-scheduled-marker,
          .vis-item.schedule-scheduled-only {
            height: 8px !important;
            border-radius: 6px !important;
          }

          .vis-item.schedule-interruption .vis-item-content,
          .vis-item.schedule-scheduled-marker .vis-item-content,
          .vis-item.schedule-scheduled-only .vis-item-content {
            display: none;
          }

          .vis-item.schedule-interruption {
            background: repeating-linear-gradient(45deg, #9e9e9e, #9e9e9e 6px, #bdbdbd 6px, #bdbdbd 12px) !important;
            border: 1px solid #757575 !important;
            top: 8px !important;
            z-index: 1;
          }

          .vis-item.schedule-scheduled-marker,
          .vis-item.schedule-scheduled-only {
            background: repeating-linear-gradient(90deg, #f5f5f5, #f5f5f5 4px, #e0e0e0 4px, #e0e0e0 8px) !important;
            border: 2px dashed #9e9e9e !important;
            z-index: 0;
          }

          /* Sits behind the bar, visible only where the schedule did not actually run */
          .vis-item.schedule-scheduled-marker {
            top: 20px !important;
            opacity: 0.6;
          }

          .vis-item.schedule-scheduled-only {
            opacity: 0.8;
          }

          /* ---- Axis ---- */
          .vis-time-axis .vis-text {
            color: ${theme.palette.text.primary} !important;
            font-weight: 500 !important;
          }

          .vis-time-axis .vis-text.vis-major {
            font-weight: 600 !important;
          }

          .vis-time-axis .vis-text.vis-minor {
            color: ${theme.palette.text.secondary} !important;
          }

          .vis-time-axis .vis-grid.vis-minor {
            border-left: 1px solid ${alpha(theme.palette.divider, 0.3)} !important;
          }

          .vis-time-axis .vis-grid.vis-major {
            border-left: 1px solid ${theme.palette.divider} !important;
          }

          /* Current time marker */
          .vis-current-time {
            background-color: ${theme.palette.primary.main} !important;
            width: 2px !important;
            z-index: 10 !important;
            pointer-events: none !important;
          }

          .vis-current-time::before {
            content: '';
            position: absolute;
            top: 0;
            left: -4px;
            width: 10px;
            height: 10px;
            background-color: ${theme.palette.primary.main};
            border-radius: 50%;
            box-shadow: 0 0 4px rgba(0, 0, 0, 0.2);
          }
        `,
                }}
            />
        </>
    );
};

export default TimelineBySchedule;
