import { describe, expect, it } from 'vitest';
import { modelSpreadsAcrossPorts } from '../src/util/onePortModels';

describe('modelSpreadsAcrossPorts', () => {
    it('keeps arches, candy canes and fixtures on one port', () => {
        for (const t of [
            'Arches',
            'Candy Canes',
            'Channel Block',
            'Image',
            'Label',
            'Window Frame',
            'DmxMovingHead',
            'DmxServo',
        ]) {
            expect(modelSpreadsAcrossPorts(t)).toBe(false);
        }
    });

    it('spreads the string-per-port types, and an unknown type', () => {
        for (const t of ['Tree', 'Matrix', 'Custom', 'Star', 'Circle', 'Icicles', 'Poly Line', 'Cube', undefined]) {
            expect(modelSpreadsAcrossPorts(t)).toBe(true);
        }
    });
});
