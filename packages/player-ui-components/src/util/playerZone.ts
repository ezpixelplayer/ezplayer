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

import { epochFromWallTime, wallTimeAt } from '@ezplayer/ezplayer-core';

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

/** The calendar day a schedule's `date` falls on for the player, as a wall date at midnight. */
export function scheduleDay(date: number, timeZone?: string): Date {
    const w = wallTimeAt(date, timeZone);
    return new Date(w.year, w.month - 1, w.day);
}

/** The `date` to store for a calendar day: the player's midnight starting it. */
export function scheduleDateOfDay(day: Date, timeZone?: string): number {
    return epochFromWallTime({ year: day.getFullYear(), month: day.getMonth() + 1, day: day.getDate() }, timeZone);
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
