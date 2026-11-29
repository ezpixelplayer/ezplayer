/** A model whose xLights dimming curve is given per color, and a model set to
 *  ignore the main sequence.  The per-color curve is stood in for by the
 *  average of the three: a sequence still reaches the controller as rendered,
 *  and a test pattern gets the averaged curve. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockController, type MockController } from '@ezplayer/epp-mock-controller';
import type { TestTweakDoc, TestTweakSnapshot } from '@ezplayer/ezplayer-core';
import { startEzPlayer, type EzPlayerProc } from '../harness/ezplayer-proc.js';
import { FppClient } from '../harness/fpp-client.js';
import { createFixtureShow, type FixtureShow } from '../fixtures/showfolder.js';
import { buildFseq } from '../fixtures/fseq.js';

const CHANNELS = 150;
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

async function waitForFirstPixel(want: number[], label: string, slack = 0, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const got = Array.from(mock.ddp.channelRange(0, CHANNELS).subarray(0, 3));
        if (got.every((v, i) => Math.abs(v - want[i]) <= slack)) return;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}: want ${want}, wire=${got}`);
        await new Promise((r) => setTimeout(r, 100));
    }
}

const emptyDoc = (): TestTweakDoc => ({ version: 2, models: {}, profiles: [], groups: [], presets: [] });
// Red and green at gamma 2 and half brightness, blue untouched: on average gamma 1.667 at 66.7%.
const GAMMA = 1.667;
const BRIGHT = 0.667;
const curved = (v: number) => Math.round(255 * BRIGHT * Math.pow(v / 255, GAMMA));

beforeAll(async () => {
    mock = await startMockController({ channels: CHANNELS, ddpPort: 4048 });
    show = await createFixtureShow({
        channels: CHANNELS,
        modelInnerXml:
            '<dimmingCurve><red gamma="2.0" brightness="-50"/><green gamma="2.0" brightness="-50"/>' +
            '<blue gamma="1.0" brightness="0"/></dimmingCurve>',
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

describe('per-color dimming curves and ignoring the main sequence', () => {
    it('reports the average of the three curves', async () => {
        const [m] = (await ok('GET')).models;
        expect(m).toMatchObject({ name: 'Line1', xlDimPerColor: true, xlDimGamma: GAMMA, xlDimBrightness: 66.7 });
    });

    it('gives a test pattern the averaged curve', async () => {
        await ok('POST', '/test', {
            targets: { models: ['Line1'] },
            pattern: { kind: 'solid', colors: ['#ff8000'], intensity: 1 },
        });
        await waitForFirstPixel([curved(255), curved(128), 0], 'the test through the averaged curve');
        await ok('DELETE', '/test');
    });

    it('sends a sequence as it was rendered, and nothing of it to a model that ignores it', async () => {
        await fpp.command('Start Playlist', 'Flat', 0, 0, 0);
        await fpp.waitForStatus((s) => s.status_name === 'playing', { label: 'play', timeoutMs: 20_000 });
        // Undone and redone by the same curve, each in 8 bits.
        await waitForFirstPixel([42, 42, 42], 'the sequence as rendered', 1);

        await ok('PUT', '/doc', { ...emptyDoc(), models: { Line1: { ignoreSequence: true } } });
        await waitForFirstPixel([0, 0, 0], 'the model dark to the sequence');
        expect((await fpp.status()).status_name).toBe('playing');

        // A test still lights it.
        await ok('POST', '/test', {
            targets: { models: ['Line1'] },
            pattern: { kind: 'solid', colors: ['#ff8000'], intensity: 1 },
        });
        await waitForFirstPixel([curved(255), curved(128), 0], 'a test over the ignored sequence');
        await ok('DELETE', '/test');

        await ok('PUT', '/doc', emptyDoc());
        await waitForFirstPixel([42, 42, 42], 'the sequence back', 1);
        await fpp.command('Stop Now');
    });
});
