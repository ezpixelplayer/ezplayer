import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { holdShowFolder, type ShowFolderHold } from './showfolder-hold.js';
import { readShowFolderLock, showFolderLockPath } from './showfolder-lock.js';

// The shortest timings the lock library accepts, so the tests stay quick.
const FAST = { staleMs: 2_000, updateMs: 1_000, retryMs: 200 };

let showFolder: string;
let lockDir: string;
let holds: ShowFolderHold[];

beforeEach(async () => {
    showFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'ezp-hold-'));
    lockDir = `${showFolderLockPath(showFolder)}.lock`;
    holds = [];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
    for (const hold of holds) await hold.release().catch(() => undefined);
    vi.restoreAllMocks();
    await fs.rm(showFolder, { recursive: true, force: true });
});

async function hold(onLost: (reason: Error) => void = () => undefined) {
    const held = await holdShowFolder(showFolder, onLost, FAST);
    holds.push(held);
    return held;
}

const exists = (p: string) =>
    fs.stat(p).then(
        () => true,
        () => false,
    );

/**
 * Stand in for a second player holding the lock. Its lock directory carries a
 * timestamp this process never wrote and that does not go stale during a test.
 * A second lock taken in this process would not do: taken in the same
 * millisecond as the first it gets the same timestamp, and the first holder
 * then cannot tell the lock changed hands.
 */
async function takeOver() {
    await fs.rm(lockDir, { recursive: true, force: true });
    await fs.mkdir(lockDir);
    const fresh = new Date(Date.now() + 60_000);
    await fs.utimes(lockDir, fresh, fresh);
}

describe('holding the show folder', () => {
    it('locks the folder and records this process', async () => {
        await hold();
        expect(await exists(lockDir)).toBe(true);
        expect((await readShowFolderLock(showFolder))?.pid).toBe(process.pid);
    });

    it('refuses a folder another player holds', async () => {
        await hold();
        await expect(holdShowFolder(showFolder, () => undefined, FAST)).rejects.toMatchObject({ code: 'ELOCKED' });
    }, 20_000);

    it('releases the folder, and releasing twice is harmless', async () => {
        const held = await hold();
        await held.release();
        expect(await exists(lockDir)).toBe(false);
        await held.release();
    });

    it('takes the lock back when it is removed and nobody else holds it', async () => {
        const onLost = vi.fn();
        await hold(onLost);
        await fs.rm(lockDir, { recursive: true, force: true });
        await vi.waitFor(async () => expect(await exists(lockDir)).toBe(true), { timeout: 8_000, interval: 100 });
        // Long enough for a second loss to show if the new lock were not kept fresh.
        await new Promise((r) => setTimeout(r, FAST.staleMs + 500));
        expect(await exists(lockDir)).toBe(true);
        expect(onLost).not.toHaveBeenCalled();
    }, 20_000);

    it('reports the folder lost when another player takes it over', async () => {
        const onLost = vi.fn();
        await hold(onLost);
        await takeOver();
        await vi.waitFor(() => expect(onLost).toHaveBeenCalledTimes(1), { timeout: 12_000, interval: 100 });
        expect((onLost.mock.calls[0][0] as Error).message).toContain('another EZPlayer instance');
        // The other player's lock is left alone.
        expect(await exists(lockDir)).toBe(true);
    }, 20_000);

    it('does not report a loss after it was released', async () => {
        const onLost = vi.fn();
        const held = await hold(onLost);
        await held.release();
        await takeOver();
        await new Promise((r) => setTimeout(r, FAST.updateMs + 500));
        expect(onLost).not.toHaveBeenCalled();
    }, 20_000);
});
