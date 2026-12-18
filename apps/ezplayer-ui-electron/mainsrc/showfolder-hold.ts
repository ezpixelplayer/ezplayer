/**
 * Holding the show-folder lock for as long as a player runs.
 *
 * Taking the lock is not enough: the lock can be lost afterwards, when its
 * directory is removed or another player takes it over. Two players on one
 * show folder then both drive the lights and the speakers. So when the lock is
 * lost this takes it back if nobody else holds it, and otherwise reports that
 * the folder now belongs to another player, so this one can stop.
 *
 * Free of any `electron` import, so it can be tested on its own.
 */

import fsp from 'fs/promises';
import lockfile from 'proper-lockfile';
import { showFolderLockPath, updateShowFolderLock } from './showfolder-lock.js';

export interface ShowFolderHoldOptions {
    /** Age at which a lock nobody refreshes counts as abandoned. */
    staleMs?: number;
    /** How often the held lock is refreshed. */
    updateMs?: number;
    /** Wait between attempts to take the lock back while the folder's storage is failing. */
    retryMs?: number;
}

export interface ShowFolderHold {
    /** Give the folder up. Safe to call more than once, and after the hold was lost. */
    release(): Promise<void>;
}

const DEFAULT_STALE_MS = 5_000;
const DEFAULT_UPDATE_MS = 2_000;
const DEFAULT_RETRY_MS = 2_000;
/** Gap between attempts while deciding whether another player holds the lock. */
const CONFIRM_STEP_MS = 1_000;

/**
 * Lock `showFolder` for this process. Rejects if another player holds it.
 *
 * `onLost` is called at most once, and only when another live player has taken
 * the folder. A lock that merely went missing, or storage that stopped
 * answering for a while, is repaired without calling it.
 */
export async function holdShowFolder(
    showFolder: string,
    onLost: (reason: Error) => void,
    opts: ShowFolderHoldOptions = {},
): Promise<ShowFolderHold> {
    const lockTarget = showFolderLockPath(showFolder);
    const stale = opts.staleMs ?? DEFAULT_STALE_MS;
    const update = opts.updateMs ?? DEFAULT_UPDATE_MS;
    const retryMs = opts.retryMs ?? DEFAULT_RETRY_MS;

    let releaseLock: (() => Promise<void>) | null = null;
    let closed = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let storageFaultLogged = false;

    const acquire = (retries: lockfile.LockOptions['retries']) =>
        lockfile.lock(lockTarget, { realpath: false, retries, update, stale, onCompromised });

    function onCompromised(err: Error) {
        releaseLock = null;
        if (closed) return;
        console.error(`[showfolder] lock on ${showFolder} was lost (${err.message}); taking it back`);
        void recover();
    }

    async function recover() {
        retryTimer = null;
        try {
            // A lock directory this process left behind looks held until it
            // goes stale, so keep trying for a little longer than that. Only a
            // lock that is still being refreshed belongs to another player.
            const release = await acquire({
                retries: Math.ceil(stale / CONFIRM_STEP_MS) + 1,
                factor: 1,
                minTimeout: CONFIRM_STEP_MS,
                maxTimeout: CONFIRM_STEP_MS,
            });
            if (closed) {
                await release().catch(() => undefined);
                return;
            }
            releaseLock = release;
            storageFaultLogged = false;
            await updateShowFolderLock(showFolder, { pid: process.pid }).catch(() => undefined);
            console.warn(`[showfolder] lock on ${showFolder} taken back`);
        } catch (err) {
            if (closed) return;
            if ((err as { code?: string }).code === 'ELOCKED') {
                closed = true;
                onLost(new Error(`Show folder was taken over by another EZPlayer instance: ${showFolder}`));
                return;
            }
            // The folder's storage is failing, which says nothing about a
            // second player. Keep playing and keep trying.
            if (!storageFaultLogged) {
                storageFaultLogged = true;
                console.error(`[showfolder] cannot re-lock ${showFolder} yet: ${(err as Error).message}`);
            }
            retryTimer = setTimeout(() => void recover(), retryMs);
            retryTimer.unref?.();
        }
    }

    // Ensure the target exists. The contents are ours: stamping the pid now
    // lets a later reader tell a live holder from a leftover file. Ports are
    // added once the server binds, so clear any left by an earlier run.
    await fsp.writeFile(lockTarget, '', { flag: 'a' });
    await updateShowFolderLock(showFolder, { pid: process.pid, webPort: undefined, kioskPort: undefined });
    releaseLock = await acquire({ retries: 4, factor: 2, minTimeout: 500, maxTimeout: 4_000 });

    return {
        async release() {
            closed = true;
            if (retryTimer) clearTimeout(retryTimer);
            retryTimer = null;
            const release = releaseLock;
            releaseLock = null;
            if (release) await release();
        },
    };
}
