/**
 * When the player asks the viewers' request lines (the built-in viewer page and
 * Remote Falcon) for a pick, and what it does with the answer. Kept free of
 * playback state so it can be tested on its own; playbackmaster.ts drives it.
 */

/** A pick is asked for when the playing song has this long left (ms): [min, max). */
export const PULL_BEFORE_END_MIN_MS = 3000;
export const PULL_BEFORE_END_MAX_MS = 4000;
/** Gap between asks when nothing is playing, or the schedule lets a pick cut in mid-song. */
export const PULL_POLL_MS = 5000;
/** Extra asks of one line in a round, after it handed over a pick that was dropped. */
export const MAX_PICK_RETRIES = 3;
/** If the built-in line never answers (cloud unreachable), stop holding Remote Falcon. */
export const RF_DEFER_MAX_MS = 3000;

export interface PullTiming {
    /** Requests accepted but not yet started (immediate item or interactive queue). */
    waiting: boolean;
    /** Time left on the playing song; undefined when nothing is playing. */
    remainingMs?: number;
    /** The playing song is a schedule's, and that schedule lets a pick cut in at once. */
    cutInAnytime?: boolean;
    /** Time since the last 'poll' ask. */
    sinceLastPollMs: number;
}

/**
 * Whether to ask for a pick now. 'ending': the song is about to end. 'poll': the
 * timed ask, after which the caller restarts its poll clock. Never while requests
 * wait: a pick stays in the viewers' line until the player has room for it.
 */
export function viewerPullDue(t: PullTiming): false | 'ending' | 'poll' {
    if (t.waiting) return false;
    const pollDue = t.sinceLastPollMs > PULL_POLL_MS;
    if (t.remainingMs === undefined) return pollDue ? 'poll' : false;
    if (t.remainingMs >= PULL_BEFORE_END_MIN_MS && t.remainingMs < PULL_BEFORE_END_MAX_MS) return 'ending';
    return t.cutInAnytime && pollDue ? 'poll' : false;
}

/** What became of a line's answer: it had no pick, the pick was dropped (repeat guard), or it will play. */
export type PickOutcome = 'none' | 'dropped' | 'admitted';

export interface PullAsks {
    builtIn(): void;
    remoteFalcon(): void;
    /** Requests accepted but not yet started; a dropped pick is not replaced while any wait. */
    waiting(): boolean;
}

interface LineRound {
    retries: number;
    lastDropped?: string;
}

/**
 * One round of asking for a pick. With both lines open the built-in one goes
 * first and Remote Falcon is asked only if it yields nothing. A line whose pick
 * is dropped is asked again, up to MAX_PICK_RETRIES times, so a repeat request
 * does not cost the viewers their turn.
 */
export class ViewerPullRounds {
    #builtIn: LineRound = { retries: 0 };
    #remoteFalcon: LineRound = { retries: 0 };
    #rfDeferred = false;
    #rfDeferredAt = 0;

    constructor(private readonly asks: PullAsks) {}

    startBuiltIn(): void {
        this.#builtIn = { retries: 0 };
        this.asks.builtIn();
    }

    /**
     * `builtInOpen`: the built-in line is being asked in this same tick, so Remote
     * Falcon waits for its answer. Held only then: a closed built-in window sends
     * no ask, so nothing would release the hold.
     */
    startRemoteFalcon(builtInOpen: boolean, now: number): void {
        if (builtInOpen && !(this.#rfDeferred && now - this.#rfDeferredAt > RF_DEFER_MAX_MS)) {
            this.#rfDeferred = true;
            this.#rfDeferredAt = now;
            return;
        }
        this.#askRemoteFalcon();
    }

    builtInAnswered(outcome: PickOutcome, songId?: string): void {
        if (outcome === 'admitted') {
            this.#rfDeferred = false; // Remote Falcon sits this round out
            return;
        }
        if (outcome === 'dropped' && this.#retry(this.#builtIn, songId)) {
            this.asks.builtIn();
            return;
        }
        if (this.#rfDeferred) this.#askRemoteFalcon();
    }

    remoteFalconAnswered(outcome: PickOutcome, songId?: string): void {
        if (outcome === 'dropped' && this.#retry(this.#remoteFalcon, songId)) this.asks.remoteFalcon();
    }

    #askRemoteFalcon(): void {
        this.#rfDeferred = false;
        this.#remoteFalcon = { retries: 0 };
        this.asks.remoteFalcon();
    }

    /** The same pick handed over twice means the line did not move on; asking again would not help. */
    #retry(line: LineRound, songId?: string): boolean {
        const repeat = songId !== undefined && songId === line.lastDropped;
        line.lastDropped = songId;
        if (repeat || line.retries >= MAX_PICK_RETRIES || this.asks.waiting()) return false;
        ++line.retries;
        return true;
    }
}
