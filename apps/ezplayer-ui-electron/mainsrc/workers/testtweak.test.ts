import { describe, expect, it } from 'vitest';
import { emptyTestTweakDoc, planChunkWiring, type ControllerModelIntent, type TestTweakDoc } from '@ezplayer/ezplayer-core';
import type { XlControllerInfo, XlModelChannelInfo } from 'xllayoutcalcs';
import {
    adjustFromDoc,
    rewriteIntentsForPlan,
    spareChannelsFrom,
    wireExtentOf,
    wiringModelsFrom,
    xlWireOf,
} from './testtweak';

/** Just the fields the helpers read. */
function model(p: Partial<XlModelChannelInfo> & { name: string; startChannel: number; nodeCount: number }): XlModelChannelInfo {
    return {
        displayAs: 'Single Line',
        channelCount: p.nodeCount * 3,
        controllerName: 'C1',
        controllerPort: 1,
        controllerProtocol: 'ws2811',
        numPhysicalStrings: 1,
        stringNodeCounts: [p.nodeCount],
        stringStartChannels: [p.startChannel],
        ...p,
    } as XlModelChannelInfo;
}

const controllers = [
    { name: 'C1', startChannel: 1, maxChannels: 600 },
    { name: 'C2', startChannel: 601, maxChannels: 300 },
] as XlControllerInfo[];

const baseIntent = (m: XlModelChannelInfo): ControllerModelIntent => ({
    name: m.name,
    controllerPort: m.controllerPort,
    protocol: m.controllerProtocol,
    startChannel: m.startChannel,
    nodeCount: m.nodeCount,
    channels: m.channelCount,
    nullPixels: 2,
    smartRemote: 3,
    stringStartChannels: m.stringStartChannels,
    stringNodeCounts: m.stringNodeCounts,
});

describe('adjustFromDoc', () => {
    it('turns effective tweaks into output settings and leaves out models that set nothing', () => {
        const doc: TestTweakDoc = {
            ...emptyTestTweakDoc(),
            profiles: [{ id: 'p', name: 'P', brightness: 50, gamma: 2 }],
            models: {
                A: { profile: 'p', brightness: 25, colorOrder: 'GRB' },
                B: { brightness: 100, gamma: 1, colorTempK: 6500 },
                C: { colorTempK: 3000 },
                D: { profile: 'p' },
            },
        };
        const adj = adjustFromDoc(doc);
        // B sets a straight curve on purpose: that replaces the layout's dimming curve, so it is passed on.
        expect(Object.keys(adj).sort()).toEqual(['A', 'B', 'C', 'D']);
        expect(adj.B).toEqual({ gamma: 1, brightness: 1 });
        expect(adj.A).toEqual({ colorOrder: 'GRB', gamma: 2, brightness: 0.25 });
        expect(adj.D).toEqual({ gamma: 2, brightness: 0.5 });
        expect(adj.C.gain![0]).toBe(1);
        expect(adj.C.gain![2]).toBeLessThan(1);
    });
});

describe('wireExtentOf', () => {
    it('is the model itself when no node numbers are skipped', () => {
        const m = model({ name: 'A', startChannel: 10, nodeCount: 100, stringWireNodeCounts: [100] });
        expect(wireExtentOf(m)).toEqual({
            startChannel: 10,
            nodeCount: 100,
            channels: 300,
            stringNodeCounts: [100],
            skips: false,
        });
        // A parse from before the library reported the wire.
        expect(wireExtentOf(model({ name: 'B', startChannel: 10, nodeCount: 100 })).skips).toBe(false);
    });

    it('counts the skipped positions of a custom model, and starts where the wire does', () => {
        // Nodes 2..6 without 4 on two strings from nodes 1 and 4: four nodes, six positions, the first skipped.
        const m = model({
            name: 'H',
            displayAs: 'Custom',
            startChannel: 104,
            nodeCount: 4,
            numPhysicalStrings: 2,
            stringNodeCounts: [2, 2],
            stringStartChannels: [101, 110],
            stringWireNodeCounts: [3, 3],
        });
        expect(wireExtentOf(m)).toEqual({
            startChannel: 101,
            nodeCount: 6,
            channels: 18,
            stringNodeCounts: [3, 3],
            skips: true,
        });
        // The planner gets the whole wire to lay chunks back into.
        const [w] = wiringModelsFrom([m], controllers);
        expect(w.nodeCount).toBe(4);
        expect(w.spans).toEqual([
            { nodeStart: 0, nodeCount: 3, channel: 101 },
            { nodeStart: 3, nodeCount: 3, channel: 110 },
        ]);
    });

    it('describes each string as runs of nodes with the skipped positions around them', () => {
        const two = model({
            name: 'H',
            displayAs: 'Custom',
            startChannel: 104,
            nodeCount: 4,
            numPhysicalStrings: 2,
            stringNodeCounts: [2, 2],
            stringStartChannels: [101, 110],
            stringWireNodeCounts: [3, 3],
            stringWireRuns: [[{ offset: 1, nodeCount: 2 }], [{ offset: 1, nodeCount: 2 }]],
        });
        expect(xlWireOf(two)).toEqual([[{ nodeCount: 2, nullBefore: 1 }], [{ nodeCount: 2, nullBefore: 1 }]]);
        // Nodes 1..6 without 3 and 6.
        const one = model({
            name: 'G',
            displayAs: 'Custom',
            startChannel: 1,
            nodeCount: 4,
            stringWireNodeCounts: [6],
            stringWireRuns: [
                [
                    { offset: 0, nodeCount: 2 },
                    { offset: 3, nodeCount: 2 },
                ],
            ],
        });
        expect(xlWireOf(one)).toEqual([[{ nodeCount: 2, nullAfter: 1 }, { nodeCount: 2, nullAfter: 1 }]]);
        expect(xlWireOf(model({ name: 'A', startChannel: 10, nodeCount: 100, stringWireNodeCounts: [100] }))).toBeUndefined();
    });
});

describe('spareChannelsFrom', () => {
    it('is what no model uses on each controller, a holey model counted by its wire', () => {
        const models = [
            model({ name: 'A', startChannel: 1, nodeCount: 100 }),
            // Four nodes on six positions from channel 401.
            model({
                name: 'H',
                displayAs: 'Custom',
                startChannel: 404,
                nodeCount: 4,
                stringWireNodeCounts: [6],
                stringStartChannels: [401],
            }),
            model({ name: 'X', startChannel: 601, nodeCount: 100 }),
        ];
        expect(spareChannelsFrom(models, controllers)).toEqual({
            C1: [
                { channel: 301, count: 100 },
                { channel: 419, count: 182 },
            ],
        });
    });
});

describe('wiringModelsFrom', () => {
    it('finds the controller that carries a model by channel, and its per-string spans', () => {
        const models = [
            model({ name: 'A', startChannel: 1, nodeCount: 100 }),
            // Says C1, but its channels are in C2's range.
            model({ name: 'B', startChannel: 601, nodeCount: 50 }),
            model({ name: 'S', startChannel: 301, nodeCount: 20, numPhysicalStrings: 2, stringNodeCounts: [10, 10], stringStartChannels: [301, 401] }),
        ];
        const w = wiringModelsFrom(models, controllers);
        expect(w.map((m) => [m.name, m.controller])).toEqual([
            ['A', 'C1'],
            ['B', 'C2'],
            ['S', 'C1'],
        ]);
        expect(w[2].spans).toEqual([
            { nodeStart: 0, nodeCount: 10, channel: 301 },
            { nodeStart: 10, nodeCount: 10, channel: 401 },
        ]);
    });
});

describe('rewriteIntentsForPlan', () => {
    const models = [model({ name: 'A', startChannel: 1, nodeCount: 100 }), model({ name: 'B', startChannel: 301, nodeCount: 50 })];

    it('replaces an overridden model by one plain intent per planned piece', () => {
        const doc: TestTweakDoc = {
            ...emptyTestTweakDoc(),
            models: {
                A: {
                    chunks: [
                        { nodeStart: 0, nodeCount: 60, controller: 'C1', port: 3, order: 10, nullBefore: 1 },
                        { nodeStart: 60, nodeCount: 40, controller: 'C1', port: 4, order: 10, reverse: true, smartRemote: 2 },
                    ],
                },
            },
        };
        // The black pixel makes the wire one longer than A's own channels: the last position goes to spare ones.
        const plan = planChunkWiring(doc, wiringModelsFrom(models, controllers), spareChannelsFrom(models, controllers));
        expect(plan.problems).toEqual([]);
        const by = new Map<string, ControllerModelIntent[]>([['C1', models.map(baseIntent)]]);
        rewriteIntentsForPlan(by, plan, models, baseIntent);
        const c1 = by.get('C1')!;
        expect(c1.map((i) => [i.name, i.controllerPort, i.startChannel, i.nodeCount, i.channels])).toEqual([
            ['B', 1, 301, 50, 150],
            // 60 nodes and the black pixel before them, as one string of 61.
            ['A', 3, 1, 61, 183],
            ['A', 4, 184, 39, 117],
            ['A', 4, 451, 1, 3],
        ]);
        // Nulls and reversal are the player's now; the model's own remote and string spread give way to the chunk's.
        for (const i of c1.slice(1)) {
            expect(i.nullPixels).toBeUndefined();
            expect(i.endNullPixels).toBeUndefined();
            expect(i.reverse).toBeUndefined();
            expect(i.stringStartChannels).toBeUndefined();
        }
        expect(c1[1].smartRemote).toBeUndefined();
        expect(c1[2]).toMatchObject({ smartRemote: 2 });
        // The reversed chunk's last nodes are first on the wire.
        expect(plan.strings.map((s) => [s.nodeStart, s.nodeCount])).toEqual([
            [0, 60],
            [61, 39],
            [60, 1],
        ]);
        // B is untouched.
        expect(c1[0]).toEqual(baseIntent(models[1]));
    });

    it('does nothing without overrides', () => {
        const by = new Map<string, ControllerModelIntent[]>([['C1', models.map(baseIntent)]]);
        const before = JSON.stringify([...by]);
        rewriteIntentsForPlan(by, planChunkWiring(emptyTestTweakDoc(), wiringModelsFrom(models, controllers)), models, baseIntent);
        expect(JSON.stringify([...by])).toBe(before);
    });
});
