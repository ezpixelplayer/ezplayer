import { describe, expect, it } from 'vitest';
import { dedupePlaylistSongs } from './playlistSongs';

describe('dedupePlaylistSongs', () => {
    it('keeps the first row of each sequence in place and drops the rest', () => {
        const rows = [
            { id: 'a', instanceId: 'a1' },
            { id: 'b', instanceId: 'b1' },
            { id: 'a', instanceId: 'a2' },
            { id: 'c', instanceId: 'c1' },
            { id: 'b', instanceId: 'b2' },
            { id: 'a', instanceId: 'a3' },
        ];
        const out = dedupePlaylistSongs(rows);
        expect(out.songs.map((r) => r.instanceId)).toEqual(['a1', 'b1', 'c1']);
        expect(out.removed).toBe(3);
    });

    it('leaves a playlist without repeats alone', () => {
        const rows = [{ id: 'a' }, { id: 'b' }];
        const out = dedupePlaylistSongs(rows);
        expect(out.songs).toEqual(rows);
        expect(out.removed).toBe(0);
    });
});
