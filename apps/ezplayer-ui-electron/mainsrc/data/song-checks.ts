import * as path from 'path';
import { spawn } from 'node:child_process';
import { FSEQReaderAsync } from '@ezplayer/epp';
import { checkSong, fseqChannelExtent, type SongCheckWarning } from '@ezplayer/ezplayer-core';
import { resolveFfmpegBinary } from './derived-audio.js';

/** Channel space of the running layout, as the playback pipeline reports it. Per thread. */
let layoutChannels: number | undefined;

export function setSongCheckLayoutChannels(n: number | undefined): void {
    layoutChannels = n && n > 0 ? n : undefined;
}

/**
 * Length of an audio file in seconds, read from the bundled ffmpeg's banner
 * (`Duration: HH:MM:SS.xx`). Undefined whenever it cannot be determined.
 */
export async function getAudioDurationSecs(audioFilePath: string | undefined): Promise<number | undefined> {
    if (!audioFilePath) return undefined;
    try {
        const bin = resolveFfmpegBinary();
        const banner = await new Promise<string>((resolve, reject) => {
            // `-i` with no output makes ffmpeg print the banner and exit non-zero; that is expected.
            const child = spawn(bin, ['-hide_banner', '-i', audioFilePath], { windowsHide: true });
            let err = '';
            const timer = setTimeout(() => child.kill(), 10_000);
            child.stderr.on('data', (d) => (err += d.toString()));
            child.on('error', (e) => {
                clearTimeout(timer);
                reject(e);
            });
            child.on('close', () => {
                clearTimeout(timer);
                resolve(err);
            });
        });
        return parseFfmpegDuration(banner);
    } catch (error) {
        console.warn(`[SongCheck] Audio duration unavailable for "${audioFilePath}": ${String(error)}`);
        return undefined;
    }
}

export function parseFfmpegDuration(banner: string): number | undefined {
    const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(banner);
    if (!m) return undefined;
    const secs = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    return Number.isFinite(secs) && secs > 0 ? secs : undefined;
}

export interface SongCheckOptions {
    /** Overrides the running layout's channel space. */
    layoutChannels?: number;
    /** Write each warning to the log. */
    log?: boolean;
}

/** Layout and duration warnings for a song's files. Never throws; unreadable files give no warning. */
export async function checkSongFiles(
    files: { fseq?: string; audio?: string },
    opts?: SongCheckOptions,
): Promise<SongCheckWarning[]> {
    if (!files.fseq) return [];
    let warnings: SongCheckWarning[];
    try {
        const header = await FSEQReaderAsync.readFSEQHeaderAsync(files.fseq);
        warnings = checkSong({
            fseq: fseqChannelExtent(header),
            layoutChannels: opts?.layoutChannels ?? layoutChannels,
            seqSecs: (header.frames * header.msperframe) / 1000,
            audioSecs: await getAudioDurationSecs(files.audio),
        });
    } catch (error) {
        console.warn(`[SongCheck] FSEQ header read failed for "${files.fseq}": ${String(error)}`);
        return [];
    }
    if (opts?.log) {
        for (const w of warnings) console.warn(`[SongCheck] ${path.basename(files.fseq)}: ${w.message}`);
    }
    return warnings;
}
