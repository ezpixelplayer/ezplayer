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
    it('ignores punctuation, spacing and accents', () => {
        const key = (title: string, artist = 'x') => repeatKeyFor(seq('1', title, artist), 'title-artist');
        expect(key("You're a mean one mr grinch")).toBe(key('Youre a Mean One, Mr. Grinch'));
        expect(key('You’re a Mean One Mr Grinch')).toBe(key("You're a mean one mr grinch"));
        expect(key('Jingle Bells')).toBe(key('JingleBells'));
        expect(key('Feliz Navidad', 'José Feliciano')).toBe(key('Feliz Navidad', 'Jose Feliciano'));
        expect(key('Mr. & Mrs. Claus')).toBe(key('Mr and Mrs Claus'));
        // still different songs
        expect(key('Carol of the Bells 1')).not.toBe(key('Carol of the Bells 2'));
        expect(key('きよしこの夜')).not.toBe(key('ジングルベル'));
        // nothing left to match on: the sequence itself
        expect(repeatKeyFor(seq('7', '!!!', 'x'), 'title')).toBe('7');
    });
    it('falls back to the id without a title, and to nothing without a sequence', () => {
        expect(repeatKeyFor(seq('9', '', 'x'), 'title')).toBe('9');
        expect(repeatKeyFor(undefined, 'title')).toBeUndefined();
    });
});
