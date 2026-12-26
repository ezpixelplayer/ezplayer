import { afterAll, describe, expect, it } from 'vitest';
import type { ScheduledPlaylist } from '@ezplayer/ezplayer-core';
import { getScheduleTimes } from '@ezplayer/ezplayer-core';
import {
    combineDateAndTime,
    epochFromPlayerWallDate,
    playerWallDate,
    playerZoneSuffix,
    ruleEndDay,
    scheduleDateOfDay,
    scheduleDay,
    scheduleDayFields,
} from './playerZone';
import { buildMoveOrCopySchedule, findScheduleConflicts } from './scheduleDragDrop';
import { generateDailyOccurrences } from './scheduleRecurrence';

// The browser sits in New York for the whole file; the player is elsewhere.
const originalTZ = process.env.TZ;
process.env.TZ = 'America/New_York';
afterAll(() => {
    if (originalTZ === undefined) delete process.env.TZ;
    else process.env.TZ = originalTZ;
});

const LA = 'America/Los_Angeles';
const AKL = 'Pacific/Auckland';

const base: ScheduledPlaylist = {
    id: 's1',
    title: 's1',
    playlistTitle: 'p1',
    playlistId: 'p1',
    date: 0,
    fromTime: '18:00',
    toTime: '22:00',
    duration: 0,
};

describe('playerZone', () => {
    it('is the identity when the player shares the browser zone', () => {
        const ms = Date.UTC(2026, 11, 25, 2, 30, 15, 250);
        expect(playerWallDate(ms).getTime()).toBe(ms);
        expect(epochFromPlayerWallDate(new Date(ms))).toBe(ms);
        const day = new Date(2026, 11, 24);
        expect(scheduleDateOfDay(day)).toBe(day.getTime());
        expect(scheduleDay({ date: day.getTime() }).getTime()).toBe(day.getTime());
    });

    it('shows the player wall clock in a wall date, and back', () => {
        const ms = Date.UTC(2026, 11, 25, 2, 30, 15, 250); // 18:30 on the 24th in Los Angeles
        const wall = playerWallDate(ms, LA);
        expect([wall.getDate(), wall.getHours(), wall.getMinutes(), wall.getSeconds(), wall.getMilliseconds()]).toEqual(
            [24, 18, 30, 15, 250],
        );
        expect(epochFromPlayerWallDate(wall, LA)).toBe(ms);
        expect(playerWallDate(ms, AKL).getDate()).toBe(25);
    });

    it('stores a picked day as the player midnight and reads it back as that day', () => {
        const picked = new Date(2026, 11, 24); // the calendar cell the user clicked
        for (const zone of [LA, AKL]) {
            const date = scheduleDateOfDay(picked, zone);
            expect(scheduleDay({ date }, zone).getTime()).toBe(picked.getTime());
            const times = getScheduleTimes({ ...base, date }, zone);
            const start = playerWallDate(times.startTimeMS, zone);
            expect([start.getDate(), start.getHours()]).toEqual([24, 18]);
        }
        expect(scheduleDateOfDay(picked, LA)).toBe(Date.UTC(2026, 11, 24, 8));
        expect(scheduleDateOfDay(picked, AKL)).toBe(Date.UTC(2026, 11, 23, 11));
    });

    it('places a day saved in the browser zone where the player will play it', () => {
        // Saved the old way, as the browser's midnight of the 24th; for Los Angeles that is still the 23rd.
        const legacy = new Date(2026, 11, 24).getTime();
        expect(scheduleDay({ date: legacy }, LA).getDate()).toBe(23);
        expect(scheduleDay({ date: legacy }, AKL).getDate()).toBe(24);
    });

    it('reads a named day as that day wherever it was saved', () => {
        const picked = new Date(2026, 11, 24);
        // Saved with no player zone known: the epoch is the browser's midnight, the day is still named.
        const saved = { ...base, ...scheduleDayFields(picked) };
        expect(saved).toMatchObject({ day: '2026-12-24', date: picked.getTime() });
        for (const zone of [undefined, LA, AKL]) {
            expect(scheduleDay(saved, zone).getTime()).toBe(picked.getTime());
            const start = playerWallDate(getScheduleTimes(saved, zone).startTimeMS, zone);
            expect([start.getDate(), start.getHours()]).toEqual([24, 18]);
        }
    });

    it('names the zone only when it is not the browser zone', () => {
        const winter = Date.UTC(2026, 11, 25, 2);
        expect(playerZoneSuffix(winter)).toBe('');
        expect(playerZoneSuffix(winter, LA)).toBe(' PST');
        expect(playerZoneSuffix(Date.UTC(2026, 6, 4), LA)).toBe(' PDT');
    });

    it('combines a wall day and a time on the player clock', () => {
        const day = new Date(2026, 11, 24, 15, 0);
        expect(combineDateAndTime(day, '18:00', LA)).toBe(Date.UTC(2026, 11, 25, 2));
        expect(combineDateAndTime(day, '25:30', LA)).toBe(Date.UTC(2026, 11, 25, 9, 30));
        expect(combineDateAndTime(day, '18:00')).toBe(new Date(2026, 11, 24, 18).getTime());
    });
});

describe('calendar edits in the player zone', () => {
    it('generates a repeating series on the picked days', () => {
        const series = generateDailyOccurrences(new Date(2026, 11, 24), new Date(2026, 11, 26), { ...base }, AKL);
        expect(series.map((s) => scheduleDay(s, AKL).getDate())).toEqual([24, 25, 26]);
        expect(series.map((s) => s.day)).toEqual(['2026-12-24', '2026-12-25', '2026-12-26']);
        expect(series.map((s) => s.id)).toEqual(['s1-2026-12-24', 's1-2026-12-25', 's1-2026-12-26']);
        expect(ruleEndDay(series[0].recurrenceRule!, AKL).getDate()).toBe(26);
        expect(series[0].recurrenceRule).toMatchObject({ startDay: '2026-12-24', endDay: '2026-12-26' });
    });

    it('moves a schedule to the dropped day', () => {
        const moved = buildMoveOrCopySchedule({ ...base }, new Date(2026, 11, 27), 'move', LA);
        expect(moved.date).toBe(Date.UTC(2026, 11, 27, 8));
        expect(moved.day).toBe('2026-12-27');
        const again = buildMoveOrCopySchedule(moved, new Date(2026, 11, 29), 'copy', LA);
        expect([again.day, scheduleDay(again, LA).getDate()]).toEqual(['2026-12-29', 29]);
    });

    it('finds conflicts among schedules on the same player day', () => {
        const date = scheduleDateOfDay(new Date(2026, 11, 24), AKL);
        const existing = { ...base, id: 'e1', title: 'existing', date };
        const candidate = { ...base, id: 'c1', date, fromTime: '21:00', toTime: '23:00' };
        expect(findScheduleConflicts([candidate], [existing], new Set(), AKL)).toEqual(['existing (18:00 - 22:00)']);
        const nextDay = { ...candidate, date: scheduleDateOfDay(new Date(2026, 11, 25), AKL) };
        expect(findScheduleConflicts([nextDay], [existing], new Set(), AKL)).toEqual([]);
    });
});
