import { describe, expect, it } from 'vitest';
import {
    assignProfile,
    createProfile,
    deleteProfile,
    modelOutput,
    profileCandidates,
    suggestProfile,
    suggestProfiles,
    suggestionForModel,
    effectiveTweak,
    ownTweakKeys,
    profileMembers,
    setModelTweak,
    emptyTestTweakDoc,
    isNeutralTweak,
    mergeChunkWithNext,
    nextOrderOnPort,
    normalizeActiveTest,
    normalizeTestTweakDoc,
    planChunkWiring,
    portChains,
    resolveTestTargets,
    splitChunkAt,
    splitIntoStrings,
    validateChunks,
    xlightsChunks,
    type ModelPortChunk,
    type TestTweakDoc,
    type TweakModelInfo,
    type WiringModel,
} from './TestTweak';

const chunk = (
    nodeStart: number,
    nodeCount: number,
    port: number,
    order: number,
    controller = 'C1',
): ModelPortChunk => ({
    nodeStart,
    nodeCount,
    controller,
    port,
    order,
});

describe('normalizeTestTweakDoc', () => {
    it('keeps what parses and drops the rest', () => {
        const doc = normalizeTestTweakDoc({
            version: 99,
            models: {
                Arch: { colorOrder: 'grb', brightness: 250, gamma: 'x', colorTempK: 3000, junk: 1, profile: 'p1' },
                Star: { profile: 'gone' },
                Empty: {},
                Tree: {
                    chunks: [
                        { nodeStart: 50, nodeCount: 50, controller: 'C', port: 2, order: 20 },
                        { nodeStart: 0, nodeCount: 50, controller: 'C', port: 1, order: 10 },
                        { nodeStart: 'x' },
                    ],
                },
            },
            profiles: [
                { id: 'p1', name: 'Bullets', gamma: 2.2, brightness: 500, junk: 1 },
                { id: 'p1', name: 'dup' },
                { id: 'p2' },
            ],
            groups: [
                {
                    id: 'g1',
                    name: 'Roof',
                    models: ['Arch', 'Arch', 3],
                    subModels: ['Tree/Star', 'NoSlash'],
                    tweak: { brightness: 50 },
                },
                { id: 'g1', name: 'dup' },
                { name: 'no id' },
            ],
            presets: [
                { id: 'p1', name: 'Bars', pattern: { kind: 'bars', colors: ['#FF0000', 'red'], speed: 1 } },
                { id: 'p2', name: 'bad', pattern: { kind: 'nope' } },
            ],
        });
        expect(doc.version).toBe(2);
        expect(doc.profiles).toEqual([{ id: 'p1', name: 'Bullets', gamma: 2.2, brightness: 100 }]);
        expect(doc.models.Star).toBeUndefined();
        expect(doc.models.Arch).toEqual({ colorOrder: 'GRB', brightness: 100, colorTempK: 3000, profile: 'p1' });
        expect(doc.models.Empty).toBeUndefined();
        expect(doc.models.Tree.chunks!.map((c) => c.nodeStart)).toEqual([0, 50]);
        expect(doc.groups).toEqual([{ id: 'g1', name: 'Roof', models: ['Arch'], subModels: ['Tree/Star'] }]);
        expect(doc.presets).toEqual([
            { id: 'p1', name: 'Bars', pattern: { kind: 'bars', colors: ['#ff0000'], speed: 1 } },
        ]);
    });

    it('turns garbage into an empty document', () => {
        expect(normalizeTestTweakDoc(null)).toEqual(emptyTestTweakDoc());
        expect(normalizeTestTweakDoc('x')).toEqual(emptyTestTweakDoc());
    });

    it('validates an active test', () => {
        expect(
            normalizeActiveTest({ pattern: { kind: 'solid' }, targets: { models: ['A'], all: true }, ttlMs: 5 }),
        ).toEqual({
            pattern: { kind: 'solid' },
            targets: { models: ['A'], all: true },
            ttlMs: 100,
        });
        expect(normalizeActiveTest({ targets: {} })).toBeUndefined();
    });
});

describe('effectiveTweak', () => {
    const doc: TestTweakDoc = {
        ...emptyTestTweakDoc(),
        profiles: [
            { id: 'p1', name: 'Bullets', brightness: 80, colorOrder: 'GRB', gamma: 1.8 },
            { id: 'p2', name: 'Strip', colorTempK: 4000 },
        ],
        models: {
            Arch: { profile: 'p1', brightness: 50, gamma: 2.2 },
            Star: { profile: 'p1' },
            Tree: { profile: 'p2' },
            Loose: { brightness: 30 },
        },
        groups: [
            { id: 'g1', name: 'Roof', models: ['Arch', 'Star'], subModels: ['Tree/Star'] },
            { id: 'g2', name: 'All', models: ['Arch', 'Star', 'Tree'] },
        ],
    };

    it('takes each setting from the model, else from its one profile', () => {
        expect(effectiveTweak(doc, 'Arch')).toEqual({ brightness: 0.5, gamma: 2.2, colorOrder: 'GRB', profile: 'p1' });
        expect(effectiveTweak(doc, 'Star')).toEqual({ brightness: 0.8, gamma: 1.8, colorOrder: 'GRB', profile: 'p1' });
        expect(effectiveTweak(doc, 'Tree')).toEqual({ colorTempK: 4000, profile: 'p2' });
        expect(effectiveTweak(doc, 'Loose')).toEqual({ brightness: 0.3 });
    });

    it('is neutral for a model nothing mentions, and groups change nothing', () => {
        expect(isNeutralTweak(effectiveTweak(doc, 'Nobody'))).toBe(true);
        expect(isNeutralTweak(effectiveTweak(doc, 'Tree'))).toBe(false);
    });

    it('moves models between profiles, one at a time each', () => {
        expect(profileMembers(doc, 'p1')).toEqual(['Arch', 'Star']);
        const moved = assignProfile(doc, ['Star', 'New', 'Tree'], 'p2');
        expect(profileMembers(moved, 'p1')).toEqual(['Arch']);
        expect(profileMembers(moved, 'p2')).toEqual(['New', 'Star', 'Tree']);
        // Unassigning a model with nothing of its own drops it from the document.
        const cleared = assignProfile(moved, ['New', 'Arch'], undefined);
        expect(cleared.models.New).toBeUndefined();
        expect(cleared.models.Arch).toEqual({ brightness: 50, gamma: 2.2 });
        expect(assignProfile(doc, ['Star'], 'p1')).toBe(doc);
    });

    it("sets and clears a model's own settings", () => {
        expect(ownTweakKeys(doc.models.Arch)).toEqual(['brightness', 'gamma']);
        const set = setModelTweak(doc, 'Star', 'gamma', 2.5);
        expect(set.models.Star).toEqual({ profile: 'p1', gamma: 2.5 });
        expect(setModelTweak(doc, 'Loose', 'brightness', undefined).models.Loose).toBeUndefined();
    });

    it('unassigns the members of a deleted profile', () => {
        const d = deleteProfile(doc, 'p1');
        expect(d.profiles.map((p) => p.id)).toEqual(['p2']);
        expect(d.models.Arch).toEqual({ brightness: 50, gamma: 2.2 });
        expect(d.models.Star).toBeUndefined();
    });

    it('resolves targets through groups without duplicates', () => {
        expect(resolveTestTargets(doc, { models: ['Tree'], groups: ['g1', 'missing'] })).toEqual([
            'Tree',
            'Arch',
            'Star',
            'Tree/Star',
        ]);
        expect(resolveTestTargets(doc, { all: true, models: ['Arch'] }, ['A', 'Arch'])).toEqual(['A', 'Arch']);
        expect(resolveTestTargets(doc, { models: ['Arch'], subModels: ['Tree/Star'] })).toEqual(['Arch', 'Tree/Star']);
    });
});

describe('chunks', () => {
    it('splits into strings, keeping the placement of what was there', () => {
        expect(splitIntoStrings([50, 50, 0, 25])).toEqual([
            chunk(0, 50, 0, 0, ''),
            chunk(50, 50, 0, 0, ''),
            chunk(100, 25, 0, 0, ''),
        ]);
        const again = splitIntoStrings([50, 50], [chunk(0, 100, 3, 10)]);
        expect(again).toEqual([chunk(0, 50, 3, 10), chunk(50, 50, 3, 11)]);
    });

    it('cuts and merges', () => {
        const cut = splitChunkAt([chunk(0, 100, 1, 10)], 40);
        expect(cut.map((c) => [c.nodeStart, c.nodeCount, c.order])).toEqual([
            [0, 40, 10],
            [40, 60, 11],
        ]);
        expect(splitChunkAt(cut, 40)).toEqual(cut);
        expect(mergeChunkWithNext(cut, 0).map((c) => [c.nodeStart, c.nodeCount])).toEqual([[0, 100]]);
        expect(mergeChunkWithNext(cut, 1)).toBe(cut);
    });

    it('reports gaps, overlaps, overruns and unassigned chunks', () => {
        expect(validateChunks('M', [chunk(0, 50, 1, 1), chunk(50, 50, 1, 2)], 100)).toEqual([]);
        const msgs = validateChunks('M', [chunk(0, 40, 1, 1), chunk(50, 60, 0, 2), chunk(30, 5, 1, 3)], 100).map(
            (p) => p.message,
        );
        expect(msgs.some((m) => m.includes('overlaps'))).toBe(true);
        expect(msgs.some((m) => m.includes('not in any chunk'))).toBe(true);
        expect(msgs.some((m) => m.includes('past'))).toBe(true);
        expect(msgs.some((m) => m.includes('no controller port'))).toBe(true);
    });

    it('chains chunks on a port in ascending order, gaps allowed', () => {
        const doc: TestTweakDoc = {
            ...emptyTestTweakDoc(),
            models: {
                A: { chunks: [chunk(0, 10, 1, 100), chunk(10, 10, 2, 10)] },
                B: { chunks: [chunk(0, 5, 1, 11)] },
                C: { chunks: [chunk(0, 7, 1, 30), { ...chunk(7, 3, 1, 5), nullBefore: 2 }] },
            },
        };
        const chains = portChains(doc);
        expect(chains.map((c) => `${c.controller}:${c.port}`)).toEqual(['C1:1', 'C1:2']);
        expect(chains[0].entries.map((e) => `${e.model}@${e.chunk.order}`)).toEqual(['C@5', 'B@11', 'C@30', 'A@100']);
        expect(chains[0].pixels).toBe(10 + 5 + 7 + 3 + 2);
        expect(nextOrderOnPort(doc, 'C1', 1)).toBe(110);
        expect(nextOrderOnPort(doc, 'C1', 9)).toBe(10);
    });

    it('takes a dropped chunk without a port, and keeps it off the port chains', () => {
        const chunks = [chunk(0, 40, 1, 10), { ...chunk(40, 1, 0, 0, ''), drop: true }, chunk(41, 59, 1, 20)];
        expect(validateChunks('M', chunks, 100)).toEqual([]);
        const chains = portChains({ ...emptyTestTweakDoc(), models: { M: { chunks } } });
        expect(chains.length).toBe(1);
        expect(chains[0].pixels).toBe(99);
        expect(normalizeTestTweakDoc({ models: { M: { chunks } } }).models.M.chunks![1].drop).toBe(true);
    });

    it('restates the xLights wiring, with the skipped positions of a custom model as black pixels', () => {
        const info = {
            name: 'M',
            nodeCount: 10,
            stringNodeCounts: [5, 5],
            controller: 'C1',
            port: 5,
            smartRemote: 2,
        } as TweakModelInfo;
        expect(xlightsChunks(info)).toEqual([
            { nodeStart: 0, nodeCount: 5, controller: 'C1', port: 5, order: 10, smartRemote: 2 },
            { nodeStart: 5, nodeCount: 5, controller: 'C1', port: 6, order: 10, smartRemote: 2 },
        ]);
        const holey = {
            name: 'H',
            nodeCount: 6,
            stringNodeCounts: [4, 2],
            xlWire: [[{ nodeCount: 3, nullAfter: 1 }, { nodeCount: 1 }], [{ nodeCount: 2, nullBefore: 1 }]],
            controller: 'C1',
            port: 5,
        } as TweakModelInfo;
        const chunks = xlightsChunks(holey);
        expect(chunks).toEqual([
            { nodeStart: 0, nodeCount: 3, controller: 'C1', port: 5, order: 10, nullAfter: 1 },
            { nodeStart: 3, nodeCount: 1, controller: 'C1', port: 5, order: 20 },
            { nodeStart: 4, nodeCount: 2, controller: 'C1', port: 6, order: 10, nullBefore: 1 },
        ]);
        expect(validateChunks('H', chunks, 6)).toEqual([]);
    });
});

describe('planChunkWiring', () => {
    const models: WiringModel[] = [
        {
            name: 'A',
            controller: 'C1',
            nodeCount: 100,
            channelsPerNode: 3,
            spans: [{ nodeStart: 0, nodeCount: 100, channel: 1 }],
        },
        {
            name: 'B',
            controller: 'C1',
            nodeCount: 50,
            channelsPerNode: 3,
            spans: [{ nodeStart: 0, nodeCount: 50, channel: 301 }],
        },
        {
            name: 'X',
            controller: 'C2',
            nodeCount: 50,
            channelsPerNode: 3,
            spans: [{ nodeStart: 0, nodeCount: 50, channel: 1001 }],
        },
    ];
    const docOf = (m: TestTweakDoc['models']): TestTweakDoc => ({ ...emptyTestTweakDoc(), models: m });

    it('leaves a model that is split in place on its own channels', () => {
        const plan = planChunkWiring(docOf({ A: { chunks: [chunk(0, 60, 1, 10), chunk(60, 40, 2, 10)] } }), models);
        expect(plan.problems).toEqual([]);
        expect(plan.overridden).toEqual(['A']);
        expect(plan.strings.map((s) => [s.port, s.nodeStart, s.nodeCount, s.channel])).toEqual([
            [1, 0, 60, 1],
            [2, 60, 40, 181],
        ]);
    });

    it('gives black pixels channels of their own, from what a dropped node frees', () => {
        // Node 41 is not sent and a black pixel stands in for it: the wire is as long as before.
        const plan = planChunkWiring(
            docOf({
                A: {
                    chunks: [
                        chunk(0, 40, 1, 10),
                        { ...chunk(40, 1, 0, 0, ''), drop: true },
                        { ...chunk(41, 59, 1, 20), nullBefore: 1 },
                    ],
                },
            }),
            models,
        );
        expect(plan.problems).toEqual([]);
        expect(plan.overridden).toEqual(['A']);
        expect(plan.strings.map((s) => [s.nodeStart, s.nodeCount, s.channel, s.nullBefore ?? 0])).toEqual([
            [0, 40, 1, 0],
            [41, 59, 121, 1],
        ]);
    });

    it('needs room for an added black pixel, and takes it from spare channels', () => {
        const doc = docOf({ A: { chunks: [{ ...chunk(0, 100, 1, 10), nullAfter: 1 }] } });
        const full = planChunkWiring(doc, models);
        expect(full.overridden).toEqual([]);
        expect(full.problems.map((p) => p.model)).toEqual(['A']);

        const plan = planChunkWiring(doc, models, { C1: [{ channel: 451, count: 30 }] });
        expect(plan.problems).toEqual([]);
        expect(plan.strings.map((s) => [s.nodeStart, s.nodeCount, s.channel, s.nullAfter ?? 0])).toEqual([
            [0, 100, 1, 0],
            // The black pixel alone, on the first spare channels.
            [100, 0, 451, 1],
        ]);
    });

    it('lays a model whose wire has more positions than nodes back into its own channels', () => {
        // Six positions for four nodes: a custom model that skips two node numbers.
        const holey: WiringModel = {
            name: 'H',
            controller: 'C1',
            nodeCount: 4,
            channelsPerNode: 3,
            spans: [{ nodeStart: 0, nodeCount: 6, channel: 2001 }],
        };
        const plan = planChunkWiring(
            docOf({
                H: { chunks: [{ ...chunk(0, 2, 1, 10), nullBefore: 1, nullAfter: 1 }, chunk(2, 2, 1, 20)] },
            }),
            [...models, holey],
        );
        expect(plan.problems).toEqual([]);
        expect(plan.strings.map((s) => [s.nodeStart, s.nodeCount, s.channel])).toEqual([
            [0, 2, 2001],
            [2, 2, 2013],
        ]);
    });

    it('lays channels out in wire order, so start channel order is chain order', () => {
        // The second half of A goes first on port 1, then B, then the first half of A.
        const plan = planChunkWiring(
            docOf({
                A: { chunks: [chunk(0, 50, 1, 30), chunk(50, 50, 1, 10)] },
                B: { chunks: [chunk(0, 50, 1, 20)] },
            }),
            models,
        );
        expect(plan.problems).toEqual([]);
        expect(plan.strings.map((s) => [s.model, s.nodeStart, s.channel])).toEqual([
            ['A', 50, 1],
            ['B', 0, 151],
            ['A', 0, 301],
        ]);
    });

    it('swaps models between controllers when the channels fit', () => {
        const plan = planChunkWiring(
            docOf({ B: { chunks: [chunk(0, 50, 4, 10, 'C2')] }, X: { chunks: [chunk(0, 50, 7, 10, 'C1')] } }),
            models,
        );
        expect(plan.problems).toEqual([]);
        expect(plan.strings.map((s) => [s.model, s.controller, s.port, s.channel])).toEqual([
            ['X', 'C1', 7, 301],
            ['B', 'C2', 4, 1001],
        ]);
    });

    it('keeps the xLights wiring for a model its new controller has no channels for', () => {
        const plan = planChunkWiring(
            docOf({
                A: { chunks: [chunk(0, 60, 1, 10), chunk(60, 40, 2, 10)] },
                X: { chunks: [chunk(0, 50, 3, 10, 'C1')] },
            }),
            models,
        );
        expect(plan.overridden).toEqual(['A']);
        expect(plan.problems.map((p) => p.model)).toEqual(['X']);
        expect(plan.strings.every((s) => s.model === 'A')).toBe(true);
    });

    it('skips models whose chunks do not cover them', () => {
        const plan = planChunkWiring(docOf({ A: { chunks: [chunk(0, 60, 1, 10)] } }), models);
        expect(plan.overridden).toEqual([]);
        expect(plan.problems.length).toBe(1);
    });

    it('splits a chunk across free blocks, black at its ends, a reversed one last nodes first', () => {
        const split: WiringModel[] = [
            {
                name: 'S',
                controller: 'C1',
                nodeCount: 6,
                channelsPerNode: 3,
                spans: [
                    { nodeStart: 0, nodeCount: 3, channel: 1 },
                    { nodeStart: 3, nodeCount: 3, channel: 101 },
                ],
            },
        ];
        const plan = planChunkWiring(
            docOf({ S: { chunks: [{ ...chunk(0, 6, 1, 10), nullBefore: 1, nullAfter: 2, reverse: true }] } }),
            split,
            { C1: [{ channel: 201, count: 9 }] },
        );
        expect(plan.problems).toEqual([]);
        const piece = { model: 'S', chunkIndex: 0, controller: 'C1', port: 1, smartRemote: 0, reverse: true };
        expect(plan.strings).toEqual([
            { ...piece, nodeStart: 4, nodeCount: 2, channel: 1, nullBefore: 1 },
            { ...piece, nodeStart: 1, nodeCount: 3, channel: 101 },
            { ...piece, nodeStart: 0, nodeCount: 1, channel: 201, nullAfter: 2 },
        ]);
    });

    const controllers = [
        { name: 'C1', startChannel: 1, channels: 450 },
        { name: 'C2', startChannel: 1001, channels: 150 },
    ];

    it('grows a controller that has no room left, past its last channel', () => {
        const doc = docOf({ A: { chunks: [{ ...chunk(0, 100, 1, 10), nullAfter: 1 }] } });
        const plan = planChunkWiring(doc, models, {}, controllers);
        expect(plan.problems).toEqual([]);
        expect(plan.overridden).toEqual(['A']);
        expect(plan.strings.map((s) => [s.nodeStart, s.nodeCount, s.channel, s.nullAfter ?? 0])).toEqual([
            [0, 100, 1, 0],
            // The black pixel alone, on the first channels after the controller's own.
            [100, 0, 451, 1],
        ]);
        expect(plan.resized).toEqual([{ controller: 'C1', channels: 453, xlChannels: 450 }]);
    });

    it('grows the controller a model moves to, and uses spare channels first', () => {
        // X leaves C2 for C1, which has nothing free: its 150 channels go after C1's 450.
        const doc = docOf({ X: { chunks: [chunk(0, 50, 3, 10)] } });
        const plan = planChunkWiring(doc, models, {}, controllers);
        expect(plan.problems).toEqual([]);
        expect(plan.strings.map((s) => [s.controller, s.port, s.nodeCount, s.channel])).toEqual([['C1', 3, 50, 451]]);
        expect(plan.resized).toEqual([{ controller: 'C1', channels: 600, xlChannels: 450 }]);

        // With 30 channels spare the first ten nodes go there and the rest past the end.
        const some = planChunkWiring(doc, models, { C1: [{ channel: 401, count: 30 }] }, [
            { name: 'C1', startChannel: 1, channels: 450 },
        ]);
        expect(some.strings.map((s) => [s.nodeStart, s.nodeCount, s.channel])).toEqual([
            [0, 10, 401],
            [10, 40, 451],
        ]);
        expect(some.resized).toEqual([{ controller: 'C1', channels: 570, xlChannels: 450 }]);
    });

    it('sizes nothing when the pool is enough', () => {
        const plan = planChunkWiring(
            docOf({ A: { chunks: [chunk(0, 60, 1, 10), chunk(60, 40, 2, 10)] } }),
            models,
            {},
            controllers,
        );
        expect(plan.resized).toEqual([]);
    });

    it('reports a chunk on a controller the layout does not have', () => {
        const doc = docOf({ A: { chunks: [{ ...chunk(0, 100, 1, 10), controller: 'Gone' }] } });
        const plan = planChunkWiring(doc, models, {}, controllers);
        expect(plan.overridden).toEqual([]);
        expect(plan.problems).toEqual([
            { model: 'A', message: '"Gone" is not a controller of this layout; it keeps the xLights wiring.' },
        ]);
    });

    it('carries the other models of a port along, so black after one moves the next down the wire', () => {
        // A then B on port 1, as xLights has them; X on a port of its own.
        const wired = models.map((m) => ({
            ...m,
            xlChunks: [
                chunk(0, m.nodeCount, 1, m.name === 'B' ? 20 : 10, m.name === 'X' ? 'C2' : 'C1'),
            ],
        }));
        const doc = docOf({ A: { chunks: [{ ...chunk(0, 100, 1, 10), nullAfter: 1 }] } });
        const plan = planChunkWiring(doc, wired, {}, controllers);
        expect(plan.problems).toEqual([]);
        expect(plan.overridden).toEqual(['A', 'B']);
        expect(plan.carried).toEqual(['B']);
        expect(plan.strings.map((s) => [s.model, s.nodeStart, s.nodeCount, s.channel, s.nullAfter ?? 0])).toEqual([
            ['A', 0, 100, 1, 0],
            // The black pixel takes B's first channels, and B follows it.
            ['A', 100, 0, 301, 1],
            ['B', 0, 49, 304, 0],
            // B's last node is what no longer fits.
            ['B', 49, 1, 451, 0],
        ]);
        expect(plan.resized).toEqual([{ controller: 'C1', channels: 453, xlChannels: 450 }]);

        // Nothing rewired on the port: nobody is carried.
        expect(planChunkWiring(docOf({}), wired, {}, controllers).overridden).toEqual([]);
        // A moved off to a port of its own leaves B where it is.
        const moved = planChunkWiring(docOf({ A: { chunks: [chunk(0, 100, 2, 10)] } }), wired, {}, controllers);
        expect(moved.carried).toEqual([]);
    });

    it('keeps a position number that is not whole', () => {
        const doc = normalizeTestTweakDoc({ models: { A: { chunks: [{ ...chunk(0, 100, 1, 10), order: 20.643 }] } } });
        expect(doc.models.A.chunks![0].order).toBe(20.643);
    });

    it("gives a grouped model's node as many positions as it has pixels, and never cuts one", () => {
        // B's nodes are 4 pixels each: 50 nodes are 200 pixels, 600 channels, where the layout gave it 150.
        const grouped = models.map((m) => (m.name === 'B' ? { ...m, groupCount: 4 } : m));
        const doc = docOf({ B: { chunks: [{ ...chunk(0, 50, 2, 10), nullBefore: 1, reverse: true }] } });
        const plan = planChunkWiring(doc, grouped, {}, controllers);
        expect(plan.problems).toEqual([]);
        expect(plan.strings.map((s) => [s.nodeStart, s.nodeCount, s.channel, s.nullBefore ?? 0, s.groupCount ?? 1])).toEqual([
            // Its own 150 channels: the black pixel, then 12 nodes of 12 channels; the 5 left over hold no node.
            [38, 12, 301, 1, 4],
            // The other 38 nodes follow on at the controller's end.
            [0, 38, 451, 0, 4],
        ]);
        expect(plan.resized).toEqual([{ controller: 'C1', channels: 450 + 38 * 12, xlChannels: 450 }]);
        // On a port the model counts its pixels.
        expect(portChains(doc, (m) => (m === 'B' ? 4 : 1))[0].pixels).toBe(201);
        expect(portChains(doc)[0].pixels).toBe(51);
    });

    it('counts the models that are not rewired when finding the end of a port', () => {
        const info = (name: string, order: number): TweakModelInfo => ({
            name,
            type: 'Single Line',
            nodeCount: 10,
            channelsPerNode: 3,
            startChannel: 1,
            pixel: true,
            stringNodeCounts: [10],
            controller: 'C1',
            port: 1,
            xlChunks: [chunk(0, 10, 1, order)],
        });
        const all = [info('A', 10), info('B', 20), info('C', 30)];
        const doc = docOf({ C: { chunks: [chunk(0, 10, 1, 5)] } });
        expect(nextOrderOnPort(doc, 'C1', 1)).toBe(10);
        // B is on the port at 20; C's own number is the document's, not the 30 of the layout.
        expect(nextOrderOnPort(doc, 'C1', 1, 0, all)).toBe(30);
        expect(xlightsChunks(all[1])).toEqual([chunk(0, 10, 1, 20)]);
    });
});

describe('profiles from what xLights has', () => {
    const info = (name: string, p: Partial<TweakModelInfo> = {}): TweakModelInfo => ({
        name,
        type: 'Single Line',
        nodeCount: 50,
        channelsPerNode: 3,
        startChannel: 1,
        pixel: true,
        stringNodeCounts: [50],
        controller: 'C1',
        port: 1,
        xlStringOrder: 'RGB',
        xlDimGamma: 1,
        xlDimBrightness: 100,
        ...p,
    });
    const bullets = { xlStringOrder: 'GRB', xlDimGamma: 2.2, xlDimBrightness: 80 };
    const models = [
        info('Arch 1', bullets),
        info('Arch 2', bullets),
        info('Star', bullets),
        info('Strip'),
        info('Tree', { xlStringOrder: 'GRB', xlDimGamma: 2.2, xlDimBrightness: 50 }),
        info('Head', { pixel: false }),
    ];

    it('sends a model with its own value, else its profile, else what xLights has', () => {
        const doc: TestTweakDoc = {
            ...emptyTestTweakDoc(),
            profiles: [{ id: 'p', name: 'P', gamma: 1.8 }],
            models: { 'Arch 1': { profile: 'p', brightness: 60 } },
        };
        expect(modelOutput(doc, models[0])).toEqual({
            colorOrder: 'GRB',
            brightness: 60,
            gamma: 1.8,
            colorTempK: 6500,
            from: { colorOrder: 'xlights', brightness: 'model', gamma: 'profile', colorTempK: 'xlights' },
        });
        expect(modelOutput(emptyTestTweakDoc(), models[3]).from.gamma).toBe('xlights');
    });

    it('suggests a profile per set of models xLights sets up alike, biggest first', () => {
        const s = suggestProfiles(emptyTestTweakDoc(), models);
        expect(s.map((x) => [x.label, x.models])).toEqual([
            ['GRB · γ 2.2 · 80%', ['Arch 1', 'Arch 2', 'Star']],
            ['GRB · γ 2.2 · 50%', ['Tree']],
            ['RGB · γ 1 · 100%', ['Strip']],
        ]);
        expect(s[0].settings).toEqual({ colorOrder: 'GRB', gamma: 2.2, brightness: 80 });
    });

    it('goes by what a model sets for itself over xLights, and leaves out models already in a profile', () => {
        const doc: TestTweakDoc = {
            ...emptyTestTweakDoc(),
            profiles: [{ id: 'p', name: 'P' }],
            models: { 'Arch 2': { profile: 'p' }, Strip: { colorOrder: 'GRB', gamma: 2.2, brightness: 80 } },
        };
        const mine = suggestionForModel(doc, models, models[3]);
        expect(mine.label).toBe('GRB · γ 2.2 · 80%');
        expect(mine.models).toEqual(['Arch 1', 'Star', 'Strip']);
        // A model already in a profile still gets its own suggestion, with itself in it.
        expect(suggestionForModel(doc, models, models[1]).models).toEqual(['Arch 2', 'Arch 1', 'Star', 'Strip']);
    });

    it('creates a profile, moves the members in and drops what they set for themselves', () => {
        const doc: TestTweakDoc = {
            ...emptyTestTweakDoc(),
            models: { Strip: { colorOrder: 'GRB', gamma: 2.2, brightness: 80, colorTempK: 3000 } },
        };
        const made = createProfile(doc, { id: 'b', name: 'Bullets', colorOrder: 'GRB', gamma: 2.2, brightness: 80 }, [
            'Strip',
            'Star',
        ]);
        expect(made.profiles).toEqual([{ id: 'b', name: 'Bullets', colorOrder: 'GRB', gamma: 2.2, brightness: 80 }]);
        expect(made.models).toEqual({ Strip: { profile: 'b', colorTempK: 3000 }, Star: { profile: 'b' } });
    });

    it('suggests the best fitting profile for a model in none, and lists who a profile fits', () => {
        const doc: TestTweakDoc = {
            ...emptyTestTweakDoc(),
            profiles: [
                { id: 'loose', name: 'Any GRB', colorOrder: 'GRB' },
                { id: 'b', name: 'Bullets', colorOrder: 'GRB', gamma: 2.2, brightness: 80 },
                { id: 'warm', name: 'Warm', colorTempK: 3000 },
            ],
            models: { Star: { profile: 'loose' } },
        };
        expect(suggestProfile(doc, models[0])?.id).toBe('b');
        expect(suggestProfile(doc, models[4])?.id).toBe('loose');
        // Nothing but a color temperature says nothing about the kind of pixel.
        expect(suggestProfile(doc, models[3])).toBeUndefined();
        expect(suggestProfile(doc, models[2])).toBeUndefined();
        expect(profileCandidates(doc, models, doc.profiles[1])).toEqual(['Arch 1', 'Arch 2']);
    });
});
