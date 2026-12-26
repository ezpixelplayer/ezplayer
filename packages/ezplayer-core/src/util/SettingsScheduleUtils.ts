import {
    ScheduleDays,
    ViewerControlBackend,
    ViewerControlScheduleEntry,
    ViewerControlState,
    VolumeControlState,
    BrightnessControlState,
    BrightnessScheduleEntry,
    VolumeScheduleEntry,
} from '../types/DataTypes';
import { hasViewerControlBackend, viewerControlSchedule } from './viewerControlBackends';
import { wallTimeAt } from './zonedTime';

const MINUTES_PER_DAY = 24 * 60;
const MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY;

// Date -> minutes since start of the week (Sunday 00:00) on the zone's wall clock
function getMinutesOfWeek(date: Date, timeZone?: string): number {
    const w = wallTimeAt(date.getTime(), timeZone);
    return w.weekday * MINUTES_PER_DAY + w.hour * 60 + w.minute;
}

// "HH:MM" (HH can be up to 168) -> minutes
function parseExtendedTimeToMinutes(time: string): number {
    const [hStr, mStr] = time.split(':');
    const hours = parseInt(hStr, 10);
    const mins = parseInt(mStr, 10);
    if (Number.isNaN(hours) || Number.isNaN(mins) || mins < 0 || mins > 59 || hours < 0) {
        throw new Error(`Invalid time string: ${time}`);
    }
    return hours * 60 + mins;
}

// Map your ScheduleDays to day indices (0 = Sunday … 6 = Saturday)
function expandScheduleDays(days: ScheduleDays): number[] {
    switch (days) {
        case 'all':
            return [0, 1, 2, 3, 4, 5, 6];
        case 'weekend-fri-sat':
            return [5, 6]; // Fri, Sat
        case 'weekend-sat-sun':
            return [6, 0]; // Sat, Sun
        case 'weekday-mon-fri':
            return [1, 2, 3, 4, 5]; // Mon..Fri
        case 'weekday-sun-thu':
            return [0, 1, 2, 3, 4]; // Sun..Thu
        case 'sunday':
            return [0];
        case 'monday':
            return [1];
        case 'tuesday':
            return [2];
        case 'wednesday':
            return [3];
        case 'thursday':
            return [4];
        case 'friday':
            return [5];
        case 'saturday':
            return [6];
    }
}

type BaseScheduleEntry = {
    days: ScheduleDays;
    startTime: string;
    endTime: string;
};

function scheduleEntryMatchesNow<T extends BaseScheduleEntry>(entry: T, nowMinutesOfWeek: number): boolean {
    const startMinutesLocal = parseExtendedTimeToMinutes(entry.startTime);
    const endMinutesLocal = parseExtendedTimeToMinutes(entry.endTime);

    if (endMinutesLocal <= startMinutesLocal) {
        // invalid / zero-length; treat as non-matching
        return false;
    }

    const dayIndices = expandScheduleDays(entry.days);

    for (const dayIndex of dayIndices) {
        const start = dayIndex * MINUTES_PER_DAY + startMinutesLocal;
        const end = dayIndex * MINUTES_PER_DAY + endMinutesLocal;

        if (start >= MINUTES_PER_WEEK) {
            // Just in case misconfigured beyond 168:00 from Sunday
            continue;
        }

        if (end <= MINUTES_PER_WEEK) {
            // Simple case: stays within this week
            if (nowMinutesOfWeek >= start && nowMinutesOfWeek < end) {
                return true;
            }
        } else {
            // Wrap-around case: spills past end of week
            const wrappedEnd = end - MINUTES_PER_WEEK;

            // Interval 1: [start, endOfWeek)
            if (nowMinutesOfWeek >= start && nowMinutesOfWeek < MINUTES_PER_WEEK) {
                return true;
            }

            // Interval 2: [0, wrappedEnd)
            if (nowMinutesOfWeek >= 0 && nowMinutesOfWeek < wrappedEnd) {
                return true;
            }
        }
    }

    return false;
}

/**
 * Find the applicable schedule entry at the given time.
 * Later entries in the array have higher priority.
 * Days and times are the player's wall clock: `timeZone` is its zone, this runtime's own when omitted.
 */
export function findMatchingScheduleEntry<T extends BaseScheduleEntry>(
    entries: T[] | undefined,
    now: Date = new Date(),
    timeZone?: string,
): T | null {
    if (!entries?.length) return null;

    const nowMinutes = getMinutesOfWeek(now, timeZone);

    // later entries should win, so iterate from the end
    for (let i = entries.length - 1; i >= 0; i--) {
        if (scheduleEntryMatchesNow(entries[i], nowMinutes)) {
            return entries[i];
        }
    }

    return null;
}

/** The open window for `backend`, or null if that backend is off or outside its schedule. */
export function getActiveViewerControlSchedule(
    viewerControl: ViewerControlState,
    backend: ViewerControlBackend,
    now: Date = new Date(),
    timeZone?: string,
): ViewerControlScheduleEntry | null {
    if (!hasViewerControlBackend(viewerControl, backend)) {
        return null;
    }

    return findMatchingScheduleEntry(viewerControlSchedule(viewerControl, backend), now, timeZone);
}

export function getActiveBrightnessSchedule(
    brightnessControl: BrightnessControlState,
    now: Date = new Date(),
    timeZone?: string,
): BrightnessScheduleEntry | null {
    if (!brightnessControl.schedule?.length) {
        return null;
    }
    return findMatchingScheduleEntry(brightnessControl.schedule, now, timeZone);
}

export function getActiveVolumeSchedule(
    volumeControl: VolumeControlState,
    now: Date = new Date(),
    timeZone?: string,
): VolumeScheduleEntry | null {
    if (!volumeControl.schedule?.length) {
        return null;
    }
    return findMatchingScheduleEntry(volumeControl.schedule, now, timeZone);
}
