import type { PlaylistRecord, ScheduledPlaylist } from '../types/DataTypes';

/**
 * What else changes when sequences are deleted: playlists lose their rows for
 * them, and a schedule drops an intro, outro or interstitial that named one.
 * Only the records that change come back, stamped with `now`.
 */
export function cascadeSequenceDeletes(
    deletedIds: ReadonlySet<string>,
    playlists: readonly PlaylistRecord[],
    schedules: readonly ScheduledPlaylist[],
    now: number = Date.now(),
): { playlists: PlaylistRecord[]; schedules: ScheduledPlaylist[] } {
    const out = { playlists: [] as PlaylistRecord[], schedules: [] as ScheduledPlaylist[] };
    if (!deletedIds.size) return out;
    for (const pl of playlists) {
        if (pl.deleted) continue;
        const items = pl.items.filter((i) => !deletedIds.has(i.id));
        if (items.length === pl.items.length) continue;
        out.playlists.push({ ...pl, items: items.map((i, n) => ({ ...i, sequence: n + 1 })), updatedAt: now });
    }
    for (const s of schedules) {
        if (s.deleted) continue;
        const next = { ...s };
        let changed = false;
        for (const key of ['preSequenceId', 'postSequenceId', 'interstitialSequenceId'] as const) {
            const id = next[key];
            if (id && deletedIds.has(id)) {
                delete next[key];
                changed = true;
            }
        }
        if (changed) out.schedules.push({ ...next, updatedAt: now });
    }
    return out;
}

/**
 * What else changes when playlists are deleted: a schedule built on one is
 * deleted with it, and a schedule drops an intro, outro or interstitial
 * playlist that was one. Only the schedules that change come back.
 */
export function cascadePlaylistDeletes(
    deletedIds: ReadonlySet<string>,
    schedules: readonly ScheduledPlaylist[],
    now: number = Date.now(),
): ScheduledPlaylist[] {
    const out: ScheduledPlaylist[] = [];
    if (!deletedIds.size) return out;
    for (const s of schedules) {
        if (s.deleted) continue;
        if (deletedIds.has(s.playlistId)) {
            out.push({ ...s, deleted: true, updatedAt: now });
            continue;
        }
        const next = { ...s };
        let changed = false;
        for (const key of ['prePlaylistId', 'postPlaylistId', 'interstitialPlaylistId'] as const) {
            const id = next[key];
            if (id && deletedIds.has(id)) {
                delete next[key];
                changed = true;
            }
        }
        if (changed) out.push({ ...next, updatedAt: now });
    }
    return out;
}
