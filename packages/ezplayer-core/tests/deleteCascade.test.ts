import { describe, expect, it } from 'vitest';
import type { PlaylistRecord, ScheduledPlaylist } from '../src/types/DataTypes';
import { cascadePlaylistDeletes, cascadeSequenceDeletes } from '../src/util/deleteCascade';

const playlist = (id: string, ids: string[], extra: Partial<PlaylistRecord> = {}): PlaylistRecord =>
    ({
        id,
        title: id,
        items: ids.map((s, n) => ({ id: s, sequence: n + 1 })),
        updatedAt: 1,
        ...extra,
    }) as PlaylistRecord;

const schedule = (id: string, extra: Partial<ScheduledPlaylist> = {}): ScheduledPlaylist =>
    ({
        id,
        playlistId: 'main',
        title: id,
        date: 0,
        fromTime: '18:00',
        toTime: '22:00',
        playlistTitle: 'main',
        duration: 240,
        updatedAt: 1,
        ...extra,
    }) as ScheduledPlaylist;

describe('cascadeSequenceDeletes', () => {
    it('takes the song out of every playlist that has it and renumbers the rest', () => {
        const out = cascadeSequenceDeletes(
            new Set(['b']),
            [playlist('p1', ['a', 'b', 'c']), playlist('p2', ['a', 'c']), playlist('p3', ['b'], { deleted: true })],
            [],
            500,
        );
        expect(out.playlists).toEqual([
            {
                ...playlist('p1', ['a', 'c']),
                updatedAt: 500,
            },
        ]);
        expect(out.playlists[0].items).toEqual([
            { id: 'a', sequence: 1 },
            { id: 'c', sequence: 2 },
        ]);
        expect(out.schedules).toEqual([]);
    });

    it('drops an intro, outro or interstitial that was the song, and leaves other schedules alone', () => {
        const out = cascadeSequenceDeletes(
            new Set(['x']),
            [],
            [
                schedule('s1', { preSequenceId: 'x', interstitialSequenceId: 'x', postSequenceId: 'y' }),
                schedule('s2', { preSequenceId: 'y' }),
            ],
            500,
        );
        expect(out.schedules).toEqual([{ ...schedule('s1', { postSequenceId: 'y' }), updatedAt: 500 }]);
        expect('preSequenceId' in out.schedules[0]).toBe(false);
    });

    it('does nothing for an empty set', () => {
        expect(cascadeSequenceDeletes(new Set(), [playlist('p', ['a'])], [schedule('s')])).toEqual({
            playlists: [],
            schedules: [],
        });
    });
});

describe('cascadePlaylistDeletes', () => {
    it('deletes the schedules built on the playlist and unhooks it as intro, outro or interstitial', () => {
        const out = cascadePlaylistDeletes(
            new Set(['gone']),
            [
                schedule('s1', { playlistId: 'gone' }),
                schedule('s2', { prePlaylistId: 'gone', postPlaylistId: 'keep' }),
                schedule('s3', { interstitialPlaylistId: 'gone' }),
                schedule('s4'),
                schedule('s5', { playlistId: 'gone', deleted: true }),
            ],
            500,
        );
        expect(out.map((s) => [s.id, s.deleted ?? false])).toEqual([
            ['s1', true],
            ['s2', false],
            ['s3', false],
        ]);
        expect(out[1]).toEqual({ ...schedule('s2', { postPlaylistId: 'keep' }), updatedAt: 500 });
        expect('interstitialPlaylistId' in out[2]).toBe(false);
    });
});
