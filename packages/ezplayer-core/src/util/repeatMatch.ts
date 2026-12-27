import type { SequenceRecord } from '../types/DataTypes';

/** What makes two sequences the same song for repeat spacing: the one
 *  sequence, any take on the title by the artist, or any take on the title. */
export type RepeatMatch = 'exact' | 'title-artist' | 'title';

export const DEFAULT_REPEAT_MATCH: RepeatMatch = 'title-artist';

/** The repeat key of a sequence; sequences with the same key count as one song. */
export function repeatKeyFor(seq: SequenceRecord | undefined, match: RepeatMatch): string | undefined {
    if (!seq) return undefined;
    if (match === 'exact') return seq.id;
    const title = foldForRepeat(seq.work?.title);
    if (!title) return seq.id;
    return match === 'title' ? `t:${title}` : `ta:${title}|${foldForRepeat(seq.work?.artist)}`;
}

/** A title or artist reduced to its letters and digits; case, spacing,
 *  punctuation and accents are ignored. */
export function foldForRepeat(s: string | undefined): string {
    return (s ?? '')
        .normalize('NFKD')
        .toLowerCase()
        .replace(/&/g, 'and')
        .replace(/[^\p{L}\p{N}]+/gu, '');
}
