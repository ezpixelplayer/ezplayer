/** Rewiring checked at the pixels of a simulated Kulp K16-Max, on E1.31 with
 *  no channels to spare.
 *
 *  The mock answers as the board does, takes only the universes of its input
 *  table, and shows what each port's pixels light from the string settings it
 *  was last given and the data that arrived.  So a test reads a port the way
 *  one reads the lights: "A, a black pixel, B".
 *
 *  Port 1 has A then B; B has a null pixel and is reversed in xLights, both of
 *  which the controller does.  Port 2 has C.  A black pixel after A carries B
 *  along: B's null and reversal become the player's, its last position goes to
 *  a fourth universe, and the controller needs both its ports and its input
 *  configured again.  What the show wants is compared with the device at each
 *  step the way the Controllers screen compares them. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockController, type MockController } from '@ezplayer/epp-mock-controller';
import {
    reconcileInputs,
    reconcilePorts,
    type ControllerOpsState,
    type KnownController,
    type TestTweakDoc,
    type TestTweakSnapshot,
} from '@ezplayer/ezplayer-core';
import { startEzPlayer, type EzPlayerProc } from '../harness/ezplayer-proc.js';
import { FppClient } from '../harness/fpp-client.js';
import { createFixtureShow, type FixtureShow } from '../fixtures/showfolder.js';
import { buildFseq } from '../fixtures/fseq.js';

/** The name the layout sends to and the name the device gives itself: that is how the two are matched. */
const HOST = 'localhost';
const UNIVERSES = [1, 2, 3].map((universe) => ({ universe, size: 15 }));
const CHANNELS = 45;
/** Pixel n of the layout (1-15) has n on its three channels, so order and direction show. */
const px = (...n: number[]) => n.map((v) => [v, v, v]);
const DARK = [0, 0, 0];

/** As xLights wires it: A, then B behind its null pixel and backwards. */
const PORT1_XLIGHTS = [...px(1, 2, 3, 4, 5), DARK, ...px(10, 9, 8, 7, 6)];
/** With the black pixel after A: the same, one further down the wire. */
const PORT1_REWIRED = [...px(1, 2, 3, 4, 5), DARK, DARK, ...px(10, 9, 8, 7, 6)];
const PORT2 = px(11, 12, 13, 14, 15);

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

async function until(label: string, done: () => boolean | Promise<boolean>, timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!(await done())) {
        if (Date.now() > deadline) {
            throw new Error(
                `timed out waiting for ${label}; port 1 shows ${JSON.stringify(mock.portPixels(1).map((p) => p[0]))}, ` +
                    `port 2 ${JSON.stringify(mock.portPixels(2).map((p) => p[0]))}; configured ` +
                    JSON.stringify(
                        mock
                            .ports()
                            .map((p) => [
                                p.port,
                                p.strings.map((v) => [
                                    v.startChannel,
                                    v.pixelCount,
                                    v.nullNodes,
                                    v.endNulls,
                                    v.reverse,
                                ]),
                            ]),
                    ) +
                    `; universes seen ${mock.e131!.universesSeen()}, ignored ${mock.e131!.universesIgnored()}`,
            );
        }
        await new Promise((r) => setTimeout(r, 100));
    }
}

const shows = (port: number, want: number[][]) => JSON.stringify(mock.portPixels(port)) === JSON.stringify(want);

/** Read the device again and compare it with what the show wants, as the Controllers screen does. */
async function drift(): Promise<{ inputs: boolean; ports: number[]; read: boolean }> {
    await command({ cmd: 'status', id: id(), address: address(), depth: 'full' });
    const state = await controllers();
    const dev = state.devices[id()];
    const k = await known();
    const rows = reconcilePorts(k.ports ?? [], dev?.pixelPorts ?? [], k.startChannel, dev?.driverType);
    return {
        read: dev?.pixelPorts !== undefined && dev?.inputs !== undefined,
        inputs: reconcileInputs(k.outputs, dev?.inputs).drift,
        ports: rows.filter((r) => r.drift !== 'ok').map((r) => r.port),
    };
}

/** Reconfigure the controller in full and wait for it to have the ports. */
async function reconfigure(port1Pixels: number): Promise<void> {
    await command({ cmd: 'upload', id: id(), scope: 'full' });
    await until(`port 1 configured with ${port1Pixels} pixels`, () => mock.ports()[0]?.pixels === port1Pixels, 20_000);
}

async function play(): Promise<void> {
    await fpp.command('Start Playlist', 'Count', 1, 0, 0);
    await fpp.waitForStatus((s) => s.status_name === 'playing', { label: 'play', timeoutMs: 20_000 });
}

const docWith = (models: TestTweakDoc['models']): TestTweakDoc => ({
    version: 2,
    models,
    profiles: [],
    groups: [],
    presets: [],
});

const line = (name: string, startChannel: number, connection: string) =>
    `<model name="${name}" DisplayAs="Single Line" StringType="RGB Nodes" parm1="1" parm2="5" parm3="1" ` +
    `StartChannel="!{controller}:${startChannel}" Dir="L" Antialias="1" PixelSize="2" Transparency="0" ` +
    'LayoutGroup="Default" Controller="{controller}" WorldPosX="0" WorldPosY="0" WorldPosZ="0" ScaleX="1" ScaleY="1" ' +
    'ScaleZ="1" RotateX="0" RotateY="0" RotateZ="0" versionNumber="7" StartSide="B">' +
    `<ControllerConnection ${connection}/></model>`;

beforeAll(async () => {
    mock = await startMockController({
        name: HOST,
        personality: 'k16-max',
        channels: CHANNELS,
        ddpPort: 0,
        e131Port: 5568,
    });
    show = await createFixtureShow({
        controllerIp: HOST,
        controller: { vendor: 'KulpLights', model: 'K16', variant: 'K16-Max' },
        e131Universes: UNIVERSES,
        modelsXml:
            line('A', 1, 'Port="1" Protocol="ws2811"') +
            line('B', 16, 'Port="1" Protocol="ws2811" nullNodes="1" Reverse="1"') +
            line('C', 31, 'Port="2" Protocol="ws2811"'),
    });
    app = await startEzPlayer(show.dir);
    fpp = new FppClient(app.base);
    await fpp.upload(
        'sequences',
        'Count.fseq',
        buildFseq({
            channels: CHANNELS,
            frames: 2400, // 2 min
            pattern: (_f, ch) => {
                for (let i = 0; i < ch.length; i++) ch[i] = Math.floor(i / 3) + 1;
            },
        }),
    );
    const res = await fpp.putPlaylist('Count', {
        name: 'Count',
        mainPlaylist: [{ type: 'sequence', sequenceName: 'Count.fseq' }],
        repeat: 1,
    });
    expect(res.status).toBe(200);
    await play();
});

afterAll(async () => {
    await app?.stop();
    await mock?.stop();
    await show?.cleanup();
});

describe('a K16-Max as xLights lays it out', () => {
    it('is seen to need configuring when it comes out of the box', async () => {
        expect(mock.ports()).toEqual([]);
        expect((await drift()).ports).toEqual([1, 2]);
    });

    it('lights each port as the layout has it once configured, the controller doing the null and the reversal', async () => {
        await reconfigure(11);
        expect(mock.ports().map((p) => [p.port, p.pixels])).toEqual([
            [1, 11],
            [2, 5],
        ]);
        await until('port 1 as xLights wires it', () => shows(1, PORT1_XLIGHTS));
        await until('port 2', () => shows(2, PORT2));
        expect(await drift()).toEqual({ read: true, inputs: false, ports: [] });
    });
});

describe('a black pixel after the first model of a port', () => {
    it('carries the next model along and asks for a fourth universe', async () => {
        const controller = show.controllerName;
        const snap = await tweak(
            'PUT',
            '/doc',
            docWith({ A: { chunks: [{ nodeStart: 0, nodeCount: 5, controller, port: 1, order: 10, nullAfter: 1 }] } }),
        );
        expect(snap.problems).toEqual([]);
        expect(snap.rewired).toEqual(['A']);
        expect(snap.carried).toEqual(['B']);
        // Two more positions than the layout has: the black pixel, and B's null now that the player sends it.
        expect(snap.resized).toEqual([{ controller, channels: 51, xlChannels: 45 }]);
        expect((await known()).outputs?.map((o) => o.universe)).toEqual([1, 2, 3, 4]);
    });

    it('sees that the controller no longer matches, in its ports and in its input', async () => {
        const d = await drift();
        expect(d.inputs).toBe(true);
        expect(d.ports).toEqual([1]);
        // And it does not: the old settings on the new data are not the wire that was asked for.
        expect(shows(1, PORT1_REWIRED)).toBe(false);
        await until('the fourth universe, which the controller does not take', () =>
            mock.e131!.universesIgnored().includes(4),
        );
    });

    it('lights the port as rewired once the controller is reconfigured', async () => {
        // B's last string lands where B's own was, null and reversal and all: the upload has to clear them.
        await reconfigure(12);
        await until('A, the black pixel, then B as it was', () => shows(1, PORT1_REWIRED));
        // The other port is untouched.
        expect(shows(2, PORT2)).toBe(true);
        // The null and the reversal are in the data now: the controller is told plain strings.
        expect(mock.ports()[0].strings.every((s) => !s.reverse && s.nullNodes === 0 && s.endNulls === 0)).toBe(true);
        expect(mock.e131!.inputTable().map((u) => u.universe)).toEqual([1, 2, 3, 4]);
        expect(await drift()).toEqual({ read: true, inputs: false, ports: [] });
    });
});

describe('the controller configured behind the player’s back', () => {
    let rewiredStrings: unknown;
    let rewiredInputs: unknown;

    it('is seen to have drifted when xLights uploads its own layout over the rewiring', async () => {
        rewiredStrings = mock.http.outputs['co-bbbStrings'];
        rewiredInputs = mock.http.outputs.universeInputs;
        // What xLights would write: three universes, and port 1 as two strings with B's null and reversal.
        const post = (file: string, body: unknown) =>
            fetch(`${mock.url}/api/channel/output/${file}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
        const inputs = structuredClone(rewiredInputs) as { channelInputs: { universes: unknown[] }[] };
        inputs.channelInputs[0].universes.pop();
        await post('universeInputs', inputs);
        const strings = structuredClone(rewiredStrings) as {
            channelOutputs: { outputs: { portNumber: number; virtualStrings: Record<string, unknown>[] }[] }[];
        };
        const template = strings.channelOutputs[0].outputs[0].virtualStrings[0];
        strings.channelOutputs[0].outputs[0].virtualStrings = [
            { ...template, description: 'A', startChannel: 0, pixelCount: 5 },
            { ...template, description: 'B', startChannel: 15, pixelCount: 5, nullNodes: 1, reverse: 1 },
        ];
        await post('co-bbbStrings', strings);

        const d = await drift();
        expect(d.inputs).toBe(true);
        expect(d.ports).toEqual([1]);
        expect(shows(1, PORT1_REWIRED)).toBe(false);
    });

    it('is put right by reconfiguring', async () => {
        await command({ cmd: 'upload', id: id(), scope: 'full' });
        await until('the rewired port again', () => shows(1, PORT1_REWIRED), 20_000);
        expect(mock.http.outputs.universeInputs).toEqual(rewiredInputs);
        expect(await drift()).toEqual({ read: true, inputs: false, ports: [] });
    });
});

describe('the player restarted with the rewiring in place', () => {
    it('comes back sending the same wire and agreeing with the controller', async () => {
        const userDataDir = app.userDataDir;
        await app.stop();
        mock.e131!.reset();
        app = await startEzPlayer(show.dir, { userDataDir });
        fpp = new FppClient(app.base);
        const snap = await tweak('GET');
        expect(snap.rewired).toEqual(['A']);
        expect(snap.carried).toEqual(['B']);
        expect(snap.resized).toEqual([{ controller: show.controllerName, channels: 51, xlChannels: 45 }]);

        await play();
        await until('the rewired port after the restart', () => shows(1, PORT1_REWIRED), 30_000);
        await until('port 2 after the restart', () => shows(2, PORT2));
        expect(await drift()).toEqual({ read: true, inputs: false, ports: [] });
    });
});

describe('the rewiring undone', () => {
    it('goes back to the layout, which the controller then has to be given again', async () => {
        const snap = await tweak('PUT', '/doc', docWith({}));
        expect(snap.rewired).toEqual([]);
        expect(snap.carried).toBeUndefined();
        expect(snap.resized).toBeUndefined();

        const d = await drift();
        expect(d.ports).toEqual([1]);
        // A controller listening to more universes than the show sends is not a misconfiguration.
        expect(d.inputs).toBe(false);

        await reconfigure(11);
        await until('port 1 as xLights wires it', () => shows(1, PORT1_XLIGHTS));
        expect(shows(2, PORT2)).toBe(true);
        expect(mock.e131!.inputTable().map((u) => u.universe)).toEqual([1, 2, 3]);
        expect(await drift()).toEqual({ read: true, inputs: false, ports: [] });
    });
});
