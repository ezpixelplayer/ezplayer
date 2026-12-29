import type {
    PlaybackItemOrder,
    PlaybackPendingEntry,
    PlaybackStackEntry,
    PlaybackView,
    PlayingItem,
    PlaylistRecord,
    ScheduledPlaylist,
    ScheduleEndPolicy,
    SequenceRecord,
} from '../types/DataTypes';
import { DEFAULT_REPEAT_MATCH, repeatKeyFor, type RepeatMatch } from './repeatMatch';
import { isSequencePlayable } from './seqFilter';
import { type CalendarDay, epochFromWallTime, parseDayString, wallTimeAt } from './zonedTime';

// Module goals:
//   Deep understanding of the schedule - simulate a run
//     Provide a multi-granularity map for the UI of what happens and why in simulation
//   Actual execution
//     Make provision for interruptions, schedule changes, etc.; I/E incrementally
//     Show the user the internal thinking of the thing too, for interaction
//     Make prefetch requests during execution
//     Less granularity on things that are in the far future
//
// Things to do:
//   Support a start mid-schedule (this can be 2 flavors - simulate from that point, or simulate a late start)
//   List out everything that will happen (up to some end time)
//     This is a stack of all playlists that are now going or upcoming and where we are in them

// Note:
// FSEQ and audio are always aligned... but audio can be longer or shorter.
// Does the frame alignment matter?
//   No.  The time we have was computed from the number of frames.
//   If the audio doesn't all play, or there's a little time, meh.

// This seems like a lot of repetitive data structures, but:
//  ScheduledPlaylist / PlaylistRecord / SequenceRecord - what we're asked to do (UI edits these)
//  PlaybackItem - what we're considering doing (heap) or will soon consider (upcoming list)
//    This is created when a time range is loaded in.
//    This is a snapshot, it includes the expansion of shuffles.
//  PlaybackStateEntry - what we're actually doing within the candidate
//    This tracks an individual schedule's PlaybackItem.  Taken together within PlayerRunState
//  PlayAction - a thing to do from within a PlaybackStateEntry, not taking into account any others
//  PlayerRunState - Overall state w:
//    Stack of preempting playlists
//    Heap of prioritized ready events
//    Sorted list of future events
//  PlaybackLogDetail - what actually happened, item by item
//  PlayerStateSnapshot[] - current state, [0] is the top element

// TODO: Predictor of what's coming next, that sees ahead a bit into the schedule

// What is the manner by which it works?
//  There's a time-ordered list of things that will get considered
//    We obvs look at them a wee bit early... for prefetch, and for "up next"
//         ... that means materializing them.  When they become schedule candiates
//      They could be overridden or cancelled, however what if they are not?
//         The best info we have is that those should be prefetched, with priority based on time
//  There's a heap of things that could get started ... presence in the heap is based on the current time, priority selects
//  There's a stack of things that are occurring now, based on preemption.
//    Preempted ones don't actually start... they don't get inserted into the stack
//  There are occasions when it is decision time.
//    When a new thing comes off the heap and onto the stack
//    When a song / playlist finishes
//    At the end time of a playlist (in case of hard stop)
//    When an immediate request is received
//    When we are told to recalculate
//  Stack items recompute when they are pushed, resumed (popped), or recalculated

// xoroshiro128+ implementation in TypeScript
// Used below for shuffle playlists
export class Xoroshiro128Plus {
    private s0: bigint;
    private s1: bigint;

    static uuidToseed(uuid: string): bigint {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid)) return 0n;

        // Remove hyphens and lowercase (in case input varies)
        const hex = uuid.replace(/-/g, '').toLowerCase();

        // Take the full 128 bits (32 hex chars = 16 bytes)
        return BigInt('0x' + hex);
    }

    constructor(seed: bigint | number = Date.now()) {
        const seeded = this.seedSplit(seed);
        this.s0 = seeded[0];
        this.s1 = seeded[1];
    }

    private rotl(x: bigint, k: bigint): bigint {
        return ((x << k) | (x >> (64n - k))) & 0xffffffffffffffffn;
    }

    private seedSplit(seed: bigint | number): [bigint, bigint] {
        // Simple SplitMix64-like hash to split the seed
        let z = BigInt(seed) + 0x9e3779b97f4a7c15n;
        z = (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n;
        z = (z ^ (z >> 27n)) * 0x94d049bb133111ebn;
        const s0 = z ^ (z >> 31n);

        z = s0 + 0x9e3779b97f4a7c15n;
        z = (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n;
        z = (z ^ (z >> 27n)) * 0x94d049bb133111ebn;
        const s1 = z ^ (z >> 31n);

        return [s0 & 0xffffffffffffffffn, s1 & 0xffffffffffffffffn];
    }

    public nextBigInt(): bigint {
        const result = (this.s0 + this.s1) & 0xffffffffffffffffn;

        const s1 = this.s1 ^ this.s0;
        this.s0 = this.rotl(this.s0, 55n) ^ s1 ^ (s1 << 14n); // a, b
        this.s1 = this.rotl(s1, 36n); // c

        return result;
    }

    public next(): number {
        // Convert to a float in [0, 1)
        const result = this.nextBigInt();
        return Number(result >> 11n) / 9007199254740992; // 2^53
    }

    public nextInt(max: number): number {
        return Math.floor(this.next() * max);
    }

    public nextRange(min: number, max: number): number {
        return min + this.nextInt(max - min);
    }
}

export const priorityToNumber = {
    highest: 1,
    vhigh: 2,
    high: 3,
    medhigh: 4,
    medium: 5,
    normal: 5,
    medlow: 6,
    low: 7,
    vlow: 8,
    lowest: 9,
};

export interface SchedulerHeapItem {
    priorityTier: number;
    timeBasedPri: number; // If you want the playlist that is currently playing to continue, leave real time.
    // If you want the playlist that is up next to take over on time, negate these (via cutOffPrevious)
    cutOffPrevious: boolean;
}

export class SchedulerMinHeap<T extends SchedulerHeapItem> {
    private heap: T[];

    constructor() {
        this.heap = [];
    }

    findIndex(func: (e: T) => boolean) {
        for (let i = 0; i < this.heap.length; ++i) {
            if (func(this.heap[i])) return i;
        }
        return undefined;
    }

    findMatching(func: (e: T) => boolean) {
        const res: T[] = [];
        for (let i = 0; i < this.heap.length; ++i) {
            if (func(this.heap[i])) res.push(this.heap[i]);
        }
        return res;
    }

    get top(): T | undefined {
        return this.heap[0]; // Peek at the top element
    }

    static compare(i1: SchedulerHeapItem, i2: SchedulerHeapItem) {
        if (i1.priorityTier > i2.priorityTier) return 1;
        if (i1.priorityTier < i2.priorityTier) return -1;

        let i1t = i1.timeBasedPri;
        let i2t = i2.timeBasedPri;
        if (i1.cutOffPrevious) {
            i1t = -i1t;
        }
        if (i2.cutOffPrevious) {
            i2t = -i2t;
        }

        if (i1t > i2t) return 1;
        if (i1t < i2t) return -1;

        return 0;
    }

    updateTop(updateFn: (item: T) => void): void {
        if (this.heap.length === 0) return;

        updateFn(this.heap[0]); // Modify the top element
        this.bubbleDown(0); // Restore heap order
    }

    clone(): SchedulerMinHeap<T> {
        const copy = new SchedulerMinHeap<T>();
        copy.heap = [...this.heap];
        return copy;
    }

    deleteTop(): T | undefined {
        if (this.heap.length === 0) return undefined;
        const top = this.heap[0];
        const last = this.heap.pop();
        if (this.heap.length > 0 && last !== undefined) {
            this.heap[0] = last;
            this.bubbleDown(0);
        }
        return top;
    }

    deleteAt(index: number): T | undefined {
        const n = this.heap.length;
        if (index < 0 || index >= n) return undefined;

        const removed = this.heap[index];
        const last = this.heap.pop()!; // n > 0

        if (index < this.heap.length) {
            // Put last element into the hole
            this.heap[index] = last;

            // Decide whether to bubble up or down
            const parentIndex = index > 0 ? Math.floor((index - 1) / 2) : -1;
            if (parentIndex >= 0 && SchedulerMinHeap.compare(this.heap[index], this.heap[parentIndex]) < 0) {
                this.bubbleUp(index);
            } else {
                this.bubbleDown(index);
            }
        }

        return removed;
    }

    insert(item: T): void {
        this.heap.push(item);
        this.bubbleUp(this.heap.length - 1);
    }

    private bubbleUp(index: number): void {
        while (index > 0) {
            const parentIndex = Math.floor((index - 1) / 2);
            if (SchedulerMinHeap.compare(this.heap[index], this.heap[parentIndex]) >= 0) break;
            [this.heap[index], this.heap[parentIndex]] = [this.heap[parentIndex], this.heap[index]];
            index = parentIndex;
        }
    }

    private bubbleDown(index: number): void {
        const lastIndex = this.heap.length - 1;
        while (true) {
            const left = 2 * index + 1;
            const right = 2 * index + 2;
            let smallest = index;

            if (left <= lastIndex && SchedulerMinHeap.compare(this.heap[left], this.heap[smallest]) < 0) {
                smallest = left;
            }
            if (right <= lastIndex && SchedulerMinHeap.compare(this.heap[right], this.heap[smallest]) < 0) {
                smallest = right;
            }
            if (smallest === index) break;

            [this.heap[index], this.heap[smallest]] = [this.heap[smallest], this.heap[index]];
            index = smallest;
        }
    }
}

type Item = { id: string };

// The idea here is if you sync the playlist (nonshuffled), and it was edited, this is where you are now
export function mapCursorEfficient<I extends Item>(original: I[], target: I[], cursorIndex: number): number {
    const m = original.length;
    const n = target.length;

    // Trivial Case 1: Prefix is unchanged
    let prefixUnchanged = true;
    for (let i = 0; i < cursorIndex && i < n; i++) {
        if (original[i].id !== target[i].id) {
            prefixUnchanged = false;
            break;
        }
    }
    if (prefixUnchanged && cursorIndex <= n) {
        return cursorIndex;
    }

    // Trivial Case 2: Suffix is unchanged
    const suffixLen = m - cursorIndex;
    if (suffixLen <= n) {
        let suffixUnchanged = true;
        for (let i = 0; i < suffixLen; i++) {
            if (original[cursorIndex + i]?.id !== target[n - suffixLen + i]?.id) {
                suffixUnchanged = false;
                break;
            }
        }
        if (suffixUnchanged) {
            return n - suffixLen;
        }
    }

    let prev = Array(n + 1).fill(0);
    let curr = Array(n + 1).fill(0);

    // Initialize base case
    for (let j = 0; j <= n; j++) {
        prev[j] = j;
    }

    // Cursor tracking
    let cursorInTarget = cursorIndex <= m ? cursorIndex : n;

    for (let i = 1; i <= m; i++) {
        curr[0] = i;
        for (let j = 1; j <= n; j++) {
            if (original[i - 1].id === target[j - 1].id) {
                curr[j] = prev[j - 1];
            } else {
                curr[j] =
                    1 +
                    Math.min(
                        prev[j], // delete from original
                        curr[j - 1], // insert to original
                        prev[j - 1], // substitute
                    );
            }
        }

        // If we're at the cursor's row, update its position in target
        if (i === cursorIndex) {
            // Find the column (j) in this row that led to minimum cost
            let bestJ = 0;
            let bestCost = Infinity;
            for (let j = 0; j <= n; j++) {
                if (curr[j] < bestCost) {
                    bestCost = curr[j];
                    bestJ = j;
                }
            }
            cursorInTarget = bestJ;
        }

        // Swap rows for next iteration
        [prev, curr] = [curr, prev];
    }

    return cursorInTarget;
}

export function getTotalSeqTimeMS(rec: SequenceRecord) {
    return Math.round(
        Math.max(
            0,
            rec.work.length * 1000 + (rec.settings?.lead_time ?? 0) * 1000 + (rec.settings?.trail_time ?? 0) * 1000,
        ),
    );
}

export function getSeqTimesMS(rec: SequenceRecord) {
    const lead = rec.settings?.lead_time ?? 0;
    const trail = rec.settings?.trail_time ?? 0;

    return {
        startLeadToSeqMS: lead > 0 ? Math.round(lead * 1000) : 0,
        endTrailFromSeqMS: trail > 0 ? Math.round(trail * 1000) : 0,
        startTrimOffSeqMS: lead < 0 ? Math.round(lead * -1000) : 0,
        endTrimOffSeqMS: trail < 0 ? Math.round(trail * -1000) : 0,
        totalSeqTimeMS: getTotalSeqTimeMS(rec),
    };
}

export function seqsToMap(seqs: SequenceRecord[], errs: string[]) {
    const seqMap: Map<string, SequenceRecord> = new Map();
    for (const s of seqs) {
        if (s.deleted) continue;
        if (seqMap.has(s.id)) {
            errs.push(`Duplicate sequence ID in library: ${s.id}`);
            continue;
        }
        seqMap.set(s.id, s);
    }
    return seqMap;
}

export function playlistsToMap(pls: PlaylistRecord[], errs: string[], sMap: Map<string, SequenceRecord>) {
    const plMap: Map<string, PlaylistRecord> = new Map();
    for (const p of pls) {
        if (p.deleted) continue;
        if (plMap.has(p.id)) {
            errs.push(`Duplicate playlist ID in library: ${p.id}`);
            continue;
        }
        for (const s of p.items) {
            if (!sMap.has(s.id)) {
                errs.push(`Playlist ${p.title}(${p.id}) references nonexistent sequence ID ${s.id}`);
            }
        }
        plMap.set(p.id, p);
    }
    return plMap;
}

export function scheduleToMap(sched: ScheduledPlaylist[], errs: string[], plMap: Map<string, PlaylistRecord>) {
    const schedMap: Map<string, ScheduledPlaylist> = new Map();

    for (const s of sched) {
        if (s.deleted) continue;
        if (schedMap.has(s.id)) {
            errs.push(`Duplicate schedule ID in library: ${s.id}`);
            continue;
        }

        if (!plMap.has(s.playlistId)) {
            errs.push(`Schedule ${s.title}(${s.id}) references nonexistent playlist ID ${s.playlistId}`);
        }

        schedMap.set(s.id, s);
    }

    return schedMap;
}

/**
 * This is the total time of the playlist if played linearly.
 *   Real time can depend on how it is scheduled
 */
export function getPlaylistDurationMS(
    seqs: SequenceRecord[],
    pl: PlaylistRecord,
    errs: string[],
    smap?: Map<string, SequenceRecord>,
) {
    if (!smap) smap = seqsToMap(seqs, errs);
    let totalMS = 0;
    for (const sid of pl.items) {
        const seq = smap.get(sid.id);
        if (!seq) {
            errs.push(`In playlist ${pl.title}: Sequence library does not contain id ${sid.id}`);
            continue;
        }
        totalMS += getTotalSeqTimeMS(seq);
    }
    return {
        totalMS,
    };
}

/**
 * The calendar day a schedule (or one end of a repeat rule) is for on the player's
 * clock: the day string when there is one, else the day the epoch falls on in the zone.
 */
export function getScheduleDay(sched: { date: number; day?: string }, timeZone?: string): CalendarDay {
    const named = parseDayString(sched.day);
    if (named) return named;
    const w = wallTimeAt(sched.date, timeZone);
    return { year: w.year, month: w.month, day: w.day };
}

/**
 * When a schedule starts and ends. Its day and its "HH:MM" times (hours past 24 run
 * into later days) are wall-clock terms, read in `timeZone`: the player's zone, which
 * is this runtime's own when omitted.
 */
export function getScheduleTimes(sched: ScheduledPlaylist, timeZone?: string) {
    const day = getScheduleDay(sched, timeZone);
    const at = (timeString: string): number => {
        const [hour, minute, second = 0] = timeString.split(':').map(Number);
        return epochFromWallTime({ year: day.year, month: day.month, day: day.day, hour, minute, second }, timeZone);
    };
    return {
        startTimeMS: at(sched.fromTime),
        endTimeMS: at(sched.toTime), // This can be ignored in many cases (calculated)
    };
}

/** Spacing (ms) between starts of a "start every" schedule; 0 when it has none. */
export function getStartEveryMS(sched: ScheduledPlaylist): number {
    const m = sched.startEveryMinutes;
    if (!m || !Number.isFinite(m) || m <= 0) return 0;
    return Math.max(1000, Math.round(m * 60_000));
}

/** The first start of a "start every" schedule at or after `atOrAfter`; undefined once none is left. */
export function getNextStartEverySlot(
    sched: ScheduledPlaylist,
    atOrAfter: number,
    timeZone?: string,
): number | undefined {
    const every = getStartEveryMS(sched);
    if (!every) return undefined;
    const { startTimeMS, endTimeMS } = getScheduleTimes(sched, timeZone);
    const k = Math.max(0, Math.ceil((atOrAfter - startTimeMS) / every));
    const slot = startTimeMS + k * every;
    return slot < endTimeMS ? slot : undefined;
}

export type PlaybackLogDetailType =
    | 'Schedule Started'
    | 'Schedule Ended'
    | 'Schedule Stopped'
    | 'Schedule Suspended'
    | 'Schedule Resumed'
    | 'Schedule Deferred'
    | 'Schedule Prevented'
    | 'Playlist Started'
    | 'Playlist Ended'
    | 'Sequence Started'
    | 'Sequence Ended'
    | 'Sequence Paused'
    | 'Sequence Resumed'
    /** A scheduled playlist passed over a song that started too recently ({@link RepeatGuard}). */
    | 'Sequence Skipped';

export interface PlaybackLogDetail {
    /** What happened */
    eventType: PlaybackLogDetailType;

    /** Time this happened */
    eventTime: number;
    /** Push depth, in case it is interrupting something */
    stackDepth: number;

    /** Request ID if override command */
    requestId?: string;
    /** How the item came to play: by schedule, or by request (immediate or queued) */
    itemType?: 'Scheduled' | 'Immediate' | 'Queued';

    /**
     * If this is part of a scheduled item, this will be set
     * If it is not set, it must be an override command or something
     */
    scheduleId?: string;
    /** If this is part of a playlist, this will be set, otherwise it may be immediate */
    playlistId?: string;
    /**
     * If this is a sequence, this will be set.  Maybe other things get done sometime
     * or this represents the start/end and no sequence is there now
     */
    sequenceId?: string;

    ////
    //// Progress base point (interpret relative to actualStartTime)
    ////
    /* If this is a playlist, this is the section + entry index (0-based) */
    entryIntoPlaylist?: [number, number];
    /* If this is a resume, this will be nonzero */
    timeIntoSeqMS?: number;
    /** Set on sequence events of an interstitial rather than a playlist song. */
    interstitial?: boolean;
}

/** A simplified version of what play actions the player takes */
export interface PlayAction {
    /** The time at which action is to occur */
    atTime: number;
    /** Is this an "end" action (otherwise it is a start) */
    end: boolean;
    /** The seq ID (if applicable) */
    seqId?: string;
    /** The sequence record as captured when the owning item was populated. Resolve
     *  files and other detail from here so playback is unaffected by later updates. */
    seq?: SequenceRecord;
    /** Offset into the sequence (at atTime) */
    offsetMS?: number;
    /** Duration of the action - this is the amount remaining as of atTime, until another action would occur */
    durationMS?: number;
}

/** This is a cursor into a single playback state entry */
interface PlaybackCursor {
    /** Which part of the item (schedule can have intro/main/outro parts) */
    itemPart: number;
    /** Which item index within playlist */
    itemCursor: number;
    /** If part is cut off */
    endingPartEarly: boolean;
    /** Time when current playlist entry started (or resumed) */
    baseTime: number;
    /** Offset (ms) into the current sequence (at baseTime) */
    offsetInto: number;
    /** Item that this cursor indexes */
    item: PlaybackItem;
}

/**
 * Recently started songs, so a scheduled playlist can pass over one that just
 * played (typically because a viewer requested it). A repeat the schedule made
 * itself is left alone. Owned by the run state and cloned with its snapshots, so
 * predictions skip the same songs playback will.
 */
export class RepeatGuard {
    static readonly HISTORY_CAP = 100;
    static readonly DEFAULT_MAX_AGE_MS = 6 * 3600 * 1000;
    /** A start this long ago no longer counts, however few songs have started since: last
     *  night's closing songs are not "recent" when tonight's show opens. */
    maxAgeMs = RepeatGuard.DEFAULT_MAX_AGE_MS;
    /** Other songs that must start before a repeat; 0 = off. */
    spacing = 0;
    /** The song a sequence counts as (see `RepeatMatch`); the id itself until `setKeyOf`. Keys are
     *  remembered per sequence, since the same few hundred are asked for on every read-ahead. */
    keyOf = (seqId: string): string => {
        let key = this.keys.get(seqId);
        if (key === undefined) {
            key = this.keyFn(seqId);
            this.keys.set(seqId, key);
        }
        return key;
    };
    private keyFn: (seqId: string) => string = (seqId) => seqId;
    private keys = new Map<string, string>();
    /** Changes with the key function; a count made under an older epoch is stale. */
    keyEpoch = 0;

    setKeyOf(fn: (seqId: string) => string) {
        this.keyFn = fn;
        this.keys = new Map();
        this.keyEpoch++;
    }
    /** Most recent first. `scheduled`: started by a scheduled item rather than a request.
     *  `at`: start time on the run state's clock, so read-ahead ages entries as playback will. */
    recent: { seqId: string; key: string; scheduled: boolean; at: number }[] = [];

    clone(): RepeatGuard {
        const g = new RepeatGuard();
        g.spacing = this.spacing;
        g.maxAgeMs = this.maxAgeMs;
        g.keyFn = this.keyFn;
        g.keys = this.keys;
        g.keyEpoch = this.keyEpoch;
        g.recent = [...this.recent];
        return g;
    }

    noteStart(seqId: string, scheduled: boolean, at: number) {
        this.recent.unshift({ seqId, key: this.keyOf(seqId), scheduled, at });
        if (this.recent.length > RepeatGuard.HISTORY_CAP) this.recent.length = RepeatGuard.HISTORY_CAP;
    }

    /** Whether the two sequences count as the same song. */
    sameSong(a: string, b: string): boolean {
        return a === b || this.keyOf(a) === this.keyOf(b);
    }

    /** How many other songs have started since one that counts as `seqId` last did; undefined if
     *  none has, or if that start is more than `maxAgeMs` before `now`. */
    songsSince(seqId: string, now: number): number | undefined {
        const key = this.keyOf(seqId);
        const i = this.recent.findIndex((r) => r.key === key);
        if (i < 0 || now - this.recent[i].at > this.maxAgeMs) return undefined;
        return i;
    }

    /** Whether a playlist of `distinctSongs` should pass over `seqId`. The spacing is held to
     *  40% of the playlist's distinct songs (a shuffle already keeps a song half the playlist
     *  apart), so a short playlist is never starved by a long spacing. A song whose last start
     *  was scheduled too is never skipped: the schedule chose that repeat. */
    playlistShouldSkip(seqId: string, distinctSongs: number, now: number): boolean {
        const n = Math.min(this.spacing, Math.floor(distinctSongs * 0.4));
        if (n <= 0) return false;
        const since = this.songsSince(seqId, now);
        return since !== undefined && since < n && !this.recent[since].scheduled;
    }
}

function forkState<T extends object>(state: T): T {
    return Object.assign(Object.create(Object.getPrototypeOf(state)), state);
}

/**
 * State entry of playback as it goes, capable of tracking something as complex as a single multi-playlist schedule item
 * It is its own cursor (though other cursors can be created)
 */
class PlaybackStateEntry {
    constructor(pi: PlaybackItem, itemId: string) {
        this.item = pi;
        this.itemId = itemId;
        this.schedStartTime = pi.schedStart;
        this.schedEndTime = pi.schedEnd;
        this.seqSections = [pi.preSection, pi.mainSection, pi.postSection];
        this.seqDurs = [pi.preSectionDurs, pi.mainSectionDurs, pi.postSectionDurs];
    }

    clone() {
        // Everything here is shallow copy
        //  Schedule item and all the extracted IDs are read-only
        //  Cursors and times are read-only
        return forkState(this);
    }

    schedStartTime: number = 0; // Time when this was supposed to start
    schedEndTime: number = 0; // Time when this was supposed to end

    suspendTime?: number = undefined; // Time when suspended, indicates suspended

    item: PlaybackItem; // The expanded item, full instructions
    itemId: string = '';
    /** The owning run state's guard; set when pushed on its stack. */
    repeatGuard?: RepeatGuard = undefined;

    seqSections: [SequenceRecord[], SequenceRecord[], SequenceRecord[]];
    seqDurs: [number[], number[], number[]];

    // We make a lot of state transitions, one by one.  This means itemPart / itemCursor start at -1 and go to length
    // The state transition for sequence end is when we set offsetInto to 0 / item is ended / cursor goes up in a valid way
    //  Sequence start is when offset into goes up from 0, or the whole thing occurs, or it gets truncated
    itemPart: number = -1; // 0, 1, 2 = pre / main / post
    itemCursor: number = -1; // Entry number
    endingPartEarly: boolean = false; // If part is cut off so next can go

    // Time alignment - in case things got delayed since start
    baseTime: number = 0; // Time when this playlist item was started / resumed
    offsetInto: number = 0; // Offset into item at baseTime

    // When does outro start?
    //  'hardcut' - exactly when
    //  'seqboundearly' - if there is not time for one sequence
    //  'seqboundlate' - if there is
    //  'seqboundnearest' - at whichever sequence boundary is closer
    // Return undefined if this should play
    // Return 0 if outro should start now
    // Return >0 if outro should start part way into seq
    shouldStartOutro(currentTime: number, seqLen: number, offsetInto: number): number | undefined {
        const itemleft = seqLen - offsetInto;
        if (this.item.endPolicy === 'hardcut') {
            if (currentTime + itemleft > this.item.schedEnd - this.item.postSectionTotal) {
                return this.item.schedEnd - currentTime - this.item.postSectionTotal;
            }
            return undefined;
        }
        if (this.item.endPolicy === 'seqboundearly') {
            if (currentTime + itemleft > this.item.schedEnd - this.item.postSectionTotal) {
                return 0;
            }
            return undefined;
        }
        if (this.item.endPolicy === 'seqboundnearest') {
            // Decided between songs only: one that has started plays out.
            if (offsetInto >= 1) return undefined;
            // Start the next song if its midpoint falls before the outro; ending after it
            // is then closer to the target than ending now.
            if (currentTime + seqLen / 2 > this.item.schedEnd - this.item.postSectionTotal) {
                return 0;
            }
            return undefined;
        }
        // Seqboundlate
        if (currentTime >= this.item.schedEnd - this.item.postSectionTotal) {
            if (offsetInto < 1) return 0;
            return itemleft;
        }
        return undefined;
    }

    getCursor(): PlaybackCursor {
        return {
            itemCursor: this.itemCursor,
            itemPart: this.itemPart,
            endingPartEarly: this.endingPartEarly,
            baseTime: this.baseTime,
            offsetInto: this.offsetInto,
            item: this.item,
        };
    }

    addLog(depth: number, et: PlaybackLogDetailType, ctime: number, c: PlaybackCursor, log?: PlaybackLogDetail[]) {
        // Only this entry's own cursor, while it runs, is playback; other cursors are readahead.
        if (et === 'Sequence Started' && c === this && this.suspendTime === undefined) {
            const id = this.seqIdAt(c);
            if (id && !this.isInterstitialAt(c)) this.repeatGuard?.noteStart(id, c.item.itemType === 'Scheduled', ctime);
        }
        log?.push({
            eventType: et,
            eventTime: ctime,
            requestId: c.item.requestId,
            itemType: c.item.itemType,
            scheduleId: c.item.scheduleId,
            playlistId: c.item.playlistIds?.[c.itemPart],
            stackDepth: depth,
            sequenceId: this.seqIdAt(c),
            entryIntoPlaylist: [c.itemPart, c.itemCursor],
            timeIntoSeqMS: c.offsetInto,
            ...(et.startsWith('Sequence') && this.isInterstitialAt(c) ? { interstitial: true } : {}),
        });
    }

    /** Whether the cursor is on an interstitial of the main section. */
    private isInterstitialAt(c: PlaybackCursor): boolean {
        if (c.itemPart !== 1 || c.itemCursor < 0) return false;
        const flags = c.item.mainSectionInterstitial;
        return !!flags.length && !!flags[c.itemCursor % flags.length];
    }

    /**
     * Whether the interstitial under the cursor would be the last thing before the outro:
     * the song it leads into would not get to start. Such an interstitial is not played.
     */
    private interstitialStrands(c: PlaybackCursor, curTime: number): boolean {
        const it = c.item;
        const n = it.mainSection.length;
        let at = curTime;
        let i = c.itemCursor;
        for (let seen = 0; seen < n; ++seen) {
            if (i >= n) {
                if (!it.mainSectionLoop) return true;
                i = 0;
            }
            if (!it.mainSectionInterstitial[i]) {
                return this.shouldStartOutro(at, it.mainSectionDurs[i], 0) !== undefined;
            }
            at += it.mainSectionDurs[i];
            ++i;
        }
        return true;
    }

    private seqIdAt(c: PlaybackCursor): string | undefined {
        return this.seqSections[c.itemPart]?.[c.itemCursor % (this.seqSections[c.itemPart].length || 1)]?.id;
    }

    /** Whether a scheduled playlist should pass over the main-section song under the cursor. */
    private shouldSkipRepeat(c: PlaybackCursor, now: number): boolean {
        const g = this.repeatGuard;
        if (!g || g.spacing <= 0 || c.item.itemType !== 'Scheduled' || this.suspendTime !== undefined) return false;
        if (this.isInterstitialAt(c)) return false;
        const id = this.seqIdAt(c);
        return !!id && g.playlistShouldSkip(id, c.item.distinctMainCount(g), now);
    }

    nextItem(depth: number, c: PlaybackCursor, ctime: number, loop: boolean, log?: PlaybackLogDetail[]) {
        if (c.itemPart >= 0 && c.itemPart <= 2 && c.itemCursor >= 0) {
            this.addLog(depth, 'Sequence Ended', ctime, c, log);
        }
        ++c.itemCursor;
        if (loop && c.itemCursor >= this.seqSections[c.itemPart].length) c.itemCursor = 0;
        c.offsetInto = 0;
    }

    endCurrentPart(depth: number, c: PlaybackCursor, ctime: number, log?: PlaybackLogDetail[]) {
        if (c.itemPart >= 0 && c.itemPart <= 2 && this.seqSections[c.itemPart]?.length) {
            this.addLog(depth, 'Playlist Ended', ctime, c, log);
        }
        ++c.itemPart;
        c.itemCursor = -1;
        c.offsetInto = 0;
        c.endingPartEarly = false;
    }

    // Advance to time
    advanceToTime(
        c: PlaybackCursor,
        depth: number,
        runToTime: number, // We should finish everything up to here, not start anything
        out?: PlayAction[],
        paLimit?: number,
        log?: PlaybackLogDetail[],
        dbg?: boolean,
    ) {
        /*
        We start at -1, -1
        The transition to 0, -1 is trivial.
        The transition to 0, 0 is trivial IF the list is empty
        The transition to 0, 0 is not trivial if the list has stuff

        -1, -1 means we have not started at all
        0, -1 means that we have not started the playlist
        0,  0 means that we are in the item
        0,  1 means that we are done the whole list (assuming 1 thing)
        1, -1 means that we have not started the playlist

        Ending a part means we go to the next part but -1
        Starting a part means we go to index 0
        */

        const startNextPart = (ctime: number) => {
            c.itemCursor = 0;
            c.offsetInto = 0;
            if (c.itemPart <= 2 && this.seqSections[c.itemPart]?.length) {
                this.addLog(depth, 'Playlist Started', ctime, c, log);
            }
        };

        if (dbg && runToTime < c.baseTime + c.offsetInto) {
            console.log(`PSE running backwards by ${c.baseTime + c.offsetInto - runToTime}; ${Date.now() - runToTime}`);
        }
        // Bounds repeat skips to one pass of the main section.
        let repeatSkips = 0;

        if (runToTime > c.baseTime + c.offsetInto && this.suspendTime) {
            //This is bad but the prefetcher does it and we have taken steps to make that unimportant
            //console.log(`PSE running forwards while suspended ${c.baseTime + c.offsetInto-runToTime}; ${Date.now()-runToTime}`);
        }

        while (true) {
            const curTime = c.baseTime + c.offsetInto;
            if (curTime > runToTime) break;

            // Do any finish transitions, always
            if (
                c.itemPart >= 0 &&
                c.itemPart <= 2 &&
                (c.itemCursor >= this.seqSections[c.itemPart].length || c.endingPartEarly)
            ) {
                if (dbg) console.log('PSE endCurrentPart');
                this.endCurrentPart(depth, c, curTime, log);
                continue;
            }
            if (c.itemPart >= 3) {
                if (dbg) console.log('PSE is over');
                // This is over.
                out?.push({
                    end: true,
                    atTime: curTime,
                });
                break;
            }

            // Do any trivial transitions, always
            if (!this.seqSections[c.itemPart]?.length) {
                if (dbg) console.log('Trivial transition');
                startNextPart(curTime);
                this.endCurrentPart(depth, c, curTime, log);
                continue;
            }

            // See if we're at end time
            if (curTime >= runToTime) {
                if (dbg) console.log('PSE at runToTime');
                break;
            }
            // Limit output
            if (out !== undefined) {
                if (paLimit && out.length >= paLimit) {
                    if (dbg) console.log('PSE  output limit hit');
                    break;
                }
            }

            // Look for start transitions
            if (c.itemCursor < 0) {
                if (dbg) console.log('PSE starting next part');
                startNextPart(curTime);
            }

            const left = runToTime - curTime;

            // A missing/NaN/zero duration can't advance the clock; end the part rather than spin.
            if (!(this.getCurDurFor(c) > 0)) {
                if (dbg)
                    console.log(`PSE no usable duration at part ${c.itemPart} cursor ${c.itemCursor}; ending part`);
                this.endCurrentPart(depth, c, curTime, log);
                continue;
            }

            if (c.itemPart === 0) {
                // Pre list
                const itime = c.item.preSectionDurs[c.itemCursor];
                if (c.offsetInto === 0) {
                    if (dbg) console.log('PSE start intro because offset is 0');
                    this.addLog(depth, 'Sequence Started', c.baseTime, c, log);
                }
                if (itime - c.offsetInto > left) {
                    // Enough time in this to cover it
                    out?.push({
                        end: false,
                        atTime: curTime,
                        seqId: c.item.preSection[c.itemCursor]?.id,
                        seq: c.item.preSection[c.itemCursor],
                        offsetMS: c.offsetInto,
                        durationMS: itime - c.offsetInto,
                    });
                    c.offsetInto += left;
                    if (dbg) console.log('PSE reporting 1 sequence part in intro');
                    break; // Have exceeded
                }

                // Advance, use whole sequence
                out?.push({
                    end: false,
                    atTime: curTime,
                    seqId: c.item.preSection[c.itemCursor]?.id,
                    seq: c.item.preSection[c.itemCursor],
                    offsetMS: c.offsetInto,
                    durationMS: itime - c.offsetInto,
                });
                if (dbg) console.log('PSE reporting part of intro sequence and continuing to next');

                this.nextItem(depth, c, c.baseTime + itime, false, log);
                c.baseTime += itime;

                continue;
            } else if (c.itemPart === 1) {
                // Main (loop?)
                if (c.offsetInto === 0 && repeatSkips < this.seqSections[1].length && this.shouldSkipRepeat(c, curTime)) {
                    ++repeatSkips;
                    if (c === this) this.addLog(depth, 'Sequence Skipped', curTime, c, log);
                    ++c.itemCursor;
                    if (c.item.mainSectionLoop && c.itemCursor >= this.seqSections[1].length) c.itemCursor = 0;
                    continue;
                }
                const itime = c.item.mainSectionDurs[c.itemCursor % c.item.mainSectionDurs.length];

                // Advanced outro calculation
                const strands =
                    c.offsetInto === 0 &&
                    c.item.endPolicy !== 'hardcut' &&
                    this.isInterstitialAt(c) &&
                    this.interstitialStrands(c, curTime);
                if (strands) {
                    // Step over it; the song after it is then judged on its own.
                    const flags = c.item.mainSectionInterstitial;
                    while (c.itemCursor < flags.length && flags[c.itemCursor]) {
                        ++c.itemCursor;
                        if (c.item.mainSectionLoop && c.itemCursor >= flags.length) c.itemCursor = 0;
                    }
                    continue;
                }
                const shouldStartOutro = this.shouldStartOutro(c.baseTime + c.offsetInto, itime, c.offsetInto);
                if (shouldStartOutro === undefined) {
                    // No effect from outro yet
                    if (c.offsetInto === 0) {
                        if (dbg) console.log('PSE start sequence from main PL because offset is 0');
                        this.addLog(depth, 'Sequence Started', c.baseTime, c, log);
                    }

                    if (dbg) console.log('PSE setting part of main PL sequence');
                    out?.push({
                        end: false,
                        atTime: curTime,
                        seqId: c.item.mainSection[c.itemCursor]?.id,
                        seq: c.item.mainSection[c.itemCursor],
                        offsetMS: c.offsetInto,
                        durationMS: itime - c.offsetInto,
                    });

                    if (itime - c.offsetInto > left) {
                        if (dbg) console.log('PSE main sequence covers full run time');
                        // Enough time in c to cover it
                        c.offsetInto += left;
                        break;
                    }

                    // Advance
                    if (dbg) console.log('PSE needs part of next item');
                    this.nextItem(depth, c, c.baseTime + itime, c.item.mainSectionLoop, log);
                    c.baseTime += itime; // Use whole thing
                } else if (shouldStartOutro < 1) {
                    if (dbg) console.log('PSE going to outro');
                    // NOW!  (Do not indicate play sequence)
                    c.endingPartEarly = true;
                    c.baseTime += c.offsetInto;
                    if (c.offsetInto !== 0) {
                        c.offsetInto = 0;
                        this.nextItem(depth, c, c.baseTime + c.offsetInto, c.item.mainSectionLoop, log);
                    }
                    c.offsetInto = 0;
                    this.endCurrentPart(depth, c, curTime, log);
                    continue;
                } else {
                    // Outro is going to cut into this seq
                    if (c.offsetInto === 0) {
                        if (dbg) console.log('PSE outro going to cut off');
                        this.addLog(depth, 'Sequence Started', c.baseTime, c, log);
                    }
                    // Use up to outro
                    if (shouldStartOutro >= left) {
                        if (dbg) console.log('PSE no outro yet');
                        // We just adjust, no outro yet
                        out?.push({
                            end: false,
                            atTime: curTime,
                            seqId: c.item.mainSection[c.itemCursor]?.id,
                            seq: c.item.mainSection[c.itemCursor],
                            offsetMS: c.offsetInto,
                            durationMS: shouldStartOutro,
                        });
                        c.offsetInto += left;
                    } else {
                        // Use up the time until outro
                        if (dbg) console.log('Use up time until outro');
                        const useOutro = Math.max(0, shouldStartOutro);
                        if (useOutro > 0) {
                            out?.push({
                                end: false,
                                atTime: curTime,
                                seqId: c.item.mainSection[c.itemCursor]?.id,
                                seq: c.item.mainSection[c.itemCursor],
                                offsetMS: c.offsetInto,
                                durationMS: useOutro,
                            });
                            c.offsetInto += useOutro;
                        }
                        this.nextItem(depth, c, c.baseTime + c.offsetInto, c.item.mainSectionLoop, log);
                        c.endingPartEarly = true;
                    }
                }
            } else if (c.itemPart === 2) {
                // Post
                if (c.offsetInto === 0) {
                    if (dbg) console.log('PSE outro seq started');
                    this.addLog(depth, 'Sequence Started', c.baseTime, c, log);
                }

                // Advance, use this sequence
                if (dbg) console.log('PSE Use outro seq');
                const itime = c.item.postSectionDurs[c.itemCursor];
                out?.push({
                    end: false,
                    atTime: curTime,
                    seqId: c.item.postSection[c.itemCursor]?.id,
                    seq: c.item.postSection[c.itemCursor],
                    offsetMS: c.offsetInto,
                    durationMS: itime - c.offsetInto,
                });
                if (itime - c.offsetInto > left) {
                    if (dbg) console.log('PSE outro seq covers it');
                    // Enough time in c to cover it
                    c.offsetInto += left;
                    break;
                }
                // Advance
                this.nextItem(depth, c, c.baseTime + itime, false, log);
                c.baseTime += itime; // Use whole thing
            }
        }
    }

    noteScheduleEvent(
        depth: number,
        st: PlaybackCursor,
        currentTime: number,
        eventType: PlaybackLogDetailType,
        log?: PlaybackLogDetail[],
    ) {
        log?.push({
            eventType: eventType,
            scheduleId: st.item.scheduleId,
            playlistId: st.item.playlistIds?.[st.itemPart],
            requestId: st.item.requestId,
            itemType: st.item.itemType,
            eventTime: currentTime,
            stackDepth: depth,
            entryIntoPlaylist: [st.itemPart, st.itemCursor],
            timeIntoSeqMS: st.offsetInto,
        });
    }

    // Set to time, when created
    // Note that actualStart can be used as currentTime, for current or deferred start
    //  actualTime can be set to scheduled time and current to now, to pretend it started on time
    // How to represent a future time:
    //  actualStart will be in the future.  Current time is whatever.
    //  advanceToTime will do nothing
    initializeToTime(depth: number, actualStart: number, currentTime: number) {
        this.baseTime = actualStart;
        this.offsetInto = 0;

        // Skip ahead
        this.advanceToTime(this, depth, currentTime);
    }

    // This is called to abort
    stopAtTime(depth: number, currentTime: number, log?: PlaybackLogDetail[]) {
        let aborted = false;
        if (this.offsetInto > 0) {
            this.nextItem(depth, this, currentTime, false, log);
            aborted = true;
        }
        if (this.itemCursor >= 0) {
            this.endCurrentPart(depth, this, currentTime, log);
            aborted = true;
        }

        this.addLog(depth, aborted ? 'Schedule Stopped' : 'Schedule Ended', currentTime, this, log);
    }

    // This is called when another item is pushed over it
    suspendAtTime(depth: number, currentTime: number, logs?: PlaybackLogDetail[]) {
        this.advanceToTime(this, depth, currentTime);
        // Not sure if there is anything to do
        this.suspendTime = currentTime;
        if (this.offsetInto > 0) {
            this.addLog(depth, 'Sequence Paused', currentTime, this, logs);
        }
        this.noteScheduleEvent(depth, this, currentTime, 'Schedule Suspended', logs);
    }

    advancePausedTime(depth: number, currentTime: number, _logs?: PlaybackLogDetail[]) {
        const st = this.suspendTime ?? currentTime;
        this.suspendTime = currentTime;
        const delta = currentTime - st;

        if (this.item.keepToScheduleWhenPreempted) {
            // As if we kept going
            this.advanceToTime(this, depth, currentTime);
        } else {
            // As if we lost time
            this.baseTime += delta;
            this.advanceToTime(this, depth, currentTime);
        }
    }

    // This is called when the item is resumed
    resumeAtTime(depth: number, currentTime: number, logs?: PlaybackLogDetail[]) {
        this.advancePausedTime(depth, currentTime, logs);
        this.suspendTime = undefined;
        this.noteScheduleEvent(depth, this, currentTime, 'Schedule Resumed', logs);
        if (this.offsetInto > 0) {
            this.addLog(depth, 'Sequence Resumed', currentTime, this, logs);
        }
    }

    // List of things occurring next
    getUpcomingItems(
        depth: number,
        currentTime: number,
        readDuration: number,
        readNActions: number,
        dbg?: boolean,
    ): PlayAction[] {
        this.advanceToTime(this, depth, currentTime, undefined, undefined, undefined, dbg);
        const pa: PlayAction[] = [];
        this.advanceToTime(this.getCursor(), depth, currentTime + readDuration, pa, readNActions, undefined, dbg);
        return pa;
    }

    getCurDur() {
        if (this.itemPart > 2) return 0;
        return this.seqDurs[this.itemPart]?.[this.itemCursor] ?? 0;
    }

    /** Duration (ms) of the item under a cursor, with the main part's loop
     *  wrap applied. NaN when the part has no durations to index. */
    getCurDurFor(c: PlaybackCursor): number {
        if (c.itemPart < 0 || c.itemPart > 2) return NaN;
        const durs = this.seqDurs[c.itemPart];
        if (!durs?.length) return NaN;
        const idx = c.itemPart === 1 ? c.itemCursor % durs.length : c.itemCursor;
        return durs[idx] ?? NaN;
    }

    // Next things, next interruption time
    getNextGracefulInterruptionTime(depth: number, currentTime: number) {
        this.advanceToTime(this, depth, currentTime);
        if (this.item.preferHardCutIn) return currentTime;
        if (this.offsetInto === 0) return this.baseTime;
        return this.baseTime + this.getCurDur();
    }

    getNextDecisionTime(depth: number, currentTime: number, dbg?: boolean) {
        // Based on an item?
        if (dbg) console.log(`Times: ${this.baseTime}+${this.offsetInto} vs ${currentTime}`);
        const sdur = this.getUpcomingItems(depth, currentTime, 1, 1, dbg)[0]?.durationMS;
        if (sdur === undefined) {
            if (dbg) console.log(`Decision time - no upcoming items`);
            return currentTime; // This is it
        }

        // Based on hard cut out?
        let nextDecisionTime = currentTime + sdur;
        if (dbg) console.log(`Decision time forward by ${sdur}`);

        if (this.item.endPolicy === 'hardcut') {
            if (dbg) console.log(`Overridden by hardcut`);
            nextDecisionTime = Math.min(nextDecisionTime, this.item.schedEnd);
        }
        return nextDecisionTime;
    }

    shouldAbort(depth: number, currentTime: number) {
        const pa = this.getUpcomingItems(depth, currentTime, 1_000_000, 10);
        if (pa.filter((a) => !a.end).length === 0) {
            return true;
        }
        if (this.item.endPolicy === 'hardcut' && currentTime >= this.item.schedEnd) {
            return true;
        }
        return false;
    }

    // TODO: Reset the item and update
}

// Track items that we may start
let bakeCounter = 0;

class PlaybackItem implements SchedulerHeapItem {
    itemType?: 'Scheduled' | 'Immediate' | 'Queued';
    /** Distinguishes one baking of this item's song order from a later one. */
    readonly bake: number = ++bakeCounter;
    priorityTier: number = 10;
    timeBasedPri: number = 0;
    cutOffPrevious: boolean = false; // Tie breaker, which wins, existing (false) or new (true)?

    schedStart: number = 0;
    schedEnd: number = 0;
    /** The schedule's own start; `schedStart` is later for a "start every" pass after the first. */
    baseStart: number = 0;
    /** Spacing of a "start every" schedule, of which this item is one pass; 0 otherwise. */
    startEveryMS: number = 0;

    endPolicy?: ScheduleEndPolicy; // For schedules over alotted time, how to end?
    keepToScheduleWhenPreempted?: boolean; // Keep "running" when overriden

    hardCutIn?: boolean; // Should interrupt lower priority immediately
    preferHardCutIn?: boolean; // Set on, say, static, to allow others to preempt immediately
    itemId: string = ''; // This is for internal tracking, either the request ID or the schedule ID
    requestId?: string; // If it is a request

    scheduleId?: string = ''; // If this correlates to such
    playlistIds?: (string | undefined)[] = undefined; // If this correlates to such

    // Each section holds the SequenceRecords for its positions, captured at populate
    // time (the record carries its own id). Playback resolves detail (files, etc.)
    // per position from here rather than the live master map, so an in-flight item is
    // unaffected by later changes and each position can be reconciled on its own.
    // Durations stay a separate array — their length drives loop math and, for
    // shuffle, intentionally differs from the section length.
    preSection: SequenceRecord[] = [];
    preSectionDurs: number[] = [];
    postSection: SequenceRecord[] = [];
    postSectionDurs: number[] = [];
    postSectionTotal: number = 0;
    mainSection: SequenceRecord[] = [];
    mainSectionDurs: number[] = [];
    mainSectionLoop: boolean = false;
    /** Most songs a looped playlist is laid out to when interstitials are spliced in. */
    static readonly MAX_LAID_OUT_SONGS = 20000;
    /** Parallel to `mainSection`: true where the entry is an interstitial. Empty when there are none. */
    mainSectionInterstitial: boolean[] = [];

    /** Distinct songs in the main section, as the repeat guard counts them; kept until the guard's keys change. */
    distinctMainCount(guard: { keyOf: (seqId: string) => string; keyEpoch: number }): number {
        if (this.distinctMain?.epoch === guard.keyEpoch) return this.distinctMain.count;
        const inter = this.mainSectionInterstitial;
        const count = new Set(this.mainSection.filter((_s, i) => !inter[i]).map((s) => guard.keyOf(s.id))).size;
        this.distinctMain = { epoch: guard.keyEpoch, count };
        return count;
    }
    private distinctMain?: { epoch: number; count: number };
}

/**
 * Shuffled play order covering at least `minMS`, deterministic for a seed.
 * Picks are by playlist position, so a song listed twice comes up about twice
 * as often; the last half of the playlist's picks can't come up again yet, and
 * a song doesn't play twice in a row unless nothing else can.
 */
export function createShuffleList(
    plist: PlaylistRecord,
    seed: number,
    minMS: number,
    smap: Map<string, SequenceRecord>,
    /** Stop at this many picks even if `minMS` is not reached. */
    maxCount: number = Infinity,
): string[] {
    const rng = new Xoroshiro128Plus(BigInt(seed).valueOf() + Xoroshiro128Plus.uuidToseed(plist.id));
    for (let i = 0; i < 10; ++i) rng.nextInt(100);

    const items = plist.items;
    if (!items.length) return [];

    const ndontuse = Math.floor(items.length / 2);
    // Positions, oldest first, are exactly the last doNotUse.size selections.
    const doNotUse = new Set<number>();
    const sellist = items.map((_, i) => i);

    const selections: number[] = [];
    let totalMS = 0;
    while (totalMS < minMS && selections.length < maxCount) {
        // Put back in the mix
        while (doNotUse.size > ndontuse) {
            doNotUse.delete(selections[selections.length - doNotUse.size]);
        }
        if (!sellist.length) {
            sellist.push(...items.keys()); // Repopulate the list
        }
        const prevId = selections.length ? items[selections[selections.length - 1]].id : undefined;
        const freeOther = (i: number) => !doNotUse.has(i) && items[i].id !== prevId;
        if (prevId !== undefined && maxCount > items.length && !sellist.some(freeOther)) {
            // Only copies of the song that just played are left; start the next
            // pass early. Not when one pass was asked for: it plays every entry.
            const inList = new Set(sellist);
            for (const i of items.keys()) if (!inList.has(i)) sellist.push(i);
        }
        // A free position always exists: held-back positions in sellist are
        // older than every pick since it was refilled, so the trim frees them first.
        const avoidPrev = sellist.some(freeOther);
        while (true) {
            const pick = rng.nextInt(sellist.length);
            const pos = sellist[pick];
            if (doNotUse.has(pos) || (avoidPrev && items[pos].id === prevId)) {
                continue;
            }
            doNotUse.add(pos);
            selections.push(pos);
            if (pick < sellist.length - 1) {
                sellist[pick] = sellist.pop()!;
            } else {
                sellist.pop();
            }
            const s = smap.get(items[pos].id);
            const len = s ? getSeqTimesMS(s).totalSeqTimeMS || 1000 : 1000;
            totalMS += len;
            break;
        }
    }
    return selections.map((pos) => items[pos].id);
}

export interface PlaybackStateSnapshot {
    requestId?: string;
    scheduleId?: string; // Which schedule it is
    itemId: string;

    // Which of the playlists, and supporting evidence
    playlistNumber: number; // 0 for head, 1 for main, 2 for tail
    playlistIds: string[];
    playlistDurations: number[];

    seqIdx: number; // Index into the sequences, -1 and off the end can occur
    offsetInto: number; // ms into the sequence

    atTime: number; // Current time or suspend time
}

export type PlaybackActions =
    | {
          type: 'scheduled';
          actions: PlayAction[];
          schedStart: number;
          schedEnd: number;
          scheduleId: string;
      }
    | {
          type: 'interactive';
          actions: PlayAction[];
          requestId: string;
          startTime: number;
          seqId?: string;
          playlistId?: string;
          scheduleId?: string;
      };

export interface InteractivePlayCommand {
    immediate: boolean;
    startTime: number;
    seqId?: string;
    playlistId?: string;
    scheduleId?: string;
    requestId: string;
    /** Playlist play only: loop the main section instead of a single pass. */
    loop?: boolean;
}

export interface UpcomingPlaybackActions {
    // Actions for current playlist
    curPLActions?: PlaybackActions;
    stackedPLActions?: PlaybackActions[];
    heapSchedules?: PlaybackActions[];

    upcomingSchedules?: PlaybackActions[];

    interactive?: PlaybackActions[];
}

export class PlayerRunState {
    currentTime: number = 0;

    stack: PlaybackStateEntry[] = []; // This is what's currently in process
    stackById: Map<string, PlaybackStateEntry> = new Map();

    // This heap is just a way to prioritize things to update the stack when the stack is at a good spot to do it...
    //   Items that are in the future are not in this heap, just ones that are current but not running.
    heap: SchedulerMinHeap<PlaybackItem> = new SchedulerMinHeap(); // This is things to choose from when something ends
    heapById: Map<string, PlaybackItem> = new Map();

    upcomingOccurrences: PlaybackItem[] = []; // Things to add as time passes
    upcomingById: Map<string, PlaybackItem> = new Map();

    sequences: SequenceRecord[] = [];
    sequencesById: Map<string, SequenceRecord> = new Map();
    playlists: PlaylistRecord[] = [];
    playlistsById: Map<string, PlaylistRecord> = new Map();
    schedules: ScheduledPlaylist[] = [];
    schedulesById: Map<string, ScheduledPlaylist> = new Map();

    interactiveQueue: InteractivePlayCommand[] = [];
    immediateItem?: InteractivePlayCommand = undefined;

    /** Schedule IDs that were manually stopped, mapped to their end time.
     *  Entries are pruned once currentTime passes the end time. */
    stoppedIds: Map<string, number> = new Map();

    /** Recent starts; carry it over when replacing the run state. */
    repeatGuard: RepeatGuard = new RepeatGuard();
    private matchSetting: RepeatMatch = DEFAULT_REPEAT_MATCH;
    /** What counts as the same song for the repeat guard. */
    get repeatMatch(): RepeatMatch {
        return this.matchSetting;
    }
    set repeatMatch(m: RepeatMatch) {
        if (m === this.matchSetting) return;
        this.matchSetting = m;
        this.installRepeatKey();
    }
    private installRepeatKey() {
        this.repeatGuard.setKeyOf((seqId) => repeatKeyFor(this.sequencesById.get(seqId), this.matchSetting) ?? seqId);
    }

    /**
     * `timeZone`: the zone the schedule's days and times are read in. Omitted on the
     * player, whose own zone it is; a simulation elsewhere passes the player's.
     */
    constructor(
        currentTime: number,
        readonly timeZone?: string,
    ) {
        this.currentTime = currentTime;
    }

    /** Shallow snapshot: clones mutable run state (stack, heap, upcoming, queues)
     *  but shares reference data (sequences, playlists, schedules) which are not
     *  altered during readahead. The returned copy can be advanced independently. */
    snapshot(): PlayerRunState {
        const copy = new PlayerRunState(this.currentTime, this.timeZone);

        // Clone stack entries (each tracks cursor position into read-only PlaybackItems)
        copy.stack = this.stack.map((e) => e.clone());
        copy.stackById = new Map();
        copy.repeatGuard = this.repeatGuard.clone();
        for (const e of copy.stack) {
            copy.stackById.set(e.itemId, e);
            e.repeatGuard = copy.repeatGuard;
        }

        // Clone heap (items get popped/inserted during runUntil)
        copy.heap = this.heap.clone();
        copy.heapById = new Map(this.heapById);

        // Clone upcoming list (items move to heap as time passes)
        copy.upcomingOccurrences = [...this.upcomingOccurrences];
        copy.upcomingById = new Map(this.upcomingById);

        // Clone interactive queue (items consumed during runUntil)
        copy.interactiveQueue = [...this.interactiveQueue];
        copy.immediateItem = this.immediateItem;

        // Clone stoppedIds (mutated by stop commands)
        copy.stoppedIds = new Map(this.stoppedIds);

        // Share reference data (not mutated during readahead)
        copy.sequences = this.sequences;
        copy.sequencesById = this.sequencesById;
        copy.playlists = this.playlists;
        copy.playlistsById = this.playlistsById;
        copy.schedules = this.schedules;
        copy.schedulesById = this.schedulesById;

        return copy;
    }

    setUpSequences(
        seqs: SequenceRecord[],
        playlists: PlaylistRecord[],
        schedules: ScheduledPlaylist[],
        errs: string[],
    ) {
        this.#setMasterData(seqs, playlists, schedules, errs);
    }

    /** Install sequence/playlist/schedule master data, replacing whatever is present.
     *  Only the master arrays and maps are written; runtime state is not touched. */
    #setMasterData(
        seqs: SequenceRecord[],
        playlists: PlaylistRecord[],
        schedules: ScheduledPlaylist[],
        errs: string[],
    ) {
        this.sequences = seqs.filter(isSequencePlayable).map((s) => {
            return { ...s };
        });
        this.sequencesById = seqsToMap(this.sequences, errs);
        this.installRepeatKey();
        this.playlists = playlists
            .filter((p) => p.deleted !== true)
            .map((p) => {
                return { ...p };
            });
        this.playlistsById = playlistsToMap(this.playlists, errs, this.sequencesById);
        this.schedules = schedules
            .filter((s) => s.deleted !== true)
            .map((s) => {
                return { ...s };
            });
        this.schedules.sort(
            (a, b) => getScheduleTimes(a, this.timeZone).startTimeMS - getScheduleTimes(b, this.timeZone).startTimeMS,
        );
        this.schedulesById = scheduleToMap(this.schedules, errs, this.playlistsById);
    }

    /**
     * Adopt updated sequence/playlist/schedule data into a running state. The master
     * maps become current truth.
     *
     * Heap and upcoming occurrences carry no cursor, so they are discarded and rebuilt
     * from the new data over [refillStart, refillEnd] (the currently loaded window).
     * The stack and manually-stopped ids are skipped during the refill, and interactive
     * requests whose target no longer exists are dropped.
     *
     * The stack keeps its captured per-position records, so what is playing is
     * unaffected — except that an active scheduled entry whose end time moved has it
     * accepted, and one whose schedule was deleted is wound down to end. Start-time,
     * playlist, priority and other edits to a running schedule are left frozen; reload
     * applies those.
     */
    applyDataUpdate(
        seqs: SequenceRecord[],
        playlists: PlaylistRecord[],
        schedules: ScheduledPlaylist[],
        errs: string[],
        refillStart: number,
        refillEnd: number,
    ) {
        this.#setMasterData(seqs, playlists, schedules, errs);
        this.#reconcileActiveSchedules();

        this.heap = new SchedulerMinHeap<PlaybackItem>();
        this.heapById = new Map();
        this.upcomingOccurrences = [];
        this.upcomingById = new Map();

        this.interactiveQueue = this.interactiveQueue.filter((q) => this.#requestResolves(q));
        if (this.immediateItem && !this.#requestResolves(this.immediateItem)) {
            this.immediateItem = undefined;
        }

        this.addTimeRangeToSchedule(refillStart, refillEnd);
    }

    /** Reconcile active stack entries against the new schedule data. A scheduled entry
     *  whose schedule was deleted is wound down by bringing its end to now (the entry's
     *  endPolicy then governs how it stops); one whose end time moved has it accepted,
     *  unless it was stopped by hand and is winding down. Start-time, playlist, priority
     *  and other edits are left frozen — reload applies those. Safe on suspended entries
     *  too: a lowered end just takes effect on resume. */
    #reconcileActiveSchedules() {
        for (const entry of this.stack) {
            if (entry.item.itemType !== 'Scheduled' || !entry.item.scheduleId) continue;
            const sched = this.schedulesById.get(entry.item.scheduleId);
            if (!sched) {
                entry.item.schedEnd = Math.min(entry.item.schedEnd, this.currentTime);
                entry.schedEndTime = entry.item.schedEnd;
                continue;
            }
            const times = getScheduleTimes(sched, this.timeZone);
            if (times.startTimeMS !== entry.item.baseStart) continue; // start moved → reload
            // A graceful stop works by bringing the end in; the schedule's own end must not undo it.
            if (this.stoppedIds.has(entry.item.itemId)) continue;
            if (times.endTimeMS !== entry.item.schedEnd) {
                entry.item.schedEnd = times.endTimeMS;
                entry.schedEndTime = times.endTimeMS;
            }
        }
    }

    /** Whether an interactive request still points at data that exists. */
    #requestResolves(cmd: InteractivePlayCommand): boolean {
        if (cmd.seqId !== undefined) return this.sequencesById.has(cmd.seqId);
        if (cmd.playlistId !== undefined) return this.playlistsById.has(cmd.playlistId);
        if (cmd.scheduleId !== undefined) return this.schedulesById.has(cmd.scheduleId);
        return true;
    }

    /** File paths pinned by loaded playback items (stack, heap, upcoming), counted
     *  from each item's captured sequence detail. Feeds old-file GC: a file present
     *  here is still needed by something the player has loaded, even if its sequence
     *  has since been changed or removed from the master data. */
    referencedFileCounts(): Map<string, number> {
        const counts = new Map<string, number>();
        const add = (f?: string) => {
            if (f) counts.set(f, (counts.get(f) ?? 0) + 1);
        };
        const addItem = (it: PlaybackItem) => {
            for (const seq of [...it.preSection, ...it.mainSection, ...it.postSection]) {
                add(seq.files?.fseq);
                add(seq.files?.audio);
                add(seq.files?.video);
                add(seq.files?.thumb);
            }
        };
        for (const e of this.stack) addItem(e.item);
        for (const it of this.heapById.values()) addItem(it);
        for (const it of this.upcomingOccurrences) addItem(it);
        return counts;
    }

    #addToHeap(sc: PlaybackItem) {
        this.heapById.set(sc.itemId, sc);
        this.heap.insert(sc);
    }

    get #stackTop() {
        if (!this.depth) return undefined;
        return this.stack[this.depth - 1];
    }
    #stackPop() {
        const e = this.stack.pop();
        if (e) {
            this.stackById.delete(e.itemId);
        }
        return;
    }
    #stackPush(e: PlaybackStateEntry) {
        e.repeatGuard = this.repeatGuard;
        this.stackById.set(e.itemId, e);
        this.stack.push(e);
    }

    /** The sequences of a schedule section: a playlist's, or else a single sequence. */
    #resolveSection(playlistId?: string, sequenceId?: string): SequenceRecord[] {
        const pl = playlistId ? this.playlistsById.get(playlistId) : undefined;
        if (pl) {
            return pl.items.map((i) => this.sequencesById.get(i.id)).filter((seq): seq is SequenceRecord => !!seq);
        }
        const seq = !playlistId && sequenceId ? this.sequencesById.get(sequenceId) : undefined;
        return seq ? [seq] : [];
    }

    /** `slotStart`: the start of this pass of a "start every" schedule, when it is not the first. */
    #populatePlaybackScheduleItem(sc: PlaybackItem, s: ScheduledPlaylist, slotStart?: number) {
        const times = getScheduleTimes(s, this.timeZone);
        sc.itemType = 'Scheduled';
        sc.priorityTier = priorityToNumber[s.priority ?? 'medium'];
        sc.baseStart = times.startTimeMS;
        sc.schedStart = slotStart ?? times.startTimeMS;
        sc.timeBasedPri = sc.schedStart;
        sc.schedEnd = times.endTimeMS;
        sc.startEveryMS = getStartEveryMS(s);
        sc.scheduleId = s.id;
        sc.itemId = s.id;
        sc.playlistIds = [s.prePlaylistId, s.playlistId, s.postPlaylistId];

        sc.preferHardCutIn = s.preferHardCutIn;
        sc.hardCutIn = s.hardCutIn;
        sc.endPolicy = s.endPolicy;
        sc.keepToScheduleWhenPreempted = s.keepToScheduleWhenPreempted;

        const dur = (seq: SequenceRecord) => getSeqTimesMS(seq).totalSeqTimeMS || 1000;

        sc.preSection = this.#resolveSection(s.prePlaylistId, s.preSequenceId);
        sc.preSectionDurs = sc.preSection.map(dur);
        sc.postSection = this.#resolveSection(s.postPlaylistId, s.postSequenceId);
        sc.postSectionDurs = sc.postSection.map(dur);
        sc.postSectionTotal = sc.postSectionDurs.reduce((a, b) => a + b, 0);

        // A "start every" pass plays the playlist once; the next pass is armed when it ends.
        const onePass = sc.startEveryMS > 0;
        sc.mainSectionLoop = !onePass && !!(s.loop || s.shuffle);

        let songs: SequenceRecord[] = [];
        const mainpl = this.playlistsById.get(s.playlistId);
        if (mainpl) {
            if (s.shuffle) {
                songs = createShuffleList(
                    mainpl,
                    sc.schedStart,
                    sc.schedEnd - sc.schedStart,
                    this.sequencesById,
                    onePass ? mainpl.items.length : Infinity,
                )
                    .map((id) => this.sequencesById.get(id))
                    .filter((seq): seq is SequenceRecord => !!seq);
            } else {
                songs = this.#resolveSection(s.playlistId);
            }
        }

        const every = Math.floor(s.interstitialEvery ?? 0);
        const inter = every >= 1 ? this.#resolveSection(s.interstitialPlaylistId, s.interstitialSequenceId) : [];
        if (!inter.length || !songs.length) {
            sc.mainSection = songs;
            sc.mainSectionInterstitial = [];
        } else {
            // The count of songs runs through the whole schedule, so a looped playlist is laid
            // out for the full duration instead of wrapping (a shuffle already is).
            if (sc.mainSectionLoop && !s.shuffle) {
                const onceMS = songs.reduce((a, seq) => a + dur(seq), 0);
                const reps = Math.ceil((sc.schedEnd - sc.schedStart) / Math.max(onceMS, 1));
                const maxReps = Math.max(1, Math.floor(PlaybackItem.MAX_LAID_OUT_SONGS / songs.length));
                const once = songs;
                songs = [];
                for (let r = 0; r < Math.min(Math.max(reps, 1), maxReps); ++r) songs.push(...once);
            }
            const first = Math.max(0, Math.floor(s.interstitialFirstAfter ?? every));
            sc.mainSection = [];
            sc.mainSectionInterstitial = [];
            songs.forEach((song, j) => {
                if (j >= first && (j - first) % every === 0) {
                    for (const i of inter) {
                        sc.mainSection.push(i);
                        sc.mainSectionInterstitial.push(true);
                    }
                }
                sc.mainSection.push(song);
                sc.mainSectionInterstitial.push(false);
            });
        }
        sc.mainSectionDurs = sc.mainSection.map(dur);
    }

    #populatePlaybackInteractiveItem(sc: PlaybackItem, ipc: InteractivePlayCommand, ct: number) {
        sc.schedStart = ipc.startTime <= 0 ? ct : ipc.startTime;
        sc.schedEnd = sc.schedStart + 24 * 3600 * 1000; // Maybe calculate; maybe a setting
        if (ipc.scheduleId) {
            sc.scheduleId = ipc.scheduleId;
            const s = this.schedulesById.get(ipc.scheduleId);
            if (!s) return;
            this.#populatePlaybackScheduleItem(sc, s);
            const dur = sc.schedEnd - sc.schedStart;
            sc.schedStart = ipc.startTime <= 0 ? ct : ipc.startTime;
            sc.schedEnd = sc.schedStart + dur;
        } else if (ipc.playlistId) {
            sc.playlistIds = [undefined, ipc.playlistId, undefined];
            sc.mainSection = [];
            sc.mainSectionLoop = !!ipc.loop;

            const mainpl = this.playlistsById.get(ipc.playlistId);
            if (mainpl) {
                for (let i = 0; i < mainpl.items.length; ++i) {
                    const seq = this.sequencesById.get(mainpl.items[i].id);
                    if (!seq) continue;
                    sc.mainSection.push(seq);
                    const it = getSeqTimesMS(seq).totalSeqTimeMS || 1000;
                    sc.mainSectionDurs.push(it);
                }
            }
        } else if (ipc.seqId) {
            sc.playlistIds = [undefined, undefined, undefined];
            sc.mainSection = [];
            sc.mainSectionLoop = false;

            const seq = this.sequencesById.get(ipc.seqId);
            if (seq) {
                sc.mainSection.push(seq);
                const it = getSeqTimesMS(seq).totalSeqTimeMS || 1000;
                sc.mainSectionDurs.push(it);
            }
        }
        sc.cutOffPrevious = ipc.immediate ? true : false;
        sc.hardCutIn = ipc.immediate ? true : false;
        sc.priorityTier = ipc.immediate ? 1 : 2;
        sc.timeBasedPri = ipc.startTime;
        sc.itemId = ipc.requestId;
        sc.requestId = ipc.requestId;
        sc.itemType = ipc.immediate ? 'Immediate' : 'Queued';
    }

    isAlreadyLoaded(scheduleId: string) {
        if (this.stoppedIds.has(scheduleId)) return true; // Manually stopped, not yet expired
        if (this.upcomingById.has(scheduleId)) return true;
        if (this.heapById.has(scheduleId)) return true;
        if (this.stackById.has(scheduleId)) return true;
        return false;
    }

    //  Feeding in the whole schedule and a time range to update the relevant part
    addTimeRangeToSchedule(start: number, end: number, preferStartingNew: boolean = true) {
        // Prune expired stopped entries so future occurrences can start
        for (const [id, endTime] of this.stoppedIds) {
            if (endTime <= this.currentTime) this.stoppedIds.delete(id);
        }

        // Filter to time window
        const itemsToAdd: ScheduledPlaylist[] = [];
        for (const s of this.schedules) {
            if (s.deleted) continue;
            const times = getScheduleTimes(s, this.timeZone);
            if (times.startTimeMS >= end) break;
            if (times.endTimeMS <= start) continue;
            itemsToAdd.push(s);
        }

        // See if this is past, future, or current based on our currentTime
        for (const s of itemsToAdd) {
            if (this.isAlreadyLoaded(s.id)) continue;

            const times = getScheduleTimes(s, this.timeZone);

            if (times.endTimeMS <= this.currentTime) {
                continue;
            }

            // "Start every": only starts still to come are loaded, so loading (or reloading
            // after an edit) part way through never adds a start of its own.
            let slot: number | undefined = undefined;
            if (getStartEveryMS(s)) {
                slot = getNextStartEverySlot(s, this.currentTime, this.timeZone);
                if (slot === undefined) continue;
            }

            const pi = new PlaybackItem();
            this.#populatePlaybackScheduleItem(pi, s, slot);
            pi.itemType = 'Scheduled';
            pi.cutOffPrevious = preferStartingNew;
            this.#addScheduledItem(pi);
        }
    }

    #addScheduledItem(pi: PlaybackItem) {
        if (pi.schedStart > this.currentTime) {
            if (!this.upcomingById.has(pi.itemId)) {
                // Kept in start order: the head is the next decision time.
                let at = this.upcomingOccurrences.length;
                while (at > 0 && this.upcomingOccurrences[at - 1].schedStart > pi.schedStart) --at;
                this.upcomingOccurrences.splice(at, 0, pi);
                this.upcomingById.set(pi.itemId, pi);
            }
        } else {
            if (!this.heapById.has(pi.itemId)) {
                this.#addToHeap(pi);
            }
        }
    }

    /** When a pass of a "start every" schedule ends, load its next start, read from the
     *  schedule as it is now. Starts that came due during the pass are skipped. */
    #armNextStartEvery(ended: PlaybackItem) {
        if (ended.itemType !== 'Scheduled' || !ended.startEveryMS || !ended.scheduleId) return;
        if (this.isAlreadyLoaded(ended.itemId)) return; // includes stopped by hand
        const s = this.schedulesById.get(ended.scheduleId);
        if (!s) return;
        const slot = getNextStartEverySlot(s, Math.max(this.currentTime, ended.schedStart + 1), this.timeZone);
        if (slot === undefined) return;

        const pi = new PlaybackItem();
        this.#populatePlaybackScheduleItem(pi, s, slot);
        pi.cutOffPrevious = ended.cutOffPrevious;
        this.#addScheduledItem(pi);
    }

    get depth() {
        return this.stack.length;
    }

    /** True when there is live, imminent, or queued playback that a rebuild would disrupt. */
    get isPlaying() {
        return this.stack.length > 0 || !!this.immediateItem || this.interactiveQueue.length > 0;
    }

    // Read the schedule out...
    readOutScheduleUntil(et: number, limit: number): PlaybackLogDetail[] {
        const log: PlaybackLogDetail[] = [];
        this.addTimeRangeToSchedule(this.currentTime, et);

        this.runUntil(et, limit, log);
        return log;
    }

    runUntil(et: number, limit?: number, log?: PlaybackLogDetail[]): number {
        // Drive the loop
        let iterLimit = (limit || 1000) * 10 + 100;
        if (iterLimit < 0) iterLimit = 10000;

        // Multiple legitimate transitions can happen at one instant (e.g. two schedules
        // starting at the same time, or a just-pushed item that needs a second decision),
        // so the clock not advancing on a single iteration is normal. But if it fails to
        // advance for many consecutive iterations the schedule is idle/exhausted and we'd
        // otherwise spin to the iteration cap — bail once well past any real same-instant
        // burst. (Resets whenever the clock moves.)
        let noClockProgress = 0;
        const NO_PROGRESS_LIMIT = 32; // well above any real same-instant event burst; a rare overflow self-corrects next frame

        function logLowIters(msg: string) {
            if (iterLimit < 3) console.log(msg);
        }

        while (!log || !limit || log.length < limit) {
            if (this.currentTime > et) {
                break;
            }

            // Make sure everything up to the current time is represented correctly in the heap
            // First, discard obsolete items
            while (this.heap.top && this.heap.top.schedEnd <= this.currentTime) {
                logLowIters('Heap top deleted');
                const expired = this.heap.top;
                // This is a prevented event - never ran
                log?.push({
                    eventTime: this.currentTime,
                    eventType: 'Schedule Prevented',
                    stackDepth: this.depth,
                    scheduleId: this.heap.top.scheduleId,
                    requestId: this.heap.top.requestId,
                });
                this.heap.deleteTop();
                this.heapById.delete(expired.itemId);
            }

            // Then see if there are relevant upcoming items to add to it
            const heapUntil = this.currentTime;
            let nti = 0;
            while (nti < this.upcomingOccurrences.length) {
                const add = this.upcomingOccurrences[nti];
                if (add.schedStart > heapUntil) break;
                logLowIters('Add upcoming occurrence');
                this.upcomingById.delete(add.itemId);
                if (this.heapById.has(add.itemId)) {
                    ++nti;
                    continue;
                }
                this.#addToHeap(add);
                ++nti;
            }
            if (nti > 0) this.upcomingOccurrences = this.upcomingOccurrences.slice(nti);

            // See if there is an immediate item
            if (this.immediateItem && this.immediateItem.startTime <= this.currentTime) {
                logLowIters('Immediate item promoted');
                if (!this.heapById.has(this.immediateItem.requestId)) {
                    const qi = new PlaybackItem();
                    this.#populatePlaybackInteractiveItem(qi, this.immediateItem, this.currentTime);
                    this.#addToHeap(qi);
                }
                this.immediateItem = undefined;
            }

            // Queue items are handled at decision time below (not promoted to heap)

            // We now have everything organized for the current time, that is,
            //  Heap, stack, queue (eventually immediate)
            //  So what, we need a next time.  End->upcoming->heap item/stack item
            // The thought is, run the stack up to current time.
            //   Then see if there is anything to push
            //   Then pick a next time to come through the loop

            // Make decisions if the stack / heap says to do so?
            //   Pop stack items that are done, and log it
            while (this.#stackTop) {
                const st = this.#stackTop;
                if (st.shouldAbort(this.depth, this.currentTime)) {
                    logLowIters('Aborting stack item');

                    st.stopAtTime(this.depth, this.currentTime, log);
                    this.#stackPop();
                    this.#armNextStartEvery(st.item);

                    const nst = this.#stackTop;
                    if (nst) {
                        nst.advancePausedTime(this.depth, this.currentTime, log);
                    }

                    continue;
                }
                break;
            }

            // We have completed ends, see if loop should stop
            if (this.currentTime >= et) {
                break;
            }
            if (iterLimit-- < 0) {
                console.error(`Iteration limit hit, probably a bug.`);
                break;
            }

            // At this point, there either is no stack top, or we have one until a time we just grabbed

            // Check for heap / interruptions / queue candidates
            let heapCutIn: number | undefined = undefined;
            const ht = this.heap.top;

            // Check if interactive queue has a ready item
            const readyQCmd =
                this.interactiveQueue.length > 0 && this.interactiveQueue[0].startTime <= this.currentTime
                    ? this.interactiveQueue[0]
                    : undefined;

            // Determine if queue item should be preferred over heap top
            // Queue items always have priorityTier=2, cutOffPrevious=false
            const useQueueOverHeap =
                readyQCmd &&
                (!ht ||
                    2 < ht.priorityTier ||
                    (2 === ht.priorityTier &&
                        readyQCmd.startTime < (ht.cutOffPrevious ? -ht.timeBasedPri : ht.timeBasedPri)));

            if (useQueueOverHeap && readyQCmd) {
                // Queue item is the best candidate - handle directly from queue
                logLowIters('Queue item ready');
                let shouldPush = false;
                const st = this.#stackTop;
                if (!st) {
                    logLowIters('Nothing on stack, activate queue item');
                    shouldPush = true;
                } else {
                    const qCompare: SchedulerHeapItem = {
                        priorityTier: 2,
                        timeBasedPri: readyQCmd.startTime,
                        cutOffPrevious: false,
                    };
                    if (SchedulerMinHeap.compare(qCompare, st.item) < 0) {
                        if (
                            st.item.preferHardCutIn ||
                            st.getNextGracefulInterruptionTime(this.depth, this.currentTime) === this.currentTime
                        ) {
                            logLowIters('Queue interrupts stack');
                            shouldPush = true;
                        } else {
                            heapCutIn = st.getNextGracefulInterruptionTime(this.depth, this.currentTime);
                            logLowIters(`Queue getting interruption time as ${heapCutIn}`);
                        }
                    }
                }

                if (shouldPush) {
                    logLowIters('Queue pushing');
                    const shouldKeep = st?.item.itemType !== 'Immediate';
                    if (st) {
                        if (shouldKeep) {
                            st.suspendAtTime(this.depth, this.currentTime, log);
                        } else {
                            st.stopAtTime(this.depth, this.currentTime, log);
                        }
                    }

                    // Materialize and consume from queue only at activation
                    const qi = new PlaybackItem();
                    this.#populatePlaybackInteractiveItem(qi, readyQCmd, this.currentTime);
                    this.interactiveQueue = this.interactiveQueue.slice(1);

                    const nst = new PlaybackStateEntry(qi, qi.itemId);
                    nst.initializeToTime(this.depth, this.currentTime, this.currentTime);

                    if (!shouldKeep) {
                        this.#stackPop();
                    }
                    this.#stackPush(nst);

                    nst.noteScheduleEvent(this.depth, nst, this.currentTime, 'Schedule Started', log);
                }
            } else if (ht) {
                logLowIters('Heap has items');
                //     See if heap item is supposed to preempt this
                //         either in the middle or not
                // Event for the preemption, or lack thereof
                let shouldPush = false;
                const st = this.#stackTop;
                if (!st) {
                    logLowIters('Nothing on stack, should take heap');
                    shouldPush = true;
                } else if (SchedulerMinHeap.compare(ht, st.item) < 0) {
                    if (
                        st.item.preferHardCutIn ||
                        ht.hardCutIn ||
                        st.getNextGracefulInterruptionTime(this.depth, this.currentTime) === this.currentTime
                    ) {
                        logLowIters('Heap interrupts stack');
                        shouldPush = true;
                    } else {
                        heapCutIn = st.getNextGracefulInterruptionTime(this.depth, this.currentTime);
                        logLowIters(`Getting interruption time as ${heapCutIn}`);
                    }
                } else if (ht.schedStart === this.currentTime) {
                    log?.push({
                        eventTime: this.currentTime,
                        eventType: 'Schedule Deferred',
                        stackDepth: this.depth,
                        scheduleId: ht.scheduleId,
                        requestId: ht.requestId,
                    });
                }

                if (shouldPush) {
                    logLowIters('Should push');
                    const shouldKeep = st?.item.itemType !== 'Immediate';
                    if (st) {
                        if (shouldKeep) {
                            st.suspendAtTime(this.depth, this.currentTime, log);
                        } else {
                            st.stopAtTime(this.depth, this.currentTime, log);
                        }
                    }

                    this.heap.deleteTop();
                    this.heapById.delete(ht.itemId);

                    const nst = new PlaybackStateEntry(ht, ht.itemId);
                    nst.initializeToTime(this.depth, this.currentTime, this.currentTime);

                    if (!shouldKeep) {
                        this.#stackPop();
                    }
                    this.#stackPush(nst);

                    nst.noteScheduleEvent(this.depth, nst, this.currentTime, 'Schedule Started', log);
                }
            }

            // What will be next decision time - recalculate from heap push
            let nextDecisionTime = et;

            //  Something ends off the stack? / Stack says to do that?  Check that.
            const se = this.#stackTop;
            if (se) {
                logLowIters('Stack provides decision time');
                if (se.suspendTime !== undefined) {
                    logLowIters('Stack item resume');
                    se.resumeAtTime(this.depth, this.currentTime, log);
                }
                const sdt = se.getNextDecisionTime(this.depth, this.currentTime, iterLimit < 3);
                nextDecisionTime = Math.min(sdt, nextDecisionTime);
                logLowIters(`Stack provides decision time ${sdt} vs ${this.currentTime} (${sdt - this.currentTime})`);
            }

            // The heap says do something?
            if (heapCutIn !== undefined) {
                nextDecisionTime = Math.min(heapCutIn, nextDecisionTime);
            }

            //  The upcoming items says to do something?
            const ue = this.upcomingOccurrences[0];
            if (ue && ue.schedStart < nextDecisionTime) {
                logLowIters(`Upcoming provides decision time ${ue.schedStart} vs ${this.currentTime}`);
                nextDecisionTime = ue.schedStart;
            }

            //  Immediates / commands say to do something / schedule gets modified?
            const im = this.immediateItem;
            if (im && im.startTime < nextDecisionTime) {
                logLowIters(`Immediate provides decision time ${im.startTime} vs ${this.currentTime}`);
                nextDecisionTime = im.startTime;
            }
            const ic = this.interactiveQueue[0];
            if (ic && ic.startTime > this.currentTime && ic.startTime < nextDecisionTime) {
                logLowIters(`Queue provides decision time ${ic.startTime} vs ${this.currentTime}`);
                nextDecisionTime = ic.startTime;
            }

            // Run advance
            const prevTime = this.currentTime;
            const nextTime = Math.max(nextDecisionTime, this.currentTime);
            if (this.depth) {
                this.#stackTop?.advanceToTime(this.#stackTop, this.depth, nextTime, undefined, undefined, log);
            }
            this.currentTime = nextTime;
            if (nextTime > prevTime) {
                noClockProgress = 0;
            } else if (++noClockProgress > NO_PROGRESS_LIMIT) {
                // Idle/exhausted: the clock can't advance and nothing is changing.
                break;
            }
            if (log && limit && log.length >= limit) break;
        }

        return this.currentTime; // TODO: We may limit / want to go back?
    }

    stopAll(ct: number, log?: PlaybackLogDetail[]) {
        this.runUntil(ct, undefined, log);
        while (this.#stackTop) {
            const i = this.#stackTop;
            i.stopAtTime(this.depth, this.currentTime, log);
            this.#stackPop();
        }
    }

    pause(ct: number, log?: PlaybackLogDetail[]) {
        this.runUntil(ct, undefined, log);
        if (this.#stackTop) {
            const i = this.#stackTop;
            i.suspendAtTime(this.depth, this.currentTime, log);
        }
    }

    resume(ct: number, log?: PlaybackLogDetail[]) {
        this.currentTime = ct;
        if (this.#stackTop) {
            const i = this.#stackTop;
            i.resumeAtTime(this.depth, ct, log);
        }
    }

    // Dump stack and upcoming
    getStatusSnapshot(): PlaybackStateSnapshot[] {
        const pss: PlaybackStateSnapshot[] = [];
        for (let i = this.stack.length - 1; i >= 0; --i) {
            const s = this.stack[i];
            const spl = s.itemPart;
            const spi = s.itemCursor;
            pss.push({
                requestId: s.item.requestId,
                scheduleId: s.item.scheduleId,
                itemId: s.item.itemId,
                playlistNumber: spl,
                playlistIds: (s.seqSections[spl] ?? []).map((x) => x.id),
                playlistDurations: s.seqDurs[spl] ?? [],
                seqIdx: spi,
                offsetInto: s.offsetInto,
                atTime: s.baseTime + s.offsetInto,
            });
        }
        return pss;
    }

    actionsForItem(
        item: PlaybackItem,
        st: PlaybackStateEntry,
        readahead: number,
        maxItems: number = 10,
    ): PlaybackActions {
        return item.scheduleId
            ? {
                  type: 'scheduled',
                  schedStart: item.schedStart,
                  schedEnd: item.schedEnd,
                  scheduleId: item.scheduleId,
                  actions: st.getUpcomingItems(this.depth, this.currentTime, readahead, maxItems),
              }
            : {
                  type: 'interactive',
                  requestId: item.itemId,
                  startTime: item.schedStart,
                  scheduleId: item.scheduleId,
                  playlistId: item.playlistIds?.[1],
                  actions: st.getUpcomingItems(this.depth, this.currentTime, readahead, maxItems),
              };
    }

    // Peek aheads for telling player core what to fetch / also what's up next
    getUpcomingItems(readahead: number, schedahead: number, maxItems: number = 10): UpcomingPlaybackActions {
        const upcoming: UpcomingPlaybackActions = {};
        if (this.#stackTop) {
            const item = this.#stackTop.item;
            upcoming.curPLActions = this.actionsForItem(item, this.#stackTop.clone(), readahead, maxItems);
        }

        upcoming.stackedPLActions = [];
        for (let i = 0; i < this.stack.length - 1; ++i) {
            const item = this.stack[i].item;
            upcoming.stackedPLActions.push(this.actionsForItem(item, this.stack[i].clone(), readahead, maxItems));
        }

        upcoming.heapSchedules = [];
        for (const item of this.heapById.values()) {
            const nst = new PlaybackStateEntry(item, item.itemId);
            nst.initializeToTime(this.depth, this.currentTime, this.currentTime);
            upcoming.heapSchedules.push(this.actionsForItem(item, nst, readahead, maxItems));
        }

        upcoming.upcomingSchedules = [];
        for (const item of this.upcomingOccurrences) {
            if (item.schedStart >= this.currentTime + schedahead) continue;
            const ha: PlaybackActions = {
                type: 'scheduled',
                schedStart: item.schedStart,
                schedEnd: item.schedEnd,
                scheduleId: item.scheduleId!,
                actions: [],
            };
            if (item.schedStart < this.currentTime + readahead) {
                const nst = new PlaybackStateEntry(item, item.itemId);
                nst.initializeToTime(this.depth, item.schedStart, this.currentTime);
                ha.actions = nst.getUpcomingItems(this.depth, this.currentTime, readahead, maxItems);
            }
            upcoming.upcomingSchedules.push(ha);
        }

        upcoming.interactive = [];
        for (const item of this.interactiveQueue) {
            if (item.startTime >= this.currentTime + schedahead) continue;
            const ha: PlaybackActions = {
                type: 'interactive',
                requestId: item.requestId,
                startTime: item.startTime,
                scheduleId: item.scheduleId,
                playlistId: item.playlistId,
                seqId: item.seqId,
                actions: [],
            };
            if (item.startTime < this.currentTime + readahead) {
                const pbi = new PlaybackItem();
                this.#populatePlaybackInteractiveItem(pbi, item, this.currentTime);
                const nst = new PlaybackStateEntry(pbi, pbi.itemId);
                nst.initializeToTime(this.depth, this.currentTime, this.currentTime);
                ha.actions = nst.getUpcomingItems(this.depth, this.currentTime, readahead, maxItems);
            }
            upcoming.upcomingSchedules.push(ha);
        }

        return upcoming;
    }

    /** Take over the requests `from` has not started yet, for a rebuild that replaces
     *  it. Call after setUpSequences; requests whose target is gone are dropped. */
    adoptPendingRequests(from: PlayerRunState) {
        for (const cmd of [...(from.immediateItem ? [from.immediateItem] : []), ...from.interactiveQueue]) {
            if (this.#requestResolves(cmd)) this.addInteractiveCommand(cmd);
        }
    }

    // Interactive cmd to consider?
    addInteractiveCommand(cmd: InteractivePlayCommand) {
        if (cmd.immediate) {
            this.immediateItem = cmd;
        } else {
            this.interactiveQueue.push(cmd);
            this.interactiveQueue.sort((a, b) => a.startTime - b.startTime);
        }
    }

    /** Cancel a request wherever it is: waiting, queued, preempted, or playing.
     *  Returns true if it was the item playing, which the caller has to cut over from. */
    // TODO This should really be at a time
    removeInteractiveCommand(id: string, log?: PlaybackLogDetail[]): boolean {
        this.interactiveQueue = this.interactiveQueue.filter((q) => q.requestId !== id);
        if (this.immediateItem?.requestId === id) this.immediateItem = undefined;

        // Search the schedule
        this.upcomingOccurrences = this.upcomingOccurrences.filter((i) => i.itemId !== id);
        const nmap = new Map<string, PlaybackItem>();
        for (const i of this.upcomingOccurrences) {
            nmap.set(i.itemId, i);
        }
        this.upcomingById = nmap;

        // Playing right now: stop it and hand back to what it interrupted, the way
        // stopImmediately does. Dropping the entry alone leaves the one below suspended.
        const top = this.#stackTop;
        const wasPlaying = top?.itemId === id;
        if (top && wasPlaying) {
            top.stopAtTime(this.depth, this.currentTime, log);
            this.#stackPop();
            this.#stackTop?.advancePausedTime(this.depth, this.currentTime, log);
        }

        // Search the rest of the stack
        for (let i = 0; i < this.stack.length;) {
            if (this.stack[i].itemId === id) {
                this.stack = [...this.stack.slice(0, i), ...this.stack.slice(i + 1)];
            } else {
                ++i;
            }
        }
        const nsid = new Map<string, PlaybackStateEntry>();
        for (const i of this.stack) nsid.set(i.itemId, i);
        this.stackById = nsid;

        // Search the heap
        if (this.heapById.has(id)) {
            this.heapById.delete(id);
            const idx = this.heap.findIndex((s) => s.itemId === id);
            if (idx !== undefined) {
                this.heap.deleteAt(idx);
            }
        }

        return wasPlaying;
    }

    removeInteractiveCommands() {
        // TODO This should really be at a time
        this.immediateItem = undefined;
        this.interactiveQueue = [];
        // TODO clobber the heap and stack items?
    }

    /** Stop the currently-playing item immediately. Schedules and heap remain intact. */
    stopImmediately(currentTime: number, log?: PlaybackLogDetail[]) {
        this.interactiveQueue = [];
        this.immediateItem = undefined;
        this.#stopTopNow(currentTime, log);
    }

    /** Graceful stop: finish the current sequence, play the outro (post-section)
     *  of the current schedule if it has one, then let it end naturally.
     *  Schedules and heap remain intact. */
    stopGracefully(currentTime: number, _log?: PlaybackLogDetail[]) {
        this.interactiveQueue = [];
        this.immediateItem = undefined;
        this.#stopTopGracefully(currentTime);
    }

    /**
     * Stop one item and nothing else. The item that is on ends now or gracefully;
     * an item under it, or one waiting its turn, is simply dropped so it never
     * plays, and a schedule stays stopped until its end time. Returns what was found.
     */
    stopItem(
        key: string,
        graceful: boolean,
        currentTime: number,
        log?: PlaybackLogDetail[],
    ): 'playing' | 'removed' | 'none' {
        const top = this.#stackTop;
        if (top && top.itemId === key) {
            if (graceful) this.#stopTopGracefully(currentTime);
            else this.#stopTopNow(currentTime, log);
            return 'playing';
        }

        const idx = this.stack.findIndex((e) => e.itemId === key);
        if (idx >= 0) {
            const e = this.stack[idx];
            e.stopAtTime(idx + 1, currentTime, log);
            this.stack = [...this.stack.slice(0, idx), ...this.stack.slice(idx + 1)];
            this.stackById.delete(key);
            this.#keepStopped(e.item);
            return 'removed';
        }

        const due = this.heapById.get(key);
        if (due) {
            this.heapById.delete(key);
            const at = this.heap.findIndex((h) => h.itemId === key);
            if (at !== undefined && at >= 0) this.heap.deleteAt(at);
            this.#keepStopped(due);
            return 'removed';
        }

        if (this.immediateItem?.requestId === key || this.interactiveQueue.some((q) => q.requestId === key)) {
            this.removeInteractiveCommand(key, log);
            return 'removed';
        }
        return 'none';
    }

    /** A stopped schedule must not be loaded again while its window is still open. */
    #keepStopped(item: PlaybackItem) {
        if (item.itemType === 'Scheduled') this.stoppedIds.set(item.itemId, item.schedEnd);
    }

    #stopTopNow(currentTime: number, log?: PlaybackLogDetail[]) {
        const st = this.#stackTop;
        if (!st) return;

        // Mark this schedule as stopped until its original end time
        this.stoppedIds.set(st.item.itemId, st.schedEndTime);

        st.stopAtTime(this.depth, currentTime, log);
        this.#stackPop();

        // Resume suspended item below if one exists
        const nst = this.#stackTop;
        if (nst) {
            nst.advancePausedTime(this.depth, currentTime, log);
        }
    }

    #stopTopGracefully(currentTime: number) {
        const st = this.#stackTop;
        if (!st) return;

        // Mark this schedule as stopped until its original end time
        this.stoppedIds.set(st.item.itemId, st.schedEndTime);

        st.advanceToTime(st, this.depth, currentTime);

        if (st.itemPart >= 2) {
            // Already in outro or done - let it finish naturally
            return;
        }

        // Disable looping so the main section can end
        st.item.mainSectionLoop = false;

        // Set schedEnd so the main section transitions to outro (post-section)
        // after the current sequence finishes.
        if (st.itemPart === 1 && st.offsetInto > 0) {
            // Mid-sequence in main: finish this sequence, then outro.
            // The current sequence ends at baseTime + getCurDur().
            st.item.schedEnd = st.baseTime + st.getCurDur() + st.item.postSectionTotal;
        } else {
            // Pre-section or at a sequence boundary in main:
            // Transition to outro at the next opportunity.
            st.item.schedEnd = currentTime + st.item.postSectionTotal;
        }
    }

    /** Skip the current sequence (song) and advance to the next one.
     *  If songId is provided, only skips if the currently playing sequence matches. */
    skipCurrentSequence(songId: string | undefined, currentTime: number, log?: PlaybackLogDetail[]) {
        const st = this.#stackTop;
        if (!st) return;

        st.advanceToTime(st, this.depth, currentTime);

        // Nothing to skip if not actively playing a sequence
        if (st.itemPart < 0 || st.itemPart > 2) return;
        if (st.itemCursor < 0) return;

        // If a songId was specified, only skip if it matches the current sequence
        if (songId !== undefined) {
            const curSeqId =
                st.seqSections[st.itemPart]?.[st.itemCursor % (st.seqSections[st.itemPart].length || 1)]?.id;
            if (curSeqId !== songId) return;
        }

        // End the current sequence and start the next from currentTime
        const loop = st.itemPart === 1 && st.item.mainSectionLoop;
        st.nextItem(this.depth, st, currentTime, loop, log);
        st.baseTime = currentTime;
    }

    titleForIds(seqId?: string, plId?: string, schedId?: string) {
        if (seqId) {
            const nps = this.sequencesById.get(seqId);
            const parts = [nps?.work?.title, nps?.work?.artist, nps?.sequence?.vendor].filter((p) => !!p);
            return parts.length ? parts.join(' - ') : '<Unknown>';
        } else if (plId) {
            const npl = this.playlistsById.get(plId);
            return `${npl?.title ?? 'unknown playlist'}`;
        } else if (schedId) {
            const nsc = this.schedulesById.get(schedId);
            return `${nsc?.title ?? 'unknown sched'}`;
        } else {
            return '<Command>';
        }
    }

    getQueueItems(): PlayingItem[] {
        const items: PlayingItem[] = [];
        const ia = [...(this.immediateItem ? [this.immediateItem] : []), ...this.interactiveQueue];
        for (const q of ia) {
            items.push({
                type: q.immediate ? 'Immediate' : 'Queued',
                item: q.seqId ? 'Song' : q.playlistId ? 'Playlist' : q.scheduleId ? 'Schedule' : 'Command',
                sequence_id: q.seqId,
                playlist_id: q.playlistId,
                schedule_id: q.scheduleId,
                request_id: q.requestId,
                //at: q.startTime,
                //until: q.
                title: this.titleForIds(q.seqId, q.playlistId, q.scheduleId),
            } as PlayingItem);
        }
        for (const s of this.heapById.values()) {
            if (s.itemType === 'Scheduled') continue;
            if (s.scheduleId) {
                items.push({
                    type: s.itemType,
                    item: 'Schedule',
                    schedule_id: s.scheduleId,
                    at: s.schedStart,
                    until: s.schedEnd,
                    request_id: s.requestId,
                    title: this.titleForIds(undefined, undefined, s.scheduleId),
                } as PlayingItem);
            } else if (s.playlistIds?.[1]) {
                items.push({
                    type: s.itemType,
                    item: 'Playlist',
                    playlist_id: s.playlistIds?.[1],
                    request_id: s.requestId,
                    title: this.titleForIds(undefined, s.playlistIds?.[1], undefined),
                } as PlayingItem);
            } else if (s.mainSection?.[0]) {
                items.push({
                    type: s.itemType,
                    item: 'Song',
                    sequence_id: s.mainSection[0].id,
                    request_id: s.requestId,
                    title: this.titleForIds(s.mainSection[0].id, undefined, undefined),
                } as PlayingItem);
            }
        }
        return items.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    }

    /**
     * What plays after what is on now, in order, decided the way the engine itself
     * will decide it: the rest of the current item, a request waiting its turn, a
     * show that was interrupted and resumes, the next show to start.  Up to
     * `maxItems` song starts within `horizonMs`.  Runs a snapshot forward, so the
     * live state is untouched.
     */
    predictUpcoming(horizonMs: number, maxItems: number = 10): PlayingItem[] {
        const snap = this.snapshot();
        const log = snap.readOutScheduleUntil(this.currentTime + horizonMs, maxItems * 8);
        const items: PlayingItem[] = [];
        const seen = new Set<string>();
        for (let i = 0; i < log.length && items.length < maxItems; ++i) {
            const e = log[i];
            if (e.eventType !== 'Sequence Started' && e.eventType !== 'Sequence Resumed') continue;
            if (e.interstitial) continue; // between songs, not a song that is coming
            if (!e.sequenceId || e.eventTime <= this.currentTime) continue; // on now, not next
            const key = `${e.sequenceId}@${e.eventTime}`;
            if (seen.has(key)) continue;
            seen.add(key);

            // It runs until the engine ends or pauses it at this depth; failing a cut, its
            // whole remaining length.
            const stop = log
                .slice(i + 1)
                .find(
                    (x) =>
                        x.stackDepth === e.stackDepth &&
                        x.sequenceId === e.sequenceId &&
                        (x.eventType === 'Sequence Ended' || x.eventType === 'Sequence Paused'),
                );
            const seq = this.sequencesById.get(e.sequenceId);
            const remaining = (seq ? getSeqTimesMS(seq).totalSeqTimeMS : 0) - (e.timeIntoSeqMS ?? 0);
            const byRequest = !!e.requestId && !e.scheduleId;
            items.push({
                type: e.itemType ?? (byRequest ? 'Queued' : 'Scheduled'),
                item: 'Song',
                title: this.titleForIds(e.sequenceId),
                sequence_id: e.sequenceId,
                playlist_id: byRequest ? e.playlistId : undefined,
                schedule_id: e.scheduleId || undefined,
                request_id: e.requestId,
                at: e.eventTime,
                until: stop ? stop.eventTime : e.eventTime + Math.max(remaining, 0),
            });
        }
        return items;
    }

    /**
     * The engine's structure, for the detailed playback view: the stack top first,
     * then what waits, then what comes. Whether the top is paused or ending is the
     * caller's to say; the engine only knows that it is on.
     */
    getStatusView(flags: { paused?: boolean; ending?: boolean } = {}): PlaybackView {
        const stack: PlaybackStackEntry[] = [];
        for (let i = this.stack.length - 1; i >= 0; --i) {
            const top = i === this.stack.length - 1;
            const state = !top ? 'suspended' : flags.paused ? 'paused' : flags.ending ? 'ending' : 'playing';
            stack.push(this.#stackEntryView(this.stack[i], state));
        }

        const pending: PlaybackPendingEntry[] = this.getQueueItems().map((q) => ({ ...q, why: 'waiting' }));
        for (const it of this.heapById.values()) {
            if (it.itemType !== 'Scheduled') continue;
            pending.push({
                type: 'Scheduled',
                item: 'Schedule',
                title: this.titleForIds(undefined, undefined, it.scheduleId),
                schedule_id: it.scheduleId,
                at: it.schedStart,
                until: it.schedEnd,
                why: 'deferred',
            });
        }

        return {
            stack,
            pending,
            upcoming: [...this.predictUpcoming(600_000, 10), ...this.getUpcomingSchedules()],
        };
    }

    #stackEntryView(e: PlaybackStateEntry, state: PlaybackStackEntry['state']): PlaybackStackEntry {
        const it = e.item;
        const byRequest = !!it.requestId && !it.scheduleId;
        const view: PlaybackStackEntry = {
            key: e.itemId,
            origin: it.itemType ?? 'Scheduled',
            state,
            title: this.titleForIds(
                byRequest && !it.playlistIds?.[1] ? it.mainSection[0]?.id : undefined,
                byRequest ? it.playlistIds?.[1] : undefined,
                it.scheduleId || undefined,
            ),
            schedule_id: it.scheduleId || undefined,
            playlist_id: it.playlistIds?.[1],
            request_id: it.requestId,
            ends_at: it.scheduleId ? it.schedEnd : undefined,
            order_key: `${e.itemId}#${it.bake}`,
        };

        if (e.itemPart >= 0 && e.itemPart <= 2 && e.itemCursor >= 0) {
            const songs = e.seqSections[e.itemPart];
            const durs = e.seqDurs[e.itemPart];
            const count = songs.length;
            const loop = e.itemPart === 1 && it.mainSectionLoop;
            const index = loop && count ? e.itemCursor % count : e.itemCursor;
            if (index < count) {
                view.section = (['intro', 'main', 'outro'] as const)[e.itemPart];
                view.position = { index, count, loop };
                const seq = songs[index];
                view.song = {
                    sequence_id: seq.id,
                    title: this.titleForIds(seq.id),
                    offset_ms: e.offsetInto,
                    // The top entry is advanced to now; a suspended one stopped where it was.
                    at: state === 'suspended' ? (e.suspendTime ?? this.currentTime) : this.currentTime,
                    duration_ms: durs[index] ?? 0,
                };
            }
        }
        return view;
    }

    /** The baked song order of a loaded item: on the stack, due, or still to come. */
    getItemOrder(key: string): PlaybackItemOrder | undefined {
        const it = this.stackById.get(key)?.item ?? this.heapById.get(key) ?? this.upcomingById.get(key);
        if (!it) return undefined;
        const list = (seqs: SequenceRecord[], durs: number[]) =>
            seqs.map((seq, i) => ({ sequence_id: seq.id, title: this.titleForIds(seq.id), duration_ms: durs[i] ?? 0 }));
        return {
            key,
            order_key: `${key}#${it.bake}`,
            intro: list(it.preSection, it.preSectionDurs),
            main: list(it.mainSection, it.mainSectionDurs),
            outro: list(it.postSection, it.postSectionDurs),
        };
    }

    getUpcomingSchedules(): PlayingItem[] {
        const items: PlayingItem[] = [];
        for (const s of this.upcomingOccurrences) {
            items.push({
                type: 'Scheduled',
                item: 'Schedule',
                schedule_id: s.scheduleId,
                at: s.schedStart,
                until: s.schedEnd,
                request_id: s.requestId,
                title: this.titleForIds(undefined, undefined, s.scheduleId),
            } as PlayingItem);
        }
        return items;
    }

    getHeapItems(): PlayingItem[] {
        const items: PlayingItem[] = [];
        for (const s of this.heapById.values()) {
            if (s.itemType === 'Queued') continue;
            if (s.scheduleId) {
                items.push({
                    type: 'Scheduled',
                    item: 'Schedule',
                    schedule_id: s.scheduleId,
                    at: s.schedStart,
                    until: s.schedEnd,
                    request_id: s.requestId,
                    title: this.titleForIds(undefined, undefined, s.scheduleId),
                } as PlayingItem);
            } else if (s.playlistIds?.[1]) {
                items.push({
                    type: 'Immediate',
                    item: 'Playlist',
                    playlist_id: s.playlistIds?.[1],
                    request_id: s.requestId,
                    title: this.titleForIds(undefined, s.playlistIds?.[1], undefined),
                } as PlayingItem);
            } else if (s.mainSection?.[0]) {
                items.push({
                    type: 'Immediate',
                    item: 'Song',
                    sequence_id: s.mainSection[0].id,
                    request_id: s.requestId,
                    title: this.titleForIds(s.mainSection[0].id, undefined, undefined),
                } as PlayingItem);
            }
        }
        return items;
    }

    getStackItems(): PlayingItem[] {
        const items: PlayingItem[] = [];
        const stk = this.getStatusSnapshot().slice(1);
        for (const s of stk) {
            items.push({
                type: 'Immediate',
                item: 'Song',
                schedule_id: s.scheduleId,
                sequence_id: s.playlistIds?.[Math.max(s.seqIdx, 0)],
                title: this.titleForIds(s.playlistIds?.[s.seqIdx], undefined, s.scheduleId),
            });
        }
        return items;
    }

    // TODO: Take update to the schedules, playlists, items
}
