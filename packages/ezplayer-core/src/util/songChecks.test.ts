import { describe, expect, it } from 'vitest';
import { checkSong, checkSongChannels, checkSongDuration, fseqChannelExtent } from './songChecks';

describe('fseqChannelExtent', () => {
    it('uses the channel count of a dense file, ignoring the reader-filled range', () => {
        expect(
            fseqChannelExtent({ channels: 300, nsparseranges: 0, chranges: [{ startch: 1, chcount: 300 }] }),
        ).toEqual({
            channels: 300,
            sparse: false,
        });
    });
    it('uses the 0-based end of the last sparse range', () => {
        const h = {
            channels: 150,
            nsparseranges: 2,
            chranges: [
                { startch: 0, chcount: 100 },
                { startch: 250, chcount: 50 },
            ],
        };
        expect(fseqChannelExtent(h)).toEqual({ channels: 300, sparse: true });
    });
    it('is unknown for an empty header', () => {
        expect(fseqChannelExtent({ channels: 0 })).toBeUndefined();
    });
});

describe('checkSongChannels', () => {
    it('accepts a dense file that spans the layout', () => {
        expect(checkSongChannels({ channels: 300, sparse: false }, 300)).toBeUndefined();
    });
    it('warns when a dense file differs either way', () => {
        expect(checkSongChannels({ channels: 299, sparse: false }, 300)?.kind).toBe('channels');
        expect(checkSongChannels({ channels: 400, sparse: false }, 300)?.kind).toBe('channels');
    });
    it('accepts a sparse file inside the layout and warns past its end', () => {
        expect(checkSongChannels({ channels: 120, sparse: true }, 300)).toBeUndefined();
        expect(checkSongChannels({ channels: 300, sparse: true }, 300)).toBeUndefined();
        expect(checkSongChannels({ channels: 301, sparse: true }, 300)?.kind).toBe('channels');
    });
    it('says nothing when either side is unknown', () => {
        expect(checkSongChannels(undefined, 300)).toBeUndefined();
        expect(checkSongChannels({ channels: 300, sparse: false }, undefined)).toBeUndefined();
        expect(checkSongChannels({ channels: 300, sparse: false }, 0)).toBeUndefined();
    });
});

describe('checkSongDuration', () => {
    it('tolerates small differences', () => {
        expect(checkSongDuration(180, 182.9)).toBeUndefined();
        expect(checkSongDuration(600, 590)).toBeUndefined();
    });
    it('warns on a significant difference, with both lengths', () => {
        const w = checkSongDuration(185.04, 240);
        expect(w?.kind).toBe('duration');
        expect(w?.message).toContain('3:05.0');
        expect(w?.message).toContain('4:00.0');
    });
    it('says nothing when either length is unknown', () => {
        expect(checkSongDuration(undefined, 200)).toBeUndefined();
        expect(checkSongDuration(200, 0)).toBeUndefined();
    });
});

describe('checkSong', () => {
    it('collects both warnings', () => {
        const w = checkSong({ fseq: { channels: 10, sparse: false }, layoutChannels: 20, audioSecs: 60, seqSecs: 120 });
        expect(w.map((x) => x.kind)).toEqual(['channels', 'duration']);
    });
    it('is empty when nothing is known', () => {
        expect(checkSong({})).toEqual([]);
    });
});
