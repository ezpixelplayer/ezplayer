import { describe, expect, it } from 'vitest';
import type { AudioChunkReadResult } from '@ezplayer/ezplayer-core';
import { AudioAnalyzer, BAND_COUNT, BLOCK } from './audio-analysis';

const RATE = 48000;

function chunk(
    seq: number,
    playAt: number,
    gen: (i: number) => number,
    frames = 4800,
    incarnation = 1,
): AudioChunkReadResult {
    const samples = new Float32Array(frames * 2);
    for (let i = 0; i < frames; i++) {
        const v = gen(i);
        samples[i * 2] = v;
        samples[i * 2 + 1] = v;
    }
    return {
        seq,
        playAtRealTime: playAt,
        incarnation,
        sampleRate: RATE,
        channels: 2,
        samples,
        advanceSamples: frames * 2,
    };
}

describe('AudioAnalyzer', () => {
    it('is quiet on silence', () => {
        const a = new AudioAnalyzer();
        const frames = a.push(chunk(1, 1000, () => 0));
        expect(frames.length).toBe(Math.floor(4800 / BLOCK));
        for (const f of frames) {
            expect(f.level).toBe(0);
            expect(f.peak).toBe(0);
            expect(f.bands).toHaveLength(BAND_COUNT);
            expect(f.onset).toBe(false);
        }
    });

    it('lights the band a tone sits in and stamps frames on the player clock', () => {
        const a = new AudioAnalyzer();
        let t = 0;
        const tone = () => 0.5 * Math.sin((2 * Math.PI * 1000 * t++) / RATE);
        let frames = a.push(chunk(1, 5000, tone));
        frames = frames.concat(a.push(chunk(2, 5100, tone)));
        const last = frames[frames.length - 1];
        // 1 kHz is band 4 of eight log-spaced bands from 40 Hz to 16 kHz.
        const loudest = last.bands.indexOf(Math.max(...last.bands));
        expect(loudest).toBe(4);
        expect(last.level).toBeGreaterThan(0.3);
        expect(last.peak).toBeCloseTo(0.5, 1);
        expect(frames[0].playAt).toBe(5000);
        expect(frames[1].playAt).toBe(5000 + Math.round((BLOCK * 1000) / RATE));
    });

    it('flags an onset when the low end jumps', () => {
        const a = new AudioAnalyzer();
        a.push(chunk(1, 0, () => 0, BLOCK * 8));
        let t = 0;
        const kick = () => 0.8 * Math.sin((2 * Math.PI * 60 * t++) / RATE);
        const frames = a.push(chunk(2, 1000, kick, BLOCK * 2));
        expect(frames.some((f) => f.onset)).toBe(true);
    });

    it('starts over on a new song', () => {
        const a = new AudioAnalyzer();
        a.push(chunk(1, 0, () => 0.1, 1000));
        const frames = a.push(chunk(2, 90_000, () => 0, BLOCK, 2));
        expect(frames).toHaveLength(1);
        expect(frames[0].playAt).toBe(90_000);
    });
});
