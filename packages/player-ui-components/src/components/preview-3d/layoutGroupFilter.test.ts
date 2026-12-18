import { describe, expect, it } from 'vitest';
import type { Model3DData, ModelMetadata } from '../../types/model3d';
import type { ModelGroupInfo } from 'xllayoutcalcs';
import { filterModelDataByLayoutGroup, filterModelDataToDefault } from './layoutGroupFilter';

const groups: [string, string | undefined][] = [
    ['Roofline', 'All Previews'],
    ['Ghost', 'Halloween'],
    ['Santa', 'XMAS'],
    ['Spare', 'Unassigned'],
    ['Arch', 'Default'],
    ['Old', undefined],
];
const data = {
    points: groups.map(([name]) => ({ id: name, x: 0, y: 0, z: 0, metadata: { modelName: name } })),
    metadata: { models: groups.map(([name, layoutGroup]) => ({ name, layoutGroup }) as ModelMetadata) },
} as Model3DData;

const shown = (group: string | null, modelGroups?: ModelGroupInfo[]) => {
    const r = filterModelDataByLayoutGroup(data, group, modelGroups)!;
    const points = r.points.map((p) => p.metadata?.modelName);
    expect(r.metadata?.models?.map((m) => m.name)).toEqual(points);
    return points;
};

describe('filterModelDataByLayoutGroup', () => {
    it('shows a preview its own models plus the All Previews ones', () => {
        expect(shown('Halloween')).toEqual(['Roofline', 'Ghost']);
        expect(shown('XMAS')).toEqual(['Roofline', 'Santa']);
    });

    it('leaves All Previews models out of Unassigned', () => {
        expect(shown('Unassigned')).toEqual(['Spare']);
    });

    it('counts a model with no assignment as Default', () => {
        expect(shown('Default')).toEqual(['Roofline', 'Arch', 'Old']);
    });

    it('adds the members of groups in the preview, through nested groups and submodels', () => {
        const modelGroups = [
            { name: 'Yard', members: ['Inner', 'Arch/Left', 'Gone'], layoutGroup: 'Halloween' },
            { name: 'Inner', members: ['Spare'], layoutGroup: 'XMAS' },
            { name: 'Everywhere', members: ['Old'], layoutGroup: 'All Previews' },
            { name: 'Other', members: ['Santa'] },
        ];
        expect(shown('Halloween', modelGroups)).toEqual(['Roofline', 'Ghost', 'Spare', 'Arch', 'Old']);
        expect(shown('Default', modelGroups)).toEqual(['Roofline', 'Santa', 'Arch', 'Old']);
    });

    it('shows everything when the Default preview would be empty', () => {
        const ghost = filterModelDataByLayoutGroup(data, 'Halloween')!;
        const seasonal = {
            points: ghost.points.filter((p) => p.id === 'Ghost'),
            metadata: { models: ghost.metadata!.models!.filter((m) => m.name === 'Ghost') },
        } as Model3DData;
        expect(filterModelDataToDefault(seasonal)).toBe(seasonal);
        expect(filterModelDataToDefault(data)!.points).toHaveLength(3);
    });

    it('returns the data untouched with no preview chosen', () => {
        expect(filterModelDataByLayoutGroup(data, null)).toBe(data);
    });
});
