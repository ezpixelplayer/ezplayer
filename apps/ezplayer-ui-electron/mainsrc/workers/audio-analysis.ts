// Audio analysis for apps: the show's audio reduced to a few numbers a game can follow. Apps
// get the ring's chunks ahead of play time, so each frame carries the player-clock time it is
// for; the app picks the frame nearest "now" when it renders. Nothing here is a tempo tracker:
// `onset` is a low-end energy jump, enough for a flash on the beat.

import type { AudioChunkReadResult } from '@ezplayer/ezplayer-core';

export interface AnalysisFrame {
    type: 'analysis';
    /** Player-clock ms this frame is about. */
    playAt: number;
    /** RMS of the block, 0..1. */
    level: number;
    /** Largest sample of the block, 0..1. */
    peak: number;
    /** Low to high, 0..1, each against a slowly decaying peak of its own band. */
    bands: number[];
    /** A jump in low-end energy; at most one per 150 ms. */
    onset: boolean;
}

/** Samples per block: 2048 at 48 kHz is about 43 ms, fine enough for a beat, cheap enough for a Pi. */
export const BLOCK = 2048;
export const BAND_COUNT = 8;
const BAND_LO_HZ = 40;
const BAND_HI_HZ = 16000;
/** A band's peak halves in about ten seconds of blocks, so a quiet song still fills the scale. */
const PEAK_DECAY = 0.997;
const PEAK_FLOOR = 1e-3;
const ONSET_HOLD_MS = 150;

const hann = new Float32Array(BLOCK);
for (let i = 0; i < BLOCK; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (BLOCK - 1));

/** In-place iterative radix-2 FFT on split real/imaginary arrays of length BLOCK. */
function fft(re: Float32Array, im: Float32Array): void {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
            let t = re[i];
            re[i] = re[j];
            re[j] = t;
            t = im[i];
            im[i] = im[j];
            im[j] = t;
        }
    }
    for (let len = 2; len <= n; len <<= 1) {
        const ang = (-2 * Math.PI) / len;
        const wr = Math.cos(ang);
        const wi = Math.sin(ang);
        for (let i = 0; i < n; i += len) {
            let cr = 1;
            let ci = 0;
            for (let k = 0; k < len / 2; k++) {
                const a = i + k;
                const b = a + len / 2;
                const tr = re[b] * cr - im[b] * ci;
                const ti = re[b] * ci + im[b] * cr;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
                const ncr = cr * wr - ci * wi;
                ci = cr * wi + ci * wr;
                cr = ncr;
            }
        }
    }
}

export class AudioAnalyzer {
    private readonly mono = new Float32Array(BLOCK);
    private filled = 0;
    /** Player-clock ms of mono[0]. */
    private blockPlayAt = 0;
    private sampleRate = 48000;
    private incarnation = -1;
    private expectedPlayAt: number | undefined;
    private readonly re = new Float32Array(BLOCK);
    private readonly im = new Float32Array(BLOCK);
    private readonly peaks = new Float32Array(BAND_COUNT);
    private readonly edges: number[] = [];
    private lowPrev = 0;
    private fluxMean = 0;
    private lastOnsetAt = -Infinity;

    /** Feed one ring chunk; returns the frames its samples completed. */
    push(chunk: AudioChunkReadResult): AnalysisFrame[] {
        const { sampleRate, channels, samples, playAtRealTime, incarnation } = chunk;
        const frames = Math.min(samples.length, chunk.advanceSamples) / channels;
        // A new song, a different rate or a gap: start the block again from this chunk.
        const gap = this.expectedPlayAt !== undefined && Math.abs(playAtRealTime - this.expectedPlayAt) > 50;
        if (incarnation !== this.incarnation || sampleRate !== this.sampleRate || gap) {
            this.incarnation = incarnation;
            this.sampleRate = sampleRate;
            this.filled = 0;
            this.edges.length = 0;
        }
        this.expectedPlayAt = playAtRealTime + (frames * 1000) / sampleRate;
        if (this.edges.length === 0) this.bandEdges();
        const out: AnalysisFrame[] = [];
        for (let f = 0; f < frames; f++) {
            if (this.filled === 0) this.blockPlayAt = playAtRealTime + (f * 1000) / sampleRate;
            let v = 0;
            for (let c = 0; c < channels; c++) v += samples[f * channels + c];
            this.mono[this.filled++] = v / channels;
            if (this.filled === BLOCK) {
                out.push(this.analyze());
                this.filled = 0;
            }
        }
        return out;
    }

    private bandEdges(): void {
        const binHz = this.sampleRate / BLOCK;
        for (let k = 0; k <= BAND_COUNT; k++) {
            const hz = BAND_LO_HZ * Math.pow(BAND_HI_HZ / BAND_LO_HZ, k / BAND_COUNT);
            this.edges.push(Math.min(BLOCK / 2, Math.max(1, Math.round(hz / binHz))));
        }
        // Every band needs at least one bin even at low sample rates.
        for (let k = 1; k <= BAND_COUNT; k++) this.edges[k] = Math.max(this.edges[k], this.edges[k - 1] + 1);
    }

    private analyze(): AnalysisFrame {
        const { mono, re, im } = this;
        let sq = 0;
        let peak = 0;
        for (let i = 0; i < BLOCK; i++) {
            const s = mono[i];
            sq += s * s;
            const a = Math.abs(s);
            if (a > peak) peak = a;
            re[i] = s * hann[i];
            im[i] = 0;
        }
        fft(re, im);
        const bands: number[] = [];
        let low = 0;
        for (let k = 0; k < BAND_COUNT; k++) {
            let e = 0;
            const a = this.edges[k];
            const b = this.edges[k + 1];
            for (let i = a; i < b; i++) e += re[i] * re[i] + im[i] * im[i];
            // Mean power per bin, as an amplitude on the input's scale.
            const amp = Math.sqrt(e / Math.max(1, b - a)) / (BLOCK / 4);
            if (k < 3) low += amp;
            const pk = Math.max(amp, this.peaks[k] * PEAK_DECAY, PEAK_FLOOR);
            this.peaks[k] = pk;
            bands.push(Math.min(1, amp / pk));
        }
        // Onset: low-end energy rising well above its usual rise.
        const flux = Math.max(0, low - this.lowPrev);
        this.lowPrev = low;
        this.fluxMean = this.fluxMean * 0.95 + flux * 0.05;
        let onset = false;
        if (flux > 2 * this.fluxMean + PEAK_FLOOR && this.blockPlayAt - this.lastOnsetAt > ONSET_HOLD_MS) {
            onset = true;
            this.lastOnsetAt = this.blockPlayAt;
        }
        return {
            type: 'analysis',
            playAt: Math.round(this.blockPlayAt),
            level: Math.min(1, Math.sqrt(sq / BLOCK)),
            peak: Math.min(1, peak),
            bands,
            onset,
        };
    }
}
