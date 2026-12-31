/** Rewiring on an E1.31 controller that has no channels to spare.  Two models
 *  share a port; a black pixel after the first pushes the second down the
 *  wire and its last pixel off the end of the controller's universes.
 *
 *  The mock takes only the universes of its input table, as a real controller
 *  does.  So the player's extra universe is on the wire at once and lost on
 *  the controller until it is reconfigured; the reconcile says so, the upload
 *  fixes it, and undoing the wiring goes back the same way. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockController, type MockController } from '@ezplayer/epp-mock-controller';
import {
    reconcileInputs,
    type ControllerOpsState,
    type KnownController,
    type TestTweakDoc,
    type TestTweakSnapshot,
} from '@ezplayer/ezplayer-core';
import { startEzPlayer, type EzPlayerProc } from '../harness/ezplayer-proc.js';
import { FppClient } from '../harness/fpp-client.js';
import { createFixtureShow, type FixtureShow } from '../fixtures/showfolder.js';
import { buildFseq } from '../fixtures/fseq.js';

/** The controller is both a name the layout sends to and what the device calls itself, so the two are matched up. */
const HOST = 'localhost';
const UNIVERSES = [
    { universe: 1, size: 15 },
    { universe: 2, size: 15 },
];
const CHANNELS = 30;
const SEQ = '42,42,42';
const DARK = '0,0,0';

let mock: MockController;
let show: FixtureShow;
let app: EzPlayerProc;
let fpp: FppClient;

type Reply = ({ ok: true } & TestTweakSnapshot) | { ok: false; error: string };

async function tweak(method: string, sub = '', body?: unknown): Promise<TestTweakSnapshot> {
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

async function controllers(): Promise<ControllerOpsState> {
    const res = await fetch(`${app.base}/api/ezp/controllers`);
    expect(res.status).toBe(200);
    return (await res.json()) as ControllerOpsState;
}

async function command(body: Record<string, unknown>): Promise<void> {
    const res = await fetch(`${app.base}/api/ezp/controllers/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    expect(res.status, `${JSON.stringify(body)} -> ${await res.text()}`).toBe(200);
}

const address = () => `127.0.0.1:${mock.httpPort}`;
const id = () => `${address()}|direct`;
const known = async (): Promise<KnownController> =>
    (await controllers()).known!.find((k) => k.name === show.controllerName)!;

/** What the controller has let in, as pixels. */
const pixels = (count: number) => {
    const bytes = mock.e131!.channelRange(0, count * 3);
    return Array.from({ length: count }, (_, i) => Array.from(bytes.subarray(i * 3, i * 3 + 3)).join());
};

async function until(label: string, done: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!(await done())) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}; controller has ${pixels(11)}`);
        await new Promise((r) => setTimeout(r, 100));
    }
}

/** Read the device again and compare its input with what the show wants of it. */
async function inputDrift() {
    await command({ cmd: 'status', id: id(), address: address(), depth: 'full' });
    const state = await controllers();
    return reconcileInputs((await known()).outputs, state.devices[id()]?.inputs);
}

const docWith = (models: TestTweakDoc['models']): TestTweakDoc => ({
    version: 2,
    models,
    profiles: [],
    groups: [],
    presets: [],
});

const line = (name: string, startChannel: number) =>
    `<model name="${name}" DisplayAs="Single Line" StringType="RGB Nodes" parm1="1" parm2="5" parm3="1" ` +
    `StartChannel="!{controller}:${startChannel}" Dir="L" Antialias="1" PixelSize="2" Transparency="0" ` +
    'LayoutGroup="Default" Controller="{controller}" WorldPosX="0" WorldPosY="0" WorldPosZ="0" ScaleX="1" ScaleY="1" ' +
    'ScaleZ="1" RotateX="0" RotateY="0" RotateZ="0" versionNumber="7" StartSide="B">' +
    '<ControllerConnection Port="1" Protocol="ws2811"/></model>';

beforeAll(async () => {
    // Set up as the layout has it: two universes of five pixels each.
    mock = await startMockController({
        name: HOST,
        channels: CHANNELS,
        ddpPort: 0,
        e131Port: 5568,
        e131Inputs: [
            { universe: 1, startChannel: 1, channels: 15 },
            { universe: 2, startChannel: 16, channels: 15 },
        ],
    });
    show = await createFixtureShow({
        controllerIp: HOST,
        e131Universes: UNIVERSES,
        modelsXml: line('A', 1) + line('B', 16),
    });
    app = await startEzPlayer(show.dir);
    fpp = new FppClient(app.base);
    await fpp.upload('sequences', 'Flat.fseq', buildFseq({ channels: CHANNELS, frames: 1200, value: 42 })); // 60s
    const res = await fpp.putPlaylist('Flat', {
        name: 'Flat',
        mainPlaylist: [{ type: 'sequence', sequenceName: 'Flat.fseq' }],
        repeat: 1,
    });
    expect(res.status).toBe(200);
    await fpp.command('Start Playlist', 'Flat', 1, 0, 0);
    await fpp.waitForStatus((s) => s.status_name === 'playing', { label: 'play', timeoutMs: 20_000 });
});

afterAll(async () => {
    await app?.stop();
    await mock?.stop();
    await show?.cleanup();
});

describe('an E1.31 controller with no channels to spare', () => {
    it('plays onto the universes the layout gives it', async () => {
        await until('the sequence on both models', () => pixels(10).every((p) => p === SEQ));
        expect(mock.e131!.universesIgnored()).toEqual([]);
        expect((await known()).outputs?.map((o) => [o.type.toLowerCase(), o.universe, o.channels])).toEqual([
            ['e131', 1, 15],
            ['e131', 2, 15],
        ]);
    });

    it('agrees with the controller as it was set up', async () => {
        const r = await inputDrift();
        expect(r.actualSummary).not.toBe('not read');
        expect(r.drift, JSON.stringify(r)).toBe(false);
    });

    it('sends a third universe when a black pixel pushes the second model past the end', async () => {
        const controller = show.controllerName;
        const snap = await tweak(
            'PUT',
            '/doc',
            docWith({ A: { chunks: [{ nodeStart: 0, nodeCount: 5, controller, port: 1, order: 10, nullAfter: 1 }] } }),
        );
        expect(snap.problems).toEqual([]);
        expect(snap.rewired).toEqual(['A']);
        expect(snap.carried).toEqual(['B']);
        expect(snap.resized).toEqual([{ controller, channels: 33, xlChannels: 30 }]);

        // On the wire at once, on the next universe number: B's last pixel and nothing else lit.
        await until('universe 3 on the wire', () => mock.e131!.packetsReceived(3) > 0);
        await until(
            'the last pixel in universe 3',
            () => Array.from(mock.e131!.universeData(3)!.subarray(0, 3)).join() === SEQ,
        );
        expect(Array.from(mock.e131!.universeData(3)!.subarray(3)).every((b) => b === 0)).toBe(true);

        // The controller does not listen to it yet: A, the black pixel, and four of B's five.
        await until('the black pixel after A', () => pixels(6)[5] === DARK);
        expect(pixels(11)).toEqual([SEQ, SEQ, SEQ, SEQ, SEQ, DARK, SEQ, SEQ, SEQ, SEQ, DARK]);
        expect(mock.e131!.universesIgnored()).toEqual([3]);
    });

    it('wants an input with the third universe, and sees the controller does not have it', async () => {
        const k = await known();
        expect(k.channelCount).toBe(33);
        expect(k.xlChannelCount).toBe(30);
        expect(k.outputs?.map((o) => [o.universe, o.startChannel, o.channels])).toEqual([
            [1, 1, 15],
            [2, 16, 15],
            [3, 31, 15],
        ]);
        // The port is one string in wire order: A, black, B.
        const port = [...(k.modelIntents ?? [])].sort((a, b) => a.startChannel - b.startChannel);
        expect(port.map((i) => [i.name, i.controllerPort, i.startChannel, i.nodeCount])).toEqual([
            ['A', 1, 1, 5],
            ['A', 1, 16, 1],
            ['B', 1, 19, 4],
            ['B', 1, 31, 1],
        ]);
        const r = await inputDrift();
        expect(r.drift, JSON.stringify(r)).toBe(true);
    });

    it('reconfigures the controller, which then lights the last pixel', async () => {
        await command({ cmd: 'upload', id: id(), scope: 'inputs' });
        await until('the third universe in the input table', () => mock.e131!.inputTable().length === 3, 20_000);
        expect(mock.e131!.inputTable()).toEqual([
            { universe: 1, startChannel: 1, channels: 15 },
            { universe: 2, startChannel: 16, channels: 15 },
            { universe: 3, startChannel: 31, channels: 15 },
        ]);
        await until('all of B', () => pixels(11)[10] === SEQ);
        expect(pixels(11)).toEqual([SEQ, SEQ, SEQ, SEQ, SEQ, DARK, SEQ, SEQ, SEQ, SEQ, SEQ]);
        expect(mock.e131!.universesIgnored()).toEqual([]);
        const r = await inputDrift();
        expect(r.drift, JSON.stringify(r)).toBe(false);
    });

    it('goes back to two universes when the wiring is undone', async () => {
        const snap = await tweak('PUT', '/doc', docWith({}));
        expect(snap.rewired).toEqual([]);
        expect(snap.carried).toBeUndefined();
        expect(snap.resized).toBeUndefined();
        expect((await known()).outputs?.map((o) => o.universe)).toEqual([1, 2]);
        expect((await known()).xlChannelCount).toBeUndefined();

        // The models are back on their own channels, and universe 3 is no longer sent.
        await until('both models with no gap', () => pixels(10).every((p) => p === SEQ));
        const before = mock.e131!.packetsReceived(3);
        await mock.e131!.waitForPackets(1, 20);
        expect(mock.e131!.packetsReceived(3)).toBe(before);

        await command({ cmd: 'upload', id: id(), scope: 'inputs' });
        await until('two universes in the input table', () => mock.e131!.inputTable().length === 2, 20_000);
        await until('both models after the upload', () => pixels(10).every((p) => p === SEQ));
    });
});
