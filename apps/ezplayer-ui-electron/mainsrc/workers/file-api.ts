/**
 * File-management HTTP API over the show folder. Paths and response shapes
 * mimic FPP's www/api/controllers/files.php so FPP tooling works unchanged:
 *   GET    /api/files/:dirName           list (?nameOnly=1 -> string array)
 *   GET    /api/file/:dirName/:name      download (?play=1 -> inline media)
 *   POST   /api/file/:dirName/:name      single-shot raw-body upload
 *   POST   /api/file/:dirName            chunked-upload init -> uniqid text
 *   PATCH  /api/file/:dirName            chunk (Upload-Name/-Offset/-Length headers)
 *   DELETE /api/file/:dirName/:name      delete
 *   GET    /api/media                    music+video name array
 *   GET    /api/sequence                 sequence base-name array
 *   GET    /api/sequence/:name           download .fseq
 *   POST   /api/sequence/:name           raw-body .fseq upload
 *
 * EZPlayer-native additions (JSON bodies, behind jsonBody()):
 *   POST /api/ezp/sequences                  register SequenceRecords (RPC to main)
 *   POST /api/ezp/sequences/autodetect       find audio/metadata for an fseq
 *   POST /api/ezp/sequences/batch-import     bulk-import fseq already in show folder
 *   POST /api/ezp/sequences/batch-upload-import  upload many files + import in one request
 *     Body: uint32BE manifestLen + UTF-8 JSON manifest + concatenated file bytes
 *
 * Each logical FPP directory is the show root plus an extension filter;
 * reads by name also find files kept elsewhere (see locateShowFile). This
 * router must mount BEFORE jsonBody() so upload bodies are never consumed by
 * the JSON parser.
 */

import Router from '@koa/router';
import type Koa from 'koa';
import * as path from 'path';
import * as fs from 'fs';
import fsp from 'fs/promises';
import * as crypto from 'crypto';
import type { IncomingMessage } from 'http';
import { Readable } from 'stream';
import { send } from '@koa/send';
import { FSEQReaderAsync, type FSEQHeader } from '@ezplayer/epp';
import type { SequenceRecord } from '@ezplayer/ezplayer-core';
import { batchImportSequences } from '../data/batch-sequence-import.js';
import { autoDetectSongFilesFromFseq, extractAudioTagMetadata } from '../data/song-file-autodetect.js';
import { checkSongFiles } from '../data/song-checks.js';
import { fileBaseName } from './pathnames.js';

const FSEQ_COMPRESSION_NAMES = ['none', 'zstd', 'zlib'];

/**
 * GET /api/sequence/{name}/meta, as FPP's `fsequtils -j` prints it: identity,
 * timing and size, the variable headers, and (v2) sparse ranges and
 * compression. MaxChannel is the larger of the channel count and the end of
 * the highest sparse range.
 */
export function fseqMeta(name: string, h: FSEQHeader): Record<string, unknown> {
    const id = (BigInt(h.uuid2 >>> 0) << 32n) | BigInt(h.uuid1 >>> 0);
    // The reader fills in a whole-file range when there are none; only the
    // header's own sparse ranges count.
    const ranges = h.nsparseranges > 0 ? (h.chranges ?? []).slice(0, h.nsparseranges) : [];
    const maxChannel = ranges.reduce((m, r) => Math.max(m, r.startch + r.chcount), h.channels);
    const meta: Record<string, unknown> = {
        Name: name,
        Version: `${h.majver}.${h.minver}`,
        ID: id.toString(),
        StepTime: h.msperframe,
        NumFrames: h.frames,
        MaxChannel: maxChannel,
        ChannelCount: h.channels,
    };
    if (Object.keys(h.headers ?? {}).length > 0) meta.variableHeaders = { ...h.headers };
    if (h.majver >= 2) {
        if (ranges.length > 0) meta.Ranges = ranges.map((r) => ({ Start: r.startch, Length: r.chcount }));
        meta.CompressionType = h.compression;
        meta.CompressionTypeString = FSEQ_COMPRESSION_NAMES[h.compression] ?? 'unknown';
    }
    return meta;
}

/** Loose view of caught errors: fs/upload failures carry optional status/code/message. */
type ErrLike = { status?: number; code?: string; message?: string } | undefined;

export interface FileApiDeps {
    getShowFolder: () => string | undefined;
    getSequences: () => SequenceRecord[] | undefined;
    putSequences: (recs: unknown[]) => Promise<unknown[]>;
    /** Playback-settings media folder for audio autodetection. */
    getMediaFolder?: () => string | undefined;
    /** Playback-settings "normalize new songs" default for imported records. */
    getNormalizeNewSongs?: () => boolean | undefined;
}

const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.aac', '.wav', '.ogg', '.flac', '.wma', '.mp4']);
const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.avi', '.mov', '.mpg', '.mpeg']);
const IMAGE_EXTS = new Set(['.gif', '.jpg', '.jpeg', '.png', '.webp', '.bmp']);
const SEQ_EXTS = new Set(['.fseq']);

/** Name-only listing of the media folder; not a DIR_MAP entry, so nothing can be written there. */
const MEDIA_DIR = 'media';

const DIR_MAP: Record<string, { exts?: Set<string> }> = {
    sequences: { exts: SEQ_EXTS },
    music: { exts: AUDIO_EXTS },
    videos: { exts: VIDEO_EXTS },
    images: { exts: IMAGE_EXTS },
    uploads: {}, // unfiltered
};

/** Never writable/deletable here (dotfiles are excluded wholesale by checkName). */
const PROTECTED_NAMES = new Set(['xlights_rgbeffects.xml', 'xlights_networks.xml']);

const MAX_UPLOAD_BYTES = (() => {
    const mb = Number(process.env.EZPLAYER_MAX_UPLOAD_MB);
    return Number.isFinite(mb) && mb > 0 ? mb * 1024 * 1024 : 2 * 1024 * 1024 * 1024;
})();

const MEDIA_MIME: Record<string, string> = {
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.flac': 'audio/flac',
    '.wma': 'audio/x-ms-wma',
    '.mp4': 'video/mp4',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.mov': 'video/quicktime',
    '.mpg': 'video/mpeg',
    '.mpeg': 'video/mpeg',
    '.gif': 'image/gif',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.fseq': 'application/octet-stream',
};

/** A file name is acceptable iff it's a plain basename: no separators, no
 *  traversal, not a dotfile (which blocks .ezplayer/ and the folder lock). */
function checkName(name: string | undefined): string | null {
    if (!name) return 'File name is required';
    if (name.includes('/') || name.includes('\\')) return 'Subdirectories are not supported';
    if (name === '..' || name === '.' || name.startsWith('.')) return 'Invalid file name';
    if (name !== path.basename(name)) return 'Invalid file name';
    return null;
}

/** Resolve name inside the show folder with a case-insensitive prefix check
 *  (mirrors the /api/ezp/show-file guard; Windows paths compare lowercased). */
function resolveInShow(showFolder: string, name: string): string | null {
    const root = path.resolve(showFolder);
    const resolved = path.resolve(root, name);
    if (!resolved.toLowerCase().startsWith(root.toLowerCase() + path.sep)) return null;
    return resolved;
}

async function listDir(showFolder: string, exts?: Set<string>): Promise<string[]> {
    const entries = await fsp.readdir(showFolder, { withFileTypes: true });
    return entries
        .filter((e) => e.isFile())
        .map((e) => e.name)
        .filter((n) => !n.startsWith('.') && !PROTECTED_NAMES.has(n.toLowerCase()))
        .filter((n) => !exts || exts.has(path.extname(n).toLowerCase()))
        .sort((a, b) => a.localeCompare(b));
}

/** Audio names under the media folder, searched as deep as autodetect looks. */
const MEDIA_LIST_DEPTH = 4;
async function listMediaFolderAudio(mediaFolder: string | undefined): Promise<string[]> {
    const names = new Set<string>();
    if (!mediaFolder?.trim()) return [];
    const stack = [{ dir: mediaFolder, depth: 0 }];
    while (stack.length) {
        const { dir, depth } = stack.pop()!;
        let entries: fs.Dirent[];
        try {
            entries = await fsp.readdir(dir, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const e of entries) {
            if (e.name.startsWith('.')) continue;
            if (e.isDirectory()) {
                if (depth < MEDIA_LIST_DEPTH) stack.push({ dir: path.join(dir, e.name), depth: depth + 1 });
            } else if (e.isFile() && AUDIO_EXTS.has(path.extname(e.name).toLowerCase())) {
                names.add(e.name);
            }
        }
    }
    return [...names].sort((a, b) => a.localeCompare(b));
}

async function isFile(p: string): Promise<boolean> {
    try {
        return (await fsp.stat(p)).isFile();
    } catch {
        return false;
    }
}

/** Paths of the files registered songs use, by lowercased basename. */
function songFiles(sequences: SequenceRecord[] | undefined, exts?: Set<string>): Map<string, string> {
    const out = new Map<string, string>();
    for (const s of sequences ?? []) {
        if (s.deleted) continue;
        for (const p of [s.files?.fseq, s.files?.audio, s.files?.thumb]) {
            if (!p || !path.isAbsolute(p)) continue;
            const name = fileBaseName(p);
            if (exts && !exts.has(path.extname(name).toLowerCase())) continue;
            if (!out.has(name.toLowerCase())) out.set(name.toLowerCase(), p);
        }
    }
    return out;
}

/** Folders the subfolder search skips; xLights backups hold stale copies
 *  under the same names. */
const SEARCH_SKIP_DIRS = new Set(['backup', 'node_modules', '__macosx', '$recycle.bin']);
const SEARCH_MAX_DEPTH = 4;

/** A file called `name` in a show subfolder, shallowest first (case-insensitive). */
async function findInSubfolders(showFolder: string, name: string): Promise<string | undefined> {
    const want = name.toLowerCase();
    let level = [path.resolve(showFolder)];
    for (let depth = 0; depth <= SEARCH_MAX_DEPTH && level.length; depth++) {
        const next: string[] = [];
        for (const dir of level) {
            let entries: fs.Dirent[];
            try {
                entries = await fsp.readdir(dir, { withFileTypes: true });
            } catch {
                continue;
            }
            for (const e of entries) {
                if (e.name.startsWith('.')) continue;
                // The caller already checked the root.
                if (depth > 0 && e.isFile() && e.name.toLowerCase() === want) return path.join(dir, e.name);
                if (e.isDirectory() && !SEARCH_SKIP_DIRS.has(e.name.toLowerCase())) next.push(path.join(dir, e.name));
            }
        }
        level = next;
    }
    return undefined;
}

/**
 * The file to read for the basename `name` (FPP clients send no folders): the
 * show root, then the file a registered song uses, then the media folder, then
 * show subfolders. Songs come before the search, which can find stale copies.
 * Falls back to the root path, so a missing file still answers 404.
 */
export async function locateShowFile(
    showFolder: string,
    name: string,
    sequences: SequenceRecord[] | undefined,
    mediaFolder: string | undefined,
): Promise<string> {
    const root = path.join(showFolder, name);
    if (await isFile(root)) return root;
    const song = songFiles(sequences).get(name.toLowerCase());
    if (song && (await isFile(song))) return song;
    if (mediaFolder && (await isFile(path.join(mediaFolder, name)))) return path.join(mediaFolder, name);
    return (await findInSubfolders(showFolder, name)) ?? root;
}

/** Names of the root's files plus those registered songs use elsewhere. */
async function listShowFiles(
    showFolder: string,
    exts: Set<string> | undefined,
    sequences: SequenceRecord[] | undefined,
): Promise<string[]> {
    const names = await listDir(showFolder, exts);
    const seen = new Set(names.map((n) => n.toLowerCase()));
    for (const [lower, p] of songFiles(sequences, exts)) {
        if (seen.has(lower) || !(await isFile(p))) continue;
        seen.add(lower);
        names.push(fileBaseName(p));
    }
    return names.sort((a, b) => a.localeCompare(b));
}

// ---------------------------------------------------------------------------
// FPP presentation formats (files.php / common.php)
// ---------------------------------------------------------------------------

/** FPP: date('m/d/y  h:i A') — note the double space. */
function fppMtime(d: Date): string {
    const p2 = (n: number) => String(n).padStart(2, '0');
    let h = d.getHours() % 12;
    if (h === 0) h = 12;
    const ampm = d.getHours() < 12 ? 'AM' : 'PM';
    return `${p2(d.getMonth() + 1)}/${p2(d.getDate())}/${p2(d.getFullYear() % 100)}  ${p2(h)}:${p2(d.getMinutes())} ${ampm}`;
}

/** FPP humanFileSize: number_format(x, 2) + unit, "0B" for empty. */
function fppSizeHuman(bytes: number): string {
    if (bytes <= 0) return '0B';
    const units = ['B', 'kB', 'MB', 'GB', 'TB'];
    const base = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    const val = bytes / Math.pow(1024, base);
    return `${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${units[base]}`;
}

/** FPP human_playtime: [HHh:]MMm:SSs. */
function fppPlaytime(totalSeconds: number | undefined): string {
    if (totalSeconds === undefined || !Number.isFinite(totalSeconds)) return 'Unknown';
    const t = Math.floor(totalSeconds);
    const p2 = (n: number) => String(n).padStart(2, '0');
    const hours = Math.floor(t / 3600);
    const prefix = hours > 0 ? `${p2(hours)}h:` : '';
    return `${prefix}${p2(Math.floor(t / 60) % 60)}m:${p2(t % 60)}s`;
}

// ---------------------------------------------------------------------------
// Upload plumbing
// ---------------------------------------------------------------------------

async function ensureStagingDir(showFolder: string): Promise<string> {
    const dir = path.join(showFolder, '.ezplayer', 'tmp-uploads');
    await fsp.mkdir(dir, { recursive: true });
    return dir;
}

/** Stream an incoming request body to a file, enforcing MAX_UPLOAD_BYTES.
 *  Returns bytes written. */
function streamToFile(req: IncomingMessage, filePath: string, append = false): Promise<number> {
    return new Promise((resolve, reject) => {
        let written = 0;
        const out = fs.createWriteStream(filePath, { flags: append ? 'a' : 'w' });
        req.on('data', (chunk: Buffer) => {
            written += chunk.length;
            if (written > MAX_UPLOAD_BYTES) {
                req.destroy();
                out.destroy();
                reject(Object.assign(new Error('Upload exceeds maximum size'), { status: 413 }));
            }
        });
        req.pipe(out);
        out.on('finish', () => resolve(written));
        out.on('error', reject);
        req.on('error', reject);
    });
}

/** Read exactly `byteCount` bytes from `req` into a Buffer, leaving leftover
 *  bytes on the stream for the next consumer (via unshift). */
export function readExactBytes(req: IncomingMessage, byteCount: number): Promise<Buffer> {
    if (byteCount < 0 || !Number.isFinite(byteCount)) {
        return Promise.reject(Object.assign(new Error('Invalid byte count'), { status: 400 }));
    }
    if (byteCount === 0) {
        return Promise.resolve(Buffer.alloc(0));
    }
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let remaining = byteCount;
        let settled = false;

        const fail = (err: Error & { status?: number }) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
        };

        const succeed = (buf: Buffer) => {
            if (settled) return;
            settled = true;
            cleanup();
            req.pause();
            resolve(buf);
        };

        const onData = (chunk: Buffer) => {
            if (settled) return;
            if (chunk.length <= remaining) {
                remaining -= chunk.length;
                chunks.push(chunk);
                if (remaining === 0) succeed(Buffer.concat(chunks, byteCount));
                return;
            }
            const needed = chunk.subarray(0, remaining);
            const leftover = chunk.subarray(remaining);
            remaining = 0;
            req.pause();
            (req as Readable).unshift(leftover);
            chunks.push(needed);
            succeed(Buffer.concat(chunks, byteCount));
        };

        const onEnd = () => {
            if (settled) return;
            if (remaining > 0) {
                fail(Object.assign(new Error('Unexpected end of upload body'), { status: 400 }));
            }
        };

        const onError = (err: Error) => fail(err);

        const cleanup = () => {
            req.off('data', onData);
            req.off('end', onEnd);
            req.off('error', onError);
        };

        req.on('data', onData);
        req.on('end', onEnd);
        req.on('error', onError);
        req.resume();
    });
}

/** Read exactly `byteCount` bytes from `req` into `filePath`, leaving any
 *  leftover bytes on the stream for the next consumer (via unshift). */
export function streamExactBytes(req: IncomingMessage, filePath: string, byteCount: number): Promise<void> {
    if (byteCount < 0 || !Number.isFinite(byteCount)) {
        return Promise.reject(Object.assign(new Error('Invalid byte count'), { status: 400 }));
    }
    if (byteCount === 0) {
        return fsp.writeFile(filePath, Buffer.alloc(0));
    }
    return new Promise((resolve, reject) => {
        const out = fs.createWriteStream(filePath);
        let remaining = byteCount;
        let settled = false;

        const fail = (err: Error & { status?: number }) => {
            if (settled) return;
            settled = true;
            cleanup();
            out.destroy();
            try {
                fs.unlinkSync(filePath);
            } catch {
                /* best-effort */
            }
            reject(err);
        };

        const succeed = () => {
            if (settled) return;
            settled = true;
            cleanup();
            // Pause so the next streamExactBytes call can attach listeners
            // before more data is delivered (avoids dropped chunks).
            req.pause();
            out.end(() => resolve());
        };

        const onData = (chunk: Buffer) => {
            if (settled) return;
            if (chunk.length <= remaining) {
                remaining -= chunk.length;
                if (!out.write(chunk) && remaining > 0) {
                    req.pause();
                    out.once('drain', () => req.resume());
                }
                if (remaining === 0) succeed();
                return;
            }
            const needed = chunk.subarray(0, remaining);
            const leftover = chunk.subarray(remaining);
            remaining = 0;
            req.pause();
            // Put unused bytes back for the next file in the concatenated body.
            (req as Readable).unshift(leftover);
            if (!out.write(needed)) {
                out.once('drain', succeed);
            } else {
                succeed();
            }
        };

        const onEnd = () => {
            if (settled) return;
            if (remaining > 0) {
                fail(Object.assign(new Error('Unexpected end of upload body'), { status: 400 }));
            }
        };

        const onError = (err: Error) => fail(err);

        const cleanup = () => {
            req.off('data', onData);
            req.off('end', onEnd);
            req.off('error', onError);
            out.off('error', onError);
        };

        out.on('error', onError);
        req.on('data', onData);
        req.on('end', onEnd);
        req.on('error', onError);
        req.resume();
    });
}

interface ChunkSession {
    tmpPath: string;
    handle: fsp.FileHandle;
    received: number;
    total: number;
    lastActivity: number;
}

// Keyed by dir:file — FPP's PATCH carries no session id, only Upload-Name.
const chunkSessions = new Map<string, ChunkSession>();

async function dropSession(key: string): Promise<void> {
    const s = chunkSessions.get(key);
    if (!s) return;
    chunkSessions.delete(key);
    try {
        await s.handle.close();
    } catch {
        /* best-effort close */
    }
    try {
        await fsp.unlink(s.tmpPath);
    } catch {
        /* best-effort cleanup */
    }
}

const SESSION_IDLE_MS = 15 * 60 * 1000;
setInterval(() => {
    const now = Date.now();
    for (const [key, s] of chunkSessions) {
        if (now - s.lastActivity > SESSION_IDLE_MS) void dropSession(key);
    }
}, 60_000).unref();

/** One chunk of the FPP-style resumable upload. Shared by the Koa PATCH
 *  route (source = ctx.req) and the cloud proxy (source = one Buffer). */
export async function applyUploadChunk(
    showFolder: string,
    dirKey: string,
    name: string,
    offset: number,
    total: number,
    source: AsyncIterable<Buffer> | Iterable<Buffer>,
): Promise<{ status: number; body: unknown }> {
    const nameErr = checkName(name);
    if (nameErr || !Number.isInteger(offset) || offset < 0 || !Number.isInteger(total) || total <= 0) {
        return {
            status: 400,
            body: { status: 'error', error: nameErr ?? 'Upload-Offset / Upload-Length headers required' },
        };
    }
    if (total > MAX_UPLOAD_BYTES) {
        return { status: 413, body: { status: 'error', error: 'Upload exceeds maximum size' } };
    }
    if (PROTECTED_NAMES.has(name.toLowerCase())) {
        return {
            status: 403,
            body: { status: 'error', error: `${name} is managed by EZPlayer/xLights and cannot be modified here` },
        };
    }
    const target = resolveInShow(showFolder, name);
    if (!target) {
        return { status: 403, body: { status: 'error', error: 'Resolved path outside show folder' } };
    }

    const key = `${dirKey}:${name.toLowerCase()}`;
    let session = chunkSessions.get(key);
    if (offset === 0 && session) {
        await dropSession(key); // restarted upload
        session = undefined;
    }
    if (!session) {
        const staging = await ensureStagingDir(showFolder);
        const tmpPath = path.join(staging, `patch-${crypto.randomBytes(8).toString('hex')}`);
        session = {
            tmpPath,
            handle: await fsp.open(tmpPath, 'w+'),
            received: 0,
            total,
            lastActivity: Date.now(),
        };
        chunkSessions.set(key, session);
    }

    try {
        // Positional writes make out-of-order chunks safe.
        let pos = offset;
        for await (const chunk of source) {
            const buf = chunk as Buffer;
            if (pos + buf.length > MAX_UPLOAD_BYTES) {
                throw Object.assign(new Error('Upload exceeds maximum size'), { status: 413 });
            }
            await session.handle.write(buf, 0, buf.length, pos);
            pos += buf.length;
            session.received += buf.length;
        }
        session.lastActivity = Date.now();

        if (session.received >= session.total) {
            await session.handle.close();
            chunkSessions.delete(key);
            await fsp.rename(session.tmpPath, target);
        }
        return { status: 200, body: { status: 'OK', file: name, dir: dirKey, size: session.received } };
    } catch (err) {
        const e = err as ErrLike;
        await dropSession(key);
        return {
            status: e?.status ?? 500,
            body: { status: 'failed', file: name, dir: dirKey, error: e?.message ?? 'Upload failed' },
        };
    }
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export function createFileApiRouter(deps: FileApiDeps): Router {
    const router = new Router();

    function requireShowFolder(ctx: Koa.Context): string | undefined {
        const sf = deps.getShowFolder();
        if (!sf) {
            ctx.status = 400;
            ctx.body = { status: 'error', error: 'Show folder not set' };
            return undefined;
        }
        return sf;
    }

    function requireDir(ctx: Koa.Context): { key: string; exts?: Set<string> } | undefined {
        const key = String(ctx.params.dirName ?? '').toLowerCase();
        const dir = DIR_MAP[key];
        if (!dir) {
            ctx.status = 404;
            ctx.body = { status: 'error', error: `Unknown directory: ${ctx.params.dirName}` };
            return undefined;
        }
        return { key, ...dir };
    }

    /** Validated absolute target for a :name route, or undefined (error set). */
    function requireTarget(ctx: Koa.Context, showFolder: string, forWrite: boolean): string | undefined {
        const name = String(ctx.params.name ?? '');
        const nameErr = checkName(name);
        if (nameErr) {
            ctx.status = 400;
            ctx.body = { status: 'error', error: nameErr };
            return undefined;
        }
        if (forWrite && PROTECTED_NAMES.has(name.toLowerCase())) {
            ctx.status = 403;
            ctx.body = { status: 'error', error: `${name} is managed by EZPlayer/xLights and cannot be modified here` };
            return undefined;
        }
        const resolved = resolveInShow(showFolder, name);
        if (!resolved) {
            ctx.status = 403;
            ctx.body = { status: 'error', error: 'Resolved path outside show folder' };
            return undefined;
        }
        return resolved;
    }

    /** The file a :name route reads (see locateShowFile), or undefined with
     *  the error set. */
    async function requireReadTarget(ctx: Koa.Context, showFolder: string): Promise<string | undefined> {
        const target = requireTarget(ctx, showFolder, false);
        if (!target) return undefined;
        return locateShowFile(showFolder, path.basename(target), deps.getSequences(), deps.getMediaFolder?.());
    }

    /** Playtime from the cached SequenceRecords (fseq or audio basename match),
     *  falling back to the FSEQ header for unregistered sequence files. */
    async function playtimeSecondsFor(filePath: string): Promise<number | undefined> {
        const lower = path.basename(filePath).toLowerCase();
        const seqs = deps.getSequences() ?? [];
        for (const s of seqs) {
            const fseq = s.files?.fseq ? fileBaseName(s.files.fseq).toLowerCase() : undefined;
            const audio = s.files?.audio ? fileBaseName(s.files.audio).toLowerCase() : undefined;
            if ((fseq === lower || audio === lower) && s.work?.length) return s.work.length;
        }
        if (path.extname(lower) === '.fseq') {
            try {
                const rdr = new FSEQReaderAsync(filePath);
                await rdr.open();
                const secs = ((rdr.header!.msperframe ?? 50) * (rdr.header!.frames ?? 0)) / 1000;
                await rdr.close();
                return secs;
            } catch {
                return undefined;
            }
        }
        return undefined;
    }

    // ------------------------------------------------------------------
    // Listings
    // ------------------------------------------------------------------

    router.get('/api/files/:dirName', async (ctx) => {
        const showFolder = requireShowFolder(ctx);
        if (!showFolder) return;
        // Read-only view of the media folder so a browser can see what audio imports may use.
        if (String(ctx.params.dirName ?? '').toLowerCase() === MEDIA_DIR) {
            ctx.body = await listMediaFolderAudio(deps.getMediaFolder?.());
            return;
        }
        const dir = requireDir(ctx);
        if (!dir) return;

        const sequences = deps.getSequences();
        const names = await listShowFiles(showFolder, dir.exts, sequences);
        if (ctx.query.nameOnly !== undefined && ctx.query.nameOnly !== '0') {
            ctx.body = names;
            return;
        }
        const files = [];
        for (const name of names) {
            const filePath = await locateShowFile(showFolder, name, sequences, deps.getMediaFolder?.());
            const st = await fsp.stat(filePath);
            files.push({
                name,
                mtime: fppMtime(st.mtime),
                // FPP reports the size as a string.
                sizeBytes: String(st.size),
                sizeHuman: fppSizeHuman(st.size),
                playtimeSeconds: fppPlaytime(await playtimeSecondsFor(filePath)),
            });
        }
        ctx.body = { status: 'ok', files };
    });

    router.get('/api/media', async (ctx) => {
        const showFolder = requireShowFolder(ctx);
        if (!showFolder) return;
        const music = await listShowFiles(showFolder, AUDIO_EXTS, deps.getSequences());
        const videos = await listShowFiles(showFolder, VIDEO_EXTS, deps.getSequences());
        ctx.body = [...music, ...videos].sort((a, b) => a.localeCompare(b));
    });

    /** The media file `name` refers to, or undefined with the 404 already sent. */
    async function mediaTarget(ctx: Koa.Context, showFolder: string): Promise<string | undefined> {
        const target = await requireReadTarget(ctx, showFolder);
        if (!target) return undefined;
        try {
            const st = await fsp.stat(target);
            if (st.isFile()) return target;
        } catch {
            /* falls through to the 404 below */
        }
        ctx.status = 404;
        ctx.type = 'text/plain';
        ctx.body = `Not found: ${String(ctx.params.name ?? '')}`;
        return undefined;
    }

    /**
     * GET /api/media/{name}/meta: the part of FPP's ffprobe dump we can answer
     * without decoding media — the file, its size, and its duration when a
     * sequence record knows it. `streams` is left out rather than faked.
     */
    router.get('/api/media/:name/meta', async (ctx) => {
        const showFolder = requireShowFolder(ctx);
        if (!showFolder) return;
        const target = await mediaTarget(ctx, showFolder);
        if (!target) return;
        const st = await fsp.stat(target);
        const seconds = await playtimeSecondsFor(target);
        const format: Record<string, unknown> = {
            filename: target,
            size: String(st.size),
        };
        if (seconds !== undefined) format.duration = seconds.toFixed(6);
        ctx.body = { format };
    });

    /** GET /api/media/{name}/duration: `{"<name>": {"duration": seconds}}`. */
    router.get('/api/media/:name/duration', async (ctx) => {
        const showFolder = requireShowFolder(ctx);
        if (!showFolder) return;
        const target = await mediaTarget(ctx, showFolder);
        if (!target) return;
        const name = path.basename(target);
        const seconds = await playtimeSecondsFor(target);
        if (seconds === undefined) {
            ctx.status = 404;
            ctx.type = 'text/plain';
            ctx.body = `No duration known for ${name} — it is not a registered sequence's audio`;
            return;
        }
        ctx.body = { [name]: { duration: seconds } };
    });

    router.get('/api/sequence', async (ctx) => {
        const showFolder = requireShowFolder(ctx);
        if (!showFolder) return;
        const names = await listShowFiles(showFolder, SEQ_EXTS, deps.getSequences());
        ctx.body = names.map((n) => n.replace(/\.fseq$/i, ''));
    });

    // ------------------------------------------------------------------
    // Download
    // ------------------------------------------------------------------

    async function serveDownload(ctx: Koa.Context, filePath: string, play: boolean): Promise<void> {
        try {
            const st = await fsp.stat(filePath);
            if (!st.isFile()) throw new Error('not a file');
        } catch {
            ctx.status = 404;
            ctx.body = { status: 'error', error: 'File not found' };
            return;
        }
        const ext = path.extname(filePath).toLowerCase();
        ctx.type = MEDIA_MIME[ext] ?? 'application/octet-stream';
        if (!play) {
            ctx.set('Content-Disposition', `attachment; filename="${path.basename(filePath)}"`);
        }
        await send(ctx, path.basename(filePath), { root: path.dirname(filePath) });
    }

    router.get('/api/file/:dirName/:name', async (ctx) => {
        const showFolder = requireShowFolder(ctx);
        if (!showFolder) return;
        if (!requireDir(ctx)) return;
        const target = await requireReadTarget(ctx, showFolder);
        if (!target) return;
        await serveDownload(ctx, target, ctx.query.play !== undefined || ctx.query.attach === '0');
    });

    router.get('/api/sequence/:name/meta', async (ctx) => {
        const showFolder = requireShowFolder(ctx);
        if (!showFolder) return;
        ctx.params.name = /\.fseq$/i.test(String(ctx.params.name)) ? ctx.params.name : `${ctx.params.name}.fseq`;
        const target = await requireReadTarget(ctx, showFolder);
        if (!target) return;
        const rdr = new FSEQReaderAsync(target);
        try {
            await rdr.open();
        } catch {
            ctx.status = 404;
            ctx.type = 'text/plain';
            ctx.body = `Not found: ${path.basename(target)}`;
            return;
        }
        try {
            ctx.body = fseqMeta(path.basename(target), rdr.header!);
        } finally {
            await rdr.close();
        }
    });

    router.get('/api/sequence/:name', async (ctx) => {
        const showFolder = requireShowFolder(ctx);
        if (!showFolder) return;
        ctx.params.name = /\.fseq$/i.test(String(ctx.params.name)) ? ctx.params.name : `${ctx.params.name}.fseq`;
        const target = await requireReadTarget(ctx, showFolder);
        if (!target) return;
        await serveDownload(ctx, target, false);
    });

    // ------------------------------------------------------------------
    // Upload
    // ------------------------------------------------------------------

    async function singleShotUpload(ctx: Koa.Context, showFolder: string, target: string): Promise<void> {
        const staging = await ensureStagingDir(showFolder);
        const tmp = path.join(staging, `post-${crypto.randomBytes(8).toString('hex')}`);
        try {
            const written = await streamToFile(ctx.req, tmp);
            await fsp.rename(tmp, target);
            ctx.body = {
                status: 'OK',
                file: path.basename(target),
                dir: String(ctx.params.dirName ?? 'sequences').toLowerCase(),
                written: String(written),
                size: String(written),
                offset: 0,
            };
        } catch (err) {
            const e = err as ErrLike;
            try {
                await fsp.unlink(tmp);
            } catch {
                /* best-effort cleanup */
            }
            ctx.status = e?.status ?? 500;
            ctx.body = { status: 'error', error: e?.message ?? 'Upload failed' };
        }
    }

    router.post('/api/file/:dirName/:name', async (ctx) => {
        const showFolder = requireShowFolder(ctx);
        if (!showFolder) return;
        if (!requireDir(ctx)) return;
        const target = requireTarget(ctx, showFolder, true);
        if (!target) return;
        await singleShotUpload(ctx, showFolder, target);
    });

    router.post('/api/sequence/:name', async (ctx) => {
        const showFolder = requireShowFolder(ctx);
        if (!showFolder) return;
        ctx.params.name = /\.fseq$/i.test(String(ctx.params.name)) ? ctx.params.name : `${ctx.params.name}.fseq`;
        ctx.params.dirName = 'sequences';
        const target = requireTarget(ctx, showFolder, true);
        if (!target) return;
        await singleShotUpload(ctx, showFolder, target);
        if (ctx.status === 200 && ctx.body && (ctx.body as { status?: unknown }).status === 'OK') {
            ctx.body = { Status: 'OK', Message: '' }; // FPP sequence.php shape
        }
    });

    // Chunked upload init — FPP returns a bare uniqid string.
    router.post('/api/file/:dirName', async (ctx) => {
        if (!requireShowFolder(ctx)) return;
        if (!requireDir(ctx)) return;
        ctx.type = 'text/plain';
        ctx.body = `${Date.now().toString(16)}.${crypto.randomBytes(8).toString('hex')}`;
    });

    router.patch('/api/file/:dirName', async (ctx) => {
        const showFolder = requireShowFolder(ctx);
        if (!showFolder) return;
        const dir = requireDir(ctx);
        if (!dir) return;

        const res = await applyUploadChunk(
            showFolder,
            dir.key,
            ctx.get('Upload-Name'),
            Number(ctx.get('Upload-Offset')),
            Number(ctx.get('Upload-Length')),
            ctx.req as AsyncIterable<Buffer>,
        );
        ctx.status = res.status;
        ctx.body = res.body;
    });

    // ------------------------------------------------------------------
    // Delete
    // ------------------------------------------------------------------

    router.delete('/api/file/:dirName/:name', async (ctx) => {
        const showFolder = requireShowFolder(ctx);
        if (!showFolder) return;
        if (!requireDir(ctx)) return;
        const target = requireTarget(ctx, showFolder, true);
        if (!target) return;
        try {
            await fsp.unlink(target);
            ctx.body = {
                status: 'OK',
                file: path.basename(target),
                dir: String(ctx.params.dirName ?? '').toLowerCase(),
            };
        } catch (err) {
            const e = err as ErrLike;
            ctx.status = e?.code === 'ENOENT' ? 404 : 500;
            ctx.body = { status: 'error', error: e?.message ?? 'Delete failed' };
        }
    });

    // ------------------------------------------------------------------
    // Bulk upload + import (one HTTP request for LAN UI)
    // Body: uint32BE manifestLen + UTF-8 JSON manifest + concatenated file
    // bytes in manifest.files order. Manifest stays out of headers so large
    // folder imports do not hit Node's ~16KB request-header limit.
    // ------------------------------------------------------------------
    router.post('/api/ezp/sequences/batch-upload-import', async (ctx) => {
        const showFolder = requireShowFolder(ctx);
        if (!showFolder) return;
        const res = await batchUploadImportSequencesCore(showFolder, deps, ctx.req);
        if (res.status >= 400) {
            const reason = (res.body as { error?: string } | undefined)?.error ?? 'unknown';
            console.log(`[BatchImport] Rejected batch upload (${res.status}): ${reason}`);
        }
        ctx.status = res.status;
        ctx.body = res.body;
    });

    return router;
}

// ---------------------------------------------------------------------------
// EZP-native sequence helpers — shared by the Koa routes and the cloud proxy
// ---------------------------------------------------------------------------

export interface ProxyResult {
    status: number;
    body: unknown;
}

export async function putSequencesCore(deps: FileApiDeps, recs: unknown): Promise<ProxyResult> {
    if (!Array.isArray(recs)) {
        return { status: 400, body: { error: 'Body must be an array of SequenceRecords' } };
    }
    try {
        const sequences = await deps.putSequences(recs);
        return { status: 200, body: { success: true, sequences } };
    } catch (err) {
        return { status: 503, body: { error: (err as ErrLike)?.message ?? 'Sequence update failed' } };
    }
}

/** Validate a client-supplied basename against the show folder; error
 *  ProxyResult or the resolved absolute path. */
function resolveNamed(showFolder: string | undefined, name: unknown): ProxyResult | { target: string } {
    if (!showFolder) return { status: 400, body: { error: 'Show folder not set' } };
    const nameErr = checkName(typeof name === 'string' ? name : undefined);
    if (nameErr) return { status: 400, body: { error: nameErr } };
    const target = resolveInShow(showFolder, name as string);
    if (!target) return { status: 403, body: { error: 'Resolved path outside show folder' } };
    return { target };
}

export async function autodetectSequenceCore(showFolder: string | undefined, fseqName: unknown): Promise<ProxyResult> {
    const res = resolveNamed(showFolder, fseqName);
    if (!('target' in res)) return res;
    const detected = await autoDetectSongFilesFromFseq(res.target);
    // Report show-relative names — clients never see absolute player paths.
    return {
        status: 200,
        body: {
            ...detected,
            audioFile: detected.audioFile ? path.basename(detected.audioFile) : undefined,
            imageFile: detected.imageFile ? path.basename(detected.imageFile) : undefined,
        },
    };
}

export async function audioMetadataCore(showFolder: string | undefined, audioName: unknown): Promise<ProxyResult> {
    const res = resolveNamed(showFolder, audioName);
    if (!('target' in res)) return res;
    const meta = await extractAudioTagMetadata(res.target);
    return {
        status: 200,
        body: {
            ...meta,
            imageFile: meta.imageFile ? path.basename(meta.imageFile) : undefined,
        },
    };
}

/** A file a client names for checking: in the show folder, else by the same name in the media folder. */
async function resolveCheckFile(
    showFolder: string | undefined,
    mediaFolder: string | undefined,
    name: unknown,
): Promise<string | undefined> {
    if (typeof name !== 'string' || !name) return undefined;
    const res = resolveNamed(showFolder, name);
    const candidates = [
        'target' in res ? res.target : undefined,
        mediaFolder ? path.join(mediaFolder, path.basename(name)) : undefined,
    ];
    for (const c of candidates) {
        if (!c) continue;
        try {
            await fsp.access(c);
            return c;
        } catch {
            // try the next place
        }
    }
    return undefined;
}

/**
 * Layout and duration warnings for a song. Body: `{ id?, fseq?, audio? }`; `id` names a
 * saved song, and `fseq` / `audio` are show-folder names that override its files.
 */
export async function checkSongFilesCore(
    deps: Pick<FileApiDeps, 'getShowFolder' | 'getSequences' | 'getMediaFolder'>,
    body: unknown,
): Promise<ProxyResult> {
    const req = (body ?? {}) as { id?: unknown; fseq?: unknown; audio?: unknown };
    const rec = typeof req.id === 'string' ? deps.getSequences()?.find((s) => s.id === req.id) : undefined;
    const showFolder = deps.getShowFolder();
    const mediaFolder = deps.getMediaFolder?.();
    const fseq = (await resolveCheckFile(showFolder, undefined, req.fseq)) ?? rec?.files?.fseq;
    const audio = (await resolveCheckFile(showFolder, mediaFolder, req.audio)) ?? rec?.files?.audio;
    return { status: 200, body: { warnings: await checkSongFiles({ fseq, audio }) } };
}

/** Bulk-import `.fseq` files already present in the show folder (LAN / web UI).
 *  Body: `{ fseqNames: string[], companionAudioNames?: string[], allowExistingAudio?: boolean }`.
 *  Two audio modes:
 *  - Upload flow: `companionAudioNames` are audio files uploaded in the same
 *    browser selection; only those (or the media folder) may supply audio —
 *    never unrelated MP3s already sitting in the show folder.
 *  - Existing-files flow: `allowExistingAudio: true` lifts that restriction so
 *    any show-folder audio (root or subdirectory) can match, exact-name only. */
export async function batchImportSequencesCore(
    showFolder: string | undefined,
    deps: FileApiDeps,
    fseqNames: unknown,
    companionAudioNames?: unknown,
    allowExistingAudio?: unknown,
): Promise<ProxyResult> {
    if (!showFolder) return { status: 400, body: { error: 'Show folder not set' } };
    if (!Array.isArray(fseqNames)) {
        return { status: 400, body: { error: 'Body must include fseqNames array' } };
    }

    const paths: string[] = [];
    for (const raw of fseqNames) {
        if (typeof raw !== 'string' || !raw.trim()) continue;
        const name = raw.trim();
        if (path.extname(name).toLowerCase() !== '.fseq') continue;
        const nameErr = checkName(name);
        if (nameErr) continue;
        const target = resolveInShow(showFolder, name);
        if (target) paths.push(target);
    }

    const unique = [...new Set(paths)];
    if (!unique.length) {
        return { status: 400, body: { error: 'No valid .fseq file names provided' } };
    }

    const allowlist: string[] = [];
    if (Array.isArray(companionAudioNames)) {
        for (const raw of companionAudioNames) {
            if (typeof raw !== 'string' || !raw.trim()) continue;
            const name = path.basename(raw.trim());
            if (checkName(name)) continue;
            allowlist.push(name);
        }
    }

    try {
        const summary = await batchImportSequences(unique, {
            mediaFolder: deps.getMediaFolder?.(),
            showFolder: deps.getShowFolder(),
            normalize: deps.getNormalizeNewSongs?.(),
            // Upload flow: restrict show-folder audio to this request's
            // companions. Existing-files flow: unrestricted (undefined),
            // exact-match still applies.
            colocatedAudioAllowlist: allowExistingAudio === true ? undefined : allowlist,
            exactAudioMatch: true,
            existingSequences: deps.getSequences(),
            putSequences: async (recs) => (await deps.putSequences(recs)) as SequenceRecord[],
        });
        return { status: 200, body: summary };
    } catch (err) {
        return { status: 503, body: { error: (err as ErrLike)?.message ?? 'Batch import failed' } };
    }
}

export interface BatchUploadManifestFile {
    name: string;
    size: number;
}

export interface BatchUploadManifest {
    files: BatchUploadManifestFile[];
    companionAudioNames?: string[];
    /** The exact show-folder FSEQs to import after writing `files`. When
     *  omitted, every `.fseq` in `files` is imported. An empty list stores the
     *  files without adding songs, so an FSEQ can wait for its audio. */
    importFseqNames?: string[];
}

/** Max UTF-8 size for the length-prefixed batch-upload manifest in the body. */
const MAX_BATCH_MANIFEST_BYTES = 4 * 1024 * 1024;

/** Stream concatenated file bytes into the show folder, then run batch import.
 *  Used by LAN bulk import so the browser makes one HTTP call instead of
 *  N `/api/file/sequences/...` uploads + a separate batch-import.
 *
 *  Body layout (avoids putting large manifests in HTTP headers):
 *    uint32 BE manifest length | UTF-8 JSON BatchUploadManifest | file bytes… */
export async function batchUploadImportSequencesCore(
    showFolder: string | undefined,
    deps: FileApiDeps,
    req: IncomingMessage,
): Promise<ProxyResult> {
    if (!showFolder) return { status: 400, body: { error: 'Show folder not set' } };

    let manifest: BatchUploadManifest;
    try {
        const lenBuf = await readExactBytes(req, 4);
        const manifestLen = lenBuf.readUInt32BE(0);
        if (!Number.isInteger(manifestLen) || manifestLen <= 0 || manifestLen > MAX_BATCH_MANIFEST_BYTES) {
            return { status: 400, body: { error: 'Invalid batch manifest length' } };
        }
        const manifestBuf = await readExactBytes(req, manifestLen);
        manifest = JSON.parse(manifestBuf.toString('utf8')) as BatchUploadManifest;
    } catch (err: unknown) {
        const status =
            err && typeof err === 'object' && 'status' in err && typeof (err as { status: unknown }).status === 'number'
                ? (err as { status: number }).status
                : 400;
        const message = err instanceof Error ? err.message : 'Invalid batch manifest';
        return { status, body: { error: message } };
    }
    if (!Array.isArray(manifest.files) || !manifest.files.length) {
        return { status: 400, body: { error: 'Manifest must include a non-empty files array' } };
    }

    let totalBytes = 0;
    const prepared: { name: string; size: number; target: string }[] = [];
    for (const entry of manifest.files) {
        if (!entry || typeof entry.name !== 'string' || typeof entry.size !== 'number') {
            return { status: 400, body: { error: 'Each manifest file needs name and size' } };
        }
        const name = path.basename(entry.name.trim());
        const nameErr = checkName(name);
        if (nameErr) return { status: 400, body: { error: `${name}: ${nameErr}` } };
        if (!Number.isInteger(entry.size) || entry.size < 0) {
            return { status: 400, body: { error: `${name}: invalid size` } };
        }
        if (PROTECTED_NAMES.has(name.toLowerCase())) {
            return { status: 403, body: { error: `${name} is protected` } };
        }
        const target = resolveInShow(showFolder, name);
        if (!target) return { status: 403, body: { error: `Resolved path outside show folder: ${name}` } };
        totalBytes += entry.size;
        prepared.push({ name, size: entry.size, target });
    }
    if (totalBytes > MAX_UPLOAD_BYTES) {
        return { status: 413, body: { error: 'Upload exceeds maximum size' } };
    }

    const staging = await ensureStagingDir(showFolder);
    /** Files placed into the show folder during this request, with optional
     *  displaced originals so mid-batch failure can restore them. */
    const written: { name: string; target: string; backupPath?: string }[] = [];
    try {
        for (const file of prepared) {
            const tmp = path.join(staging, `batch-${crypto.randomBytes(8).toString('hex')}`);
            await streamExactBytes(req, tmp, file.size);

            let backupPath: string | undefined;
            try {
                // If a show-folder file already exists, move it aside before
                // renaming the upload into place so failure cleanup can restore it.
                try {
                    await fsp.access(file.target);
                    backupPath = path.join(staging, `batch-bak-${crypto.randomBytes(8).toString('hex')}`);
                    await fsp.rename(file.target, backupPath);
                } catch (accessErr: unknown) {
                    const code =
                        accessErr && typeof accessErr === 'object' && 'code' in accessErr
                            ? (accessErr as { code: unknown }).code
                            : undefined;
                    if (code !== 'ENOENT') throw accessErr;
                }

                await fsp.rename(tmp, file.target);
                written.push({ name: file.name, target: file.target, backupPath });
                console.log(`[BatchImport] Wrote uploaded "${file.name}" (${file.size} bytes)`);
            } catch (placeErr: unknown) {
                try {
                    await fsp.unlink(tmp);
                } catch {
                    /* best-effort */
                }
                if (backupPath) {
                    try {
                        await fsp.rename(backupPath, file.target);
                    } catch {
                        /* best-effort */
                    }
                }
                throw placeErr;
            }
        }
    } catch (err: unknown) {
        // Remove this request's uploads and restore any displaced originals.
        for (const w of written) {
            try {
                await fsp.unlink(w.target);
            } catch {
                /* best-effort */
            }
            if (w.backupPath) {
                try {
                    await fsp.rename(w.backupPath, w.target);
                } catch {
                    /* best-effort */
                }
            }
        }
        const status =
            err && typeof err === 'object' && 'status' in err && typeof (err as { status: unknown }).status === 'number'
                ? (err as { status: number }).status
                : 500;
        const message = err instanceof Error ? err.message : 'Upload failed';
        return { status, body: { error: message } };
    }

    // Uploads placed successfully — drop displaced originals.
    for (const w of written) {
        if (!w.backupPath) continue;
        try {
            await fsp.unlink(w.backupPath);
        } catch {
            /* best-effort */
        }
    }

    const uploadedFseqs = prepared.filter((f) => path.extname(f.name).toLowerCase() === '.fseq').map((f) => f.name);
    const fromManifest: string[] = [];
    if (Array.isArray(manifest.importFseqNames)) {
        for (const raw of manifest.importFseqNames) {
            if (typeof raw !== 'string' || !raw.trim()) continue;
            const name = path.basename(raw.trim());
            if (path.extname(name).toLowerCase() !== '.fseq') continue;
            if (checkName(name)) continue;
            fromManifest.push(name);
        }
    }
    const explicit = Array.isArray(manifest.importFseqNames);
    const fseqNames = explicit ? [...new Set(fromManifest)] : uploadedFseqs;
    const uploadedFiles = prepared.map((f) => f.name);
    if (!fseqNames.length) {
        if (!explicit) return { status: 400, body: { error: 'No .fseq files in upload' } };
        return { status: 200, body: { total: 0, imported: 0, failed: 0, successes: [], failures: [], uploadedFiles } };
    }

    const result = await batchImportSequencesCore(showFolder, deps, fseqNames, manifest.companionAudioNames ?? []);
    if (result.status === 200) result.body = { ...(result.body as object), uploadedFiles };
    return result;
}

/** Name listing (the `?nameOnly=1` shape) for the cloud proxy. */
export async function listFileNamesCore(
    showFolder: string | undefined,
    dirName: string,
    mediaFolder?: string,
): Promise<ProxyResult> {
    if (!showFolder) return { status: 400, body: { status: 'error', error: 'Show folder not set' } };
    if (dirName.toLowerCase() === MEDIA_DIR) return { status: 200, body: await listMediaFolderAudio(mediaFolder) };
    const dir = DIR_MAP[dirName.toLowerCase()];
    if (!dir) return { status: 404, body: { status: 'error', error: `Unknown directory: ${dirName}` } };
    return { status: 200, body: await listDir(showFolder, dir.exts) };
}

/** Chunked upload via the cloud proxy: Upload-* fields arrive as envelope
 *  headers, the chunk itself as one Buffer. */
export async function chunkUploadCore(
    showFolder: string | undefined,
    dirName: string,
    headers: Record<string, string | undefined>,
    data: Buffer,
): Promise<ProxyResult> {
    if (!showFolder) return { status: 400, body: { status: 'error', error: 'Show folder not set' } };
    const dirKey = dirName.toLowerCase();
    if (!DIR_MAP[dirKey]) return { status: 404, body: { status: 'error', error: `Unknown directory: ${dirName}` } };
    const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return applyUploadChunk(
        showFolder,
        dirKey,
        h.get('upload-name') ?? '',
        Number(h.get('upload-offset')),
        Number(h.get('upload-length')),
        [data],
    );
}

/** EZP-native JSON routes — registered on the shared router (behind jsonBody). */
export function registerSequenceApiRoutes(router: Router, deps: FileApiDeps): void {
    router.post('/api/ezp/sequences', async (ctx) => {
        const res = await putSequencesCore(deps, ctx.request.body);
        ctx.status = res.status;
        ctx.body = res.body;
    });

    router.post('/api/ezp/sequences/autodetect', async (ctx) => {
        const res = await autodetectSequenceCore(
            deps.getShowFolder(),
            (ctx.request.body as { fseq?: unknown } | undefined)?.fseq,
        );
        ctx.status = res.status;
        ctx.body = res.body;
    });

    router.post('/api/ezp/sequences/audio-metadata', async (ctx) => {
        const res = await audioMetadataCore(
            deps.getShowFolder(),
            (ctx.request.body as { audio?: unknown } | undefined)?.audio,
        );
        ctx.status = res.status;
        ctx.body = res.body;
    });

    router.post('/api/ezp/sequences/check', async (ctx) => {
        const res = await checkSongFilesCore(deps, ctx.request.body);
        ctx.status = res.status;
        ctx.body = res.body;
    });

    router.post('/api/ezp/sequences/batch-import', async (ctx) => {
        const body = ctx.request.body as
            { fseqNames?: unknown; companionAudioNames?: unknown; allowExistingAudio?: unknown } | undefined;
        const res = await batchImportSequencesCore(
            deps.getShowFolder(),
            deps,
            body?.fseqNames,
            body?.companionAudioNames,
            body?.allowExistingAudio,
        );
        ctx.status = res.status;
        ctx.body = res.body;
    });
}
