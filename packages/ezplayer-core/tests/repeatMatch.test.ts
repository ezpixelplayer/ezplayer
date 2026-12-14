import { describe, expect, it } from 'vitest';
import type { SequenceRecord } from '../src/types/DataTypes';
import { repeatKeyFor } from '../src/util/repeatMatch';

const seq = (id: string, title: string, artist: string): SequenceRecord =>
    ({ id, instanceId: id, work: { title, artist, length: 10 } }) as SequenceRecord;

describe('repeatKeyFor', () => {
    const a = seq('1', 'Carol of the Bells', 'TSO');
    const b = seq('2', ' carol  of the bells ', 'tso');
    const c = seq('3', 'Carol of the Bells', 'Pentatonix');
    it('matches by the chosen fields, folding case and spacing', () => {
        expect(repeatKeyFor(a, 'exact')).toBe('1');
        expect(repeatKeyFor(a, 'title-artist')).toBe(repeatKeyFor(b, 'title-artist'));
        expect(repeatKeyFor(a, 'title-artist')).not.toBe(repeatKeyFor(c, 'title-artist'));
        expect(repeatKeyFor(a, 'title')).toBe(repeatKeyFor(c, 'title'));
    });
    it('falls back to the id without a title, and to nothing without a sequence', () => {
        expect(repeatKeyFor(seq('9', '', 'x'), 'title')).toBe('9');
        expect(repeatKeyFor(undefined, 'title')).toBeUndefined();
    });
});
