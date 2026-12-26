import { describe, it, expect } from 'vitest';

import { PlaylistRecord, ScheduledPlaylist, SequenceRecord } from '../src/types/DataTypes';
import { PlayerRunState, RepeatGuard } from '../src/util/schedulecomp';

const seq = (id: string): SequenceRecord => ({
    id,
    instanceId: id,
    work: { length: 10, artist: id, title: id },
    files: { fseq: `f${id}` },
});
const all9 = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(seq);

const playlist = (id: string, n: number): PlaylistRecord => ({
    title: id,
    createdAt: Date.now(),
    tags: [],
    id,
    items: all9.slice(0, n).map((s, i) => ({ id: s.id, sequence: i + 1 })),
});
const plof9 = playlist('plof9', 9);
const plof2 = playlist('plof2', 2);

const schedule = (playlistId: string): ScheduledPlaylist => ({
    id: `sched-${playlistId}`,
    title: playlistId,
    playlistTitle: playlistId,
    playlistId,
    date: 0,
    fromTime: '18:00',
    toTime: '19:00',
    duration: 0,
});

const bdate = new Date(0);
bdate.setHours(0, 0, 0);
const showStart = bdate.getTime() + 18 * 3600 * 1000;

/** Runs `pl` from 18:00 with a request for `requestId` during the first song, and
 *  returns the songs started, in order. */
function startsWithRequest(pl: PlaylistRecord, spacing: number, requestId: string, until = 60_000): string[] {
    const errs: string[] = [];
    const plr = new PlayerRunState(bdate.getTime());
    plr.setUpSequences(all9, [pl], [schedule(pl.id)], errs);
    expect(errs).toEqual([]);
    plr.repeatGuard.spacing = spacing;
    const pre = plr.readOutScheduleUntil(showStart + 5_000, 100);
    plr.addInteractiveCommand({ immediate: false, startTime: showStart + 6_000, seqId: requestId, requestId: 'req' });
    const logs = [...pre, ...plr.readOutScheduleUntil(showStart + until, 200)];
    return logs.filter((l) => l.eventType === 'Sequence Started').map((l) => l.sequenceId!);
}

describe('RepeatGuard', () => {
    it('counts songs since a start', () => {
        const g = new RepeatGuard();
        g.noteStart('a', false, 0);
        g.noteStart('b', false, 0);
        g.noteStart('c', false, 0);
        expect(g.songsSince('c', 0)).toBe(0);
        expect(g.songsSince('a', 0)).toBe(2);
        expect(g.songsSince('z', 0)).toBeUndefined();
    });

    it('forgets a start once it is too old, however few songs have started since', () => {
        const g = new RepeatGuard();
        g.spacing = 10;
        g.noteStart('a', false, 0);
        g.noteStart('b', false, 1000);
        const max = RepeatGuard.DEFAULT_MAX_AGE_MS;
        expect(g.songsSince('a', max)).toBe(1);
        expect(g.songsSince('a', max + 1)).toBeUndefined();
        // 'b' started a second later, so it is still recent
        expect(g.songsSince('b', max + 1)).toBe(0);
        expect(g.playlistShouldSkip('b', 9, max + 1)).toBe(true);
        expect(g.playlistShouldSkip('b', 9, max + 1001)).toBe(false);
    });

    it('uses the age it is set to, and carries it into a clone', () => {
        const g = new RepeatGuard();
        g.maxAgeMs = 3600_000;
        g.noteStart('a', false, 0);
        expect(g.songsSince('a', 3600_000)).toBe(0);
        expect(g.songsSince('a', 3600_001)).toBeUndefined();
        expect(g.clone().songsSince('a', 3600_001)).toBeUndefined();
    });

    it('holds the playlist spacing to 40% of its distinct songs', () => {
        const g = new RepeatGuard();
        g.spacing = 10;
        g.noteStart('a', false, 0);
        g.noteStart('b', false, 0);
        g.noteStart('c', false, 0);
        // 9 songs -> 3: 'a' (2 since) is skipped
        expect(g.playlistShouldSkip('a', 9, 0)).toBe(true);
        // 5 songs -> 2: 'a' (2 since) may play
        expect(g.playlistShouldSkip('a', 5, 0)).toBe(false);
        expect(g.playlistShouldSkip('b', 5, 0)).toBe(true);
        // 2 songs -> 0: never skip
        expect(g.playlistShouldSkip('c', 2, 0)).toBe(false);
    });

    it('lets a scheduled repeat of a scheduled start through', () => {
        const g = new RepeatGuard();
        g.spacing = 3;
        g.noteStart('a', true, 0);
        g.noteStart('b', false, 0);
        g.noteStart('a', false, 0);
        g.noteStart('c', true, 0);
        // 'c' last started from a schedule; 'a' last from a request.
        expect(g.playlistShouldSkip('c', 9, 0)).toBe(false);
        expect(g.playlistShouldSkip('a', 9, 0)).toBe(true);
    });
});

describe('playlist repeat skip', () => {
    it('passes over a song a request just played', () => {
        // 1, request 3, then the playlist resumes at 2 and would play 3 one song later.
        expect(startsWithRequest(plof9, 3, '3')).toEqual(['1', '3', '2', '4', '5', '6']);
    });

    it('plays the song again when the guard is off', () => {
        expect(startsWithRequest(plof9, 0, '3')).toEqual(['1', '3', '2', '3', '4', '5']);
    });

    it('lets the song play once enough others have started', () => {
        // Spacing 1: one other song (2) has started since 3, so 3 plays.
        expect(startsWithRequest(plof9, 1, '3')).toEqual(['1', '3', '2', '3', '4', '5']);
    });

    it('never skips in a playlist too short for the spacing', () => {
        expect(startsWithRequest(plof2, 5, '2', 40_000)).toEqual(['1', '2', '2']);
    });

    it('keeps a repeat the playlist itself lists', () => {
        const repeats: PlaylistRecord = {
            ...plof9,
            id: 'repeats',
            title: 'repeats',
            items: ['1', '2', '1', '3', '4', '5', '6', '7', '8'].map((id, i) => ({ id, sequence: i + 1 })),
        };
        expect(startsWithRequest(repeats, 3, '9')).toEqual(['1', '9', '2', '1', '3', '4']);
    });

    it('plays the song again the next day', () => {
        const errs: string[] = [];
        const plr = new PlayerRunState(bdate.getTime());
        plr.setUpSequences(all9, [plof9], [schedule(plof9.id)], errs);
        expect(errs).toEqual([]);
        plr.repeatGuard.spacing = 3;
        // Last night closed with a request for song 1.
        plr.repeatGuard.noteStart('1', false, showStart - 20 * 3600 * 1000);
        const logs = plr.readOutScheduleUntil(showStart + 25_000, 100);
        const starts = logs.filter((l) => l.eventType === 'Sequence Started').map((l) => l.sequenceId!);
        expect(starts).toEqual(['1', '2', '3']);
        // The same request a minute before the show does hold song 1 back.
        const plr2 = new PlayerRunState(bdate.getTime());
        plr2.setUpSequences(all9, [plof9], [schedule(plof9.id)], errs);
        plr2.repeatGuard.spacing = 3;
        plr2.repeatGuard.noteStart('1', false, showStart - 60_000);
        const logs2 = plr2.readOutScheduleUntil(showStart + 25_000, 100);
        expect(logs2.filter((l) => l.eventType === 'Sequence Started').map((l) => l.sequenceId!)[0]).toBe('2');
    });

    it('predicts the skip without touching the live history', () => {
        const errs: string[] = [];
        const plr = new PlayerRunState(bdate.getTime());
        plr.setUpSequences(all9, [plof9], [schedule(plof9.id)], errs);
        plr.repeatGuard.spacing = 3;
        plr.readOutScheduleUntil(showStart + 5_000, 100);
        plr.addInteractiveCommand({ immediate: false, startTime: showStart + 6_000, seqId: '3', requestId: 'req' });
        const before = [...plr.repeatGuard.recent];
        const predicted = plr.predictUpcoming(60_000, 4).map((p) => p.sequence_id);
        expect(predicted).toEqual(['3', '2', '4', '5']);
        expect(plr.repeatGuard.recent).toEqual(before);
    });
});
