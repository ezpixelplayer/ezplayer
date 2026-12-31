import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { FseqV2Writer, type FseqRange } from '@ezplayer/epp';
import { resolveFfmpegBinary } from './derived-audio.js';
import { checkSongFiles, getAudioDurationSecs, parseFfmpegDuration } from './song-checks.js';

// Runs the real ffmpeg binary (no mocks), as derived-audio.test.ts does.

const execFileAsync = promisify(execFile);

let dir: string;

async function sine(name: string, secs: number): Promise<string> {
    const dest = path.join(dir, name);
    await execFileAsync(
        resolveFfmpegBinary(),
        [
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            '-f',
            'lavfi',
            '-i',
            `sine=frequency=440:sample_rate=8000:duration=${secs}`,
            dest,
        ],
        { windowsHide: true },
    );
    return dest;
}

/** A 20 fps FSEQ of the given length; dense unless ranges are given. */
function fseq(name: string, secs: number, shape: { channelCount?: number; ranges?: FseqRange[] }): string {
    const dest = path.join(dir, name);
    const numFrames = secs * 20;
    const w = new FseqV2Writer(dest, { numFrames, stepTimeMs: 50, compression: 'none', ...shape });
    const frame = new Uint8Array(w.stride);
    for (let i = 0; i < numFrames; ++i) w.addFrame(frame);
    w.close();
    return dest;
}

beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ezplayer-song-checks-'));
});

afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
});

describe('parseFfmpegDuration', () => {
    it('reads the banner duration', () => {
        expect(parseFfmpegDuration('  Duration: 00:03:05.04, start: 0.000000, bitrate: 128 kb/s')).toBeCloseTo(185.04);
    });
    it('is unknown when ffmpeg could not tell', () => {
        expect(parseFfmpegDuration('  Duration: N/A, bitrate: N/A')).toBeUndefined();
        expect(parseFfmpegDuration('')).toBeUndefined();
    });
});

describe('getAudioDurationSecs', () => {
    it('measures a real file', async () => {
        expect(await getAudioDurationSecs(await sine('two.wav', 2))).toBeCloseTo(2, 1);
    });
    it('is unknown for a missing file', async () => {
        expect(await getAudioDurationSecs(path.join(dir, 'missing.mp3'))).toBeUndefined();
        expect(await getAudioDurationSecs(undefined)).toBeUndefined();
    });
});

describe('checkSongFiles', () => {
    it('passes a song that matches the layout and its audio', async () => {
        const f = fseq('ok.fseq', 10, { channelCount: 300 });
        expect(await checkSongFiles({ fseq: f, audio: await sine('ten.wav', 10) }, { layoutChannels: 300 })).toEqual(
            [],
        );
    });
    it('warns when the channel count differs from the layout', async () => {
        const f = fseq('other-layout.fseq', 1, { channelCount: 300 });
        const w = await checkSongFiles({ fseq: f }, { layoutChannels: 450 });
        expect(w.map((x) => x.kind)).toEqual(['channels']);
    });
    it('accepts a sparse file inside the layout and warns past its end', async () => {
        const f = fseq('sparse.fseq', 1, {
            ranges: [
                { startch: 0, chcount: 30 },
                { startch: 270, chcount: 30 },
            ],
        });
        expect(await checkSongFiles({ fseq: f }, { layoutChannels: 300 })).toEqual([]);
        expect((await checkSongFiles({ fseq: f }, { layoutChannels: 299 })).map((x) => x.kind)).toEqual(['channels']);
    });
    it('warns when the audio is much longer than the sequence', async () => {
        const f = fseq('short.fseq', 2, { channelCount: 300 });
        const w = await checkSongFiles({ fseq: f, audio: await sine('long.wav', 12) }, { layoutChannels: 300 });
        expect(w.map((x) => x.kind)).toEqual(['duration']);
    });
    it('says nothing without a layout, audio, or a readable fseq', async () => {
        const f = fseq('alone.fseq', 1, { channelCount: 300 });
        expect(await checkSongFiles({ fseq: f })).toEqual([]);
        expect(await checkSongFiles({ fseq: path.join(dir, 'missing.fseq') }, { layoutChannels: 300 })).toEqual([]);
        expect(await checkSongFiles({})).toEqual([]);
    });
});
