/**
 * The playlist with any repeat of a sequence dropped: the first row for each
 * sequence stays where it is, later rows go.
 */
export function dedupePlaylistSongs<T extends { id: string }>(songs: readonly T[]): { songs: T[]; removed: number } {
    const seen = new Set<string>();
    const kept: T[] = [];
    for (const song of songs) {
        if (seen.has(song.id)) continue;
        seen.add(song.id);
        kept.push(song);
    }
    return { songs: kept, removed: songs.length - kept.length };
}
