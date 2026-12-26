/**
 * The schedule is written on the player's wall clock, and this UI may run in a
 * browser in another time zone. Calendars, pickers and date-fns all work on
 * browser-local Dates, so the player's wall clock is carried in one: a "wall date"
 * whose local fields (year .. second) are the player's. It is for showing and for
 * calendar arithmetic only; its getTime() is not the instant.
 *
 * `timeZone` is the player's zone, or undefined when it is the browser's own, in
 * which case all of this is the identity.
 */

import { type ScheduledPlaylist, epochFromWallTime, getScheduleDay, wallTimeAt } from '@ezplayer/ezplayer-core';
import { format } from 'date-fns';

type RecurrenceRule = NonNullable<ScheduledPlaylist['recurrenceRule']>;

/** The player's wall clock at the instant `ms`, as a wall date. */
export function playerWallDate(ms: number, timeZone?: string): Date {
    if (!timeZone || !Number.isFinite(ms)) return new Date(ms);
    const w = wallTimeAt(ms, timeZone);
    return new Date(w.year, w.month - 1, w.day, w.hour, w.minute, w.second, ((ms % 1000) + 1000) % 1000);
}

/** The instant at which the player's wall clock reads what `wall` shows. */
export function epochFromPlayerWallDate(wall: Date, timeZone?: string): number {
    if (!timeZone) return wall.getTime();
    return (
        epochFromWallTime(
            {
                year: wall.getFullYear(),
                month: wall.getMonth() + 1,
                day: wall.getDate(),
                hour: wall.getHours(),
                minute: wall.getMinutes(),
                second: wall.getSeconds(),
            },
            timeZone,
        ) + wall.getMilliseconds()
    );
}

/** The calendar day a schedule is for on the player's clock, as a wall date at midnight. */
export function scheduleDay(sched: { date: number; day?: string }, timeZone?: string): Date {
    const d = getScheduleDay(sched, timeZone);
    return new Date(d.year, d.month - 1, d.day);
}

export function ruleStartDay(rule: RecurrenceRule, timeZone?: string): Date {
    return scheduleDay({ date: rule.startDate, day: rule.startDay }, timeZone);
}

export function ruleEndDay(rule: RecurrenceRule, timeZone?: string): Date {
    return scheduleDay({ date: rule.endDate, day: rule.endDay }, timeZone);
}

/** The epoch form of a calendar day: the player's midnight starting it. */
export function scheduleDateOfDay(day: Date, timeZone?: string): number {
    return epochFromWallTime({ year: day.getFullYear(), month: day.getMonth() + 1, day: day.getDate() }, timeZone);
}

/** What a schedule stores for a calendar day. */
export function scheduleDayFields(day: Date, timeZone?: string): { date: number; day: string } {
    return { date: scheduleDateOfDay(day, timeZone), day: format(day, 'yyyy-MM-dd') };
}

/** What a repeat rule stores for its first and last days. */
export function ruleDayFields(
    start: Date,
    end: Date,
    timeZone?: string,
): Pick<RecurrenceRule, 'startDate' | 'endDate' | 'startDay' | 'endDay'> {
    return {
        startDate: scheduleDateOfDay(start, timeZone),
        endDate: scheduleDateOfDay(end, timeZone),
        startDay: format(start, 'yyyy-MM-dd'),
        endDay: format(end, 'yyyy-MM-dd'),
    };
}

/** The player's wall clock now, as a wall date. */
export function playerNowWallDate(timeZone?: string): Date {
    return playerWallDate(Date.now(), timeZone);
}

/**
 * A wall date's day plus "HH:mm" (hours past 24 run into later days), as an instant
 * on the player's clock.
 */
export function combineDateAndTime(day: Date, timeString: string, timeZone?: string): number {
    const [hour, minute] = timeString.split(':').map(Number);
    return epochFromWallTime(
        {
            year: day.getFullYear(),
            month: day.getMonth() + 1,
            day: day.getDate(),
            hour: hour || 0,
            minute: minute || 0,
        },
        timeZone,
    );
}
