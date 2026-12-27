import { describe, it, expect } from 'vitest';
import { MAX_PICK_RETRIES, RF_DEFER_MAX_MS, ViewerPullRounds, viewerPullDue } from './viewerpull';

describe('viewerPullDue', () => {
    const idle = { waiting: false, sinceLastPollMs: 0 };

    it('asks as the song is about to end', () => {
        expect(viewerPullDue({ ...idle, remainingMs: 3500 })).toBe('ending');
        expect(viewerPullDue({ ...idle, remainingMs: 3000 })).toBe('ending');
        expect(viewerPullDue({ ...idle, remainingMs: 4000 })).toBe(false);
        expect(viewerPullDue({ ...idle, remainingMs: 2999 })).toBe(false);
        expect(viewerPullDue({ ...idle, remainingMs: 60_000, sinceLastPollMs: 10_000 })).toBe(false);
    });

    it('polls when nothing is playing', () => {
        expect(viewerPullDue({ waiting: false, sinceLastPollMs: 5001 })).toBe('poll');
        expect(viewerPullDue({ waiting: false, sinceLastPollMs: 5000 })).toBe(false);
    });

    it('polls mid-song only when the schedule lets a pick cut in', () => {
        const mid = { waiting: false, remainingMs: 60_000, sinceLastPollMs: 5001 };
        expect(viewerPullDue({ ...mid, cutInAnytime: true })).toBe('poll');
        expect(viewerPullDue({ ...mid, cutInAnytime: false })).toBe(false);
        expect(viewerPullDue({ ...mid, cutInAnytime: true, sinceLastPollMs: 100 })).toBe(false);
    });

    it('never asks while requests wait to start', () => {
        expect(viewerPullDue({ waiting: true, remainingMs: 3500, sinceLastPollMs: 0 })).toBe(false);
        expect(viewerPullDue({ waiting: true, sinceLastPollMs: 60_000 })).toBe(false);
        expect(viewerPullDue({ waiting: true, remainingMs: 60_000, cutInAnytime: true, sinceLastPollMs: 60_000 })).toBe(
            false,
        );
    });
});

describe('ViewerPullRounds', () => {
    function setup() {
        const log: string[] = [];
        const state = { waiting: false };
        const rounds = new ViewerPullRounds({
            builtIn: () => log.push('ez'),
            remoteFalcon: () => log.push('rf'),
            waiting: () => state.waiting,
        });
        return { log, state, rounds };
    }

    it('asks the built-in line again after a dropped pick', () => {
        const { log, rounds } = setup();
        rounds.startBuiltIn();
        rounds.builtInAnswered('dropped', 'a');
        expect(log).toEqual(['ez', 'ez']);
        rounds.builtInAnswered('admitted', 'b');
        expect(log).toEqual(['ez', 'ez']);
    });

    it('gives up after MAX_PICK_RETRIES drops, and a new round starts fresh', () => {
        const { log, rounds } = setup();
        rounds.startBuiltIn();
        for (let i = 0; i <= MAX_PICK_RETRIES + 2; ++i) rounds.builtInAnswered('dropped', `s${i}`);
        expect(log.length).toBe(1 + MAX_PICK_RETRIES);
        rounds.startBuiltIn();
        rounds.builtInAnswered('dropped', 'x');
        expect(log.length).toBe(1 + MAX_PICK_RETRIES + 2);
    });

    it('does not ask again when the line hands over the same pick twice', () => {
        const { log, rounds } = setup();
        rounds.startRemoteFalcon(false, 0);
        rounds.remoteFalconAnswered('dropped', 'a');
        rounds.remoteFalconAnswered('dropped', 'a');
        expect(log).toEqual(['rf', 'rf']);
    });

    it('does not replace a dropped pick once a request is waiting', () => {
        const { log, state, rounds } = setup();
        rounds.startBuiltIn();
        state.waiting = true;
        rounds.builtInAnswered('dropped', 'a');
        expect(log).toEqual(['ez']);
    });

    it('asks Remote Falcon again after a dropped pick, but not after none or admitted', () => {
        const { log, rounds } = setup();
        rounds.startRemoteFalcon(false, 0);
        rounds.remoteFalconAnswered('dropped', 'a');
        rounds.remoteFalconAnswered('none');
        rounds.remoteFalconAnswered('admitted', 'b');
        expect(log).toEqual(['rf', 'rf']);
    });

    it('holds Remote Falcon until the built-in line has nothing', () => {
        const { log, rounds } = setup();
        rounds.startRemoteFalcon(true, 0);
        rounds.startBuiltIn();
        expect(log).toEqual(['ez']);
        rounds.builtInAnswered('none');
        expect(log).toEqual(['ez', 'rf']);
        // Only once per round.
        rounds.builtInAnswered('none');
        expect(log).toEqual(['ez', 'rf']);
    });

    it('skips Remote Falcon when the built-in line had a pick', () => {
        const { log, rounds } = setup();
        rounds.startRemoteFalcon(true, 0);
        rounds.startBuiltIn();
        rounds.builtInAnswered('admitted', 'a');
        rounds.builtInAnswered('none');
        expect(log).toEqual(['ez']);
    });

    it('retries the built-in line before giving Remote Falcon its turn', () => {
        const { log, rounds } = setup();
        rounds.startRemoteFalcon(true, 0);
        rounds.startBuiltIn();
        rounds.builtInAnswered('dropped', 'a');
        expect(log).toEqual(['ez', 'ez']);
        rounds.builtInAnswered('none');
        expect(log).toEqual(['ez', 'ez', 'rf']);
    });

    it('gives Remote Falcon its turn when built-in retries run out, with its own retries', () => {
        const { log, rounds } = setup();
        rounds.startRemoteFalcon(true, 0);
        rounds.startBuiltIn();
        for (let i = 0; i <= MAX_PICK_RETRIES; ++i) rounds.builtInAnswered('dropped', `s${i}`);
        expect(log.filter((l) => l === 'rf').length).toBe(1);
        rounds.remoteFalconAnswered('dropped', 'r');
        expect(log.filter((l) => l === 'rf').length).toBe(2);
    });

    it('stops holding Remote Falcon when the built-in line never answers', () => {
        const { log, rounds } = setup();
        rounds.startRemoteFalcon(true, 1000);
        rounds.startRemoteFalcon(true, 1000 + RF_DEFER_MAX_MS);
        expect(log).toEqual([]);
        rounds.startRemoteFalcon(true, 1001 + 2 * RF_DEFER_MAX_MS);
        expect(log).toEqual(['rf']);
    });
});
