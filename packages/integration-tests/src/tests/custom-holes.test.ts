/** A custom model whose grid skips a node number, on two strings.  xLights
 *  keeps node N at start + (N-1) * 3, so the skipped number stays a dark
 *  position on the wire: the model has seven nodes over eight positions.  The
 *  previews, a test pattern and a sequence must all put node 6 at channel 16,
 *  not close the gap.
 *
 *  Rewired in Test + Tweak, the skipped position is a black pixel the player
 *  sends: restating the xLights wiring keeps it, joining the chunks closes it,
 *  and a dropped node with a black pixel in its place blacks one pixel out.
 *  Wiring that needs more channels than the layout gave the controller makes
 *  the controller bigger: the player sends the extra, and the upload intent
 *  asks for an input that size. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockController, type MockController } from '@ezplayer/epp-mock-controller';
import { xlightsChunks, type ModelPortChunk, type TestTweakDoc, type TestTweakSnapshot } from '@ezplayer/ezplayer-core';
import { startEzPlayer, type EzPlayerProc } from '../harness/ezplayer-proc.js';
import { FppClient } from '../harness/fpp-client.js';
import { createFixtureShow, type FixtureShow } from '../fixtures/showfolder.js';
import { buildFseq } from '../fixtures/fseq.js';

const CHANNELS = 30;
/** Channels of positions 1..8; position 5 has no node. */
const WIRE = 24;
let mock: MockController;
let show: FixtureShow;
let app: EzPlayerProc;
let fpp: FppClient;

type Reply = ({ ok: true } & TestTweakSnapshot) | { ok: false; error: string };

async function ok(method: string, sub = '', body?: unknown): Promise<TestTweakSnapshot> {
    const res = await fetch(`${app.base}/api/ezp/testtweak${sub}`, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const reply = JSON.parse(await res.text()) as Reply;
    expect(res.status, JSON.stringify(reply)).toBe(200);
    if (!reply.ok) throw new Error(reply.error);
    return reply;
}

/** The first three bytes of each of the eight wire positions. */
const positions = () => {
    const bytes = mock.ddp.channelRange(0, CHANNELS);
    return Array.from({ length: WIRE / 3 }, (_, i) => Array.from(bytes.subarray(i * 3, i * 3 + 3)).join());
};

async function waitForPositions(want: string[], label: string, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const got = positions();
        if (got.join(' ') === want.join(' ')) return;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}: want ${want}, wire=${got}`);
        await new Promise((r) => setTimeout(r, 100));
    }
}

beforeAll(async () => {
    // Room past the layout's 30 channels, for the wiring that outgrows them.
    mock = await startMockController({ channels: CHANNELS + 6, ddpPort: 4048 });
    show = await createFixtureShow({
        channels: CHANNELS,
        modelsXml:
            '<model name="Col" DisplayAs="Custom" StringType="RGB Nodes" parm1="8" parm2="1" CustomStrings="2" ' +
            'String1="1" String2="4" CustomModelCompressed="1,0,0;2,0,1;3,0,2;4,0,3;6,0,5;7,0,6;8,0,7" ' +
            'StartChannel="!{controller}:1" Controller="{controller}" LayoutGroup="Default" PixelSize="2" ' +
            'WorldPosX="0" WorldPosY="0" WorldPosZ="0" ScaleX="1" ScaleY="1" ScaleZ="1" ' +
            'RotateX="0" RotateY="0" RotateZ="0" versionNumber="7"/>',
    });
    app = await startEzPlayer(show.dir);
    fpp = new FppClient(app.base);
    await fpp.upload('sequences', 'Flat.fseq', buildFseq({ channels: CHANNELS, frames: 400, value: 42 })); // 20s
    const res = await fpp.putPlaylist('Flat', {
        name: 'Flat',
        mainPlaylist: [{ type: 'sequence', sequenceName: 'Flat.fseq' }],
    });
    expect(res.status).toBe(200);
});

afterAll(async () => {
    await app?.stop();
    await mock?.stop();
    await show?.cleanup();
});

describe('a custom model that skips a node number', () => {
    it('has the nodes that exist, on their strings', async () => {
        const [m] = (await ok('GET')).models;
        expect(m).toMatchObject({ name: 'Col', nodeCount: 7, pixel: true, stringNodeCounts: [3, 4] });
    });

    it('gives the previews each node at its xLights channel', async () => {
        for (const path of ['model-coordinates', 'model-coordinates-2d']) {
            const coords = (await (await fetch(`${app.base}/api/ezp/${path}`)).json()) as Record<
                string,
                { nodes: { channel: number }[] }
            >;
            expect(
                coords.Col.nodes.map((n) => n.channel),
                path,
            ).toEqual([0, 3, 6, 9, 15, 18, 21]);
        }
    });

    it('lights every node of a test and leaves the skipped position dark', async () => {
        await ok('POST', '/test', {
            targets: { models: ['Col'] },
            pattern: { kind: 'solid', colors: ['#ff8000'], intensity: 1 },
        });
        const lit = '255,128,0';
        await waitForPositions([lit, lit, lit, lit, '0,0,0', lit, lit, lit], 'the test around the skipped position');
        // Nothing of the model past its last position.
        expect(Array.from(mock.ddp.channelRange(0, CHANNELS).subarray(WIRE))).toEqual([0, 0, 0, 0, 0, 0]);
        await ok('DELETE', '/test');
    });

    it('plays a sequence onto the same channels', async () => {
        await fpp.command('Start Playlist', 'Flat', 0, 0, 0);
        await fpp.waitForStatus((s) => s.status_name === 'playing', { label: 'play', timeoutMs: 20_000 });
        const deadline = Date.now() + 8000;
        for (;;) {
            const got = positions();
            // The skipped position is not the model's; whatever the file has there passes through.
            if ([0, 1, 2, 3, 5, 6, 7].every((i) => got[i] === '42,42,42')) break;
            if (Date.now() > deadline) throw new Error(`sequence never reached the model: wire=${got}`);
            await new Promise((r) => setTimeout(r, 100));
        }
        await fpp.command('Stop Now');
    });
});

describe('rewiring it', () => {
    const SEQ = '42,42,42';
    const DARK = '0,0,0';
    const docWith = (chunks: ModelPortChunk[]): TestTweakDoc => ({
        version: 2,
        models: { Col: { chunks } },
        profiles: [],
        groups: [],
        presets: [],
    });
    const intents = async (controller: string) => {
        const state = (await (await fetch(`${app.base}/api/ezp/controllers`)).json()) as {
            known?: {
                name: string;
                modelIntents?: {
                    name: string;
                    controllerPort: number;
                    startChannel: number;
                    nodeCount: number;
                    nullPixels?: number;
                    endNullPixels?: number;
                }[];
            }[];
        };
        return state.known?.find((k) => k.name === controller)?.modelIntents ?? [];
    };

    it('describes the wire as runs of nodes around the skipped position', async () => {
        const [m] = (await ok('GET')).models;
        expect(m.xlWire).toEqual([[{ nodeCount: 3 }], [{ nodeCount: 1, nullAfter: 1 }, { nodeCount: 3 }]]);
    });

    it('keeps the skipped position, as black the player sends, when the xLights wiring is restated', async () => {
        const first = await ok('GET');
        const controller = first.controllers[0].name;
        const chunks = xlightsChunks({ ...first.models[0], controller, port: 1 });
        expect(chunks.map((c) => [c.nodeStart, c.nodeCount, c.port, c.order, c.nullAfter ?? 0])).toEqual([
            [0, 3, 1, 10, 0],
            [3, 1, 2, 10, 1],
            [4, 3, 2, 20, 0],
        ]);
        const snap = await ok('PUT', '/doc', docWith(chunks));
        expect(snap.problems).toEqual([]);
        expect(snap.rewired).toEqual(['Col']);

        // The file has 42 on every channel. Not rewired, that passed through to the skipped position; now it is black.
        await fpp.command('Start Playlist', 'Flat', 0, 0, 0);
        await fpp.waitForStatus((s) => s.status_name === 'playing', { label: 'play', timeoutMs: 20_000 });
        await waitForPositions([SEQ, SEQ, SEQ, SEQ, DARK, SEQ, SEQ, SEQ], 'the xLights wire with a black position');

        // The controller is told plain strings, the black position inside one of them, and no nulls of its own.
        const got = await intents(controller);
        expect(got.map((i) => [i.name, i.controllerPort, i.startChannel, i.nodeCount])).toEqual([
            ['Col', 1, 1, 3],
            ['Col', 2, 10, 2],
            ['Col', 2, 16, 3],
        ]);
        expect(got.every((i) => !i.nullPixels && !i.endNullPixels)).toBe(true);
    });

    it('closes the gap when the model is one chunk', async () => {
        const controller = (await ok('GET')).controllers[0].name;
        const snap = await ok('PUT', '/doc', docWith([{ nodeStart: 0, nodeCount: 7, controller, port: 1, order: 10 }]));
        expect(snap.problems).toEqual([]);
        await waitForPositions([SEQ, SEQ, SEQ, SEQ, SEQ, SEQ, SEQ, DARK], 'seven nodes with no gap');
    });

    it('blacks out one pixel: its node is not sent and a black pixel stands in', async () => {
        const controller = (await ok('GET')).controllers[0].name;
        const snap = await ok(
            'PUT',
            '/doc',
            docWith([
                { nodeStart: 0, nodeCount: 2, controller, port: 1, order: 10 },
                { nodeStart: 2, nodeCount: 1, controller: '', port: 0, order: 0, drop: true },
                { nodeStart: 3, nodeCount: 4, controller, port: 1, order: 20, nullBefore: 1 },
            ]),
        );
        expect(snap.problems).toEqual([]);
        expect(snap.rewired).toEqual(['Col']);
        await waitForPositions([SEQ, SEQ, DARK, SEQ, SEQ, SEQ, SEQ, DARK], 'the third pixel blacked out');
    });

    it('makes the controller bigger when the wiring needs more channels than the layout gave it', async () => {
        const controller = (await ok('GET')).controllers[0].name;
        // Four black pixels and seven nodes: eleven positions on a controller with ten.
        const snap = await ok(
            'PUT',
            '/doc',
            docWith([{ nodeStart: 0, nodeCount: 7, controller, port: 1, order: 10, nullBefore: 4 }]),
        );
        expect(snap.problems).toEqual([]);
        expect(snap.rewired).toEqual(['Col']);
        expect(snap.resized).toEqual([{ controller, channels: 33, xlChannels: 30 }]);

        // The eleventh position is past the layout's last channel, and is sent all the same.
        await waitForPositions([DARK, DARK, DARK, DARK, SEQ, SEQ, SEQ, SEQ], 'four black pixels, then the nodes');
        const deadline = Date.now() + 8000;
        while (Array.from(mock.ddp.channelRange(24, 9)).join() !== Array(9).fill(42).join()) {
            if (Date.now() > deadline)
                throw new Error(`positions 9 to 11: ${Array.from(mock.ddp.channelRange(24, 12))}`);
            await new Promise((r) => setTimeout(r, 100));
        }
        expect(Array.from(mock.ddp.channelRange(33, 3))).toEqual([0, 0, 0]);

        // What the Controllers screen compares the device with, and what an upload writes.
        const state = (await (await fetch(`${app.base}/api/ezp/controllers`)).json()) as {
            known?: {
                name: string;
                channelCount?: number;
                xlChannelCount?: number;
                outputs?: { type: string; channels: number }[];
            }[];
        };
        const known = state.known?.find((k) => k.name === controller);
        expect(known?.channelCount).toBe(33);
        expect(known?.xlChannelCount).toBe(30);
        expect(known?.outputs?.map((o) => [o.type, o.channels])).toEqual([['ddp', 33]]);
        expect((await intents(controller)).map((i) => [i.startChannel, i.nodeCount])).toEqual([
            // The model's own two strings and the controller's spare channels, in port order...
            [1, 3],
            [10, 5],
            [25, 2],
            // ...and the last position on the first channel past the layout's 30.
            [31, 1],
        ]);
        await fpp.command('Stop Now');
        await ok('PUT', '/doc', { version: 2, models: {}, profiles: [], groups: [], presets: [] });
    });
});
