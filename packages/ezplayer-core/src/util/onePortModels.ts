/**
 * xLights model types whose strings all leave one controller port, however
 * many strings the geometry counts: a run of arches or candy canes is wired as
 * one line, and a DMX fixture, an image, a label, a channel block or a window
 * frame has no string fan-out at all. Every other multi-string model (a tree,
 * a matrix, a custom model) takes a port per string.
 */
const ONE_PORT_TYPES: ReadonlySet<string> = new Set([
    'Arches',
    'Candy Canes',
    'Channel Block',
    'Image',
    'Label',
    'Window Frame',
]);

/** Whether a model of this xLights type puts each of its strings on its own port. */
export function modelSpreadsAcrossPorts(displayAs: string | undefined): boolean {
    if (!displayAs) return true;
    return !ONE_PORT_TYPES.has(displayAs) && !displayAs.startsWith('Dmx');
}
