/**
 * FPP schedule.json ⇄ ScheduledPlaylist. The engine consumes one dated
 * occurrence per record, so ingest materializes FPP's recurring entries
 * per-day out to MATERIALIZE_DAYS (as the scheduler UI does, grouped by
 * baseScheduleId); egress collapses each group back to one FPP entry.
 * FPP day codes are from src/Scheduler.h (0-6 Sun..Sat, 7 daily, 8 weekdays,
 * 9 weekend, 10 M/W/F, 11 Tu/Th, 12 Sun-Thu, 13 Fri/Sat, 0x10000|bitmask).
 */

import * as crypto from 'crypto';
import {
    type PlaylistRecord,
    type ScheduledPlaylist,
    type ScheduleEndPolicy,
    getScheduleDay,
} from '@ezplayer/ezplayer-core';

export const MATERIALIZE_DAYS = 400; // ~13 months: covers a full season plan

export interface FppScheduleEntry {
    enabled?: number;
    day?: number;
    playlist?: string;
    startTime?: string; // "HH:MM:SS"
    endTime?: string;
    startDate?: string; // "YYYY-MM-DD"
    endDate?: string;
    repeat?: number;
    stopType?: number; // 0 graceful, 1 hard, 2 graceful-after-loop
    sequence?: number;
    [k: string]: unknown;
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MASK_BITS: Array<[string, number]> = [
    ['Sun', 0x04000],
    ['Mon', 0x02000],
    ['Tue', 0x01000],
    ['Wed', 0x00800],
    ['Thu', 0x00400],
    ['Fri', 0x00200],
    ['Sat', 0x00100],
];

/** FPP day code → weekday-name set; undefined = unsupported (odd/even). */
export function fppDayToWeekdays(day: number | undefined): string[] | undefined {
    if (day === undefined) return [...DAY_NAMES];
    if (day >= 0 && day <= 6) return [DAY_NAMES[day]];
    switch (day) {
        case 7:
            return [...DAY_NAMES];
        case 8:
            return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
        case 9:
            return ['Sat', 'Sun'];
        case 10:
            return ['Mon', 'Wed', 'Fri'];
        case 11:
            return ['Tue', 'Thu'];
        case 12:
            return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu'];
        case 13:
            return ['Fri', 'Sat'];
        case 14:
        case 15:
            return undefined; // odd/even day-of-month not supported
    }
    if (day >= 0x10000) {
        const days = MASK_BITS.filter(([, bit]) => (day & bit) !== 0).map(([n]) => n);
        return days.length ? days : undefined;
    }
    return undefined;
}

/** Weekday-name set → FPP day code (special codes preferred, else bitmask). */
export function weekdaysToFppDay(days: string[] | undefined): number {
    const set = new Set(days && days.length ? days : DAY_NAMES);
    const eq = (names: string[]) => names.length === set.size && names.every((n) => set.has(n));
    if (set.size === 7) return 7;
    if (set.size === 1) return DAY_NAMES.indexOf([...set][0] as (typeof DAY_NAMES)[number]);
    if (eq(['Mon', 'Tue', 'Wed', 'Thu', 'Fri'])) return 8;
    if (eq(['Sat', 'Sun'])) return 9;
    if (eq(['Mon', 'Wed', 'Fri'])) return 10;
    if (eq(['Tue', 'Thu'])) return 11;
    if (eq(['Sun', 'Mon', 'Tue', 'Wed', 'Thu'])) return 12;
    if (eq(['Fri', 'Sat'])) return 13;
    let mask = 0x10000;
    for (const [name, bit] of MASK_BITS) if (set.has(name)) mask |= bit;
    return mask;
}

function hhmm(t: string | undefined, fallback: string): string {
    if (!t) return fallback;
    const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(t.trim());
    if (!m) return fallback;
    return `${m[1].padStart(2, '0')}:${m[2]}`;
}

function hhmmss(t: string | undefined): string {
    if (!t) return '00:00:00';
    const parts = t.split(':');
    while (parts.length < 3) parts.push('00');
    return parts.map((p) => p.padStart(2, '0')).join(':');
}

function parseDateLocal(d: string | undefined, fallback: Date): Date {
    if (!d) return fallback;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d.trim());
    if (!m) return fallback;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function ymd(d: Date): string {
    const p2 = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

/** A record's (or rule end's) calendar day as a local Date. */
function dayOf(src: { date: number; day?: string }): Date {
    const d = getScheduleDay(src);
    return new Date(d.year, d.month - 1, d.day);
}

function stopTypeToEndPolicy(stopType: number | undefined): ScheduleEndPolicy {
    switch (stopType) {
        case 1:
            return 'hardcut';
        case 2:
            return 'seqboundlate';
        default:
            return 'seqboundnearest';
    }
}

function endPolicyToStopType(p: ScheduleEndPolicy | undefined): number {
    switch (p) {
        case 'hardcut':
            return 1;
        case 'seqboundlate':
            return 2;
        default:
            return 0;
    }
}

export interface FppScheduleIngest {
    records: ScheduledPlaylist[];
    warnings: string[];
}

/** Materialize FPP schedule entries into per-day ScheduledPlaylists. `now` is
 *  injected for testability. */
export function fppScheduleToRecords(
    entries: FppScheduleEntry[],
    playlists: PlaylistRecord[] | undefined,
    now: number,
): FppScheduleIngest {
    const warnings: string[] = [];
    const records: ScheduledPlaylist[] = [];
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const horizon = new Date(today);
    horizon.setDate(horizon.getDate() + MATERIALIZE_DAYS);

    entries.forEach((entry, i) => {
        const plName = entry.playlist ?? '';
        const pl = playlists?.find((p) => !p.deleted && p.title.toLowerCase() === plName.toLowerCase());
        if (!pl) {
            warnings.push(`schedule entry ${i}: unknown playlist '${plName}' skipped`);
            return;
        }
        const weekdays = fppDayToWeekdays(entry.day);
        if (!weekdays) {
            warnings.push(`schedule entry ${i}: day code ${entry.day} (odd/even) not supported, skipped`);
            return;
        }
        const startDate = parseDateLocal(entry.startDate, today);
        const endDate = parseDateLocal(entry.endDate, horizon);
        const from = startDate > today ? startDate : today;
        const to = endDate < horizon ? endDate : horizon;
        if (to < from) {
            warnings.push(
                endDate < today
                    ? `schedule entry ${i}: date range entirely in the past, skipped`
                    : `schedule entry ${i}: starts beyond the ${MATERIALIZE_DAYS}-day materialization horizon, skipped — re-POST closer to ${entry.startDate}`,
            );
            return;
        }
        if (endDate > horizon) {
            warnings.push(
                `schedule entry ${i}: materialized ${MATERIALIZE_DAYS} days ahead (through ${ymd(horizon)}); re-POST the schedule to extend`,
            );
        }

        const baseId = `fpp-${crypto.randomUUID()}`;
        const daySet = new Set(weekdays);
        const fromTime = hhmm(entry.startTime, '00:00');
        const toTime = hhmm(entry.endTime, '24:00');
        const rule = {
            frequency: (daySet.size === 7 ? 'daily' : 'weekly') as 'daily' | 'weekly',
            byWeekDay: daySet.size === 7 ? undefined : weekdays,
            startDate: startDate.getTime(),
            endDate: endDate.getTime(),
            startDay: ymd(startDate),
            endDay: ymd(endDate),
        };

        for (let d = new Date(from); d <= to; d.setDate(d.getDate() + 1)) {
            if (!daySet.has(DAY_NAMES[d.getDay()])) continue;
            records.push({
                id: `${baseId}-${ymd(d)}`,
                baseScheduleId: baseId,
                scheduleType: 'main',
                playlistId: pl.id,
                title: pl.title,
                playlistTitle: pl.title,
                date: d.getTime(),
                day: ymd(d),
                fromTime,
                toTime,
                duration: 0,
                recurrence: daySet.size === 7 ? 'daily' : 'selectedDays',
                recurrenceRule: rule,
                enabled: entry.enabled !== 0,
                loop: !!entry.repeat,
                endPolicy: stopTypeToEndPolicy(entry.stopType),
            });
        }
    });
    return { records, warnings };
}

/** Collapse ScheduledPlaylist records back into FPP schedule entries — one per
 *  baseScheduleId group (standalone records become single-day entries). */
export function recordsToFppSchedule(records: ScheduledPlaylist[] | undefined): FppScheduleEntry[] {
    const groups = new Map<string, ScheduledPlaylist[]>();
    for (const r of records ?? []) {
        if (r.deleted) continue;
        const key = r.baseScheduleId ?? r.id;
        const g = groups.get(key);
        if (g) g.push(r);
        else groups.set(key, [r]);
    }
    const out: FppScheduleEntry[] = [];
    for (const group of groups.values()) {
        group.sort((a, b) => a.date - b.date);
        const first = group[0];
        const rule = first.recurrenceRule;
        const weekdays =
            rule?.frequency === 'daily'
                ? [...DAY_NAMES]
                : (rule?.byWeekDay ?? [...new Set(group.map((r) => DAY_NAMES[dayOf(r).getDay()]))]);
        out.push({
            enabled: first.enabled === false ? 0 : 1,
            playlist: first.playlistTitle || first.title,
            day: weekdaysToFppDay(weekdays),
            startTime: hhmmss(first.fromTime),
            endTime: hhmmss(first.toTime),
            startDate: ymd(dayOf(rule ? { date: rule.startDate, day: rule.startDay } : first)),
            endDate: ymd(dayOf(rule ? { date: rule.endDate, day: rule.endDay } : group[group.length - 1])),
            repeat: first.loop ? 1 : 0,
            stopType: endPolicyToStopType(first.endPolicy),
        });
    }
    return out;
}

// ---------------------------------------------------------------------------
// The live scheduler view: GET /api/fppd/schedule
// ---------------------------------------------------------------------------

/** How far ahead FPP lists scheduled items (its ScheduleDistance default). */
const SCHEDULE_DISTANCE_DAYS = 28;

/** Scheduler::GetDayTextFromDayIndex. */
function fppDayText(day: number | undefined): string {
    const named: Record<number, string> = {
        0: 'Sunday',
        1: 'Monday',
        2: 'Tuesday',
        3: 'Wednesday',
        4: 'Thursday',
        5: 'Friday',
        6: 'Saturday',
        7: 'Everyday',
        8: 'Weekdays',
        9: 'Weekends',
        10: 'Mon/Wed/Fri',
        11: 'Tues-Thurs',
        12: 'Sun-Thurs',
        13: 'Fri/Sat',
        14: 'Odd Days',
        15: 'Even Days',
    };
    if (day === undefined) return 'Error';
    if (day & 0x10000) {
        const letters = MASK_BITS.map(([name, bit]) => ((day & bit) === bit ? name[0] : '-')).join('');
        return `Mask: ${letters}`;
    }
    return named[day] ?? 'Error';
}

const STOP_TYPE_NAMES: Record<number, string> = { 0: 'Graceful', 1: 'Hard', 2: 'Graceful Loop' };

/** "YYYY-MM-DD" → 20260101, the integer form FPP reports alongside the date. */
function dateInt(date: string | undefined): number {
    return date ? Number(date.replace(/-/g, '')) : 0;
}

/** Epoch ms for a record's "HH:MM" time on its own date. */
function occurrenceTime(rec: ScheduledPlaylist, time: string): number {
    const [h, m, s] = hhmmss(time).split(':').map(Number);
    const d = dayOf(rec);
    d.setHours(h, m, s ?? 0, 0);
    return d.getTime();
}

/** FPP's item time labels: DateFormat + " @ " + TimeFormat ("Sun Sep 20 @ 06:00 PM"). */
function itemTimeStr(ms: number): string {
    const d = new Date(ms);
    const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()];
    const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
    const pad = (n: number) => String(n).padStart(2, '0');
    const h12 = d.getHours() % 12 || 12;
    return `${day} ${month} ${String(d.getDate()).padStart(2, ' ')} @ ${pad(h12)}:${pad(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
}

const dateIntOf = (ms: number): number => {
    const d = new Date(ms);
    return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
};

/**
 * GET /api/fppd/schedule: the scheduler as it is running, not the stored
 * file. `entries` are the rules (our collapsed FPP entries plus the display
 * strings FPP adds); `items` are the occurrences due within the look-ahead
 * window, as the "Start Playlist" commands FPP would run. EZPlayer stores
 * one record per occurrence, so items come straight from the records.
 */
export function buildFppdSchedule(records: ScheduledPlaylist[] | undefined, now: number): Record<string, unknown> {
    const entries = recordsToFppSchedule(records).map((e, id) => ({
        ...e,
        id,
        type: 'playlist',
        dayStr: fppDayText(e.day),
        startTimeStr: e.startTime,
        endTimeStr: e.endTime,
        startTimeOffset: 0,
        endTimeOffset: 0,
        startDateInt: dateInt(e.startDate),
        endDateInt: dateInt(e.endDate),
        startDateOffset: 0,
        endDateOffset: 0,
        repeatInterval: 0,
        stopTypeStr: STOP_TYPE_NAMES[e.stopType ?? 0] ?? 'Graceful',
    }));

    const horizon = now + SCHEDULE_DISTANCE_DAYS * 86_400_000;
    const items = (records ?? [])
        .filter((r) => !r.deleted && r.enabled !== false)
        .map((r) => ({ rec: r, start: occurrenceTime(r, r.fromTime), end: occurrenceTime(r, r.toTime) }))
        .filter(({ end, start }) => end >= now && start <= horizon)
        .sort((a, b) => a.start - b.start)
        .map(({ rec, start, end }, id) => ({
            id,
            command: 'Start Playlist',
            args: [rec.playlistTitle || rec.title, rec.loop ? 'true' : 'false', 'false'],
            priority: 0,
            multisyncCommand: false,
            multisyncHosts: '',
            startTime: Math.floor(start / 1000),
            startTimeStr: itemTimeStr(start),
            startDateInt: dateIntOf(start),
            startDateStr: String(dateIntOf(start)),
            endTime: Math.floor(end / 1000),
            endTimeStr: itemTimeStr(end),
            endDateInt: dateIntOf(end),
            endDateStr: String(dateIntOf(end)),
        }));

    return {
        Status: 'OK',
        Message: '',
        respCode: 200,
        schedule: {
            enabled: 1,
            entries,
            items,
            scheduleDistance: SCHEDULE_DISTANCE_DAYS,
            schedulesExtendBeyondDistance: (records ?? []).some(
                (r) => !r.deleted && occurrenceTime(r, r.fromTime) > horizon,
            ),
        },
    };
}
