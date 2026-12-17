import { flattenModelGroups, type ModelGroupInfo } from 'xllayoutcalcs';
import type { Model3DData } from '../../types/model3d';

/**
 * Restrict a Model3DData to the models in one xLights preview, by xLights' own rule: models
 * assigned to it or to "All Previews" (shown in every preview but "Unassigned"), plus the members
 * of any model group so assigned. No assignment means "Default".
 * When `groupName` is null, returns the input unchanged.
 */
export function filterModelDataByLayoutGroup(
    data: Model3DData | null,
    groupName: string | null,
    modelGroups: ModelGroupInfo[] = [],
): Model3DData | null {
    if (!data || !groupName) return data;
    const inPreview = (layoutGroup?: string) =>
        (layoutGroup || 'Default') === groupName || (layoutGroup === 'All Previews' && groupName !== 'Unassigned');

    const models = data.metadata?.models ?? [];
    const shown = new Set<string>(models.filter((m) => inPreview(m.layoutGroup)).map((m) => m.name));

    const groupsShown = new Set(modelGroups.filter((g) => inPreview(g.layoutGroup)).map((g) => g.name));
    const known = new Set(models.map((m) => m.name));
    for (const g of flattenModelGroups(modelGroups, (n) => known.has(n))) {
        if (!groupsShown.has(g.name)) continue;
        g.models.forEach((n) => shown.add(n));
        // A submodel brings in the whole model it is part of.
        g.subModels.forEach((n) => shown.add(n.slice(0, n.indexOf('/'))));
    }

    const filteredModels = models.filter((m) => shown.has(m.name));
    return {
        ...data,
        points: data.points.filter((p) => p.metadata?.modelName !== undefined && shown.has(p.metadata.modelName)),
        metadata: data.metadata
            ? { ...data.metadata, totalModels: filteredModels.length, models: filteredModels }
            : data.metadata,
    };
}

/** The "Default" preview, or every model when that would be empty, so a first look is never blank. */
export function filterModelDataToDefault(data: Model3DData | null, modelGroups?: ModelGroupInfo[]): Model3DData | null {
    const filtered = filterModelDataByLayoutGroup(data, 'Default', modelGroups);
    return filtered?.points.length ? filtered : data;
}
