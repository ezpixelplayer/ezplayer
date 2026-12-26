import { afterAll, describe, expect, it } from 'vitest';

import type { PlaylistRecord, ScheduledPlaylist, SequenceRecord } from '../src/types/DataTypes';
import { getScheduleDay, getScheduleTimes, PlayerRunState } from '../src/util/schedulecomp';
import { findMatchingScheduleEntry } from '../src/util/SettingsScheduleUtils';
import {
    epochFromWallTime,
    foreignTimeZone,
    forgetSystemTimeZone,
    formatDayString,
    parseDayString,
    startOfDayIn,
    wallTimeAt,
    zoneOffsetMinutes,
} from '../src/util/zonedTime';

const NY = 'America/New_York';
const LA = 'America/Los_Angeles';
const AKL = 'Pacific/Auckland';
const LON = 'Europe/London';
const ZONES = [NY, LA, AKL, LON, 'Asia/Kolkata', 'Australia/Lord_Howe', 'UTC'];

const originalTZ = process.env.TZ;
/** Make `zone` the zone this process runs in, as it would be on a machine there. */
function runIn(zone: string) {
    process.env.TZ = zone;
    forgetSystemTimeZone();
}
afterAll(() => {
    if (originalTZ === undefined) delete process.env.TZ;
    else process.env.TZ = originalTZ;
    forgetSystemTimeZone();
});

const HALF_HOUR = 30 * 60_000;
const YEAR_START = Date.UTC(2026, 0, 1);
const YEAR_END = Date.UTC(2027, 0, 1);

describe('zonedTime', () => {
    it('follows a change of the process zone', () => {
        runIn(LA);
        expect(new Date(2026, 11, 24).getTime()).toBe(Date.UTC(2026, 11, 24, 8));
        expect(foreignTimeZone(LA)).toBeUndefined();
        expect(foreignTimeZone(NY)).toBe(NY);
        expect(foreignTimeZone('Not/AZone')).toBeUndefined();
    });

    // The zone's own Date arithmetic is the reference: a browser elsewhere has to
    // get what the player gets.
    it.each(ZONES)('reads wall time in %s as a machine there does', (zone) => {
        runIn(zone);
        const native: number[][] = [];
        for (let ms = YEAR_START; ms < YEAR_END; ms += HALF_HOUR) {
            const d = new Date(ms);
            native.push([d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getDay()]);
            native[native.length - 1].push(-d.getTimezoneOffset());
        }
        runIn(zone === NY ? LA : NY);
        let i = 0;
        for (let ms = YEAR_START; ms < YEAR_END; ms += HALF_HOUR, ++i) {
            const w = wallTimeAt(ms, zone);
            const got = [w.year, w.month, w.day, w.hour, w.minute, w.weekday, zoneOffsetMinutes(ms, zone)];
            if (got.join() !== native[i].join()) expect({ ms, got }).toEqual({ ms, got: native[i] });
        }
    });

    it.each(ZONES)('turns wall time in %s into an instant as a machine there does', (zone) => {
        // Every half hour of wall time through the year, so skipped and repeated hours are included.
        const walls: [number, number, number, number][] = [];
        for (let month = 1; month <= 12; ++month) {
            for (let day = 1; day <= 31; ++day) {
                for (let half = 0; half < 52; ++half) walls.push([month, day, Math.floor(half / 2), (half % 2) * 30]);
            }
        }
        runIn(zone);
        const native = walls.map(([mo, d, h, mi]) => new Date(2026, mo - 1, d, h, mi, 0, 0).getTime());
        runIn(zone === NY ? LA : NY);
        walls.forEach(([month, day, hour, minute], i) => {
            const got = epochFromWallTime({ year: 2026, month, day, hour, minute }, zone);
            if (got !== native[i])
                expect({ month, day, hour, minute, got }).toEqual({ month, day, hour, minute, got: native[i] });
        });
    });

    it('finds the start of a day in another zone', () => {
        runIn(NY);
        // 02:00 UTC on the 25th is still the 24th in Los Angeles and already the 25th in Auckland.
        const ms = Date.UTC(2026, 11, 25, 2);
        expect(startOfDayIn(ms, LA)).toBe(Date.UTC(2026, 11, 24, 8));
        expect(startOfDayIn(ms, LA, 1)).toBe(Date.UTC(2026, 11, 25, 8));
        expect(startOfDayIn(ms, AKL)).toBe(Date.UTC(2026, 11, 24, 11));
        expect(startOfDayIn(ms)).toBe(new Date(2026, 11, 24).getTime());
    });
});

const sched = (date: number, fromTime: string, toTime: string): ScheduledPlaylist => ({
    id: 's1',
    title: 's1',
    playlistTitle: 'p1',
    playlistId: 'p1',
    date,
    fromTime,
    toTime,
    duration: 0,
});

describe('schedule times in the player zone', () => {
    it('a browser elsewhere computes what the player computes', () => {
        for (const player of [NY, LA, AKL, LON]) {
            runIn(player);
            const day = new Date(2026, 11, 24).getTime();
            const s = sched(day, '18:00', '25:30');
            const onPlayer = getScheduleTimes(s);
            expect(new Date(onPlayer.startTimeMS).getHours()).toBe(18);
            for (const browser of [NY, LA, AKL, LON]) {
                runIn(browser);
                expect(getScheduleTimes(s, player)).toEqual(onPlayer);
            }
        }
    });

    it('reads a day saved by a browser in another zone the way the player will', () => {
        // Saved as midnight of the 24th in New York; in Los Angeles that instant is still the 23rd.
        runIn(NY);
        const s = sched(new Date(2026, 11, 24).getTime(), '18:00', '22:00');
        const inLA = getScheduleTimes(s, LA);
        expect(inLA.startTimeMS).toBe(Date.UTC(2026, 11, 24, 2)); // 18:00 PST on the 23rd
        runIn(LA);
        expect(getScheduleTimes(s)).toEqual(inLA);
    });

    it('keeps the wall-clock time across a clock change', () => {
        runIn(LA);
        // Clocks go forward in New York on 8 March 2026: 25:00 is 01:00 the next morning, an hour sooner than usual.
        const s = sched(epochFromWallTime({ year: 2026, month: 3, day: 7 }, NY), '18:00', '27:30');
        const t = getScheduleTimes(s, NY);
        expect(t.startTimeMS).toBe(Date.UTC(2026, 2, 7, 23));
        expect(t.endTimeMS).toBe(Date.UTC(2026, 2, 8, 7, 30)); // 03:30 EDT
    });

    it('simulates the schedule in the player zone', () => {
        const seq: SequenceRecord = {
            id: 'q1',
            instanceId: 'q1',
            work: { length: 10, artist: 'a', title: 't' },
            files: { fseq: 'f' },
        };
        const pl: PlaylistRecord = {
            title: 'p1',
            createdAt: 0,
            tags: [],
            id: 'p1',
            items: [{ id: 'q1', sequence: 1 }],
        };
        runIn(AKL);
        const day = new Date(2026, 11, 24).getTime();
        const s = sched(day, '18:00', '19:00');
        const firstStart = (timeZone?: string) => {
            const errs: string[] = [];
            const plr = new PlayerRunState(day, timeZone);
            plr.setUpSequences([seq], [pl], [s], errs);
            expect(errs).toEqual([]);
            const logs = plr.readOutScheduleUntil(day + 86_400_000, 100);
            return logs.find((l) => l.eventType === 'Sequence Started')?.eventTime;
        };
        const onPlayer = firstStart();
        expect(onPlayer).toBe(Date.UTC(2026, 11, 24, 5)); // 18:00 NZDT
        runIn(NY);
        expect(firstStart(AKL)).toBe(onPlayer);
        expect(firstStart()).not.toBe(onPlayer);
    });
});

describe('a schedule with a named day', () => {
    it('parses only real days', () => {
        expect(parseDayString('2026-12-24')).toEqual({ year: 2026, month: 12, day: 24 });
        expect(formatDayString({ year: 2026, month: 3, day: 7 })).toBe('2026-03-07');
        for (const bad of ['2026-02-30', '2026-13-01', '2026-1-5', '2026-12-24T00:00', '', undefined, 20261224]) {
            expect(parseDayString(bad)).toBeUndefined();
        }
    });

    it('plays on the named day in any zone, whatever the epoch says', () => {
        // The epoch is New York's midnight of the 24th, which is the 23rd in Los Angeles.
        const date = Date.UTC(2026, 11, 24, 5);
        const named = { ...sched(date, '18:00', '25:00'), day: '2026-12-24' };
        for (const zone of ZONES) {
            runIn(zone);
            const t = getScheduleTimes(named);
            expect(t.startTimeMS).toBe(new Date(2026, 11, 24, 18).getTime());
            expect(t.endTimeMS).toBe(new Date(2026, 11, 25, 1).getTime());
            runIn(zone === NY ? LA : NY);
            expect(getScheduleTimes(named, zone)).toEqual(t);
        }
    });

    it('falls back to the epoch when the day is missing or malformed', () => {
        runIn(NY);
        const date = Date.UTC(2026, 11, 24, 5);
        expect(getScheduleDay({ date }, LA)).toEqual({ year: 2026, month: 12, day: 23 });
        expect(getScheduleDay({ date, day: 'Christmas Eve' }, LA)).toEqual({ year: 2026, month: 12, day: 23 });
        expect(getScheduleDay({ date }).day).toBe(24);
    });
});

describe('settings schedules in the player zone', () => {
    it('matches the day and hour on the player wall clock', () => {
        runIn(NY);
        const entries = [{ days: 'friday' as const, startTime: '17:00', endTime: '22:00' }];
        // Saturday 02:00 UTC: Friday 18:00 in Los Angeles, Friday 21:00 in New York, Saturday in Auckland.
        const now = new Date(Date.UTC(2026, 11, 26, 2));
        expect(findMatchingScheduleEntry(entries, now, LA)).toBe(entries[0]);
        expect(findMatchingScheduleEntry(entries, now)).toBe(entries[0]);
        expect(findMatchingScheduleEntry(entries, now, AKL)).toBeNull();
        // Saturday 04:00 UTC: 23:00 in New York, still 20:00 Friday in Los Angeles.
        const later = new Date(Date.UTC(2026, 11, 26, 4));
        expect(findMatchingScheduleEntry(entries, later)).toBeNull();
        expect(findMatchingScheduleEntry(entries, later, LA)).toBe(entries[0]);
    });
});
