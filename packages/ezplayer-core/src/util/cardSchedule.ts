/**
 * Bake the show's schedule into the shape a card player understands.
 *
 * A controller that plays from its own SD card (the HinksPix) keeps one
 * schedule file per weekday, each a list of windows naming a playlist that
 * either loops until the window closes or plays once, and the playlist is a
 * flat list of sequences with a dark gap after each. No dates, no priorities,
 * no background sequence, no shuffle, no requests. This turns a week of the
 * EZPlayer schedule into that, so the card plays the same songs at the same
 * times, and says what it could not carry over.
 */

import type { CardScheduleMode } from '../types/ControllerOps';
import type { PlaylistRecord, ScheduledPlaylist, SequenceRecord } from '../types/DataTypes';
import { createShuffleList, getScheduleTimes, getSeqTimesMS, getStartEveryMS, priorityToNumber } from './schedulecomp';
import { isSequencePlayable } from './seqFilter';

export interface CardScheduleItem {
    /** The show's own sequence file name (`Carol.fseq`); distribution renames it per device. */
    sequence: string;
    /** Dark seconds after the item. Absent means the device's usual gap. */
    gapSeconds?: number;
}

export interface CardSchedulePlaylist {
    name: string;
    items: CardScheduleItem[];
}

export interface CardScheduleWindow {
    /** `HH:MM`, 24-hour, local time. */
    start: string;
    end: string;
    playlist: string;
    /** Repeat the playlist until the window closes; otherwise play it once. */
    loop: boolean;
}

export interface CardSchedule {
    mode: CardScheduleMode;
    playlists: CardSchedulePlaylist[];
    /** Seven lists, Sunday first; each day's windows in start order, never overlapping. */
    days: CardScheduleWindow[][];
    /** The week this covers, as local midnights (epoch ms). */
    from: number;
    to: number;
    /** What the card cannot do the way the show would, in the operator's terms. */
    warnings: string[];
}

export interface CardScheduleInput {
    mode: CardScheduleMode;
    sequences: SequenceRecord[];
    playlists: PlaylistRecord[];
    schedule: ScheduledPlaylist[];
    /** The week starts on this day. */
    now: number;
    /** Name of the one playlist an all-day bake writes. */
    playlistName: string;
    /** Longest playlist name the card stores, extension excluded. */
    maxNameLength?: number;
}

const WEEK_DAYS = 7;
const DEFAULT_NAME_LENGTH = 16;
/** A list longer than this is more than a card can be expected to hold. */
const MAX_PLAYLIST_ITEMS = 1000;

/** A playable sequence, by the name distribution sends it under. */
interface Song {
    id: string;
    name: string;
    durationMs: number;
    leadMs: number;
    trailMs: number;
}

/** What one scheduled occurrence plays, laid out the way the engine would. */
interface Program {
    items: { song: Song; gapMs: number }[];
    loop: boolean;
    /** Total length of the laid-out items, gaps included. */
    lengthMs: number;
}

interface Occurrence {
    sched: ScheduledPlaylist;
    start: number;
    end: number;
    tier: number;
    program: Program;
}

const baseName = (file: string): string => file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1);

function localMidnight(ms: number, dayOffset = 0): number {
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + dayOffset);
    return d.getTime();
}

/** Minutes into `day` as `HH:MM`; an end rounds up, and midnight at the end of the day reads 23:59. */
function hhmm(ms: number, day: number, roundUp: boolean): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    if (ms >= localMidnight(day, 1)) return '23:59';
    const d = new Date(ms);
    let minutes = d.getHours() * 60 + d.getMinutes();
    if (roundUp && (d.getSeconds() > 0 || d.getMilliseconds() > 0)) minutes++;
    minutes = Math.min(minutes, 23 * 60 + 59);
    return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** Playlist file names the card will store: short, plain, and unique. */
class Namer {
    private readonly used = new Set<string>();
    constructor(private readonly limit: number) {}
    name(wanted: string): string {
        const clean = wanted.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'Show';
        let candidate = clean.slice(0, this.limit);
        for (let n = 2; this.used.has(candidate.toLowerCase()); n++) {
            const suffix = `_${n}`;
            candidate = clean.slice(0, Math.max(1, this.limit - suffix.length)) + suffix;
        }
        this.used.add(candidate.toLowerCase());
        return candidate;
    }
}

/** Warnings once per wording, so a schedule that repeats all week says each thing one time. */
class Warnings {
    readonly lines: string[] = [];
    add(line: string): void {
        if (!this.lines.includes(line)) this.lines.push(line);
    }
}

function songsOf(sequences: SequenceRecord[]): Map<string, Song> {
    const out = new Map<string, Song>();
    for (const rec of sequences) {
        if (!isSequencePlayable(rec) || !rec.files?.fseq) continue;
        const t = getSeqTimesMS(rec);
        out.set(rec.id, {
            id: rec.id,
            name: baseName(rec.files.fseq),
            durationMs: t.totalSeqTimeMS || 1000,
            leadMs: t.startLeadToSeqMS,
            trailMs: t.endTrailFromSeqMS,
        });
    }
    return out;
}

/** Lay items out with the gap after each: the trail of one and the lead of the next. */
function layOut(songs: Song[], loop: boolean): Program {
    const items = songs.map((song, i) => {
        const next = songs[i + 1] ?? (loop ? songs[0] : undefined);
        return { song, gapMs: song.trailMs + (next?.leadMs ?? 0) };
    });
    return { items, loop, lengthMs: items.reduce((n, it) => n + it.song.durationMs + it.gapMs, 0) };
}

/**
 * What the engine would play for one occurrence: intro, the main list laid out
 * for the window (shuffle and interstitials included), outro. A list laid out
 * for the whole window plays once; a plain repeat loops.
 */
function programFor(
    s: ScheduledPlaylist,
    start: number,
    end: number,
    songs: Map<string, Song>,
    records: Map<string, SequenceRecord>,
    playlists: Map<string, PlaylistRecord>,
    warnings: Warnings,
): Program | undefined {
    const title = s.playlistTitle || s.title;
    const section = (playlistId?: string, sequenceId?: string): Song[] => {
        const pl = playlistId ? playlists.get(playlistId) : undefined;
        if (pl) return pl.items.map((i) => songs.get(i.id)).filter((x): x is Song => !!x);
        const one = !playlistId && sequenceId ? songs.get(sequenceId) : undefined;
        return one ? [one] : [];
    };
    const main = playlists.get(s.playlistId);
    if (!main) {
        warnings.add(`"${title}" names a playlist that is missing or suspended, so it was left out.`);
        return undefined;
    }
    const startEveryMs = getStartEveryMS(s);
    const onePass = startEveryMs > 0;

    let list: Song[];
    if (s.shuffle) {
        // The engine seeds its shuffle from the occurrence, so this is the same
        // order it would play; laid out for the whole window, it plays once.
        list = createShuffleList(main, start, end - start, records, onePass ? main.items.length : Infinity)
            .map((id) => songs.get(id))
            .filter((x): x is Song => !!x);
    } else {
        list = section(s.playlistId);
    }

    const every = Math.floor(s.interstitialEvery ?? 0);
    const inter = every >= 1 ? section(s.interstitialPlaylistId, s.interstitialSequenceId) : [];
    const repeats = !onePass && !!(s.loop || s.shuffle);
    let laidOut = !!s.shuffle;
    if (inter.length && list.length) {
        if (repeats && !s.shuffle) {
            const onceMs = list.reduce((n, song) => n + song.durationMs, 0);
            const reps = Math.max(1, Math.ceil((end - start) / Math.max(onceMs, 1)));
            const once = list;
            list = [];
            for (let r = 0; r < reps && list.length < MAX_PLAYLIST_ITEMS; r++) list.push(...once);
            laidOut = true;
        }
        const first = Math.max(0, Math.floor(s.interstitialFirstAfter ?? every));
        const withInter: Song[] = [];
        list.forEach((song, j) => {
            if (j >= first && (j - first) % every === 0) withInter.push(...inter);
            withInter.push(song);
        });
        list = withInter;
    }

    const pre = section(s.prePlaylistId, s.preSequenceId);
    const post = section(s.postPlaylistId, s.postSequenceId);
    if (!list.length && !pre.length && !post.length) {
        warnings.add(`"${title}" has nothing playable in it, so it was left out.`);
        return undefined;
    }

    if (onePass) {
        // A "start every" schedule plays one pass per slot, then waits for the
        // next slot it can make. The wait becomes the gap after the last item.
        const pass = layOut([...pre, ...list, ...post], false);
        const items: Program['items'] = [];
        let passStart = start;
        for (;;) {
            items.push(...pass.items.map((it) => ({ ...it })));
            const passEnd = passStart + pass.lengthMs;
            const k = Math.max(1, Math.ceil((passEnd - start) / startEveryMs));
            const nextSlot = start + k * startEveryMs;
            if (nextSlot >= end || items.length >= MAX_PLAYLIST_ITEMS) break;
            items[items.length - 1].gapMs += nextSlot - passEnd;
            passStart = nextSlot;
        }
        return { items, loop: false, lengthMs: items.reduce((n, it) => n + it.song.durationMs + it.gapMs, 0) };
    }

    const loop = repeats && !laidOut;
    if (loop && (pre.length || post.length)) {
        warnings.add(`"${title}" repeats, and the card plays its intro and outro on every pass, not once.`);
    }
    const program = layOut([...pre, ...list, ...post], loop);
    if (program.items.length > MAX_PLAYLIST_ITEMS) {
        program.items.length = MAX_PLAYLIST_ITEMS;
        warnings.add(`"${title}" was cut to ${MAX_PLAYLIST_ITEMS} items, as much as a card list can hold.`);
    }
    return program;
}

/** A once-through program from `elapsedMs` in: what is left to play after an interruption. */
function remainder(program: Program, elapsedMs: number): Program {
    if (program.loop || elapsedMs <= 0) return program;
    let t = 0;
    let i = 0;
    for (; i < program.items.length; i++) {
        const len = program.items[i].song.durationMs + program.items[i].gapMs;
        if (t + len > elapsedMs) break;
        t += len;
    }
    const items = program.items.slice(i);
    return { items, loop: false, lengthMs: items.reduce((n, it) => n + it.song.durationMs + it.gapMs, 0) };
}

/** The occurrence that plays now: best priority, then the one that began first unless a later one cuts in. */
function winner(covering: Occurrence[]): Occurrence | undefined {
    let best: Occurrence | undefined;
    for (const o of covering) {
        if (!best) {
            best = o;
            continue;
        }
        if (o.tier !== best.tier) {
            if (o.tier < best.tier) best = o;
            continue;
        }
        const later = o.start > best.start ? o : best;
        const earlier = later === o ? best : o;
        best = later.sched.hardCutIn ? later : earlier;
    }
    return best;
}

interface Segment {
    occ: Occurrence;
    start: number;
    end: number;
}

/** Cut the week into runs of one winning occurrence each, split at midnight. */
function segments(occurrences: Occurrence[], from: number, to: number): Segment[] {
    const bounds = new Set<number>([from, to]);
    for (let d = 0; d <= WEEK_DAYS; d++) bounds.add(localMidnight(from, d));
    for (const o of occurrences) {
        bounds.add(Math.max(from, o.start));
        bounds.add(Math.min(to, o.end));
    }
    const times = [...bounds].filter((t) => t >= from && t <= to).sort((a, b) => a - b);
    const out: Segment[] = [];
    for (let i = 0; i + 1 < times.length; i++) {
        const a = times[i];
        const b = times[i + 1];
        const win = winner(occurrences.filter((o) => o.start <= a && o.end >= b));
        if (!win) continue;
        const last = out[out.length - 1];
        if (last && last.occ === win && last.end === a && localMidnight(a) !== a) last.end = b;
        else out.push({ occ: win, start: a, end: b });
    }
    return out;
}

function emptyWeek(): CardScheduleWindow[][] {
    return Array.from({ length: WEEK_DAYS }, () => []);
}

/** Playlists shared by every window with the same content. */
class PlaylistSet {
    readonly playlists: CardSchedulePlaylist[] = [];
    private readonly byKey = new Map<string, string>();
    constructor(private readonly namer: Namer) {}
    add(wanted: string, items: CardScheduleItem[]): string {
        const key = JSON.stringify(items);
        const have = this.byKey.get(key);
        if (have) return have;
        const name = this.namer.name(wanted);
        this.playlists.push({ name, items });
        this.byKey.set(key, name);
        return name;
    }
}

function itemsOf(program: Program): CardScheduleItem[] {
    return program.items.map((it) => {
        const gap = Math.round(it.gapMs / 1000);
        return { sequence: it.song.name, ...(gap > 0 ? { gapSeconds: gap } : {}) };
    });
}

interface WeekContext {
    input: CardScheduleInput;
    songs: Map<string, Song>;
    records: Map<string, SequenceRecord>;
    playlists: Map<string, PlaylistRecord>;
}

function bakeWeek(ctx: WeekContext, from: number, warnings: Warnings, set: PlaylistSet): CardScheduleWindow[][] {
    const to = localMidnight(from, WEEK_DAYS);
    const days = emptyWeek();

    const occurrences: Occurrence[] = [];
    for (const s of ctx.input.schedule) {
        if (s.deleted || s.enabled === false || (s.scheduleType ?? 'main') !== 'main') continue;
        const { startTimeMS: start, endTimeMS: end } = getScheduleTimes(s);
        if (!(end > start) || end <= from || start >= to) continue;
        const program = programFor(s, start, end, ctx.songs, ctx.records, ctx.playlists, warnings);
        if (!program) continue;
        occurrences.push({ sched: s, start, end, tier: priorityToNumber[s.priority ?? 'normal'], program });
    }

    const parts = new Map<Occurrence, number>();
    for (const seg of segments(occurrences, from, to)) {
        const o = seg.occ;
        const title = o.sched.playlistTitle || o.sched.title;
        const day = localMidnight(seg.start);
        const startLabel = hhmm(seg.start, day, false);
        const endLabel = hhmm(seg.end, day, true);
        if (endLabel <= startLabel) continue;
        const n = (parts.get(o) ?? 0) + 1;
        parts.set(o, n);
        const program = remainder(o.program, seg.start - o.start);
        if (!program.items.length) continue;
        if (n > 1 && program.loop) {
            warnings.add(
                localMidnight(seg.start) === seg.start
                    ? `"${title}" runs past midnight; the card starts its list again at 00:00.`
                    : `"${title}" is interrupted by another schedule; the card starts its list again afterwards.`,
            );
        }
        days[new Date(seg.start).getDay()].push({
            start: startLabel,
            end: endLabel,
            playlist: set.add(title, itemsOf(program)),
            loop: program.loop,
        });
    }
    for (const d of days) d.sort((a, b) => a.start.localeCompare(b.start));
    return days;
}

/**
 * The card's week. `show` follows the schedule for the seven days from `now`,
 * weekday by weekday; `always` plays every song in the show all day, every day.
 */
export function bakeCardSchedule(input: CardScheduleInput): CardSchedule {
    const warnings = new Warnings();
    const limit = input.maxNameLength ?? DEFAULT_NAME_LENGTH;
    const from = localMidnight(input.now);
    const to = localMidnight(from, WEEK_DAYS);
    const songs = songsOf(input.sequences);

    if (input.mode === 'always') {
        const all = [...songs.values()].sort((a, b) => a.name.localeCompare(b.name));
        if (!all.length) warnings.add('The show has no playable sequences, so the card will play nothing.');
        const name = new Namer(limit).name(input.playlistName);
        const items = itemsOf(layOut(all, true));
        const days = emptyWeek().map(() => [{ start: '00:00', end: '23:59', playlist: name, loop: true }]);
        return { mode: 'always', playlists: [{ name, items }], days, from, to, warnings: warnings.lines };
    }

    const records = new Map<string, SequenceRecord>();
    for (const rec of input.sequences) if (songs.has(rec.id)) records.set(rec.id, rec);
    const playlists = new Map<string, PlaylistRecord>();
    for (const p of input.playlists) if (!p.deleted && p.enabled !== false) playlists.set(p.id, p);
    if (input.schedule.some((s) => !s.deleted && s.enabled !== false && s.scheduleType === 'background')) {
        warnings.add('Background schedules are not played by the card; it is dark between its windows.');
    }
    const ctx: WeekContext = { input, songs, records, playlists };

    const set = new PlaylistSet(new Namer(limit));
    const days = bakeWeek(ctx, from, warnings, set);
    if (!days.some((d) => d.length)) {
        warnings.add('Nothing is scheduled in the next seven days, so the card will play nothing.');
    }

    // The card knows weekdays, not dates: say when this week's answer stops being right.
    const nextSet = new PlaylistSet(new Namer(limit));
    const next = bakeWeek(ctx, to, new Warnings(), nextSet);
    const shape = (week: CardScheduleWindow[][], lists: CardSchedulePlaylist[]) =>
        JSON.stringify(
            week.map((d) => d.map((w) => [w.start, w.end, w.loop, lists.find((p) => p.name === w.playlist)?.items])),
        );
    if (shape(days, set.playlists) !== shape(next, nextSet.playlists)) {
        const last = new Date(to - 1);
        warnings.add(
            `The schedule changes after ${last.toLocaleDateString(undefined, { weekday: 'long' })} ${last.toLocaleDateString()}; send it again before then.`,
        );
    }
    if (new Date(from).getTimezoneOffset() !== new Date(to - 1).getTimezoneOffset()) {
        warnings.add("Clocks change this week and the card's clock does not; send the schedule again afterwards.");
    }

    return { mode: 'show', playlists: set.playlists, days, from, to, warnings: warnings.lines };
}
