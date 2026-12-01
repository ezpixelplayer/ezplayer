import { describe, expect, it } from 'vitest';

import type { PlaylistRecord, ScheduledPlaylist, SequenceRecord } from '../src/types/DataTypes';
import { bakeCardSchedule, type CardScheduleInput } from '../src/util/cardSchedule';
import { createShuffleList, seqsToMap } from '../src/util/schedulecomp';

const seq = (id: string, lengthS = 180, extra: Partial<SequenceRecord> = {}): SequenceRecord => ({
    id,
    instanceId: id,
    work: { length: lengthS, artist: id, title: id },
    files: { fseq: `C:\\show\\${id}.fseq` },
    ...extra,
});

const playlist = (id: string, ids: string[], extra: Partial<PlaylistRecord> = {}): PlaylistRecord => ({
    title: id,
    createdAt: 0,
    tags: [],
    id,
    items: ids.map((sid, i) => ({ id: sid, sequence: i + 1 })),
    ...extra,
});

/** Monday 7 December 2026, local time. */
const MONDAY = new Date(2026, 11, 7);
const NOON = new Date(2026, 11, 7, 12).getTime();
const dayMs = (offset: number) => {
    const d = new Date(MONDAY);
    d.setDate(d.getDate() + offset);
    return d.getTime();
};

/** One dated occurrence per day, the way the scheduler UI materializes a repeating schedule. */
function occurrences(
    base: Omit<ScheduledPlaylist, 'id' | 'date' | 'title' | 'playlistTitle' | 'duration'> & { title?: string },
    days: number[],
): ScheduledPlaylist[] {
    return days.map((d) => ({
        id: `${base.playlistId}-${d}`,
        baseScheduleId: base.playlistId,
        title: base.title ?? base.playlistId,
        playlistTitle: base.title ?? base.playlistId,
        duration: 0,
        date: dayMs(d),
        ...base,
    }));
}

const TWO_WEEKS = [...Array(14).keys()];

const SONGS = [seq('Carol', 180), seq('Bells', 240), seq('Intro', 30), seq('Outro', 20)];
const MAIN = playlist('Main', ['Carol', 'Bells']);

function input(over: Partial<CardScheduleInput>): CardScheduleInput {
    return {
        mode: 'show',
        sequences: SONGS,
        playlists: [MAIN],
        schedule: [],
        now: NOON,
        playlistName: 'EZPlayer',
        ...over,
    };
}

describe('bakeCardSchedule, all day', () => {
    it('plays every playable sequence in name order, all day, every day', () => {
        const baked = bakeCardSchedule(
            input({
                mode: 'always',
                sequences: [...SONGS, seq('Gone', 100, { deleted: true }), seq('Unrendered', 100, { files: {} })],
            }),
        );
        expect(baked.playlists).toEqual([
            {
                name: 'EZPlayer',
                items: [
                    { sequence: 'Bells.fseq' },
                    { sequence: 'Carol.fseq' },
                    { sequence: 'Intro.fseq' },
                    { sequence: 'Outro.fseq' },
                ],
            },
        ]);
        expect(baked.days).toHaveLength(7);
        for (const day of baked.days) {
            expect(day).toEqual([{ start: '00:00', end: '23:59', playlist: 'EZPlayer', loop: true }]);
        }
        expect(baked.warnings).toEqual([]);
    });
});

describe('bakeCardSchedule, the show schedule', () => {
    it('gives each weekday the window the schedule has, looping the playlist', () => {
        const baked = bakeCardSchedule(
            input({
                schedule: occurrences(
                    { playlistId: 'Main', fromTime: '17:30', toTime: '22:00', loop: true },
                    TWO_WEEKS,
                ),
            }),
        );
        expect(baked.playlists).toEqual([
            { name: 'Main', items: [{ sequence: 'Carol.fseq' }, { sequence: 'Bells.fseq' }] },
        ]);
        for (const day of baked.days) {
            expect(day).toEqual([{ start: '17:30', end: '22:00', playlist: 'Main', loop: true }]);
        }
        expect(baked.warnings).toEqual([]);
        expect(baked.from).toBe(dayMs(0));
        expect(baked.to).toBe(dayMs(7));
    });

    it('splits a window that runs past midnight across the two day files', () => {
        const baked = bakeCardSchedule(
            input({
                schedule: occurrences({ playlistId: 'Main', fromTime: '22:00', toTime: '25:00', loop: true }, [
                    -1,
                    ...TWO_WEEKS,
                ]),
            }),
        );
        // Tuesday is day 2 on the card (Sunday first); its first hour is Monday's show.
        expect(baked.days[2]).toEqual([
            { start: '00:00', end: '01:00', playlist: 'Main', loop: true },
            { start: '22:00', end: '23:59', playlist: 'Main', loop: true },
        ]);
        expect(baked.warnings).toEqual(['"Main" runs past midnight; the card starts its list again at 00:00.']);
    });

    it('lets a higher priority cut a window in two', () => {
        const special = playlist('Special', ['Bells']);
        const baked = bakeCardSchedule(
            input({
                playlists: [MAIN, special],
                schedule: [
                    ...occurrences({ playlistId: 'Main', fromTime: '17:00', toTime: '22:00', loop: true }, TWO_WEEKS),
                    ...occurrences(
                        { playlistId: 'Special', fromTime: '19:00', toTime: '20:00', loop: true, priority: 'high' },
                        TWO_WEEKS,
                    ),
                ],
            }),
        );
        expect(baked.days[1]).toEqual([
            { start: '17:00', end: '19:00', playlist: 'Main', loop: true },
            { start: '19:00', end: '20:00', playlist: 'Special', loop: true },
            { start: '20:00', end: '22:00', playlist: 'Main', loop: true },
        ]);
        expect(baked.warnings).toEqual([
            '"Main" is interrupted by another schedule; the card starts its list again afterwards.',
        ]);
    });

    it('at equal priority the schedule already playing keeps the slot', () => {
        const special = playlist('Special', ['Bells']);
        const baked = bakeCardSchedule(
            input({
                playlists: [MAIN, special],
                schedule: [
                    ...occurrences({ playlistId: 'Main', fromTime: '17:00', toTime: '22:00', loop: true }, TWO_WEEKS),
                    ...occurrences(
                        { playlistId: 'Special', fromTime: '19:00', toTime: '23:00', loop: true },
                        TWO_WEEKS,
                    ),
                ],
            }),
        );
        expect(baked.days[1]).toEqual([
            { start: '17:00', end: '22:00', playlist: 'Main', loop: true },
            { start: '22:00', end: '23:00', playlist: 'Special', loop: true },
        ]);
    });

    it('lays a shuffle out in the order the player would pick, played once', () => {
        const sched = occurrences({ playlistId: 'Main', fromTime: '18:00', toTime: '19:00', shuffle: true }, TWO_WEEKS);
        const baked = bakeCardSchedule(input({ schedule: sched }));
        const monday = sched[0];
        const start = new Date(2026, 11, 7, 18).getTime();
        const expected = createShuffleList(MAIN, start, 3600_000, seqsToMap(SONGS, []));
        const list = baked.playlists.find((p) => p.name === baked.days[1][0].playlist)!;
        expect(list.items.map((i) => i.sequence)).toEqual(expected.map((id) => `${id}.fseq`));
        expect(baked.days[1][0].loop).toBe(false);
        expect(monday.shuffle).toBe(true);
    });

    it('turns "start every" into one pass per slot with the wait as the last gap', () => {
        const baked = bakeCardSchedule(
            input({
                playlists: [playlist('Short', ['Intro', 'Outro'])],
                schedule: occurrences(
                    { playlistId: 'Short', fromTime: '18:00', toTime: '19:00', loop: true, startEveryMinutes: 15 },
                    TWO_WEEKS,
                ),
            }),
        );
        const list = baked.playlists[0];
        // Four slots in the hour; a pass is 50 s, so each waits 850 s for the next slot.
        expect(list.items).toEqual([
            { sequence: 'Intro.fseq' },
            { sequence: 'Outro.fseq', gapSeconds: 850 },
            { sequence: 'Intro.fseq' },
            { sequence: 'Outro.fseq', gapSeconds: 850 },
            { sequence: 'Intro.fseq' },
            { sequence: 'Outro.fseq', gapSeconds: 850 },
            { sequence: 'Intro.fseq' },
            { sequence: 'Outro.fseq' },
        ]);
        expect(baked.days[1][0].loop).toBe(false);
    });

    it('puts the intro and outro round the main list and says they repeat', () => {
        const baked = bakeCardSchedule(
            input({
                schedule: occurrences(
                    {
                        playlistId: 'Main',
                        fromTime: '18:00',
                        toTime: '19:00',
                        loop: true,
                        preSequenceId: 'Intro',
                        postSequenceId: 'Outro',
                    },
                    TWO_WEEKS,
                ),
            }),
        );
        expect(baked.playlists[0].items.map((i) => i.sequence)).toEqual([
            'Intro.fseq',
            'Carol.fseq',
            'Bells.fseq',
            'Outro.fseq',
        ]);
        expect(baked.warnings).toEqual([
            '"Main" repeats, and the card plays its intro and outro on every pass, not once.',
        ]);
    });

    it('carries lead and trail time as the gap between items', () => {
        const baked = bakeCardSchedule(
            input({
                sequences: [
                    seq('Carol', 180, { settings: { trail_time: 3 } }),
                    seq('Bells', 240, { settings: { lead_time: 2 } }),
                ],
                schedule: occurrences(
                    { playlistId: 'Main', fromTime: '18:00', toTime: '19:00', loop: true },
                    TWO_WEEKS,
                ),
            }),
        );
        expect(baked.playlists[0].items).toEqual([
            { sequence: 'Carol.fseq', gapSeconds: 5 },
            { sequence: 'Bells.fseq' },
        ]);
    });

    it('skips what the card cannot follow and says so once', () => {
        const baked = bakeCardSchedule(
            input({
                schedule: [
                    ...occurrences({ playlistId: 'Main', fromTime: '18:00', toTime: '19:00', loop: true }, [0, 1, 2]),
                    ...occurrences(
                        { playlistId: 'Main', fromTime: '10:00', toTime: '11:00', enabled: false },
                        TWO_WEEKS,
                    ),
                    ...occurrences(
                        { playlistId: 'Main', fromTime: '00:00', toTime: '24:00', scheduleType: 'background' },
                        TWO_WEEKS,
                    ),
                    ...occurrences({ playlistId: 'Nowhere', fromTime: '12:00', toTime: '13:00' }, TWO_WEEKS),
                ],
            }),
        );
        expect(baked.days.map((d) => d.length)).toEqual([0, 1, 1, 1, 0, 0, 0]);
        expect(baked.warnings).toEqual([
            'Background schedules are not played by the card; it is dark between its windows.',
            '"Nowhere" names a playlist that is missing or suspended, so it was left out.',
            `The schedule changes after Sunday ${new Date(dayMs(6)).toLocaleDateString()}; send it again before then.`,
        ]);
    });

    it('reports an empty week rather than writing a schedule that plays nothing', () => {
        const baked = bakeCardSchedule(input({ schedule: [] }));
        expect(baked.days.every((d) => d.length === 0)).toBe(true);
        expect(baked.warnings).toEqual(['Nothing is scheduled in the next seven days, so the card will play nothing.']);
    });

    it('keeps playlist names short, plain and distinct', () => {
        const a = playlist('A very long playlist title indeed', ['Carol']);
        const b = playlist('A very long playlist title, too', ['Bells']);
        const baked = bakeCardSchedule(
            input({
                playlists: [a, b],
                schedule: [
                    ...occurrences({ playlistId: a.id, title: a.title, fromTime: '17:00', toTime: '18:00' }, TWO_WEEKS),
                    ...occurrences({ playlistId: b.id, title: b.title, fromTime: '18:00', toTime: '19:00' }, TWO_WEEKS),
                ],
            }),
        );
        expect(baked.playlists.map((p) => p.name)).toEqual(['A_very_long_play', 'A_very_long_pl_2']);
        expect(baked.playlists.every((p) => p.name.length <= 16)).toBe(true);
    });
});
