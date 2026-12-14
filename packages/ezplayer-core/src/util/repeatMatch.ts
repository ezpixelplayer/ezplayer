import type { SequenceRecord } from '../types/DataTypes';

/** What makes two sequences the same song for repeat spacing: the one
 *  sequence, any take on the title by the artist, or any take on the title. */
export type RepeatMatch = 'exact' | 'title-artist' | 'title';

export const DEFAULT_REPEAT_MATCH: RepeatMatch = 'title-artist';

/** The repeat key of a sequence; sequences with the same key count as one song. */
export function repeatKeyFor(seq: SequenceRecord | undefined, match: RepeatMatch): string | undefined {
    if (!seq) return undefined;
    if (match === 'exact') return seq.id;
    const fold = (s: string | undefined) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    const title = fold(seq.work?.title);
    if (!title) return seq.id;
    return match === 'title' ? `t:${title}` : `ta:${title}|${fold(seq.work?.artist)}`;
}
