/** What a controller does to a string, taken over by the player when the string
 *  is rewired: grouping, zig-zag, reversal, color order, gamma, brightness.
 *
 *  The measure is the wire.  The simulated K16-Max works out the bytes each
 *  physical pixel of a port is sent from the string settings it was last given
 *  and the data that arrived, the way FPP does.  As xLights lays the show out
 *  the controller does all of the work; after a rewiring the player does it and
 *  the controller is told plain strings.  The lights must not be able to tell:
 *  the bytes are the same, with the black pixel that was asked for among them.
 *
 *  Port 1: A (plain, so it gets the controller's default brightness), G (two
 *  nodes of three pixels each, with its own brightness, gamma and color order),
 *  Z (folded every two pixels and reversed).  Port 2: C, which is never touched. */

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

const HOST = 'localhost';
const UNIVERSES = [1, 2, 3].map((universe) => ({ universe, size: 15 }));
const CHANNELS = 45;
/** Every channel its own value, so a swapped color or a moved pixel shows. */
const value = (channel0: number) => 10 + channel0 * 5;
/** The three values the sequence has for the pixel whose first channel (0-based) this is. */
const data = (channel0: number) => [value(channel0), value(channel0 + 1), value(channel0 + 2)];
const DARK = [0, 0, 0];

/** The controller's default brightness, which xLights manages: what a string that sets none gets. */
const DEFAULT_BRIGHTNESS = 50;
const curve = (v: number, brightness: number, gamma = 1) => Math.round(2.55 * brightness * Math.pow(v / 255, gamma));

/** Port 1 as the layout means it, worked out here from the sequence and the layout alone. */
function port1AsLaidOut(): number[][] {
    const out: number[][] = [];
    // A: five pixels from channel 0, at the default brightness.
    for (let p = 0; p < 5; p++) out.push(data(p * 3).map((v) => curve(v, DEFAULT_BRIGHTNESS)));
    // G: two nodes from channel 15, three pixels each, 80% at gamma 2, sent green first.
    for (let n = 0; n < 2; n++) {
        const [r, g, b] = data(15 + n * 3).map((v) => curve(v, 80, 2));
        for (let k = 0; k < 3; k++) out.push([g, r, b]);
    }
    // Z: six pixels from channel 21, folded in twos (0 1, 3 2, 4 5) and then turned round.
    for (const p of [5, 4, 2, 3, 1, 0]) out.push(data(21 + p * 3).map((v) => curve(v, DEFAULT_BRIGHTNESS)));
    return out;
}
const PORT1 = port1AsLaidOut();
/** With a black pixel after A: the same, and one more. */
const PORT1_REWIRED = [...PORT1.slice(0, 5), DARK, ...PORT1.slice(5)];
const PORT2 = [39, 42].map((c) => data(c).map((v) => curve(v, DEFAULT_BRIGHTNESS)));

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

const settingsOf = (port: number) =>
    (mock.ports().find((p) => p.port === port)?.strings ?? []).map((v) => ({
        pixels: v.pixelCount,
        nulls: v.nullNodes + v.endNulls,
        reverse: v.reverse,
        group: v.groupCount,
        zigZag: v.zigZag,
        colorOrder: v.colorOrder,
        brightness: v.brightness,
        gamma: v.gamma,
    }));

async function until(label: string, done: () => boolean | Promise<boolean>, timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!(await done())) {
        if (Date.now() > deadline) {
            throw new Error(
                `timed out waiting for ${label}; port 1 is sent ${JSON.stringify(mock.portWire(1))}, ` +
                    `configured ${JSON.stringify(settingsOf(1))}; universes seen ${mock.e131!.universesSeen()}, ` +
                    `ignored ${mock.e131!.universesIgnored()}`,
            );
        }
        await new Promise((r) => setTimeout(r, 100));
    }
}

/** The same pixels, give or take one step of rounding: two curves in a row are not rounded where one is. */
const near = (have: number[][], want: number[][]) =>
    have.length === want.length && have.every((px, i) => px.every((v, k) => Math.abs(v - want[i][k]) <= 1));
const sent = (port: number, want: number[][]) => near(mock.portWire(port), want);

async function drift(): Promise<{ inputs: boolean; ports: number[] }> {
    await command({ cmd: 'status', id: id(), address: address(), depth: 'full' });
    const state = await controllers();
    const dev = state.devices[id()];
    const k = await known();
    // Held to what the show sets, as the Controllers screen holds a controller that xLights manages.
    const rows = reconcilePorts(k.ports ?? [], dev?.pixelPorts ?? [], k.startChannel, dev?.driverType, {
        check: 'all',
        defaultBrightness: k.defaultBrightness,
        defaultGamma: k.defaultGamma,
    });
    return {
        inputs: reconcileInputs(k.outputs, dev?.inputs).drift,
        ports: rows.filter((r) => r.drift !== 'ok').map((r) => r.port),
    };
}

async function reconfigure(port1Pixels: number): Promise<void> {
    await command({ cmd: 'upload', id: id(), scope: 'full' });
    await until(`port 1 configured with ${port1Pixels} pixels`, () => mock.ports()[0]?.pixels === port1Pixels, 20_000);
}

const docWith = (models: TestTweakDoc['models']): TestTweakDoc => ({
    version: 2,
    models,
    profiles: [],
    groups: [],
    presets: [],
});

const line = (name: string, nodes: number, startChannel: number, connection: string) =>
    `<model name="${name}" DisplayAs="Single Line" StringType="RGB Nodes" parm1="1" parm2="${nodes}" parm3="1" ` +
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
        controllerAttrs: `FullxLightsControl="TRUE" DefaultBrightnessUnderFullControl="${DEFAULT_BRIGHTNESS}"`,
        e131Universes: UNIVERSES,
        modelsXml:
            line('A', 5, 1, 'Port="1" Protocol="ws2811"') +
            line('G', 2, 16, 'Port="1" Protocol="ws2811" groupCount="3" brightness="80" gamma="2" colorOrder="GRB"') +
            line('Z', 6, 22, 'Port="1" Protocol="ws2811" zigZag="2" reverse="1"') +
            line('C', 2, 40, 'Port="2" Protocol="ws2811"'),
    });
    app = await startEzPlayer(show.dir);
    fpp = new FppClient(app.base);
    await fpp.upload(
        'sequences',
        'Values.fseq',
        buildFseq({
            channels: CHANNELS,
            frames: 2400, // 2 min
            pattern: (_f, ch) => {
                for (let i = 0; i < ch.length; i++) ch[i] = value(i);
            },
        }),
    );
    const res = await fpp.putPlaylist('Values', {
        name: 'Values',
        mainPlaylist: [{ type: 'sequence', sequenceName: 'Values.fseq' }],
        repeat: 1,
    });
    expect(res.status).toBe(200);
    await fpp.command('Start Playlist', 'Values', 1, 0, 0);
    await fpp.waitForStatus((s) => s.status_name === 'playing', { label: 'play', timeoutMs: 20_000 });
});

afterAll(async () => {
    await app?.stop();
    await mock?.stop();
    await show?.cleanup();
});

describe('strings whose settings the controller applies', () => {
    it('are configured as the layout has them, and the controller does the work', async () => {
        // Out of the box nothing is on its ports; reading it is also how the player comes to know it.
        expect((await drift()).ports).toEqual([1, 2]);
        // 5 of A, 6 lit by G's two nodes, 6 of Z.
        await reconfigure(17);
        expect(settingsOf(1)).toEqual([
            {
                pixels: 5,
                nulls: 0,
                reverse: false,
                group: 1,
                zigZag: 0,
                colorOrder: 'RGB',
                brightness: DEFAULT_BRIGHTNESS,
                gamma: 1,
            },
            { pixels: 6, nulls: 0, reverse: false, group: 3, zigZag: 0, colorOrder: 'GRB', brightness: 80, gamma: 2 },
            {
                pixels: 6,
                nulls: 0,
                reverse: true,
                group: 1,
                zigZag: 2,
                colorOrder: 'RGB',
                brightness: DEFAULT_BRIGHTNESS,
                gamma: 1,
            },
        ]);
        await until('port 1 as laid out', () => sent(1, PORT1));
        await until('port 2', () => sent(2, PORT2));
        expect(await drift()).toEqual({ inputs: false, ports: [] });
    });
});

describe('the same strings rewired', () => {
    it('take the pixels they light, not the nodes they have, from the controller', async () => {
        const controller = show.controllerName;
        const snap = await tweak(
            'PUT',
            '/doc',
            docWith({ A: { chunks: [{ nodeStart: 0, nodeCount: 5, controller, port: 1, order: 10, nullAfter: 1 }] } }),
        );
        expect(snap.problems).toEqual([]);
        expect(snap.rewired).toEqual(['A']);
        expect(snap.carried).toEqual(['G', 'Z']);
        // The black pixel takes 3 channels and G's two nodes are six pixels now, 12 more; and the 3 channels left of
        // G's own after the black pixel hold no node of 9, so they go unused.
        expect(snap.resized).toEqual([{ controller, channels: 63, xlChannels: 45 }]);
        expect(snap.models.find((m) => m.name === 'G')?.xlGroupCount).toBe(3);
        expect((await known()).outputs?.map((o) => o.universe)).toEqual([1, 2, 3, 4, 5]);
        const d = await drift();
        expect(d.inputs).toBe(true);
        expect(d.ports).toEqual([1]);
    });

    it('are sent the same bytes, the player doing the work and the controller told plain strings', async () => {
        await reconfigure(18);
        for (const s of settingsOf(1)) {
            expect(s).toMatchObject({
                nulls: 0,
                reverse: false,
                zigZag: 0,
                colorOrder: 'RGB',
                brightness: 100,
                gamma: 1,
            });
            expect(s.group).toBeLessThanOrEqual(1);
        }
        await until('port 1 as laid out, with the black pixel after A', () => sent(1, PORT1_REWIRED));
        // The port nobody rewired is still the controller's to do.
        expect(settingsOf(2)).toMatchObject([{ pixels: 2, brightness: DEFAULT_BRIGHTNESS }]);
        expect(sent(2, PORT2)).toBe(true);
        expect(mock.e131!.inputTable().map((u) => u.universe)).toEqual([1, 2, 3, 4, 5]);
        expect(await drift()).toEqual({ inputs: false, ports: [] });
    });

    it('are seen to have drifted when the controller is given a setting of its own again', async () => {
        const strings = structuredClone(mock.http.outputs['co-bbbStrings']) as {
            channelOutputs: { outputs: { portNumber: number; virtualStrings: Record<string, unknown>[] }[] }[];
        };
        const port1 = strings.channelOutputs[0].outputs.find((o) => o.portNumber === 0)!;
        port1.virtualStrings[0].brightness = 30;
        await fetch(`${mock.url}/api/channel/output/co-bbbStrings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(strings),
        });
        expect((await drift()).ports).toEqual([1]);
        await command({ cmd: 'upload', id: id(), scope: 'full' });
        await until('the rewired port again', () => sent(1, PORT1_REWIRED), 20_000);
        expect(await drift()).toEqual({ inputs: false, ports: [] });
    });
});

describe('the rewiring undone', () => {
    it('hands the work back to the controller', async () => {
        const snap = await tweak('PUT', '/doc', docWith({}));
        expect(snap.rewired).toEqual([]);
        expect(snap.carried).toBeUndefined();
        expect((await drift()).ports).toEqual([1]);

        await reconfigure(17);
        expect(settingsOf(1).map((s) => [s.group, s.zigZag, s.reverse, s.colorOrder, s.brightness, s.gamma])).toEqual([
            [1, 0, false, 'RGB', DEFAULT_BRIGHTNESS, 1],
            [3, 0, false, 'GRB', 80, 2],
            [1, 2, true, 'RGB', DEFAULT_BRIGHTNESS, 1],
        ]);
        await until('port 1 as laid out', () => sent(1, PORT1));
        expect(sent(2, PORT2)).toBe(true);
        expect(await drift()).toEqual({ inputs: false, ports: [] });
    });
});
